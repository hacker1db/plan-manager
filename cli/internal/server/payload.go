package server

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/hacker1db/plan-manager/cli/internal/plans"
)

// Compact responses for the dashboard pages. The full /api/plans and
// /api/plans/<id> shapes stay as they are for every other client.

// card is one plan in the library list (/api/plans?view=cards): only what the
// page draws. Updated is the summary's `touched` time.
type card struct {
	ID         string   `json:"id"`
	Title      string   `json:"title"`
	Status     string   `json:"status"`
	Tags       []string `json:"tags"`
	Updated    string   `json:"updated"`
	IsArchived bool     `json:"isArchived"`
}

// cardList describes every matching plan in counts and tags, and returns the
// first limit of them (all of them when limit is not a positive number).
func cardList(found []*strictPlan, bad []malformed, fingerprint, limit string) map[string]any {
	counts := map[string]int{"all": len(found), plans.StatusActive: 0, plans.StatusCompleted: 0, plans.StatusArchived: 0}
	seen := map[string]bool{}
	tags := []string{}
	for _, p := range found {
		counts[p.Status]++
		for _, t := range p.Tags {
			if !seen[t] {
				seen[t] = true
				tags = append(tags, t)
			}
		}
	}
	sort.Strings(tags)
	if n, err := strconv.Atoi(limit); err == nil && n > 0 && n < len(found) {
		found = found[:n]
	}
	cards := make([]card, 0, len(found))
	for _, p := range found {
		s := p.summary()
		cards = append(cards, card{s.ID, s.Title, s.Status, s.Tags, s.Touched, s.IsArchived})
	}
	return map[string]any{"plans": cards, "counts": counts, "tags": tags, "malformed": bad, "fingerprint": fingerprint}
}

func acceptsGzip(r *http.Request) bool {
	accept := strings.ToLower(strings.Join(r.Header.Values("Accept-Encoding"), ","))
	for _, part := range strings.Split(accept, ",") {
		name, params, _ := strings.Cut(part, ";")
		if strings.TrimSpace(name) != "gzip" {
			continue
		}
		q, ok := strings.CutPrefix(strings.TrimSpace(params), "q=")
		if !ok {
			return true
		}
		v, err := strconv.ParseFloat(q, 64)
		return err == nil && v > 0
	}
	return false
}

// matchesETag reports whether If-None-Match names etag, compared weakly.
func matchesETag(r *http.Request, etag string) bool {
	for _, value := range strings.Split(strings.Join(r.Header.Values("If-None-Match"), ","), ",") {
		value = strings.TrimSpace(value)
		if value == "*" || strings.TrimPrefix(value, "W/") == strings.TrimPrefix(etag, "W/") {
			return true
		}
	}
	return false
}

// writeCompressed sends a 200 response, gzipped when the client accepts it.
// The caller sets the headers. Responses that carry the CSRF token use
// writeJSON instead and are never compressed.
func writeCompressed(w http.ResponseWriter, r *http.Request, data []byte) {
	h := w.Header()
	h.Set("Vary", "Accept-Encoding")
	if len(data) < 512 || !acceptsGzip(r) {
		w.WriteHeader(200)
		_, _ = w.Write(data)
		return
	}
	h.Set("Content-Encoding", "gzip")
	w.WriteHeader(200)
	gz := gzip.NewWriter(w)
	_, _ = gz.Write(data)
	_ = gz.Close()
}

func writeCompressedJSON(w http.ResponseWriter, r *http.Request, v any) {
	var body bytes.Buffer
	enc := json.NewEncoder(&body)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		writeError(w, 500, "internal server error")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	writeCompressed(w, r, body.Bytes())
}
