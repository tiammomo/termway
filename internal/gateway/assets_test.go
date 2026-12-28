package gateway

import (
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestPrecompressedAssets(t *testing.T) {
	const path = "/assets/app-0123ABcd.css"
	files := fstest.MapFS{
		path[1:]:         {Data: []byte("original")},
		path[1:] + ".gz": {Data: []byte("gzip")},
		path[1:] + ".br": {Data: []byte("brotli")},
	}
	for _, tc := range []struct{ accepts, want, encoding string }{
		{"gzip, br", "brotli", "br"},
		{"gzip;q=0.9,br;q=0.1", "gzip", "gzip"},
		{"gzip;q=0,br;q=0", "original", ""},
		{"br;q=invalid, gzip", "gzip", "gzip"},
		{"br, gzip;q=1", "brotli", "br"},
		{"identity", "original", ""},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Accept-Encoding", tc.accepts)
		if !serveAsset(w, r, files, path) || w.Body.String() != tc.want || w.Header().Get("Content-Encoding") != tc.encoding || w.Header().Get("Vary") != "Accept-Encoding" {
			t.Errorf("%s: got %q, %v", tc.accepts, w.Body.String(), w.Header())
		}
	}
}
