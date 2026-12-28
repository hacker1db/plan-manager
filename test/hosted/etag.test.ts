import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { after, beforeEach, test } from "node:test"
import vm from "node:vm"
import type { HostedPlan } from "../../src/lib/hosted/types"
import { conditionalPlanDetail, conditionalPlanList, etagMatches, notModified, weakETag } from "../../src/lib/server/etag"
import { closeViteServer, load, root } from "./vite-ssr"

after(closeViteServer)

const ENV = {
  WORKOS_CLIENT_ID: "client_web",
  WORKOS_API_KEY: "sk_test_fake",
  WORKOS_COOKIE_PASSWORD: "fixture-only-".repeat(4),
  WORKOS_REDIRECT_URI: "https://plans.example/callback",
  PLAN_MANAGER_OWNER_WORKOS_USER_IDS: "user_owner",
  DATABASE_URL: "postgres://fake",
  BLOB_READ_WRITE_TOKEN: "fake",
  PLAN_MANAGER_TOKEN_PEPPER: "pepper",
  PLAN_MANAGER_WORKOS_AUTHKIT_DOMAIN: "https://auth.example",
  PLAN_MANAGER_WORKOS_CLI_CLIENT_ID: "client_cli",
  PLAN_MANAGER_WORKOS_CLI_AUDIENCE: "plans",
}

beforeEach(async () => {
  ;(await load("/src/lib/server/env.ts")).setEnvironmentSource(ENV)
})

function makePlan(overrides: Partial<HostedPlan> = {}): HostedPlan {
  return {
    id: "plan_etag_1",
    title: "ETag plan",
    status: "active",
    tags: ["perf"],
    created: "2026-10-01T00:00:00.000Z",
    updated: "2026-10-02T00:00:00.000Z",
    revision: "a".repeat(64),
    objectKey: "plans/plan_etag_1/rev1.md",
    ...overrides,
  }
}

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

test("hosted /api/plans and /api/plans/[id] enforce owner auth before 304 even with If-None-Match: *", async () => {
  for (const route of ["/src/routes/api/plans/+server.ts", "/src/routes/api/plans/[id]/+server.ts"]) {
    const { GET } = await load(route)
    for (const [user, expectedStatus] of [[null, 401], [{ id: "other_user" }, 403]] as const) {
      const request = new Request("https://plans.example/api/plans/plan_etag_1", {
        headers: { "If-None-Match": "*" },
      })
      const response = await GET({
        request,
        url: new URL("https://plans.example/api/plans"),
        params: { id: "plan_etag_1" },
        locals: { auth: { user } },
      })
      assert.equal(response.status, expectedStatus, `${route} for user=${JSON.stringify(user)}`)
    }
  }
})

test("conditionalPlanDetail skips blob reads on 304 and returns 200 after revision change", async () => {
  let plan = makePlan()
  let blobReads = 0
  const store = {
    async findPlan(id: string) { return id === plan.id ? plan : null },
    async readMarkdown() { blobReads += 1; return "# Plan\n" },
  }

  // Initial GET without If-None-Match reads blob and emits W/"<revision>".
  const first = await conditionalPlanDetail(new Request("https://plans.example/api/plans/plan_etag_1"), plan.id, store)
  assert.equal(first.status, 200)
  assert.equal(blobReads, 1)
  const etag = first.headers.get("etag")
  assert.equal(etag, `W/"${plan.revision}"`)
  const body = await first.json()
  assert.equal("objectKey" in body, false)
  assert.equal(body.markdown, "# Plan\n")

  // Matching If-None-Match returns 304 with empty body and zero blob reads.
  const second = await conditionalPlanDetail(
    new Request("https://plans.example/api/plans/plan_etag_1", { headers: { "If-None-Match": etag! } }),
    plan.id,
    store,
  )
  assert.equal(second.status, 304)
  assert.equal(blobReads, 1)
  assert.equal(await second.text(), "")
  assert.equal(second.headers.get("cache-control"), "private, no-store")

  // After a revision change, the old ETag returns 200 with the updated revision.
  plan = makePlan({ revision: "b".repeat(64) })
  const third = await conditionalPlanDetail(
    new Request("https://plans.example/api/plans/plan_etag_1", { headers: { "If-None-Match": etag! } }),
    plan.id,
    store,
  )
  assert.equal(third.status, 200)
  assert.equal(blobReads, 2)
  assert.equal(third.headers.get("etag"), `W/"${plan.revision}"`)
})

test("conditionalPlanList returns 304 without reading blobs on query poll and invalidates on change", async () => {
  let plans = [makePlan()]
  let blobReads = 0
  const store = {
    async listPlans() { return plans },
    async readMarkdown() { blobReads += 1; return "# Plan with keyword\n" },
  }
  const url = new URL("https://plans.example/api/plans?q=keyword")

  const first = await conditionalPlanList(new Request(url), url, store)
  assert.equal(first.status, 200)
  assert.equal(blobReads, 1)
  const etag = first.headers.get("etag")
  assert.ok(etag)

  // Matching poll returns 304 and skips searchPlans blob reads completely.
  const second = await conditionalPlanList(new Request(url, { headers: { "If-None-Match": etag } }), url, store)
  assert.equal(second.status, 304)
  assert.equal(blobReads, 1)
  assert.equal(await second.text(), "")

  // Different query invalidates ETag.
  const otherUrl = new URL("https://plans.example/api/plans?q=other")
  const third = await conditionalPlanList(new Request(otherUrl, { headers: { "If-None-Match": etag } }), otherUrl, store)
  assert.equal(third.status, 200)
  assert.notEqual(third.headers.get("etag"), etag)

  // Status/revision update invalidates ETag.
  plans = [makePlan({ status: "completed", revision: "c".repeat(64) })]
  const fourth = await conditionalPlanList(new Request(url, { headers: { "If-None-Match": etag } }), url, store)
  assert.equal(fourth.status, 200)
  assert.notEqual(fourth.headers.get("etag"), etag)
})

test("the cards view revalidates per limit and prefers the ETag over a known fingerprint", async () => {
  let plans = [makePlan(), makePlan({ id: "plan_etag_2" })]
  const store = { async listPlans() { return plans }, async readMarkdown(): Promise<string> { throw new Error("no blob reads") } }
  const get = (path: string, etag?: string) => {
    const url = new URL(path, "https://plans.example")
    return conditionalPlanList(new Request(url, { headers: etag ? { "If-None-Match": etag } : {} }), url, store)
  }
  const first = await get("/api/plans?view=cards&limit=1")
  const etag = first.headers.get("etag")!
  assert.equal((await first.json()).plans.length, 1)
  assert.equal((await get("/api/plans?view=cards&limit=1", etag)).status, 304)
  assert.equal((await get("/api/plans?view=cards", etag)).status, 200)
  assert.equal((await get("/api/plans", etag)).status, 200)
  // The ETag also covers status and updated, which the fingerprint does not.
  plans = [makePlan({ status: "completed" }), makePlan({ id: "plan_etag_2" })]
  const changed = await get("/api/plans?view=cards&limit=1", etag)
  assert.equal(changed.status, 200)
  assert.equal((await changed.json()).counts.completed, 1)
})

test("app.js revalidates the same cards view and falls back to the known fingerprint", async () => {
  const source = await readFile(resolve(root, "src/dashboard/app.js"), "utf8")
  const harness = `
    const FIRST_PAGE = 24
    let renders = 0
    const state = { plans: [], tags: [], tag: null, showAll: false, loaded: null, requested: 0, applied: 0, query: '', fingerprint: null, etag: null }
    const warningElement = {}
    const document = { hidden: false }
    function render() { renders += 1 }
    ${source.slice(source.indexOf("async function requestConditional"), source.indexOf("async function request("))}
    ${source.slice(source.indexOf("async function loadPlans("), source.indexOf("function refreshPlans("))}
    ;({ state, document, loadPlans, renders: () => renders })
  `
  const calls: Array<{ url: string; etag?: string }> = []
  let tag: string | null = 'W/"e1"'
  const mod = vm.runInContext(harness, vm.createContext({
    URLSearchParams,
    fetch: async (url: string, init: { headers: Record<string, string> }) => {
      const etag = init.headers["If-None-Match"]
      calls.push({ url, etag })
      const headers = new Headers(tag ? { ETag: tag } : {})
      if (etag && etag === tag) return { status: 304, ok: false, headers }
      return { status: 200, ok: true, headers, json: async () => url.includes("known=") ? { unchanged: true } : { plans: [], counts: {}, tags: [], fingerprint: "f1", malformed: [] } }
    },
  }))
  await mod.loadPlans()
  await mod.loadPlans({ refresh: true })
  assert.deepEqual(calls.at(-1), { url: "/api/plans?view=cards&limit=24", etag: 'W/"e1"' })
  assert.equal(mod.renders(), 1)
  // Another view never reuses the ETag.
  mod.state.showAll = true
  await mod.loadPlans()
  assert.deepEqual(calls.at(-1), { url: "/api/plans?view=cards", etag: undefined })
  // A hidden page that already has this view does not poll.
  mod.document.hidden = true
  await mod.loadPlans()
  assert.equal(calls.length, 3)
  mod.document.hidden = false
  // Without an ETag, a refresh sends the fingerprint.
  mod.state.etag = tag = null
  await mod.loadPlans({ refresh: true })
  assert.deepEqual(calls.at(-1), { url: "/api/plans?view=cards&known=f1", etag: undefined })
  assert.equal(mod.renders(), 2)
})

test("hosted plan page loader omits raw markdown and returns format + html", async () => {
  const source = await readFile(resolve(root, "src/routes/plans/[id]/+page.server.ts"), "utf8")
  assert.match(source, /return\s*\{\s*plan:\s*publicPlan\(plan\),\s*format:\s*sourceFormat\(markdown\),\s*html:\s*renderPlanHtml\(markdown\)\s*\}/)
})

test("plan.js reconcileRevision keeps ETag synced with loaded plan and loadPlan re-renders on 304", async () => {
  const source = await readFile(resolve(root, "src/dashboard/plan.js"), "utf8")
  // Extract the pure ETag-handling functions and run them against a stubbed fetch/state.
  const harness = `
    let renders = 0
    let remoteChanges = 0
    let reloaded = 0
    const state = { id: 'p1', plan: null, etag: null, editing: false, dirty: false }
    const liveDot = { classList: { add() {} } }
    const liveLabel = { textContent: '' }
    const window = { location: { reload() { reloaded += 1 } } }
    const document = { hidden: false }
    function render() { renders += 1 }
    function remoteChanged() { remoteChanges += 1 }
    ${source.slice(source.indexOf("async function requestConditional"), source.indexOf("function toast("))}
    ${source.slice(source.indexOf("async function loadPlan()"), source.indexOf("function connectEvents()"))}
    ;({ state, loadPlan, reconcileRevision, getCounts: () => ({ renders, remoteChanges, reloaded }) })
  `
  let current = { revision: "rev1", etag: 'W/"e1"' }
  const seenHeaders: Array<string | undefined> = []
  const ctx = vm.createContext({
    encodeURIComponent,
    fetch: async (_url: string, init?: { headers?: Record<string, string> }) => {
      const inm = init?.headers?.["If-None-Match"]
      seenHeaders.push(inm)
      if (inm && inm === current.etag) {
        return { status: 304, ok: false, headers: new Headers({ ETag: current.etag }), async json() { throw new Error("should not parse 304 body") } }
      }
      return { status: 200, ok: true, headers: new Headers({ ETag: current.etag }), async json() { return { id: "p1", revision: current.revision } } }
    },
  })
  const mod = vm.runInContext(harness, ctx)

  // Initial load gets rev1 + e1.
  await mod.loadPlan()
  assert.equal(mod.state.plan.revision, "rev1")
  assert.equal(mod.state.etag, 'W/"e1"')
  assert.equal(mod.getCounts().renders, 1)

  // Unchanged loadPlan gets 304 and still calls render() so UI state resets.
  await mod.loadPlan()
  assert.equal(mod.getCounts().renders, 2)
  assert.equal(seenHeaders.at(-1), 'W/"e1"')

  // Disk changes to rev2 while editing: reconcileRevision detects change and does NOT advance state.etag to e2.
  current = { revision: "rev2", etag: 'W/"e2"' }
  await mod.reconcileRevision()
  assert.equal(mod.getCounts().remoteChanges, 1)
  assert.equal(mod.state.plan.revision, "rev1")
  assert.equal(mod.state.etag, 'W/"e1"')

  // Subsequent loadPlan (e.g. from reloadLatest) sends e1, gets 200 with rev2 + e2 (never a stale 304!).
  await mod.loadPlan()
  assert.equal(seenHeaders.at(-1), 'W/"e1"')
  assert.equal(mod.state.plan.revision, "rev2")
  assert.equal(mod.state.etag, 'W/"e2"')
})
