import adapter from "@sveltejs/adapter-vercel"
import { sveltekit } from "@sveltejs/kit/vite"
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte"
import { defineConfig } from "vite"
import { CLIENT_ENTRIES } from "./src/lib/hosted/client-entry.ts"
import { CSP_DIRECTIVES } from "./src/lib/server/csp.ts"

type CspDirectives = NonNullable<NonNullable<NonNullable<Parameters<typeof sveltekit>[0]>["csp"]>["directives"]>

// SvelteKit 3 reads project configuration from the Vite plugin; svelte.config.js is no longer used.
export default defineConfig({
  plugins: [
    {
      // Pages load no SvelteKit runtime (csr = false), so their scripts are extra client entries.
      name: "plan-manager-client-entries",
      apply: "build",
      buildStart() {
        if (this.environment.name !== "client") return
        for (const { source, fileName } of Object.values(CLIENT_ENTRIES)) this.emitFile({ type: "chunk", id: source, fileName })
      },
    },
    sveltekit({
      preprocess: vitePreprocess(),
      // Node runtime: token hashing uses node:crypto scrypt and Neon/Blob server SDKs.
      adapter: adapter({ runtime: "nodejs22.x" }),
      // Nonce-based CSP for rendered pages (hashes if a page is ever prerendered). See csp.ts.
      csp: { mode: "auto", directives: Object.fromEntries(Object.entries(CSP_DIRECTIVES).map(([name, sources]) => [name, [...sources]])) as CspDirectives },
      // SvelteKit's CSRF origin check stays on for form submissions; JSON mutations
      // also verify the Origin header in their handlers (src/lib/server/security.ts).
    }),
  ],
})
