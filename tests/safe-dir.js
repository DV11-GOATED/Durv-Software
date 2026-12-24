// Tests may only ever use a data folder inside the OS temp directory.
const fs = require('fs')
const os = require('os')
const path = require('path')
const real = (p) => { try { return fs.realpathSync.native(p) } catch { return path.resolve(p) } }
function assertTemp(dir) {
  const rel = path.relative(real(os.tmpdir()), real(dir))
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error(`REFUSING to run tests: data folder "${dir}" is not inside the temp directory "${os.tmpdir()}"`)
  return dir
}
module.exports = { assertTemp }
