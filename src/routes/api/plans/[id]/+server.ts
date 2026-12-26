import { apiError, jsonResponse, notFound, PRIVATE_NO_STORE, publicPlan } from "#lib/server/api.ts"
import { requireOwnerResponse } from "#lib/server/auth.ts"
import { etagMatches, notModified } from "#lib/server/etag.ts"
import { findPlan, readMarkdown } from "#lib/server/store.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params, locals }) => {
  const denied = await requireOwnerResponse(locals.auth)
  if (denied) return denied
  try {
    const plan = await findPlan(params.id)
    if (!plan) return notFound()
    const etag = `W/"${plan.revision}"`
    // Short-circuit before fetching the Markdown blob when the client already holds this revision.
    if (etagMatches(request.headers.get("if-none-match"), etag)) return notModified(etag)
    return jsonResponse({
      ...publicPlan(plan),
      markdown: await readMarkdown(plan),
      url: `/plans/${encodeURIComponent(plan.id)}`,
      isArchived: plan.status === "archived",
    }, { headers: { ...PRIVATE_NO_STORE, ETag: etag } })
  } catch (error) { return apiError(error) }
}
