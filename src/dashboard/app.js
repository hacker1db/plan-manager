// The default view loads only the newest plans, with counts and tags for the whole library.
// The rest are fetched once, when a filter, a tag, or "Show all" needs them.
const FIRST_PAGE = 24

const state = {
  plans: [],
  counts: { all: 0, active: 0, completed: 0, archived: 0 },
  tags: [],
  showAll: false,
  loaded: null,
  requested: 0,
  applied: 0,
  status: 'all',
  tag: null,
  query: '',
  csrfToken: null,
  fingerprint: null,
  etag: null,
  searchTimer: null,
}
const hosted = document.documentElement.dataset.dashboardEnvironment === 'hosted'

const listElement = document.querySelector('#plan-list')
const searchElement = document.querySelector('#search')
const tagListElement = document.querySelector('#tag-list')
const summaryElement = document.querySelector('#result-summary')
const warningElement = document.querySelector('#malformed-warning')
const liveDot = document.querySelector('#live-dot')
const liveLabel = document.querySelector('#live-label')
const sidebar = document.querySelector('#sidebar')
const filterToggle = document.querySelector('#filter-toggle')

async function requestConditional(pathname, etag) {
  const response = await fetch(pathname, {
    headers: etag ? { 'If-None-Match': etag } : {},
  })
  if (response.status === 304) {
    return { notModified: true, etag: response.headers.get('ETag') || etag, value: null }
  }
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || `Request failed with ${response.status}`)
  return { notModified: false, etag: response.headers.get('ETag'), value }
}

async function request(pathname, options = {}) {
  const response = await fetch(pathname, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.method === 'POST' ? { 'X-CSRF-Token': state.csrfToken } : {}),
      ...options.headers,
    },
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || `Request failed with ${response.status}`)
  return value
}

function toast(message, kind = 'success') {
  const element = document.createElement('div')
  element.className = `toast ${kind}`
  element.textContent = message
  document.querySelector('#toasts').append(element)
  setTimeout(() => element.remove(), 3500)
}

function button(label, action, className = 'btn') {
  const element = document.createElement('button')
  element.type = 'button'
  element.className = className
  element.textContent = label
  element.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
    action()
  })
  return element
}

function statusBadge(status) {
  const element = document.createElement('span')
  element.className = `status-badge ${status}`
  element.textContent = status
  return element
}

function filteredPlans() {
  return state.plans.filter(plan =>
    (state.status === 'all' || plan.status === state.status) &&
    (!state.tag || plan.tags.includes(state.tag))
  )
}

function updateCounts() {
  for (const [name, count] of Object.entries(state.counts)) {
    // Counts appear twice: the rail filters and the hero metadata strip.
    for (const element of document.querySelectorAll(`[data-count="${name}"]`)) {
      element.textContent = count
    }
  }
}

function renderTags() {
  const tags = state.tags
  tagListElement.replaceChildren()
  for (const tag of tags) {
    const element = button(tag, () => {
      state.tag = state.tag === tag ? null : tag
      applyFilter()
    }, `tag-btn${state.tag === tag ? ' active' : ''}`)
    element.setAttribute('aria-pressed', String(state.tag === tag))
    tagListElement.append(element)
  }
  if (tags.length === 0) {
    const empty = document.createElement('span')
    empty.className = 'filter-empty'
    empty.textContent = 'No tags'
    tagListElement.append(empty)
  }
}

async function changeStatus(plan, status) {
  try {
    await request(`/api/plans/${encodeURIComponent(plan.id)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    })
    toast(`Marked “${plan.title}” ${status}`)
    await loadPlans()
  } catch (requestError) {
    toast(requestError.message, 'error')
    render()
  }
}

async function archivePlan(plan) {
  if (!window.confirm(`Archive “${plan.title}”?`)) return
  try {
    await request(`/api/plans/${encodeURIComponent(plan.id)}/archive`, {
      method: 'POST',
    })
    toast(`Archived “${plan.title}”`)
    await loadPlans()
  } catch (requestError) {
    toast(requestError.message, 'error')
    render()
  }
}

async function copyPath(plan) {
  try {
    const value = await request(`/api/plans/${encodeURIComponent(plan.id)}/copy-path`, {
      method: 'POST',
    })
    await navigator.clipboard.writeText(value.path)
    toast('Path copied')
  } catch (requestError) {
    toast(requestError.message, 'error')
  }
}

async function openInEditor(plan) {
  try {
    await request(`/api/plans/${encodeURIComponent(plan.id)}/open-in-editor`, {
      method: 'POST',
    })
    toast('Opened in editor')
  } catch (requestError) {
    toast(requestError.message, 'error')
  }
}

function planCard(plan, index) {
  const article = document.createElement('article')
  article.className = `card is-${plan.status}`

  const marker = document.createElement('span')
  marker.className = 'card-index'
  marker.textContent = String(index + 1).padStart(2, '0')
  article.append(marker)

  const link = document.createElement('a')
  link.href = `/plans/${encodeURIComponent(plan.id)}`
  const title = document.createElement('h3')
  title.className = 'plan-title'
  title.textContent = plan.title
  link.append(title)
  article.append(link)

  const metadata = document.createElement('div')
  metadata.className = 'plan-meta'
  metadata.append(statusBadge(plan.status))
  const date = document.createElement('time')
  date.className = 'plan-date'
  // The local server's `updated` includes edits made outside plan-manager.
  date.dateTime = plan.updated
  date.textContent = new Date(plan.updated).toLocaleString()
  date.title = 'Last touched'
  metadata.append(date)
  for (const tag of plan.tags) {
    const tagElement = document.createElement('span')
    tagElement.className = 'plan-tag'
    tagElement.textContent = tag
    metadata.append(tagElement)
  }
  article.append(metadata)

  const actions = document.createElement('div')
  actions.className = 'plan-actions'
  const status = document.createElement('select')
  status.className = 'status-select'
  status.setAttribute('aria-label', `Status for ${plan.title}`)
  for (const value of ['active', 'completed', 'archived']) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = value
    option.selected = value === plan.status
    status.append(option)
  }
  status.addEventListener('change', () => changeStatus(plan, status.value))
  actions.append(status)
  if (!hosted) {
    actions.append(
      button('Copy path', () => copyPath(plan)),
      button('Open in editor', () => openInEditor(plan)),
    )
    if (!plan.isArchived) actions.append(button('Archive', () => archivePlan(plan), 'btn danger'))
  }
  article.append(actions)
  return article
}

function complete() {
  return state.plans.length === state.counts.all
}

function filtered() {
  return state.status !== 'all' || Boolean(state.tag)
}

// Filters and tags apply to the whole library, so load the rest of it first.
async function applyFilter() {
  if (filtered()) state.showAll = true
  render()
  if (filtered() && !complete()) await showAll()
}

async function showAll() {
  state.showAll = true
  try {
    await loadPlans()
  } catch (requestError) {
    toast(requestError.message, 'error')
    if (complete() || !filtered()) return
    summaryElement.textContent = ''
    const failure = emptyState('Plans could not be loaded', requestError.message)
    failure.append(button('Try again', applyFilter))
    listElement.replaceChildren(failure)
  }
}

function emptyState(title, message) {
  const element = document.createElement('div')
  element.className = 'empty-state'
  const heading = document.createElement('h3')
  heading.textContent = title
  const text = document.createElement('p')
  text.textContent = message
  element.append(heading, text)
  return element
}

function render() {
  updateCounts()
  renderTags()
  for (const element of document.querySelectorAll('[data-status]')) {
    const selected = element.dataset.status === state.status
    element.classList.toggle('active', selected)
    element.setAttribute('aria-pressed', String(selected))
  }
  const plans = filteredPlans()
  const partial = !complete()
  if (partial && filtered()) {
    // Matching plans may not be loaded yet; never show a partial result as the whole answer.
    const loading = document.createElement('p')
    loading.className = 'loading'
    loading.textContent = 'Loading plans…'
    summaryElement.textContent = ''
    listElement.replaceChildren(loading)
    return
  }
  const total = partial ? state.counts.all : plans.length
  const scope = [
    state.status === 'all' ? null : state.status,
    state.tag ? `tagged ${state.tag}` : null,
    state.query ? `matching “${state.query}”` : null,
  ].filter(Boolean).join(', ')
  summaryElement.textContent = `${total} ${total === 1 ? 'plan' : 'plans'}${scope ? ` · ${scope}` : ''}`
  listElement.replaceChildren()
  if (plans.length === 0) {
    listElement.append(emptyState('No plans found', 'Try another search or filter.'))
    return
  }
  listElement.append(...plans.map((plan, index) => planCard(plan, index)))
  if (partial) listElement.append(button(`Show all ${total} plans`, showAll, 'btn show-all'))
}

// The server answers without a plan list when nothing has changed since the last load of the
// same view: a 304 for its ETag or, with `refresh` and no ETag, `unchanged` for its fingerprint.
async function loadPlans({ refresh = false } = {}) {
  const query = state.query
  const params = new URLSearchParams({ view: 'cards' })
  if (query) params.set('q', query)
  else if (!state.showAll) params.set('limit', FIRST_PAGE)
  const view = params.toString()
  const etag = state.loaded === view ? state.etag : null
  if (document.hidden && etag) return
  if (refresh && !etag && state.loaded === view && state.fingerprint) params.set('known', state.fingerprint)
  const sequence = ++state.requested
  const result = await requestConditional(`/api/plans?${params}`, etag)
  // Responses can arrive out of order; an older one must not replace a newer one.
  if (sequence < state.applied || query !== state.query) return
  state.applied = sequence
  if (result.notModified || result.value.unchanged) return
  const value = result.value
  state.loaded = view
  state.etag = result.etag
  state.plans = value.plans
  state.counts = value.counts
  state.tags = value.tags
  if (state.tag && !state.tags.includes(state.tag)) state.tag = null
  state.fingerprint = value.fingerprint
  warningElement.hidden = value.malformed.length === 0
  warningElement.textContent = value.malformed.length === 1
    ? 'One malformed Markdown file was skipped.'
    : `${value.malformed.length} malformed Markdown files were skipped.`
  render()
}

function refreshPlans() {
  // The local fingerprint trails the disk by a moment, so there a refresh reads the plans again.
  if (document.visibilityState === 'visible') loadPlans({ refresh: hosted }).catch(() => {})
}

function connectEvents() {
  if (hosted) {
    liveDot.classList.remove('disconnected')
    liveLabel.textContent = 'Checking for updates'
    setInterval(refreshPlans, 15000)
    return
  }
  const events = new EventSource('/_events')
  events.addEventListener('open', () => {
    liveDot.classList.remove('disconnected')
    liveLabel.textContent = 'Live'
  })
  events.addEventListener('error', () => {
    liveDot.classList.add('disconnected')
    liveLabel.textContent = 'Reconnecting'
  })
  events.addEventListener('connected', async event => {
    const value = JSON.parse(event.data)
    if (state.fingerprint && value.fingerprint !== state.fingerprint) {
      await loadPlans().catch(requestError => toast(requestError.message, 'error'))
    }
  })
  events.addEventListener('library', async event => {
    const value = JSON.parse(event.data)
    if (value.fingerprint !== state.fingerprint) {
      await loadPlans().catch(requestError => toast(requestError.message, 'error'))
    }
  })
}

for (const element of document.querySelectorAll('[data-status]')) {
  element.addEventListener('click', () => {
    state.status = element.dataset.status
    applyFilter()
  })
}

searchElement.addEventListener('input', () => {
  clearTimeout(state.searchTimer)
  state.searchTimer = setTimeout(async () => {
    state.query = searchElement.value.trim()
    await loadPlans().catch(requestError => toast(requestError.message, 'error'))
  }, 180)
})

filterToggle.addEventListener('click', () => {
  const open = sidebar.classList.toggle('open')
  filterToggle.setAttribute('aria-expanded', String(open))
})

document.addEventListener('visibilitychange', refreshPlans)

async function start() {
  try {
    if (!hosted) {
      const session = await request('/_session')
      state.csrfToken = session.csrfToken
    }
    await loadPlans()
    connectEvents()
  } catch (requestError) {
    listElement.replaceChildren(emptyState('Library unavailable', requestError.message))
    toast(requestError.message, 'error')
  }
}

start()
