package gateway

import (
	"errors"
	"io"
	"net/http"
	"sync/atomic"
)

const (
	maxBody         = 4 << 20
	smallBody       = 64 << 10
	largeBodyBudget = 32 << 20
)

// Each listener has an independent budget for large JSON bodies being read or
// processed. Small calls such as status checks and disconnects stay responsive.
// Unknown-length uploads reserve their worst-case size until the handler exits.
type uploads struct {
	inUse atomic.Int64
}

func (u *uploads) reserve(w http.ResponseWriter, size int64) (int64, bool) {
	if size < 0 {
		size = maxBody
	}
	if size <= smallBody {
		return 0, true
	}
	if size > maxBody {
		fail(w, http.StatusRequestEntityTooLarge, "请求超过 4 MiB。")
		return 0, false
	}
	for {
		current := u.inUse.Load()
		if size > largeBodyBudget-current {
			fail(w, http.StatusTooManyRequests, "正在处理其他大请求，请稍后再试。")
			return 0, false
		}
		if u.inUse.CompareAndSwap(current, current+size) {
			return size, true
		}
	}
}

func readBody(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	if r.ContentLength == 0 {
		return nil, io.ErrUnexpectedEOF
	}
	if r.ContentLength < 0 {
		// MaxBytesReader enforces the per-request limit on chunked bodies.
		return io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
	}
	// Go's HTTP server limits fixed-length reads to Content-Length. Read into
	// the final buffer directly instead of building and joining growing chunks.
	body := make([]byte, int(r.ContentLength))
	if _, err := io.ReadFull(r.Body, body); err != nil {
		return nil, err
	}
	return body, nil
}

func bodyFailure(w http.ResponseWriter, err error) {
	var large *http.MaxBytesError
	if errors.As(err, &large) {
		fail(w, http.StatusRequestEntityTooLarge, "请求超过 4 MiB。")
		return
	}
	fail(w, http.StatusBadRequest, "请求正文未完整接收。")
}
