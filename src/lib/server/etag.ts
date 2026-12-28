import { createHash } from "node:crypto"
import { jsonResponse, notFound, PRIVATE_NO_STORE, publicPlan } from "./api.ts"
import { planCards } from "../hosted/cards.ts"
import { searchPlans } from "./plan-search.ts"
import type { HostedPlan } from "../hosted/types.ts"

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

export async function conditionalPlanList(
  request: Request,
  url: URL,
  store: { listPlans(): Promise<HostedPlan[]>; readMarkdown(plan: HostedPlan): Promise<string> },
): Promise<Response> {
  const plans = await store.listPlans()
  const fingerprint = createHash("sha256").update(plans.map(plan => `${plan.id}:${plan.revision}`).join("\n")).digest("hex")
  const query = url.searchParams.get("q")?.trim().toLowerCase().slice(0, 256) ?? ""
  const stateHash = plans.map(plan => `${plan.id}:${plan.revision}:${plan.status}:${plan.updated}`).join("\n")
  const cards = url.searchParams.get("view") === "cards"
  const limit = url.searchParams.get("limit")
  const etag = cards ? weakETag("cards", stateHash, query, limit ?? "") : weakETag("plans", stateHash, query)
  if (etagMatches(request.headers.get("if-none-match"), etag)) return notModified(etag)
  if (cards && url.searchParams.get("known") === fingerprint) return jsonResponse({ unchanged: true, fingerprint }, { headers: PRIVATE_NO_STORE })
  const matches = await searchPlans(plans, url, store.readMarkdown)
  if (cards) return jsonResponse({ ...planCards(matches, limit), malformed: [], fingerprint }, { headers: { ...PRIVATE_NO_STORE, ETag: etag } })
  return jsonResponse({
    plans: matches.map(plan => ({ ...publicPlan(plan), url: `/plans/${encodeURIComponent(plan.id)}`, isArchived: plan.status === "archived" })),
    malformed: [],
    fingerprint,
  }, { headers: { ...PRIVATE_NO_STORE, ETag: etag } })
}

export async function conditionalPlanDetail(
  request: Request,
  id: string,
  store: { findPlan(id: string): Promise<HostedPlan | null>; readMarkdown(plan: HostedPlan): Promise<string> },
): Promise<Response> {
  const plan = await store.findPlan(id)
  if (!plan) return notFound()
  // The plan page's change check: no Markdown, so no Blob read.
  if (new URL(request.url).searchParams.get("view") === "revision") return jsonResponse({ id: plan.id, revision: plan.revision }, { headers: PRIVATE_NO_STORE })
  const etag = `W/"${plan.revision}"`
  // Short-circuit before fetching the Markdown blob when the client already holds this revision.
  if (etagMatches(request.headers.get("if-none-match"), etag)) return notModified(etag)
  return jsonResponse({
    ...publicPlan(plan),
    markdown: await store.readMarkdown(plan),
    url: `/plans/${encodeURIComponent(plan.id)}`,
    isArchived: plan.status === "archived",
  }, { headers: { ...PRIVATE_NO_STORE, ETag: etag } })
}
