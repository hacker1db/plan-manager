import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const root = resolve(fileURLToPath(new URL("../..", import.meta.url)))
const script = resolve(root, "scripts/check-hosted-env.mjs")

// Obvious placeholders only; the assertions below prove none of them is ever echoed.
const PLACEHOLDERS = {
  WORKOS_CLIENT_ID: "placeholder-client-id",
  WORKOS_API_KEY: "placeholder-api-key",
  WORKOS_COOKIE_PASSWORD: "placeholder-cookie-password-0123456789",
  WORKOS_REDIRECT_URI: "https://plans.example/callback",
  PLAN_MANAGER_OWNER_WORKOS_USER_IDS: "placeholder-owner",
  PLAN_MANAGER_WORKOS_AUTHKIT_DOMAIN: "https://auth.example",
  PLAN_MANAGER_WORKOS_CLI_CLIENT_ID: "placeholder-cli-client",
  PLAN_MANAGER_WORKOS_CLI_AUDIENCE: "placeholder-audience",
  DATABASE_URL: "postgres://placeholder-database",
  BLOB_READ_WRITE_TOKEN: "placeholder-blob-token",
  PLAN_MANAGER_TOKEN_PEPPER: "placeholder-pepper",
}

async function run(env: Record<string, string>) {
  // Start from an empty environment (plus PATH for node) so the developer's shell cannot leak in.
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [script], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" })
    return { status: 0, output: `${stdout}${stderr}` }
  } catch (error) {
    const failed = error as { code?: number | string | null; stdout?: string; stderr?: string; message?: string }
    const output = `${failed.stdout ?? ""}${failed.stderr ?? ""}`
    if (typeof failed.code === "number") return { status: failed.code, output }
    return { status: null, output: output || (failed.message ?? String(error)) }
  }
}

function assertNoValues(output: string) {
  for (const [key, value] of Object.entries(PLACEHOLDERS)) assert.equal(output.includes(value), false, `${key} value leaked into output`)
}

describe("hosted environment guard", { concurrency: true }, () => {
  test("production build fails and lists every missing variable name", async () => {
    const { status, output } = await run({ VERCEL_ENV: "production" })
    assert.notEqual(status, 0)
    for (const key of Object.keys(PLACEHOLDERS)) assert.match(output, new RegExp(`\\b${key}\\b`))
  })

  test("production build passes with a complete placeholder environment and prints no values", async () => {
    const { status, output } = await run({ VERCEL_ENV: "production", ...PLACEHOLDERS })
    assert.equal(status, 0, output)
    assertNoValues(output)
  })

  test("production build rejects a short cookie password and a blank owner list without echoing values", async () => {
    const shortValue = "placeholder-short"
    const { status, output } = await run({ VERCEL_ENV: "production", ...PLACEHOLDERS, WORKOS_COOKIE_PASSWORD: shortValue, PLAN_MANAGER_OWNER_WORKOS_USER_IDS: " , " })
    assert.notEqual(status, 0)
    assert.match(output, /WORKOS_COOKIE_PASSWORD/)
    assert.match(output, /PLAN_MANAGER_OWNER_WORKOS_USER_IDS/)
    assert.doesNotMatch(output, /DATABASE_URL/)
    assert.equal(output.includes(shortValue), false)
    assertNoValues(output)
  })

  test("the guard does nothing outside Vercel production", async () => {
    const results = await Promise.all([run({}), run({ VERCEL_ENV: "preview" }), run({ VERCEL_ENV: "development" })])
    for (const result of results) assert.equal(result.status, 0)
  })

  // Regression: these four were missing or invalid in a failed production deploy. Each alone must fail the build.
  for (const key of ["WORKOS_API_KEY", "PLAN_MANAGER_OWNER_WORKOS_USER_IDS", "PLAN_MANAGER_WORKOS_CLI_CLIENT_ID", "PLAN_MANAGER_WORKOS_CLI_AUDIENCE"]) {
    for (const [label, value] of [["missing", undefined], ["blank", "   "]] as const) {
      test(`production build fails when ${key} is ${label}, naming only that key`, async () => {
        const env: Record<string, string> = { VERCEL_ENV: "production", ...PLACEHOLDERS }
        if (value === undefined) delete env[key]
        else env[key] = value
        const { status, output } = await run(env)
        assert.notEqual(status, 0)
        assert.match(output, new RegExp(`- ${key}\\b`))
        assert.equal((output.match(/^ {2}- /gm) ?? []).length, 1, output)
        assertNoValues(output)
      })
    }
  }

  // Contract: .env.example (which the CI production build reads) must list every key the guard requires,
  // so a new required key cannot reach main without the CI fixture, docs, and operators knowing about it.
  test(".env.example lists every variable the production guard requires", async () => {
    const example = readFileSync(resolve(root, ".env.example"), "utf8")
    const listed = new Set([...example.matchAll(/^([A-Z0-9_]+)=/gm)].map(match => match[1]))
    const { output } = await run({ VERCEL_ENV: "production" })
    const required = [...output.matchAll(/^ {2}- ([A-Z0-9_]+)$/gm)].map(match => match[1])
    assert.ok(required.length > 0, output)
    for (const key of required) assert.ok(listed.has(key), `${key} is required in production but missing from .env.example`)
  })
})
