package gateway

import (
	"bufio"
	"net"
	"net/http"

	"github.com/tiammomo/termway/internal/governance"
)

// Only exact, server-controlled names reach the journal. Fail closed for
// newly added endpoints on managed tools. Keep disconnect available even
// when the audit store fills up.
var monitored = map[string]map[string]string{
	"ReqTide": {"/api/send": "api.send"},
	"RowVista": {
		"/api/connect": "data.connect", "/api/query": "data.query", "/api/plan": "data.plan", "/api/schema": "data.schema",
		"/api/import/preview": "data.import-preview", "/api/import/commit": "data.import-commit",
		"/api/edit/rows": "data.rows", "/api/edit/preview": "data.preview", "/api/edit/commit": "data.commit",
	},
	"BranchScope": {
		"/api/git/overview": "git.read", "/api/git/files": "git.read", "/api/git/patch": "git.read", "/api/git/conflict": "git.read",
		"/api/git/compare": "git.read", "/api/git/file-log": "git.read", "/api/git/file-revision": "git.read",
		"/api/git/prepare": "git.prepare", "/api/git/stage": "git.stage", "/api/git/prepare-local": "git.prepare", "/api/git/apply-local": "git.local",
		"/api/git/remote": "git.remote", "/api/git/prepare-remote": "git.remote-preview", "/api/git/apply-remote": "git.remote-apply",
	},
	"Termway": {"/api/ssh": "shell.connect"},
	"StackQuay": {
		"/api/docker/list": "dock.read", "/api/docker/networks": "dock.read", "/api/docker/volumes": "dock.read",
		"/api/docker/logs": "dock.read", "/api/docker/stats": "dock.read", "/api/docker/diagnostic": "dock.read",
		"/api/docker/control": "dock.control", "/api/docker/compose/preview": "dock.compose-preview", "/api/docker/compose/apply": "dock.compose-apply",
	},
}

func authorize(w http.ResponseWriter, name, path string) (func(int), bool) {
	routes, ok := monitored[name]
	if !ok || name == "RowVista" && path == "/api/disconnect" {
		return func(int) {}, true
	}
	action, found := routes[path]
	if !found {
		fail(w, 404, "不存在此接口。")
		return nil, false
	}
	done, status := governance.Begin(action)
	if status != 0 {
		message := "当前角色没有此操作的权限。"
		if status == 403 {
			w.Header().Set("X-Desk-Denial", "role")
		}
		if status == 503 {
			message = "审计记录不可用。请检查目录和可用空间。"
		}
		fail(w, status, message)
		return nil, false
	}
	return done, true
}

// Track the connection handshake independently of the SSH login. An HTTP
// refusal before the hijack must not be recorded as an accepted channel.
type upgradeResult struct {
	http.ResponseWriter
	status int
}

func (w *upgradeResult) WriteHeader(code int) { w.status = code; w.ResponseWriter.WriteHeader(code) }
func (w *upgradeResult) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, buf, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err == nil {
		w.status = http.StatusSwitchingProtocols
	}
	return conn, buf, err
}
