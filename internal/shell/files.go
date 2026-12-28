package shell

import (
	"context"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/tiammomo/termway/internal/governance"
	"golang.org/x/crypto/ssh"
)

const (
	previewLimit  = 64 << 10
	downloadLimit = 2 << 20
	maxEntries    = 500
	tailInterval  = time.Second
)

var requestID = regexp.MustCompile(`^[a-zA-Z0-9-]{1,64}$`)

func validName(s string) bool {
	if s == "" || s == "." || s == ".." || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r == '/' || r == '\\' || r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return false
		}
	}
	return true
}

func validPath(path string) bool {
	if path == "/" {
		return true
	}
	if !strings.HasPrefix(path, "/") || units(path) > 4096 {
		return false
	}
	for segment := range strings.SplitSeq(path[1:], "/") {
		if !validName(segment) {
			return false
		}
	}
	return true
}

// Returned byte length refers to the undecorated text. Never count a masked
// bidi mark as three bytes when calculating offsets in the original log.
func previewText(data []byte, partial bool) (*string, int) {
	n := 0
	for n < len(data) {
		if partial && !utf8.FullRune(data[n:]) {
			break
		}
		r, width := utf8.DecodeRune(data[n:])
		if r == utf8.RuneError && width == 1 || unicode.IsControl(r) && r != '\n' && r != '\t' && r != '\r' {
			return nil, 0
		}
		n += width
	}
	text := strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Bidi_Control, r) {
			return utf8.RuneError
		}
		return r
	}, string(data[:n]))
	return &text, n
}

func tailSnapshot(data []byte, base uint64) (payload, error) {
	size := base + uint64(len(data))
	if base > 0 {
		for skipped := 0; skipped < 3 && len(data) > 0 && !utf8.RuneStart(data[0]); skipped++ {
			data = data[1:]
			base++
		}
	}
	text, n := previewText(data, true)
	if text == nil {
		return nil, fileError("末尾包含二进制或非 UTF-8 内容，无法作为日志查看。")
	}
	return payload{"size": size, "start": base, "end": base + uint64(n), "text": *text}, nil
}

type fileRequest struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	Path   string `json:"path"`
}

type task struct {
	id     string
	ctx    context.Context
	cancel context.CancelFunc
}

type result struct {
	task     *task
	data     payload
	err      error
	progress bool
	upload   bool
}

type fileService struct {
	ctx         context.Context
	client      *ssh.Client
	active      *task
	outstanding int
	uploads     int
	lastTail    time.Time
	done        chan result
	timeout     time.Duration
	directory   string
	permit      *uploadPermit
	upload      *uploadPipe
	download    *downloadWindow
	idle        *time.Timer
}

// The dispatch loop owns next. Only a complete, persisted window can
// release the reader. Each transfer gets a separate channel, even if a
// cancelled request ID is reused.
type downloadWindow struct {
	ack  chan struct{}
	next uint32
}

func (f *fileService) retire() {
	f.active.cancel()
	f.active, f.upload, f.download = nil, nil, nil
	if f.idle != nil {
		f.idle.Stop()
		f.idle = nil
	}
}

func (f *fileService) idleDeadline() <-chan time.Time {
	if f.idle == nil {
		return nil
	}
	return f.idle.C
}

func newFiles(ctx context.Context) *fileService {
	return &fileService{ctx: ctx, done: make(chan result), timeout: 20 * time.Second}
}

func failure(id, msg string) payload {
	return payload{"type": "files", "id": id, "error": msg}
}

// Only the WebSocket dispatcher mutates this state. A cancelled request is
// retired by pointer identity so a late reply cannot complete its successor.
func (f *fileService) dispatch(req fileRequest, frame transferFrame, congested bool) payload {
	if !requestID.MatchString(req.ID) {
		return nil
	}
	switch req.Action {
	case "received":
		d := f.download
		if d == nil || f.active == nil || req.ID != f.active.id {
			return nil
		}
		if d.next == 0 || frame.Offset != d.next {
			f.retire()
			return failure(req.ID, "下载分片确认异常，已停止。")
		}
		d.next = 0
		d.ack <- struct{}{}
		return nil
	case "publish":
		p := f.upload
		if p != nil && p.publishing && f.active != nil && req.ID == f.active.id && frame.Ticket == p.permit.ticket {
			p.publishing = false
			close(p.commit)
		}
		return nil
	case "chunk":
		if f.upload == nil || f.active == nil || req.ID != f.active.id {
			return nil
		}
		return f.deliver(frame)
	case "cancel":
		if f.permit != nil && f.permit.id == req.ID {
			f.permit = nil
		}
		if f.active != nil && f.active.id == req.ID {
			f.retire()
		}
		return nil
	case "prepare", "upload":
		if req.Path != f.directory || !validPath(req.Path) {
			return failure(req.ID, "请先打开并确认上传目录。")
		}
	case "list", "tail", "preview", "download", "stream":
		if !validPath(req.Path) && !(req.Action == "list" && req.Path == ".") {
			return failure(req.ID, "文件请求或路径无效。")
		}
	default:
		return failure(req.ID, "文件请求或路径无效。")
	}
	switch {
	case congested:
		return failure(req.ID, "终端输出繁忙，请稍后重试。")
	case f.active != nil:
		return failure(req.ID, "SFTP 通道忙，请稍后重试。")
	case f.outstanding >= 2:
		return failure(req.ID, "SFTP 未响应。请稍后重试或重新连接。")
	}
	if req.Action == "prepare" {
		return f.prepare(req, frame)
	}
	var pipe *uploadPipe
	permit := f.permit
	f.permit = nil
	if req.Action == "upload" {
		if permit == nil || !permit.matches(req, frame) {
			return failure(req.ID, "上传确认已失效，请重新选择文件。")
		}
		pipe = &uploadPipe{chunks: make(chan []byte, 1), commit: make(chan struct{}), permit: permit}
		f.uploads++
		f.upload = pipe
	}
	if req.Action == "list" {
		f.directory = ""
	}
	if req.Action == "tail" {
		if time.Since(f.lastTail) < tailInterval {
			return failure(req.ID, "读取过于频繁，请稍后重试。")
		}
		f.lastTail = time.Now()
	}
	limit := f.timeout
	if pipe != nil || req.Action == "stream" {
		limit = transferDuration
		f.idle = time.NewTimer(transferIdle)
	}
	var download *downloadWindow
	if req.Action == "stream" && frame.Size != nil {
		download = &downloadWindow{ack: make(chan struct{}, 1)}
		f.download = download
	}
	ctx, cancel := context.WithTimeout(f.ctx, limit)
	current := &task{id: req.ID, ctx: ctx, cancel: cancel}
	f.active = current
	f.outstanding++
	go func() {
		report := func(data payload) error {
			select {
			case f.done <- result{task: current, data: data, progress: true}:
				if download != nil {
					select {
					case <-ctx.Done():
						return ctx.Err()
					case <-download.ack:
					}
				}
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		data, err := auditedTransfer(ctx, req.Action, func() (payload, error) {
			return readSFTP(ctx, f.client, req, pipe, frame.Size, report)
		})
		select {
		case f.done <- result{task: current, data: data, err: err, upload: pipe != nil}:
		case <-f.ctx.Done():
		}
	}()
	return nil
}

func auditedTransfer(ctx context.Context, action string, execute func() (payload, error)) (payload, error) {
	switch action {
	case "stream", "download":
		action = "shell.download"
	case "upload":
		action = "shell.upload"
	default:
		return execute()
	}
	finish, status := governance.Begin(action)
	if status != 0 {
		return nil, fileError("当前角色或审计设置不允许传输文件。")
	}
	data, err := execute()
	if err == nil {
		finish(200)
	} else if ctx.Err() != nil {
		finish(499)
	} else {
		finish(500)
	}
	return data, err
}

func (f *fileService) deadline() <-chan struct{} {
	if f.active == nil {
		return nil
	}
	return f.active.ctx.Done()
}

func (f *fileService) expire() payload {
	current := f.active
	uploading := f.upload != nil
	f.retire()
	if uploading {
		return failure(current.id, "上传超时，请刷新目录核对文件。")
	}
	return failure(current.id, "读取超时，请重试。")
}

func (f *fileService) finish(r result) payload {
	if !r.progress {
		f.outstanding--
		if r.upload {
			f.uploads--
		}
	}
	if r.task != f.active {
		return nil
	}
	if r.task.ctx.Err() != nil {
		return f.expire()
	}
	if r.progress {
		if f.idle != nil {
			f.idle.Reset(transferIdle)
		}
		if f.download != nil {
			f.download.next = uint32(r.data["offset"].(uint64)) + uint32(len(r.data["data"].([]byte)))
		}
		if f.upload != nil {
			f.upload.ready = r.data["phase"] == "chunk"
			f.upload.publishing = r.data["phase"] == "publishing"
		}
		r.data["type"] = "files"
		r.data["id"] = r.task.id
		return r.data
	}
	uploading := f.upload != nil
	f.retire()
	if r.err != nil {
		if public, ok := r.err.(fileError); ok {
			return failure(r.task.id, public.Error())
		}
		if uploading {
			return failure(r.task.id, "上传中断，请刷新目录核对文件和写入权限。")
		}
		return failure(r.task.id, "读取失败，请检查 SFTP 服务和访问权限。")
	}
	if path, ok := r.data["path"].(string); ok {
		f.directory = path
	}
	r.data["type"] = "files"
	r.data["id"] = r.task.id
	return r.data
}

// A browser disconnect must not tear down SSH before a responsive server
// can acknowledge removal of an in-progress temporary file. Bound the wait
// when the SSH transport itself has failed.
func (f *fileService) stopTransfers() {
	if f.uploads == 0 {
		return
	}
	if f.active != nil {
		f.active.cancel()
	}
	timer := time.NewTimer(2 * time.Second)
	defer timer.Stop()
	for f.uploads > 0 {
		select {
		case r := <-f.done:
			if r.upload {
				f.uploads--
			}
		case <-f.ctx.Done():
			return
		case <-timer.C:
			return
		}
	}
}
