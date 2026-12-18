// Chests: an editor page for chests.
//
// A chest is a gameobject_template row of type 3 (GAMEOBJECT_TYPE_CHEST) with a display, a lock
// that opens it (Data0) and a loot entry (Data1) whose gameobject_loot_template rows are what it
// gives; the money inside is gameobject_template_addon mingold–maxgold. Save writes all of them
// in one transaction.
//
// From the TrinityCore source: GameObject::Use has no case for chests: the client opens one by
// casting the spell of its lock (Spell::EffectOpenLock), which then calls Player::SendLoot.
// SendLoot fills the loot from LootTemplates_Gameobject with GetLootId() (Data1) and adds the
// addon's Mingold–Maxgold. LoadLootTemplates_Gameobject reports a Data1 with no rows.
const { toNumber, defaultRow, validateRow } = core.schema
const h = core.ui.createElement
const { gameobjectTemplate, gameobjectTemplateAddon, dataFieldsFor } = core.schema.tables.gameobject
/** loot_template with this page's table name: the same columns in every *_loot_template table. */
const objectLoot = { ...core.schema.tables.loot.lootTemplate, name: 'gameobject_loot_template' }
const questTables = core.schema.tables.quest.GAMEOBJECT_QUEST_TABLES

/** GAMEOBJECT_TYPE_CHEST. */
const CHEST_TYPE = 3
/** gameobject_template.entry is a signed int. */
const MAX_ENTRY = 2147483647

/** Locks anyone can open, from Lock.dbc (3.3.5). 57 is what Blizzard's treasure chests use. */
const CHEST_LOCKS = [
  { value: 57, label: 'Open (treasure chest)', hint: 'Lock 57: Open or Treasure, no skill needed' },
  { value: 43, label: 'Open kneeling', hint: 'Lock 43: Open Kneeling, no skill needed (the player kneels)' },
  { value: 1691, label: 'Open', hint: 'Lock 1691: Open, no skill needed' },
  {
    value: 0,
    label: 'No lock (can’t be opened)',
    hint: 'Chests open through their lock’s spell; without one a click does nothing'
  }
]

/** Chest models from GameObjectDisplayInfo.dbc (3.3.5), for the quick pick next to the display field. */
const CHEST_DISPLAYS = [
  { value: 259, label: 'Treasure Chest' },
  { value: 10, label: 'Wooden Chest' },
  { value: 1, label: 'Wooden Chest 2' },
  { value: 41, label: 'Wooden Chest 3' },
  { value: 4192, label: 'Wooden Chest 4' },
  { value: 1447, label: 'Iron-bound Chest' },
  { value: 5743, label: 'Iron-bound chest 2' },
  { value: 5744, label: 'Iron-bound chest 3' },
  { value: 8501, label: 'Helm Chest' },
  { value: 2450, label: 'Troll Chest' },
  { value: 1387, label: 'Titan Chest' },
  { value: 6502, label: 'Ahn’Qiraj Chest' },
  { value: 7763, label: 'Vrykul Chest' },
  { value: 8508, label: 'Scourge Chest' },
  { value: 9069, label: 'Argent Crusade Chest' },
  { value: 9280, label: 'Alliance Chest' },
  { value: 9281, label: 'Horde Chest' },
  { value: 9233, label: 'Icecrown Citadel Chest' },
  { value: 8685, label: 'Ulduar Chest' },
  { value: 8627, label: 'Ulduar Chest (lightning)' },
  { value: 8630, label: 'Ulduar Chest (ice)' },
  { value: 8628, label: 'Ulduar Chest (leaf)' },
  { value: 8686, label: 'Ulduar Chest (gears)' },
  { value: 8691, label: 'Ulduar Chest (cosmic)' }
]

/**
 * Values for a new chest, on top of the gameobject_template column defaults, as Blizzard's
 * Battered Chest (2843): treasure chest model, lock 57, consumable (despawns once looted and
 * comes back after the spawn's respawn time), group loot rules. Data1 is set to the entry.
 */
const NEW_CHEST = { type: CHEST_TYPE, displayId: 259, size: 1, Data0: 57, Data3: 1, Data15: 1 }

/** gameobject_template with the chest's Data columns labelled, and the lock as a list of locks anyone can open. */
const { used, unused } = dataFieldsFor(CHEST_TYPE)
const chestTable = {
  ...gameobjectTemplate,
  fields: gameobjectTemplate.fields.map((f) => {
    if (f.column === 'Data0') {
      const lock = used.find((u) => u.column === 'Data0')
      return {
        ...lock,
        label: 'Lock (Data0)',
        hint: 'Lock.dbc id. Chests open through their lock’s spell; 57 is the usual treasure chest lock. Other locks (lockpicking, keys) can be set on the Game Objects page.',
        control: { kind: 'select', options: CHEST_LOCKS }
      }
    }
    return [...used, ...unused].find((u) => u.column === f.column) ?? f
  })
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const contents = (rows, money) =>
  rows === 0 && money === 0
    ? 'Empty'
    : [rows ? plural(rows, 'item') : '', money ? 'money' : ''].filter(Boolean).join(' + ')
const lockLabel = (lock) => CHEST_LOCKS.find((o) => o.value === lock && lock !== 0)?.label ?? `Lock ${lock}`

// ── Tables, rows, SQL ───────────────────────────────────────────────

const quote = (column) => '`' + column + '`'
/** The table's own columns of a database row. */
const pick = (table, raw) =>
  Object.fromEntries(table.fields.map((f) => [f.column, raw[f.column] === undefined ? f.default : raw[f.column]]))
/** The row checked against the table, with only its columns; throws on the first bad value. */
function clean(table, row) {
  const errors = Object.values(validateRow(table, row))
  if (errors.length) throw new Error(`${table.name}: ${errors[0]}`)
  return Object.fromEntries(table.fields.map((f) => [f.column, row[f.column]]))
}
/** The plugin's SQL is in its query sets (the queries folder), run by name. */
const queries = core.database.queries
const insert = (table, row) => [
  'row.insert',
  table.fields.map((f) => row[f.column]),
  {
    table: table.name,
    columns: table.fields.map((f) => quote(f.column)).join(', '),
    placeholders: table.fields.map(() => '?').join(', ')
  }
]
const update = (table, row) => {
  const fields = table.fields.filter((f) => !table.key.includes(f.column))
  return [
    'row.update',
    [...fields.map((f) => row[f.column]), ...table.key.map((k) => row[k])],
    {
      table: table.name,
      assignments: fields.map((f) => `${quote(f.column)} = ?`).join(', '),
      conditions: table.key.map((k) => `${quote(k)} = ?`).join(' AND ')
    }
  ]
}

/** Validates the loot rows, forces their Entry and checks the (Entry, Item) primary key. */
function lootRows(rows, entry) {
  const result = rows.map((row) => clean(objectLoot, { ...row, Entry: entry }))
  const seen = new Set()
  for (const row of result) {
    if (seen.has(row.Item))
      throw new Error(`Item ${row.Item} is listed twice; each Item must be unique within an entry.`)
    seen.add(row.Item)
  }
  return result
}

/** Other game objects whose loot (chests and fishing holes: GetLootId) is `lootId`. */
const lootUsers = (lootId, except) => queries.run('template.loot-users', [lootId, except])

async function countSpawns(entry) {
  const [{ n }] = await queries.run('spawn.count', [entry])
  return Number(n)
}

/** Rows left over at a loot entry would silently become the new chest's loot. */
async function assertLootFree(lootId) {
  const [{ n }] = await queries.run('loot.count', [lootId])
  if (n > 0)
    throw new Error(
      `gameobject_loot_template already has ${n} rows for entry ${lootId}. Pick another entry, or remove them on the Loot page (Game Object tab).`
    )
}

async function loadChest(entry) {
  const [raw] = await queries.run('template.select', [entry])
  if (!raw) return null
  const template = pick(gameobjectTemplate, raw)
  const [addon] = await queries.run('addon.select', [entry])
  const lootId = Number(template.Data1)
  let rows = []
  let lootShared = []
  if (lootId > 0) {
    const loot = await queries.run('loot.select', [lootId])
    rows = loot.map((r) => pick(objectLoot, r))
    lootShared = await lootUsers(lootId, entry)
  }
  return {
    template,
    addon: addon ? pick(gameobjectTemplateAddon, addon) : { ...defaultRow(gameobjectTemplateAddon), entry },
    rows,
    lootShared,
    spawns: await countSpawns(entry)
  }
}

/** The statements that write the template, the addon (only when something in it is set) and the loot rows. */
function writeStatements(entry, template, addon, loot) {
  const item = clean(gameobjectTemplate, { ...template, entry })
  const addonRow = clean(gameobjectTemplateAddon, { ...addon, entry })
  const defaults = defaultRow(gameobjectTemplateAddon)
  const used = gameobjectTemplateAddon.fields.some(
    (f) => f.column !== 'entry' && addonRow[f.column] !== defaults[f.column]
  )
  const lootId = Number(item.Data1)
  if (!(lootId > 0) && loot.length)
    throw new Error('The chest has no loot entry (Data1), so its contents can’t be saved.')
  return {
    item,
    statements: [
      update(gameobjectTemplate, item),
      ['addon.delete', [entry]],
      ...(used ? [insert(gameobjectTemplateAddon, addonRow)] : []),
      ...(lootId > 0
        ? [['loot.delete', [lootId]], ...lootRows(loot, lootId).map((row) => insert(objectLoot, row))]
        : [])
    ]
  }
}

/** Updates the game object and its addon and replaces its loot rows, in one transaction. */
async function saveChest(record) {
  const entry = toNumber(record.template.entry)
  if (!(entry > 0) || entry > MAX_ENTRY) throw new Error(`The entry must be from 1 to ${MAX_ENTRY}.`)
  const [found] = await queries.run('template.exists', [entry])
  if (!found) throw new Error(`Game object ${entry} no longer exists.`)
  const template = { ...record.template, entry }
  // A chest without a loot entry gets its own one (its entry) once it holds something.
  if (!(Number(template.Data1) > 0) && record.rows.length) {
    await assertLootFree(entry)
    template.Data1 = entry
  }
  await queries.transaction(writeStatements(entry, template, record.addon, record.rows).statements)
  return loadChest(entry)
}

/** New: chest defaults and no loot. Duplicate: a copy with its own copy of the loot (spawns are not copied). */
async function createChest(entry, name, copyFrom) {
  if (!(entry > 0) || entry > MAX_ENTRY) throw new Error(`The entry must be from 1 to ${MAX_ENTRY}.`)
  const trimmed = String(name ?? '').trim()
  if (!trimmed) throw new Error('Give it a name.')
  let source
  if (copyFrom !== undefined) {
    source = await loadChest(copyFrom)
    if (!source) throw new Error(`Game object ${copyFrom} no longer exists.`)
  } else {
    source = {
      template: { ...defaultRow(gameobjectTemplate), ...NEW_CHEST },
      addon: defaultRow(gameobjectTemplateAddon),
      rows: []
    }
  }
  // Every new chest gets a loot entry of its own, equal to its entry.
  const template = { ...source.template, entry, name: trimmed, Data1: entry }
  const [taken] = await queries.run('template.exists', [entry])
  if (taken) throw new Error(`Entry ${entry} is already used by game object "${taken.name}".`)
  await assertLootFree(entry)
  const { item, statements } = writeStatements(entry, template, source.addon, source.rows)
  // The new row is inserted first; writeStatements' UPDATE then sets the same values.
  await queries.transaction([insert(gameobjectTemplate, item), ...statements])
  return loadChest(entry)
}

/** Above every game object and every game object loot entry, so the new chest's loot entry is free. */
async function nextEntry() {
  const [{ next }] = await queries.run('entry.next')
  return Number(next)
}

/**
 * Deletes the game object and its addon row, its loot rows unless another game object uses the
 * same loot entry, its quest rows, and optionally its spawns (gameobject + gameobject_addon).
 */
async function deleteChest(entry, _name, deleteSpawns) {
  const [raw] = await queries.run('template.loot-entry', [entry])
  const lootId = Number(raw?.Data1 ?? 0)
  const statements = []
  if (lootId > 0 && (await lootUsers(lootId, entry)).length === 0) statements.push(['loot.delete', [lootId]])
  for (const key of ['questStarts', 'questEnds'])
    statements.push(['quest-relation.delete', [entry], { table: questTables[key].name }])
  let spawns = 0
  if (deleteSpawns) {
    spawns = await countSpawns(entry)
    statements.push(['spawn.delete-addons', [entry]], ['spawn.delete', [entry]])
  }
  statements.push(['addon.delete', [entry]], ['template.delete', [entry]])
  await queries.transaction(statements)
  return `Deleted chest ${entry}${deleteSpawns ? ` and ${plural(spawns, 'spawn')}` : ''}.`
}

// ── Checks ──────────────────────────────────────────────────────────

const CHEST_SECTIONS = [
  ['Chest', ['name', 'castBarCaption', 'IconName']],
  ['Model', ['displayId', 'size']],
  ['Opening', ['Data0', 'Data9', 'Data3', 'Data2', 'Data15']],
  ['Triggers', ['Data6', 'Data7']]
]
const ADDON_COLUMNS = ['faction', 'flags']
const MONEY_COLUMNS = ['mingold', 'maxgold']
const CHEST_COLUMNS = CHEST_SECTIONS.flatMap(([, columns]) => columns)

/**
 * The game object's checks (ObjectMgr::LoadGameObjectTemplate, LoadGameObjectTemplateAddons), what
 * opening it needs (Spell::EffectOpenLock, Player::SendLoot) and the loot rows' checks (LootMgr.cpp).
 */
function chestIssues(record) {
  const t = record.template
  const a = record.addon
  const issues = []
  const add = (level, message, prefix, column) =>
    issues.push({
      level,
      message,
      tab:
        prefix === 'a' && !MONEY_COLUMNS.includes(column)
          ? 'chest'
          : prefix === 'a'
            ? 'contents'
            : prefix
              ? 'chest'
              : 'contents',
      // Only the template's own fields can be focused from here.
      key: prefix === 't' ? `t:${column}` : undefined
    })

  for (const [column, message] of Object.entries(validateRow(chestTable, t))) add('error', message, 't', column)
  for (const [column, message] of Object.entries(
    validateRow(gameobjectTemplateAddon, { ...a, entry: toNumber(t.entry) || 1 })
  ))
    add('error', `Addon: ${message}`, 'a', column)
  if (typeof t.name === 'string' && !t.name.trim()) add('error', 'Name is required.', 't', 'name')
  if (toNumber(a.mingold) > toNumber(a.maxgold)) add('error', 'Min money is higher than max money.', 'a', 'mingold')

  if (toNumber(t.Data0) === 0)
    add(
      'warning',
      'No lock: chests open by casting their lock’s spell, so this one can’t be opened. Use 57.',
      't',
      'Data0'
    )
  if (toNumber(t.displayId) === 0) add('warning', 'No display: the chest is invisible.', 't', 'displayId')
  if (toNumber(t.size) <= 0) add('warning', 'Size should be above 0 (1 = normal size).', 't', 'size')
  if (toNumber(t.Data3) > 1)
    add('warning', 'Consumable (Data3) should be 0 or 1; the server logs an error.', 't', 'Data3')
  if (record.rows.length === 0 && toNumber(a.maxgold) === 0)
    add('warning', 'The chest is empty: add items or money on the Contents tab.')
  if (record.rows.length > 0 && toNumber(a.maxgold) === 0 && record.rows.every((r) => toNumber(r.QuestRequired) !== 0))
    add('warning', 'Every item needs a quest: players without one of those quests find the chest empty.')

  issues.push(
    ...core.loot.validate({ entry: toNumber(t.Data1) || toNumber(t.entry), rows: record.rows }, 'gameobject', {
      tab: 'contents',
      allowEmpty: true
    })
  )
  return issues
}

// ── Tabs ────────────────────────────────────────────────────────────

const callout = (kind, ...children) =>
  h(
    'div',
    { class: kind ? `callout ${kind}` : 'callout' },
    core.ui.icon(kind === 'warning' ? 'warning' : 'info'),
    h('div', {}, ...children)
  )

/** A dropdown of chest models next to the display field; picking one sets displayId. */
function modelPicker(editor) {
  const current = Number(editor.draft.template.displayId)
  const known = CHEST_DISPLAYS.some((o) => o.value === current)
  const select = h(
    'select',
    { class: 'small', title: 'Pick a chest model (sets the display)' },
    h('option', { value: '' }, known ? '' : 'Chest models…'),
    ...CHEST_DISPLAYS.map((o) => h('option', { value: String(o.value) }, `${o.label} (${o.value})`))
  )
  select.value = known ? String(current) : ''
  select.addEventListener('change', () => {
    if (select.value) editor.update((r) => (r.template.displayId = Number(select.value)))
  })
  return select
}

function chestTab(root, editor) {
  const template = editor.draft.template
  if (Number(template.type) !== CHEST_TYPE)
    root.append(
      callout(
        'warning',
        h(
          'p',
          {},
          `This game object is type ${String(template.type)}, not a chest. Change its type on the Game Objects page.`
        )
      )
    )
  root.append(
    callout(
      '',
      h(
        'p',
        { class: 'muted' },
        'The chest is a gameobject_template row (type 3); what it gives is in gameobject_loot_template and the addon’s money (Contents tab). Save writes all of them. Every other column is on the Game Objects page.'
      ),
      h(
        'p',
        { class: 'muted' },
        'To put it in the world: Editor → Game Objects mode → Spawn (+), pick the chest, click the ground, Save.'
      )
    ),
    ...CHEST_SECTIONS.map(([title, columns]) =>
      editor.section(title, columns, title === 'Model' ? { actions: [modelPicker(editor)] } : undefined)
    ),
    editor.section('Faction & flags', ADDON_COLUMNS, { table: gameobjectTemplateAddon, row: (r) => r.addon })
  )
}

function contentsTab(root, editor) {
  const lootId = Number(editor.draft.template.Data1)
  const shared = editor.draft.lootShared ?? []
  root.append(
    h(
      'p',
      { class: 'tab-intro muted' },
      lootId > 0
        ? `Loot entry ${lootId} (Data1) in gameobject_loot_template.`
        : 'No loot entry yet (Data1 is 0): Save gives the chest its own, equal to its entry.'
    )
  )
  if (shared.length)
    root.append(
      callout(
        'warning',
        h(
          'p',
          {},
          `Loot entry ${lootId} is also used by ${plural(shared.length, 'other game object')}; changes here change their loot too. Duplicate gives a chest loot of its own.`
        ),
        h(
          'ul',
          { class: 'plain-list' },
          ...shared.slice(0, 8).map((s) => h('li', {}, `${s.entry} ${s.name}`)),
          ...(shared.length > 8 ? [h('li', { class: 'muted' }, `… and ${shared.length - 8} more`)] : [])
        )
      )
    )
  root.append(
    editor.section('Money inside', MONEY_COLUMNS, { table: gameobjectTemplateAddon, row: (r) => r.addon }),
    ...editor.lootGrid('Items inside')
  )
}

// ── The page ────────────────────────────────────────────────────────

function listRow(entry, name, lockId, rows, money) {
  return {
    entry,
    name,
    sub: contents(rows, money),
    rows,
    meta: [lockId ? lockLabel(lockId) : 'no lock']
  }
}

core.pages.registerRecordEditor({
  id: 'chests',
  title: 'Chests',
  icon: 'box',
  noun: 'chest',
  table: chestTable,
  main: (r) => r.template,
  lookupKind: 'gameobject',
  preview: 'gameobject',
  savedMessage:
    'Saved. Restart worldserver to apply (or .reload gameobject_loot_template for the contents only); players may need to clear their WDB cache.',
  list: {
    load: async () =>
      (await queries.run('list.chests', [CHEST_TYPE])).map((r) =>
        listRow(r.entry, String(r.name ?? ''), Number(r.lockId), Number(r.n), Number(r.maxgold))
      ),
    plural: 'chests',
    sorts: ['entry', 'name', { key: 'rows', label: 'Items', value: (r) => r.rows }]
  },
  load: loadChest,
  save: saveChest,
  create: createChest,
  nextEntry,
  delete: deleteChest,
  deleteInfo: async (entry, name) => {
    const spawns = await countSpawns(entry)
    const [raw] = await queries.run('template.loot-entry', [entry])
    const lootId = Number(raw?.Data1 ?? 0)
    const lootShared = lootId > 0 ? (await lootUsers(lootId, entry)).length : 0
    return {
      message:
        `Delete chest ${entry} "${name}"? This removes its gameobject_template and gameobject_template_addon rows` +
        (lootShared
          ? `. Its loot rows are kept: ${lootShared} other game object${lootShared === 1 ? ' uses' : 's use'} them.`
          : ' and its gameobject_loot_template rows.') +
        ' It cannot be undone.',
      warnings:
        spawns > 0
          ? [
              `${plural(spawns, 'spawn')} ${spawns === 1 ? 'uses' : 'use'} this chest. Without the template the server skips them and logs errors.`
            ]
          : [],
      option:
        spawns > 0 ? `Also delete the ${plural(spawns, 'spawn')} (gameobject and gameobject_addon rows)` : undefined
    }
  },
  duplicateNote: (r) =>
    `Copies game object ${r.template.entry} with its addon and its ${plural(r.rows.length, 'loot row')}, into a loot entry of its own. Spawns are not copied.`,
  tabs: [
    {
      id: 'chest',
      label: 'Chest',
      icon: 'box',
      render: chestTab,
      dirty: (r) => [CHEST_COLUMNS.map((c) => r.template[c]), ADDON_COLUMNS.map((c) => r.addon[c])]
    },
    {
      id: 'contents',
      label: 'Contents',
      icon: 'box-open',
      render: contentsTab,
      dirty: (r) => [MONEY_COLUMNS.map((c) => r.addon[c]), r.rows]
    }
  ],
  validate: chestIssues,
  subtitle: (r) => contents(r.rows.length, Number(r.addon.maxgold)),
  chips: (r) => [
    lockLabel(Number(r.template.Data0)),
    r.spawns ? plural(r.spawns, 'spawn') : 'Not spawned',
    'gameobject_template + addon + gameobject_loot_template'
  ],
  toListRow: (r) =>
    listRow(
      Number(r.template.entry),
      String(r.template.name ?? ''),
      Number(r.template.Data0),
      r.rows.length,
      Number(r.addon.maxgold)
    )
})
