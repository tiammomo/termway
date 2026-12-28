// Package gateway serves one local Desk. Every listener owns its own sessions.
package gateway

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type Handle func(context.Context, string, string, json.RawMessage) (any, int, error)
type App struct {
	Name    string
	Port    int
	Assets  fs.FS
	Handle  Handle
	Upgrade func(http.ResponseWriter, *http.Request, string)
	Demo    http.HandlerFunc
	Close   func()
}
type originKey struct{}

func Origin(ctx context.Context) string { s, _ := ctx.Value(originKey{}).(string); return s }

func Run(app App) error {
	port := app.Port
	if raw, ok := os.LookupEnv("PORT"); ok && raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil {
			return errors.New("PORT 需要有效端口号")
		}
		port = n
	}
	flag.IntVar(&port, "port", port, "本机端口，0 自动分配")
	flag.Parse()
	if port < 0 || port > 65535 {
		return errors.New("端口应为 0 到 65535 的整数")
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		return errors.New("本地端口不可用，请指定其他 PORT。")
	}
	defer ln.Close()
	if app.Close != nil {
		defer app.Close()
	}
	local := ln.Addr().String()
	suite := os.Getenv("DESK_SUITE") == "1" && (app.Port == port || port == 0)
	h, err := New(app, local, suite)
	if err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if os.Getenv("MODESK_MANAGED") == "1" {
		go func() { _, _ = io.Copy(io.Discard, os.Stdin); cancel() }()
	}
	server := &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		// Allow a full upload and a 60s API call, but don't let stalled readers
		// keep the response buffer and upload reservation alive indefinitely.
		WriteTimeout:   2 * time.Minute,
		IdleTimeout:    90 * time.Second,
		MaxHeaderBytes: 65536,
		BaseContext:    func(net.Listener) context.Context { return ctx },
	}
	fmt.Printf("%s  http://%s\n", app.Name, local)
	done := make(chan error, 1)
	go func() { done <- server.Serve(ln) }()
	select {
	case <-ctx.Done():
		return server.Close()
	case err = <-done:
		return err
	}
}

var asset = regexp.MustCompile(`^/assets/[a-zA-Z0-9_.-]+\.(js|css|svg|woff2|png|webmanifest)$`)
var types = map[string]string{"js": "text/javascript", "css": "text/css", "svg": "image/svg+xml", "png": "image/png", "woff2": "font/woff2", "webmanifest": "application/manifest+json"}

func reply(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func fail(w http.ResponseWriter, status int, message string) {
	reply(w, status, map[string]string{"error": message})
}
func New(app App, local string, suite bool) (http.Handler, error) {
	page, err := fs.ReadFile(app.Assets, "index.html")
	if err != nil {
		return nil, err
	}
	_, port, err := net.SplitHostPort(local)
	if err != nil {
		return nil, err
	}
	name := "desk_" + port
	origin := "http://" + local
	key := make([]byte, 32)
	rand.Read(key)
	sign := func(s string) string {
		m := hmac.New(sha256.New, key)
		m.Write([]byte(s))
		return hex.EncodeToString(m.Sum(nil))
	}
	session := func(r *http.Request) string {
		c, err := r.Cookie(name)
		if err != nil {
			return ""
		}
		id, mac, _ := strings.Cut(c.Value, ".")
		if len(id) != 32 || !hmac.Equal([]byte(sign(id)), []byte(mac)) {
			return ""
		}
		return id
	}
	mode := "off"
	if suite {
		mode = "on"
	}
	index := strings.ReplaceAll(string(page), "__SUITE__", mode)
	// The launcher opens a blank tool or a connection form, never a demo request.
	// Explicit sample sessions also use managed stdin for process cleanup.
	if !suite && os.Getenv("MODESK_MANAGED") == "1" {
		index = strings.Replace(index, "</head>", `<meta name="desk-managed" content="on"></head>`, 1)
	}
	// Only an instance launched by this hub may be embedded, and only
	// by its exact origin. Standalone, offline and unrelated tools remain isolated.
	ancestor := "'none'"
	if !suite && os.Getenv("MODESK_MANAGED") == "1" && (app.Name == "ReqTide" || app.Name == "RowVista" || app.Name == "Termway") {
		if n, err := strconv.Atoi(os.Getenv("MODESK_HUB_PORT")); err == nil && n > 0 && n <= 65535 {
			ancestor = "http://127.0.0.1:" + strconv.Itoa(n)
		}
	}
	var bodies uploads
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		head := w.Header()
		head.Set("Cache-Control", "no-store")
		head.Set("X-Content-Type-Options", "nosniff")
		head.Set("Referrer-Policy", "no-referrer")
		head.Set("Cross-Origin-Resource-Policy", "same-origin")
		head.Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors "+ancestor+"; form-action 'none'; font-src 'self' data:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://"+local)
		p := r.URL.Path
		source := r.Header.Get("Origin")
		if r.Host != local || !strings.HasPrefix(r.RequestURI, "/") || strings.HasPrefix(p, "//") || strings.Contains(p, "\\") || len(r.Header.Values("Origin")) > 1 || (source != "" && source != origin) {
			fail(w, 403, "请使用启动时显示的本机地址。")
			return
		}
		if strings.HasPrefix(p, "/api/") {
			ws := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
			if (!ws && r.Method != "POST") || (ws && r.Method != "GET") {
				fail(w, 405, "不支持此操作。")
				return
			}
			id := session(r)
			proof := r.Header.Get("X-Desk-Token")
			if ws {
				proof, _ = strings.CutPrefix(r.Header.Get("Sec-WebSocket-Protocol"), "desk.")
				if r.Header.Get("Sec-WebSocket-Protocol") != "desk."+proof || len(r.Header.Values("Sec-WebSocket-Protocol")) != 1 {
					proof = ""
				}
			}
			if source != origin || id == "" || (!ws && len(r.Header.Values("X-Desk-Token")) != 1) || !hmac.Equal([]byte(sign("page/"+id)), []byte(proof)) {
				fail(w, 403, "本地会话已失效，请在底栏点击「重新验证」。")
				return
			}
			if ws {
				if app.Upgrade == nil || p != "/api/ssh" {
					fail(w, 404, "不存在此接口。")
					return
				}
				finish, ok := authorize(w, app.Name, p)
				if !ok {
					return
				}
				response := &upgradeResult{ResponseWriter: w, status: 500}
				defer func() { finish(response.status) }()
				app.Upgrade(response, r, id)
				return
			}
			ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if len(r.Header.Values("Content-Type")) != 1 || ct != "application/json" {
				fail(w, 415, "请求必须使用 JSON。")
				return
			}
			size, ok := bodies.reserve(w, r.ContentLength)
			if !ok {
				return
			}
			if size != 0 {
				defer bodies.inUse.Add(-size)
			}
			raw, err := readBody(w, r)
			if err != nil {
				bodyFailure(w, err)
				return
			}
			if !json.Valid(raw) || !bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{")) {
				fail(w, 400, "请求需要有效的 JSON 对象。")
				return
			}
			if p == "/api/desk/status" {
				reply(w, 200, map[string]string{"app": app.Name})
				return
			}
			if app.Handle != nil {
				finish, ok := authorize(w, app.Name, p)
				if !ok {
					return
				}
				code := 500
				defer func() { finish(code) }()
				out, status, err := app.Handle(context.WithValue(r.Context(), originKey{}, origin), p, id, raw)
				if status >= 400 && status <= 599 && err != nil {
					code = status
					if status == http.StatusForbidden {
						w.Header().Set("X-Desk-Denial", "role")
					}
					fail(w, status, err.Error())
					return
				}
				if err != nil {
					fail(w, 500, "本地服务处理失败。")
					return
				}
				if status >= 200 && status <= 299 {
					code = status
					reply(w, status, out)
					return
				}
			}
			fail(w, 404, "不存在此接口。")
			return
		}
		if app.Demo != nil && strings.HasPrefix(p, "/demo/") {
			app.Demo(w, r)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" {
			fail(w, 405, "不支持此操作。")
			return
		}
		if p == "/" || p == "/index.html" {
			id := session(r)
			if id == "" {
				b := make([]byte, 16)
				rand.Read(b)
				id = hex.EncodeToString(b)
			}
			http.SetCookie(w, &http.Cookie{Name: name, Value: id + "." + sign(id), Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
			head.Set("Content-Type", "text/html; charset=utf-8")
			io.WriteString(w, strings.ReplaceAll(index, "__DESK_TOKEN__", sign("page/"+id)))
			return
		}
		if asset.MatchString(p) || p == "/mark.svg" || p == "/app.webmanifest" || p == "/icon-192.png" || p == "/icon-512.png" {
			if serveAsset(w, r, app.Assets, p) {
				return
			}
		}
		fail(w, 404, "页面不存在。")
	}), nil
}
