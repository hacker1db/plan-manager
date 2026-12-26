import { apiError } from "#lib/server/api.ts"
import { requireOwnerResponse } from "#lib/server/auth.ts"
import { conditionalPlanDetail } from "#lib/server/etag.ts"
import { findPlan, readMarkdown } from "#lib/server/store.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params, locals }) => {
  const denied = await requireOwnerResponse(locals.auth)
  if (denied) return denied
  try {
    return await conditionalPlanDetail(request, params.id, { findPlan, readMarkdown })
  } catch (error) { return apiError(error) }
}
