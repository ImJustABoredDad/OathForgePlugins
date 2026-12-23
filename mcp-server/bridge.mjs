// Oath Forge main process. One private local connection per tool request.
// The renderer owns the actual services. Never accept method paths, SQL or code.
import net from 'node:net'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { dir, marker, pathFor } = require('./endpoint.cjs')
// The host restarts this module in place when the plugin is upgraded.
delete require.cache[require.resolve('./tools.cjs')]
const { validate, tools } = require('./tools.cjs')
const nonce = () => randomBytes(20).toString('hex')

export function start(ctx) {
  const id = nonce(),
    token = nonce()
  const sockets = new Set(),
    pending = new Map()
  let wake,
    owner,
    lease = 0,
    closed = false
  const enabled = () => ctx.settings.get('enabled', true) === true
  function signal() {
    wake?.()
    wake = undefined
  }
  function send(socket, data) {
    if (socket.destroyed || socket.writableEnded) return
    const json = JSON.stringify(data)
    socket.end(json.length > 3900000 ? '{"error":"Result too large. Narrow the search."}' : json)
  }
  const server = net.createServer((socket) => {
    if (closed || !enabled() || sockets.size >= 24) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    const key = nonce()
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      sockets.delete(socket)
      pending.delete(key)
    })
    socket.setTimeout(4000, () => socket.destroy())
    socket.setEncoding('utf8')
    let data = ''
    function receive(chunk) {
      data += chunk
      if (data.length > 65536) return socket.destroy()
      if (!data.includes('\n')) return
      socket.off('data', receive)
      try {
        const request = JSON.parse(data)
        if (request.token !== token || !enabled()) return socket.destroy()
        validate(request.name, request.args)
        socket.setTimeout(170000)
        pending.set(key, {
          socket,
          job: { key, received: Date.now(), name: request.name, args: request.args },
          sent: false
        })
        signal()
      } catch {
        send(socket, { error: 'Invalid Oath Forge request.' })
      }
    }
    socket.on('data', receive)
  })
  function unpublish() {
    try {
      if (JSON.parse(fs.readFileSync(marker, 'utf8')).id === id) fs.unlinkSync(marker)
    } catch {}
  }
  function publish() {
    if (closed || !server.listening) return
    if (!enabled()) {
      unpublish()
      for (const s of sockets) s.destroy()
      signal()
      return
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const temp = marker + '.' + id
    fs.writeFileSync(temp, JSON.stringify({ id, token }), { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, marker)
  }
  ctx.handle('config', () => {
    publish()
    return {
      file: join(ctx.folder, 'server.cjs'),
      count: tools.length,
      version: '1.4.0',
      ready: server.listening && enabled()
    }
  })
  ctx.handle('poll', async (client) => {
    if (!enabled() || closed) return null
    if (owner !== client && lease > Date.now()) return { busy: true }
    owner = client
    lease = Date.now() + 50000
    const next = () => Array.from(pending.values()).find((p) => !p.sent && !p.socket.destroyed)
    if (!next())
      await new Promise((resolve) => {
        const timer = setTimeout(signal, 12000)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    if (closed || !enabled() || owner !== client) return null
    const item = next()
    if (!item) return null
    item.sent = true
    return item.job
  })
  // Page timers slow down in a covered window. These don't.
  ctx.handle('sleep', (ms) => new Promise((r) => setTimeout(r, Math.min(Number(ms) || 0, 15000))))
  ctx.handle('active', (client, key) => owner === client && !closed && enabled() && pending.get(key)?.sent === true)
  ctx.handle('answer', (client, key, result) => {
    if (client !== owner || closed || !enabled()) return
    const item = pending.get(key)
    if (item?.sent) {
      pending.delete(key)
      send(item.socket, result)
    }
  })
  ctx.handle('release', (client) => {
    if (owner === client) {
      owner = null
      lease = 0
      signal()
    }
  })
  server.on('error', (err) => ctx.log('Local MCP connection failed', err.code))
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(pathFor(id), () => {
      try {
        publish()
      } catch (e) {
        server.close()
        reject(e)
        return
      }
      process.once('exit', unpublish)
      resolve(() => {
        process.off('exit', unpublish)
        closed = true
        unpublish()
        signal()
        for (const s of sockets) s.destroy()
        server.close()
      })
    })
  })
}
