package gateway

import (
	"io"
	"io/fs"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

var versioned = regexp.MustCompile(`-[a-zA-Z0-9_-]{8}\.[a-z0-9]+$`)

func encodingQuality(header, name string) float64 {
	for _, item := range strings.Split(header, ",") {
		coding, param, hasParam := strings.Cut(item, ";")
		if !strings.EqualFold(strings.TrimSpace(coding), name) {
			continue
		}
		if !hasParam {
			return 1
		}
		key, value, _ := strings.Cut(param, "=")
		q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
		if strings.EqualFold(strings.TrimSpace(key), "q") && err == nil && q > 0 && q <= 1 {
			return q
		}
	}
	return 0
}

// Stream the embedded representation directly. No per-request copy of the
// whole editor bundle, and no compression work while serving the UI.
func serveAsset(w http.ResponseWriter, r *http.Request, assets fs.FS, path string) bool {
	ext := path[strings.LastIndexByte(path, '.')+1:]
	h := w.Header()
	immutable := versioned.MatchString(path)
	var file fs.File
	encoding := ""
	if immutable && (ext == "js" || ext == "css") {
		h.Set("Vary", "Accept-Encoding")
		header := r.Header.Get("Accept-Encoding")
		formats := [2]struct {
			name, suffix string
			quality      float64
		}{{"br", ".br", encodingQuality(header, "br")}, {"gzip", ".gz", encodingQuality(header, "gzip")}}
		if formats[1].quality > formats[0].quality {
			formats[0], formats[1] = formats[1], formats[0]
		}
		for _, format := range formats {
			if format.quality > 0 {
				file, _ = assets.Open(path[1:] + format.suffix)
				if file != nil {
					encoding = format.name
					break
				}
			}
		}
	}
	if file == nil {
		var err error
		file, err = assets.Open(path[1:])
		if err != nil {
			return false
		}
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	if encoding != "" {
		h.Set("Content-Encoding", encoding)
	}
	if immutable {
		h.Set("Cache-Control", "private, max-age=31536000, immutable")
	}
	h.Set("Content-Type", types[ext])
	h.Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, file)
	}
	return true
}
