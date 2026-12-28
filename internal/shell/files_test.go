package shell

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestBoundedPreviewAndTail(t *testing.T) {
	if !validPath("/test/订单  明细.txt") {
		t.Fatal("valid path rejected")
	}
	for _, value := range []string{"../x", "//name", "/test/./name", "/a/../b", "/name/", "/a\\b", "/bad\u202ename", "/bad\u0080", "/bad\ufffd"} {
		if validPath(value) {
			t.Errorf("unsafe path %q", value)
		}
	}
	for _, invalid := range [][]byte{{0, 'a'}, {0xff}, []byte("\x1b[0m"), []byte("中")[:2]} {
		if text, _ := previewText(invalid, false); text != nil {
			t.Fatalf("unexpected preview %v", invalid)
		}
	}
	text, n := previewText([]byte("ok中")[:3], true)
	if text == nil || *text != "ok" || n != 2 {
		t.Fatal("broken partial rune")
	}
	snapshot, err := tailSnapshot(append([]byte{0x80, 0xbf}, []byte("\ufeffa\u061cb")...), 8)
	if err != nil || snapshot["text"] != "\ufeffa�b" || snapshot["start"] != uint64(10) || snapshot["end"] != uint64(17) {
		t.Fatalf("bad offsets: %v %v", snapshot, err)
	}
	if _, err := tailSnapshot([]byte{0, 1}, 0); err == nil {
		t.Fatal("accepted binary log")
	}
}

// A scripted channel verifies that the client only emits read requests,
// checks the FSTAT size and closes a handle even when the peer rejects a read.
type exchange struct {
	op, kind byte
	body     []byte
}
type fixture struct {
	bytes.Buffer
	t        *testing.T
	script   []exchange
	index    int
	requests [][]byte
}

func (f *fixture) Write(b []byte) (int, error) {
	f.t.Helper()
	if f.index >= len(f.script) || len(b) < 9 {
		f.t.Fatalf("unexpected request %d", f.index)
	}
	step := f.script[f.index]
	f.index++
	if b[4] != step.op || binary.BigEndian.Uint32(b[5:]) != uint32(f.index) {
		f.t.Fatal("bad request sequence")
	}
	if step.op == fxpOpen && binary.BigEndian.Uint32(b[len(b)-8:]) != 1 {
		f.t.Fatal("file not opened read-only")
	}
	f.requests = append(f.requests, bytes.Clone(b))
	header := make([]byte, 9)
	binary.BigEndian.PutUint32(header, uint32(len(step.body)+5))
	header[4] = step.kind
	copy(header[5:], b[5:9])
	f.Buffer.Write(header)
	f.Buffer.Write(step.body)
	return len(b), nil
}
func u32(v uint32) []byte { return binary.BigEndian.AppendUint32(nil, v) }
func statPacket(size uint64, mode uint32) []byte {
	return ssh.Marshal(struct {
		Flags uint32
		Size  uint64
		Mode  uint32
	}{5, size, mode})
}
func readScript(t *testing.T, size uint64, steps ...exchange) (*sftpReader, *fixture) {
	a := statPacket(size, 0100644)
	mock := &fixture{t: t, script: append([]exchange{
		{fxpLstat, fxpAttrs, a},
		{fxpOpen, fxpHandle, ssh.Marshal(argument{"handle"})},
		{fxpFstat, fxpAttrs, a},
	}, steps...)}
	mock.script = append(mock.script, exchange{fxpClose, fxpStatus, u32(0)})
	return &sftpReader{channel: mock}, mock
}
func TestReadOnlyBoundsAndCleanup(t *testing.T) {
	for _, step := range []struct {
		action    string
		size      uint64
		errorHint string
		reads     []exchange
	}{
		{"download", downloadLimit + 1, "2 MiB", nil},
		{"tail", 8, "截断", []exchange{{fxpRead, fxpStatus, u32(1)}}},
		{"preview", 8, "权限", []exchange{{fxpRead, fxpStatus, u32(3)}}},
		{"download", 0, "大小发生变化", []exchange{{fxpRead, fxpData, ssh.Marshal(argument{"x"})}, {fxpRead, fxpStatus, u32(1)}}},
	} {
		r, m := readScript(t, step.size, step.reads...)
		_, err := r.read("/example", step.action)
		if err == nil || !strings.Contains(err.Error(), step.errorHint) {
			t.Fatalf("expected %q, got %v", step.errorHint, err)
		}
		if step.size > downloadLimit && len(m.requests) != 1 || step.size <= downloadLimit && m.index != len(m.script) {
			t.Fatal("unexpected handle lifetime")
		}
	}
	m := &fixture{t: t, script: []exchange{{fxpLstat, fxpAttrs, statPacket(10, 0120777)}}}
	if _, err := (&sftpReader{channel: m}).read("/link", "preview"); err == nil {
		t.Fatal("opened symbolic link")
	}
}
func TestTailUsesFinalWindow(t *testing.T) {
	chunk := ssh.Marshal(argument{strings.Repeat("x", 32768)})
	r, m := readScript(t, previewLimit+127, exchange{fxpRead, fxpData, chunk}, exchange{fxpRead, fxpData, chunk})
	out, err := r.read("/log", "tail")
	if err != nil || out["start"] != uint64(127) || len(out["text"].(string)) != previewLimit {
		t.Fatal("invalid tail", err)
	}
	first := m.requests[3]
	if binary.BigEndian.Uint64(first[len(first)-12:]) != 127 {
		t.Fatal("tail did not seek to FSTAT size minus limit")
	}
}
func TestLimitedDirectory(t *testing.T) {
	entry := func(name string) []byte {
		out := ssh.Marshal(struct{ Name, Long string }{name, name})
		return append(out, statPacket(123, 0100644)...)
	}
	batch := u32(maxEntries + 1)
	for i := range maxEntries + 1 {
		batch = append(batch, entry("item"+string(rune(0x4e00+i)))...)
	}
	m := &fixture{t: t, script: []exchange{
		{fxpRealpath, fxpName, append(u32(1), entry("/test")...)},
		{fxpOpendir, fxpHandle, ssh.Marshal(argument{"handle"})},
		{fxpReaddir, fxpName, batch},
		{fxpClose, fxpStatus, u32(0)},
	}}
	out, err := (&sftpReader{channel: m}).list(".")
	if err != nil || out["path"] != "/test" || out["truncated"] != true || len(out["entries"].([]fileEntry)) != maxEntries {
		t.Fatal("directory was not bounded", err)
	}
}
func TestFileChannelRetirement(t *testing.T) {
	f := newFiles(context.Background())
	lastCtx, cancel := context.WithCancel(f.ctx)
	first := &task{"reused", lastCtx, cancel}
	f.active = first
	f.outstanding = 1
	f.dispatch(fileRequest{"reused", "cancel", ""}, transferFrame{}, true)
	if !errors.Is(lastCtx.Err(), context.Canceled) || f.active != nil {
		t.Fatal("task not cancelled")
	}
	f.lastTail = time.Now()
	for _, req := range []fileRequest{{"x", "write", "/x"}, {"x", "download", "/../x"}, {"x", "tail", "/log"}} {
		if f.dispatch(req, transferFrame{}, false)["error"] == nil {
			t.Fatal("unbounded operation")
		}
	}
	ctx, end := context.WithTimeout(f.ctx, 0)
	f.active = &task{"reused", ctx, end}
	if f.finish(result{task: first, err: io.EOF}) != nil || f.active == nil {
		t.Fatal("stale result completed a different task")
	}
	if !strings.Contains(f.expire()["error"].(string), "超时") || f.active != nil {
		t.Fatal("missing timeout")
	}
}
