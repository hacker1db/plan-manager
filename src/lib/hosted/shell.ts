function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!)
}

// Adapts a generated dashboard body (src/dashboard/*.html) for the hosted app.
export function hostedShell(body: string, revision?: string): string {
  const hosted = body
    .replace('<div class="rail-foot">', '<div class="rail-foot"><form method="post" action="/sign-out"><button type="submit" class="action">Sign out</button></form>')
    .replace("<span>Local only · 127.0.0.1</span>", "<span>Private · Owner access</span>")
    .replaceAll('data-dashboard-environment="local"', 'data-dashboard-environment="hosted"')
  return revision === undefined ? hosted : hosted.replace('<div id="detail">', `<div id="detail" data-revision="${escapeAttribute(revision)}">`)
}

const PLACEHOLDER = '<p class="loading">Loading plan…</p>'

// The plan page's shell around the server-rendered plan, which replaces the loading placeholder.
export function hostedPlanShell(body: string, revision: string): { before: string; after: string } {
  const [before, after, ...rest] = hostedShell(body, revision).split(PLACEHOLDER)
  if (before === undefined || after === undefined || rest.length) throw new Error("plan.html must have exactly one loading placeholder")
  return { before, after }
}
