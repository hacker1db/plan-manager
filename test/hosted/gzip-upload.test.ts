import assert from "node:assert/strict"
import { after, beforeEach, test } from "node:test"
import { gzipSync } from "node:zlib"
import { apiError } from "../../src/lib/server/api"
import { contentEncodingKind, PayloadTooLargeError, readGzipJson, UnsupportedEncodingError } from "../../src/lib/server/gzip-json"
import { requireJsonObject, ValidationError } from "../../src/lib/server/sanitize"
import { closeViteServer, load } from "./vite-ssr"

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

function gzipRequest(body: BodyInit, encoding = "gzip"): Request {
  return new Request("https://plans.example/api/v1/plans/plan_1234/versions", {
    method: "PUT",
    headers: { "Content-Type": "application/json", "Content-Encoding": encoding },
    body,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit)
}

test("contentEncodingKind accepts identity/empty/gzip and rejects other encodings", () => {
  assert.equal(contentEncodingKind(new Request("https://plans.example/x", { method: "PUT" })), "identity")
  assert.equal(contentEncodingKind(new Request("https://plans.example/x", { method: "PUT", headers: { "Content-Encoding": "identity" } })), "identity")
  assert.equal(contentEncodingKind(new Request("https://plans.example/x", { method: "PUT", headers: { "Content-Encoding": " GZIP " } })), "gzip")
  for (const bad of ["br", "deflate", "gzip, gzip"]) {
    assert.throws(() => contentEncodingKind(gzipRequest(new Uint8Array(), bad)), UnsupportedEncodingError)
  }
  assert.equal(apiError(new UnsupportedEncodingError()).status, 415)
})

test("readGzipJson decodes valid gzipped JSON payloads, multi-member gzip, and multi-chunk streams", async () => {
  const payload = { id: "plan_1234", markdown: "# Hello\n".repeat(100) }
  const gz = gzipSync(Buffer.from(JSON.stringify(payload), "utf8"))
  const decoded = requireJsonObject(await readGzipJson(gzipRequest(gz)))
  assert.deepEqual(decoded, payload)

  // Multi-member gzip stream (concatenated gzip members).
  const jsonText = JSON.stringify(payload)
  const splitAt = Math.floor(jsonText.length / 2)
  const multiMember = Buffer.concat([
    gzipSync(Buffer.from(jsonText.slice(0, splitAt), "utf8")),
    gzipSync(Buffer.from(jsonText.slice(splitAt), "utf8")),
  ])
  assert.deepEqual(requireJsonObject(await readGzipJson(gzipRequest(multiMember))), payload)

  // Multi-chunk ReadableStream body.
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < gz.length; i += 17) controller.enqueue(gz.subarray(i, i + 17))
      controller.close()
    },
  })
  assert.deepEqual(requireJsonObject(await readGzipJson(gzipRequest(stream))), payload)

  for (const nonObject of ["null", "[]", "42", '"text"']) {
    const gzNonObj = gzipSync(Buffer.from(nonObject, "utf8"))
    const parsed = await readGzipJson(gzipRequest(gzNonObj))
    assert.throws(() => requireJsonObject(parsed), ValidationError)
  }
})

test("readGzipJson accepts ~1 MiB of HTML/tag-heavy Markdown escaped as \\u003c under default limits", async () => {
  // Simulates Go's default json.Marshal escaping '<' to '\u003c' (6x expansion).
  const row = "<tr><td>a</td></tr>\n"
  const rawMarkdown = row.repeat(Math.floor((1024 * 1024 - 128) / row.length))
  const escapedMarkdown = rawMarkdown
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\n", "\\n")
  const wireJson = `{"id":"plan_1234","markdown":"${escapedMarkdown}"}`
  assert.ok(Buffer.byteLength(wireJson) > 3 * 1024 * 1024, "expected >3 MiB JSON payload")
  const gz = gzipSync(Buffer.from(wireJson, "utf8"))
  const decoded = requireJsonObject(await readGzipJson(gzipRequest(gz)))
  assert.equal(decoded.id, "plan_1234")
  assert.equal(decoded.markdown, rawMarkdown)
})

test("readGzipJson rejects corrupt, truncated, bad-CRC, trailing-garbage, empty, and invalid JSON gzip with 400", async () => {
  const valid = gzipSync(Buffer.from('{"id":"plan_1234"}', "utf8"))
  const truncated = valid.subarray(0, valid.length - 4)
  const badCrc = Buffer.from(valid)
  badCrc[badCrc.length - 6] ^= 0xff
  const trailingGarbage = Buffer.concat([valid, Buffer.from("garbage")])

  for (const bad of [Buffer.from("not gzip bytes"), new Uint8Array(), truncated, badCrc, trailingGarbage]) {
    await assert.rejects(readGzipJson(gzipRequest(bad)), ValidationError)
  }
  const badJsonGz = gzipSync(Buffer.from("{not json", "utf8"))
  await assert.rejects(readGzipJson(gzipRequest(badJsonGz)), SyntaxError)
  assert.equal(apiError(new ValidationError("Invalid gzip body")).status, 400)
})

test("readGzipJson enforces both compressed and decompressed byte ceilings (gzip bomb defense)", async () => {
  const bomb = gzipSync(Buffer.alloc(64 * 1024, "a"))
  assert.ok(bomb.length < 1024, `expected highly compressible bomb, got ${bomb.length} B`)
  await assert.rejects(
    readGzipJson(gzipRequest(bomb), { maxCompressed: 4096, maxDecompressed: 8192 }),
    PayloadTooLargeError,
  )
  await assert.rejects(
    readGzipJson(gzipRequest(Buffer.alloc(2048, 1)), { maxCompressed: 1024, maxDecompressed: 8192 }),
    PayloadTooLargeError,
  )
  assert.equal(apiError(new PayloadTooLargeError()).status, 413)
})

test("PUT /api/v1/plans/[id]/versions checks write token before reading or decompressing gzip body", async () => {
  const { PUT } = await load("/src/routes/api/v1/plans/[id]/versions/+server.ts")
  let bodyRead = false
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      bodyRead = true
      throw new Error("body should not be read before auth")
    },
  }, { highWaterMark: 0 })
  const request = new Request("https://plans.example/api/v1/plans/plan_1234/versions", {
    method: "PUT",
    headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
    body: stream,
    duplex: "half",
  } as RequestInit)
  const response = await PUT({ request, params: { id: "plan_1234" }, locals: { auth: { user: null } } })
  assert.equal(response.status, 401)
  assert.equal(request.bodyUsed, false)
  assert.equal(bodyRead, false)
})
