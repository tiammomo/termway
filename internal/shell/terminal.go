package shell

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"
	"unicode/utf16"

	"golang.org/x/crypto/ssh"
)

var (
	hostLabel = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)
	sha256Pin = regexp.MustCompile(`^SHA256:[A-Za-z0-9+/]{43}$`)
)

// Explicit null or an empty pin is a malformed trust record, not a new host.
type optionalString struct {
	Value   string
	Present bool
}

func (v *optionalString) UnmarshalJSON(data []byte) error {
	if len(data) == 0 || data[0] != '"' {
		return errors.New("需要字符串")
	}
	v.Present = true
	return json.Unmarshal(data, &v.Value)
}

type profile struct {
	Host        string         `json:"host"`
	Port        int            `json:"port"`
	Username    string         `json:"username"`
	Fingerprint optionalString `json:"fingerprint"`
	Auth        string         `json:"auth"`
	Password    string         `json:"password"`
	PrivateKey  string         `json:"privateKey"`
	Passphrase  optionalString `json:"passphrase"`
}

type dimensions struct {
	Cols int `json:"cols"`
	Rows int `json:"rows"`
}

func (d dimensions) valid() bool {
	return d.Cols > 0 && d.Cols <= 1000 && d.Rows > 0 && d.Rows <= 500
}

func validHost(host string) bool {
	if len(host) == 0 || len(host) > 253 {
		return false
	}
	if net.ParseIP(host) != nil {
		return true
	}
	for label := range strings.SplitSeq(host, ".") {
		if !hostLabel.MatchString(label) {
			return false
		}
	}
	return true
}

func units(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

func (p profile) validate(size dimensions) string {
	badUser := strings.IndexFunc(p.Username, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0
	if !size.valid() || !validHost(p.Host) || p.Port < 1 || p.Port > 65535 || p.Username == "" ||
		units(p.Username) > 128 || badUser || (p.Fingerprint.Present && !sha256Pin.MatchString(p.Fingerprint.Value)) {
		return "请检查主机、端口、用户名与终端尺寸。"
	}
	switch {
	case p.Auth == "password" && p.Password != "" && units(p.Password) <= 4096:
		return ""
	case p.Auth == "key" && p.PrivateKey != "" && units(p.PrivateKey) <= 65536:
		if units(p.Passphrase.Value) > 4096 {
			return "私钥口令格式错误。"
		}
		return ""
	}
	return "请提供有效的密码或私钥。"
}

func (p profile) authMethod() (ssh.AuthMethod, error) {
	if p.Auth == "password" {
		return ssh.Password(p.Password), nil
	}
	var signer ssh.Signer
	var err error
	if p.Passphrase.Value != "" {
		signer, err = ssh.ParsePrivateKeyWithPassphrase([]byte(p.PrivateKey), []byte(p.Passphrase.Value))
	} else {
		signer, err = ssh.ParsePrivateKey([]byte(p.PrivateKey))
	}
	if err != nil {
		return nil, err
	}
	return ssh.PublicKeys(signer), nil
}

// Never relay a raw peer response, DNS message or private key parser error.
func explain(err error) string {
	var dns *net.DNSError
	var netErr net.Error
	switch {
	case errors.As(err, &netErr) && netErr.Timeout():
		return "连接超时，请检查主机地址和端口。"
	case errors.As(err, &dns):
		return "无法解析主机地址，请检查域名。"
	case errors.Is(err, syscall.ECONNREFUSED):
		return "主机拒绝连接，请检查 SSH 端口和服务状态。"
	case errors.Is(err, syscall.ENETUNREACH), errors.Is(err, syscall.EHOSTUNREACH):
		return "当前网络无法到达主机。"
	case errors.Is(err, syscall.ECONNRESET):
		return "远程主机中断了连接。"
	case strings.Contains(err.Error(), "unable to authenticate"):
		return "认证失败，请检查用户名、凭据和服务器认证策略。"
	default:
		return "SSH 握手失败，请检查服务协议。"
	}
}

const inputFull = "终端输入队列已满，已断开连接。"

type input struct {
	dimensions
	data []byte
}

func encodeInput(data string, binary bool) []byte {
	if !binary {
		return []byte(data)
	}
	// xterm.onBinary transports bytes using the low eight bits of each
	// JavaScript code unit. UTF-8 expansion would alter mouse reports.
	buf := utf16.Encode([]rune(data))
	result := make([]byte, len(buf))
	for i, v := range buf {
		result[i] = byte(v)
	}
	return result
}

type hostPrompt struct {
	pin  string
	jump bool
}

type terminal struct {
	ctx           context.Context
	verify        chan hostPrompt
	trusted       chan struct{}
	ready         chan *ssh.Client
	ended         chan string
	output        chan []byte
	input         chan input
	pendingInput  atomic.Int64
	pendingOutput atomic.Int64
}

func newTerminal(ctx context.Context) *terminal {
	return &terminal{
		ctx: ctx, verify: make(chan hostPrompt), trusted: make(chan struct{}, 1),
		ready: make(chan *ssh.Client), ended: make(chan string, 1),
		output: make(chan []byte, 512), input: make(chan input, 1024),
	}
}

func (t *terminal) end(reason string) {
	select {
	case t.ended <- reason:
	default:
	}
}

func (t *terminal) enqueue(in input) bool {
	if t.pendingInput.Add(int64(len(in.data))) > 1<<20 {
		return false
	}
	select {
	case t.input <- in:
		return true
	default:
		return false
	}
}

func (t *terminal) readInput(session *ssh.Session, stdin io.Writer) {
	for {
		select {
		case <-t.ctx.Done():
			return
		case in := <-t.input:
			var err error
			if in.dimensions.valid() {
				err = session.WindowChange(in.Rows, in.Cols)
			} else if len(in.data) > 0 {
				_, err = stdin.Write(in.data)
				t.pendingInput.Add(-int64(len(in.data)))
			}
			if err != nil {
				t.end("远程终端已关闭。")
				return
			}
		}
	}
}

// Stdout and stderr pumps may call Write concurrently. The browser receives
// binary frames even when an SSH packet ends inside a UTF-8 sequence.
func (t *terminal) Write(data []byte) (int, error) {
	if t.pendingOutput.Add(int64(len(data))) <= 4<<20 {
		select {
		case <-t.ctx.Done():
			return 0, t.ctx.Err()
		case t.output <- append([]byte(nil), data...):
			return len(data), nil
		default:
		}
	}
	t.end("终端输出过快，已断开连接。")
	return 0, io.ErrShortWrite
}

func (p profile) address() string {
	return net.JoinHostPort(p.Host, strconv.Itoa(p.Port))
}

func (t *terminal) handshake(conn net.Conn, p profile, auth ssh.AuthMethod, jump bool) *ssh.Client {
	addr := p.address()
	prefix := ""
	if jump {
		prefix = "跳板机 · "
	}
	// The callback runs during key exchange, before x/crypto sends any
	// authentication request. Subsequent rekeys must match the same pin.
	pin := p.Fingerprint.Value
	handshake, cancel := context.WithTimeout(t.ctx, time.Minute)
	defer cancel()

	verify := func(_ string, _ net.Addr, key ssh.PublicKey) error {
		actual := ssh.FingerprintSHA256(key)
		if pin != "" {
			if pin != actual {
				t.end(prefix + "主机密钥已更改，已拒绝认证。请联系管理员核对指纹。新指纹为 " + actual)
				return errors.New("主机密钥已更改")
			}
			return nil
		}
		select {
		case t.verify <- hostPrompt{pin: actual, jump: jump}:
		case <-handshake.Done():
			return handshake.Err()
		}
		select {
		case <-t.trusted:
			pin = actual
			return nil
		case <-handshake.Done():
			return handshake.Err()
		}
	}
	cc, chans, requests, err := ssh.NewClientConn(conn, addr, &ssh.ClientConfig{
		User: p.Username, Auth: []ssh.AuthMethod{auth}, HostKeyCallback: verify,
	})
	if err != nil {
		t.end(prefix + explain(err))
		return nil
	}
	return ssh.NewClient(cc, chans, requests)
}

func (t *terminal) connect(p profile, size dimensions, jump *profile) {
	auth, err := p.authMethod()
	if err != nil {
		t.end("无法开始连接，请检查私钥格式及口令。")
		return
	}
	addr := p.address()
	var jumpAuth ssh.AuthMethod
	if jump != nil {
		jumpAuth, err = jump.authMethod()
		if err != nil {
			t.end("跳板机 · 请检查私钥格式及口令。")
			return
		}
		addr = jump.address()
	}
	dialer := net.Dialer{Timeout: 12 * time.Second}
	conn, err := dialer.DialContext(t.ctx, "tcp", addr)
	if err != nil {
		t.end(explain(err))
		return
	}
	stop := context.AfterFunc(t.ctx, func() { conn.Close() })
	defer stop()
	defer conn.Close()

	// Both SSH handshakes are independently pinned. The jump host sees
	// only an SSH transport to the requested host, never its credentials.
	// Bound even a stalled nested handshake via the outer TCP deadline.
	var target net.Conn = conn
	if jump != nil {
		_ = conn.SetDeadline(time.Now().Add(time.Minute))
		bridge := t.handshake(conn, *jump, jumpAuth, true)
		if bridge == nil {
			return
		}
		defer bridge.Close()
		_ = conn.SetDeadline(time.Now().Add(12 * time.Second))
		dial, cancel := context.WithTimeout(t.ctx, 12*time.Second)
		target, err = bridge.DialContext(dial, "tcp", p.address())
		cancel()
		if err != nil {
			t.end("跳板机未能连接目标主机，请检查目标地址及 SSH 转发权限。")
			return
		}
		defer target.Close()
	}
	_ = conn.SetDeadline(time.Now().Add(time.Minute))
	client := t.handshake(target, p, auth, false)
	if client == nil {
		return
	}
	defer client.Close()
	_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
	session, err := client.NewSession()
	if err != nil {
		t.end("服务器拒绝了交互式终端请求。")
		return
	}
	stdin, err := session.StdinPipe()
	session.Stdout = t
	session.Stderr = t
	if err != nil || session.RequestPty("xterm-256color", size.Rows, size.Cols, ssh.TerminalModes{}) != nil || session.Shell() != nil {
		t.end("服务器拒绝了交互式终端请求。")
		return
	}
	_ = conn.SetDeadline(time.Time{})
	select {
	case t.ready <- client:
	case <-t.ctx.Done():
		return
	}
	go t.readInput(session, stdin)
	go t.keepalive(client)
	_ = session.Wait()
	t.end("")
}

func (t *terminal) keepalive(client *ssh.Client) {
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-t.ctx.Done():
			return
		case <-tick.C:
			expire := time.AfterFunc(45*time.Second, func() { t.end("远程终端未响应，请重新连接。") })
			_, _, err := client.SendRequest("keepalive@openssh.com", true, nil)
			expire.Stop()
			if err != nil {
				t.end("远程主机中断了连接。")
				return
			}
		}
	}
}
