<script lang="ts">
  import type { PlanFormat } from "#lib/mdx/format.ts"
  import { PLAN_STATUSES } from "#lib/types.ts"
  import type { DashboardPlan } from "#lib/hosted/types.ts"

  // Server-rendered; src/lib/hosted/client/plan.ts adds the behavior through the data-* hooks.
  // `html` is escaped static markup produced on the server by src/lib/server/plan-markdown.tsx.
  let { plan, format, html }: { plan: DashboardPlan; format: PlanFormat; html: string } = $props()

  const formatLabel = $derived(format === "mdx" ? "MDX" : "Markdown")
</script>

<header class="hero detail-hero"><p class="eyebrow">Plan record</p><h1>{plan.title}</h1></header>
<div class="metadata">
  <div class="meta is-{plan.status}"><span class="meta-label">Status</span><span class="meta-value"><span class="status-badge {plan.status}">{plan.status}</span></span></div>
  <div class="meta"><span class="meta-label">Updated</span><time class="meta-value plan-date" datetime={plan.updated}>{plan.updated.slice(0, 10)}</time></div>
  <div class="meta"><span class="meta-label">Tags</span><span class="meta-value plan-meta">{#if plan.tags.length}{#each plan.tags as tag (tag)}<span class="plan-tag">{tag}</span>{/each}{:else}—{/if}</span></div>
  <div class="meta"><span class="meta-label">Revision</span><span class="meta-value rev" title={plan.revision}>{plan.revision.slice(0, 8)}</span></div>
</div>
<div class="detail-actions" data-plan-id={plan.id} data-plan-title={plan.title} data-plan-status={plan.status} data-format={formatLabel}>
  <select class="status-select" aria-label="Plan status" data-action="status">
    {#each PLAN_STATUSES as status (status)}<option value={status} selected={status === plan.status}>{status}</option>{/each}
  </select>
  <button class="btn" type="button" data-action="copy">Copy {formatLabel}</button>
  <a class="btn" href="/api/v1/plans/{encodeURIComponent(plan.id)}/content">Download {formatLabel}</a>
  {#if plan.status !== "archived"}<button class="btn danger" type="button" data-action="archive">Archive</button>{/if}
  <span role="status"></span>
</div>
<div class="document">{@html html}</div>
