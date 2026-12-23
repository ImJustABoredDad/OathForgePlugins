import { buildBatch } from './vendor-batch.js'
// Only these named operations can reach Oath Forge. Never return raw settings or service errors.
const services = {
  item: 'items',
  creature: 'creatures',
  gameobject: 'gameobjects',
  quest: 'quests',
  spell: 'spells',
  npcText: 'npcText'
}
const slots = {
  head: 'Helm',
  shoulders: 'Shoulders',
  chest: 'Chest',
  wrists: 'Wrists',
  hands: 'Hands',
  waist: 'Belt',
  legs: 'Legs',
  feet: 'Boots'
}
const schools = ['holy', 'fire', 'nature', 'frost', 'shadow', 'arcane']
export class InputError extends Error {}
const requireValue = (v, message) => {
  if (!v) throw new InputError(message)
  return v
}
const exists = (v) => requireValue(v, 'No matching record was found.')
const clean = (v) => requireValue(v.trim(), 'Enter a nonempty name.')
function page(rows, a, fields) {
  const q = (a.query || '').trim().toLowerCase()
  const offset = a.offset || 0
  const matches = q
    ? rows.filter((r) =>
        fields(r).some((x) =>
          String(x ?? '')
            .toLowerCase()
            .includes(q)
        )
      )
    : rows
  const results = a.limit ? matches.slice(offset, offset + a.limit) : matches.slice(offset)
  const end = offset + results.length
  return {
    total: matches.length,
    results,
    nextOffset: end < matches.length ? end : null
  }
}
async function preview(c, a) {
  const { displays } = c.services
  const { race, gender } = (await c.settings.app.get()).modelView
  const wearer = { race: a.race ?? race, gender: a.gender ?? gender }
  const scene =
    a.kind === 'set'
      ? await displays.outfit(
          exists(await displays.getSet(a.id)).pieces.map(({ displayId, inventoryType }) => ({
            displayId,
            inventoryType
          })),
          wearer
        )
      : await displays.scene(a.kind, a.id, wearer)
  requireValue(!('unavailable' in scene), 'Model unavailable. Check the display ID and client files.')
  const viewer = c.ui.createModelViewer()
  try {
    Object.assign(viewer.el.style, {
      position: 'fixed',
      left: '-1000px',
      top: '0',
      width: '512px',
      height: '600px',
      pointerEvents: 'none'
    })
    document.body.append(viewer.el)
    await viewer.show(scene)
    const image = new Image()
    image.src = viewer.snapshot()
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 600
    canvas.getContext('2d').drawImage(image, 0, 0, 512, 600)
    return { png: canvas.toDataURL('image/png').split(',')[1] }
  } finally {
    viewer.dispose()
    viewer.el.remove()
  }
}
export async function read(c, name, a) {
  const api = c.services,
    service = api[services[a.kind]]
  switch (name) {
    case 'get_records': {
      const results = []
      for (const entry of a.entries) results.push(await read(c, 'get_record', { ...a, entry }))
      return { results }
    }
    case 'filter_records':
      return filter(c, a)
    case 'find_spawns':
      return findSpawns(c, a)
    case 'ground_heights':
      return api.serverData.heights(a.map, a.points)
    case 'display_users':
      return page(await api.displays.users(a.kind, a.id), a, () => [])
    case 'find_vendors': {
      builtin(c)
      return page(
        await c.database.query(
          'SELECT v.entry,t.name,v.slot,v.maxcount,v.incrtime,v.ExtendedCost FROM npc_vendor v LEFT JOIN creature_template t ON t.entry=v.entry WHERE v.item=? ORDER BY v.entry,v.slot',
          [a.item]
        ),
        a,
        () => []
      )
    }
    case 'get_item_sync_status': {
      const { templateItems, dbcItems, missing, different, extra, diffs, problem } = await api.dbcDatabase.itemStatus()
      requireValue(!problem, 'Item comparison unavailable. Check the imported DBC database.')
      return { templateItems, dbcItems, missing, different, extra, diffs }
    }
    case 'get_item_set':
    case 'get_item_tooltip': {
      const template = a.entry ? exists(await api.items.load(a.entry)).template : null
      const spells = Array.from({ length: 5 }, (_, i) => template?.['spellid_' + (i + 1)]).filter((v) => v > 0)
      const info = await api.client.itemTooltip({
        displayId: template?.displayid ?? 0,
        spells,
        itemSet: a.id ?? template.itemset
      })
      requireValue(!('unavailable' in info), 'Client tooltip files unavailable.')
      return template ? { template, ...info } : { id: a.id, ...exists(info.set) }
    }
    case 'get_vendor':
      return exists(await api.npcVendor.load(a.entry))
    case 'list_extended_costs':
      requireValue(api.extendedCosts, 'Extended Costs need a newer Oath Forge.')
      return page(await api.extendedCosts.listCosts(), a, (r) => [r.entry, r.name, r.detail])
    case 'plan_weapon_vendor': {
      const { details, batch } = await weaponPlan(c, a)
      return { status: 'preview', details, sql: batch.sql }
    }
    case 'search_records':
      return page(await service.list(), a, (r) => [r.entry, r.name, r.subname])
    case 'get_record': {
      const r = exists(await service.load(a.entry))
      if (!a.fields) return r
      requireValue(
        r.template && a.fields.every((k) => Object.hasOwn(r.template, k)),
        'Unknown template column or unsupported record type.'
      )
      return {
        entry: a.entry,
        template: Object.fromEntries(a.fields.map((k) => [k, r.template[k]]))
      }
    }
    case 'get_schema': {
      const defs = c.schema.tables[a.kind]
      const section = {
        addon: a.kind + 'TemplateAddon',
        movement: 'creatureTemplateMovement',
        spells: 'creatureSpells',
        resistances: 'creatureResistances',
        equipment: 'creatureEquipTemplate'
      }
      const t =
        !a.section || a.section === 'template'
          ? table(c, a.kind)
          : requireValue(defs[section[a.section]], 'Section unavailable for this kind.')
      return {
        table: t.name,
        key: t.key,
        ...page(t.fields, a, (r) => [r.column, r.label])
      }
    }
    case 'find_references':
      return service.usage(a.entry)
    case 'next_entry':
      return { entry: await service.nextEntry() }
    case 'get_loot':
      return exists(await api.loot.load(a.table, a.entry))
    case 'search_displays':
      return page(await api.displays.list(a.kind), a, (r) => [r.entry, r.name, r.label, r.sub])
    case 'get_display':
      return exists(await api.displays.details(a.kind, a.id))
    case 'get_display_set':
      return exists(await api.displays.getSet(a.id))
    case 'search_display_sets': {
      const { sets, warning } = await api.displays.sets()
      const result = page(
        sets.filter((s) => s.pieces.length >= (a.minPieces || 1)),
        a,
        (s) => [s.entry, s.sourceSetId, s.name, s.variant, ...s.pieces.map((p) => p.name)]
      )
      result.results = result.results.map(({ entry, sourceSetId, name, variant, pieces }) => ({
        id: entry,
        sourceSetId,
        name,
        variant,
        count: pieces.length,
        slots: pieces.map((p) => p.slot)
      }))
      return { ...result, incomplete: !!warning }
    }
    case 'preview_model':
      return preview(c, a)
    case 'search_maps': {
      const maps = await api.world.maps()
      requireValue(Array.isArray(maps), 'Map list unavailable. Check client files.')
      return page(maps, a, (m) => [m.id, m.name, m.directory])
    }
    case 'get_spawn':
      return spawnDetails(c, a)
    case 'get_set_options': {
      const e = c.schema.enums.item
      return {
        slots,
        weights: (await c.settings.app.get()).setMakerWeights,
        stats: e.STAT_TYPE,
        sockets: e.SOCKET_COLOR,
        binding: e.BONDING,
        classes: e.CLASS_MASK,
        quality: e.QUALITY,
        armor: { 1: 'cloth', 2: 'leather', 3: 'mail', 4: 'plate' }
      }
    }
    default:
      throw new InputError('Unknown operation.')
  }
}
function table(c, kind) {
  return c.schema.tables[kind][kind + 'Template']
}
function equal(x, y) {
  requireValue(JSON.stringify(x) === JSON.stringify(y), 'The source changed. Review a fresh proposal.')
}
async function free(service, entry) {
  requireValue(!(await service.load(entry)), 'Entry ' + entry + ' is already taken.')
}
async function gear(c, a) {
  const set = a.setId ? exists(await c.services.displays.getSet(a.setId)) : null
  const pieces = {}
  for (const [slot, label] of Object.entries(slots)) {
    const piece = set?.pieces.find((p) => p.slot === slot)
    pieces[slot] = {
      suffix: a.suffixes?.[slot]?.trim() ?? label,
      displayId: a.displays?.[slot] ?? piece?.displayId ?? 0
    }
  }
  const options = await read(c, 'get_set_options', {})
  requireValue(options.weights && c.services.items.createSet, 'Set Maker is unavailable in this version.')
  const stats = Array.from({ length: 10 }, (_, i) => a.stats?.[i] ?? { type: 0, value: 0 })
  requireValue(
    stats.every((s) => options.stats.some((o) => o.value === s.type)),
    'Unknown stat type. Check get_set_options.'
  )
  const allowableClass = a.allowableClass ?? -1
  requireValue(allowableClass === -1 || (allowableClass > 0 && (allowableClass & 512) === 0), 'Invalid class mask.')
  return {
    name: clean(a.name),
    firstEntry: a.firstEntry,
    quality: a.quality,
    subclass: a.subclass,
    itemLevel: a.itemLevel,
    requiredLevel: a.requiredLevel ?? 0,
    armor: a.armor ?? 0,
    allowableClass,
    bonding: a.bonding ?? 0,
    weights: options.weights,
    pieces,
    stats,
    robe: a.robe ?? set?.pieces.find((p) => p.slot === 'chest')?.inventoryType === 20,
    resistances: Object.fromEntries(schools.map((k) => [k, a.resistances?.[k] ?? 0])),
    sockets: [0, 1, 2].map((i) => a.sockets?.[i] ?? 0),
    socketBonus: a.socketBonus ?? 0
  }
}
async function weaponPlan(c, a) {
  requireValue(!c.versions.current(), 'Weapon batches require the built-in TrinityCore 3.3.5 schema.')
  const api = c.services
  const [main, off] = await Promise.all([api.items.load(a.mainHand), api.items.load(a.offHand)])
  requireValue(
    main?.template.InventoryType === 21 && off?.template.InventoryType === 22,
    'Choose main-hand and off-hand weapon entries.'
  )
  requireValue(
    a.stats.every((s) => c.schema.enums.item.STAT_TYPE.some((o) => o.value === s.type)),
    'Unknown stat type.'
  )
  const [anchor] = await c.database.query(
    'SELECT c.id AS anchor,c.map,c.position_x+0e0 AS x,c.position_y+0e0 AS y,c.position_z+0e0 AS z,c.orientation+0e0 AS facing,t.name,t.modelid1,t.npcflag FROM creature c JOIN creature_template t ON t.entry=c.id WHERE c.guid=?',
    [a.anchorGuid]
  )
  requireValue(anchor && anchor.npcflag & 128 && anchor.modelid1, 'Choose a saved vendor spawn GUID with a model.')
  const fields = (await c.database.query('SHOW COLUMNS FROM item_template')).map((r) => r.Field)
  const source = { ...anchor, fields }
  let batch
  try {
    batch = buildBatch(a, source)
  } catch (e) {
    throw new InputError(e.message)
  }
  const [used] = await c.database.query(
    'SELECT EXISTS(SELECT 1 FROM item_template WHERE entry BETWEEN ? AND ?) OR EXISTS(SELECT 1 FROM creature_template WHERE entry=?) OR EXISTS(SELECT 1 FROM npc_vendor WHERE entry=?) OR EXISTS(SELECT 1 FROM creature WHERE id=?) AS used',
    [a.firstEntry, a.firstEntry + 2 * a.tiers - 1, a.vendorEntry, a.vendorEntry, a.vendorEntry]
  )
  requireValue(!Number(used.used), 'Item IDs, vendor ID or spawn references are already in use.')
  const details = {
    vendor: a.vendorName,
    entry: a.vendorEntry,
    map: anchor.map,
    position: [anchor.x + a.offsetX, anchor.y, anchor.z],
    beside: anchor.name,
    sourceItems: [a.mainHand, a.offHand],
    weaponName: a.weaponName,
    statOrder: a.stats.map((s) => s.type),
    clearWeaponSpells: a.clearEquipSpells,
    prices: a.free ? [0, 0] : [main.template.BuyPrice, off.template.BuyPrice],
    options: {
      oneHanded: a.oneHanded,
      unrestricted: a.unrestricted,
      free: a.free,
      nonUnique: a.nonUnique,
      atPrefixes: a.atPrefixes,
      mainDelay: a.mainDelay,
      offDelay: a.offDelay
    },
    tiers: batch.tiers
  }
  return { batch, details, snapshot: { source, main, off } }
}

async function stock(c, a) {
  const api = c.services
  const before = exists(await api.npcVendor.load(a.entry))
  requireValue(before.isCreature, 'A creature template is required.')
  requireValue(
    before.items.every((r) => r.item > 0),
    'This vendor includes another list. Edit it in Oath Forge.'
  )
  requireValue(before.items.length + a.items.length <= 150, 'This would exceed the 150-item vendor limit.')
  requireValue(
    !a.items.some((id) => before.items.some((r) => r.item === id && r.ExtendedCost === 0)),
    'An item is already sold for gold.'
  )
  const rows = await c.database.query('SELECT entry,name,BuyPrice FROM item_template WHERE entry IN (?)', [a.items])
  requireValue(rows.length === a.items.length, 'An item does not exist.')
  const next = structuredClone(before)
  next.creature.npcflag = (Number(before.creature.npcflag) | 128) >>> 0
  const added = []
  for (const item of a.items) {
    added.push({
      slot: next.items.length,
      ...rows.find((r) => r.entry === item)
    })
    next.items.push({
      entry: a.entry,
      slot: next.items.length,
      item,
      maxcount: 0,
      incrtime: 0,
      ExtendedCost: 0,
      VerifiedBuild: null
    })
  }
  return {
    index: ['vendors', 'creatures'],
    summary: 'Stock vendor ' + a.entry,
    details: {
      add: added,
      flagsBefore: before.creature.npcflag,
      flagsAfter: next.creature.npcflag,
      includedBy: before.includedBy
    },
    async commit(check) {
      equal(before, await api.npcVendor.load(a.entry))
      await check()
      const saved = await api.npcVendor.save(next)
      return {
        entry: a.entry,
        added: a.items,
        verified: a.items.every((id) => saved.items.some((r) => r.item === id && r.ExtendedCost === 0))
      }
    }
  }
}

// Build a frozen review description and a local-only commit closure. Recheck the
// source after human review so a full-record save cannot silently revert newer work.
export async function prepare(c, name, a) {
  const api = c.services,
    index = services[a.kind],
    service = api[index]
  const entry = a.entry
  if (name === 'propose_bulk_update') return bulkUpdate(c, a)
  if (name === 'propose_create' && a.changes) return cloneTemplate(c, a)
  if (name === 'propose_edit_spawn' || name === 'propose_delete_spawn')
    return worldChange(c, a, name === 'propose_delete_spawn')
  if (name === 'propose_batch') return batch(c, a)
  if (name === 'propose_extended_cost') return extendedCost(c, a)
  if (name === 'propose_item_set') return itemSet(c, a)
  if (name === 'propose_vendor' || name === 'propose_loot') return listings(c, a)
  if (name === 'propose_creature_details' || name === 'propose_quest_details')
    return related(c, a, name === 'propose_quest_details')
  if (name === 'propose_change_id') {
    const load = async () => ({
      original: exists(await service.load(entry)),
      usage: await service.usage(entry)
    })
    await free(service, a.to)
    const snapshot = await load()
    requireValue(entry !== a.to, 'Choose another ID.')
    return {
      index,
      summary: 'Renumber ' + a.kind + ' ' + entry + ' to ' + a.to,
      details: { ...a, usage: snapshot.usage },
      async commit(check) {
        equal(snapshot, await load())
        await free(service, a.to)
        await check()
        const saved = await service.changeId(entry, a.to)
        return {
          from: entry,
          to: a.to,
          verified: saved?.template?.[a.kind === 'quest' ? 'ID' : 'entry'] === a.to
        }
      }
    }
  }
  if (name === 'propose_vendor_stock') return stock(c, a)
  if (name === 'propose_weapon_vendor') {
    const { batch, details, snapshot } = await weaponPlan(c, a)
    return {
      index: ['items', 'creatures', 'vendors'],
      summary: 'Create ' + 2 * a.tiers + ' weapons, stock vendor ' + a.vendorEntry + ' and spawn it',
      details,
      async commit(check) {
        equal(snapshot, (await weaponPlan(c, a)).snapshot)
        await check()
        // The app owns the transaction. An invalid JSON document raises a SQL error
        // on failed verification, forcing the host to roll back before it can commit.
        const steps = batch.statements.map(({ sql }) => [sql])
        steps.push([
          "SELECT JSON_EXTRACT(IF(@of_ok,'{}','verification failed'),'$') AS verified,LAST_INSERT_ID() AS guid"
        ])
        const results = await c.database.transaction(steps)
        return {
          entry: a.vendorEntry,
          guid: results.at(-1)[0].guid,
          tiers: a.tiers
        }
      }
    }
  }
  if (name === 'propose_create') {
    const title = clean(a.name)
    await free(service, entry)
    const source = a.copyFrom ? exists(await service.load(a.copyFrom)) : null
    return {
      index,
      summary: 'Create ' + a.kind + ' ' + entry,
      details: { ...a, name: title },
      async commit(check) {
        await free(service, entry)
        if (source) equal(source, await service.load(a.copyFrom))
        await check()
        const saved = await service.create(entry, title, a.copyFrom)
        return {
          entry,
          verified: saved?.template?.[a.kind === 'quest' ? 'ID' : 'entry'] === entry
        }
      }
    }
  }
  if (name === 'propose_update') {
    const original = exists(await service.load(entry)),
      t = table(c, a.kind)
    const updated = structuredClone(original),
      diff = patch(c, t, updated.template, a.changes)
    requireValue(diff.length, 'No changes.')
    return {
      undo: { kind: a.kind, rows: [{ entry, diff }] },
      index,
      summary: 'Update ' + a.kind + ' ' + entry,
      details: diff,
      async commit(check) {
        equal(original, await service.load(entry))
        await check()
        const saved = (await service.save(updated)) ?? (await service.load(entry))
        return {
          entry,
          verified: diff.every((d) => saved?.template[d.field] === d.after)
        }
      }
    }
  }
  if (name === 'propose_gear_set') {
    const draft = await gear(c, a)
    const entries = Array.from({ length: 8 }, (_, i) => a.firstEntry + i)
    await Promise.all(entries.map((n) => free(api.items, n)))
    const missing = Object.keys(slots).filter((k) => !draft.pieces[k].displayId)
    return {
      index: 'items',
      summary: 'Create 8 items from ' + entries[0] + ' to ' + entries[7],
      details: { missingDisplays: missing, draft },
      async commit(check) {
        await check()
        const saved = await api.items.createSet(draft)
        return {
          entries,
          verified: entries.every((entry) => saved?.some((r) => r.template.entry === entry))
        }
      }
    }
  }
  if (name === 'propose_spawn') {
    const template = exists(await api.world.spawnTemplate(a.kind, entry))
    const maps = await api.world.maps()
    const map = Array.isArray(maps) && maps.find((m) => m.id === a.map)
    requireValue(map, 'Map unavailable.')
    const orientation = (a.facing * Math.PI) / 180
    const spawn = {
      kind: a.kind,
      guid: -1,
      isNew: true,
      entry,
      map: a.map,
      position: a.position,
      orientation,
      spawnTime: a.respawn ?? (a.kind === 'creature' ? 120 : 300),
      phaseMask: a.phaseMask ?? 1,
      spawnMask: a.spawnMask ?? 1,
      ...(a.kind === 'creature'
        ? { movementType: 0, wanderDistance: 0 }
        : {
            rotation: [0, 0, Math.sin(orientation / 2), Math.cos(orientation / 2)],
            state: 1
          })
    }
    return {
      summary: 'Spawn ' + a.kind + ' ' + entry,
      details: {
        name: template.name,
        mapName: map.name,
        facingDegrees: a.facing,
        spawn
      },
      undo: (result) => spawnUndo([spawn], [result]),
      async commit(check) {
        equal(template.name, (await api.world.spawnTemplate(a.kind, entry))?.name)
        await check()
        const r = await api.world.saveEdits({
          map: a.map,
          spawns: [spawn],
          deleted: [],
          paths: [],
          removedPaths: [],
          creatureScales: []
        })
        return {
          guid: r[a.kind === 'creature' ? 'creatures' : 'gameObjects'][-1],
          map: a.map
        }
      }
    }
  }
  throw new InputError('Unsupported proposal.')
}

// SQL identifiers must come from the editor schema. User values are parameters.
function ident(key) {
  requireValue(/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key), 'Invalid identifier.')
  return String.fromCharCode(96) + key + String.fromCharCode(96)
}
function builtin(c) {
  requireValue(!c.versions.current(), 'This operation requires the built-in TrinityCore schema.')
}
function fieldDef(t, key) {
  return requireValue(
    t.fields.find((f) => f.column === key),
    'Unknown column ' + key
  )
}
function patch(c, t, row, changes) {
  const diff = []
  for (const [key, value] of Object.entries(changes)) {
    const f = fieldDef(t, key)
    requireValue(
      !f.readonly && !t.key.includes(key) && !/^(?:script.*|ainame|entry|id)$/i.test(key) && Object.hasOwn(row, key),
      'Unsupported field ' + key
    )
    requireValue(
      value === null ? f.nullable : f.type === 'text' ? typeof value === 'string' : Number.isFinite(value),
      'Incorrect type for ' + key
    )
    if (value !== null && f.control?.kind === 'select')
      requireValue(
        f.control.options.some((o) => o.value === value),
        'Invalid option for ' + key
      )
    if (row[key] !== value) diff.push({ field: key, before: row[key], after: value })
    row[key] = value
  }
  const errors = c.schema.validateRow(t, row)
  for (const { field } of diff) requireValue(!errors[field], 'Invalid value for ' + field)
  return diff
}
async function filter(c, a) {
  builtin(c)
  const t = table(c, a.kind),
    key = t.key[0],
    values = []
  const cols = [...new Set([key, ...(a.fields ?? [a.kind === 'quest' ? 'LogTitle' : 'name'])])]
  const columns = cols.map((k) => ident(fieldDef(t, k).column))
  const where = a.filters.map(({ field, op, value }) => {
    const f = fieldDef(t, field),
      k = ident(field)
    requireValue(
      f.type === 'text' ? typeof value === 'string' : Number.isFinite(value),
      'Incorrect filter type for ' + field
    )
    values.push(value)
    if (op === 'contains') {
      requireValue(f.type === 'text', 'contains requires a text field.')
      return 'LOCATE(?,' + k + ')>0'
    }
    if (op === 'has') {
      requireValue(Number.isSafeInteger(value), 'has requires an integer.')
      values.push(value)
      return '(' + k + ' & ?)=?'
    }
    return k + { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }[op] + '?'
  })
  const paged = paging(a.limit, a.offset)
  const rows = await c.database.query(
    'SELECT ' +
      columns.join(',') +
      ' FROM ' +
      ident(t.name) +
      ' WHERE ' +
      where.join(' AND ') +
      ' ORDER BY ' +
      ident(key) +
      paged.sql,
    [...values, ...paged.params]
  )
  return paged.result(rows)
}
/**
 * Everything by default: a search returns every row it finds. `limit` is only used when the caller asks for pages.
 * `result` turns the rows read into `{ results, nextOffset }`.
 */
function paging(limit, offset = 0) {
  if (limit === undefined)
    return {
      sql: offset ? ' LIMIT 18446744073709551615 OFFSET ?' : '',
      params: offset ? [offset] : [],
      result: (rows) => ({ results: rows, nextOffset: null })
    }
  return {
    sql: ' LIMIT ? OFFSET ?',
    params: [limit + 1, offset],
    result: (rows) => ({
      results: rows.slice(0, limit),
      nextOffset: rows.length > limit ? offset + limit : null
    })
  }
}
export async function findSpawns(c, a) {
  builtin(c)
  requireValue(
    (!a.position && a.radius === undefined) || (a.position && a.map !== undefined && a.radius !== undefined),
    'Provide map, position and radius together.'
  )
  const params = [],
    conditions = []
  for (const [key, v] of [
    ['map', a.map],
    ['id', a.entry],
    ['guid', a.guid]
  ])
    if (v !== undefined) {
      conditions.push('s.' + key + '=?')
      params.push(v)
    }
  if (a.query) {
    conditions.push('LOCATE(?,t.name)>0')
    params.push(a.query)
  }
  const distance = a.position ? 'SQRT(POW(s.position_x-?,2)+POW(s.position_y-?,2)+POW(s.position_z-?,2))' : 'NULL'
  const paged = paging(a.limit, a.offset)
  const sql =
    'SELECT s.guid,s.id AS entry,s.map,t.name,s.position_x AS x,s.position_y AS y,s.position_z AS z,DEGREES(s.orientation) AS facing,s.phaseMask,' +
    distance +
    ' AS yards FROM ' +
    ident(a.kind) +
    ' s JOIN ' +
    ident(a.kind + '_template') +
    ' t ON t.entry=s.id WHERE ' +
    (conditions.join(' AND ') || '1') +
    (a.position ? ' HAVING yards<=?' : '') +
    ' ORDER BY yards,s.guid' +
    paged.sql
  const rows = await c.database.query(sql, [
    ...(a.position ?? []),
    ...params,
    ...(a.position ? [a.radius] : []),
    ...paged.params
  ])
  return paged.result(rows)
}
async function spawnDetails(c, a) {
  const details = exists(await c.services.world.objectDetails(a.kind, a.guid))
  if (c.versions.current()) return details
  const row = exists((await findSpawns(c, { kind: a.kind, guid: a.guid })).results[0])
  return { ...details, map: row.map }
}
// MySQL raises a cardinality error if a guard fails, aborting the host transaction.
const guard = (test, params = []) => [
  'SELECT (SELECT 1 UNION ALL SELECT 2 WHERE NOT (' + test + ')) AS verified',
  params
]
function matches(t, diff, side) {
  const params = [],
    parts = diff.map((d) => {
      const k = ident(d.field),
        f = fieldDef(t, d.field)
      params.push(d[side])
      if (f.type === 'text') return 'BINARY ' + k + ' <=> BINARY ?'
      if (f.type === 'float') return k + ' <=> CAST(? AS FLOAT)'
      return k + ' <=> ?'
    })
  return { sql: parts.map((p) => '(' + p + ')').join(' AND '), params }
}
function engineGuard(t) {
  return guard(
    "EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=? AND engine='InnoDB')",
    [t.name]
  )
}
async function bulkUpdate(c, a, inverse) {
  builtin(c)
  const t = table(c, a.kind),
    key = ident(t.key[0]),
    name = ident(t.name)
  const overrides = new Map()
  for (const r of a.overrides ?? []) {
    requireValue(a.entries.includes(r.entry) && !overrides.has(r.entry), 'Overrides require a unique selected entry.')
    overrides.set(r.entry, r.changes)
  }
  const selected = [...a.entries].sort((a, b) => a - b)
  const load = () => c.database.query('SELECT * FROM ' + name + ' WHERE ' + key + ' IN (?) ORDER BY ' + key, [selected])
  const original = await load()
  requireValue(original.length === selected.length, 'One or more entries do not exist.')
  const rows = []
  for (const template of original) {
    const entry = template[t.key[0]],
      changes = { ...a.changes, ...overrides.get(entry) }
    const undo = inverse?.find((r) => r.entry === entry)
    if (inverse) {
      requireValue(
        undo && undo.diff.every((d) => template[d.field] === d.after),
        'Values have changed since the original save.'
      )
      for (const d of undo.diff) changes[d.field] = d.before
    }
    requireValue(Object.keys(changes).length, 'No changes supplied for ' + entry)
    const diff = patch(c, t, { ...template }, changes)
    if (diff.length) rows.push({ entry, diff })
  }
  requireValue(rows.length, 'No changes.')
  return {
    index: services[a.kind],
    summary: (inverse ? 'Undo changes to ' : 'Update ') + rows.length + ' ' + a.kind + ' records',
    details: { kind: a.kind, rows },
    undo: { kind: a.kind, rows },
    async commit(check) {
      equal(original, await load())
      const steps = [engineGuard(t)]
      for (const { entry, diff } of rows) {
        const before = matches(t, diff, 'before'),
          after = matches(t, diff, 'after')
        steps.push([
          'UPDATE ' +
            name +
            ' SET ' +
            diff.map((d) => ident(d.field) + '=?').join(',') +
            ' WHERE ' +
            key +
            '=? AND ' +
            before.sql,
          [...diff.map((d) => d.after), entry, ...before.params]
        ])
        steps.push(guard('ROW_COUNT()=1'))
        steps.push(
          guard('EXISTS(SELECT 1 FROM ' + name + ' WHERE ' + key + '=? AND ' + after.sql + ')', [
            entry,
            ...after.params
          ])
        )
      }
      await check()
      await c.database.transaction(steps)
      return { entries: rows.map((r) => r.entry), verified: true }
    }
  }
}
async function cloneTemplate(c, a) {
  builtin(c)
  const t = table(c, a.kind),
    key = t.key[0],
    title = a.kind === 'quest' ? 'LogTitle' : 'name',
    name = ident(t.name)
  requireValue(a.copyFrom && !Object.hasOwn(a.changes, title), 'Use copyFrom and supply the title in name.')
  const service = c.services[services[a.kind]]
  await free(service, a.entry)
  const load = async () =>
    exists((await c.database.query('SELECT * FROM ' + name + ' WHERE ' + ident(key) + '=?', [a.copyFrom]))[0])
  const original = await load(),
    next = { ...original }
  const diff = patch(c, t, next, { ...a.changes, [title]: clean(a.name) })
  next[key] = a.entry
  const cols = Object.keys(next)
  return {
    index: services[a.kind],
    summary: 'Clone ' + a.kind + ' template only to ' + a.entry,
    details: { copyFrom: a.copyFrom, entry: a.entry, diff },
    async commit(check) {
      equal(original, await load())
      await free(service, a.entry)
      const after = matches(t, diff, 'after')
      await check()
      await c.database.transaction([
        engineGuard(t),
        [
          'INSERT INTO ' + name + ' (' + cols.map(ident).join(',') + ') VALUES (' + cols.map(() => '?').join(',') + ')',
          Object.values(next)
        ],
        guard(
          'EXISTS(SELECT 1 FROM ' + name + ' WHERE ' + ident(key) + '=?' + (after.sql ? ' AND ' + after.sql : '') + ')',
          [a.entry, ...after.params]
        )
      ])
      return { entry: a.entry, verified: true }
    }
  }
}

/** What undoing new spawns needs: enough of each to tell that it's still the one that was placed. */
export function spawnUndo(spawns, placed) {
  return {
    spawns: spawns.map(({ kind, entry, map, position, phaseMask }, i) => ({
      kind,
      guid: placed[i].guid,
      entry,
      map,
      position,
      phaseMask
    }))
  }
}
async function removeSpawns(c, spawns) {
  builtin(c)
  const { world } = c.services,
    { map } = spawns[0],
    deleted = spawns.map(({ kind, guid }) => ({ kind, guid }))
  const verify = async () => {
    for (const kind of ['creature', 'gameobject']) {
      const mine = spawns.filter((s) => s.kind === kind)
      if (!mine.length) continue
      const rows = await c.database.query(
        'SELECT guid,id,map,phaseMask,position_x+0e0 AS x,position_y+0e0 AS y,position_z+0e0 AS z FROM ' +
          ident(kind) +
          ' WHERE guid IN (?)',
        [mine.map((s) => s.guid)]
      )
      for (const s of mine) {
        const r = rows.find((r) => r.guid === s.guid)
        requireValue(
          r &&
            r.id === s.entry &&
            r.map === s.map &&
            r.phaseMask === s.phaseMask &&
            Math.hypot(r.x - s.position[0], r.y - s.position[1], r.z - s.position[2]) < 0.05,
          'Spawn ' + s.guid + ' was changed or removed since it was placed.'
        )
      }
    }
    const impact = await world.deleteImpact(deleted)
    requireValue(!impact.length, 'Other data now depends on these spawns. Remove them individually.')
  }
  await verify()
  return {
    summary: 'Undo placement of ' + spawns.length + ' spawns',
    details: { map, remove: spawns },
    async commit(check) {
      await verify()
      await check()
      await world.saveEdits({
        map,
        spawns: [],
        deleted,
        paths: [],
        removedPaths: [],
        creatureScales: []
      })
      return { map, removed: deleted.length }
    }
  }
}
export function undoAction(c, undo) {
  if (undo.spawns) return removeSpawns(c, undo.spawns)
  return bulkUpdate(c, { kind: undo.kind, entries: undo.rows.map((r) => r.entry) }, undo.rows)
}
async function worldChange(c, a, remove) {
  const world = c.services.world,
    { kind, guid, map } = a,
    deleted = remove ? [{ kind, guid }] : []
  const load = async () => ({
    spawn: await spawnDetails(c, a),
    impact: remove ? await world.deleteImpact(deleted) : []
  })
  const before = await load(),
    s = before.spawn
  requireValue(s.map === map, 'Spawn is on a different map.')
  const edit = { kind, guid, map, isNew: false, entry: s.entry },
    paths = []
  for (const k of ['position', 'phaseMask', 'spawnMask', 'respawn'])
    if (a[k] !== undefined) edit[k === 'respawn' ? 'spawnTime' : k] = a[k]
  const radians = (d) => (d * Math.PI) / 180
  if (a.facing !== undefined) {
    edit.orientation = radians(a.facing)
    if (kind === 'gameobject') {
      const [x, y, z, w] = s.rotation ?? [0, 0, 0, 0]
      const half = (edit.orientation - radians(s.orientation)) / 2,
        b = Math.sin(half),
        d = Math.cos(half)
      edit.rotation =
        Math.hypot(x, y, z, w) > 0.99
          ? [d * x - b * y, b * x + d * y, d * z + b * w, d * w - b * z]
          : [0, 0, Math.sin(edit.orientation / 2), Math.cos(edit.orientation / 2)]
    }
  }
  if (a.waypoints) {
    requireValue(
      kind === 'creature' && !s.path && !s.movementType,
      'Choose a stationary creature without an existing path.'
    )
    edit.movementType = 2
    edit.wanderDistance = 0
    paths.push({
      id: -1,
      guid,
      points: a.waypoints.map((p) => ({
        position: p.position,
        orientation: p.facing === undefined ? null : radians(p.facing),
        delay: p.delay ?? 0,
        moveType: p.moveType ?? 0
      }))
    })
  }
  requireValue(remove || Object.keys(edit).length > 5, 'Supply spawn changes.')
  const edits = {
    map,
    spawns: remove ? [] : [edit],
    deleted,
    paths,
    removedPaths: [],
    creatureScales: []
  }
  return {
    summary: (remove ? 'Delete ' : 'Edit ') + kind + ' spawn ' + guid,
    details: { ...before, requested: a },
    async commit(check) {
      equal(before, await load())
      await check()
      const result = await world.saveEdits(edits)
      return { map, guid, deleted: remove, path: result.paths?.[-1] }
    }
  }
}
async function checkItems(c, ids) {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length) {
    const found = await c.database.query('SELECT entry FROM item_template WHERE entry IN (?)', [unique])
    requireValue(found.length === unique.length, 'One or more item IDs are missing.')
  }
}
async function listings(c, a) {
  const { entry, table } = a,
    vendor = !table,
    service = vendor ? c.services.npcVendor : c.services.loot
  const load = () => (vendor ? service.load(entry) : service.load(table, entry))
  const before = await load(),
    next = structuredClone(before ?? { entry, name: '', users: 0 })
  const edit = !!(a.merge || a.remove)
  requireValue(edit || (vendor ? a.items : a.rows), 'Send the full list to replace it, or use merge or remove.')
  if (edit) {
    const gone = new Set(a.remove ?? [])
    if (vendor) {
      requireValue(before?.isCreature, 'Choose a creature without nested vendor lists.')
      const given = a.items ?? [],
        replaced = new Set(a.merge ? given.map((r) => r.item) : [])
      const keep = before.items
        .filter((r) => !gone.has(r.item) && !replaced.has(r.item))
        .map(({ item, ExtendedCost, maxcount, incrtime }) => ({
          item,
          ExtendedCost,
          maxcount,
          incrtime
        }))
      a = { ...a, items: [...keep, ...(a.merge ? given : [])] }
      requireValue(a.items.length <= 150, 'This would exceed the 150-item vendor limit.')
    } else {
      const given = a.rows ?? [],
        replaced = new Set(a.merge ? given.map((r) => r.Item) : [])
      const keep = (before?.rows ?? [])
        .filter((r) => !gone.has(r.Item) && !replaced.has(r.Item))
        .map(({ Item, Reference, Chance, QuestRequired, LootMode, GroupId, MinCount, MaxCount, Comment }) => ({
          Item,
          Reference,
          Chance,
          QuestRequired,
          LootMode,
          GroupId,
          MinCount,
          MaxCount,
          Comment
        }))
      a = { ...a, rows: [...keep, ...(a.merge ? given : [])] }
    }
  }
  let ids
  if (vendor) {
    requireValue(
      before?.isCreature && before.items.every((r) => r.item > 0),
      'Choose a creature without nested vendor lists.'
    )
    const keys = new Set()
    next.items = a.items.map(({ item, ExtendedCost = 0, maxcount = 0, incrtime = 0 }, slot) => {
      const key = item + '-' + ExtendedCost
      requireValue(!keys.has(key) && !!maxcount === !!incrtime, 'Duplicate listing or incomplete restock settings.')
      keys.add(key)
      const old = before.items.find((r) => r.item === item && r.ExtendedCost === ExtendedCost)
      return {
        entry,
        slot,
        item,
        ExtendedCost,
        maxcount,
        incrtime,
        VerifiedBuild: old?.VerifiedBuild ?? null
      }
    })
    ids = a.items.map((r) => r.item)
    if (ids.length) next.creature.npcflag = (Number(before.creature.npcflag) | 128) >>> 0
  } else {
    const totals = new Map()
    next.rows = a.rows.map((r) => {
      const row = {
        Entry: entry,
        Reference: 0,
        QuestRequired: 0,
        LootMode: 1,
        GroupId: 0,
        MinCount: 1,
        MaxCount: 1,
        Comment: null,
        ...r
      }
      requireValue(
        row.MinCount <= row.MaxCount && (row.Chance || row.GroupId) && (!row.Reference || row.Chance),
        'Invalid loot counts or chance.'
      )
      if (row.GroupId && !row.Reference) {
        const total = (totals.get(row.GroupId) ?? 0) + row.Chance
        requireValue(total <= 100.000001, 'Loot group chance exceeds 100%.')
        totals.set(row.GroupId, total)
      }
      return row
    })
    requireValue(new Set(a.rows.map((r) => r.Item)).size === a.rows.length, 'Duplicate loot item.')
    ids = a.rows.filter((r) => !r.Reference).map((r) => r.Item)
    for (const ref of new Set(a.rows.map((r) => r.Reference).filter(Boolean))) {
      requireValue(table !== 'reference' && (await service.load('reference', ref)), 'Missing or nested loot reference.')
    }
  }
  await checkItems(c, ids)
  const rows = vendor ? 'items' : 'rows'
  return {
    index: vendor ? ['vendors', 'creatures'] : 'loot',
    summary: (edit ? 'Update ' : 'Replace ') + (vendor ? 'vendor' : table + ' loot') + ' ' + entry,
    details: { before, after: next },
    async commit(check) {
      equal(before, await load())
      await checkItems(c, ids)
      await check()
      const saved = vendor ? await service.save(next) : await service.save(table, next)
      const verified =
        next[rows].length === saved[rows].length &&
        next[rows].every((row, i) => {
          const actual = vendor ? saved.items[i] : saved.rows.find((r) => r.Item === row.Item)
          return Object.entries(row).every(
            ([k, v]) => actual?.[k] === v || (k === 'Chance' && Math.abs(actual?.Chance - v) < 0.00001)
          )
        })
      return { entry, count: next[rows].length, verified }
    }
  }
}
async function related(c, a, quest) {
  const kind = quest ? 'quest' : 'creature',
    index = services[kind],
    service = c.services[index],
    defs = c.schema.tables[kind],
    entry = a.entry
  const before = exists(await service.load(entry)),
    next = structuredClone(before)
  const parts = quest
    ? { addon: defs.questTemplateAddon, changes: defs.questTemplate }
    : {
        addon: defs.creatureTemplateAddon,
        spells: defs.creatureSpells,
        resistances: defs.creatureResistances,
        movement: defs.creatureTemplateMovement
      }
  const details = {}
  for (const [key, t] of Object.entries(parts)) {
    if (!a[key]) continue
    const part = key === 'changes' ? 'template' : key
    const row = next[part] ?? { ...c.schema.defaultRow(t), [t.key[0]]: entry }
    details[part] = patch(c, t, row, a[key])
    next[part] = row
  }
  if (a.equipment) {
    requireValue(new Set(a.equipment.map((e) => e.id)).size === a.equipment.length, 'Duplicate equipment set.')
    await checkItems(
      c,
      a.equipment.flatMap((r) => [r.main, r.off, r.ranged])
    )
    next.equipment = a.equipment.map((r) => ({
      ...c.schema.defaultRow(defs.creatureEquipTemplate),
      ...before.equipment.find((x) => x.ID === r.id),
      CreatureID: entry,
      ID: r.id,
      ItemID1: r.main ?? 0,
      ItemID2: r.off ?? 0,
      ItemID3: r.ranged ?? 0
    }))
    details.equipment = { before: before.equipment, after: next.equipment }
  }
  for (const k of ['creatureStarters', 'creatureEnders', 'objectStarters', 'objectEnders']) {
    if (!a[k]) continue
    const giver = k.startsWith('creature') ? 'creature' : 'gameobject'
    for (const id of a[k]) exists(await c.services.world.spawnTemplate(giver, id))
    next[k] = a[k].map((id) => ({ id, quest: entry }))
    details[k] = { before: before[k], after: next[k] }
  }
  requireValue(JSON.stringify(before) !== JSON.stringify(next), 'No changes.')
  return {
    index,
    summary: 'Update ' + kind + ' details ' + entry,
    details,
    async commit(check) {
      equal(before, await service.load(entry))
      await check()
      const saved = await service.save(next)
      const verified = Object.keys(details).every((k) =>
        Array.isArray(details[k])
          ? details[k].every((d) => saved?.[k]?.[d.field] === d.after)
          : JSON.stringify(saved?.[k]) === JSON.stringify(next[k])
      )
      return { entry, verified }
    }
  }
}

// One call, many operations. Each saves on its own, in order; the first failure stops the batch.
function expandOps(ops) {
  const out = []
  for (const o of ops) {
    if (!o.each) out.push({ tool: o.tool, args: o.args })
    else
      for (const e of o.each) {
        const args = { ...o.args, ...e }
        if (o.args.changes || e.changes) args.changes = { ...o.args.changes, ...e.changes }
        out.push({ tool: o.tool, args })
      }
    if (out.length > 400) throw new InputError('A batch can hold at most 400 operations.')
  }
  return out
}
function indexesFor(tool, a) {
  if (tool === 'propose_vendor' || tool === 'propose_vendor_stock') return ['vendors', 'creatures']
  if (tool === 'propose_weapon_vendor') return ['items', 'creatures', 'vendors']
  if (tool === 'propose_loot') return 'loot'
  if (tool === 'propose_gear_set') return 'items'
  if (tool === 'propose_creature_details') return 'creatures'
  if (tool === 'propose_quest_details') return 'quests'
  if (/spawn|extended_cost|item_set|batch/.test(tool)) return undefined
  return services[a.kind]
}
async function batch(c, a) {
  const ops = expandOps(a.ops)
  const index = [...new Set(ops.flatMap((o) => [indexesFor(o.tool, o.args)].flat()).filter(Boolean))]
  return {
    index,
    summary: 'Batch of ' + ops.length + ' changes',
    details: {
      steps: ops.map((o, i) => ({
        step: i + 1,
        tool: o.tool,
        id: o.args.entry ?? o.args.firstEntry ?? o.args.id,
        name: o.args.name
      }))
    },
    async commit(check) {
      await check()
      const steps = []
      for (const [i, o] of ops.entries()) {
        try {
          if (i && i % 25 === 0) await check()
          const action = await prepare(c, o.tool, o.args)
          const result = await action.commit(async () => {})
          steps.push({
            step: i + 1,
            tool: o.tool,
            summary: action.summary,
            result
          })
        } catch (e) {
          const why = e instanceof InputError ? e.message : 'Save failed. Check the record before retrying.'
          throw new InputError(
            'Step ' + (i + 1) + ' (' + o.tool + ') failed: ' + why + ' ' + steps.length + ' earlier step(s) were saved.'
          )
        }
      }
      return {
        count: steps.length,
        verified: steps.every((s) => s.result?.verified !== false),
        steps
      }
    }
  }
}
const costColumns = (a) => {
  const patch = {}
  if (a.honor !== undefined) patch.honor_points = a.honor
  if (a.arena !== undefined) patch.arena_points = a.arena
  if (a.items)
    for (let slot = 1; slot <= 5; slot++) {
      patch['req_item_' + slot] = a.items[slot - 1]?.item ?? 0
      patch['req_item_cost_' + slot] = a.items[slot - 1]?.count ?? 0
    }
  return patch
}
async function extendedCost(c, a) {
  const api = c.services.extendedCosts
  requireValue(api, 'Extended Costs need a newer Oath Forge.')
  const id = a.id ?? (await api.nextEntry())
  const before = await api.load(id),
    patch = costColumns(a)
  if (!before && a.copyFrom) requireValue(await api.load(a.copyFrom), 'The cost to copy does not exist.')
  if (a.items)
    await checkItems(
      c,
      a.items.map((r) => r.item)
    )
  return {
    summary: (before ? 'Update' : 'Create') + ' extended cost ' + id,
    details: { id, exists: !!before, changes: patch },
    async commit(check) {
      equal(before, await api.load(id))
      await check()
      const record = before ?? (await api.create(id, '', a.copyFrom))
      const saved = await api.save({
        template: { ...record.template, ...patch }
      })
      return {
        id,
        verified: Object.entries(patch).every(([k, v]) => Number(saved.template[k]) === v)
      }
    }
  }
}
async function itemSet(c, a) {
  const api = c.services.itemSets
  requireValue(api, 'Item sets need a newer Oath Forge.')
  const id = a.id ?? (await api.nextEntry())
  const before = await api.load(id),
    patch = { name_enus: a.name }
  if (!before && a.copyFrom) requireValue(await api.load(a.copyFrom), 'The set to copy does not exist.')
  if (a.items) for (let i = 0; i < 17; i++) patch['item_' + (i + 1)] = a.items[i] ?? 0
  if (a.bonuses)
    for (let i = 0; i < 8; i++) {
      patch['effect_item_count_' + (i + 1)] = a.bonuses[i]?.pieces ?? 0
      patch['effect_spell_id_' + (i + 1)] = a.bonuses[i]?.spell ?? 0
    }
  return {
    summary: (before ? 'Update' : 'Create') + ' item set ' + id + ' ' + a.name,
    details: { id, exists: !!before, changes: patch },
    async commit(check) {
      equal(before, await api.load(id))
      await check()
      const record = before ?? (await api.create(id, a.name, a.copyFrom))
      const saved = await api.save({
        template: { ...record.template, ...patch }
      })
      const assigned = await api.assigned(id)
      return {
        id,
        pieces: assigned.length,
        verified: Object.entries(patch).every(([k, v]) => saved.template[k] === v || Number(saved.template[k]) === v)
      }
    }
  }
}
