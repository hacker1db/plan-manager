import { isPlanStatus } from "../types.ts"
import type { HostedPlan } from "./types.ts"

export type PlanCard = Pick<HostedPlan, "id" | "title" | "status" | "tags" | "updated">

// /api/plans?view=cards, the dashboard list: only the fields a card draws, for at most `limit`
// plans, with counts and tags for every match. The local Go server answers the same shape
// plus `isArchived`, which only its Archive button needs (cli/internal/server/payload.go).
export function planCards(matches: HostedPlan[], limit: string | null) {
  const counts = { all: matches.length, active: 0, completed: 0, archived: 0 }
  for (const plan of matches) if (isPlanStatus(plan.status)) counts[plan.status] += 1
  const size = Number(limit)
  const page = Number.isInteger(size) && size > 0 ? matches.slice(0, size) : matches
  return {
    plans: page.map(({ id, title, status, tags, updated }): PlanCard => ({ id, title, status, tags, updated })),
    counts,
    tags: [...new Set(matches.flatMap(plan => plan.tags))].sort(),
  }
}
