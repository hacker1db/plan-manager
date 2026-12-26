import type { PageServerLoad } from "./$types"

// Server-rendered HTML with no Svelte or SvelteKit runtime in the browser. Behavior comes from
// src/lib/hosted/client/, so these components must not rely on onMount or event handlers.
export const csr = false

export const load: PageServerLoad = () => ({})
