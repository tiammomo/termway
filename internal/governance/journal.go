package governance

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"
)

// Operation names are assigned by trusted handlers. Never persist HTTP paths,
// payloads, CLI arguments, remote host names or client-supplied identity data.
var operations = map[string]string{
	"api.send": "api.send", "data.connect": "data.read", "data.schema": "data.read", "data.query": "data.read", "data.plan": "data.read",
	"data.import-preview": "data.edit", "data.import-commit": "data.edit", "data.rows": "data.edit", "data.preview": "data.edit", "data.commit": "data.edit",
	"shell.connect": "shell.connect", "shell.upload": "shell.connect", "shell.download": "shell.connect",
	"git.read": "git.read", "git.stage": "git.write", "git.local": "git.write", "git.prepare": "git.write", "git.remote": "git.remote", "git.remote-preview": "git.remote", "git.remote-apply": "git.remote",
	"dock.read": "dock.read", "dock.control": "dock.control", "dock.compose-preview": "dock.control", "dock.compose-apply": "dock.control",
	"ops.cache": "ops.read", "ops.queue": "ops.read", "ops.kube": "ops.read", "ops.loki": "ops.read", "team.list": "team.read", "team.publish": "team.publish",
}

type entry struct {
	ID     string `json:"id"`
	At     int64  `json:"at"`
	Actor  string `json:"actor"`
	Role   string `json:"role"`
	Action string `json:"action"`
	Status int    `json:"status"`
	MS     int64  `json:"ms"`
}

const dayLimit = 32 << 20
const window = 256 << 10

func filename(day string) string { return "modesk-audit-" + day + ".jsonl" }
func (a *access) open(day string, write bool) (*os.File, error) {
	root, err := os.OpenRoot(a.dir)
	if err != nil {
		return nil, unavailable
	}
	defer root.Close()
	name := filename(day)
	info, err := root.Lstat(name)
	if err == nil {
		if !info.Mode().IsRegular() || (write && info.Size() >= dayLimit) {
			return nil, unavailable
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, unavailable
	}
	flags := os.O_RDONLY
	if write {
		flags = os.O_CREATE | os.O_APPEND | os.O_WRONLY
	}
	file, err := root.OpenFile(name, flags, 0600)
	if err != nil {
		if !write && errors.Is(err, os.ErrNotExist) {
			return nil, os.ErrNotExist
		}
		return nil, unavailable
	}
	st, err := file.Stat()
	if err != nil || !st.Mode().IsRegular() || (write && st.Size() >= dayLimit) || (info != nil && !os.SameFile(info, st)) {
		file.Close()
		return nil, unavailable
	}
	return file, nil
}

func (a *access) append(e entry) error {
	b, err := json.Marshal(e)
	if err != nil {
		return unavailable
	}
	f, err := a.open(time.UnixMilli(e.At).UTC().Format(time.DateOnly), true)
	if err != nil {
		return err
	}
	_, err = f.Write(append(b, '\n'))
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return unavailable
	}
	return nil
}

func noop(int) {}
func (a *access) begin(action string) (func(int), int) {
	permission, ok := operations[action]
	if !ok || a.invalid {
		return nil, 403
	}
	permitted := a.allowed(permission)
	if a.dir == "" {
		if !permitted {
			return nil, 403
		}
		return noop, 0
	}
	if a.degraded.Load() {
		return nil, 503
	}
	start := time.Now()
	var key [12]byte
	rand.Read(key[:])
	event := entry{ID: hex.EncodeToString(key[:]), At: start.UnixMilli(), Actor: a.actor, Role: a.role, Action: action}
	if !permitted {
		event.Status = 403
	}
	if a.append(event) != nil {
		return nil, 503
	}
	if !permitted {
		return nil, 403
	}
	return onceStatus(func(status int) {
		event.Status = status
		event.At = time.Now().UnixMilli()
		event.MS = time.Since(start).Milliseconds()
		if a.append(event) != nil {
			a.degraded.Store(true)
			fmt.Fprintln(os.Stderr, "Termway 审计结果写入失败。请检查存储权限和空间后重启服务。")
		}
	}), 0
}

func onceStatus(f func(int)) func(int) {
	var once sync.Once
	return func(status int) { once.Do(func() { f(status) }) }
}

type report struct {
	Managed bool     `json:"managed"`
	Enabled bool     `json:"enabled"`
	Actor   string   `json:"actor"`
	Role    string   `json:"role"`
	Grants  []string `json:"grants"`
	Day     string   `json:"day"`
	Items   []entry  `json:"items"`
	Next    int64    `json:"next"`
	Skipped int      `json:"skipped"`
}

func (a *access) read(result *report, before int64) error {
	f, err := a.open(result.Day, false)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return unavailable
	}
	end := st.Size()
	if end > dayLimit+window {
		return unavailable
	}
	if before > 0 {
		end = min(end, before)
	}
	start := max(int64(0), end-window)
	b := make([]byte, end-start)
	if _, err = f.ReadAt(b, start); err != nil {
		return unavailable
	}
	// Each offset points to the start of an entire line. Avoid scanning huge
	// damaged files or returning an arbitrarily long, untrusted journal field.
	for len(b) > 0 && len(result.Items) < 200 {
		if b[len(b)-1] == '\n' {
			b = b[:len(b)-1]
		}
		i := bytes.LastIndexByte(b, '\n') + 1
		if i == 0 && start > 0 {
			if int64(len(b)) >= window-1 {
				return unavailable
			}
			break
		}
		line := b[i:]
		var e entry
		if len(line) > 1024 || json.Unmarshal(line, &e) != nil || !valid(e) {
			result.Skipped++
		} else {
			result.Items = append(result.Items, e)
		}
		b = b[:i]
		result.Next = start + int64(i)
	}
	return nil
}

func valid(e entry) bool {
	_, ok := operations[e.Action]
	id, err := hex.DecodeString(e.ID)
	return ok && err == nil && len(id) == 12 && alias.MatchString(e.Actor) && validRole(e.Role) && e.At > 0 && e.At < 8640000000000000 && e.MS >= 0 && (e.Status == 0 || e.Status >= 100 && e.Status <= 599)
}

func Query(raw []byte) (any, int, error) { return current().query(raw) }
func (a *access) query(raw []byte) (any, int, error) {
	var q struct {
		Day    string `json:"day"`
		Before int64  `json:"before"`
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	bad := errors.New("请选择有效的 UTC 日期和记录位置。")
	if !json.Valid(raw) || d.Decode(&q) != nil || q.Before < 0 || q.Before > dayLimit+window {
		return nil, 400, bad
	}
	if q.Day == "" {
		q.Day = time.Now().UTC().Format(time.DateOnly)
	}
	if _, err := time.Parse(time.DateOnly, q.Day); err != nil {
		return nil, 400, bad
	}
	if a.invalid || a.degraded.Load() {
		return nil, 503, unavailable
	}
	r := report{Actor: a.actor, Role: a.role, Managed: a.managed, Enabled: a.dir != "", Day: q.Day, Grants: []string{}, Items: []entry{}}
	for _, g := range all {
		if a.allowed(g) {
			r.Grants = append(r.Grants, g)
		}
	}
	if r.Enabled && a.allowed("audit.read") {
		if err := a.read(&r, q.Before); err != nil {
			return nil, 503, unavailable
		}
	} else if q.Before != 0 {
		return nil, 403, errors.New("当前角色不能读取审计记录。")
	}
	return r, 200, nil
}
