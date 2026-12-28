package shell

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gorilla/websocket"
	"github.com/tiammomo/termway/internal/gateway"
	"golang.org/x/crypto/ssh"
)

type testPage struct{ host, proof, cookie string }

func page(t *testing.T) testPage {
	t.Helper()
	server := httptest.NewUnstartedServer(nil)
	service := New()
	host := server.Listener.Addr().String()
	handler, err := gateway.New(gateway.App{Name: "Termway", Upgrade: service.Upgrade,
		Assets: fstest.MapFS{"index.html": {Data: []byte("__DESK_TOKEN__")}},
	}, host, false)
	if err != nil {
		t.Fatal(err)
	}
	server.Config.Handler = handler
	server.Start()
	t.Cleanup(server.Close)
	t.Cleanup(service.Close)
	resp, err := http.Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != 200 || len(body) != 64 || len(resp.Cookies()) != 1 {
		t.Fatal("invalid local session")
	}
	return testPage{host, "desk." + string(body), resp.Cookies()[0].String()}
}

func (p testPage) dial(path, origin string) (*websocket.Conn, error) {
	d := websocket.Dialer{Subprotocols: []string{p.proof}, HandshakeTimeout: 3 * time.Second}
	ws, resp, err := d.Dial("ws://"+p.host+path, http.Header{"Origin": {origin}, "Cookie": {p.cookie}})
	if resp != nil {
		resp.Body.Close()
	}
	return ws, err
}
func (p testPage) socket(t *testing.T) *websocket.Conn {
	t.Helper()
	ws, err := p.dial("/api/ssh", "http://"+p.host)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.Close() })
	if ws.Subprotocol() != p.proof {
		t.Fatal("missing browser subprotocol")
	}
	ws.SetReadDeadline(time.Now().Add(6 * time.Second))
	return ws
}
func TestUpgradeRequiresSessionAndPageToken(t *testing.T) {
	p := page(t)
	other := page(t)
	origin := "http://" + p.host
	for _, bad := range []struct {
		page         testPage
		path, origin string
	}{
		{p, "/api/ssh", "http://127.0.0.1:1"},
		{p, "/api/wrong", origin},
		{testPage{p.host, other.proof, p.cookie}, "/api/ssh", origin},
		{testPage{p.host, p.proof, ""}, "/api/ssh", origin},
	} {
		if ws, err := bad.page.dial(bad.path, bad.origin); err == nil {
			ws.Close()
			t.Fatal("invalid session accepted")
		}
	}
	ws := p.socket(t)
	write(t, ws, payload{"type": "input", "data": "stale"})
	readEvent(t, ws, "error")
}

func write(t *testing.T, ws *websocket.Conn, m payload) {
	t.Helper()
	if err := ws.WriteJSON(m); err != nil {
		t.Fatal(err)
	}
}
func readEvent(t *testing.T, ws *websocket.Conn, kind string) payload {
	t.Helper()
	var msg payload
	if err := ws.ReadJSON(&msg); err != nil {
		t.Fatal(err)
	}
	if msg["type"] != kind {
		t.Fatalf("expected %s, got %v", kind, msg)
	}
	return msg
}

// A one-use loopback echo peer. No commands, files or system users.
type peer struct {
	message  payload
	pin, key string
	attempts atomic.Int32
	closed   chan struct{}
}

func localPeer(t *testing.T) *peer {
	t.Helper()
	_, hostKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	host, err := ssh.NewSignerFromKey(hostKey)
	if err != nil {
		t.Fatal(err)
	}
	_, userKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKeyWithPassphrase(userKey, "fixture", []byte("test-only"))
	if err != nil {
		t.Fatal(err)
	}
	user, err := ssh.NewSignerFromKey(userKey)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	peer := &peer{closed: make(chan struct{}), pin: ssh.FingerprintSHA256(host.PublicKey()), key: string(pem.EncodeToMemory(block))}
	password := rand.Text()
	peer.message = payload{"type": "connect", "host": "127.0.0.1", "port": listener.Addr().(*net.TCPAddr).Port, "username": "demo", "auth": "password", "password": password, "cols": 90, "rows": 30}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(meta ssh.ConnMetadata, secret []byte) (*ssh.Permissions, error) {
			peer.attempts.Add(1)
			if meta.User() == "demo" && string(secret) == password {
				return nil, nil
			}
			return nil, ssh.ErrNoAuth
		},
		PublicKeyCallback: func(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			peer.attempts.Add(1)
			if meta.User() == "demo" && bytes.Equal(key.Marshal(), user.PublicKey().Marshal()) {
				return nil, nil
			}
			return nil, ssh.ErrNoAuth
		},
	}
	cfg.AddHostKey(host)
	go func() {
		defer close(peer.closed)
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(10 * time.Second))
		server, chans, requests, err := ssh.NewServerConn(conn, cfg)
		if err != nil {
			return
		}
		defer server.Close()
		go ssh.DiscardRequests(requests)
		for next := range chans {
			if next.ChannelType() != "session" {
				next.Reject(ssh.UnknownChannelType, "")
				continue
			}
			ch, reqs, err := next.Accept()
			if err != nil {
				return
			}
			go func() {
				for req := range reqs {
					ok := req.Type == "pty-req" || req.Type == "shell" || req.Type == "window-change"
					if req.WantReply {
						req.Reply(ok, nil)
					}
					if req.Type == "shell" {
						go io.Copy(ch, ch)
					}
				}
			}()
		}
	}()
	return peer
}
func (p *peer) wait(t *testing.T) {
	t.Helper()
	select {
	case <-p.closed:
	case <-time.After(3 * time.Second):
		t.Fatal("SSH peer not closed")
	}
}

func TestVerifiedPasswordSessionAndBinaryFrames(t *testing.T) {
	p := localPeer(t)
	ws := page(t).socket(t)
	write(t, ws, p.message)
	verify := readEvent(t, ws, "verify")
	if verify["fingerprint"] != p.pin || p.attempts.Load() != 0 {
		t.Fatal("authentication before host confirmation")
	}
	write(t, ws, payload{"type": "trust", "fingerprint": p.pin})
	readEvent(t, ws, "ready")
	if p.attempts.Load() != 1 {
		t.Fatal("expected one authentication")
	}
	write(t, ws, payload{"type": "resize", "rows": 42, "cols": 118})
	for _, sample := range []struct {
		data   string
		binary bool
		want   []byte
	}{
		{"中文", false, []byte("中文")}, {"\u0000\u00ff", true, []byte{0, 255}},
	} {
		write(t, ws, payload{"type": "input", "data": sample.data, "binary": sample.binary})
		var got []byte
		for len(got) < len(sample.want) {
			kind, chunk, err := ws.ReadMessage()
			if err != nil || kind != websocket.BinaryMessage {
				t.Fatalf("invalid terminal frame: %v", err)
			}
			got = append(got, chunk...)
		}
		if !bytes.Equal(got, sample.want) {
			t.Fatalf("terminal bytes changed: %x", got)
		}
	}
	write(t, ws, payload{"type": "files", "action": "list", "id": "first", "path": "."})
	if readEvent(t, ws, "files")["error"] == nil {
		t.Fatal("missing unsupported SFTP error")
	}
	write(t, ws, payload{"type": "disconnect"})
	readEvent(t, ws, "closed")
	p.wait(t)
}

func TestChangedPinAndDroppedBrowser(t *testing.T) {
	for _, scenario := range []string{"changed", "drop", "reject"} {
		t.Run(scenario, func(t *testing.T) {
			p := localPeer(t)
			ws := page(t).socket(t)
			if scenario == "changed" {
				p.message["fingerprint"] = "SHA256:" + strings.Repeat("A", 43)
			}
			write(t, ws, p.message)
			if scenario == "changed" {
				if !strings.Contains(readEvent(t, ws, "error")["message"].(string), "主机密钥已更改") {
					t.Fatal("missing pin error")
				}
			} else {
				readEvent(t, ws, "verify")
				if scenario == "drop" {
					ws.Close()
				} else {
					write(t, ws, payload{"type": "trust", "fingerprint": "other"})
					readEvent(t, ws, "error")
				}
			}
			p.wait(t)
			if p.attempts.Load() != 0 {
				t.Fatal("sent credentials for unverified host")
			}
		})
	}
}
func TestPinnedEncryptedKeyAndBadPassword(t *testing.T) {
	p := localPeer(t)
	ws := page(t).socket(t)
	p.message["auth"] = "key"
	p.message["passphrase"] = "test-only"
	p.message["privateKey"] = p.key
	p.message["fingerprint"] = p.pin
	write(t, ws, p.message)
	readEvent(t, ws, "ready")
	ws.Close()
	p.wait(t)
	if p.attempts.Load() == 0 {
		t.Fatal("user key not verified")
	}
	p = localPeer(t)
	ws = page(t).socket(t)
	p.message["fingerprint"] = p.pin
	p.message["password"] = "wrong-secret"
	write(t, ws, p.message)
	if readEvent(t, ws, "error")["message"] != "认证失败，请检查用户名、凭据和服务器认证策略。" {
		t.Fatal("unexpected credential failure")
	}
	p.wait(t)
}

func TestSessionCapacityRejectsHandshakeBeforeUpgrade(t *testing.T) {
	s := New()
	s.reserved = maxSessions
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/ssh", nil)
	req.Header.Set("Sec-WebSocket-Protocol", "desk."+strings.Repeat("a", 64))
	response := httptest.NewRecorder()
	s.Upgrade(response, req, "session")
	if response.Code != http.StatusTooManyRequests || s.reserved != maxSessions {
		t.Fatal("too many upgrades accepted")
	}
	s.reserved--
	response = httptest.NewRecorder()
	s.Upgrade(response, req, "session")
	if response.Code != http.StatusBadRequest || s.reserved != maxSessions-1 {
		t.Fatal("failed upgrade retained reserved slot")
	}
	s.Close()
}
