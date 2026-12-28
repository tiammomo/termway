package shell

import (
	"context"
	"crypto/rand"
	"path"
	"strings"
	"time"
	"unicode"
)

const (
	transferLimit     = 1 << 30
	legacyLimit       = 8 << 20
	windowSize        = 256 << 10
	transferDuration  = 2 * time.Hour
	transferIdle      = 60 * time.Second
	blockSize         = 32 << 10
	transferTimeout   = 2 * time.Minute
	hardlinkExtension = "hardlink@openssh.com"
)

type transferFrame struct {
	Name   string  `json:"name"`
	Size   *uint32 `json:"size"`
	Ticket string  `json:"ticket"`
	Offset uint32  `json:"offset"`
	Chunk  []byte  `json:"chunk"`
}

type uploadPermit struct {
	id, ticket, dir, name string
	size                  uint32
	expires               time.Time
}

func (p *uploadPermit) matches(req fileRequest, frame transferFrame) bool {
	return p.id == req.ID && p.ticket == frame.Ticket && p.dir == req.Path && p.name == frame.Name &&
		frame.Size != nil && p.size == *frame.Size && time.Now().Before(p.expires)
}

func (f *fileService) prepare(req fileRequest, frame transferFrame) payload {
	f.permit = nil
	name := frame.Name
	if !validName(name) || len(name) > 255 || strings.TrimSpace(name) != name ||
		strings.ContainsAny(name, "\u2028\u2029") || strings.IndexFunc(name, func(r rune) bool { return unicode.Is(unicode.Cf, r) }) >= 0 ||
		!validPath(path.Join(req.Path, name)) || strings.Count(req.Path, "/") > 64 {
		return failure(req.ID, "请检查文件名，不能包含路径、控制字符或首尾空白。")
	}
	if frame.Size == nil || *frame.Size > transferLimit {
		return failure(req.ID, "单个文件不能超过 1 GiB。")
	}
	// One confirmation per tab. Selecting a file never contacts the remote.
	f.permit = &uploadPermit{
		id: req.ID, ticket: rand.Text(), dir: req.Path, name: name, size: *frame.Size, expires: time.Now().Add(transferTimeout),
	}
	return payload{"type": "files", "id": req.ID, "phase": "confirm", "ticket": f.permit.ticket}
}

type uploadPipe struct {
	permit *uploadPermit
	chunks chan []byte
	commit chan struct{}
	// Only the WebSocket dispatch loop advances this window.
	ready      bool
	publishing bool
	offset     uint32
}

func (f *fileService) deliver(frame transferFrame) payload {
	p := f.upload
	if p.ready && frame.Offset == p.offset && len(frame.Chunk) > 0 &&
		uint32(len(frame.Chunk)) == min(blockSize, p.permit.size-p.offset) {
		select {
		case p.chunks <- frame.Chunk:
			p.ready = false
			p.offset += uint32(len(frame.Chunk))
			return nil
		default:
		}
	}
	id := f.active.id
	f.retire()
	return failure(id, "上传分片不完整或顺序异常，已中止。")
}

func hasHardlink(version packet) bool {
	for len(version) > 0 {
		name, err := version.field()
		if err != nil {
			return false
		}
		value, err := version.field()
		if err != nil {
			return false
		}
		if string(name) == hardlinkExtension && string(value) == "1" {
			return true
		}
	}
	return false
}

func (s *sftpReader) directory(dir string) error {
	// Check every ancestor. The path came from a previous successful REALPATH
	// and directory listing, not a destination typed in an upload request.
	var current string
	if dir == "/" {
		return nil
	}
	for part := range strings.SplitSeq(dir[1:], "/") {
		current += "/" + part
		a, err := s.exchange(fxpLstat, fxpAttrs, argument{current})
		if err != nil {
			return err
		}
		attr, err := a.attrs()
		if err != nil || attr.Kind != "dir" {
			return fileError("目标目录包含链接或已发生变化，请重新打开。")
		}
	}
	return nil
}

func (s *sftpReader) upload(ctx context.Context, pipe *uploadPipe, report func(payload) error) (reply payload, err error) {
	p := pipe.permit
	if err = s.directory(p.dir); err != nil {
		return nil, err
	}
	target := path.Join(p.dir, p.name)
	// Early check for clearer error text. Only the hard link below publishes
	// the file. A pre-check followed by a normal rename can overwrite a race.
	if _, err = s.exchange(fxpLstat, fxpAttrs, argument{target}); err != missing {
		if err != nil {
			return nil, err
		}
		return nil, fileError("目标目录已有同名文件或链接，请更换文件名。")
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	tmp := path.Join(p.dir, ".modesk-"+rand.Text()+".part")
	// SSH_FXF_WRITE | SSH_FXF_CREAT | SSH_FXF_EXCL. Never truncate an
	// existing path. Only this newly-created temporary may be unlinked.
	r, err := s.exchange(fxpOpen, fxpHandle, struct {
		Path                string
		PFlags, Attrs, Mode uint32
	}{tmp, 0x2a, 4, 0600})
	if err != nil {
		return nil, fileError("无法新建临时文件，请检查写入权限和可用空间。")
	}
	defer func() {
		if e := s.directory(p.dir); e == nil {
			if _, e = s.exchange(fxpRemove, fxpStatus, argument{tmp}); e == nil || e == missing {
				return
			}
		}
		if err == nil {
			reply["warning"] = "已上传，但临时文件未能清理。请核对 " + tmp
		} else {
			err = fileError("传输未完成，请检查临时文件 " + tmp)
		}
	}()
	raw, err := r.field()
	if err != nil || len(raw) == 0 || len(raw) > 256 || len(r) != 0 {
		return nil, malformed
	}
	handle := string(raw)
	writeErr := s.writeChunks(ctx, handle, pipe, report)
	_, closeErr := s.exchange(fxpClose, fxpStatus, argument{handle})
	if writeErr != nil {
		return nil, writeErr
	}
	if closeErr != nil {
		return nil, closeErr
	}
	if err = s.directory(p.dir); err != nil {
		return nil, err
	}
	size, err := s.stat(fxpLstat, tmp, false)
	if err != nil || size == nil || *size != uint64(p.size) {
		return nil, fileError("临时文件校验失败，未发布目标文件。")
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if err = report(payload{"phase": "publishing"}); err != nil {
		return nil, err
	}
	// Do not publish if the browser cancelled or left while the final
	// block was being flushed. This acknowledgment follows all cancel
	// events on the same WebSocket and never opens another write path.
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-pipe.commit:
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	_, err = s.exchange(fxpExtended, fxpStatus, struct{ Extension, From, To string }{hardlinkExtension, tmp, target})
	if err != nil {
		return nil, fileError("未确认文件创建成功。请检查同名文件、目录权限及硬链接支持。")
	}
	return payload{"phase": "complete", "size": p.size}, nil
}

func (s *sftpReader) writeChunks(ctx context.Context, handle string, pipe *uploadPipe, report func(payload) error) error {
	for n := uint32(0); n < pipe.permit.size; {
		want := min(blockSize, pipe.permit.size-n)
		if err := report(payload{"phase": "chunk", "offset": n, "length": want}); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case data := <-pipe.chunks:
			if err := ctx.Err(); err != nil {
				return err
			}
			if uint32(len(data)) != want {
				return malformed
			}
			if _, err := s.exchange(fxpWrite, fxpStatus, struct {
				Handle string
				Offset uint64
				Data   []byte
			}{handle, uint64(n), data}); err != nil {
				return err
			}
			n += want
		}
	}
	return nil
}

// Stream a bounded number of chunks directly to the local socket. Neither
// the SFTP channel nor JSON encoder retains a complete large download.
func (s *sftpReader) stream(source string, report func(payload) error) (payload, error) {
	return s.streamSized(source, nil, report)
}

// The browser chooses its destination using the size from the directory.
// Refuse changes before the first block, including growth past the memory
// threshold. Clients without flow control keep their original 8 MiB limit.
func (s *sftpReader) streamSized(source string, selected *uint32, report func(payload) error) (payload, error) {
	const limitError = fileError("仅支持下载已知大小且不超过 1 GiB 的普通文件。")
	const changed = fileError("文件大小发生变化，请刷新后重试。")
	expected, err := s.stat(fxpLstat, source, false)
	if err != nil {
		return nil, err
	}
	if expected == nil || *expected > transferLimit || selected == nil && *expected > legacyLimit {
		return nil, limitError
	}
	if selected != nil && uint64(*selected) != *expected {
		return nil, changed
	}
	return s.withHandle(source, false, func(handle string) (payload, error) {
		size, err := s.stat(fxpFstat, handle, false)
		if err != nil {
			return nil, err
		}
		if size == nil || *size != *expected {
			return nil, changed
		}
		for offset := uint64(0); offset < *size; {
			want := min(windowSize, *size-offset)
			data, err := s.readAt(handle, offset, int(want), false)
			if err != nil {
				return nil, err
			}
			if uint64(len(data)) != want {
				return nil, changed
			}
			if err = report(payload{"phase": "data", "offset": offset, "size": *size, "data": data}); err != nil {
				return nil, err
			}
			offset += want
		}
		end, err := s.stat(fxpFstat, handle, false)
		if err != nil {
			return nil, err
		}
		if end == nil || *end != *size {
			return nil, changed
		}
		extra, err := s.readAt(handle, *size, 1, false)
		if err != nil {
			return nil, err
		}
		if len(extra) != 0 {
			return nil, changed
		}
		return payload{"phase": "complete", "size": *size}, nil
	})
}
