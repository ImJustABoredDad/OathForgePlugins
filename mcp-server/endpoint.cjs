const { homedir } = require('node:os')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { realpathSync } = require('node:fs')
const folder = realpathSync(__dirname)
const key = createHash('sha256')
  .update(process.platform === 'win32' ? folder.toLowerCase() : folder)
  .digest('hex')
  .slice(0, 24)
const dir = join(homedir(), '.oathforge-mcp')
module.exports = {
  dir,
  marker: join(dir, key + '.json'),
  pathFor: (id) => (process.platform === 'win32' ? '\\\\.\\pipe\\oathforge-' + id : join(dir, id + '.sock'))
}
