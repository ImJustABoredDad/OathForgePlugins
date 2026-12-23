// Run after npm ci in dev. Runtime needs no node_modules.
const { buildSync } = require('esbuild')
const fs = require('node:fs'),
  path = require('node:path')
const notices = new Map()
for (const [file, contents] of Object.entries({
  'sdk.cjs':
    "module.exports={...require('@modelcontextprotocol/sdk/server/index.js'),...require('@modelcontextprotocol/sdk/server/stdio.js'),...require('@modelcontextprotocol/sdk/types.js')}",
  'validator.cjs': "module.exports=require('ajv')"
})) {
  const { metafile } = buildSync({
    stdin: { contents, resolveDir: __dirname },
    outfile: path.join(__dirname, '..', file),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    metafile: true,
    minify: true,
    legalComments: 'eof'
  })
  for (const input of Object.keys(metafile.inputs)) {
    let dir = path.dirname(path.resolve(input))
    while (dir !== path.dirname(dir) && dir.includes('node_modules')) {
      if (fs.existsSync(path.join(dir, 'package.json'))) {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json')))
        if (pkg.name) {
          const license = fs.readdirSync(dir).find((f) => /^licen[cs]e(\..*)?$/i.test(f))
          notices.set(
            pkg.name + ' ' + pkg.version,
            license ? fs.readFileSync(path.join(dir, license), 'utf8') : pkg.license
          )
          break
        }
      }
      dir = path.dirname(dir)
    }
  }
}
fs.writeFileSync(
  path.join(__dirname, '..', 'THIRD-PARTY.txt'),
  [...notices]
    .sort()
    .map((pair) => pair.join('\n'))
    .join('\n\n')
)
