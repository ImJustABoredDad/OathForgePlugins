// The AI client's view of the world: rendered images, an unsaved draft layout, placement checks and area surveys.
// Nothing here writes to the database except the commit closure of propose_scene, which plugin.js runs under the
// same Write Mode rules as every other proposal.
import { InputError, findSpawns, spawnUndo } from './actions.js'

const FOV = 54 // The world view's vertical field of view.
const TILE = 1600 / 3
const ZEROPOINT = 32 * TILE
const MAX_OBJECTS = 200
const RENDER_BUDGET = 26000 // The bridge gives up after 40 seconds.
const IDLE = 120000
const rad = (d) => (d * Math.PI) / 180
const turn = (d) => ((d % 360) + 360) % 360
const round = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n
const point = (p) => p.map((v) => round(v))
/**
 * Waits. A covered or minimized window has its own timers slowed to once a second or less, so the plugin's Node
 * script, which is never slowed, keeps time as well.
 */
const sleep = (c, ms) =>
  Promise.race([
    new Promise((r) => setTimeout(r, ms)),
    c.nodeScript.invoke('sleep', ms).catch(() => new Promise(() => {}))
  ])
const need = (v, message) => {
  if (!v) throw new InputError(message)
  return v
}
// Server (X north, Y west, Z up) and render coordinates (x = -Y, y = Z, z = -X).
const toRender = ([x, y, z]) => [-y, z, -x]
const toServer = (x, y, z) => [-z, -x, y]
const flat = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const towards = (from, to) => turn((Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI)
async function each(list, run, width = 16) {
  for (let i = 0; i < list.length; i += width) await Promise.all(list.slice(i, i + width).map(run))
}

const emptyDraft = () => ({ map: null, phaseMask: 1, objects: new Map() })
let draft = emptyDraft(),
  revision = 0,
  serial = 0,
  shown = null

export const draftStatus = () =>
  draft.objects.size ? { map: draft.map, objects: draft.objects.size, revision } : undefined

// ── Ground and templates ─────────────────────────────────────────────

/** The surface nearest to each point's Z (the top one for points without it), and every other surface there. */
async function ground(c, map, points) {
  if (!points.length) return []
  const samples = await c.services.serverData.heights(
    map,
    // From the sky down, so something stuck under a floor is measured against that floor.
    points.map((p) => [p[0], p[1], 3000]),
    6000
  )
  return points.map((p, i) => {
    const { surfaces = [], height = null, liquid = null } = samples[i] ?? {}
    const all = surfaces.length ? surfaces : height === null ? [] : [height]
    const z = !all.length
      ? null
      : p[2] === undefined
        ? Math.max(...all)
        : all.reduce((a, b) => (Math.abs(b - p[2]) < Math.abs(a - p[2]) ? b : a))
    return { z, surfaces: all, liquid }
  })
}
async function place(c, map, position, snap, warnings, label) {
  if (position[2] !== undefined && !snap) return position
  const [g] = await ground(c, map, [position])
  if (position[2] === undefined) {
    need(g.z !== null, label + ': no ground data here. Supply Z.')
    // Guessing would put things on roofs.
    const levels = [...new Set(g.surfaces.map((z) => round(z, 1)))]
    need(
      Math.max(...levels) - Math.min(...levels) < 1,
      label + ': there are several surfaces here, at Z ' + levels.join(', ') + '. Supply the Z you want.'
    )
    return point([position[0], position[1], g.z])
  }
  if (g.z === null) {
    warnings.push(label + ': no ground data, kept the supplied Z.')
    return position
  }
  if (Math.abs(g.z - position[2]) > 3)
    warnings.push(label + ': moved ' + round(g.z - position[2]) + ' yards vertically to reach the ground.')
  return point([position[0], position[1], g.z])
}
async function templates(c, objects) {
  const found = new Map()
  for (const { kind, entry } of objects) {
    const key = kind + entry
    if (found.has(key)) continue
    found.set(key, need(await c.services.world.spawnTemplate(kind, entry), 'No ' + kind + ' template ' + entry + '.'))
  }
  return (o) => found.get(o.kind + o.entry)
}
async function checkMap(c, id) {
  const maps = await c.services.world.maps()
  return need(Array.isArray(maps) && maps.find((m) => m.id === id), 'Map unavailable.')
}

// ── Draft ────────────────────────────────────────────────────────────

const facingOf = (a, position, fallback) =>
  round(a.faceTarget ? towards(position, a.faceTarget) : a.facing === undefined ? fallback : turn(a.facing))

async function edit(c, a) {
  // Work on a copy, so a refused request changes nothing.
  const next = a.clear ? emptyDraft() : { ...draft, objects: new Map(draft.objects) }
  if (a.map !== undefined) {
    need(!next.objects.size || next.map === a.map, 'The draft is on map ' + next.map + '. Set clear to start another.')
    await checkMap(c, a.map)
    next.map = a.map
  }
  if (a.phaseMask !== undefined) next.phaseMask = a.phaseMask
  const warnings = []
  for (const id of a.remove ?? []) need(next.objects.delete(id), 'No draft object ' + id + '.')
  for (const m of a.move ?? []) {
    const o = need(next.objects.get(m.id), 'No draft object ' + m.id + '.')
    need(!m.position || !m.offset, 'Use position or offset, not both.')
    let position = m.position ?? o.position.map((v, i) => v + (m.offset?.[i] ?? 0))
    // A vertical offset is a request to leave the ground.
    if (m.position || m.offset) position = await place(c, next.map, position, m.snap ?? !m.offset?.[2], warnings, m.id)
    next.objects.set(m.id, { ...o, position, facing: facingOf(m, position, o.facing) })
  }
  if (a.add?.length) {
    need(next.map !== null, 'Supply map.')
    need(next.objects.size + a.add.length <= MAX_OBJECTS, 'A draft holds up to ' + MAX_OBJECTS + ' objects.')
    const template = await templates(c, a.add)
    for (const n of a.add) {
      let id = n.id
      while (!id || (!n.id && next.objects.has(id))) id = 'd' + ++serial
      need(!next.objects.has(id), 'Draft object ' + id + ' already exists.')
      const { name, model } = template(n)
      if (!model) warnings.push(id + ': ' + name + ' has no model, so it will not be visible.')
      const position = await place(c, next.map, n.position, n.snap ?? true, warnings, id)
      const object = { id, kind: n.kind, entry: n.entry, name, position, facing: facingOf(n, position, 0) }
      for (const k of ['phaseMask', 'spawnMask', 'respawn']) if (n[k] !== undefined) object[k] = n[k]
      next.objects.set(id, object)
    }
  }
  draft = next
  if (['clear', 'map', 'phaseMask', 'remove', 'move', 'add'].some((k) => a[k] !== undefined)) revision++
  return {
    map: draft.map,
    phaseMask: draft.phaseMask,
    revision,
    count: draft.objects.size,
    saved: false,
    objects: [...draft.objects.values()],
    ...(warnings.length ? { warnings } : {})
  }
}

function layout(a) {
  const items = a.items.flatMap(({ count = 1, id, ...item }) =>
    Array.from({ length: count }, (_, i) => ({ ...item, ...(id ? { id: count > 1 ? id + '-' + (i + 1) : id } : {}) }))
  )
  need(items.length <= MAX_OBJECTS, 'A draft holds up to ' + MAX_OBJECTS + ' objects.')
  need(a.shape !== 'ring' || a.radius, 'A ring needs a radius.')
  const [cx, cy, cz] = a.center,
    n = items.length,
    spacing = a.spacing ?? 4,
    direction = a.direction ?? 0
  const at = (i) => {
    if (a.shape === 'ring') {
      // A full circle starts at direction. A partial one is centered on it.
      const sweep = a.sweep ?? 360
      const angle = rad(
        sweep === 360 ? direction + (360 / n) * i : direction + (n > 1 ? (sweep / (n - 1)) * i - sweep / 2 : 0)
      )
      return [cx + a.radius * Math.cos(angle), cy + a.radius * Math.sin(angle)]
    }
    const columns = a.shape === 'row' ? n : Math.min(n, a.columns ?? Math.ceil(Math.sqrt(n))),
      rows = Math.ceil(n / columns),
      u = ((i % columns) - (columns - 1) / 2) * spacing,
      v = (Math.floor(i / columns) - (rows - 1) / 2) * spacing,
      d = rad(direction)
    return [cx + u * Math.cos(d) - v * Math.sin(d), cy + u * Math.sin(d) + v * Math.cos(d)]
  }
  return items.map((item, i) => {
    const p = at(i)
    const facing = a.faceTarget
      ? towards(p, a.faceTarget)
      : a.face === 'center'
        ? towards(p, a.center)
        : a.face === 'away'
          ? towards(a.center, p)
          : (a.facing ?? 0)
    return { ...item, position: cz === undefined ? p : [...p, cz], facing, snap: a.snap ?? true }
  })
}

// ── Rendering ────────────────────────────────────────────────────────

let stage = null
export function disposeView() {
  if (!stage) return
  clearTimeout(stage.timer)
  stage.running = false
  stage.view.dispose()
  stage.view.el.remove()
  stage = null
}
/** One off-screen world view, kept for a couple of minutes so the next picture is quick. */
function openStage(c) {
  if (stage) {
    clearTimeout(stage.timer)
    return stage
  }
  const view = c.ui.createWorldView()
  const s = (stage = { view, map: null, status: null, frames: 0, last: 0, running: true, timer: 0 })
  Object.assign(view.el.style, { position: 'fixed', left: '-5000px', top: '0', pointerEvents: 'none' })
  view.onStatus = (status) => (s.status = status)
  document.body.append(view.el)
  const tick = () => {
    if (!s.running) return
    s.frames++
    s.last = performance.now()
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return s
}
/** A covered or minimized window gets almost no animation frames, so the view is stepped by hand then. */
const stalled = (s) => performance.now() - s.last > 150
function pump(s) {
  if (stalled(s) && typeof s.view.frame === 'function') s.view.frame(performance.now())
}
async function settle(c, s, deadline) {
  const started = performance.now(),
    first = s.frames
  let calm = null
  s.status = null
  while (performance.now() < deadline) {
    await sleep(c, stalled(s) ? 15 : 60)
    pump(s)
    const t = s.status
    need(
      t || s.frames > first + 3 || performance.now() - started < 3000,
      'Oath Forge is not drawing because its window is hidden. Bring it to the front and retry.'
    )
    const ready = t && !t.loading && !t.objectsLoading && t.tilesLoaded >= t.tilesWanted
    // Status comes a few times a second, so wait for several in a row that say everything is in.
    if (!ready) calm = null
    else if (performance.now() - (calm ??= performance.now()) > 700) return true
  }
  return false
}

/** A spawn's render matrix: upright, turned by its facing. */
function matrixOf([x, y, z], facing, scale) {
  const C = Math.cos(rad(facing)) * scale,
    S = Math.sin(rad(facing)) * scale
  return [-S, 0, -C, 0, -C, 0, S, 0, 0, scale, 0, 0, -y, z, -x, 1]
}
/** Server position to pixel, or null behind the camera. */
function projector(camera, width, height) {
  const eye = [camera.position.x, camera.position.y, camera.position.z],
    yaw = rad(camera.yaw),
    pitch = rad(camera.pitch)
  const f = [Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)],
    r = [-Math.cos(yaw), 0, Math.sin(yaw)],
    u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]],
    focal = height / 2 / Math.tan(rad(FOV / 2))
  return (p) => {
    const d = toRender(p).map((v, i) => v - eye[i]),
      dot = (a) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2],
      depth = dot(f)
    if (depth < 0.5) return null
    return [width / 2 + (dot(r) / depth) * focal, height / 2 - (dot(u) / depth) * focal, depth]
  }
}
function cameraFor(a, target, ghosts) {
  const extent = ghosts.reduce((m, o) => Math.max(m, flat(o.position, target)), 0)
  if (a.view === 'player') {
    const eye = [target[0], target[1], target[2] + 2],
      tilt = rad(a.elevation ?? 0),
      d = rad(a.facing ?? 0)
    return {
      eye,
      look: [eye[0] + Math.cos(d) * Math.cos(tilt), eye[1] + Math.sin(d) * Math.cos(tilt), eye[2] + Math.sin(tilt)]
    }
  }
  if (a.view === 'camera') return { eye: need(a.camera, 'Supply camera for this view.'), look: target }
  if (a.view === 'overhead') {
    const span = a.distance ?? Math.min(200, Math.max(24, extent * 2 + 10))
    return { eye: [target[0], target[1], target[2] + span / 2 / Math.tan(rad(FOV / 2))], look: target, overhead: true }
  }
  const distance = a.distance ?? Math.min(150, Math.max(18, extent * 1.7)),
    elevation = rad(a.elevation ?? 25),
    from = rad(a.facing ?? 180)
  return {
    eye: [
      target[0] + Math.cos(from) * Math.cos(elevation) * distance,
      target[1] + Math.sin(from) * Math.cos(elevation) * distance,
      target[2] + Math.sin(elevation) * distance
    ],
    look: [target[0], target[1], target[2] + 1]
  }
}
/** Brings the camera in front of a wall or ceiling between it and the target, as the game's own camera does. */
async function unblock(c, map, view, shot, warnings) {
  if (view === 'player') return
  const { eye, look } = shot,
    start = [look[0], look[1], look[2] + (shot.overhead ? 1 : 0)]
  const hit = await c.services.serverData.raycast(map, start, eye).catch(() => null)
  if (hit === null) return
  if (view === 'camera') return warnings.push('A building stands between the camera and the target.')
  const length = Math.hypot(...eye.map((v, i) => v - start[i])),
    kept = Math.max(hit * length - 0.5, 1.5)
  shot.eye = eye.map((v, i) => start[i] + ((v - start[i]) * kept) / length)
  warnings.push(
    'Camera moved in to ' +
      round(kept, 1) +
      ' yards from the target, because a building was in the way. Another facing or elevation may show more.'
  )
}
function aim(view, { eye, look, overhead }) {
  view.goTo(...eye)
  const from = toRender(eye),
    d = toRender(look).map((v, i) => v - from[i]),
    length = Math.hypot(...d) || 1
  // Set directly: the camera's own controls stop at 80 degrees, short of straight down. Overhead keeps north up.
  view.camera.yaw = overhead ? 180 : (Math.atan2(d[0], d[2]) * 180) / Math.PI
  view.camera.pitch = overhead ? 89.9 : Math.max(-89.9, Math.min(89.9, (-Math.asin(d[1] / length) * 180) / Math.PI))
}

async function gridOn(c, map, target, step) {
  const count = 12,
    x0 = Math.round((target[0] - (count * step) / 2) / step) * step,
    y0 = Math.round((target[1] - (count * step) / 2) / step) * step,
    points = []
  for (let i = 0; i <= count; i++)
    for (let j = 0; j <= count; j++) points.push([x0 + i * step, y0 + j * step, target[2]])
  // Without server height files the grid is drawn flat.
  const found = await ground(c, map, points).catch(() => [])
  const node = (i, j) => {
    const k = i * (count + 1) + j,
      z = found[k]?.z ?? target[2]
    return [points[k][0], points[k][1], (Math.abs(z - target[2]) > 12 ? target[2] : z) + 0.1]
  }
  return { node, count, step }
}
function annotate(g, width, height, project, marks, grid, overhead) {
  const write = (text, x, y) => {
    g.lineWidth = 3
    g.strokeStyle = '#000'
    g.strokeText(text, x, y)
    g.fillStyle = '#fff'
    g.fillText(text, x, y)
  }
  g.textAlign = 'center'
  if (grid) {
    const line = (a, b) => {
      const p = project(a),
        q = project(b)
      if (!p || !q) return
      g.beginPath()
      g.moveTo(p[0], p[1])
      g.lineTo(q[0], q[1])
      g.stroke()
    }
    g.lineWidth = 1
    g.strokeStyle = 'rgba(255,255,255,.45)'
    for (let i = 0; i <= grid.count; i++)
      for (let j = 0; j <= grid.count; j++) {
        if (i < grid.count) line(grid.node(i, j), grid.node(i + 1, j))
        if (j < grid.count) line(grid.node(i, j), grid.node(i, j + 1))
      }
    g.font = '12px sans-serif'
    // Each line is named at its first end that is in the picture.
    const inside = (p) => p && p[0] > 20 && p[1] > 14 && p[0] < width - 20 && p[1] < height - 8
    for (let i = 0; i <= grid.count; i += 2)
      for (const [text, at] of [
        ['X ' + round(grid.node(i, 0)[0]), (k) => grid.node(i, grid.count - k)],
        ['Y ' + round(grid.node(0, i)[1]), (k) => grid.node(k, i)]
      ])
        for (let k = 0; k <= grid.count; k++) {
          const p = project(at(k))
          if (!inside(p)) continue
          write(text, p[0], p[1])
          break
        }
  }
  g.font = 'bold 13px sans-serif'
  for (const m of marks) {
    const [x, y] = m.pixel
    g.strokeStyle = g.fillStyle = m.draft ? '#ff9d2e' : '#7cc7ff'
    if (overhead) {
      // A tick toward the facing. North (+X) is up and west (+Y) is left.
      const d = rad(m.facing)
      g.lineWidth = 3
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x - Math.sin(d) * 20, y - Math.cos(d) * 20)
      g.stroke()
    }
    g.beginPath()
    g.arc(x, y, 10, 0, 7)
    g.fill()
    g.fillStyle = '#000'
    g.fillText(m.label, x, y + 4.5)
  }
  if (overhead) {
    g.font = 'bold 16px sans-serif'
    write('N ↑', width - 30, 26)
  }
}
/** Renders now and copies the result: a WebGL drawing buffer is only valid in the task that drew it. */
function capture(view, copy) {
  view.setOptions({})
  if (typeof view.frame === 'function') {
    view.frame(performance.now())
    return copy()
  }
  return new Promise((resolve, reject) => {
    setTimeout(
      () => reject(new InputError('Oath Forge is not drawing. Bring its window to the front and retry.')),
      3000
    )
    requestAnimationFrame(() => resolve(copy()))
  })
}

async function viewWorld(c, a) {
  const deadline = performance.now() + RENDER_BUDGET
  const map = a.map ?? draft.map
  need(map !== null, 'Supply map and target, or build a draft first.')
  const ghosts = a.draft !== false && draft.map === map ? [...draft.objects.values()] : []
  const warnings = []
  let target = a.target
  if (!target) {
    need(ghosts.length, 'Supply a target position.')
    target = [0, 1, 2].map((i) => ghosts.reduce((s, o) => s + o.position[i], 0) / ghosts.length)
  } else if (target[2] === undefined) target = await place(c, map, target, true, warnings, 'target')
  const template = await templates(c, ghosts)
  const phaseMask = a.phaseMask ?? (ghosts.length ? draft.phaseMask : 1)
  const width = a.width ?? 1200,
    height = a.height ?? 800
  const shot = cameraFor(a, target, ghosts)
  await unblock(c, map, a.view, shot, warnings)
  const s = openStage(c),
    { view } = s
  try {
    Object.assign(view.el.style, { width: width + 'px', height: height + 'px' })
    // Normally done by a resize observer, which also sleeps while the window is minimized.
    view.fitSize?.()
    view.setOptions({
      viewDistance: a.viewDistance ?? 500,
      phaseMask,
      timeOfDay: a.timeOfDay ?? 720,
      showCreatures: true,
      showObjects: true,
      showModels: true,
      showWmos: true,
      showNames: false,
      showPaths: false,
      showNavmesh: !!a.navmesh,
      fog: false
    })
    if (s.map !== map) {
      const info = await c.services.world.map(map)
      need(info && !('unavailable' in info), 'Map unavailable. Check client files.')
      const loaded = new Promise((resolve) => (view.onObjects = resolve))
      view.openMap(info, [...toRender(shot.eye), 0, 0])
      s.map = map
      await Promise.race([loaded, sleep(c, 12000)])
      view.onObjects = null
    } else await view.reloadObjects()
    aim(view, shot)
    // Draft objects get negative GUIDs, which the database never uses. They exist only in this off-screen view.
    const own = new Map()
    ghosts.forEach((o, i) => {
      const t = template(o)
      own.set(-1 - i, o)
      view.addObject({
        kind: o.kind,
        guid: -1 - i,
        entry: o.entry,
        name: t.name,
        subname: t.subname,
        reaction: t.reaction,
        model: t.model,
        wmo: t.wmo,
        matrix: matrixOf(o.position, o.facing, t.scale),
        path: 0,
        movement: 0,
        wander: 0,
        startPoint: 0,
        walkSpeed: 2.5,
        runSpeed: 7,
        phaseMask: o.phaseMask ?? draft.phaseMask
      })
    })
    const complete = await settle(c, s, deadline)
    if (!complete) warnings.push('Some scenery was still loading. Call again for the finished picture.')
    const grid = a.grid ? await gridOn(c, map, target, a.gridSize ?? 5) : null

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const g = canvas.getContext('2d')
    await capture(view, () => g.drawImage(view.el.querySelector('canvas'), 0, 0, width, height))
    if (ghosts.length) shown = { revision, url: canvas.toDataURL('image/jpeg', 0.8) }

    const project = projector(view.camera, width, height)
    let marks = []
    for (const o of view.placed instanceof Map ? view.placed.values() : view.objects) {
      if (!(o.phaseMask & phaseMask)) continue
      const mine = own.get(o.guid),
        position = toServer(o.matrix[12], o.matrix[13], o.matrix[14])
      if (!mine && flat(position, target) > 120) continue
      const p = project([position[0], position[1], position[2] + (shot.overhead ? 0 : 1)])
      if (!p || p[0] < 0 || p[1] < 0 || p[0] > width || p[1] > height) continue
      marks.push({
        draft: !!mine,
        id: mine?.id,
        guid: mine ? undefined : o.guid,
        kind: o.kind,
        entry: o.entry,
        name: o.name,
        position: point(position),
        // The matrix's first column is the direction the model faces.
        facing: round(turn((Math.atan2(-o.matrix[0], -o.matrix[2]) * 180) / Math.PI), 1),
        phaseMask: o.phaseMask,
        patrols: !mine && (o.path || o.movement) ? true : undefined,
        pixel: [Math.round(p[0]), Math.round(p[1])],
        depth: p[2]
      })
    }
    marks.sort((x, y) => y.draft - x.draft || x.depth - y.depth)
    // Saved spawns behind a building would be labels on a wall. Draft objects stay listed, marked as hidden.
    marks.length = Math.min(marks.length, 500)
    await each(marks, async (m) => {
      const [x, y, z] = m.position
      const clear = await c.services.serverData.lineOfSight(map, shot.eye, [x, y, z + 1.5]).catch(() => true)
      if (!clear) m.hidden = true
    })
    marks = marks.filter((m) => m.draft || !m.hidden)
    const total = marks.length
    marks = marks.slice(0, 60).map(({ depth, ...m }, i) => ({ label: i + 1, ...m }))
    annotate(g, width, height, project, a.labels === false ? [] : marks, grid, shot.overhead)
    return {
      image: canvas.toDataURL('image/jpeg', 0.86).split(',')[1],
      info: {
        map,
        area: s.status?.area || undefined,
        target: point(target),
        camera: point(shot.eye),
        phaseMask,
        complete,
        draftRevision: ghosts.length ? revision : undefined,
        gridYards: grid?.step,
        warnings: warnings.length ? warnings : undefined,
        note: 'Objects in frame. draft true means not saved. hidden true means a building is in the way.',
        omitted: total - marks.length || undefined,
        objects: marks
      }
    }
  } catch (e) {
    disposeView()
    throw e
  } finally {
    if (stage) stage.timer = setTimeout(disposeView, IDLE)
  }
}

// ── Sizes ────────────────────────────────────────────────────────────

const sizes = new Map()
/** Unscaled extents from a model's vertices. The client's stored bounds cover every animation and are far too large. */
async function sizeOf(c, path, wmo) {
  const key = path + (wmo ? ':wmo' : '')
  if (sizes.has(key)) return sizes.get(key)
  const { positions } = wmo ? (await c.services.world.wmo(path)).model : await c.services.world.model({ path })
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], positions[i])
    max[i % 3] = Math.max(max[i % 3], positions[i])
  }
  // What stands in a player's way: the lowest two yards, so a lamp's shade doesn't count. The outermost few
  // vertices are left out, because lights carry wide flat glows.
  const low = [[], []]
  for (let i = 0; i < positions.length; i += 3) {
    if (positions[i + 2] > min[2] + 2.2) continue
    low[0].push(positions[i])
    low[1].push(positions[i + 1])
  }
  const trim = Math.floor(low[0].length * 0.12),
    [bx, by] = low.map((list) => Float32Array.from(list).sort()),
    base = [bx[trim], by[trim], bx.at(-1 - trim), by.at(-1 - trim)]
  if (sizes.size > 400) sizes.clear()
  const size = positions.length ? { min, max, base } : null
  sizes.set(key, size)
  return size
}
/**
 * A spawn as an upright turned box. Creature models are stored with arms, cloaks and wings spread, so a creature
 * gets a body-sized box around where it stands.
 */
async function boxOf(c, o, t) {
  // An unreadable client model is treated as a point.
  const size = t.model ? await sizeOf(c, t.model.path, t.wmo).catch(() => null) : null
  const k = t.scale || 1,
    [x, y, z] = o.position,
    angle = rad(o.facing),
    creature = o.kind === 'creature'
  let b = [-0.3, -0.3, 0.3, 0.3]
  if (size && creature) {
    const body = Math.max(0.35, Math.min(size.max[0] - size.min[0], size.max[1] - size.min[1]) * 0.3)
    b = [-body, -body, body, body]
  } else if (size) b = size.base
  b = b.map((v) => v * k)
  const ox = (b[0] + b[2]) / 2,
    oy = (b[1] + b[3]) / 2
  return {
    center: [x + ox * Math.cos(angle) - oy * Math.sin(angle), y + ox * Math.sin(angle) + oy * Math.cos(angle)],
    half: [(b[2] - b[0]) / 2, (b[3] - b[1]) / 2],
    angle,
    bottom: z + (creature || !size ? 0 : size.min[2] * k),
    top: z + (size ? size.max[2] * k : 2),
    known: !!size
  }
}
/** A box's reach from its center along a direction. */
const reach = (b, d) => b.half[0] * Math.abs(Math.cos(d - b.angle)) + b.half[1] * Math.abs(Math.sin(d - b.angle))
/** How far two turned rectangles overlap, 0 when apart (separating axes). */
function overlap(a, b) {
  let least = Infinity
  for (const d of [a.angle, a.angle + Math.PI / 2, b.angle, b.angle + Math.PI / 2]) {
    const gap = Math.abs((b.center[0] - a.center[0]) * Math.cos(d) + (b.center[1] - a.center[1]) * Math.sin(d))
    least = Math.min(least, reach(a, d) + reach(b, d) - gap)
    if (least <= 0) return 0
  }
  return least
}

// ── Checks ───────────────────────────────────────────────────────────

async function checkScene(c, a) {
  need(draft.objects.size, 'The draft is empty.')
  const { map } = draft,
    objects = [...draft.objects.values()],
    server = c.services.serverData,
    has = await server.status(map),
    findings = [],
    skipped = [],
    boxes = new Map()
  const report = (severity, type, id, message) => findings.push({ severity, type, id, message })
  const template = await templates(c, objects)
  await each(objects, async (o) => boxes.set(o.id, await boxOf(c, o, template(o))))
  // Flat things such as rugs and runes are meant to be stood on.
  const solid = (b) => b.known && b.top - b.bottom > 0.6

  // Standing on something, and evenly.
  if (has.maps || has.vmaps) {
    const points = objects.flatMap((o) => {
      const b = boxes.get(o.id),
        C = Math.cos(b.angle),
        S = Math.sin(b.angle)
      const corners = [
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1]
      ].map(([u, v]) => [
        b.center[0] + u * b.half[0] * C - v * b.half[1] * S,
        b.center[1] + u * b.half[0] * S + v * b.half[1] * C,
        o.position[2]
      ])
      return [o.position, ...corners]
    })
    const samples = await ground(c, map, points)
    objects.forEach((o, i) => {
      const [at, ...corners] = samples.slice(i * 5, i * 5 + 5),
        b = boxes.get(o.id)
      if (at.z === null) return report('warning', 'no-ground', o.id, 'No ground data under it.')
      const above = (o.kind === 'creature' ? o.position[2] : b.bottom) - at.z,
        where = ' Ground is at Z ' + round(at.z) + '.'
      if (above > 0.35) report('warning', 'floating', o.id, round(above) + ' yards above the ground.' + where)
      else if (o.kind === 'creature' ? above < -0.35 : b.top < at.z)
        report('error', 'buried', o.id, 'Below the ground.' + where)
      const zs = [at, ...corners].map((r) => r.z).filter((z) => z !== null),
        uneven = Math.max(...zs) - Math.min(...zs)
      if (uneven > 0.8)
        report('warning', 'uneven-ground', o.id, 'Ground varies by ' + round(uneven) + ' yards under its footprint.')
      if (at.liquid && at.liquid.level > o.position[2] + 0.5)
        report('warning', 'in-liquid', o.id, round(at.liquid.level - o.position[2]) + ' yards deep in liquid.')
    })
  } else skipped.push('Ground: no server maps for this map.')

  // Standing in each other, or in saved spawns sharing a phase.
  const all = objects.map((o) => ({
    id: o.id,
    phase: o.phaseMask ?? draft.phaseMask,
    box: boxes.get(o.id),
    draft: true
  }))
  if (!c.versions.current()) {
    const center = [0, 1, 2].map((i) => objects.reduce((s, o) => s + o.position[i], 0) / objects.length),
      radius = objects.reduce((m, o) => Math.max(m, Math.hypot(...o.position.map((v, i) => v - center[i]))), 0) + 15
    for (const kind of ['creature', 'gameobject']) {
      const near = await findSpawns(c, { kind, map, position: center, radius, limit: 100 })
      if (near.nextOffset !== null)
        skipped.push('Overlap: only the nearest 100 saved ' + kind + ' spawns were compared.')
      await each(near.results, async (r) => {
        const t = await c.services.world.spawnTemplate(kind, r.entry)
        if (!t) return
        const box = await boxOf(c, { kind, position: [r.x, r.y, r.z], facing: r.facing }, t)
        all.push({ id: 'saved ' + kind + ' ' + r.guid + ' (' + r.name + ')', phase: r.phaseMask, box })
      })
    }
  } else skipped.push('Overlap with saved spawns: needs the built-in TrinityCore schema.')
  const bodies = all.filter((o) => solid(o.box))
  bodies.forEach((p, i) => {
    if (!p.draft) return
    for (const q of bodies.slice(i + 1)) {
      if (!(p.phase & q.phase) || p.box.top < q.box.bottom || q.box.top < p.box.bottom) continue
      const depth = overlap(p.box, q.box)
      if (depth > 0.15) report('warning', 'overlap', p.id, 'Overlaps ' + q.id + ' by ' + round(depth) + ' yards.')
    }
  })

  // Standing in map scenery.
  if (has.vmaps)
    await each(objects, async (o) => {
      const b = boxes.get(o.id),
        z = o.position[2] + 1,
        hits = []
      if (!solid(b) || b.top < z) return
      for (let angle = 0; angle < 360; angle += 45) {
        const d = rad(angle),
          r = reach(b, d),
          edge = [b.center[0] + r * Math.cos(d), b.center[1] + r * Math.sin(d), z]
        const hit = r < 0.1 ? null : await server.raycast(map, [...b.center, z], edge)
        if (hit !== null && hit < 0.9) hits.push(angle)
      }
      if (hits.length)
        report('warning', 'in-scenery', o.id, 'Touches map scenery toward ' + hits.join(', ') + ' degrees.')
    })
  else skipped.push('Map scenery and sight lines: no vmaps for this map.')

  // Seen, facing and reached from where players arrive.
  if (a.from) {
    const from = await place(c, map, a.from, true, [], 'from'),
      eye = [from[0], from[1], from[2] + 2]
    if (!has.mmaps) skipped.push('Walking routes: no mmaps for this map.')
    await each(
      objects.filter((o) => solid(boxes.get(o.id))),
      async (o) => {
        const [x, y, z] = o.position,
          height = boxes.get(o.id).top - z
        if (has.vmaps && !(await server.lineOfSight(map, eye, [x, y, z + Math.min(1.8, height * 0.8)])))
          report('warning', 'hidden', o.id, 'Map scenery blocks the view from the starting point.')
        if (o.kind !== 'creature') return
        const away = Math.abs(((o.facing - towards(o.position, from) + 540) % 360) - 180)
        if (away > 100 && flat(o.position, from) > 1)
          report('info', 'facing-away', o.id, 'Turned ' + Math.round(away) + ' degrees away from the starting point.')
        if (!has.mmaps) return
        const path = await server.path(map, from, o.position, 'walk', 0),
          end = path.points.at(-1)
        // Talking works from a few yards away.
        if (!path.found || !end || Math.hypot(...end.map((v, i) => v - o.position[i])) > 4)
          report('error', 'unreachable', o.id, 'No walking route from the starting point.')
      }
    )
  } else skipped.push('Sight, facing and walking routes: supply from, where players arrive.')
  const order = { error: 0, warning: 1, info: 2 }
  findings.sort((x, y) => order[x.severity] - order[y.severity])
  return {
    revision,
    checked: objects.length,
    ok: !findings.some((f) => f.severity !== 'info'),
    findings,
    skipped,
    note: 'Walking routes follow the server navigation mesh, which ignores spawned objects.'
  }
}

// ── Survey ───────────────────────────────────────────────────────────

const baseName = (path) =>
  path
    .split(/[\\/]/)
    .pop()
    .replace(/\.\w+$/, '')
/** Column-major 4x4 product a * b, with b read from an offset. */
function multiply(a, b, at) {
  const m = new Array(16).fill(0)
  for (let col = 0; col < 4; col++)
    for (let row = 0; row < 4; row++)
      for (let k = 0; k < 4; k++) m[col * 4 + row] += a[k * 4 + row] * b[at + col * 4 + k]
  return m
}
async function survey(c, a) {
  const { world } = c.services,
    { map, radius = 40 } = a,
    info = await world.map(map)
  need(info && !('unavailable' in info), 'Map unavailable. Check client files.')
  const warnings = [],
    center = a.position[2] === undefined ? await place(c, map, a.position, true, warnings, 'position') : a.position
  const [rx, , rz] = toRender(center),
    tileOf = (v) => Math.floor((v + ZEROPOINT) / TILE),
    scenery = [],
    buildings = new Map(),
    seen = new Set()
  let area
  const model = (path, m, i, partOf) => {
    const position = toServer(m[i + 12], m[i + 13], m[i + 14]),
      distance = flat(position, center)
    if (!path || distance > radius) return
    const scale = round(Math.hypot(m[i], m[i + 1], m[i + 2]))
    scenery.push({
      type: 'model',
      name: baseName(path),
      path,
      position: point(position),
      distance: round(distance, 1),
      scale,
      partOf
    })
  }
  if (info.wmo) buildings.set(info.wmo.uniqueId, info.wmo)
  for (let x = tileOf(rx - radius); x <= tileOf(rx + radius); x++)
    for (let y = tileOf(rz - radius); y <= tileOf(rz + radius); y++) {
      if (x < 0 || y < 0 || x > 63 || y > 63 || !info.tiles[y * 64 + x]) continue
      const tile = await world.tile(map, x, y)
      if (!tile) continue
      if (x === tileOf(rx) && y === tileOf(rz)) {
        const chunk = (v, origin) => Math.min(15, Math.max(0, Math.floor((v - origin) / (TILE / 16))))
        area = info.areas[tile.areaIds[chunk(rz, tile.origin[2]) * 16 + chunk(rx, tile.origin[0])]]
      }
      const { paths, models, matrices, ids } = tile.doodads
      for (let i = 0; i < models.length; i++) {
        // A model on a tile edge is listed by both tiles.
        if (seen.has(ids[i])) continue
        seen.add(ids[i])
        model(paths[models[i]], matrices, i * 16)
      }
      for (const w of tile.wmos) buildings.set(w.uniqueId, w)
    }
  let opened = 0
  for (const w of buildings.values()) {
    const distance = Math.hypot(Math.max(w.min[0] - rx, 0, rx - w.max[0]), Math.max(w.min[2] - rz, 0, rz - w.max[2]))
    if (distance > radius) continue
    const name = baseName(w.path)
    scenery.push({
      type: 'building',
      name,
      path: w.path,
      position: point(toServer(w.matrix[12], w.matrix[13], w.matrix[14])),
      distance: round(distance, 1),
      bounds: { x: point([-w.max[2], -w.min[2]]), y: point([-w.max[0], -w.min[0]]), z: point([w.min[1], w.max[1]]) }
    })
    if (++opened > 4) continue
    const { doodads, doodadSets } = await world.wmo(w.path)
    for (const n of new Set([0, w.doodadSet])) {
      const { start = 0, count = 0 } = doodadSets[n] ?? {}
      for (let i = start; i < Math.min(start + count, doodads.models.length); i++)
        model(doodads.paths[doodads.models[i]], multiply(w.matrix, doodads.matrices, i * 16), 0, name)
    }
  }
  if (opened > 4) warnings.push('Only the first 4 buildings were searched for furnishings.')
  scenery.sort((x, y) => x.distance - y.distance)
  const measured = new Map()
  for (const s of scenery) {
    if (s.type !== 'model') continue
    if (!measured.has(s.path)) {
      if (measured.size >= 80) continue
      measured.set(s.path, await sizeOf(c, s.path, false).catch(() => null))
    }
    const size = measured.get(s.path)
    if (size) s.size = [0, 1, 2].map((i) => round((size.max[i] - size.min[i]) * s.scale, 1))
  }

  // Ground on a grid, then the widest level spots with nothing standing on them.
  const step = Math.max(2, Math.ceil(radius / 14)),
    n = Math.floor(radius / step),
    points = []
  for (let i = -n; i <= n; i++)
    for (let j = -n; j <= n; j++)
      if (Math.hypot(i, j) * step <= radius) points.push([center[0] + i * step, center[1] + j * step, center[2]])
  const samples = await ground(c, map, points).catch(() => [])
  const spots = points.map((p, i) => ({ p, z: samples[i]?.z ?? null })).filter((r) => r.z !== null)
  let summary = null
  const open = []
  if (spots.length) {
    const zs = spots.map((r) => r.z)
    summary = {
      lowest: round(Math.min(...zs)),
      highest: round(Math.max(...zs)),
      atCenter: round(spots.reduce((x, y) => (flat(y.p, center) < flat(x.p, center) ? y : x)).z),
      liquid: samples.some((r) => r.liquid && r.z !== null && r.liquid.level > r.z) || undefined
    }
    // Scenery far above or below, such as an arch, does not take up floor space.
    const blocks = scenery.filter((s) => s.type === 'model' && (!s.size || s.size[2] > 0.6))
    const free = spots
      .map(({ p, z }) => {
        let room = radius - flat(p, center)
        for (const q of spots) if (Math.abs(q.z - z) > 0.6) room = Math.min(room, flat(q.p, p) - step / 2)
        for (const b of blocks)
          if (Math.abs(b.position[2] - z) < 8)
            room = Math.min(room, flat(b.position, p) - (b.size ? Math.min(15, Math.max(b.size[0], b.size[1]) / 2) : 1))
        return { position: point([p[0], p[1], z]), radius: round(room, 1) }
      })
      .sort((x, y) => y.radius - x.radius)
    for (const f of free) {
      if (open.length >= 4 || f.radius < 3) break
      if (open.every((o) => flat(o.position, f.position) > Math.max(o.radius, f.radius))) open.push(f)
    }
  } else warnings.push('No server height data here.')
  const spawns = {}
  if (!c.versions.current())
    for (const kind of ['creature', 'gameobject'])
      spawns[kind] = await findSpawns(c, { kind, map, position: center, radius, limit: 30 })
  const offset = a.offset ?? 0,
    end = offset + (a.limit ?? 30)
  return {
    map,
    area,
    center: point(center),
    radius,
    ground: summary,
    openSpots: open,
    scenery: {
      total: scenery.length,
      results: scenery.slice(offset, end),
      nextOffset: end < scenery.length ? end : null
    },
    spawns,
    warnings: warnings.length ? warnings : undefined
  }
}

// ── Entry points ─────────────────────────────────────────────────────

const handlers = {
  view_world: viewWorld,
  draft_scene: edit,
  draft_layout: (c, a) => edit(c, { clear: a.clear, map: a.map, phaseMask: a.phaseMask, add: layout(a) }),
  check_scene: checkScene,
  survey_area: survey
}
export const isSceneTool = (name) => Object.hasOwn(handlers, name)
export const sceneTool = (c, name, a) => handlers[name](c, a)

/** propose_scene: every draft object in one transaction. The revision ties the save to the layout that was viewed. */
export async function prepareScene(c, a) {
  need(draft.objects.size, 'The draft is empty. Build one with draft_scene or draft_layout.')
  need(a.revision === revision, 'The draft is now at revision ' + revision + '. View it, then propose that revision.')
  const { map, phaseMask } = draft,
    objects = structuredClone([...draft.objects.values()]),
    { name: mapName } = await checkMap(c, map)
  const names = async () => {
    const template = await templates(c, objects)
    return objects.map((o) => template(o).name).join('\n')
  }
  const before = await names()
  const spawns = objects.map((o, i) => {
    const orientation = rad(o.facing)
    return {
      kind: o.kind,
      guid: -1 - i,
      isNew: true,
      entry: o.entry,
      map,
      position: o.position,
      orientation,
      spawnTime: o.respawn ?? (o.kind === 'creature' ? 120 : 300),
      phaseMask: o.phaseMask ?? phaseMask,
      spawnMask: o.spawnMask ?? 1,
      ...(o.kind === 'creature'
        ? { movementType: 0, wanderDistance: 0 }
        : { rotation: [0, 0, Math.sin(orientation / 2), Math.cos(orientation / 2)], state: 1 })
    }
  })
  const creatures = objects.filter((o) => o.kind === 'creature').length
  return {
    summary: 'Place ' + creatures + ' creatures and ' + (objects.length - creatures) + ' game objects on ' + mapName,
    // For the review card only. Never sent to the client or stored.
    image: shown?.revision === revision ? shown.url : null,
    details: { map, mapName, phaseMask, objects },
    undo: (result) => spawnUndo(spawns, result.spawns),
    async commit(check) {
      need(before === (await names()), 'A template changed. Review a fresh proposal.')
      await check()
      const saved = await c.services.world.saveEdits({
        map,
        spawns,
        deleted: [],
        paths: [],
        removedPaths: [],
        creatureScales: []
      })
      const placed = objects.map((o, i) => ({
        id: o.id,
        kind: o.kind,
        guid: saved[o.kind === 'creature' ? 'creatures' : 'gameObjects']?.[-1 - i]
      }))
      // Saved, so the same draft can't be placed twice.
      if (revision === a.revision) {
        draft = emptyDraft()
        revision++
      }
      return { map, count: placed.length, verified: placed.every((p) => p.guid > 0), spawns: placed }
    }
  }
}
