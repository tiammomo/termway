package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"
)

func BenchmarkGatewayUpload(b *testing.B) {
	for _, size := range []int{1 << 10, 512 << 10, 4 << 20} {
		b.Run(fmt.Sprintf("%dKiB", size>>10), func(b *testing.B) {
			h := listener(b, func(_ context.Context, _, _ string, raw json.RawMessage) (any, int, error) {
				if len(raw) != size {
					b.Fatal("changed request")
				}
				return true, 200, nil
			}, nil)
			client := login(b, h)
			body := `{"data":"` + strings.Repeat("a", size-11) + `"}`
			b.ReportAllocs()
			b.SetBytes(int64(size))
			for b.Loop() {
				w := serve(h, client.request("/api/read", body))
				if w.Code != 200 {
					b.Fatal(w.Code)
				}
			}
		})
	}
}

func TestUploadLengths(t *testing.T) {
	h := listener(t, func(_ context.Context, _, _ string, raw json.RawMessage) (any, int, error) {
		if len(raw) != maxBody {
			t.Fatalf("unexpected dispatch of %d bytes", len(raw))
		}
		return true, 200, nil
	}, nil)
	client := login(t, h)
	body := "{}" + strings.Repeat(" ", maxBody-2)
	for _, tc := range []struct {
		length int64
		body   string
		code   int
	}{
		{maxBody, body, 200},
		{-1, body, 200},
		{maxBody + 1, body, 413},
		{-1, body + " ", 413},
		{maxBody, "{}", 400},
		{0, "", 400},
	} {
		r := client.request("/api/upload", tc.body)
		r.ContentLength = tc.length
		if code := serve(h, r).Code; code != tc.code {
			t.Errorf("length %d, actual %d: got %d want %d", tc.length, len(tc.body), code, tc.code)
		}
	}
}

type stalledBody struct {
	reading      chan struct{}
	disconnected chan struct{}
}

func (b *stalledBody) Read(p []byte) (int, error) {
	close(b.reading)
	<-b.disconnected
	return 0, io.ErrUnexpectedEOF
}

func TestUploadPressureAndRecovery(t *testing.T) {
	h := listener(t, func(_ context.Context, _, _ string, raw json.RawMessage) (any, int, error) {
		if string(raw) == "{}" {
			return true, 200, nil
		}
		return nil, 409, errors.New("operation rejected")
	}, nil)
	client := login(t, h)
	const slots = largeBodyBudget / maxBody
	results := make(chan int, slots)
	var pending sync.WaitGroup
	defer pending.Wait()
	// Hold seven chunked requests and a fixed-length request inside Read.
	// The eighth is disconnected below, exercising both cleanup paths.
	for i := range slots {
		r := client.request("/api/upload", "")
		b := &stalledBody{make(chan struct{}), make(chan struct{})}
		r.Body = io.NopCloser(b)
		r.ContentLength = -1
		if i == slots-1 {
			r.ContentLength = maxBody
		}
		defer func() {
			select {
			case <-b.disconnected:
			default:
				close(b.disconnected)
			}
		}()
		pending.Go(func() { results <- serve(h, r).Code })
		select {
		case <-b.reading:
		case code := <-results:
			t.Fatalf("rejected current upload %d: %d", i, code)
		case <-time.After(3 * time.Second):
			t.Fatal("read did not start")
		}
		if i == slots-1 {
			r := client.request("/api/upload", "{}")
			r.ContentLength = -1
			if code := serve(h, r).Code; code != 429 {
				t.Fatalf("chunked overload returned %d", code)
			}
			r.ContentLength = smallBody + 1
			if code := serve(h, r).Code; code != 429 {
				t.Fatalf("fixed overload returned %d", code)
			}
			if code := serve(h, client.request("/api/desk/status", "{}")).Code; code != 200 {
				t.Fatalf("heartbeat blocked with %d", code)
			}
			close(b.disconnected)
			if code := <-results; code != 400 {
				t.Fatalf("truncated upload returned %d", code)
			}
		}
	}
	for _, tc := range []struct {
		body string
		code int
	}{
		{"not JSON", 400},
		{`{"operation":"test"}`, 409},
		{"{}", 200},
	} {
		r := client.request("/api/upload", tc.body)
		r.ContentLength = -1
		if code := serve(h, r).Code; code != tc.code {
			t.Fatalf("budget not returned: got %d want %d", code, tc.code)
		}
	}
}
