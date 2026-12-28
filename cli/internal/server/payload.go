package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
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

// weakETag hashes the parts, separated so that moving bytes between them changes the tag.
func weakETag(parts ...[]byte) string {
	h := sha256.New()
	for i, part := range parts {
		if i > 0 {
			_, _ = h.Write([]byte{0})
		}
		_, _ = h.Write(part)
	}
	return `W/"` + hex.EncodeToString(h.Sum(nil)[:16]) + `"`
}

const minGzipBytes = 256

// writeCompressed sends a 200 response, gzipped when the client accepts it and
// it is smaller. The caller sets the other headers. Responses that carry the
// CSRF token use writeJSON instead and are never compressed.
func writeCompressed(w http.ResponseWriter, r *http.Request, data []byte) {
	h := w.Header()
	h.Set("Vary", "Accept-Encoding")
	if len(data) >= minGzipBytes && acceptsGzip(r) {
		var buf bytes.Buffer
		gz := gzip.NewWriter(&buf)
		_, err := gz.Write(data)
		if cerr := gz.Close(); err == nil {
			err = cerr
		}
		if err == nil && buf.Len() < len(data) {
			h.Set("Content-Encoding", "gzip")
			data = buf.Bytes()
		}
	}
	h.Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(200)
	_, _ = w.Write(data)
}

func encodeJSON(v any) []byte {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	return buf.Bytes()
}

// writeJSONConditional sends encoded JSON, or a 304 when the client already has
// etag. An empty etag sends the body without one.
func writeJSONConditional(w http.ResponseWriter, r *http.Request, etag string, data []byte) {
	if etag != "" && matchesETag(r, etag) {
		writeNotModifiedJSON(w, etag)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	if etag != "" {
		h.Set("ETag", etag)
	}
	writeCompressed(w, r, data)
}

func writeNotModifiedJSON(w http.ResponseWriter, etag string) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("ETag", etag)
	h.Set("Vary", "Accept-Encoding")
	w.WriteHeader(http.StatusNotModified)
}
