import assert from "node:assert/strict"
import { test } from "node:test"
import { gzipSync } from "node:zlib"
import { apiError } from "../../src/lib/server/api"
import { contentEncodingKind, PayloadTooLargeError, readGzipJson, UnsupportedEncodingError } from "../../src/lib/server/gzip-json"
import { requireJsonObject, ValidationError } from "../../src/lib/server/sanitize"

function gzipRequest(body: Uint8Array, encoding = "gzip"): Request {
  return new Request("https://plans.example/api/v1/plans/plan_1234/versions", {
    method: "PUT",
    headers: { "Content-Type": "application/json", "Content-Encoding": encoding },
    body,
  })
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

test("readGzipJson decodes valid gzipped JSON payloads and validates object shape", async () => {
  const payload = { id: "plan_1234", markdown: "# Hello\n".repeat(100) }
  const gz = gzipSync(Buffer.from(JSON.stringify(payload), "utf8"))
  const decoded = requireJsonObject(await readGzipJson(gzipRequest(gz)))
  assert.deepEqual(decoded, payload)

  for (const nonObject of ["null", "[]", "42", '"text"']) {
    const gzNonObj = gzipSync(Buffer.from(nonObject, "utf8"))
    const parsed = await readGzipJson(gzipRequest(gzNonObj))
    assert.throws(() => requireJsonObject(parsed), ValidationError)
  }
})

test("readGzipJson rejects corrupt gzip, empty body, and invalid JSON with 400", async () => {
  await assert.rejects(readGzipJson(gzipRequest(Buffer.from("not gzip bytes"))), ValidationError)
  await assert.rejects(readGzipJson(gzipRequest(new Uint8Array())), ValidationError)
  const badJsonGz = gzipSync(Buffer.from("{not json", "utf8"))
  await assert.rejects(readGzipJson(gzipRequest(badJsonGz)), SyntaxError)
  assert.equal(apiError(new ValidationError("Invalid gzip body")).status, 400)
})

test("readGzipJson enforces both compressed and decompressed byte ceilings (gzip bomb defense)", async () => {
  // Small compressed input expanding beyond maxDecompressed must fail with PayloadTooLargeError (413).
  const bomb = gzipSync(Buffer.alloc(64 * 1024, "a"))
  assert.ok(bomb.length < 1024, `expected highly compressible bomb, got ${bomb.length} B`)
  await assert.rejects(
    readGzipJson(gzipRequest(bomb), { maxCompressed: 4096, maxDecompressed: 8192 }),
    PayloadTooLargeError,
  )

  // Compressed input exceeding maxCompressed must fail before decompression.
  await assert.rejects(
    readGzipJson(gzipRequest(Buffer.alloc(2048, 1)), { maxCompressed: 1024, maxDecompressed: 8192 }),
    PayloadTooLargeError,
  )
  assert.equal(apiError(new PayloadTooLargeError()).status, 413)
})
