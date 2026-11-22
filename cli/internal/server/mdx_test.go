package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestMDXPlansRenderInProcess(t *testing.T) {
	home := t.TempDir()
	body := "<Callout tone=\"risk\">\n- [ ] Inside\n</Callout>\n"
	plan := "---\nid: mdx_plan\ntitle: Visual\nstatus: active\ncreated: '2026-01-01T00:00:00.000Z'\nupdated: '2026-01-01T00:00:00.000Z'\ntags: []\n---\n" + body
	if err := os.WriteFile(filepath.Join(home, "visual.mdx"), []byte(plan), 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := Start(Options{Host: "127.0.0.1", PlanHome: home, NoWatch: true})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	req, _ := http.NewRequest(http.MethodGet, "http://127.0.0.1:"+strconv.Itoa(s.Port)+"/api/plans/mdx_plan", nil)
	req.Host = "plans.localhost:" + strconv.Itoa(s.Port)
	req.Header.Set("Authorization", "Bearer "+s.accessToken)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var detail struct {
		Format      string  `json:"format"`
		HTML        *string `json:"html"`
		RenderState string  `json:"renderState"`
		Body        string  `json:"body"`
	}
	if err := json.NewDecoder(res.Body).Decode(&detail); err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 200 || detail.Format != "mdx" || detail.RenderState != "rendered" || detail.HTML == nil || !strings.Contains(detail.Body, "<Callout") {
		t.Fatalf("status %d, detail %+v", res.StatusCode, detail)
	}
	// Blocks become static HTML; the JSX source never reaches the page.
	if html := *detail.HTML; strings.Contains(html, "<Callout") || !strings.Contains(html, "Inside") || !strings.Contains(html, `type="checkbox"`) {
		t.Errorf("rendered html = %q", html)
	}
}

func TestMDXTaskToggleSkipsPropText(t *testing.T) {
	body := "<Diff filename=\"a.md\" before={`intro\n- [ ] not a task`} after=\"b\" />\n\n<Callout tone=\"risk\">\n- [ ] Real task\n</Callout>\n"
	ts := startServer(t, map[string]string{"t.mdx": planFile("task_plan", "", body)})
	_, res := ts.do("GET", "/api/plans/task_plan", "")
	var detail struct {
		Revision string `json:"revision"`
	}
	decode(t, res, &detail)
	status, res := ts.do("POST", "/api/plans/task_plan/tasks/0", `{"checked":true,"revision":"`+detail.Revision+`"}`)
	if status != 200 {
		t.Fatalf("status %d: %s", status, res)
	}
	got := ts.read("t.mdx")
	if !strings.Contains(got, "- [x] Real task") || !strings.Contains(got, "- [ ] not a task") {
		t.Fatalf("wrong task toggled:\n%s", got)
	}
}
