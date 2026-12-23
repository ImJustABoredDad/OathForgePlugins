import { read, prepare, undoAction, InputError } from './actions.js'
import { isSceneTool, sceneTool, prepareScene, draftStatus, disposeView } from './scene.js'
const h = core.ui.createElement
const invoke = (...args) => core.nodeScript.invoke(...args)
const client = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
const enabled = () => core.settings.get('enabled') === true
let stopped = false,
  assisted = false,
  auto = false,
  modeSince = 0,
  writeTarget = null,
  working = false,
  session = 0,
  looping = false,
  config = null
let selection = null,
  record = null,
  render = () => {},
  state = 'Starting'
const pending = new Map(),
  history = new Map(),
  calls = []
let journal = [],
  storageWarning = false,
  saving = Promise.resolve()
async function fingerprint(destination) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(destination))
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}
async function restore() {
  try {
    journal = (await core.storage.get({})).history ?? []
    if (!Array.isArray(journal)) journal = []
  } catch {
    storageWarning = true
  }
}
function archive(item, record) {
  if (!core.storage || storageWarning) {
    journal.unshift({ ...record, scope: item.scope })
    journal.length = Math.min(journal.length, 100)
    return
  }
  journal.unshift({ ...record, scope: item.scope })
  journal = journal.slice(0, 100)
  while (journal.length > 1 && JSON.stringify(journal).length > 3000000) journal.pop()
  saving = saving
    .then(() => core.storage.set({ history: journal }))
    .catch(() => {
      storageWarning = true
      render()
    })
}
function status(id, status, result) {
  const item = { id, status, result }
  history.set(id, item)
  if (history.size > 100) {
    for (const key of history.keys())
      if (!pending.has(key) && key !== id) {
        history.delete(key)
        break
      }
  }
  return item
}
function finish(item, outcome, result) {
  pending.delete(item.id)
  const record = status(item.id, outcome, result)
  Object.assign(record, {
    summary: item.summary,
    review: item.details,
    at: item.time,
    mode: item.auto ? 'auto' : 'assisted'
  })
  if (outcome === 'applied' && item.undo && result?.verified !== false)
    // New spawns only know their GUIDs once saved.
    record.undo = typeof item.undo === 'function' ? item.undo(result) : item.undo
  archive(item, record)
  item.outcome = outcome
  render()
}
function expire() {
  for (const item of pending.values()) if (!item.busy && Date.now() - item.time > 900000) finish(item, 'expired')
}
function reset() {
  session++
  assisted = auto = false
  writeTarget = null
  for (const item of pending.values()) if (!item.busy) finish(item, 'cancelled')
  render()
}
function check(ticket) {
  if (stopped || !enabled() || !assisted || session !== ticket)
    throw new InputError('Write Mode is off or changed. Check the AI Integration page.')
}
let targetCache = { at: 0, value: '' }
async function target() {
  if (Date.now() - targetCache.at < 1000) return targetCache.value
  const value = await readTarget()
  targetCache = { at: Date.now(), value }
  return value
}
async function readTarget() {
  const { mysql, pluginQueries, gameVersion } = await core.settings.app.get()
  return JSON.stringify([
    mysql.host,
    mysql.port,
    mysql.user,
    mysql.worldDatabase,
    mysql.dbcDatabase,
    gameVersion,
    pluginQueries
  ])
}
// Extensions exchange JSON over fixed events. Clients cannot choose event names or service paths.
const advertised = new Map(),
  requests = new Map()
core.events?.on('oathforge.mcp.advertise', (data) => {
  if (
    !data ||
    typeof data.source !== 'string' ||
    !/^[a-z][a-z0-9.-]{1,95}$/.test(data.source) ||
    typeof data.description !== 'string'
  )
    return
  if (advertised.size < 100 || advertised.has(data.source))
    advertised.set(data.source, {
      description: data.description.slice(0, 300),
      at: Date.now()
    })
})
core.events?.on('oathforge.mcp.result', (data) => {
  const request = requests.get(data?.id)
  if (request && request.source === data.source) request.resolve(data.result)
})
async function extension(name, args, key) {
  if (!core.events) return { sources: [] }
  core.events.emit('oathforge.mcp.discover')
  await new Promise((resolve) => setTimeout(resolve, 250))
  for (const [source, r] of advertised) if (Date.now() - r.at > 5000) advertised.delete(source)
  if (name === 'list_extensions')
    return {
      sources: Array.from(advertised, ([source, { description }]) => ({
        source,
        description
      }))
    }
  if (!advertised.has(args.source)) throw new InputError('Unknown extension.')
  let timer
  try {
    return await new Promise((resolve, reject) => {
      requests.set(key, { source: args.source, resolve })
      timer = setTimeout(() => reject(new InputError('Extension did not reply.')), 5000)
      core.events.emit('oathforge.mcp.read', {
        id: key,
        source: args.source,
        entry: args.entry,
        offset: args.offset ?? 0,
        limit: args.limit
      })
    })
  } finally {
    clearTimeout(timer)
    requests.delete(key)
  }
}
function publicRecord({ scope, undo, ...r }) {
  return { ...r, canUndo: !!undo }
}
async function dispatch(name, args, key, received) {
  if (name === 'oathforge_status')
    return {
      connected: true,
      appVersion: core.appVersion,
      game: core.versions.current() || 'TrinityCore 3.3.5',
      mode: auto ? 'auto' : assisted ? 'assisted' : 'read-only',
      tools: config?.count,
      version: core.plugin.version,
      page: core.pages.current(),
      record,
      selection,
      pending: pending.size,
      draft: draftStatus()
    }
  if (name === 'list_extensions' || name === 'read_extension') return extension(name, args, key)
  if (isSceneTool(name)) return sceneTool(core, name, args)
  const plan = name === 'plan_change'
  if (!plan && !name.startsWith('propose_') && !['list_proposals', 'proposal_status'].includes(name))
    return read(core, name, args)
  if (plan) {
    name = args.tool
    args = args.args
  }
  const ticket = session
  const destination = await target(),
    scope = await fingerprint(destination)
  const records = () => [
    ...[...pending.values()]
      .filter((p) => p.scope === scope)
      .reverse()
      .map((p) => history.get(p.id)),
    ...journal.filter((r) => r.scope === scope)
  ]
  if (name === 'proposal_status') {
    const r = records().find((r) => r.id === args.id)
    return r ? publicRecord(r) : { status: 'unknown' }
  }
  if (name === 'list_proposals') {
    const all = records(),
      start = args.offset ?? 0
    return {
      total: all.length,
      results: all.slice(start, args.limit === undefined ? undefined : start + args.limit).map((r) => ({
        id: r.id,
        status: r.status,
        at: r.at,
        summary: r.summary,
        mode: r.mode,
        canUndo: !!r.undo
      }))
    }
  }
  if (!plan) {
    check(ticket)
    if (destination !== writeTarget) {
      reset()
      throw new InputError('Database changed. Re-enable Write Mode on the intended database.')
    }
    if (!received || received <= modeSince || working)
      throw new InputError('Mode or database changed, or save busy. Check mode and resubmit.')
    if (pending.size >= 10) throw new InputError('Review pending changes before submitting more.')
  }
  let action
  if (name === 'propose_undo') {
    const original = records().find((r) => r.id === args.id)
    if (!original?.undo) throw new InputError('No reversible update found here.')
    action = await undoAction(core, original.undo)
  } else if (name === 'propose_scene') action = await prepareScene(core, args)
  else action = await prepare(core, name, args)
  if (plan)
    return {
      status: 'preview',
      summary: action.summary,
      review: action.details
    }
  check(ticket)
  const item = {
    ...action,
    id: key,
    ticket,
    destination,
    scope,
    time: Date.now(),
    auto
  }
  pending.set(key, item)
  const queued = status(key, 'pending', {
    summary: action.summary,
    review: action.details
  })
  Object.assign(queued, {
    summary: action.summary,
    at: item.time,
    mode: 'assisted'
  })
  if (auto) {
    if (Date.now() - received > 30000 || !(await invoke('active', client, key))) {
      if (item.outcome) return publicRecord(history.get(key))
      finish(item, 'cancelled', 'Client disconnected or timed out.')
      return publicRecord(history.get(key))
    }
    await decide(item, true)
    const { review, ...outcome } = publicRecord(history.get(key))
    return outcome
  }
  core.ui.showToast('AI Integration has a proposal for review.', 'info')
  render()
  return queued
}
// Lists in the editor reload after the answer is sent, once per burst of changes, not once per change.
const stale = new Set()
let refreshTimer
function refreshSoon(indexes) {
  for (const index of indexes) stale.add(index)
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(async () => {
    const names = [...stale]
    stale.clear()
    for (const index of names) {
      try {
        const kind = {
          items: 'item',
          creatures: 'creature',
          gameobjects: 'gameobject',
          quests: 'quest'
        }[index]
        if (index === 'loot') {
          core.lookups.invalidate('referenceLoot')
          core.lookups.invalidate('gameobjectLoot')
          continue
        }
        if (kind) core.lookups.invalidate(kind)
        await core.indexes.get(index).load(true)
      } catch {
        core.ui.showToast('Saved. Reopen the editor to refresh the list.', 'info')
      }
    }
  }, 1500)
}
async function decide(item, approve) {
  if (working || !pending.has(item.id)) return
  if (!approve) return finish(item, 'rejected')
  working = item.busy = true
  render()
  try {
    check(item.ticket)
    if (Date.now() - item.time > 900000) throw new InputError('Expired. Request a new proposal.')
    if (item.destination !== (await target()))
      throw new InputError('Database or version changed. Request a new proposal.')
    const result = await item.commit(async () => {
      if (item.destination !== (await target()))
        throw new InputError('Database or version changed. Request a new proposal.')
      if (item.auto && !(await invoke('active', client, item.id)))
        throw new InputError('Client disconnected before save.')
      check(item.ticket)
    })
    finish(item, 'applied', result)
    core.ui.showToast(
      result.verified === false
        ? 'Saved. Check the returned values.'
        : item.index && !result.guid
          ? 'Change saved.'
          : 'Spawn saved. Reopen the map to see it.',
      result.verified === false ? 'info' : 'success'
    )
    refreshSoon([item.index].flat().filter(Boolean))
  } catch (e) {
    if (!item.outcome)
      finish(item, 'failed', e instanceof InputError ? e.message : 'Save failed. Check the record before retrying.')
    core.ui.showToast(e.message || 'Save failed.', 'error')
  } finally {
    working = false
    render()
  }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function listen() {
  if (looping || stopped || !enabled()) return
  looping = true
  while (enabled() && !stopped) {
    try {
      const job = await invoke('poll', client)
      if (stopped || !enabled()) break
      if (job?.busy) {
        if (assisted) reset()
        state = 'Connected in another window'
        render()
        await pause(3000)
        continue
      }
      if (state !== 'Ready') {
        state = 'Ready'
        render()
      }
      expire()
      if (!job) continue
      let reply
      try {
        const value = await dispatch(job.name, job.args, job.key, job.received)
        reply = { value }
      } catch (err) {
        reply = {
          error:
            err instanceof InputError
              ? err.message
              : 'Oath Forge could not complete this operation. Check the database, client files and plugin version.'
        }
      }
      calls.unshift({
        name: job.name,
        at: new Date().toLocaleTimeString(),
        ok: !reply.error
      })
      calls.length = Math.min(calls.length, 12)
      await invoke('answer', client, job.key, reply)
      render()
    } catch {
      if (stopped) break
      if (assisted) reset()
      state = 'Waiting for the local bridge'
      render()
      await pause(2000)
    }
  }
  looping = false
}
async function connect() {
  reset()
  try {
    await saving
    if (core.storage) await restore()
    config = await invoke('config')
    if (stopped) return
    // The host may reload the page while keeping an older Node bridge alive.
    if (config.version !== core.plugin.version) {
      await core.services.plugins.nodeStart(core.plugin.id, true)
      config = await invoke('config')
      if (stopped) return
      if (config.version !== core.plugin.version) throw Error('MCP version mismatch')
    }
    state = config.ready ? 'Ready' : 'Disabled'
    render()
    if (enabled()) void listen()
  } catch {
    state = 'Local bridge unavailable'
    render()
  }
}
function button(label, fn, primary = false) {
  const b = h('button', { class: 'btn small' + (primary ? ' primary' : ''), type: 'button' }, label)
  b.onclick = fn
  return b
}
function panel(title, ...nodes) {
  return h('section', { class: 'panel mcp-panel' }, h('h2', {}, title), ...nodes)
}
function draw(root) {
  const locked = !enabled() || working || state !== 'Ready'
  const mode = button('', async () => {
    if (locked) return
    if (assisted) return reset()
    const ticket = session
    try {
      const destination = await target()
      if (ticket !== session || stopped || !enabled() || state !== 'Ready') return
      writeTarget = destination
      session++
      modeSince = Date.now()
      assisted = true
      render()
    } catch {
      core.ui.showToast('Cannot identify the active database.', 'error')
    }
  })
  mode.className = 'mcp-mode'
  mode.disabled = locked
  mode.setAttribute('role', 'switch')
  mode.setAttribute('aria-checked', String(assisted))
  mode.setAttribute('aria-label', 'Write Mode')
  mode.title = assisted ? 'Switch to Read Only Mode' : 'Enable Write Mode with assisted review'
  mode.append(
    h('span', { class: assisted ? '' : 'active' }, 'Read Only Mode'),
    h('span', { class: 'mcp-direction', 'aria-hidden': 'true' }, assisted ? '\u2192' : '\u2190'),
    h('span', { class: assisted ? 'active' : '' }, 'Write Mode')
  )
  const autoButton = button('', () => {
    if (locked || !assisted || working || pending.size) return
    session++
    modeSince = Date.now()
    auto = !auto
    render()
  })
  autoButton.className = 'mcp-auto'
  autoButton.disabled = locked || !assisted || !!pending.size
  autoButton.setAttribute('role', 'switch')
  autoButton.setAttribute('aria-label', 'Auto mode')
  autoButton.setAttribute('aria-checked', String(auto))
  autoButton.append(h('span', { class: 'mcp-track' }), auto ? 'Auto on' : 'Auto off')
  const summary = panel(
    'Local MCP server',
    h(
      'div',
      { class: 'mcp-row mcp-connection' },
      h('span', { class: 'chip' + (state === 'Ready' ? ' found' : '') }, state),
      h('span', { class: 'muted' }, (config?.count ?? 0) + ' tools'),
      h('span', { class: 'spacer' }),
      h('span', { class: 'muted' }, 'Session only')
    ),
    h('div', { class: 'mcp-access' }, mode, autoButton),
    h(
      'div',
      { class: 'mcp-notice' + (auto ? ' mcp-live' : '') },
      h('strong', {}, auto ? 'Auto saves immediately' : assisted ? 'Assisted review' : 'Read only'),
      h(
        'p',
        {},
        auto
          ? 'Any connected local client can save changes without approval. Turn Auto off to review each request.'
          : assisted
            ? 'Review each change below before saving. Auto lets local clients save without approval.'
            : 'Local clients can inspect saved data and preview changes. Switch to Write Mode to review proposals.'
      )
    ),
    h(
      'p',
      { class: 'muted' },
      pending.size
        ? 'Resolve the review queue before enabling Auto. Switching to Read Only cancels pending requests.'
        : 'Restarting the plugin restores Read Only Mode. Disable local connections in Settings to stop access.'
    )
  )
  if (storageWarning) summary.append(h('p', {}, 'History storage unavailable. Check local plugin data.'))
  const queue = panel('Review changes (' + (auto ? 0 : pending.size) + ')')
  if (auto && working) queue.append(h('p', {}, 'Saving automatically...'))
  else if (!pending.size) queue.append(h('p', { class: 'muted' }, 'No changes awaiting approval.'))
  for (const item of pending.values()) {
    if (item.auto) continue
    const yes = button('Approve and save', () => void decide(item, true), true)
    const no = button('Reject', () => void decide(item, false))
    yes.disabled = no.disabled = working
    const card = h(
      'article',
      {},
      h('strong', {}, item.summary),
      h('div', { class: 'muted' }, item.id),
      item.image
        ? h('img', {
            class: 'mcp-scene',
            src: item.image,
            alt: 'Preview of this scene'
          })
        : '',
      h('pre', {}, JSON.stringify(item.details, null, 2)),
      h('div', { class: 'mcp-row' }, no, yes)
    )
    queue.append(card)
  }
  const setup = panel(
    'Connect an AI client',
    h('p', {}, 'Use Node.js 22 or newer. Choose the configuration format your client accepts. Keep Oath Forge open.')
  )
  if (config) {
    const cmd = { command: 'node', args: [config.file] }
    for (const [label, body] of [
      ['JSON', JSON.stringify({ mcpServers: { oathforge: cmd } }, null, 2)],
      ['Codex TOML', '[mcp_servers.oathforge]\ncommand = "node"\nargs = ' + JSON.stringify(cmd.args)]
    ]) {
      const copy = button('Copy ' + label, async () => {
        try {
          await navigator.clipboard.writeText(body)
          copy.textContent = 'Copied'
        } catch {
          copy.textContent = 'Select and copy below'
        }
      })
      setup.append(h('details', {}, h('summary', {}, label), h('pre', {}, body), copy))
    }
  }
  const log = panel('Change history')
  for (const x of journal.slice(0, 10)) {
    const card = h(
      'details',
      {},
      h('summary', {}, new Date(x.at).toLocaleString() + ' / ' + x.mode + ' / ' + x.status + ' / ' + x.summary),
      h('pre', {}, JSON.stringify(publicRecord(x), null, 2))
    )
    log.append(card)
  }
  if (!journal.length) log.append(h('p', { class: 'muted' }, 'No completed requests yet.'))
  if (calls.length) log.append(h('h2', {}, 'Session activity'))
  for (const x of calls) log.append(h('div', { class: 'muted' }, x.at + ' / ' + x.name + (x.ok ? '' : ' / failed')))

  if (!root.firstChild) root.append(h('div', { class: 'mcp-page' }, summary, queue, setup, log))
  else {
    const container = root.firstChild
    container.children[0].replaceWith(summary)
    // Preserve expanded setup instructions and scroll positions during read requests.
    if (!container.children[2].querySelector('details') && config) container.children[2].replaceWith(setup)
    if (container.children[1].dataset.key !== queueKey()) container.children[1].replaceWith(queue)
    container.children[3].replaceWith(log)
  }
  queue.dataset.key = queueKey()
}
function queueKey() {
  return String(working) + [...pending.keys()].join(',')
}
core.ui.addStylesheet('style.css')
core.pages.register({
  id: 'mcp',
  title: 'AI Integration',
  render(root) {
    render = () => draw(root)
    render()
    return () => {
      render = () => {}
    }
  }
})
core.ui.addToSlot('map.selection', (_, s) => {
  selection = { kind: s.kind, guid: s.guid, entry: s.entry }
  return () => {
    selection = null
  }
})
core.ui.addToSlot('record.footer', (_, r) => {
  record = { page: r.pageId, entry: r.entry }
  return () => {
    record = null
  }
})
core.versions.onChange?.(() => reset())
core.settings.onChange(() => void connect())
core.onDeactivate(() => {
  stopped = true
  reset()
  disposeView()
  void invoke('release', client).catch(() => {})
})
// Check mode has no saved settings and must perform no I/O.
if (core.settings.get('enabled') !== null) void connect()
