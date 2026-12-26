import type { PlanStatus } from "../../types.ts"
import { requestStatusChange } from "../status.ts"
import { startAnalytics } from "./analytics.ts"

const POLL_MS = 15000

// Behavior for the server-rendered plan page (HostedPlanContent.svelte and the shared shell).
function start(detail: HTMLElement, toolbar: HTMLElement): void {
  const id = toolbar.dataset.planId ?? ""
  const current = toolbar.dataset.planStatus as PlanStatus
  const format = toolbar.dataset.format ?? "Markdown"
  const select = toolbar.querySelector<HTMLSelectElement>('[data-action="status"]')
  const copy = toolbar.querySelector<HTMLButtonElement>('[data-action="copy"]')
  const archive = toolbar.querySelector<HTMLButtonElement>('[data-action="archive"]')
  const message = toolbar.querySelector<HTMLElement>('[role="status"]')
  const say = (text: string) => { if (message) message.textContent = text }

  // The server does not know the viewer's locale or time zone.
  for (const time of detail.querySelectorAll<HTMLTimeElement>("time.plan-date")) time.textContent = new Date(time.dateTime).toLocaleString()

  // A browser may restore an earlier choice on reload or Back; the plan's own status wins.
  if (select) select.value = current

  async function changeStatus(status: PlanStatus): Promise<void> {
    if (status === current) return
    const reset = () => { if (select) select.value = current }
    if (status === "archived" && !window.confirm(`Archive “${toolbar.dataset.planTitle}”?`)) return reset()
    const controls = [select, archive].filter(control => control !== null)
    for (const control of controls) control.disabled = true
    say("")
    try {
      await requestStatusChange(id, status)
      window.location.reload()
    } catch (error) {
      say(error instanceof Error ? error.message : "Could not update status")
      reset()
      for (const control of controls) control.disabled = false
    }
  }

  // The options are PLAN_STATUSES, and the status route validates the value again.
  select?.addEventListener("change", () => void changeStatus(select.value as PlanStatus))
  archive?.addEventListener("click", () => void changeStatus("archived"))

  copy?.addEventListener("click", async () => {
    copy.disabled = true
    copy.textContent = "Copying…"
    say("")
    try {
      if (!navigator.clipboard) throw new Error("Clipboard is unavailable")
      // The source is not part of the page. Safari only allows a clipboard write that starts
      // inside the click, so hand it the pending download instead of awaiting it first.
      const source = fetch(`/api/v1/plans/${encodeURIComponent(id)}/content`).then(async response => {
        if (!response.ok) throw new Error(`Request failed with ${response.status}`)
        return new Blob([await response.text()], { type: "text/plain" })
      })
      if (typeof ClipboardItem === "undefined") await navigator.clipboard.writeText(await (await source).text())
      else await navigator.clipboard.write([new ClipboardItem({ "text/plain": source })])
      say(`${format} copied`)
    } catch {
      say(`Could not copy ${format}. Try Download ${format} instead.`)
    } finally {
      copy.disabled = false
      copy.textContent = `Copy ${format}`
    }
  })

  const dot = document.querySelector<HTMLElement>("#live-dot")
  const label = document.querySelector<HTMLElement>("#live-label")
  const live = (connected: boolean) => {
    dot?.classList.toggle("disconnected", !connected)
    if (label) label.textContent = connected ? "Checking for updates" : "Unavailable"
  }

  async function checkRevision(): Promise<void> {
    if (document.visibilityState !== "visible") return
    try {
      const response = await fetch(`/api/plans/${encodeURIComponent(id)}?view=revision`)
      if (!response.ok) throw new Error(`Request failed with ${response.status}`)
      const latest = await response.json() as { revision: string }
      if (latest.revision !== detail.dataset.revision) window.location.reload()
      else live(true)
    } catch {
      live(false)
    }
  }

  live(true)
  setInterval(checkRevision, POLL_MS)
  document.addEventListener("visibilitychange", checkRevision)
}

const detail = document.querySelector<HTMLElement>("#detail")
const toolbar = detail?.querySelector<HTMLElement>(".detail-actions")
if (detail && toolbar) start(detail, toolbar)

startAnalytics("/plans/[id]")

// WebMCP preview (static/webmcp.js): Vite dev server only; production builds never mark the page.
if (import.meta.env.DEV) {
  document.documentElement.dataset.webmcp = "preview"
  const style = document.createElement("link")
  style.rel = "stylesheet"
  style.href = "/editor.css"
  const script = document.createElement("script")
  script.type = "module"
  script.src = "/webmcp.js"
  document.head.append(style, script)
}
