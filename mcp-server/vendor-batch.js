// Fixed MySQL statements only. Inputs are validated again here because this output is executable.
function integer(x, min = 1, max = 2147483647) {
  if (!Number.isSafeInteger(x) || x < min || x > max) throw Error('Invalid number in vendor plan.')
  return x
}
function literal(s) {
  if (typeof s !== 'string' || !s.trim() || s.length > 150 || /[\\\x00-\x1f\x7f?]/.test(s))
    throw Error('Invalid weapon or vendor name.')
  return "'" + s.replaceAll("'", "''") + "'"
}
function column(s) {
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(s)) throw Error('Unsupported column.')
  return '\u0060' + s + '\u0060'
}
function lines(values) {
  const groups = []
  for (let i = 0; i < values.length; i += 6) groups.push(values.slice(i, i + 6).join(', '))
  return groups.join(',\n  ')
}

export function buildBatch(a, source) {
  const count = integer(a.tiers, 2, 25),
    first = integer(a.firstEntry, 1, 2147483647 - 2 * count + 1),
    last = first + count * 2 - 1
  const vendor = integer(a.vendorEntry),
    guid = integer(a.anchorGuid, 1, 4294967295),
    anchor = integer(source.anchor),
    map = integer(source.map, 0, 65535)
  const mh = integer(a.mainHand),
    oh = integer(a.offHand),
    step = integer(a.upgradePercent, 1, 100),
    final = integer(a.finalPercent, 1, 100)
  const offset = integer(a.offsetX, -10, 10)
  if (!offset || mh === oh || a.damageMin > a.damageMax || a.stats.length !== 4) throw Error('Invalid weapon plan.')
  const types = a.stats.map((s) => integer(s.type, 0, 255))
  if (new Set(types).size !== 4) throw Error('Repeated stat.')
  const tiers = [],
    rows = []
  for (let i = 0; i < count; i++) {
    const ratio = BigInt(100 + step) ** BigInt(Math.min(i, count - 2)) * BigInt(i === count - 1 ? 100 + final : 1)
    const divisor = 100n ** BigInt(i)
    const values = [a.damageMin, a.damageMax, ...a.stats.map((s) => s.value)].map((n, j) => {
      const value = Number((2n * BigInt(integer(n, 1)) * ratio + divisor) / (2n * divisor))
      return integer(Math.floor(value), 1, j < 2 ? 16777215 : 32767)
    })
    tiers.push({
      tier: i + 1,
      main: first + 2 * i,
      off: first + 2 * i + 1,
      damage: values.slice(0, 2),
      stats: values.slice(2)
    })
    for (let h = 0; h < 2; h++)
      rows.push([
        first + 2 * i + h,
        h ? oh : mh,
        literal(
          a.atPrefixes
            ? '@'.repeat(i + 1) + ' ' + a.weaponName + ' - ' + (h ? 'Off' : 'Main') + ' Hand'
            : a.weaponName + ' - ' + (h ? 'Off' : 'Main') + ' Hand T' + (i + 1)
        ),
        ...values
      ])
  }
  const fields = source.fields,
    changes = { entry: 'g.newid', name: 'g.newname', StatsCount: '4', dmg_min1: 'g.lowdmg', dmg_max1: 'g.highdmg' }
  if (a.unrestricted) Object.assign(changes, { AllowableClass: '-1', AllowableRace: '-1' })
  if (a.free) Object.assign(changes, { BuyPrice: '0', SellPrice: '0' })
  if (a.nonUnique) Object.assign(changes, { maxcount: '0', Flags: '(s.Flags & 4294443007)' })
  if (a.oneHanded) changes.InventoryType = '13'
  if (a.mainDelay || a.offDelay)
    changes.delay =
      'IF(g.oldid=' +
      mh +
      ',' +
      (a.mainDelay ? integer(a.mainDelay, 1, 65535) : 's.delay') +
      ',' +
      (a.offDelay ? integer(a.offDelay, 1, 65535) : 's.delay') +
      ')'
  for (let i = 1; i <= 10; i++) {
    changes['stat_type' + i] = String(types[i - 1] ?? 0)
    changes['stat_value' + i] = i <= 4 ? 'g.v' + i : '0'
  }
  if (a.clearEquipSpells)
    for (let i = 1; i <= 5; i++) {
      changes['spellid_' + i] = '0'
      changes['spelltrigger_' + i] = '0'
    }
  if (!Object.keys(changes).every((k) => fields.includes(k))) throw Error('Incompatible item_template.')
  const projection = fields.map((k) => (Object.hasOwn(changes, k) ? changes[k] : 's.' + column(k)))
  const labels = ['newid', 'oldid', 'newname', 'lowdmg', 'highdmg', 'v1', 'v2', 'v3', 'v4']
  const dataset = rows
    .map((row, i) => '  SELECT ' + row.map((v, j) => String(v) + (i ? '' : ' AS ' + labels[j])).join(', '))
    .join('\n  UNION ALL\n')
  const checks = [
    "(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('item_template','creature_template','npc_vendor','creature') AND engine='InnoDB')=4",
    '(SELECT COUNT(*) FROM item_template WHERE (entry=' +
      mh +
      ' AND InventoryType=21) OR (entry=' +
      oh +
      ' AND InventoryType=22))=2',
    'NOT EXISTS (SELECT 1 FROM item_template WHERE entry BETWEEN ' + first + ' AND ' + last + ')',
    'NOT EXISTS (SELECT 1 FROM creature_template WHERE entry=' + vendor + ')',
    'NOT EXISTS (SELECT 1 FROM npc_vendor WHERE entry=' + vendor + ')',
    'NOT EXISTS (SELECT 1 FROM creature WHERE id=' + vendor + ')',
    'EXISTS (SELECT 1 FROM creature c JOIN creature_template t ON t.entry=c.id WHERE c.guid=' +
      guid +
      ' AND c.id=' +
      anchor +
      ' AND c.map=' +
      map +
      ' AND (t.npcflag & 128)<>0 AND t.modelid1>0)'
  ]
  const statements = []
  const add = (label, sql) => statements.push({ label, sql })
  const write = (label, sql, expected) => {
    add(label, sql)
    add('', 'SET @of_ok = @of_ok AND ROW_COUNT() = ' + expected)
  }
  add('Check sources, storage engines and unused IDs. An existing batch is never overwritten.', 'SET @of_ok = 0')
  add('', 'SET @of_ok = ' + checks.join('\n  AND '))
  write(
    'Each tier lists main hand first, then off hand. v1 through v4 follow the stat order above.',
    'INSERT INTO item_template (\n  ' +
      lines(fields.map(column)) +
      '\n)\nSELECT\n  ' +
      lines(projection) +
      '\nFROM item_template s\nJOIN (\n' +
      dataset +
      '\n) g ON g.oldid=s.entry\nWHERE @of_ok',
    rows.length
  )
  write(
    'Use the neighboring vendor model, size, faction and levels. Only enable the vendor flag.',
    'INSERT INTO creature_template (entry,name,IconName,modelid1,minlevel,maxlevel,faction,npcflag,scale,unit_class,type,ScriptName)\nSELECT ' +
      vendor +
      ', ' +
      literal(a.vendorName) +
      ", 'Buy', modelid1,minlevel,maxlevel,faction,128,scale,unit_class,type,''\nFROM creature_template WHERE entry=" +
      anchor +
      ' AND @of_ok',
    1
  )
  write(
    'Unlimited stock at the original gold prices, no extended cost.',
    'INSERT INTO npc_vendor (entry,slot,item,maxcount,incrtime,ExtendedCost,VerifiedBuild)\nSELECT ' +
      vendor +
      ',entry-' +
      first +
      ',entry,0,0,0,NULL FROM item_template\nWHERE entry BETWEEN ' +
      first +
      ' AND ' +
      last +
      ' AND @of_ok ORDER BY entry',
    rows.length
  )
  write(
    'Use the anchor height, facing, phase, area and respawn time. The database assigns the GUID.',
    'INSERT INTO creature (id,map,zoneId,areaId,spawnMask,phaseMask,position_x,position_y,position_z,orientation,spawntimesecs,MovementType)\nSELECT ' +
      vendor +
      ',map,zoneId,areaId,spawnMask,phaseMask,position_x+(' +
      offset +
      '),position_y,position_z,orientation,spawntimesecs,0\nFROM creature WHERE guid=' +
      guid +
      ' AND id=' +
      anchor +
      ' AND map=' +
      map +
      ' AND @of_ok',
    1
  )
  add(
    'Verify all copied values, vendor slots and placement before committing.',
    'SET @of_ok = @of_ok AND (SELECT COUNT(*) FROM item_template i JOIN npc_vendor v ON v.item=i.entry AND v.entry=' +
      vendor +
      ' AND v.slot=i.entry-' +
      first +
      '\n  WHERE i.StatsCount=4 AND ' +
      types.map((t, i) => 'i.stat_type' + (i + 1) + '=' + t).join(' AND ') +
      ' AND\n  (' +
      rows
        .map(
          ([id, base, name, low, high, ...values]) =>
            '(i.entry=' +
            id +
            ' AND i.InventoryType=' +
            (a.oneHanded ? 13 : base === mh ? 21 : 22) +
            ' AND BINARY i.name=BINARY ' +
            name +
            (a.unrestricted ? ' AND i.AllowableClass=-1 AND i.AllowableRace=-1' : '') +
            (a.free ? ' AND i.BuyPrice=0 AND i.SellPrice=0' : '') +
            (a.nonUnique ? ' AND i.maxcount=0 AND (i.Flags & 524288)=0' : '') +
            ((base === mh ? a.mainDelay : a.offDelay)
              ? ' AND i.delay=' + integer(base === mh ? a.mainDelay : a.offDelay, 1, 65535)
              : '') +
            ' AND (i.dmg_min1,i.dmg_max1,i.stat_value1,i.stat_value2,i.stat_value3,i.stat_value4)=(' +
            [low, high, ...values].join(',') +
            '))'
        )
        .join('\n    OR ') +
      '))=' +
      rows.length +
      '\n  AND (SELECT COUNT(*) FROM npc_vendor WHERE entry=' +
      vendor +
      ')=' +
      rows.length +
      '\n  AND (SELECT COUNT(*) FROM creature WHERE id=' +
      vendor +
      ')=1' +
      '\n  AND EXISTS (SELECT 1 FROM creature c JOIN creature_template t ON c.id=t.entry JOIN creature a ON a.guid=' +
      guid +
      ' WHERE c.id=' +
      vendor +
      ' AND t.npcflag=128 AND c.map=a.map AND ABS(c.position_x-a.position_x-(' +
      offset +
      '))<0.003 AND c.position_y=a.position_y AND c.position_z=a.position_z AND c.orientation=a.orientation)'
  )
  const notes = [
    'Oath Forge | Paired weapon progression | MySQL 8 / TrinityCore 3.3.5',
    'Review before running. Use a fresh connection to the intended world database. Run the whole file, stopping on errors.',
    'On any SQL error roll back or disconnect. This script inserts only. It does not edit source rows.',
    'Source entries ' +
      mh +
      ' and ' +
      oh +
      '. Vendor ' +
      vendor +
      ' beside spawn ' +
      guid +
      ' on map ' +
      map +
      '. X offset ' +
      offset +
      ' yards.',
    'Tier 1 is the base. Compound +' +
      step +
      '% for ' +
      (count - 2) +
      ' upgrades, then +' +
      final +
      '%. Round each result once, halves up.',
    'Stat order: ' +
      types
        .map(
          (t) =>
            (({ 7: 'Stamina', 4: 'Strength', 32: 'Critical strike rating', 44: 'Armor penetration rating' })[t] ||
              'Stat') +
            ' (' +
            t +
            ')'
        )
        .join(', ') +
      '.',
    a.clearEquipSpells
      ? 'Clear weapon spells on copies. Retain original speed, class, binding, price and set membership.'
      : 'Retain original spells, speed, class, binding, price and set membership.',
    'Tier | Main ID | Off ID | Min | Max | v1 | v2 | v3 | v4',
    ...tiers.map((t) => [t.tier, t.main, t.off, ...t.damage, ...t.stats].join(' | '))
  ]
  const sql =
    notes.map((s) => '-- ' + s).join('\n') +
    '\n\nSTART TRANSACTION;\n' +
    statements.map(({ label, sql }) => (label ? '\n-- ' + label + '\n' : '') + sql + ';').join('\n') +
    "\n\nSET @of_finish = IF(@of_ok, 'COMMIT', 'ROLLBACK');\nPREPARE of_finish FROM @of_finish;\nEXECUTE of_finish;\nDEALLOCATE PREPARE of_finish;\nSELECT @of_finish AS outcome, IF(@of_ok,LAST_INSERT_ID(),NULL) AS new_spawn_guid;\n"
  return { sql, tiers, statements }
}
