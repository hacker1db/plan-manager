import { createHash } from "node:crypto"
import { apiError, jsonResponse, PRIVATE_NO_STORE, publicPlan } from "#lib/server/api.ts"
import { requireOwnerResponse } from "#lib/server/auth.ts"
import { etagMatches, notModified, weakETag } from "#lib/server/etag.ts"
import { searchPlans } from "#lib/server/plan-search.ts"
import { listPlans, readMarkdown } from "#lib/server/store.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url, locals }) => {
  const denied = await requireOwnerResponse(locals.auth)
  if (denied) return denied
  try {
    const plans = await listPlans()
    const fingerprint = createHash("sha256").update(plans.map(plan => `${plan.id}:${plan.revision}`).join("\n")).digest("hex")
    const query = url.searchParams.get("q")?.trim().toLowerCase().slice(0, 256) ?? ""
    const stateHash = plans.map(plan => `${plan.id}:${plan.revision}:${plan.status}:${plan.updated}`).join("\n")
    const etag = weakETag("plans", stateHash, query)
    if (etagMatches(request.headers.get("if-none-match"), etag)) return notModified(etag)
    const matches = await searchPlans(plans, url, readMarkdown)
    return jsonResponse({
      plans: matches.map(plan => ({ ...publicPlan(plan), url: `/plans/${encodeURIComponent(plan.id)}`, isArchived: plan.status === "archived" })),
      malformed: [],
      fingerprint,
    }, { headers: { ...PRIVATE_NO_STORE, ETag: etag } })
  } catch (error) { return apiError(error) }
}
