<script lang="ts">
  import { libraryBody, planBody } from "#lib/hosted/generated-dashboard.ts"
  import { clientEntry } from "#lib/hosted/client-entry.ts"
  import { hostedPlanShell, hostedShell } from "#lib/hosted/shell.ts"
  import type { DashboardPlan } from "#lib/hosted/types.ts"
  import type { PlanFormat } from "#lib/mdx/format.ts"
  import HostedPlanContent from "./HostedPlanContent.svelte"

  type View =
    | { kind: "library" }
    | { kind: "plan"; plan: DashboardPlan; format: PlanFormat; html: string }

  let { view }: { view: View } = $props()

  // Rendered on the server only (csr = false in src/routes/plans/+page.server.ts and [id]/+page.server.ts). The two halves of
  // the plan shell are unbalanced HTML, which is safe in a server-rendered string but would not
  // survive hydration.
  const shell = $derived(view.kind === "plan" ? hostedPlanShell(planBody, view.plan.revision) : null)
</script>

<svelte:head>
  <title>{view.kind === "plan" ? `${view.plan.title} · Plan Library` : "Plan Manager"}</title>
  <script type="module" src={clientEntry(view.kind)}></script>
  {#if view.kind === "plan" && view.html.includes('data-mermaid="pending"')}<script type="module" src={clientEntry("diagrams")}></script>{/if}
</svelte:head>

{#if view.kind === "plan" && shell}
  {@html shell.before}<HostedPlanContent plan={view.plan} format={view.format} html={view.html} />{@html shell.after}
{:else}
  {@html hostedShell(libraryBody)}
{/if}
