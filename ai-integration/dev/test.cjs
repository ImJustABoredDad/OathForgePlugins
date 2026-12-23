// End to end over stdio and a private pipe, using isolated in-memory Oath Forge services.
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
const { parseHTML } = require('linkedom')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const dir = fs.mkdtempSync(join(require('node:os').tmpdir(), 'oath-smoke-'))
for (const f of fs.readdirSync(join(__dirname, '..')).filter((f) => /\.(cjs|mjs|js|css|json)$/.test(f))) {
  fs.copyFileSync(join(__dirname, '..', f), join(dir, f))
}
const fromDir = (file) => import(pathToFileURL(join(dir, file)).href)
const { document } = parseHTML('<html><body><main></main></body></html>')
const root = document.querySelector('main')
const h = (tag, attrs, ...children) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v)
  el.append(...children)
  return el
}
const handlers = new Map()
let current = { template: { entry: 1, name: 'Wolf', armor: 1 } },
  writes = 0
let mode = true,
  settingsListener,
  stopPlugin,
  page,
  gear,
  spawn
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const service = {
  list: async () => [{ entry: 1, name: 'Wolf' }],
  load: async (id) => (id === 1 ? structuredClone(current) : null),
  usage: async () => ({ count: 3 }),
  nextEntry: async () => 2,
  save: async (r) => {
    writes++
    current = r
  },
  create: async () => {
    writes++
  },
  createSet: async (r) => {
    writes++
    gear = r
  }
}
const example = {
  mainHand: 32837,
  offHand: 32838,
  weaponName: 'Warglaive of Azzinoth',
  vendorName: 'Warglaive Vendor',
  tiers: 10,
  firstEntry: 62009,
  vendorEntry: 62005,
  anchorGuid: 214011,
  offsetX: 2,
  upgradePercent: 15,
  finalPercent: 25,
  damageMin: 700,
  damageMax: 1200,
  stats: [
    { type: 7, value: 100 },
    { type: 4, value: 90 },
    { type: 32, value: 35 },
    { type: 44, value: 25 }
  ],
  clearEquipSpells: true
}
let vendor = {
  creature: { entry: 17, npcflag: 1 },
  isCreature: true,
  items: [{ item: 2, ExtendedCost: 0 }],
  includedBy: []
}
const api = {
  npcVendor: {
    load: async () => structuredClone(vendor),
    save: async (r) => {
      vendor = r
      return structuredClone(r)
    }
  },
  items: {
    ...service,
    load: async (id) =>
      [32837, 32838].includes(id)
        ? { template: { InventoryType: id === 32837 ? 21 : 22, BuyPrice: 500 } }
        : service.load(id)
  },
  creatures: service,
  loot: { load: async () => ({ rows: [] }) },
  displays: {
    sets: async () => ({
      sets: [
        {
          entry: 37,
          name: 'Winter',
          variant: 'Red',
          pieces: [{ slot: 'head', name: 'Crown' }]
        }
      ]
    }),
    getSet: async () => ({ pieces: [{ slot: 'head', displayId: 120 }] })
  },
  world: {
    spawnTemplate: async () => ({ name: 'Gate' }),
    maps: async () => [{ id: 1, name: 'Map' }],
    saveEdits: async (e) => {
      spawn = e
      writes++
      return { gameObjects: { '-1': 31 } }
    }
  }
}
let journal = {}
global.core = {
  appVersion: '0.5.0',
  events: {
    handlers: new Map(),
    on(k, fn) {
      this.handlers.set(k, fn)
    },
    emit(k, data) {
      if (k === 'oathforge.mcp.discover')
        this.handlers.get('oathforge.mcp.advertise')({
          source: 'test.items',
          description: 'Fixture'
        })
      if (k === 'oathforge.mcp.read')
        this.handlers.get('oathforge.mcp.result')({
          source: data.source,
          id: data.id,
          result: [data.entry]
        })
    }
  },
  plugin: { id: 'ai-integration', version: '1.4.0' },
  services: api,
  storage: {
    get: async () => structuredClone(journal),
    set: async (data) => {
      journal = structuredClone(data)
    }
  },
  database: {
    async query(sql) {
      if (sql.startsWith('SHOW COLUMNS'))
        return [
          'entry',
          'name',
          'InventoryType',
          'maxcount',
          'Flags',
          'AllowableClass',
          'AllowableRace',
          'BuyPrice',
          'SellPrice',
          'delay',
          'StatsCount',
          'dmg_min1',
          'dmg_max1',
          ...Array.from({ length: 10 }, (_, i) => [
            'stat_type' + (i + 1),
            'stat_value' + (i + 1),
            ...(i < 5 ? ['spellid_' + (i + 1), 'spelltrigger_' + (i + 1)] : [])
          ]).flat()
        ].map((Field) => ({ Field }))
      if (sql.startsWith('SELECT c.id'))
        return [
          {
            map: 1,
            anchor: 62004,
            x: 100,
            y: 20,
            z: 30,
            npcflag: 128,
            modelid1: 10
          }
        ]
      if (sql.startsWith('SELECT EXISTS')) return [{ used: 0 }]
      if (sql.startsWith('SELECT entry,name')) return [{ entry: 1, name: 'Wolf', BuyPrice: 50 }]
      throw Error('Unexpected query')
    }
  },
  ui: { createElement: h, showToast() {}, addStylesheet() {}, addToSlot() {} },
  nodeScript: { invoke: async (k, ...args) => handlers.get(k)(...args) },
  onDeactivate: (f) => (stopPlugin = f),
  versions: { current: () => '' },
  pages: { register: (p) => (page = p), current: () => page.id },
  settings: {
    get: () => mode,
    onChange: (f) => (settingsListener = f),
    app: {
      get: async () => ({
        mysql: { password: 'DO_NOT_SEND' },
        setMakerWeights: { head: 0.9 }
      })
    }
  },
  lookups: { invalidate() {} },
  indexes: { get: () => ({ load: async () => {} }) },
  schema: {
    tables: {
      item: {
        itemTemplate: {
          name: 'item_template',
          key: ['entry'],
          fields: [
            { column: 'entry', type: 'u32', readonly: true },
            { column: 'name', type: 'text' },
            { column: 'armor', type: 'u16' }
          ]
        }
      }
    },
    enums: {
      item: {
        STAT_TYPE: [{ value: 0 }, ...example.stats.map((s) => ({ value: s.type }))]
      }
    },
    validateRow: () => ({})
  }
}
async function main() {
  const { start } = await fromDir('bridge.mjs')
  const stop = await start({
    folder: dir,
    handle: (k, f) => handlers.set(k, f),
    settings: core.settings,
    log: console.error
  })
  const client = new Client({ name: 'test', version: '1.0' })
  const button = (label) => {
    const b = [...root.querySelectorAll('button')].find((b) => b.textContent === label)
    assert(b, label + ' missing')
    b.click()
  }
  async function call(name, args = {}, error = false) {
    const result = await client.callTool({ name, arguments: args })
    const msg = result.content[0].text
    assert.equal(!!result.isError, error, msg)
    assert(!msg.includes('DO_NOT_SEND'))
    return error ? msg : JSON.parse(msg)
  }
  try {
    await fromDir('plugin.js')
    page.render(root)
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(dir, 'server.cjs')]
      })
    )
    const { tools } = await client.listTools()
    assert.equal(tools.length, 56)
    assert.equal((await call('oathforge_status')).mode, 'read-only')
    const patch = { kind: 'item', entry: 1, changes: { armor: 42 } }
    await call('propose_update', patch, true)
    await call('get_record', { kind: '__proto__', entry: 2 }, true)
    await call('get_record', { kind: 'item', entry: 1, sql: 'test' }, true)
    assert.equal((await call('search_records', { kind: 'item', query: 'wolf' })).total, 1)
    assert.equal((await call('get_record', { kind: 'item', entry: 1, fields: ['armor'] })).template.armor, 1)
    assert.equal((await call('get_schema', { kind: 'item' })).table, 'item_template')
    assert.equal((await call('search_display_sets', { query: 'red' })).results[0].id, 37)
    assert.equal((await call('get_display_set', { id: 37 })).pieces[0].displayId, 120)
    const plan = await call('plan_weapon_vendor', example)
    assert.equal(plan.status, 'preview')
    assert.deepEqual(plan.details.tiers.at(-1).stats, [382, 344, 134, 96])
    assert.deepEqual(plan.details.tiers.at(-1).damage, [2677, 4589])
    assert.match(plan.sql, /ROLLBACK/)
    await call('plan_weapon_vendor', { ...example, offsetX: 0 }, true)
    await call('propose_weapon_vendor', example, true)
    assert.equal((await call('get_vendor', { entry: 17 })).items.length, 1)
    await call('propose_vendor_stock', { entry: 17, items: [1] }, true)
    root.querySelector('.mcp-mode').click()
    await sleep(10)
    const batch = await call('propose_weapon_vendor', example)
    assert.equal(batch.status, 'pending')
    button('Reject')
    const stock = await call('propose_vendor_stock', { entry: 17, items: [1] })
    assert.equal(vendor.items.length, 1)
    button('Approve and save')
    await sleep(20)
    assert.equal((await call('proposal_status', { id: stock.id })).status, 'applied')
    assert.equal(vendor.creature.npcflag, 129)
    assert.deepEqual(
      vendor.items.map((r) => r.item),
      [2, 1]
    )
    await call('propose_vendor_stock', { entry: 17, items: [1] }, true)
    const stale = await call('propose_update', patch)
    assert.equal(writes, 0)
    current.template.name = 'Changed'
    button('Approve and save')
    await sleep(20)
    assert.equal((await call('proposal_status', { id: stale.id })).status, 'failed')
    assert.equal(writes, 0)
    const item = await call('propose_update', patch)
    button('Approve and save')
    await sleep(20)
    assert.equal((await call('proposal_status', { id: item.id })).status, 'applied')
    assert.equal(current.template.armor, 42)
    const copy = await call('propose_create', {
      kind: 'creature',
      entry: 20,
      name: 'Wolf',
      copyFrom: 1
    })
    button('Reject')
    assert.equal((await call('proposal_status', { id: copy.id })).status, 'rejected')
    assert.equal(writes, 1)
    await call('propose_gear_set', {
      name: 'Winter',
      firstEntry: 20,
      subclass: 4,
      itemLevel: 30,
      quality: 4,
      setId: 37
    })
    button('Approve and save')
    await sleep(20)
    assert.equal(Object.keys(gear.pieces).length, 8)
    assert.equal(gear.pieces.head.displayId, 120)
    const gate = await call('propose_spawn', {
      kind: 'gameobject',
      entry: 1,
      map: 1,
      position: [1, 2, 3],
      facing: 90
    })
    button('Approve and save')
    await sleep(20)
    assert.equal((await call('proposal_status', { id: gate.id })).result.guid, 31)
    assert.equal(spawn.spawns[0].orientation, Math.PI / 2)
    assert.equal(writes, 3)
    const cancel = await call('propose_update', {
      ...patch,
      changes: { armor: 24 }
    })
    root.querySelector('.mcp-mode').click()
    assert.equal((await call('proposal_status', { id: cancel.id })).status, 'cancelled')
    mode = false
    settingsListener()
    await sleep(20)
    await call('oathforge_status', {}, true)
    mode = true
    settingsListener()
    await sleep(30)
    assert.equal((await call('oathforge_status')).mode, 'read-only')
    assert.equal((await call('proposal_status', { id: item.id })).canUndo, true)
    assert((await call('list_proposals')).results.some((r) => r.id === item.id))
    const changes = {
      kind: 'item',
      entries: [1, 2],
      changes: { armor: 20 },
      overrides: [{ entry: 2, changes: { armor: 21 } }]
    }
    const data = [current.template, { entry: 2, name: 'Tiger', armor: 3 }]
    const oldQuery = core.database.query
    core.database.query = async (sql, params) => {
      if (sql.startsWith('SELECT * FROM `item_template`'))
        return structuredClone(data.filter((r) => params[0].includes(r.entry)))
      if (sql.startsWith('SELECT entry FROM item_template')) return params[0].map((entry) => ({ entry }))
      if (sql.startsWith('SELECT s.guid')) return [{ guid: 31, map: 1, entry: 1 }]
      if (sql.startsWith('SELECT `entry`')) {
        assert(!sql.includes("Wolf'"))
        assert.equal(params[0], "Wolf'")
        return [current.template]
      }
      return oldQuery(sql, params)
    }
    let fail = false,
      transactions = 0
    core.database.transaction = async (steps) => {
      transactions++
      const staged = structuredClone(data)
      assert.match(steps[0][0], /InnoDB/)
      for (let i = 1; i < steps.length; i += 3) {
        const [sql, [value, entry, before]] = steps[i]
        assert.match(sql, /UPDATE .* SET `armor`=\? WHERE `entry`=\? AND/)
        assert.match(steps[i + 1][0], /ROW_COUNT/)
        assert.deepEqual(steps[i + 2][1], [entry, value])
        assert.equal(staged[entry - 1].armor, before)
        staged[entry - 1].armor = value
        if (fail && entry === 2) throw Error('mock conflict')
      }
      data.splice(0, data.length, ...staged)
      current.template = data[0]
    }
    api.client = {
      itemTooltip: async ({ itemSet }) => ({
        icon: null,
        spells: {},
        set: {
          name: 'Pair',
          items: [1, 2],
          bonuses: [{ pieces: 2, text: String(itemSet) }]
        }
      })
    }
    assert.equal((await call('get_item_set', { id: 699 })).bonuses[0].text, '699')
    assert.equal((await call('get_item_tooltip', { entry: 1 })).set.name, 'Pair')
    assert.equal((await call('get_records', { kind: 'item', entries: [1, 32837] })).results.length, 2)
    await call('filter_records', {
      kind: 'item',
      filters: [{ field: 'name', op: 'contains', value: "Wolf'" }]
    })
    await call('filter_records', { kind: 'item', filters: [{ field: 'name OR 1', op: 'eq', value: 'x' }] }, true)
    const planChange = (tool, args, error = false) => call('plan_change', { tool, args }, error)
    await planChange('propose_update', { ...patch, sql: 'NO' }, true)
    await planChange('propose_bulk_update', { ...changes, entries: [1, 1] }, true)
    assert.equal((await planChange('propose_bulk_update', changes)).review.rows[1].diff[0].after, 21)
    assert.equal(transactions, 0)
    const weapons = await call('plan_weapon_vendor', {
      ...example,
      oneHanded: true,
      free: true,
      unrestricted: true,
      atPrefixes: true,
      nonUnique: true,
      mainDelay: 2600,
      offDelay: 1500
    })
    assert(weapons.sql.includes('@@@@@@@@@@ Warglaive'))
    assert(weapons.sql.includes('2600,1500'))
    assert(weapons.sql.includes('i.InventoryType=13'))
    assert.equal(
      (
        await call('find_spawns', {
          kind: 'gameobject',
          map: 1,
          position: [1, 2, 3],
          radius: 5
        })
      ).results[0].guid,
      31
    )
    api.world.objectDetails = async () => ({
      entry: 1,
      guid: 31,
      orientation: 0,
      rotation: [0, 0, 0, 1]
    })
    const edit = { kind: 'gameobject', map: 1, guid: 31, facing: 90 }
    await planChange('propose_edit_spawn', { ...edit, map: 2 }, true)
    const loot = {
      table: 'creature',
      entry: 1,
      rows: [
        { Item: 1, Chance: 80, GroupId: 1 },
        { Item: 2, Chance: 40, GroupId: 1 }
      ]
    }
    await planChange('propose_loot', loot, true)
    const vendorArgs = {
      entry: 17,
      items: [{ item: 1, maxcount: 5, incrtime: 60, ExtendedCost: 12 }]
    }
    await planChange('propose_vendor', vendorArgs)
    await call('propose_bulk_update', changes, true)
    assert.equal(transactions, 0)
    root.querySelector('.mcp-mode').click()
    await sleep(15)
    const queue = await call('propose_bulk_update', changes)
    assert.equal(queue.status, 'pending')
    assert(root.querySelector('.mcp-auto').disabled)
    button('Reject')
    root.querySelector('.mcp-auto').click()
    await sleep(10)
    assert.equal((await call('oathforge_status')).mode, 'auto')
    fail = true
    assert.equal((await call('propose_bulk_update', changes)).status, 'failed')
    assert.deepEqual(
      data.map((x) => x.armor),
      [42, 3]
    )
    fail = false
    const saved = await call('propose_bulk_update', changes)
    assert.equal(saved.status, 'applied')
    assert.equal(saved.canUndo, true)
    assert.deepEqual(
      data.map((x) => x.armor),
      [20, 21]
    )
    data[1].armor = 19
    await call('propose_undo', { id: saved.id }, true)
    data[1].armor = 21
    assert.equal((await call('propose_undo', { id: saved.id })).status, 'applied')
    assert.deepEqual(
      data.map((x) => x.armor),
      [42, 3]
    )
    assert.equal((await call('propose_edit_spawn', edit)).status, 'applied')
    assert.equal(spawn.spawns[0].orientation, Math.PI / 2)
    assert(Math.abs(spawn.spawns[0].rotation[2] - Math.SQRT1_2) < 1e-10)
    assert.equal((await call('propose_vendor', vendorArgs)).status, 'applied')
    assert.equal(vendor.items[0].maxcount, 5)
    // Edit a list in place instead of resending it.
    assert.equal(
      (
        await call('propose_vendor', {
          entry: 17,
          merge: true,
          items: [{ item: 2, ExtendedCost: 7 }]
        })
      ).status,
      'applied'
    )
    assert.deepEqual(
      vendor.items.map((r) => [r.item, r.ExtendedCost]),
      [
        [1, 12],
        [2, 7]
      ]
    )
    assert.equal((await call('propose_vendor', { entry: 17, remove: [1] })).status, 'applied')
    assert.deepEqual(
      vendor.items.map((r) => r.item),
      [2]
    )
    await call('propose_vendor', { entry: 17 }, true)
    // One call, many changes. A template plus a list of overrides builds many rows.
    const ops = [
      {
        tool: 'propose_vendor',
        args: { entry: 17, merge: true },
        each: [{ items: [{ item: 1 }] }, { items: [{ item: 2, ExtendedCost: 9 }] }]
      },
      { tool: 'propose_vendor', args: { entry: 17, remove: [2] } }
    ]
    assert.equal((await planChange('propose_batch', { ops })).summary, 'Batch of 3 changes')
    const many = await call('propose_batch', { ops })
    assert.equal(many.status, 'applied')
    assert.equal(many.result.count, 3)
    assert.deepEqual(
      vendor.items.map((r) => r.item),
      [1]
    )
    const broken = await call('propose_batch', {
      ops: [
        { tool: 'propose_vendor', args: { entry: 17, remove: [1] } },
        {
          tool: 'propose_update',
          args: { kind: 'item', entry: 77, changes: { armor: 1 } }
        }
      ]
    })
    assert.equal(broken.status, 'failed')
    assert.match(broken.result, /Step 2 \(propose_update\).*1 earlier step/)
    assert.equal(vendor.items.length, 0)
    await call(
      'propose_batch',
      {
        ops: [
          {
            tool: 'propose_create',
            args: { kind: 'item' },
            each: [{ entry: 5 }]
          }
        ]
      },
      true
    )
    await call('propose_batch', { ops: [{ tool: 'propose_undo', args: { id: 'x' } }] }, true)
    // Extended costs and item sets.
    let cost = null,
      set = null
    api.extendedCosts = {
      nextEntry: async () => 3000,
      listCosts: async () => [{ entry: 3000, name: '5 × Wolf', detail: '' }],
      load: async () => cost && structuredClone(cost),
      create: async (id) => ((cost = { template: { id } }), structuredClone(cost)),
      save: async (r) => ((cost = structuredClone(r)), r)
    }
    const made = await call('propose_extended_cost', {
      honor: 10,
      items: [{ item: 1, count: 5 }]
    })
    assert.equal(made.result.id, 3000)
    assert.equal(made.result.verified, true)
    assert.equal(cost.template.req_item_cost_1, 5)
    assert.equal(cost.template.req_item_2, 0)
    assert.equal((await call('list_extended_costs', { query: 'wolf' })).total, 1)
    api.itemSets = {
      nextEntry: async () => 500,
      load: async () => set && structuredClone(set),
      create: async (id) => ((set = { template: { id } }), structuredClone(set)),
      save: async (r) => ((set = structuredClone(r)), r),
      assigned: async () => [1, 2]
    }
    const pair = await call('propose_item_set', {
      name: 'Pair',
      items: [1, 2],
      bonuses: [{ pieces: 2, spell: 99 }]
    })
    assert.equal(pair.result.pieces, 2)
    assert.equal(pair.result.verified, true)
    assert.equal(set.template.effect_spell_id_1, 99)
    assert.equal(set.template.item_3, 0)
    api.loot.save = async (_, r) => r
    assert.equal((await call('propose_loot', { ...loot, rows: loot.rows.slice(0, 1) })).result.verified, true)
    assert.deepEqual(await call('read_extension', { source: 'test.items', entry: 2 }), [2])
    assert.equal((await call('list_extensions')).sources[0].source, 'test.items')
    const fields = [{ column: 'Spell0', type: 'u32' }]
    core.schema.tables.creature = {
      creatureSpells: { name: 'creature_template_spell', key: [], fields }
    }
    api.creatures = {
      load: async () => ({ spells: { Spell0: 1 } }),
      save: async (r) => r
    }
    assert.equal((await call('get_schema', { kind: 'creature', section: 'spells' })).results[0].column, 'Spell0')
    assert.equal(
      (
        await call('propose_creature_details', {
          entry: 1,
          spells: { Spell0: 2 }
        })
      ).result.verified,
      true
    )
    core.schema.tables.quest = {
      questTemplate: {
        name: 'quest_template',
        key: ['ID'],
        fields: [{ column: 'QuestLevel', type: 'i16' }]
      }
    }
    api.quests = {
      load: async () => ({
        template: { ID: 1, QuestLevel: 2 },
        objectEnders: []
      }),
      save: async (r) => r
    }
    assert.equal(
      (
        await call('propose_quest_details', {
          entry: 1,
          changes: { QuestLevel: 3 },
          objectEnders: [1]
        })
      ).result.verified,
      true
    )
    api.world.deleteImpact = async () => []
    assert.equal(
      (
        await call('propose_delete_spawn', {
          kind: 'gameobject',
          guid: 31,
          map: 1
        })
      ).result.deleted,
      true
    )
    assert.equal(spawn.deleted[0].guid, 31)
    await call('propose_edit_spawn', {
      kind: 'creature',
      guid: 31,
      map: 1,
      waypoints: [{ position: [1, 2, 3] }, { position: [4, 5, 6], facing: 180 }]
    })
    assert.equal(spawn.paths[0].points[1].orientation, Math.PI)
    const batchQuery = core.database.query
    core.database.query = async (sql, params) =>
      sql.startsWith('SELECT * FROM') ? [structuredClone(data[0])] : batchQuery(sql, params)
    core.database.transaction = async (steps) => {
      assert.match(steps[1][0], /^INSERT INTO/)
      assert.deepEqual(steps[1][1], [5, 'Clone', 99])
    }
    assert.equal(
      (
        await call('propose_create', {
          kind: 'item',
          entry: 5,
          copyFrom: 1,
          name: 'Clone',
          changes: { armor: 99 }
        })
      ).status,
      'applied'
    )
    // Scene building. The ground is flat at 10, except a roof at 30 over the origin.
    api.serverData = {
      status: async () => ({ maps: true, vmaps: true, mmaps: true }),
      heights: async (_, points) =>
        points.map(([x, y]) => ({
          surfaces: Math.hypot(x, y) < 1 ? [30, 10] : [10],
          height: 10,
          liquid: null
        })),
      raycast: async () => null,
      lineOfSight: async () => true,
      path: async (_, from, to) => ({
        found: to[0] < 100,
        partial: false,
        points: to[0] < 100 ? [from, to] : []
      })
    }
    api.world.maps = async () => [
      { id: 0, name: 'Zero' },
      { id: 1, name: 'Map' }
    ]
    api.world.spawnTemplate = async (kind, entry) =>
      entry === 404
        ? null
        : {
            name: kind + entry,
            model: { path: 'Creature\\Box.m2' },
            wmo: false,
            scale: 1
          }
    api.world.model = async () => ({
      positions: Float32Array.from([-1, -1, 0, 1, 1, 0, -1, -1, 2, 1, 1, 2])
    })
    const creature = (extra) => ({ kind: 'creature', entry: 1, ...extra })
    await call('draft_scene', { add: [creature({ position: [5, 5] })] }, true)
    assert.match(await call('draft_scene', { map: 0, add: [creature({ position: [0, 0] })] }, true), /30, 10/)
    await call('draft_scene', { map: 0, add: [{ kind: 'creature', entry: 404, position: [5, 5] }] }, true)
    assert.equal((await call('draft_scene')).count, 0)
    let scene = await call('draft_layout', {
      map: 0,
      phaseMask: 5,
      shape: 'ring',
      center: [20, 0, 12],
      radius: 10,
      face: 'center',
      items: [creature({ count: 4, id: 'npc' })]
    })
    assert.deepEqual(scene.objects[1].position, [20, 10, 10])
    assert.equal(scene.objects[1].facing, 270)
    assert.equal((await call('check_scene', { from: [20, 0, 10] })).ok, true)
    scene = await call('draft_scene', {
      move: [{ id: 'npc-1', position: [200, 0, 10], faceTarget: [200, 5] }],
      add: [
        {
          id: 'high',
          kind: 'gameobject',
          entry: 2,
          position: [40, 0, 15],
          snap: false,
          facing: 90
        },
        { id: 'same', kind: 'creature', entry: 2, position: [20, 10.2, 10] }
      ],
      remove: ['npc-4']
    })
    assert.equal(scene.objects[0].facing, 90)
    await call('draft_scene', { move: [{ id: 'high', offset: [1, 0, 0] }], remove: ['gone'] }, true)
    assert.equal((await call('draft_scene')).revision, scene.revision)
    const problems = (await call('check_scene', { from: [20, 0, 10] })).findings.map((f) => f.type + ' ' + f.id)
    for (const p of ['floating high', 'overlap npc-2', 'unreachable npc-1']) assert(problems.includes(p), p)
    await call('propose_scene', { revision: scene.revision - 1 }, true)
    await planChange('propose_scene', { revision: scene.revision })
    let database = []
    api.world.saveEdits = async (e) => {
      spawn = e
      const out = { creatures: {}, gameObjects: {} }
      for (const s of e.spawns) {
        out[s.kind === 'creature' ? 'creatures' : 'gameObjects'][s.guid] = 500 - s.guid
        const [x, y, z] = s.position
        database.push({
          kind: s.kind,
          guid: 500 - s.guid,
          id: s.entry,
          map: s.map,
          phaseMask: s.phaseMask,
          x,
          y,
          z
        })
      }
      database = database.filter((r) => !e.deleted.some((d) => d.kind === r.kind && d.guid === r.guid))
      return out
    }
    const sceneQuery = core.database.query
    core.database.query = async (sql, params) => {
      const [, kind] = sql.match(/^SELECT guid,id,map.* FROM `(\w+)`/) ?? []
      return kind ? database.filter((r) => r.kind === kind && params[0].includes(r.guid)) : sceneQuery(sql, params)
    }
    const placed = await call('propose_scene', { revision: scene.revision })
    assert.equal(placed.status, 'applied')
    assert.equal(placed.result.count, 5)
    assert.equal(placed.canUndo, true)
    assert(spawn.spawns.every((s) => s.phaseMask === 5 && s.map === 0))
    assert.equal((await call('draft_scene')).count, 0)
    await call('propose_scene', { revision: scene.revision }, true)
    database[0].x += 1
    await call('propose_undo', { id: placed.id }, true)
    assert.equal(database.length, 5)
    database[0].x -= 1
    assert.equal((await call('propose_undo', { id: placed.id })).status, 'applied')
    assert.equal(database.length, 0)
    api.items.changeId = async (entry, to) => ({ template: { entry: to } })
    assert.equal((await call('propose_change_id', { kind: 'item', entry: 1, to: 500 })).result.verified, true)
    const originalLoad = api.items.load
    api.items.load = async (id) => {
      root.querySelector('.mcp-mode').click()
      return originalLoad(id)
    }
    await call('propose_update', { ...patch, changes: { armor: 100 } }, true)
    assert.equal(data[0].armor, 42)
    assert.equal((await call('oathforge_status')).mode, 'read-only')
    assert(!JSON.stringify(journal).includes('DO_NOT_SEND'))
    console.log(
      'PASS: Auto, planning, history, bulk, undo, filtered reads, tooltips, weapon options, spawn rotation, vendor, loot, mode cancellation'
    )
    console.log('PASS: scene drafts, layouts, checks, atomic placement and undo')
    console.log(
      'PASS: MCP negotiation, 56 tools, vendor inventory, batch previews, validation, reads, approval, stale data, rejection, gear, spawn, cancellation and reconnect'
    )
  } finally {
    stopPlugin?.()
    stop()
    await client.close()
    if (
      require('node:path').dirname(dir) === require('node:os').tmpdir() &&
      require('node:path').basename(dir).startsWith('oath-smoke-')
    )
      fs.rmSync(dir, { recursive: true, force: true })
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
