// Package governance applies an operator-supplied policy to local services.
// Local browser requests never provide the identity, role or journal path.
package governance

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"sync/atomic"
)

type Member struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Role string `json:"role"`
}
type policy struct {
	Version int      `json:"version"`
	Members []Member `json:"members"`
}

type access struct {
	degraded atomic.Bool
	actor    string
	role     string
	dir      string
	managed  bool
	invalid  bool
}

var current = sync.OnceValue(fromEnvironment)

func fromEnvironment() *access {
	file, managed := os.LookupEnv("MODESK_POLICY_FILE")
	dir, recording := os.LookupEnv("MODESK_AUDIT_DIR")
	if managed && file == "" || recording && dir == "" {
		return &access{managed: managed, invalid: true, role: "blocked", actor: "unknown"}
	}
	identity := ""
	if managed {
		if u, err := user.Current(); err == nil {
			identity = u.Uid
		}
	}
	return load(file, dir, identity)
}

var identifier = regexp.MustCompile(`^([0-9]{1,20}|S-1-[0-9-]{2,128})$`)
var alias = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,39}$`)
var roles = []string{"viewer", "developer", "operator", "auditor", "admin"}

func load(file, dir, id string) *access {
	a := &access{actor: "local", role: "local", dir: dir, managed: file != ""}
	if dir != "" && !filepath.IsAbs(dir) {
		a.invalid = true
	}
	if !a.managed {
		return a
	}
	a.role = "blocked"
	a.actor = "unknown"
	a.invalid = true
	if !filepath.IsAbs(file) || !filepath.IsAbs(dir) || !identifier.MatchString(id) {
		return a
	}
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 65536 {
		return a
	}
	f, err := os.Open(file)
	if err != nil {
		return a
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 65537))
	if err != nil || len(b) > 65536 || !json.Valid(b) {
		return a
	}
	var p policy
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(&p) != nil || p.Version != 1 || len(p.Members) > 256 {
		return a
	}
	ids, names := map[string]bool{}, map[string]bool{}
	var chosen Member
	for _, m := range p.Members {
		if !identifier.MatchString(m.ID) || !alias.MatchString(m.Name) || !slices.Contains(roles, m.Role) || ids[m.ID] || names[m.Name] {
			return a
		}
		ids[m.ID], names[m.Name] = true, true
		if m.ID == id {
			chosen = m
		}
	}
	if chosen.ID == "" {
		return a
	}
	a.invalid = false
	a.actor, a.role = chosen.Name, chosen.Role
	return a
}

var grants = map[string][]string{
	"viewer":    {"data.read", "git.read", "dock.read", "ops.read", "team.read"},
	"developer": {"data.read", "git.read", "dock.read", "ops.read", "team.read", "api.send", "data.edit", "git.write", "git.remote", "team.publish"},
	"operator":  {"data.read", "git.read", "dock.read", "ops.read", "team.read", "api.send", "shell.connect", "dock.control", "team.publish"},
	"auditor":   {"audit.read", "team.read"},
}
var all = []string{"api.send", "data.read", "data.edit", "git.read", "git.write", "git.remote", "dock.read", "dock.control", "shell.connect", "ops.read", "team.read", "team.publish", "audit.read"}

func (a *access) allowed(permission string) bool {
	if a.invalid || !slices.Contains(all, permission) {
		return false
	}
	return a.role == "local" || a.role == "admin" || slices.Contains(grants[a.role], permission)
}
func Allowed(permission string) bool       { return current().allowed(permission) }
func Begin(action string) (func(int), int) { return current().begin(action) }

var unavailable = errors.New("审计记录不可用，请检查角色配置、审计目录与权限。")

func validRole(name string) bool { return name == "local" || slices.Contains(roles, name) }
