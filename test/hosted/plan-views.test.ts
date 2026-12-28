import assert from "node:assert/strict"
import { after, test } from "node:test"
import { neonConfig } from "@neondatabase/serverless"
import { fixtureEnvironment, loadContract } from "../../scripts/env-contract.mjs"
import { closeViteServer, load } from "./vite-ssr"

// The compact dashboard views of the plan routes, run through the real handlers and store with
// only the database's HTTP transport replaced. Blob storage is not available here, so a handler
// that reads plan content answers 500.
const COLUMNS = ["id", "title", "status", "tags", "created_at", "updated_at", "revision", "object_key"]
const ROWS = ["a", "b", "c"].map((name, index) => [`plan-000${name}`, `Plan ${name}`, index === 2 ? "completed" : "active", JSON.stringify([name]), "2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", `rev-${name}`, `private/${name}`])
const JSONB = 3802

const previousFetch = neonConfig.fetchFunction
neonConfig.fetchFunction = async (_url: string, init: { body: string }) => {
  const { query, params } = JSON.parse(init.body) as { query: string; params: string[] }
  const rows = /WHERE id = \$1/.test(query) ? ROWS.filter(row => row[0] === params[0]) : ROWS
  return Response.json({ command: "SELECT", rowCount: rows.length, rowAsArray: true, fields: COLUMNS.map(name => ({ name, dataTypeID: name === "tags" ? JSONB : 25 })), rows })
}
after(async () => {
  neonConfig.fetchFunction = previousFetch
  await closeViteServer()
})

const owner = { auth: { user: { id: "user_owner" } } }

async function get(route: string, path: string, params: Record<string, string> = {}, locals: unknown = owner) {
  ;(await load("/src/lib/server/env.ts")).setEnvironmentSource({ ...fixtureEnvironment(loadContract()), PLAN_MANAGER_OWNER_WORKOS_USER_IDS: "user_owner", DATABASE_URL: "postgres://fixture@db.example.invalid/plans" })
  const { GET } = await load(route)
  const url = new URL(path, "https://plans.example")
  const response: Response = await GET({ request: new Request(url), url, params, locals })
  return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() }
}

const LIST = "/src/routes/api/plans/+server.ts"
const DETAIL = "/src/routes/api/plans/[id]/+server.ts"

test("the cards view limits plans, counts all of them, and answers a known fingerprint without content", async () => {
  const first = await get(LIST, "/api/plans?view=cards&limit=1")
  assert.equal(first.status, 200)
  assert.equal(first.cache, "private, no-store")
  assert.deepEqual(first.body.plans, [{ id: "plan-000a", title: "Plan a", status: "active", tags: ["a"], updated: "2026-01-02T00:00:00.000Z" }])
  assert.deepEqual(first.body.counts, { all: 3, active: 2, completed: 1, archived: 0 })
  assert.deepEqual(first.body.tags, ["a", "b", "c"])
  const fingerprint = first.body.fingerprint
  // A search reads every plan's content, so a 200 here also proves that the check runs first.
  const unchanged = await get(LIST, `/api/plans?view=cards&q=text&known=${fingerprint}`)
  assert.deepEqual([unchanged.status, unchanged.body], [200, { unchanged: true, fingerprint }])
  assert.equal((await get(LIST, "/api/plans?view=cards&known=old")).body.plans.length, 3)
})

test("without a view the list keeps its full shape and ignores the dashboard parameters", async () => {
  const { fingerprint } = (await get(LIST, "/api/plans")).body
  const { body } = await get(LIST, `/api/plans?limit=1&known=${fingerprint}`)
  assert.equal(body.plans.length, 3)
  assert.deepEqual(body.plans[0], { id: "plan-000a", title: "Plan a", status: "active", tags: ["a"], created: "2026-01-01T00:00:00.000Z", updated: "2026-01-02T00:00:00.000Z", revision: "rev-a", url: "/plans/plan-000a", isArchived: false })
})

test("the revision view returns no plan content and never reads it", async () => {
  const { status, cache, body } = await get(DETAIL, "/api/plans/plan-000b?view=revision", { id: "plan-000b" })
  assert.deepEqual([status, cache, body], [200, "private, no-store", { id: "plan-000b", revision: "rev-b" }])
  assert.equal((await get(DETAIL, "/api/plans/plan-000x?view=revision", { id: "plan-000x" })).status, 404)
})

test("the compact views stay owner-only", async () => {
  for (const [user, status] of [[null, 401], [{ id: "user_other" }, 403]] as const) {
    assert.equal((await get(LIST, "/api/plans?view=cards&known=x", {}, { auth: { user } })).status, status)
    assert.equal((await get(DETAIL, "/api/plans/plan-000a?view=revision", { id: "plan-000a" }, { auth: { user } })).status, status)
  }
})
