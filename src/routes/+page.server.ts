import { redirect } from "@sveltejs/kit"
import type { PageServerLoad } from "./$types"

// Leave `csr` at its default here. This page only redirects, and SvelteKit skips the whole client
// build, including the entries in src/lib/hosted/client-entry.ts, when every page disables it.
export const load: PageServerLoad = () => {
  redirect(307, "/plans")
}
