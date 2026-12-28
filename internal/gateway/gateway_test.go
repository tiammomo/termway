package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

const host = "127.0.0.1:4101"
const local = "http://" + host

func serve(h http.Handler, r *http.Request) *httptest.ResponseRecorder {
	r.Host = host
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func listener(t testing.TB, handle Handle, upgrade func(http.ResponseWriter, *http.Request, string)) http.Handler {
	t.Helper()
	files := fstest.MapFS{
		"index.html":               {Data: []byte("__SUITE__ __DESK_TOKEN__")},
		"assets/ui-a1234567.js":    {Data: []byte("OK")},
		"assets/ui-a1234567.js.gz": {Data: []byte("Z")},
		"assets/raw.js":            {Data: []byte("raw")},
		"private.txt":              {Data: []byte("private")},
	}
	h, err := New(App{Name: "TestDesk", Assets: files, Handle: handle, Upgrade: upgrade}, host, true)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

type browser struct {
	cookie *http.Cookie
	token  string
}

func login(t testing.TB, h http.Handler) browser {
	t.Helper()
	w := serve(h, httptest.NewRequest("GET", "/", nil))
	cookies := w.Result().Cookies()
	parts := strings.Fields(w.Body.String())
	if len(cookies) != 1 || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode ||
		len(parts) != 2 || parts[0] != "on" || len(parts[1]) != 64 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("missing session isolation")
	}
	return browser{cookies[0], parts[1]}
}
func (b browser) request(path, body string) *http.Request {
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	r.Host = host
	r.Header.Set("Origin", local)
	r.Header.Set("X-Desk-Token", b.token)
	r.Header.Set("Content-Type", "application/json; charset=UTF-8")
	r.AddCookie(b.cookie)
	return r
}
func TestSessionBoundaries(t *testing.T) {
	h := listener(t, nil, nil)
	a, b := login(t, h), login(t, h)
	if a.token == b.token {
		t.Fatal("two sessions shared a token")
	}
	check := func(h http.Handler, r *http.Request, code int) {
		t.Helper()
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s got %d want %d", r.URL.Path, w.Code, code)
		}
	}
	request := func() *http.Request { return a.request("/api/desk/status", "{}") }
	check(h, request(), 200)
	check(listener(t, nil, nil), request(), 403) // a process restart invalidates old tabs
	for _, change := range []func(*http.Request){
		func(r *http.Request) { r.Header.Set("Origin", "http://localhost:4101") },
		func(r *http.Request) { r.Header.Del("Origin") },
		func(r *http.Request) { r.Header.Add("Origin", local) },
		func(r *http.Request) { r.Host = "localhost:4101" },
		func(r *http.Request) { r.Header.Del("Cookie") },
		func(r *http.Request) { r.Header.Set("X-Desk-Token", b.token) },
		func(r *http.Request) { r.Header.Add("X-Desk-Token", a.token) },
	} {
		r := request()
		change(r)
		check(h, r, 403)
	}
	r := request()
	r.Header.Set("Content-Type", "text/plain")
	check(h, r, 415)
	r = request()
	r.Method = "GET"
	check(h, r, 405)
	check(h, a.request("/api/unknown", "{}"), 404)
	for _, v := range []string{"[]", "null", "{", "{}{}"} {
		check(h, a.request("/api/desk/status", v), 400)
	}
	check(h, a.request("/api/desk/status", strings.Repeat(" ", 4<<20)+"{}"), 413)
}

func TestServiceContext(t *testing.T) {
	calls := 0
	h := listener(t, func(ctx context.Context, path, id string, body json.RawMessage) (any, int, error) {
		calls++
		if Origin(ctx) != local || id == "" || ctx.Err() == nil || string(body) != "{}" {
			t.Fatal("request context lost")
		}
		return nil, 0, errors.New("private")
	}, nil)
	b := login(t, h)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	w := serve(h, b.request("/api/read", "{}").WithContext(ctx))
	if w.Code != 500 || strings.Contains(w.Body.String(), "private") || calls != 1 {
		t.Fatal("unexpected error handling")
	}
	for _, p := range []string{"/private.txt", "/assets/../private.txt", "/assets/missing.js"} {
		if w := serve(h, httptest.NewRequest("GET", p, nil)); w.Code != 404 {
			t.Fatal(p)
		}
	}
	w = serve(h, httptest.NewRequest("GET", "/assets/ui-a1234567.js", nil))
	if w.Code != 200 || w.Body.String() != "OK" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatal("asset response")
	}
}

func TestSocketHandshake(t *testing.T) {
	calls := 0
	h := listener(t, nil, func(w http.ResponseWriter, r *http.Request, id string) {
		if id == "" {
			t.Fatal("missing session")
		}
		calls++
		w.WriteHeader(101)
	})
	b := login(t, h)
	for _, valid := range []bool{false, true} {
		r := b.request("/api/ssh", "")
		r.Method = "GET"
		r.Header.Set("Upgrade", "websocket")
		r.Header.Del("X-Desk-Token")
		expected := 403
		if valid {
			r.Header.Set("Sec-WebSocket-Protocol", "desk."+b.token)
			expected = 101
		}
		if w := serve(h, r); w.Code != expected {
			t.Fatal(w.Code)
		}
	}
	if calls != 1 {
		t.Fatal("invalid upgrade count")
	}
}

func TestAssetRepresentations(t *testing.T) {
	h := listener(t, nil, nil)
	const script = "/assets/ui-a1234567.js"
	for _, tt := range []struct{ method, enc, body, encoding, length string }{
		{"GET", "GZip, deflate", "Z", "gzip", "1"},
		{"GET", "br, gzip;q=0.3", "Z", "gzip", "1"},
		{"GET", "gzip;q=0.0, *", "OK", "", "2"},
		{"GET", "br", "OK", "", "2"},
		{"HEAD", "gzip", "", "gzip", "1"},
	} {
		r := httptest.NewRequest(tt.method, script, nil)
		r.Header.Set("Accept-Encoding", tt.enc)
		w := serve(h, r)
		if w.Code != 200 || w.Body.String() != tt.body || w.Header().Get("Content-Encoding") != tt.encoding ||
			w.Header().Get("Content-Length") != tt.length || w.Header().Get("Vary") != "Accept-Encoding" ||
			w.Header().Get("Content-Type") != "text/javascript" {
			t.Fatalf("bad representation for %v: %v", tt, w.Header())
		}
	}
	for path, code := range map[string]int{script + ".gz": 404, "/assets/raw.js": 200, "/assets/missing-12345678.js": 404} {
		w := serve(h, httptest.NewRequest("GET", path, nil))
		if w.Code != code || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(path, w.Header())
		}
	}
}

func TestManagedStartPage(t *testing.T) {
	files := fstest.MapFS{"index.html": {Data: []byte("<head>__SUITE__</head>__DESK_TOKEN__")}}
	for _, test := range []struct {
		managed       string
		sample, blank bool
	}{{"1", false, true}, {"1", true, false}, {"", false, false}} {
		t.Setenv("MODESK_MANAGED", test.managed)
		handler, err := New(App{Name: "TestDesk", Assets: files}, host, test.sample)
		if err != nil {
			t.Fatal(err)
		}
		page := serve(handler, httptest.NewRequest("GET", "/", nil))
		if strings.Contains(page.Body.String(), `name="desk-managed" content="on"`) != test.blank {
			t.Fatalf("incorrect start page for managed=%q sample=%t", test.managed, test.sample)
		}
	}
}

func TestRoleDenialKeepsSession(t *testing.T) {
	h := listener(t, func(context.Context, string, string, json.RawMessage) (any, int, error) {
		return nil, 403, errors.New("未授权")
	}, nil)
	b := login(t, h)
	r := serve(h, b.request("/api/mock", "{}"))
	if r.Code != 403 || r.Header().Get("X-Desk-Denial") != "role" {
		t.Fatal(r)
	}
	invalid := b.request("/api/mock", "{}")
	invalid.Header.Del("X-Desk-Token")
	r = serve(h, invalid)
	if r.Code != 403 || r.Header().Get("X-Desk-Denial") != "" {
		t.Fatal(r)
	}
}
