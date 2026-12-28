package server

import (
	"compress/gzip"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

// raw sends an authenticated GET without Go's transparent decompression.
func (ts *testServer) raw(path string, headers map[string]string) (*http.Response, []byte) {
	ts.t.Helper()
	port := strconv.Itoa(ts.Port)
	req, err := http.NewRequest("GET", "http://127.0.0.1:"+port+path, nil)
	if err != nil {
		ts.t.Fatal(err)
	}
	req.Host = "plans.localhost:" + port
	req.Header.Set("Authorization", "Bearer "+ts.accessToken)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := (&http.Transport{DisableCompression: true}).RoundTrip(req)
	if err != nil {
		ts.t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		ts.t.Fatal(err)
	}
	return res, data
}

func TestCardsViewLimitsPlansButCountsAll(t *testing.T) {
	ts := startServer(t, map[string]string{
		"a.md": strings.Replace(planFile("plan_a", "", "alpha"), "tags: []", "tags: [web, cli]", 1),
		"b.md": strings.Replace(planFile("plan_b", "", "beta"), "tags: []", "tags: [cli]", 1),
		"c.md": strings.NewReplacer("status: active", "status: completed", "tags: []", "tags: [api]").Replace(planFile("plan_c", "", "beta")),
	})
	type response struct {
		Plans       []map[string]any `json:"plans"`
		Counts      map[string]int   `json:"counts"`
		Tags        []string         `json:"tags"`
		Fingerprint string           `json:"fingerprint"`
		Unchanged   bool             `json:"unchanged"`
	}
	get := func(query string) response {
		t.Helper()
		status, body := ts.do("GET", "/api/plans?"+query, "")
		if status != 200 {
			t.Fatalf("%s: %d %s", query, status, body)
		}
		var v response
		decode(t, body, &v)
		return v
	}
	first := get("view=cards&limit=1")
	if len(first.Plans) != 1 || first.Counts["all"] != 3 || first.Counts["active"] != 2 || first.Counts["completed"] != 1 || strings.Join(first.Tags, " ") != "api cli web" {
		t.Fatalf("limited cards: %+v", first)
	}
	if _, ok := first.Plans[0]["revision"]; ok || first.Plans[0]["updated"] == "" {
		t.Fatalf("card fields: %v", first.Plans[0])
	}
	if all := get("view=cards"); len(all.Plans) != 3 {
		t.Fatalf("all cards: %+v", all)
	}
	if found := get("view=cards&q=beta&limit=0"); len(found.Plans) != 2 || found.Counts["all"] != 2 {
		t.Fatalf("searched cards: %+v", found)
	}
	if same := get("view=cards&limit=1&known=" + first.Fingerprint); !same.Unchanged || same.Plans != nil {
		t.Fatalf("known fingerprint: %+v", same)
	}
	if stale := get("view=cards&limit=1&known=old"); stale.Unchanged || len(stale.Plans) != 1 {
		t.Fatalf("stale fingerprint: %+v", stale)
	}
	// The cards view revalidates like the full list, and each limit is its own representation.
	res, _ := ts.raw("/api/plans?view=cards&limit=1", nil)
	tag := map[string]string{"If-None-Match": res.Header.Get("ETag")}
	if again, body := ts.raw("/api/plans?view=cards&limit=1", tag); again.StatusCode != 304 || len(body) != 0 {
		t.Fatalf("cards revalidation: %d, %d bytes", again.StatusCode, len(body))
	}
	if other, _ := ts.raw("/api/plans?view=cards", tag); other.StatusCode != 200 {
		t.Fatalf("cards with another limit: %d", other.StatusCode)
	}
	// Other clients keep the full shape and ignore the dashboard's parameters.
	if full := get("limit=1&known=" + first.Fingerprint); len(full.Plans) != 3 || full.Plans[0]["revision"] == nil || full.Plans[0]["url"] == nil {
		t.Fatalf("full list: %+v", full)
	}
}

func TestRevisionViewOmitsPlanContent(t *testing.T) {
	ts := startServer(t, map[string]string{"a.md": planFile("plan_a", "", "secret body")})
	var full, revision map[string]any
	_, body := ts.do("GET", "/api/plans/plan_a", "")
	decode(t, body, &full)
	_, body = ts.do("GET", "/api/plans/plan_a?view=revision", "")
	decode(t, body, &revision)
	if len(revision) != 2 || revision["id"] != "plan_a" || revision["revision"] != full["revision"] {
		t.Fatalf("revision view: %v", revision)
	}
	if status, _ := ts.do("GET", "/api/plans/missing_plan?view=revision", ""); status != 404 {
		t.Fatalf("missing plan: %d", status)
	}
}

func TestResponsesAreCompressedAndAssetsRevalidate(t *testing.T) {
	ts := startServer(t, map[string]string{"a.md": planFile("plan_a", "", strings.Repeat("word ", 400))})
	gz := map[string]string{"Accept-Encoding": "gzip, deflate, br"}
	for _, path := range []string{"/", "/plans/plan_a", "/style.css", "/plan.css", "/editor.css", "/app.js", "/plan.js", "/api/plans/plan_a"} {
		plain, want := ts.raw(path, map[string]string{"Accept-Encoding": "gzip;q=0"})
		if plain.StatusCode != 200 || plain.Header.Get("Content-Encoding") != "" {
			t.Fatalf("%s uncompressed: %d %v", path, plain.StatusCode, plain.Header)
		}
		res, data := ts.raw(path, gz)
		if res.Header.Get("Content-Encoding") != "gzip" || res.Header.Get("Vary") != "Accept-Encoding" {
			t.Fatalf("%s not compressed: %v", path, res.Header)
		}
		reader, err := gzip.NewReader(strings.NewReader(string(data)))
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(reader)
		if err != nil || string(got) != string(want) || len(data) >= len(want) {
			t.Fatalf("%s: gzip body differs or is not smaller (%d vs %d, %v)", path, len(data), len(want), err)
		}
		if strings.HasPrefix(path, "/api/") {
			if res.Header.Get("Cache-Control") != "no-store" {
				t.Fatalf("%s must not be stored: %v", path, res.Header)
			}
			continue
		}
		again, body := ts.raw(path, map[string]string{"Accept-Encoding": "gzip", "If-None-Match": res.Header.Get("ETag")})
		if again.StatusCode != 304 || len(body) != 0 || again.Header.Get("Vary") != "Accept-Encoding" {
			t.Fatalf("%s revalidation: %d, %d bytes", path, again.StatusCode, len(body))
		}
	}
	// The CSRF token response never goes through the compressing writer, whatever its size.
	if res, _ := ts.raw("/_session", gz); res.Header.Get("Vary") != "" || res.Header.Get("Content-Encoding") != "" || res.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("session headers: %v", res.Header)
	}
}

func TestCompressionAndETagHeaderParsing(t *testing.T) {
	request := func(name string, values ...string) *http.Request {
		return &http.Request{Header: http.Header{name: values}}
	}
	for value, want := range map[string]bool{"gzip": true, "GZIP": true, "br, gzip;q=0.5": true, "gzip; Q=0": false, "gzip;\tq=0": false, "br": false, "": false} {
		if got := acceptsGzip(request("Accept-Encoding", value)); got != want {
			t.Errorf("acceptsGzip(%q) = %v", value, got)
		}
	}
	if !acceptsGzip(request("Accept-Encoding", "br", "gzip")) {
		t.Error("second Accept-Encoding line ignored")
	}
	for value, want := range map[string]bool{`W/"a"`: true, `"a"`: true, `"b", W/"a"`: true, "*": true, `"b"`: false, "": false} {
		if got := matchesETag(request("If-None-Match", value), `W/"a"`); got != want {
			t.Errorf("matchesETag(%q) = %v", value, got)
		}
	}
}
