import { createHash } from "node:crypto"
import { PRIVATE_NO_STORE } from "./api.ts"

// Weak ETag helper for conditional polling (RFC 9110 §8.8.3).
export function weakETag(...parts: string[]): string {
  const hash = createHash("sha256")
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) hash.update("\0")
    hash.update(parts[i])
  }
  return `W/"${hash.digest("hex").slice(0, 32)}"`
}

function stripWeak(tag: string): string {
  const trimmed = tag.trim()
  return trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed
}

export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch || !etag) return false
  const target = stripWeak(etag)
  for (const part of ifNoneMatch.split(",")) {
    const trimmed = part.trim()
    if (trimmed === "*") return true
    if (stripWeak(trimmed) === target) return true
  }
  return false
}

export function notModified(etag: string): Response {
  return new Response(null, { status: 304, headers: { ...PRIVATE_NO_STORE, ETag: etag } })
}
