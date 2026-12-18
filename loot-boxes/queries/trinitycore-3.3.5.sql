-- set: TrinityCore 3.3.5
--
-- Every statement the Loot Boxes plugin runs, by name. This is the plugin's default set, written
-- for TrinityCore 3.3.5's world database. For another server, copy this file in the same folder
-- (Settings → Plugin Query Sets → Make a Copy to Edit), change the SQL that differs and pick the
-- copy there: a statement left out of a set is taken from this one.
--
-- Each ? is filled in order by the plugin; {tokens} are filled by the plugin too (table and
-- column lists made from the table definitions in plugin.js).

-- name: item.select
SELECT * FROM item_template WHERE entry = ?;

-- name: item.exists
SELECT entry, name FROM item_template WHERE entry = ?;

-- name: item.delete
DELETE FROM item_template WHERE entry = ?;

-- name: loot.select
SELECT * FROM item_loot_template WHERE Entry = ? ORDER BY GroupId, Reference, Item;

-- name: loot.count
SELECT COUNT(*) AS n FROM item_loot_template WHERE Entry = ?;

-- name: loot.delete
DELETE FROM item_loot_template WHERE Entry = ?;

-- name: row.insert
INSERT INTO {table} ({columns}) VALUES ({placeholders});

-- name: row.update
UPDATE {table} SET {assignments} WHERE {conditions};

-- name: entry.next
SELECT GREATEST(
  (SELECT COALESCE(MAX(entry), 0) FROM item_template),
  (SELECT COALESCE(MAX(Entry), 0) FROM item_loot_template)
) + 1 AS next;

-- name: list.boxes
SELECT i.entry, i.name, i.Quality, (i.Flags & ?) <> 0 AS openable, i.maxMoneyLoot, COUNT(l.Item) AS n
FROM item_template i LEFT JOIN item_loot_template l ON l.Entry = i.entry
WHERE (i.Flags & ?) <> 0 OR l.Entry IS NOT NULL
GROUP BY i.entry ORDER BY i.entry;

-- name: usage.loot-tables
SELECT TABLE_NAME AS name FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE '%\_loot\_template';

-- name: usage.loot-table-count
SELECT COUNT(*) AS n FROM `{table}` WHERE Item = ? AND Reference = 0;

-- name: usage.vendor-count
SELECT COUNT(*) AS v FROM npc_vendor WHERE item = ?;

-- name: dbc.item-table
SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'item';

-- name: dbc.item-row
SELECT 1 FROM item WHERE id = ?;
