// The browser scripts for server-rendered pages. vite.config.ts emits each source as a client
// chunk with this fixed name; Vite serves the source directly in development. The URL is not
// hashed, so browsers revalidate it, while everything it imports is hashed and immutable.
export const CLIENT_ENTRIES = {
  library: { source: "src/lib/hosted/client/library.ts", fileName: "_app/library.js" },
  plan: { source: "src/lib/hosted/client/plan.ts", fileName: "_app/plan.js" },
  diagrams: { source: "src/lib/hosted/client/diagrams.ts", fileName: "_app/diagrams.js" },
} as const

export function clientEntry(page: keyof typeof CLIENT_ENTRIES): string {
  const entry = CLIENT_ENTRIES[page]
  return `/${import.meta.env.DEV ? entry.source : entry.fileName}`
}
