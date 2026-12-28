import { apiError } from "#lib/server/api.ts"
import { requireOwnerResponse } from "#lib/server/auth.ts"
import { conditionalPlanList } from "#lib/server/etag.ts"
import { listPlans, readMarkdown } from "#lib/server/store.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, url, locals }) => {
  const denied = await requireOwnerResponse(locals.auth)
  if (denied) return denied
  try {
    return await conditionalPlanList(request, url, { listPlans, readMarkdown })
  } catch (error) { return apiError(error) }
}
