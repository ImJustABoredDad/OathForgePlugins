# AI Integration for Oath Forge

This optional plugin for Oath Forge 0.5.0 or later connects a local, stdio-capable MCP client to a running Oath Forge installation. It uses Oath Forge's services and active game version. The plugin includes its runtime dependencies. It needs no separate database login, network listener, AI account or model key.

## Install

1. Copy the entire `ai-integration` folder into the target application's Plugins folder. Keep its name. The plugin manifest must be directly inside that folder.
2. Enable **AI Integration** on the Plugins page. The Node permission lets the plugin open a local named pipe and publish a per-session connection file.
3. Open **AI Integration** in the sidebar. Check for **Ready** and **Read only**.
4. Use Node.js 22 or newer on the same machine. The MCP client launches `node` with the full path to the installed `server.cjs` as its only argument. Use an absolute path to node.exe if your client cannot find Node.
5. Copy the JSON or Codex TOML configuration shown on the plugin page into the client's MCP settings. Merge the server entry with existing servers. Reload the client's tools. Copy the configuration again after moving the plugin.
6. Ask the assistant to call `oathforge_status`. The result should show the active page and game version. Tool discovery alone works even while Oath Forge is closed.

For example, if the application is installed in `D:\OathForge`, the Codex entry would be

```toml
[mcp_servers.oathforge]
command = "node"
args = ["D:/OathForge/Plugins/ai-integration/server.cjs"]
```

## First requests

- "Find Beaststalker Armor, show me the set preview and list its item entries by slot."
- "Get creature 60000, list its references and check the saved position of spawn GUID 214010."
- "Show the current Set Maker weights and available stat types."
- "Propose a level 80 plate set called Winterguard using a free range of eight IDs. Wait for me to review it."

## Permissions and review

**Read only** is the default every time the plugin starts. It serves saved game data, the selected record or map spawn when the editor exposes the relevant panel, game schemas and rendered images. Unsaved form values are not available.

The switch points toward **Read Only Mode** or **Write Mode**. Write Mode starts in **Assisted**. Review each proposal and choose **Approve and save** or **Reject**. The queue holds ten proposals for up to 15 minutes each. Returning to Read Only cancels pending requests. A save already in progress can finish.

**Auto** lets every local client with access to the connection save immediately, including renumbering, vendor or loot replacement and spawn deletion. Resolve outstanding proposals before switching it on. Turn it off to return to Assisted. Only enable Auto with trusted local programs. Restarting the plugin resets both switches. MCP clients cannot set the mode, approve pending changes or submit arbitrary SQL. Clients may send tool results to their model provider.

Use `plan_change` with a proposal tool name and its exact arguments to preview changes in any mode. Check the returned status. Only `applied` confirms commit. A false `verified` means the save returned unexpected data. Inspect the saved values before retrying. Following a timeout check history and reload records first.

The plugin stores recent completed requests and review data locally in plugin storage, capped at 100 records with a target size of 3 MB. MCP history is scoped to the current database configuration. The local UI shows recent activity across configurations. `propose_undo` restores changed fields on supported single or bulk template edits, and removes spawns added by `propose_spawn` or `propose_scene`, after checking the saved values. Other writes have no automatic undo. Keep backups.

Oath Forge re-reads the source record before applying updates and clones. A changed source or changed database destination requires a fresh proposal. This is a preflight check, not a lock against concurrent writers. Avoid editing the same records in other windows or applications. Service calls do not run every renderer-only validation or third-party editor hook. Reopen any map or record already open elsewhere to refresh it. Restart the world server if necessary.

## Tools

| Tool | Purpose |
| --- | --- |
| oathforge_status | Current connection, game, mode, page and selection |
| search_records | Find items, creatures, game objects, quests, spells or NPC texts |
| get_record | Read a complete record or selected template columns |
| get_schema | Read template fields, labels, defaults and control options |
| next_entry | Suggest a free entry without reserving it |
| find_references | Run the editor's usage checks |
| get_vendor | Read a vendor's flags, listings, stock limits, extended costs and references |
| propose_vendor_stock | Add existing item IDs as unlimited gold listings and enable the vendor flag |
| plan_weapon_vendor | Return a reviewable SQL script for paired weapons, a vendor and placement, with no writes |
| propose_weapon_vendor | Apply the same batch in a single transaction |
| get_loot | Read a loot table entry |
| search_displays | Find client displays |
| get_display | Inspect one display |
| search_display_sets | Find sets and individual color variants |
| get_display_set | Get each piece's slot, item entry and display ID |
| preview_model | Render a set or item, creature or game object display as a PNG |
| search_maps | Find maps by name or ID |
| get_spawn | Read a saved spawn by GUID, including facing in degrees |
| get_set_options | List weights, stats, sockets, classes, qualities and bindings |
| propose_create | Create or clone an item, creature, game object or quest with a new name and ID |
| propose_update | Edit template columns, excluding keys and script fields |
| propose_gear_set | Create eight armor items through Set Maker with current weights |
| propose_spawn | Place one creature or game object using server coordinates and facing in degrees |
| proposal_status | Check the result of a proposal by ID |
| get_records | Load up to 100 templates by ID |
| filter_records | Combine comparisons, text searches and flag tests |
| get_item_tooltip, get_item_set | Resolve client spell text and gameplay set bonuses |
| display_users, get_item_sync_status | Inspect display usage and differences from imported client item data |
| find_spawns, ground_heights | Locate spawns by map, name, entry or radius and check terrain |
| find_vendors | Find vendors directly selling an item |
| propose_bulk_update | Apply shared changes and per-entry overrides in one transaction |
| propose_change_id | Renumber a template with editor migration checks |
| propose_edit_spawn, propose_delete_spawn | Update a spawn, add a new patrol to a stationary creature or remove a spawn |
| propose_vendor, propose_loot | Replace direct vendor stock or loot rows, or edit them in place with `merge` (add or update the listed rows) and `remove` (drop items by ID) |
| propose_extended_cost, list_extended_costs | Create or update a client Extended Cost row (honor, arena, up to five items) and list the existing ones |
| propose_item_set | Create or update an item set: name, up to 17 pieces, up to 8 bonuses. Pieces are assigned in item_template too |
| propose_batch | Run many propose_* operations in one call and one approval (see below) |
| propose_creature_details, propose_quest_details | Edit equipment, spells, movement, resistances, quest givers and addon fields |
| plan_change, list_proposals, propose_undo | Preview any proposal, inspect history and reverse supported edits |
| survey_area | Describe a place: zone, ground heights, level open spots, map scenery with sizes and saved spawns |
| view_world | Take a picture of the world with the draft and saved spawns, numbered labels and an optional grid or walkable-area overlay |
| draft_scene, draft_layout | Try out unsaved objects one by one, or as a ring, row or grid |
| check_scene | Find floating, buried, overlapping, hidden or unreachable objects in the draft |
| propose_scene | Save the whole draft in one transaction, reversible with propose_undo |
| list_extensions, read_extension | Discover and read opt-in datasets published by other plugins |

For example, call `plan_change` with this payload to preview a shared update with one exception.

```json
{"tool":"propose_bulk_update","args":{"kind":"item","entries":[10001,10002],"changes":{"maxcount":0,"delay":2600},"overrides":[{"entry":10002,"changes":{"delay":1500}}]}}
```

For bulk edits and template clones with overrides, use the built-in TrinityCore schema on MySQL 8.0.17+ with InnoDB. The plugin checks field definitions, uses parameterized values and verifies changes within the transaction. `propose_create` with both `copyFrom` and `changes` copies only the template row. Omit changes to use the editor's normal duplicate operation. Use `get_schema` with section to inspect related fields. Vendor and loot replacements require the entire desired list. Plan them first. Loot references cannot nest. The active editor camera and unsaved edits are unavailable through the plugin API.

Searches return every result. Give `limit` (and `offset`) only to page them; then use nextOffset until it is null. Some searches fetch a complete list from the app before filtering. Queries need the corresponding MySQL or client data configuration. Model previews require client assets and WebGL. A Set Viewer ID identifies a particular appearance. A display ID identifies a visual. A spawn GUID identifies one placement.

## Building scenes

1. `survey_area` describes the place and suggests level open spots.
2. `draft_layout` and `draft_scene` add, move and remove unsaved objects. They snap to the ground by default. Where there are several floors, the tool lists their heights and asks for a Z.
3. `view_world` returns a picture and a list matching each number to an object. Orange is the draft, blue is saved. Views are `orbit`, `overhead` (north up), `player` (eye level) and `camera`.
4. `check_scene` reports problems. Supply `from`, the place players arrive, to include sight, facing and walking routes.
5. `propose_scene` saves every object in one transaction. It takes the draft's `revision`, so only the layout that was viewed can be saved. In Assisted the review card shows the latest picture of it.

Steps 1 to 4 work in Read Only Mode and never write. There is one draft for all connected clients. It is kept in memory and lost when the plugin restarts. Facing 0 is north (+X) and 90 is west (+Y). Any phase mask works, including combinations such as 101.

Pictures are drawn off-screen, so the Editor's camera does not move. The first picture of a map can take 5 to 25 seconds, later ones less. The window can be covered or minimized. Heights, sight and walking checks need the server's maps, vmaps and mmaps. `check_scene` lists anything it skipped. Object sizes come from model vertices and are approximate.

Undoing new spawns checks that each is where it was placed and that nothing else, such as waypoints or scripts, depends on it.

## Paired weapon vendors

Use `plan_weapon_vendor` in read-only mode. It returns SQL text for review. Saving the text to a file is up to the client. For a direct write after approval, use `propose_weapon_vendor` instead. Do not run both against the same IDs. This generator targets the built-in TrinityCore 3.3.5 schema with MySQL 8 and InnoDB. Run reviewed SQL on a fresh connection to the intended world database. Stop and roll back if an error occurs.

Provide two dedicated main-hand and off-hand item entries, four stat types and values, base minimum and maximum damage, a tier count, percent increases, a starting item entry, a new vendor entry, names, and the GUID of a neighboring vendor spawn. The X offset is in server yards. Check that the destination is clear and at the same floor height. Each tier takes two consecutive IDs, main hand first. Every value compounds from the unrounded base and rounds once per tier. The final increase replaces the normal increase. The clearEquipSpells option clears all five spell slots. The set ID is retained. Optional oneHanded, unrestricted, free, nonUnique and atPrefixes switches control inventory type, class and race, prices, maxcount and unique-equipped flag, and repeated @ prefixes. mainDelay and offDelay accept milliseconds. Omitted overrides preserve source settings. The vendor uses the neighboring vendor's model, level, faction, scale and facing.

For existing vendors, `propose_vendor_stock` preserves existing listings and appends gold listings in request order. It rejects duplicate gold listings, missing items, included vendor lists and more than 150 total rows.

## Troubleshooting

Keep Oath Forge open. Check **Settings → AI Integration → Allow local MCP connections**. Use the installed server path from the plugin page and the same OS account for the app and client. The relay reads a random connection token from a per-installation file in `~/.oathforge-mcp`. Do not share these files. Restart the plugin if the host exited unexpectedly. The service uses a local Windows named pipe or Unix socket. It does not open an HTTP port.

## Publishing read-only data from another plugin

On `oathforge.mcp.discover`, emit `oathforge.mcp.advertise` with a unique source such as `my-plugin.catalog` and a short description. On `oathforge.mcp.read`, check the source and use the optional entry, limit and offset to select public data. Emit `oathforge.mcp.result` with the same id and source plus a JSON result within five seconds. Events are shared across windows. Never include secrets or perform mutations from these events.

## Development

The runtime is in the root of this folder. From `dev`, run `npm ci`, then `npm test` for an isolated MCP client and simulated Oath Forge services. Run `npm run build` to rebuild the bundled SDK, validator and notices. No package installation is needed for everyday use.

## Batches

`propose_batch` takes `ops`, a list of `{tool, args, each?}`. `each` is a list of objects merged onto `args` (and onto `args.changes`), one operation per object, so one template builds many rows: twenty items from a single operation. Operations run in order and may depend on each other (create a creature, stock it, spawn it). Each operation saves on its own; the first failure stops the batch and says which steps were saved. A batch holds at most 400 expanded operations. Assisted mode asks for one approval for the whole batch; Auto saves immediately. The editor lists reload once, shortly after the answer, instead of after every change. A batch has no single undo, so use `propose_undo` on the individual operations where it applies.
