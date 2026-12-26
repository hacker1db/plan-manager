import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { test } from "node:test"
import { etagMatches, notModified, weakETag } from "../../src/lib/server/etag"
import { root } from "./vite-ssr"

test("weakETag is deterministic and separates null-delimited parts", () => {
  const first = weakETag("plans", "a:1", "")
  assert.match(first, /^W\/"[a-f0-9]{32}"$/)
  assert.equal(weakETag("plans", "a:1", ""), first)
  assert.notEqual(weakETag("plans", "a:1", "q"), first)
  assert.notEqual(weakETag("ab", "c"), weakETag("a", "bc"))
})

test("etagMatches implements RFC 9110 weak comparison", () => {
  const tag = weakETag("plans", "rev1")
  const strong = tag.slice(2)
  assert.equal(etagMatches(tag, tag), true)
  assert.equal(etagMatches(strong, tag), true)
  assert.equal(etagMatches(`"other", ${tag}`, tag), true)
  assert.equal(etagMatches("*", tag), true)
  assert.equal(etagMatches('"different"', tag), false)
  assert.equal(etagMatches(null, tag), false)
  assert.equal(etagMatches("", tag), false)
})

test("notModified returns 304 with empty body, ETag, and private no-store", async () => {
  const tag = `W/"${"a".repeat(64)}"`
  const response = notModified(tag)
  assert.equal(response.status, 304)
  assert.equal(response.headers.get("etag"), tag)
  assert.equal(response.headers.get("cache-control"), "private, no-store")
  assert.equal(await response.text(), "")
})

test("hosted plan page loader omits raw markdown and returns format + html", async () => {
  const source = await readFile(resolve(root, "src/routes/plans/[id]/+page.server.ts"), "utf8")
  assert.match(source, /return\s*\{\s*plan:\s*publicPlan\(plan\),\s*format:\s*sourceFormat\(markdown\),\s*html:\s*renderPlanHtml\(markdown\)\s*\}/)
})

test("hosted /api/plans and /api/plans/[id] check owner auth before If-None-Match 304", async () => {
  const listRoute = await readFile(resolve(root, "src/routes/api/plans/+server.ts"), "utf8")
  assert.ok(listRoute.indexOf("requireOwnerResponse") < listRoute.indexOf("etagMatches"))
  assert.ok(listRoute.indexOf("etagMatches") < listRoute.indexOf("searchPlans"))

  const detailRoute = await readFile(resolve(root, "src/routes/api/plans/[id]/+server.ts"), "utf8")
  assert.ok(detailRoute.indexOf("requireOwnerResponse") < detailRoute.indexOf("etagMatches"))
  assert.ok(detailRoute.indexOf("etagMatches") < detailRoute.indexOf("readMarkdown"))
})
