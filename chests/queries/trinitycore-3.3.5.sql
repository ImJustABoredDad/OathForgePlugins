-- set: TrinityCore 3.3.5
--
-- Every statement the Chests plugin runs, by name. This is the plugin's default set, written for
-- TrinityCore 3.3.5's world database. For another server, copy this file in the same folder
-- (Settings → Plugin Query Sets → Make a Copy to Edit), change the SQL that differs and pick the
-- copy there: a statement left out of a set is taken from this one.
--
-- Each ? is filled in order by the plugin; {tokens} are filled by the plugin too (table and
-- column lists made from the table definitions in plugin.js).

-- name: template.select
SELECT * FROM gameobject_template WHERE entry = ?;

-- name: template.exists
SELECT entry, name FROM gameobject_template WHERE entry = ?;

-- name: template.loot-entry
SELECT Data1 FROM gameobject_template WHERE entry = ?;

-- name: template.delete
DELETE FROM gameobject_template WHERE entry = ?;

-- name: template.loot-users
SELECT entry, name FROM gameobject_template
WHERE type IN (3, 25) AND Data1 = ? AND entry <> ? ORDER BY entry LIMIT 50;

-- name: addon.select
SELECT * FROM gameobject_template_addon WHERE entry = ?;

-- name: addon.delete
DELETE FROM gameobject_template_addon WHERE entry = ?;

-- name: loot.select
SELECT * FROM gameobject_loot_template WHERE Entry = ? ORDER BY GroupId, Reference, Item;

-- name: loot.count
SELECT COUNT(*) AS n FROM gameobject_loot_template WHERE Entry = ?;

-- name: loot.delete
DELETE FROM gameobject_loot_template WHERE Entry = ?;

-- name: quest-relation.delete
DELETE FROM {table} WHERE id = ?;

-- name: spawn.count
SELECT COUNT(*) AS n FROM gameobject WHERE id = ?;

-- name: spawn.delete-addons
DELETE ga FROM gameobject_addon ga JOIN gameobject g ON g.guid = ga.guid WHERE g.id = ?;

-- name: spawn.delete
DELETE FROM gameobject WHERE id = ?;

-- name: row.insert
INSERT INTO {table} ({columns}) VALUES ({placeholders});

-- name: row.update
UPDATE {table} SET {assignments} WHERE {conditions};

-- name: entry.next
SELECT GREATEST(
  (SELECT COALESCE(MAX(entry), 0) FROM gameobject_template),
  (SELECT COALESCE(MAX(Entry), 0) FROM gameobject_loot_template)
) + 1 AS next;

-- name: list.chests
SELECT g.entry, g.name, g.Data0 AS lockId, COALESCE(a.maxgold, 0) AS maxgold, COALESCE(l.n, 0) AS n
FROM gameobject_template g
LEFT JOIN gameobject_template_addon a ON a.entry = g.entry
LEFT JOIN (SELECT Entry, COUNT(*) AS n FROM gameobject_loot_template GROUP BY Entry) l
  ON l.Entry = g.Data1 AND g.Data1 > 0
WHERE g.type = ? ORDER BY g.entry;
