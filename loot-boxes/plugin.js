// Loot boxes: an editor page for openable items.
//
// A loot box is an item_template row with the "Has loot" flag together with what it gives: its
// item_loot_template rows (Entry = the item's entry) and minMoneyLoot–maxMoneyLoot copper.
// Save writes both in one transaction.
//
// From the TrinityCore source: WorldSession::HandleOpenItemOpcode only opens items with
// ITEM_FLAG_HAS_LOOT (0x4) and refuses locked ones (lockid) until they are unlocked. When the
// loot window is closed empty, DoLootRelease destroys the whole stack the box was in.
const { toNumber, defaultRow, validateRow } = core.schema
const h = core.ui.createElement
const itemTemplate = core.schema.tables.item.itemTemplate
/** loot_template with this page's table name: the same columns in every *_loot_template table. */
const itemLoot = { ...core.schema.tables.loot.lootTemplate, name: 'item_loot_template' }

const HAS_LOOT_FLAG = 0x4

/** Values for a new loot box, on top of the item_template column defaults (like Blizzard's grab bags). */
const NEW_LOOT_BOX = {
  class: 15, // Miscellaneous
  subclass: 0, // Junk
  Quality: 1,
  Flags: HAS_LOOT_FLAG,
  bonding: 1, // Binds when picked up
  stackable: 1,
  Material: -1,
  ItemLevel: 1,
  displayid: 12333 // the bag icon of "A Crazy Grab Bag"
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const contents = (rows, money) =>
  rows === 0 && money === 0
    ? 'Empty'
    : [rows ? plural(rows, 'item') : '', money ? 'money' : ''].filter(Boolean).join(' + ')
const qualityName = (quality) => core.schema.enums.item.qualityName(quality)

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
  const result = rows.map((row) => clean(itemLoot, { ...row, Entry: entry }))
  const seen = new Set()
  for (const row of result) {
    if (seen.has(row.Item))
      throw new Error(`Item ${row.Item} is listed twice; each Item must be unique within an entry.`)
    seen.add(row.Item)
  }
  return result
}

/** Whether the client's Item.dbc table (the DBC database) has the box; custom items that aren't show a red "?". */
async function itemDbc(entry) {
  try {
    const [table] = await queries.run('dbc.item-table', [], { database: 'dbc' })
    if (!table) return { state: 'unknown', source: '' }
    const found = await queries.run('dbc.item-row', [entry], { database: 'dbc' })
    return { state: found.length ? 'present' : 'missing', source: 'the item table of the DBC database' }
  } catch {
    return { state: 'unknown', source: '' }
  }
}

async function loadBox(entry) {
  const [item] = await queries.run('item.select', [entry])
  if (!item) return null
  const rows = await queries.run('loot.select', [entry])
  return { template: pick(itemTemplate, item), rows: rows.map((r) => pick(itemLoot, r)), itemDbc: await itemDbc(entry) }
}

/** Updates the item and replaces its loot rows, in one transaction. */
async function saveBox(record) {
  const entry = toNumber(record.template.entry)
  if (!(entry > 0)) throw new Error('The entry must be above 0.')
  const item = clean(itemTemplate, record.template)
  const rows = lootRows(record.rows, entry)
  const [found] = await queries.run('item.exists', [entry])
  if (!found) throw new Error(`Item ${entry} no longer exists.`)
  await queries.transaction([
    update(itemTemplate, item),
    ['loot.delete', [entry]],
    ...rows.map((row) => insert(itemLoot, row))
  ])
  return loadBox(entry)
}

/** New: loot box defaults and no loot. Duplicate: a copy of another box with its loot rows. */
async function createBox(entry, name, copyFrom) {
  if (!(entry > 0)) throw new Error('The entry must be above 0.')
  const trimmed = String(name ?? '').trim()
  if (!trimmed) throw new Error('Give it a name.')
  let template
  let loot = []
  if (copyFrom !== undefined) {
    const source = await loadBox(copyFrom)
    if (!source) throw new Error(`Item ${copyFrom} no longer exists.`)
    template = source.template
    loot = source.rows
  } else {
    template = { ...defaultRow(itemTemplate), ...NEW_LOOT_BOX }
  }
  const item = clean(itemTemplate, { ...template, entry, name: trimmed })
  const rows = lootRows(loot, entry)
  const [taken] = await queries.run('item.exists', [entry])
  if (taken) throw new Error(`Entry ${entry} is already used by item "${taken.name}".`)
  // Rows left over from a deleted item would silently become this box's loot.
  const [{ n }] = await queries.run('loot.count', [entry])
  if (n > 0)
    throw new Error(
      `item_loot_template already has ${n} rows for entry ${entry}. Pick another entry, or remove them on the Loot page (Item tab).`
    )
  await queries.transaction([insert(itemTemplate, item), ...rows.map((row) => insert(itemLoot, row))])
  return loadBox(entry)
}

async function nextEntry() {
  const [{ next }] = await queries.run('entry.next')
  return Number(next)
}

/** Where else the box is given out (loot tables and vendors). */
async function usage(entry) {
  const uses = []
  const tables = (await queries.run('usage.loot-tables')).map((r) => r.name)
  for (const name of tables) {
    const [{ n }] = await queries.run('usage.loot-table-count', [entry], { tokens: { table: name } })
    if (n) uses.push(`${plural(Number(n), 'row')} in ${name}`)
  }
  const [{ v }] = await queries.run('usage.vendor-count', [entry])
  if (v) uses.push(`${plural(Number(v), 'vendor row')} (npc_vendor)`)
  return uses
}

// ── Checks ──────────────────────────────────────────────────────────

const BOX_SECTIONS = [
  ['Box', ['name', 'description', 'displayid', 'Quality', 'ItemLevel', 'RequiredLevel']],
  ['Binding & stacking', ['bonding', 'stackable', 'maxcount', 'duration', 'ItemLimitCategory']],
  ['Vendor', ['BuyPrice', 'SellPrice', 'BuyCount']],
  ['Kind & lock', ['class', 'subclass', 'Material', 'lockid']],
  ['Flags', ['Flags']]
]
const MONEY_COLUMNS = ['minMoneyLoot', 'maxMoneyLoot']
const BOX_COLUMNS = BOX_SECTIONS.flatMap(([, columns]) => columns)
/** Which tab shows an item_template column. */
const tabOf = (column) => (MONEY_COLUMNS.includes(column) ? 'contents' : 'box')

/** The item's checks plus the loot rows' checks (LootMgr.cpp). */
function boxIssues(record) {
  const t = record.template
  const issues = []
  const add = (level, message, column) =>
    issues.push({ level, message, tab: column ? tabOf(column) : 'contents', key: column && `t:${column}` })

  for (const [column, message] of Object.entries(validateRow(itemTemplate, t))) add('error', message, column)
  if (typeof t.name === 'string' && !t.name.trim()) add('error', 'Name is required.', 'name')
  if (toNumber(t.minMoneyLoot) > toNumber(t.maxMoneyLoot))
    add('error', 'Min money is higher than max money.', 'minMoneyLoot')

  if (!(toNumber(t.Flags) & HAS_LOOT_FLAG))
    add('warning', 'The "Has loot" flag is off: right-clicking the item won’t open it.', 'Flags')
  if (toNumber(t.stackable) > 1)
    add(
      'warning',
      `Stacks to ${toNumber(t.stackable)}: when an opened box is emptied the server destroys the whole stack, not one. Use 1.`,
      'stackable'
    )
  if (toNumber(t.lockid) !== 0)
    add('warning', 'Locked: it only opens after being unlocked (lockpicking or a key, Lock.dbc).', 'lockid')
  if (toNumber(t.displayid) === 0) add('warning', 'No display: the box has no icon.', 'displayid')
  if (record.itemDbc?.state === 'missing')
    add('warning', `Not in ${record.itemDbc.source}: the client shows a red “?” (see the Box tab).`, 'displayid')
  if (record.rows.length === 0 && toNumber(t.maxMoneyLoot) === 0)
    add('warning', 'The box is empty: add items or money on the Contents tab.')

  issues.push(
    ...core.loot.validate({ entry: toNumber(t.entry), rows: record.rows }, 'item', {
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

function boxTab(root, editor) {
  const check = editor.draft.itemDbc
  if (check?.state === 'missing')
    root.append(
      callout(
        'warning',
        h('p', {}, `Item ${editor.entry} isn’t in ${check.source}, so the client shows it as a red “?”.`),
        h(
          'p',
          { class: 'muted' },
          'DBC page → Items → Add to Item.dbc, then Export Item.dbc and put it in a client patch (DBFilesClient\\Item.dbc).'
        )
      )
    )
  root.append(
    callout(
      '',
      h(
        'p',
        { class: 'muted' },
        'The box is an item_template row; what it gives is in item_loot_template (Contents tab). Save writes both. Every other item column (stats, spells…) is on the Items page.'
      )
    ),
    ...BOX_SECTIONS.map(([title, columns]) => editor.section(title, columns))
  )
}

function contentsTab(root, editor) {
  root.append(editor.section('Money inside', MONEY_COLUMNS), ...editor.lootGrid('Items inside'))
}

// ── The page ────────────────────────────────────────────────────────

core.pages.registerRecordEditor({
  id: 'boxes',
  title: 'Loot Boxes',
  icon: 'gift',
  noun: 'loot box',
  table: itemTemplate,
  main: (r) => r.template,
  lookupKind: 'item',
  savedMessage:
    'Saved. Restart worldserver to apply (or .reload item_loot_template for the contents only); players may need to clear their WDB cache.',
  list: {
    load: async () =>
      (await queries.run('list.boxes', [HAS_LOOT_FLAG, HAS_LOOT_FLAG])).map((r) =>
        listRow(r.entry, r.name, r.Quality, Boolean(Number(r.openable)), Number(r.n), Number(r.maxMoneyLoot))
      ),
    plural: 'loot boxes',
    sorts: ['entry', 'name', { key: 'rows', label: 'Items', value: (r) => r.rows }]
  },
  load: loadBox,
  save: saveBox,
  create: createBox,
  nextEntry,
  delete: async (entry) => {
    await queries.transaction([
      ['loot.delete', [entry]],
      ['item.delete', [entry]]
    ])
    return `Deleted loot box ${entry} and its contents.`
  },
  deleteInfo: async (entry, name) => {
    const uses = await usage(entry)
    return {
      message: `Delete loot box ${entry} "${name}"? This removes its item_template row and its item_loot_template rows. It cannot be undone.`,
      warnings: uses.length
        ? [`The box itself is still given out here (these rows are not changed): ${uses.join(', ')}.`]
        : []
    }
  },
  duplicateNote: (r) =>
    `Copies item ${r.template.entry} with all its values and its ${plural(r.rows.length, 'loot row')}.`,
  tabs: [
    {
      id: 'box',
      label: 'Box',
      icon: 'gift',
      render: boxTab,
      dirty: (r) => BOX_COLUMNS.map((c) => r.template[c])
    },
    {
      id: 'contents',
      label: 'Contents',
      icon: 'box-open',
      render: contentsTab,
      dirty: (r) => [MONEY_COLUMNS.map((c) => r.template[c]), r.rows]
    }
  ],
  validate: boxIssues,
  titleClass: (r) => `quality-${r.template.Quality}`,
  subtitle: (r) => contents(r.rows.length, Number(r.template.maxMoneyLoot)),
  chips: (r) => [
    qualityName(r.template.Quality),
    toNumber(r.template.Flags) & HAS_LOOT_FLAG ? 'Openable' : 'Not openable',
    'item_template + item_loot_template'
  ],
  toListRow: (r) =>
    listRow(
      Number(r.template.entry),
      String(r.template.name ?? ''),
      Number(r.template.Quality),
      (toNumber(r.template.Flags) & HAS_LOOT_FLAG) !== 0,
      r.rows.length,
      Number(r.template.maxMoneyLoot)
    )
})

function listRow(entry, name, quality, openable, rows, money) {
  return {
    entry,
    name,
    nameClass: `quality-${quality}`,
    sub: contents(rows, money),
    rows,
    meta: openable ? [] : ['not openable']
  }
}
