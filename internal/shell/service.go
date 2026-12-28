// Package shell bridges one authenticated local WebSocket to one SSH session.
// The parent gateway must verify the signed page proof before calling Upgrade.
package shell

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
)

const (
	maxFrame     = 128 << 10
	maxSessions  = 32
	heartbeat    = 20 * time.Second
	writeTimeout = 8 * time.Second
)

var protocolName = regexp.MustCompile(`^desk\.[a-f0-9]{64}$`)

// Service owns upgraded connections, which net/http.Shutdown does not track.
type Service struct {
	mu       sync.Mutex
	closed   bool
	reserved int
	active   map[*websocket.Conn]context.CancelFunc
	wg       sync.WaitGroup
}

func New() *Service {
	return &Service{active: make(map[*websocket.Conn]context.CancelFunc)}
}

func (s *Service) Upgrade(w http.ResponseWriter, r *http.Request, session string) {
	protocols := websocket.Subprotocols(r)
	if r.URL.Path != "/api/ssh" || r.URL.RawQuery != "" || session == "" ||
		len(protocols) != 1 || !protocolName.MatchString(protocols[0]) {
		http.Error(w, "终端会话无效。", http.StatusForbidden)
		return
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		http.Error(w, "终端服务已停止。", http.StatusServiceUnavailable)
		return
	}
	if s.reserved >= maxSessions {
		s.mu.Unlock()
		http.Error(w, "SSH 会话已满，请关闭部分会话后再连接。", http.StatusTooManyRequests)
		return
	}
	s.reserved++
	s.wg.Add(1)
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.reserved--
		s.mu.Unlock()
		s.wg.Done()
	}()

	u := websocket.Upgrader{
		HandshakeTimeout: 5 * time.Second,
		Subprotocols:     protocols,
		CheckOrigin: func(req *http.Request) bool {
			return req.Header.Get("Origin") == "http://"+req.Host
		},
	}
	ws, err := u.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.active[ws] = cancel
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.active, ws)
		s.mu.Unlock()
	}()

	run(ctx, ws)
}

func (s *Service) Close() {
	s.mu.Lock()
	s.closed = true
	for ws, cancel := range s.active {
		cancel()
		ws.Close()
	}
	s.mu.Unlock()
	s.wg.Wait()
}

type message struct {
	Type string `json:"type"`
	profile
	dimensions
	Data   *string `json:"data"`
	Binary bool    `json:"binary"`
	fileRequest
	Transfer  transferFrame `json:"transfer"`
	Jump      *profile      `json:"jump"`
	TrustJump bool          `json:"trustJump"`
}

// read owns all WebSocket reads, including the heartbeat pong handler. A
// synchronous hand-off to the dispatcher prevents unbounded queued input.
func read(ctx context.Context, ws *websocket.Conn, inbox chan<- message) {
	defer close(inbox)
	ws.SetReadLimit(maxFrame)
	pong := func(string) error { return ws.SetReadDeadline(time.Now().Add(2 * heartbeat)) }
	_ = pong("")
	ws.SetPongHandler(pong)
	for {
		kind, data, err := ws.ReadMessage()
		if err != nil {
			return
		}
		var m message
		invalid := kind != websocket.TextMessage || !utf8.Valid(data) || json.Unmarshal(data, &m) != nil
		if invalid {
			m = message{}
		}
		select {
		case <-ctx.Done():
			return
		case inbox <- m:
		}
		if invalid {
			return
		}
	}
}

type payload map[string]any

// run is the sole writer, so a WebSocket frame can never interleave with a
// file reply. Network handshakes, user verification and slow reads never hold
// the dispatcher. Closing the context interrupts all parts of this session.
func run(parent context.Context, ws *websocket.Conn) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	inbox := make(chan message)
	go read(ctx, ws, inbox)
	ping := time.NewTicker(heartbeat)
	defer ping.Stop()
	startup := time.NewTimer(10 * time.Second)
	defer startup.Stop()
	t := newTerminal(ctx)
	stopReason := ""
	send := func(v payload) error {
		_ = ws.SetWriteDeadline(time.Now().Add(writeTimeout))
		return ws.WriteJSON(v)
	}
	defer func() {
		cancel()
		if stopReason != "" {
			_ = send(payload{"type": "error", "message": stopReason})
		} else {
			_ = send(payload{"type": "closed"})
		}
		_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
	}()

	var (
		connecting     bool
		challenge      hostPrompt
		size           dimensions
		terminalOutput <-chan []byte
	)
	files := newFiles(ctx)
	defer files.stopTransfers()
	for {
		select {
		case <-ctx.Done():
			return
		case <-startup.C:
			stopReason = "等待连接信息超时。"
			return
		case <-ping.C:
			if ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(writeTimeout)) != nil {
				return
			}
		case challenge = <-t.verify:
			if send(payload{"type": "verify", "fingerprint": challenge.pin, "jump": challenge.jump}) != nil {
				return
			}
		case client := <-t.ready:
			files.client = client
			terminalOutput = t.output
			if !t.enqueue(input{dimensions: size}) || send(payload{"type": "ready"}) != nil {
				return
			}
		case buf := <-terminalOutput:
			t.pendingOutput.Add(-int64(len(buf)))
			_ = ws.SetWriteDeadline(time.Now().Add(writeTimeout))
			if ws.WriteMessage(websocket.BinaryMessage, buf) != nil {
				return
			}
		case stopReason = <-t.ended:
			// Wait() joins the PTY output pumps. Deliver any remaining frames
			// before notifying the browser of a normal remote shutdown.
			if stopReason == "" && terminalOutput != nil {
				for len(terminalOutput) > 0 {
					_ = ws.SetWriteDeadline(time.Now().Add(writeTimeout))
					if ws.WriteMessage(websocket.BinaryMessage, <-terminalOutput) != nil {
						return
					}
				}
			}
			return
		case result := <-files.done:
			if reply := files.finish(result); reply != nil && send(reply) != nil {
				return
			}
		case <-files.idleDeadline():
			if send(files.expire()) != nil {
				return
			}
		case <-files.deadline():
			if send(files.expire()) != nil {
				return
			}
		case m, ok := <-inbox:
			switch {
			case !ok || m.Type == "disconnect":
				return
			case m.Type == "connect" && !connecting:
				if stopReason = m.validate(m.dimensions); stopReason != "" {
					return
				}
				if m.Jump != nil {
					if stopReason = m.Jump.validate(m.dimensions); stopReason != "" {
						stopReason = "跳板机 · " + stopReason
						return
					}
					if m.Jump.Port == m.Port && m.Jump.Host == m.Host {
						stopReason = "跳板机不能是目标主机本身。"
						return
					}
				}
				startup.Stop()
				connecting, size = true, m.dimensions
				go t.connect(m.profile, size, m.Jump)
			case m.Type == "trust" && challenge.pin != "":
				if m.Fingerprint.Value != challenge.pin || m.TrustJump != challenge.jump {
					stopReason = "指纹核对失败。"
					return
				}
				challenge = hostPrompt{}
				t.trusted <- struct{}{}
			case m.Type == "resize" && connecting && m.dimensions.valid():
				size = m.dimensions
				if terminalOutput != nil && !t.enqueue(input{dimensions: size}) {
					stopReason = inputFull
					return
				}
			case m.Type == "input" && terminalOutput != nil && m.Data != nil:
				if !t.enqueue(input{data: encodeInput(*m.Data, m.Binary)}) {
					stopReason = inputFull
					return
				}
			case m.Type == "files" && terminalOutput != nil:
				if reply := files.dispatch(m.fileRequest, m.Transfer, t.pendingOutput.Load() > 1<<20); reply != nil && send(reply) != nil {
					return
				}
			default:
				stopReason = "终端指令无效，连接已关闭。"
				return
			}
		}
	}
}
