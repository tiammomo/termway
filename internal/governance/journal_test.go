package governance

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func policyFixture(t *testing.T, dir string, role string) *access {
	t.Helper()
	f := filepath.Join(t.TempDir(), "members.json")
	if err := os.WriteFile(f, []byte(fmt.Sprintf(`{"version":1,"members":[{"id":"123","name":"member","role":"%s"}]}`, role)), 0600); err != nil {
		t.Fatal(err)
	}
	return load(f, dir, "123")
}

func TestRolesAndClosedDefaults(t *testing.T) {
	dir := t.TempDir()
	for _, role := range roles {
		a := policyFixture(t, dir, role)
		if a.invalid || !a.allowed("team.read") || a.allowed("unknown") {
			t.Fatal(role)
		}
		want := map[string]bool{
			"dock.control":  role == "admin" || role == "operator",
			"shell.connect": role == "admin" || role == "operator",
			"git.remote":    role == "admin" || role == "developer",
			"data.edit":     role == "admin" || role == "developer",
			"audit.read":    role == "admin" || role == "auditor",
		}
		for k, v := range want {
			if a.allowed(k) != v {
				t.Errorf("role %v grant %v", role, k)
			}
		}
	}
	file := filepath.Join(t.TempDir(), "policy.json")
	for _, caseData := range []string{
		`{"version":1,"members":[{"name":"dev","id":"456","role":"admin"}]}`,
		`{"version":1,"members":[{"name":"dev","id":"123","role":"test"}]}`,
		`{"version":1,"members":[{"name":"dev","id":"123","role":"admin"},{"name":"user","id":"123","role":"operator"}]}`,
		`{"version":1,"members":[{"name":"dev","id":"123","role":"admin","address":"test"}]}`,
		`{"version":1,"members":[{"name":"dev","id":"123","role":"admin"}]}{}`,
		strings.Repeat("a", 65537),
	} {
		if err := os.WriteFile(file, []byte(caseData), 0600); err != nil {
			t.Fatal(err)
		}
		if a := load(file, dir, "123"); !a.invalid || a.allowed("team.read") {
			t.Fatal("invalid policy accepted")
		}
	}
	if !policyFixture(t, "", "admin").invalid {
		t.Fatal("managed missing audit")
	}
	if !load("", "rel", "123").invalid {
		t.Fatal("relative directory")
	}
}
func TestAcrossRestartAndPagination(t *testing.T) {
	dir := t.TempDir()
	actor := policyFixture(t, dir, "developer")
	if _, code := actor.begin("shell.upload"); code != 403 {
		t.Fatal(code)
	}
	if _, code := actor.begin("private-value"); code != 403 {
		t.Fatal(code)
	}
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Go(func() {
			for j := 0; j < 19; j++ {
				finish, code := actor.begin("git.remote-apply")
				if code != 0 {
					t.Error(code)
					return
				}
				finish(200)
				finish(500)
			}
		})
	}
	wg.Wait()
	out, code, err := actor.query([]byte("{}"))
	if err != nil || code != 200 || len(out.(report).Items) != 0 {
		t.Fatal("non auditor read")
	}
	reader := policyFixture(t, dir, "auditor")
	seen := map[string]int{}
	before := int64(0)
	n := 0
	for {
		out, code, err = reader.query(fmt.Appendf(nil, `{"before":%d}`, before))
		if err != nil || code != 200 {
			t.Fatal(code, err)
		}
		page := out.(report)
		if len(page.Items) > 200 || page.Skipped > 0 {
			t.Fatal(page.Skipped)
		}
		for _, e := range page.Items {
			n++
			seen[e.ID]++
			if e.Status != 0 && e.Status != 200 && e.Status != 403 || e.Actor != "member" {
				t.Fatal(e)
			}
		}
		if page.Next == 0 {
			break
		}
		if n > 230 {
			t.Fatal("cursor did not advance")
		}
		before = page.Next
	}
	if n != 229 || len(seen) != 115 {
		t.Fatal(n, len(seen))
	}
	for _, s := range []string{`{"day":"../../private"}`, `{"role":"admin"}`, `{"before":-1}`, `{"day":"2026-02-29"}`} {
		if _, code, _ := reader.query([]byte(s)); code != 400 {
			t.Fatal(s)
		}
	}
}
func TestUnavailableAndMalformedJournal(t *testing.T) {
	dir := t.TempDir()
	a := policyFixture(t, dir, "admin")
	f := filepath.Join(dir, filename(time.Now().UTC().Format(time.DateOnly)))
	if err := os.WriteFile(f, []byte("private-content\n{}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	out, code, err := a.query([]byte("{}"))
	body, _ := json.Marshal(out)
	if code != 200 || err != nil || out.(report).Skipped != 2 || strings.Contains(string(body), "private-content") {
		t.Fatal("raw file returned")
	}
	finish, code := a.begin("dock.control")
	if code != 0 {
		t.Fatal(code)
	}
	if err = os.Remove(f); err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(f, 0700); err != nil {
		t.Fatal(err)
	}
	finish(200)
	if _, code := a.begin("dock.control"); code != 503 {
		t.Fatal("ignored failed completion")
	}
	b := policyFixture(t, dir, "admin")
	if _, code := b.begin("data.commit"); code != 503 {
		t.Fatal("ignored failure before writing")
	}
	if err = os.Remove(f); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(filepath.Join(t.TempDir(), "other"), f); err == nil {
		if _, code := b.begin("data.commit"); code != 503 {
			t.Fatal("symlink accepted")
		}
	}
}

func TestExplicitEmptySettingsRefuseOperations(t *testing.T) {
	t.Setenv("MODESK_AUDIT_DIR", t.TempDir())
	t.Setenv("MODESK_POLICY_FILE", "")
	if a := fromEnvironment(); !a.invalid || a.allowed("git.remote") {
		t.Error("empty policy was treated as unmanaged")
	}
	t.Setenv("MODESK_AUDIT_DIR", "")
	t.Setenv("MODESK_POLICY_FILE", filepath.Join(t.TempDir(), "missing"))
	if a := fromEnvironment(); !a.invalid || a.allowed("dock.control") {
		t.Error("empty audit was ignored")
	}
}
