package server

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func (ts *testServer) rawGet(path, acceptEncoding, ifNoneMatch string, auth bool) (*http.Response, []byte) {
	ts.t.Helper()
	port := strconv.Itoa(ts.Port)
	req, err := http.NewRequest(http.MethodGet, "http://127.0.0.1:"+port+path, nil)
	if err != nil {
		ts.t.Fatal(err)
	}
	req.Host = "plans.localhost:" + port
	if auth {
		req.Header.Set("Authorization", "Bearer "+ts.accessToken)
	}
	if acceptEncoding != "" {
		req.Header.Set("Accept-Encoding", acceptEncoding)
	}
	if ifNoneMatch != "" {
		req.Header.Set("If-None-Match", ifNoneMatch)
	}
	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	res, err := client.Do(req)
	if err != nil {
		ts.t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		ts.t.Fatal(err)
	}
	return res, body
}

func gunzipBody(t *testing.T, raw []byte) []byte {
	t.Helper()
	gr, err := gzip.NewReader(strings.NewReader(string(raw)))
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	defer gr.Close()
	out, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("gunzip read: %v", err)
	}
	return out
}

func TestStaticAssetsSupportGzipAndETagRevalidation(t *testing.T) {
	ts := startServer(t, nil)

	res, gzBody := ts.rawGet("/style.css", "gzip", "", false)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", res.StatusCode)
	}
	if res.Header.Get("Content-Encoding") != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", res.Header.Get("Content-Encoding"))
	}
	if res.Header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("Cache-Control = %q, want no-cache", res.Header.Get("Cache-Control"))
	}
	if !strings.Contains(res.Header.Get("Vary"), "Accept-Encoding") {
		t.Fatalf("Vary = %q, want Accept-Encoding", res.Header.Get("Vary"))
	}
	etag := res.Header.Get("ETag")
	if etag == "" {
		t.Fatal("missing ETag on /style.css")
	}
	plain := gunzipBody(t, gzBody)
	if len(gzBody) >= len(plain) {
		t.Fatalf("gzipped style.css (%d) not smaller than plain (%d)", len(gzBody), len(plain))
	}

	// Conditional request with matching ETag returns 304 and zero body bytes, keeping headers.
	res304, body304 := ts.rawGet("/style.css", "gzip", etag, false)
	if res304.StatusCode != http.StatusNotModified || len(body304) != 0 {
		t.Fatalf("304 check: status=%d len=%d", res304.StatusCode, len(body304))
	}
	if res304.Header.Get("ETag") != etag || !strings.Contains(res304.Header.Get("Vary"), "Accept-Encoding") {
		t.Fatalf("304 headers: etag=%q vary=%q", res304.Header.Get("ETag"), res304.Header.Get("Vary"))
	}

	// If-None-Match list, strong form, and wildcard all match per RFC 9110 weak comparison.
	strong := strings.TrimPrefix(etag, "W/")
	for _, header := range []string{strong, `"other", ` + etag, "*"} {
		r, b := ts.rawGet("/style.css", "gzip", header, false)
		if r.StatusCode != http.StatusNotModified || len(b) != 0 {
			t.Fatalf("If-None-Match %q: status=%d len=%d", header, r.StatusCode, len(b))
		}
	}

	// HTML 304 preserves security headers (CSP and X-Frame-Options).
	resIdx, _ := ts.rawGet("/", "gzip", "", false)
	resIdx304, bodyIdx304 := ts.rawGet("/", "gzip", resIdx.Header.Get("ETag"), false)
	if resIdx304.StatusCode != http.StatusNotModified || len(bodyIdx304) != 0 {
		t.Fatalf("index 304: status=%d len=%d", resIdx304.StatusCode, len(bodyIdx304))
	}
	if resIdx304.Header.Get("Content-Security-Policy") == "" || resIdx304.Header.Get("X-Frame-Options") != "DENY" {
		t.Fatalf("index 304 security headers missing: csp=%q xfo=%q", resIdx304.Header.Get("Content-Security-Policy"), resIdx304.Header.Get("X-Frame-Options"))
	}

	// Explicit gzip;q=0 returns identity encoding.
	resPlain, plainBody := ts.rawGet("/style.css", "gzip;q=0", "", false)
	if resPlain.Header.Get("Content-Encoding") != "" || len(plainBody) != len(plain) {
		t.Fatalf("gzip;q=0 got encoding=%q len=%d want %d", resPlain.Header.Get("Content-Encoding"), len(plainBody), len(plain))
	}

	// PNG is already compressed: never gzipped, still supports ETag -> 304.
	resPNG, _ := ts.rawGet("/icon.png", "gzip", "", false)
	if resPNG.Header.Get("Content-Encoding") != "" {
		t.Fatalf("icon.png should not be gzipped, got %q", resPNG.Header.Get("Content-Encoding"))
	}
	pngETag := resPNG.Header.Get("ETag")
	if pngETag == "" {
		t.Fatal("missing ETag on /icon.png")
	}
	resPNG304, png304Body := ts.rawGet("/icon.png", "gzip", pngETag, false)
	if resPNG304.StatusCode != http.StatusNotModified || len(png304Body) != 0 {
		t.Fatalf("icon.png 304 check: status=%d len=%d", resPNG304.StatusCode, len(png304Body))
	}
}

func TestAPIEndpointsSupportGzipAndETagRevalidation(t *testing.T) {
	body := strings.Repeat("Detailed plan section with repeated structure for compression.\n", 20)
	ts := startServer(t, map[string]string{
		"wire.md": "---\nid: wire_plan\ntitle: Wire Test\nstatus: active\ncreated: '2026-10-01T00:00:00.000Z'\nupdated: '2026-10-01T00:00:00.000Z'\ntags: [perf]\n---\n\n# Wire Test\n\n" + body,
	})

	// /_session stays small and uncompressed.
	resSess, _ := ts.rawGet("/_session", "gzip", "", true)
	if resSess.Header.Get("Content-Encoding") != "" || resSess.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("/_session encoding=%q cache=%q", resSess.Header.Get("Content-Encoding"), resSess.Header.Get("Cache-Control"))
	}

	// /api/plans: gzipped, Cache-Control: no-store, ETag -> 304.
	resList, gzList := ts.rawGet("/api/plans", "gzip", "", true)
	if resList.StatusCode != http.StatusOK || resList.Header.Get("Content-Encoding") != "gzip" || resList.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("/api/plans status=%d encoding=%q cache=%q", resList.StatusCode, resList.Header.Get("Content-Encoding"), resList.Header.Get("Cache-Control"))
	}
	var listParsed map[string]any
	if err := json.Unmarshal(gunzipBody(t, gzList), &listParsed); err != nil {
		t.Fatalf("unexpected decoded list: %v", err)
	}
	listETag := resList.Header.Get("ETag")
	if listETag == "" {
		t.Fatal("missing ETag on /api/plans")
	}
	resList304, bodyList304 := ts.rawGet("/api/plans", "gzip", listETag, true)
	if resList304.StatusCode != http.StatusNotModified || len(bodyList304) != 0 {
		t.Fatalf("/api/plans 304: status=%d len=%d", resList304.StatusCode, len(bodyList304))
	}

	// /api/plans/:id: gzipped, Cache-Control: no-store, ETag -> 304, invalidates on edit.
	resDetail, gzDetail := ts.rawGet("/api/plans/wire_plan", "gzip", "", true)
	if resDetail.StatusCode != http.StatusOK || resDetail.Header.Get("Content-Encoding") != "gzip" || resDetail.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("/api/plans/wire_plan status=%d encoding=%q cache=%q", resDetail.StatusCode, resDetail.Header.Get("Content-Encoding"), resDetail.Header.Get("Cache-Control"))
	}
	var parsed map[string]any
	if err := json.Unmarshal(gunzipBody(t, gzDetail), &parsed); err != nil || parsed["id"] != "wire_plan" {
		t.Fatalf("unexpected decoded detail: err=%v parsed=%v", err, parsed)
	}
	detailETag := resDetail.Header.Get("ETag")
	if detailETag == "" {
		t.Fatal("missing ETag on /api/plans/wire_plan")
	}
	resDetail304, bodyDetail304 := ts.rawGet("/api/plans/wire_plan", "gzip", detailETag, true)
	if resDetail304.StatusCode != http.StatusNotModified || len(bodyDetail304) != 0 {
		t.Fatalf("/api/plans/wire_plan 304: status=%d len=%d", resDetail304.StatusCode, len(bodyDetail304))
	}

	// Unauthenticated request with matching ETag still gets 401 (auth runs before ETag check).
	resUnauth, _ := ts.rawGet("/api/plans/wire_plan", "gzip", detailETag, false)
	if resUnauth.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated ETag check: status=%d, want 401", resUnauth.StatusCode)
	}
	resListUnauth, _ := ts.rawGet("/api/plans", "gzip", listETag, false)
	if resListUnauth.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated list ETag check: status=%d, want 401", resListUnauth.StatusCode)
	}

	// Modify plan on disk: both /api/plans and /api/plans/wire_plan must return 200 with a fresh ETag.
	updated := "---\nid: wire_plan\ntitle: Wire Test Updated\nstatus: active\ncreated: '2026-10-01T00:00:00.000Z'\nupdated: '2026-10-02T00:00:00.000Z'\ntags: [perf]\n---\n\n# Updated\n\n" + body
	if err := os.WriteFile(filepath.Join(ts.home, "wire.md"), []byte(updated), 0o600); err != nil {
		t.Fatal(err)
	}
	resDetailNew, _ := ts.rawGet("/api/plans/wire_plan", "gzip", detailETag, true)
	if resDetailNew.StatusCode != http.StatusOK || resDetailNew.Header.Get("ETag") == detailETag {
		t.Fatalf("after edit: status=%d etag=%q (old=%q)", resDetailNew.StatusCode, resDetailNew.Header.Get("ETag"), detailETag)
	}
	resListNew, _ := ts.rawGet("/api/plans", "gzip", listETag, true)
	if resListNew.StatusCode != http.StatusOK || resListNew.Header.Get("ETag") == listETag {
		t.Fatalf("after edit list: status=%d etag=%q (old=%q)", resListNew.StatusCode, resListNew.Header.Get("ETag"), listETag)
	}
}

func TestPlanHTMLOnlyLoadsWebMCPWhenPreviewEnabled(t *testing.T) {
	t.Setenv("PLAN_WEBMCP_PREVIEW", "")
	ts := startServer(t, nil)

	resOff, bodyOff := ts.rawGet("/plans/any_plan", "", "", false)
	if resOff.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resOff.StatusCode)
	}
	htmlOff := string(bodyOff)
	if strings.Contains(htmlOff, "/webmcp.js") || strings.Contains(htmlOff, `data-webmcp="preview"`) {
		t.Fatalf("plan.html should omit webmcp when preview is disabled: %s", htmlOff)
	}
	etagOff := resOff.Header.Get("ETag")

	t.Setenv("PLAN_WEBMCP_PREVIEW", "1")
	resOn, bodyOn := ts.rawGet("/plans/any_plan", "", etagOff, false)
	if resOn.StatusCode != http.StatusOK {
		t.Fatalf("preview enabled with old ETag returned %d, want 200", resOn.StatusCode)
	}
	htmlOn := string(bodyOn)
	if !strings.Contains(htmlOn, "/webmcp.js") || !strings.Contains(htmlOn, `data-webmcp="preview"`) {
		t.Fatalf("plan.html missing webmcp script or marker when preview enabled: %s", htmlOn)
	}
	if resOn.Header.Get("ETag") == etagOff {
		t.Fatal("ETag did not change when PLAN_WEBMCP_PREVIEW was toggled")
	}
}

func TestFailedMDXRenderOmitsETag(t *testing.T) {
	prevFn, prevTimeout := renderMDX, mdxRenderTimeout
	renderMDX = func(string) string {
		time.Sleep(80 * time.Millisecond)
		return "<p>eventually</p>"
	}
	mdxRenderTimeout = 10 * time.Millisecond
	t.Cleanup(func() {
		renderMDX, mdxRenderTimeout = prevFn, prevTimeout
	})

	ts := startServer(t, map[string]string{
		"slow.mdx": "---\nid: slow_etag\ntitle: Slow\nstatus: active\ncreated: '2026-10-01T00:00:00.000Z'\nupdated: '2026-10-01T00:00:00.000Z'\ntags: []\nformat: mdx\n---\n\n# Slow\n",
	})
	res, _ := ts.rawGet("/api/plans/slow_etag", "", "", true)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", res.StatusCode)
	}
	if got := res.Header.Get("ETag"); got != "" {
		t.Fatalf("failed render emitted ETag %q, want empty", got)
	}

	// Once the background render finishes, subsequent fetches emit an ETag.
	time.Sleep(100 * time.Millisecond)
	resDone, _ := ts.rawGet("/api/plans/slow_etag", "", "", true)
	if resDone.StatusCode != http.StatusOK || resDone.Header.Get("ETag") == "" {
		t.Fatalf("after render finished: status=%d etag=%q", resDone.StatusCode, resDone.Header.Get("ETag"))
	}
}
