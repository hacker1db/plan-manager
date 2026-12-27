import { createGunzip } from "node:zlib"
import { ValidationError } from "./sanitize.ts"

// MAX_UPLOAD_DECOMPRESSED_BYTES covers the 6x worst-case JSON \uXXXX expansion of
// MAX_MARKDOWN_BYTES (1 MiB) plus metadata envelope, while bounding gzip bombs.
export const MAX_UPLOAD_COMPRESSED_BYTES = 1536 * 1024
export const MAX_UPLOAD_DECOMPRESSED_BYTES = 6 * 1024 * 1024 + 64 * 1024

export class PayloadTooLargeError extends Error {
  constructor(message = "Request body too large") {
    super(message)
    this.name = "PayloadTooLargeError"
  }
}

export class UnsupportedEncodingError extends Error {
  constructor(message = "Unsupported Content-Encoding") {
    super(message)
    this.name = "UnsupportedEncodingError"
  }
}

export function contentEncodingKind(request: Request): "identity" | "gzip" {
  const raw = request.headers.get("content-encoding")?.trim().toLowerCase() ?? ""
  if (raw === "" || raw === "identity") return "identity"
  if (raw === "gzip") return "gzip"
  throw new UnsupportedEncodingError()
}

export async function readGzipJson(
  request: Request,
  limits: { maxCompressed?: number; maxDecompressed?: number } = {},
): Promise<unknown> {
  const maxCompressed = limits.maxCompressed ?? MAX_UPLOAD_COMPRESSED_BYTES
  const maxDecompressed = limits.maxDecompressed ?? MAX_UPLOAD_DECOMPRESSED_BYTES

  if (!request.body) throw new ValidationError("Invalid gzip body")

  // Read compressed bytes incrementally with a hard ceiling.
  const reader = request.body.getReader()
  const compressedChunks: Uint8Array[] = []
  let compressedTotal = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      compressedTotal += value.byteLength
      if (compressedTotal > maxCompressed) {
        await reader.cancel().catch(() => {})
        throw new PayloadTooLargeError()
      }
      compressedChunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  if (compressedTotal === 0) throw new ValidationError("Invalid gzip body")

  // Stream through gunzip with a hard decompressed ceiling to prevent gzip bombs.
  const decompressed = await new Promise<Buffer>((resolvePromise, rejectPromise) => {
    const gunzip = createGunzip()
    const out: Buffer[] = []
    let outTotal = 0
    let settled = false

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      gunzip.destroy()
      rejectPromise(err)
    }

    gunzip.on("data", (chunk: Buffer) => {
      outTotal += chunk.length
      if (outTotal > maxDecompressed) {
        fail(new PayloadTooLargeError())
        return
      }
      out.push(chunk)
    })
    gunzip.on("error", () => fail(new ValidationError("Invalid gzip body")))
    gunzip.on("end", () => {
      if (settled) return
      settled = true
      resolvePromise(Buffer.concat(out, outTotal))
    })

    for (const chunk of compressedChunks) {
      if (settled) break
      gunzip.write(chunk)
    }
    if (!settled) gunzip.end()
  })

  return JSON.parse(decompressed.toString("utf8"))
}
