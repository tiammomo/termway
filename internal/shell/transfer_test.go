package shell

import (
	"context"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestTransferConfirmationScopeAndLimits(t *testing.T) {
	f := newFiles(t.Context())
	req := fileRequest{"ui-1", "prepare", "/dir"}
	n := uint32(42)
	meta := transferFrame{Name: "数据 1.bin", Size: &n}
	reject := func(req fileRequest, frame transferFrame) {
		t.Helper()
		if f.dispatch(req, frame, false)["error"] == nil || f.active != nil || f.outstanding != 0 {
			t.Fatal("unauthorized transfer", req)
		}
	}
	reject(req, meta) // no listing yet
	f.directory = "/dir"
	for _, name := range []string{"", ".", "..", "dir/name", "a\\b", "x\u202ey", "x\u200dy", "a\u2028b", "a\n", " a", "b ", strings.Repeat("a", 256)} {
		reject(req, transferFrame{Name: name, Size: &n})
	}
	oversize := uint32(transferLimit + 1)
	reject(req, transferFrame{Name: "test", Size: &oversize})
	reject(req, transferFrame{Name: "test"})
	confirmation := f.dispatch(req, meta, false)
	meta.Ticket = confirmation["ticket"].(string)
	commit := fileRequest{req.ID, "upload", req.Path}
	if !f.permit.matches(commit, meta) {
		t.Fatal("valid confirmation rejected")
	}
	reject(fileRequest{"ui-2", "upload", req.Path}, meta)
	reject(commit, meta)
	meta.Ticket = f.dispatch(req, meta, false)["ticket"].(string)
	f.permit.expires = time.Now().Add(-time.Second)
	reject(commit, meta)
	meta.Ticket = f.dispatch(req, meta, false)["ticket"].(string)
	meta.Name = "changed"
	reject(commit, meta)
	meta.Ticket = f.dispatch(req, meta, false)["ticket"].(string)
	f.dispatch(fileRequest{req.ID, "cancel", ""}, transferFrame{}, false)
	reject(commit, meta)
}

func TestPublishAcknowledgementAndOrdering(t *testing.T) {
	f := newFiles(t.Context())
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	f.active = &task{id: "upload", ctx: ctx, cancel: cancel}
	pipe := &uploadPipe{permit: &uploadPermit{size: 3, ticket: "one"}, chunks: make(chan []byte, 1), commit: make(chan struct{})}
	f.upload = pipe
	send := func(action, id, ticket string) {
		f.dispatch(fileRequest{id, action, ""}, transferFrame{Ticket: ticket}, false)
	}
	send("publish", "upload", "one")
	pipe.publishing = true
	send("publish", "other", "one")
	send("publish", "upload", "other")
	select {
	case <-pipe.commit:
		t.Fatal("premature publish")
	default:
	}
	send("publish", "upload", "one")
	select {
	case <-pipe.commit:
	default:
		t.Fatal("no acknowledgment")
	}
	send("publish", "upload", "one") // replay must not close the channel twice
	pipe.ready = true
	if f.deliver(transferFrame{Offset: 1, Chunk: []byte{0, 1, 2}})["error"] == nil ||
		f.active != nil || f.upload != nil || ctx.Err() == nil {
		t.Fatal("accepted out of order chunk")
	}
}

func TestBoundedSFTPStream(t *testing.T) {
	m := &fixture{t: t, script: []exchange{{fxpLstat, fxpAttrs, statPacket(transferLimit+1, 0100644)}}}
	s := &sftpReader{channel: m}
	if _, err := s.stream("/huge", nil); err == nil {
		t.Fatal("opened oversize file")
	}
	a := statPacket(1, 0100644)
	r, _ := readScript(t, 1,
		exchange{fxpRead, fxpData, ssh.Marshal(argument{"x"})}, exchange{fxpFstat, fxpAttrs, a}, exchange{fxpRead, fxpData, ssh.Marshal(argument{"y"})})
	reports := 0
	result, err := r.stream("/grew", func(data payload) error { reports++; return nil })
	if reports != 1 || result != nil || err == nil || !strings.Contains(err.Error(), "大小") {
		t.Fatal("did not detect growth")
	}
}

func TestJumpTrustCannotBeReusedForTarget(t *testing.T) {
	p := localPeer(t)
	ws := page(t).socket(t)
	write(t, ws, payload{
		"type": "connect", "host": "private.invalid", "port": 22, "username": "user", "auth": "password",
		"password": "ephemeral", "cols": 80, "rows": 24, "jump": p.message,
	})
	prompt := readEvent(t, ws, "verify")
	if prompt["jump"] != true || prompt["fingerprint"] != p.pin {
		t.Fatal("missing jump prompt")
	}
	write(t, ws, payload{"type": "trust", "fingerprint": p.pin, "trustJump": false})
	readEvent(t, ws, "error")
	p.wait(t)
	if p.attempts.Load() != 0 {
		t.Fatal("sent jump credentials on target confirmation")
	}
}

func TestDownloadWindowIsBoundToTransferAndOffset(t *testing.T) {
	f := newFiles(t.Context())
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	task := &task{id: "requested", ctx: ctx, cancel: cancel}
	f.active = task
	f.idle = time.NewTimer(transferIdle)
	defer f.idle.Stop()
	d := &downloadWindow{ack: make(chan struct{}, 1)}
	f.download = d
	f.finish(result{task: task, data: payload{"phase": "data", "offset": uint64(0), "data": []byte{1, 2, 3}}, progress: true})
	received := func(id string, n uint32) payload {
		return f.dispatch(fileRequest{id, "received", ""}, transferFrame{Offset: n}, false)
	}
	received("other", 3)
	if d.next != 3 || len(d.ack) != 0 {
		t.Fatal("another request released the window")
	}
	received(task.id, 3)
	if d.next != 0 || len(d.ack) != 1 {
		t.Fatal("missing acknowledgment")
	}
	if received(task.id, 3)["error"] == nil || f.active != nil || f.download != nil || f.idleDeadline() != nil || ctx.Err() == nil {
		t.Fatal("duplicate acknowledgment accepted")
	}
}

func TestDownloadRejectsStaleSizesAndLegacyOversize(t *testing.T) {
	small := uint32(1)
	large := uint32(transferLimit)
	for _, test := range []struct {
		actual   uint64
		selected *uint32
	}{
		{2, &small}, {legacyLimit + 1, nil}, {transferLimit + 1, &large},
	} {
		m := &fixture{t: t, script: []exchange{{fxpLstat, fxpAttrs, statPacket(test.actual, 0100644)}}}
		reader := sftpReader{channel: m}
		if _, err := reader.streamSized("/selected", test.selected, nil); err == nil {
			t.Fatal("opened a different file size")
		}
	}
}

func TestTransferCancelsIdleWindow(t *testing.T) {
	f := newFiles(t.Context())
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	f.active = &task{id: "waiting", ctx: ctx, cancel: cancel}
	f.download = &downloadWindow{ack: make(chan struct{}, 1)}
	f.idle = time.NewTimer(0)
	select {
	case <-f.idleDeadline():
		if f.expire()["id"] != "waiting" || f.download != nil || f.idleDeadline() != nil || ctx.Err() == nil {
			t.Fatal("idle window survived expiry")
		}
	case <-time.After(time.Second):
		t.Fatal("timeout disabled")
	}
}
