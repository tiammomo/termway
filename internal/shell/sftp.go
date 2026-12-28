package shell

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"time"

	"golang.org/x/crypto/ssh"
)

// SFTP v3, one outstanding request per channel. Reading a directory via a
// whole-directory API would allocate all remote entries before our 500-item
// cap can take effect. Regular reads never open a writable handle. The explicit upload
// path uses a separate exclusive-create implementation in transfer.go.
const (
	fxpInit     byte = 1
	fxpVersion  byte = 2
	fxpOpen     byte = 3
	fxpClose    byte = 4
	fxpRead     byte = 5
	fxpWrite    byte = 6
	fxpRemove   byte = 13
	fxpExtended byte = 200
	fxpLstat    byte = 7
	fxpFstat    byte = 8
	fxpOpendir  byte = 11
	fxpReaddir  byte = 12
	fxpRealpath byte = 16
	fxpStatus   byte = 101
	fxpHandle   byte = 102
	fxpData     byte = 103
	fxpName     byte = 104
	fxpAttrs    byte = 105
	packetLimit      = 256 << 10
)

const missing = fileError("文件或目录已不存在，请刷新列表。")

var malformed = errors.New("无效的 SFTP 回复")

type fileError string

func (e fileError) Error() string { return string(e) }

type sftpReader struct {
	channel io.ReadWriter
	id      uint32
}

func (s *sftpReader) exchange(op, want byte, args any) (packet, error) {
	s.id++
	id := s.id
	if op == fxpInit {
		id = 3
	}
	frame := make([]byte, 9)
	frame[4] = op
	binary.BigEndian.PutUint32(frame[5:], id)
	if args != nil {
		frame = append(frame, ssh.Marshal(args)...)
	}
	binary.BigEndian.PutUint32(frame, uint32(len(frame)-4))
	if _, err := s.channel.Write(frame); err != nil {
		return nil, err
	}
	if _, err := io.ReadFull(s.channel, frame[:9]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(frame)
	if n < 5 || n > packetLimit || binary.BigEndian.Uint32(frame[5:]) != id {
		return nil, malformed
	}
	reply := make(packet, n-5)
	if _, err := io.ReadFull(s.channel, reply); err != nil {
		return nil, err
	}
	if frame[4] == fxpStatus {
		if len(reply) < 4 {
			return nil, malformed
		}
		switch binary.BigEndian.Uint32(reply) {
		case 0:
			if want == fxpStatus {
				return nil, nil
			}
		case 1:
			if op == fxpRead || op == fxpReaddir {
				return nil, errFileEOF
			}
		case 2:
			return nil, missing
		case 3:
			return nil, fileError("当前账号没有相应访问权限。")
		}
		return nil, malformed
	}
	if frame[4] != want {
		return nil, malformed
	}
	return reply, nil
}

// Distinguish protocol EOF from a dropped underlying SSH channel.
var errFileEOF = errors.New("文件结束")

type packet []byte

func (p *packet) take(n uint32) ([]byte, error) {
	if uint64(n) > uint64(len(*p)) {
		return nil, malformed
	}
	v := (*p)[:n]
	*p = (*p)[n:]
	return v, nil
}

func (p *packet) number() (uint32, error) {
	v, err := p.take(4)
	if err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint32(v), nil
}

func (p *packet) field() ([]byte, error) {
	n, err := p.number()
	if err != nil {
		return nil, err
	}
	return p.take(n)
}

type attrs struct {
	Kind     string  `json:"kind"`
	Size     *uint64 `json:"size"`
	Modified *uint32 `json:"modified"`
}

func (p *packet) attrs() (attrs, error) {
	a := attrs{Kind: "special"}
	flags, err := p.number()
	if err != nil || flags & ^uint32(0x8000000f) != 0 {
		return a, malformed
	}
	if flags&1 != 0 {
		raw, err := p.take(8)
		if err != nil {
			return a, err
		}
		v := binary.BigEndian.Uint64(raw)
		if v < 1<<53 {
			a.Size = &v
		} // JavaScript Number.MAX_SAFE_INTEGER
	}
	if flags&2 != 0 {
		if _, err := p.take(8); err != nil {
			return a, err
		}
	}
	if flags&4 != 0 {
		mode, err := p.number()
		if err != nil {
			return a, err
		}
		switch mode & 0170000 {
		case 0040000:
			a.Kind = "dir"
		case 0100000:
			a.Kind = "file"
		case 0120000:
			a.Kind = "link"
		}
	}
	if flags&8 != 0 {
		times, err := p.take(8)
		if err != nil {
			return a, err
		}
		mtime := binary.BigEndian.Uint32(times[4:])
		a.Modified = &mtime
	}
	if flags&0x80000000 != 0 {
		count, err := p.number()
		if err != nil || count > uint32(len(*p)/8) {
			return a, malformed
		}
		for range count {
			if _, err := p.field(); err != nil {
				return a, err
			}
			if _, err := p.field(); err != nil {
				return a, err
			}
		}
	}
	return a, nil
}

type fileEntry struct {
	Name string `json:"name"`
	attrs
}

func (p *packet) entry() (fileEntry, error) {
	name, err := p.field()
	if err != nil {
		return fileEntry{}, err
	}
	if _, err := p.field(); err != nil {
		return fileEntry{}, err
	} // longname is display-only
	a, err := p.attrs()
	return fileEntry{Name: string(name), attrs: a}, err
}

type argument struct{ Value string }

func (s *sftpReader) withHandle(path string, directory bool, fn func(handle string) (payload, error)) (payload, error) {
	var reply packet
	var err error
	if directory {
		reply, err = s.exchange(fxpOpendir, fxpHandle, argument{path})
	} else {
		reply, err = s.exchange(fxpOpen, fxpHandle, struct {
			Path          string
			PFlags, Attrs uint32
		}{path, 1, 0})
	}
	if err != nil {
		return nil, err
	}
	raw, err := reply.field()
	if err != nil || len(raw) > 256 || len(reply) != 0 {
		return nil, malformed
	}
	handle := string(raw)
	result, operationErr := fn(handle)
	_, closeErr := s.exchange(fxpClose, fxpStatus, argument{handle})
	if operationErr != nil {
		return nil, operationErr
	}
	return result, closeErr
}

func (s *sftpReader) list(requested string) (payload, error) {
	reply, err := s.exchange(fxpRealpath, fxpName, argument{requested})
	if err != nil {
		return nil, err
	}
	count, err := reply.number()
	if err != nil || count != 1 {
		return nil, malformed
	}
	entry, err := reply.entry()
	if err != nil || !validPath(entry.Name) {
		return nil, fileError("无法显示此目录路径。")
	}
	return s.withHandle(entry.Name, true, func(handle string) (payload, error) {
		entries := make([]fileEntry, 0)
		seen := make(map[string]bool)
		skipped := 0
		truncated := true
	outer:
		for round := 0; round <= maxEntries; round++ {
			batch, err := s.exchange(fxpReaddir, fxpName, argument{handle})
			if err == errFileEOF {
				truncated = false
				break
			}
			if err != nil {
				return nil, err
			}
			n, err := batch.number()
			if err != nil || n > uint32(len(batch)/12) {
				return nil, malformed
			}
			for range n {
				if len(entries)+skipped >= maxEntries {
					break outer
				}
				item, err := batch.entry()
				if err != nil {
					return nil, err
				}
				name := item.Name
				if name == "." || name == ".." {
					continue
				}
				if !validName(name) || len(name) > 255 || seen[name] {
					skipped++
					continue
				}
				seen[name] = true
				entries = append(entries, item)
			}
			if len(batch) != 0 {
				return nil, malformed
			}
		}
		return payload{"path": entry.Name, "entries": entries, "skipped": skipped, "truncated": truncated}, nil
	})
}

func (s *sftpReader) stat(op byte, value string, download bool) (*uint64, error) {
	reply, err := s.exchange(op, fxpAttrs, argument{value})
	if err != nil {
		return nil, err
	}
	a, err := reply.attrs()
	if err != nil {
		return nil, err
	}
	if a.Kind != "file" {
		return nil, fileError("只支持读取普通文件。")
	}
	if download && (a.Size == nil || *a.Size > downloadLimit) {
		return nil, fileError("仅支持下载已知大小且不超过 2 MiB 的文件。")
	}
	return a.Size, nil
}

func (s *sftpReader) readAt(handle string, base uint64, limit int, tail bool) ([]byte, error) {
	data := make([]byte, 0, limit)
	// Bound requests even if a peer returns just a byte on every read.
	maxReads := max(64, limit/1024)
	for round := 0; len(data) < limit; round++ {
		if round >= maxReads {
			return nil, fileError("服务器分片过小，请稍后重试。")
		}
		want := min(limit-len(data), 32768)
		reply, err := s.exchange(fxpRead, fxpData, struct {
			Handle string
			Offset uint64
			Length uint32
		}{
			handle, base + uint64(len(data)), uint32(want),
		})
		if err == errFileEOF {
			break
		}
		if err != nil {
			return nil, err
		}
		chunk, err := reply.field()
		if err != nil || len(chunk) > want || len(reply) != 0 {
			return nil, malformed
		}
		if len(chunk) == 0 {
			break
		}
		data = append(data, chunk...)
	}
	if tail && len(data) != limit {
		return nil, fileError("读取期间文件可能被截断或轮转，请重新读取末尾。")
	}
	return data, nil
}

func (s *sftpReader) read(path, action string) (payload, error) {
	download := action == "download"
	if _, err := s.stat(fxpLstat, path, download); err != nil {
		return nil, err
	}
	return s.withHandle(path, false, func(handle string) (payload, error) {
		size, err := s.stat(fxpFstat, handle, download)
		if err != nil {
			return nil, err
		}
		if action == "tail" {
			if size == nil {
				return nil, fileError("文件大小未知，无法定位日志末尾。")
			}
			n := min(*size, previewLimit)
			start := *size - n
			data, err := s.readAt(handle, start, int(n), true)
			if err != nil {
				return nil, err
			}
			return tailSnapshot(data, start)
		}
		// The extra byte detects a file which grew after FSTAT.
		limit := previewLimit
		if download {
			limit = downloadLimit
		}
		data, err := s.readAt(handle, 0, limit+1, false)
		if err != nil {
			return nil, err
		}
		if download {
			if uint64(len(data)) != *size {
				return nil, fileError("文件大小发生变化，请刷新后重试。")
			}
			return payload{"data": data}, nil // encoding/json emits base64
		}
		truncated := len(data) > limit
		text, _ := previewText(data[:min(len(data), limit)], truncated)
		return payload{"size": size, "truncated": truncated, "text": text}, nil
	})
}

func readSFTP(ctx context.Context, client *ssh.Client, req fileRequest, upload *uploadPipe, selected *uint32, report func(payload) error) (payload, error) {
	const noChannel = fileError("无法打开 SFTP，请检查服务器是否启用了此服务。")
	ch, requests, err := client.OpenChannel("session", nil)
	if err != nil {
		return nil, noChannel
	}
	// The SSH transport and PTY belong to the tab. Only this channel is
	// closed on cancellation. Cap outstanding handshakes in the dispatcher.
	finished := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		if upload != nil {
			// Allow a cancelled writer to close and unlink its temporary file.
			// A stalled remote must not monopolize the SFTP channel forever.
			select {
			case <-finished:
				return
			case <-time.After(2 * time.Second):
			}
		}
		ch.Close()
	})
	defer func() {
		close(finished)
		stop()
		ch.Close()
	}()
	go ssh.DiscardRequests(requests)
	go io.Copy(io.Discard, ch.Stderr())
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	ok, err := ch.SendRequest("subsystem", true, ssh.Marshal(argument{"sftp"}))
	if err != nil || !ok {
		return nil, noChannel
	}
	reader := sftpReader{channel: ch}
	version, err := reader.exchange(fxpInit, fxpVersion, nil)
	if err != nil {
		return nil, noChannel
	}
	if upload != nil {
		if !hasHardlink(version) {
			return nil, fileError("此服务器未提供 OpenSSH 硬链接扩展，不能安全新增文件。")
		}
		return reader.upload(ctx, upload, report)
	}
	if req.Action == "stream" {
		return reader.streamSized(req.Path, selected, report)
	}
	if req.Action == "list" {
		return reader.list(req.Path)
	}
	return reader.read(req.Path, req.Action)
}
