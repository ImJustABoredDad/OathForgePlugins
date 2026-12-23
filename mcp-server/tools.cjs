const Ajv = require('./validator.cjs')
const ajv = new Ajv({ ownProperties: true, strict: true })
const tools = [],
  checks = new Map()
const text = (maxLength = 128) => ({ type: 'string', maxLength })
const integer = (minimum = 0, maximum = 4294967295) => ({
  type: 'integer',
  minimum,
  maximum
})
const id = integer(1)
const choice = (...values) => ({ type: 'string', enum: values })
const object = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false
})
const page = { limit: integer(1, 1000000), offset: integer(0, 1000000) }
const kind = choice('item', 'creature', 'gameobject', 'quest')
const record = choice(...kind.enum, 'spell', 'npcText')
const spawn = choice('creature', 'gameobject')
const display = choice('item', 'creature', 'gameobject', 'spell', 'wmo')
const slotProps = (field) =>
  object(Object.fromEntries('head shoulders chest wrists hands waist legs feet'.split(' ').map((k) => [k, field])))
function add(name, description, properties = {}, required = []) {
  const inputSchema = object(properties, required)
  const readOnlyHint = !name.startsWith('propose_'),
    drafting = name.startsWith('draft_')
  tools.push({
    name,
    description: readOnlyHint ? description : description + ' Assisted queues for approval. Auto saves immediately.',
    inputSchema,
    annotations: {
      readOnlyHint,
      destructiveHint: !readOnlyHint,
      openWorldHint: false,
      idempotentHint: readOnlyHint && !drafting
    }
  })
  checks.set(name, ajv.compile(inputSchema))
}
add(
  'oathforge_status',
  'Check the live editor, mode, game version, current page, selected record or map spawn and pending approvals.'
)
add(
  'search_records',
  'Find database records by name or entry. Returns compact results. Use get_record for full data.',
  { kind: record, query: text(), ...page },
  ['kind', 'query']
)
add(
  'get_record',
  'Load a saved record including related rows. Optional fields select only named template columns.',
  {
    kind: record,
    entry: id,
    fields: { type: 'array', items: text(80), minItems: 1, maxItems: 50 }
  },
  ['kind', 'entry']
)
add(
  'get_schema',
  'Inspect template fields or a creature/quest section, including types, defaults and options.',
  {
    kind,
    section: choice('template', 'addon', 'movement', 'spells', 'resistances', 'equipment'),
    query: text(),
    ...page
  },
  ['kind']
)
add(
  'find_references',
  'Return Oath Forge usage checks for a record. Coverage varies by type.',
  { kind: record, entry: id },
  ['kind', 'entry']
)
add('next_entry', 'Suggest a free template ID. Does not reserve an ID.', { kind }, ['kind'])
add(
  'get_loot',
  'Load loot rows by loot table and loot entry.',
  {
    table: choice(
      'creature',
      'gameobject',
      'item',
      'reference',
      'disenchant',
      'pickpocketing',
      'skinning',
      'fishing',
      'prospecting',
      'milling',
      'mail',
      'spell'
    ),
    entry: id
  },
  ['table', 'entry']
)
add(
  'search_displays',
  'Search client display IDs by model, label, texture, icon or ID.',
  { kind: display, query: text(), ...page },
  ['kind', 'query']
)
add('get_display', 'Inspect a client display by display ID.', { kind: display, id }, ['kind', 'id'])
add(
  'search_display_sets',
  'Search armor sets by name, color, ID or piece name. Each color has its own ID.',
  { query: text(), minPieces: integer(1, 9), ...page },
  ['query']
)
add('get_display_set', 'Resolve a Set Viewer ID to item entries, armor slots and display IDs.', { id }, ['id'])
add(
  'preview_model',
  'Render an armor set by Set Viewer ID or an individual client display by display ID. Returns an image of the model only.',
  {
    kind: choice('set', 'item', 'creature', 'gameobject'),
    id,
    race: { type: 'integer', enum: [1, 2, 3, 4, 5, 6, 7, 8, 10, 11] },
    gender: integer(0, 1)
  },
  ['kind', 'id']
)
add('search_maps', 'List client maps by name or map number.', {
  query: text(),
  ...page
})
add(
  'get_spawn',
  'Read a saved creature or game object by spawn GUID, including position, facing in degrees and waypoints.',
  { kind: spawn, guid: id },
  ['kind', 'guid']
)
add(
  'get_set_options',
  'Read current Set Maker weights and supported armor, stat, socket, quality, binding and class values.'
)
add('proposal_status', 'Check an proposal by ID. Only applied means committed.', { id: text(64) }, ['id'])
add(
  'propose_update',
  'Update template fields. Use get_schema first. Primary keys and script fields are unavailable.',
  {
    kind,
    entry: id,
    changes: {
      type: 'object',
      minProperties: 1,
      maxProperties: 40,
      propertyNames: { pattern: '^[A-Za-z][A-Za-z0-9_]{0,79}$' },
      additionalProperties: { anyOf: [text(2048), { type: 'number' }] }
    }
  },
  ['kind', 'entry', 'changes']
)
add(
  'propose_create',
  'Queue a new named template, optionally cloned from a saved entry. Optional changes with copyFrom clone the template row only.',
  {
    kind,
    entry: id,
    name: { ...text(150), minLength: 1 },
    copyFrom: id,
    changes: changesSchema()
  },
  ['kind', 'entry', 'name']
)
add(
  'propose_gear_set',
  'Queue eight new armor items using saved weights. subclass 1 cloth, 2 leather, 3 mail, 4 plate. Optional setId supplies visuals. Manual displays override matching slots. See get_set_options.',
  {
    name: { ...text(150), minLength: 1 },
    firstEntry: integer(1, 4294967288),
    subclass: integer(1, 4),
    itemLevel: integer(0, 65535),
    quality: integer(0, 7),
    requiredLevel: integer(0, 255),
    armor: integer(0, 65535),
    setId: id,
    displays: slotProps(integer()),
    suffixes: slotProps(text(80)),
    robe: { type: 'boolean' },
    bonding: integer(0, 5),
    allowableClass: integer(-1, 2047),
    socketBonus: integer(0, 2147483647),
    sockets: {
      type: 'array',
      maxItems: 3,
      items: { type: 'integer', enum: [0, 1, 2, 4, 8] }
    },
    stats: {
      type: 'array',
      maxItems: 10,
      items: object({ type: integer(0, 255), value: integer(-32768, 32767) }, ['type', 'value'])
    },
    resistances: object(
      Object.fromEntries('holy fire nature frost shadow arcane'.split(' ').map((k) => [k, integer(0, 255)]))
    )
  },
  ['name', 'firstEntry', 'subclass', 'itemLevel', 'quality']
)
add(
  'propose_spawn',
  'Queue one new spawn using server X,Y,Z coordinates and facing in degrees. Verify map and template first.',
  {
    kind: spawn,
    entry: id,
    map: integer(0, 65535),
    position: {
      type: 'array',
      minItems: 3,
      maxItems: 3,
      items: { type: 'number', minimum: -20000, maximum: 20000 }
    },
    facing: { type: 'number', minimum: 0, maximum: 360 },
    phaseMask: integer(1, 65535),
    spawnMask: integer(1, 255),
    respawn: integer(0, 2147483647)
  },
  ['kind', 'entry', 'map', 'position', 'facing']
)
add('get_vendor', 'Read a creature vendor list, ordered slots, flags, costs and included lists.', { entry: id }, [
  'entry'
])
add(
  'propose_vendor_stock',
  'Append unlimited gold-price items to an existing creature and enable the vendor flag. Preserves current listings. ',
  {
    entry: id,
    items: {
      type: 'array',
      minItems: 1,
      maxItems: 150,
      uniqueItems: true,
      items: integer(1, 2147483647)
    }
  },
  ['entry', 'items']
)
const progression = {
  mainHand: id,
  offHand: id,
  weaponName: text(90),
  firstEntry: integer(1, 2147483597),
  tiers: integer(2, 25),
  damageMin: integer(1, 16777215),
  damageMax: integer(1, 16777215),
  stats: {
    type: 'array',
    minItems: 4,
    maxItems: 4,
    items: object({ type: integer(0, 255), value: integer(1, 32767) }, ['type', 'value'])
  },
  upgradePercent: integer(1, 100),
  finalPercent: integer(1, 100),
  clearEquipSpells: { type: 'boolean' },
  vendorEntry: integer(1, 2147483647),
  vendorName: text(90),
  anchorGuid: id,
  offsetX: integer(-10, 10)
}
const weaponOptions = {
  ...progression,
  oneHanded: { type: 'boolean' },
  unrestricted: { type: 'boolean' },
  free: { type: 'boolean' },
  nonUnique: { type: 'boolean' },
  atPrefixes: { type: 'boolean' },
  mainDelay: integer(1, 65535),
  offDelay: integer(1, 65535)
}
const batchHelp =
  'Paired weapons from main/off item IDs. Optional delays in milliseconds, atPrefixes uses repeated @. Four stat types from get_set_options. Tier 1 is base, compound upgrades, finalPercent replaces the last increase. New vendor beside existing vendor spawn GUID, nonzero server X offset in yards. MySQL 8 and TrinityCore 3.3.5.'
add(
  'plan_weapon_vendor',
  'Return reviewable SQL text only. No file or database write. ' + batchHelp,
  weaponOptions,
  Object.keys(progression)
)
add(
  'propose_weapon_vendor',
  'Create all weapons, vendor, listings and placement in one transaction. ' + batchHelp,
  weaponOptions,
  Object.keys(progression)
)

function changesSchema() {
  return checksSchema('propose_update').changes
}
function checksSchema(name) {
  return tools.find((t) => t.name === name).inputSchema.properties
}

const array = (items, maxItems = 100, minItems = 1) => ({
  type: 'array',
  items,
  minItems,
  maxItems
})
const ids = { ...array(id), uniqueItems: true }
const fields = checksSchema('get_record').fields
const changes = changesSchema()
const bulk = {
  kind,
  entries: ids,
  changes,
  overrides: array(object({ entry: id, changes }, ['entry', 'changes']))
}
add(
  'get_records',
  'Read up to 100 templates with related records or selected fields, in order.',
  { kind, entries: ids, fields },
  ['kind', 'entries']
)
add(
  'filter_records',
  'AND filters on template columns. Select returned fields with fields. has means all mask bits set.',
  {
    kind,
    fields,
    ...page,
    filters: array(
      object(
        {
          field: text(80),
          op: choice('eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains', 'has'),
          value: { anyOf: [text(256), { type: 'number' }] }
        },
        ['field', 'op', 'value']
      ),
      12
    )
  },
  ['kind', 'filters']
)
add(
  'propose_bulk_update',
  'Atomic template edits for explicit entries. Shared changes plus optional per-entry overrides. MySQL 8 InnoDB.',
  bulk,
  ['kind', 'entries']
)
add(
  'get_item_tooltip',
  'Saved template plus client icon, resolved item spells and gameplay set bonuses.',
  { entry: id },
  ['entry']
)
add('get_item_set', 'Client gameplay ItemSet.dbc members and bonuses by set ID.', { id }, ['id'])
add('display_users', 'Records using a display ID.', { kind: choice('item', 'creature', 'gameobject'), id, ...page }, [
  'kind',
  'id'
])
add('get_item_sync_status', 'Compare item templates with the imported client item table.', {})
add('find_vendors', 'Vendors selling this item directly.', { item: id, ...page }, ['item'])
const { position, facing, phaseMask, spawnMask, respawn, map } = checksSchema('propose_spawn')
add(
  'find_spawns',
  'Search saved spawns by name, map, entry or distance from a server position. Radius requires map and position.',
  {
    kind: spawn,
    map,
    entry: id,
    query: text(),
    position,
    radius: { type: 'number', minimum: 0.01, maximum: 20000 },
    ...page
  },
  ['kind']
)
add(
  'ground_heights',
  'Sample server terrain and collision heights near coordinates.',
  { map, points: array(position) },
  ['map', 'points']
)
const point = object({ position, facing, delay: integer(), moveType: integer(0, 3) }, ['position'])
add(
  'propose_edit_spawn',
  'Edit saved spawn. Facing in degrees. waypoints creates a new patrol for a stationary creature.',
  {
    kind: spawn,
    guid: id,
    map,
    position,
    facing,
    phaseMask,
    spawnMask,
    respawn,
    waypoints: array(point, 200, 2)
  },
  ['kind', 'guid', 'map']
)
add(
  'propose_delete_spawn',
  'Remove a spawn after checking map and dependent data. Use plan_change first.',
  { kind: spawn, guid: id, map },
  ['kind', 'guid', 'map']
)
add('propose_change_id', 'Renumber using the editor reference migration. Plan first.', { kind, entry: id, to: id }, [
  'kind',
  'entry',
  'to'
])
add(
  'propose_vendor',
  'Replace ordered direct vendor listings (an empty array clears the list), or edit them in place: merge adds or updates the listed items and keeps the rest, remove drops items by ID. maxcount and incrtime (seconds) go together.',
  {
    entry: id,
    merge: { type: 'boolean' },
    remove: { ...ids, maxItems: 150 },
    items: array(
      object(
        {
          item: integer(1, 2147483647),
          ExtendedCost: integer(),
          maxcount: integer(0, 255),
          incrtime: integer()
        },
        ['item']
      ),
      150,
      0
    )
  },
  ['entry']
)
const lootRow = object(
  {
    Item: id,
    Reference: integer(),
    Chance: { type: 'number', minimum: 0, maximum: 100 },
    QuestRequired: integer(0, 1),
    LootMode: integer(1, 65535),
    GroupId: integer(0, 127),
    MinCount: integer(1, 255),
    MaxCount: integer(1, 255),
    Comment: text(255)
  },
  ['Item', 'Chance']
)
add(
  'propose_loot',
  'Create or replace a loot entry, or edit it in place: merge adds or updates the listed rows (by Item) and keeps the rest, remove drops items by ID. Chance in percent. Zero means equal grouped chance.',
  {
    ...checksSchema('get_loot'),
    merge: { type: 'boolean' },
    remove: { ...ids, maxItems: 250 },
    rows: array(lootRow, 250)
  },
  ['table', 'entry']
)
add(
  'propose_creature_details',
  'Patch related creature rows. Equipment replaces the full list of equipment sets.',
  {
    entry: id,
    addon: changes,
    movement: changes,
    spells: changes,
    resistances: changes,
    equipment: array(
      object(
        {
          id: integer(1, 127),
          main: integer(),
          off: integer(),
          ranged: integer()
        },
        ['id']
      ),
      127,
      0
    )
  },
  ['entry']
)
add(
  'propose_quest_details',
  'Patch quest template fields, chain/addon or replace specified giver lists.',
  {
    entry: id,
    changes,
    addon: changes,
    ...Object.fromEntries(
      ['creatureStarters', 'creatureEnders', 'objectStarters', 'objectEnders'].map((k) => [k, { ...ids, minItems: 0 }])
    )
  },
  ['entry']
)
add('list_proposals', 'Recent proposals on this database, newest first. Use proposal_status for details.', page)
add(
  'propose_undo',
  'Reverse a saved template update, batch, new spawn or scene if it is still unchanged.',
  { id: text(64) },
  ['id']
)
// Scene building. Drafts live in the open editor and never touch the database.
const coordinate = { type: 'number', minimum: -20000, maximum: 20000 }
const ground = { type: 'array', items: coordinate, minItems: 2, maxItems: 3 }
const spot = { type: 'array', items: coordinate, minItems: 2, maxItems: 2 }
const angle = { type: 'number', minimum: -360, maximum: 360 }
const yards = (minimum, maximum) => ({ type: 'number', minimum, maximum })
const flag = { type: 'boolean' }
const name = { ...text(40), pattern: '^[A-Za-z0-9_-]+$' }
const template = { kind: spawn, entry: id, phaseMask, spawnMask, respawn }
add(
  'view_world',
  'Take a picture of the game world, including the current draft and saved spawns, with numbered labels and a list of what each number is. Off-screen: the user view is unaffected. Views: orbit (default) looks at target from the side given by facing. overhead looks straight down, north up, distance is the height of ground shown. player stands at target and looks toward facing. camera looks from camera to target. Omit target to frame the draft. Facing 0 is north (+X), 90 west (+Y).',
  {
    map,
    target: ground,
    view: choice('orbit', 'overhead', 'player', 'camera'),
    facing: angle,
    elevation: { type: 'number', minimum: -89, maximum: 89 },
    distance: yards(1, 600),
    camera: position,
    phaseMask,
    draft: flag,
    labels: flag,
    grid: flag,
    gridSize: yards(1, 50),
    navmesh: flag,
    timeOfDay: integer(0, 1440),
    viewDistance: integer(100, 1500),
    width: integer(320, 1600),
    height: integer(240, 1200)
  }
)
add(
  'survey_area',
  'Describe a place before building: zone, ground heights, level open spots, map scenery with positions and sizes, and saved spawns. Z may be left out where there is only one surface.',
  { map, position: ground, radius: yards(5, 100), ...page },
  ['map', 'position']
)
add(
  'draft_scene',
  'Add, move or remove unsaved objects to try a layout. Nothing is saved. Objects snap to the ground unless snap is false. faceTarget turns an object toward a point. Returns the whole draft and its revision. Call without changes to read it. Look with view_world, test with check_scene, save with propose_scene.',
  {
    map,
    phaseMask,
    clear: flag,
    add: array(
      object(
        {
          ...template,
          id: name,
          position: ground,
          facing: angle,
          faceTarget: spot,
          snap: flag
        },
        ['kind', 'entry', 'position']
      ),
      200
    ),
    move: array(
      object(
        {
          id: name,
          position: ground,
          offset: position,
          facing: angle,
          faceTarget: spot,
          snap: flag
        },
        ['id']
      ),
      200
    ),
    remove: array(name, 200)
  }
)
add(
  'draft_layout',
  'Add a ring, row or grid of unsaved objects to the draft. Nothing is saved. direction is the angle a row runs along, or where a ring starts. A ring with sweep under 360 is an arc centered on direction. Facing: center, away, a fixed facing or faceTarget.',
  {
    map,
    phaseMask,
    clear: flag,
    shape: choice('ring', 'row', 'grid'),
    center: ground,
    items: array(object({ ...template, id: name, count: integer(1, 200) }, ['kind', 'entry']), 200),
    radius: yards(0.5, 200),
    sweep: yards(1, 360),
    spacing: yards(0.1, 100),
    columns: integer(1, 200),
    direction: angle,
    face: choice('center', 'away', 'fixed'),
    facing: angle,
    faceTarget: spot,
    snap: flag
  },
  ['shape', 'center', 'items']
)
add(
  'check_scene',
  'Check the draft for floating, buried or overlapping objects, uneven ground, map scenery in the way and, with from (where players arrive), blocked sight and unreachable NPCs.',
  { from: ground }
)
add(
  'propose_scene',
  'Save the whole draft as new spawns in one transaction. revision must match the draft you viewed. Reversible with propose_undo.',
  { revision: integer(1) },
  ['revision']
)
add(
  'list_extended_costs',
  'List client Extended Cost rows (what a vendor charges besides gold) with a readable description. Optional text filter.',
  { query: text(), ...page }
)
const costItem = object({ item: id, count: integer(1, 4294967295) }, ['item', 'count'])
add(
  'propose_extended_cost',
  'Create or update an Extended Cost row in the client DBC database (ItemExtendedCost). Omit id for the next free one. items are the currencies or items it asks for (up to 5). Export the DBC afterwards so the client sees it.',
  {
    id: integer(1, 4294967295),
    copyFrom: id,
    honor: integer(0, 4294967295),
    arena: integer(0, 4294967295),
    items: array(costItem, 5, 0)
  }
)
add(
  'propose_item_set',
  'Create or update an item set in the client DBC database (ItemSet.dbc): name, up to 17 pieces and up to 8 bonuses (pieces needed plus spell). Pieces are also assigned to the set in item_template so the server counts them. Omit id for the next free one. Export the DBC afterwards.',
  {
    id: integer(1, 4294967295),
    name: { ...text(100), minLength: 1 },
    copyFrom: id,
    items: array(integer(1, 2147483647), 17, 0),
    bonuses: array(object({ pieces: integer(1, 17), spell: id }, ['pieces', 'spell']), 8, 0)
  },
  ['name']
)
const batchable = tools.filter((t) => t.name.startsWith('propose_')).map((t) => t.name)
const op = object(
  {
    tool: choice(...batchable.filter((n) => n !== 'propose_undo' && n !== 'propose_scene')),
    args: { type: 'object' },
    each: {
      type: 'array',
      minItems: 1,
      maxItems: 400,
      items: { type: 'object' }
    }
  },
  ['tool', 'args']
)
add(
  'propose_batch',
  'Run many propose_* operations in one call, in order, in one approval. Each op is {tool, args, each?}. each is a list of objects merged onto args (and onto args.changes), one operation per object, so one template builds many rows. Operations may depend on earlier ones (create a creature, then stock and spawn it). Each operation saves on its own; the first failure stops the batch and reports which steps were saved. At most 400 operations after each is expanded. Prefer this over repeated single calls.',
  { ops: array(op, 100) },
  ['ops']
)
const proposals = tools.filter((t) => t.name.startsWith('propose_'))
add(
  'plan_change',
  'Dry run any propose_* tool, even in read-only mode. Pass its exact tool name and arguments.',
  { tool: choice(...proposals.map((t) => t.name)), args: { type: 'object' } },
  ['tool', 'args']
)

add('list_extensions', 'List active read-only data sources advertised by other Oath Forge plugins.')
add(
  'read_extension',
  'Read an advertised plugin dataset by source ID, optional record entry and page.',
  {
    source: { ...text(96), pattern: '^[a-z][a-z0-9.-]+$' },
    entry: id,
    ...page
  },
  ['source']
)

// Shared by the validator and the renderer: one operation per entry of each, merged onto args.
function expand(ops) {
  const out = []
  for (const o of ops) {
    if (!o.each) out.push({ tool: o.tool, args: o.args })
    else
      for (const e of o.each) {
        const args = { ...o.args, ...e }
        if (o.args.changes || e.changes) args.changes = { ...o.args.changes, ...e.changes }
        out.push({ tool: o.tool, args })
      }
    if (out.length > 400) throw Error('A batch can hold at most 400 operations.')
  }
  return out
}
module.exports = {
  tools,
  expand,
  validate(name, args) {
    const check = checks.get(name)
    if (!check) throw Error('Unknown tool')
    if (!check(args)) throw Error(ajv.errorsText(check.errors))
    if (name === 'plan_change') module.exports.validate(args.tool, args.args)
    if (name === 'propose_batch') {
      const list = expand(args.ops)
      list.forEach((o, i) => {
        const inner = checks.get(o.tool)
        if (!inner(o.args)) throw Error('Step ' + (i + 1) + ' (' + o.tool + '): ' + ajv.errorsText(inner.errors))
      })
    }
  }
}
