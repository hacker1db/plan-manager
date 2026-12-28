<script lang="ts">
  import "../../../plan.css"
  import SharedDashboard from "#lib/components/SharedDashboard.svelte"
  import type { PageData } from "./$types"

  let { data }: { data: PageData } = $props()
</script>

<SharedDashboard view={{ kind: "plan", plan: data.plan, format: data.format, html: data.html }} />
