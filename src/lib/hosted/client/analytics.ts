import { inject, pageview } from "@vercel/analytics"

// Page views only. The analytics script itself is loaded with `defer`.
export function startAnalytics(route: string): void {
  inject({ mode: import.meta.env.DEV ? "development" : "production", framework: "sveltekit", disableAutoTrack: true })
  pageview({ route, path: window.location.pathname })
}
