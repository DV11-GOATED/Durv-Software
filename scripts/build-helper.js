// Builds the controller helper (lib/bridge.cs) into a stand-alone program, lib/bridge.exe.
//
// Why: without it, PowerShell has to compile the helper every time Durv Software starts (about 3 seconds before any controller
// shortcut works), and a PowerShell script that injects mouse / keyboard input is the kind of thing antivirus tools get nervous about.
// A compiled helper starts instantly. If this step fails (or you skip it), the app still works: it falls back to the PowerShell version.
//
//   node scripts/build-helper.js            build it; if no compiler is found, say so and carry on
//   STRICT=1 node scripts/build-helper.js   CI mode: any warning or error fails the build
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const src = path.join(root, 'lib', 'bridge.cs')
const out = path.join(root, 'lib', 'bridge.exe')
const strict = process.env.STRICT === '1'

function findCompiler() {
  if (process.platform === 'win32') {
    const win = process.env.windir || 'C:\\Windows'
    for (const d of ['Framework64', 'Framework']) {
      const p = path.join(win, 'Microsoft.NET', d, 'v4.0.30319', 'csc.exe')       // ships with Windows: the same compiler PowerShell's Add-Type uses
      if (fs.existsSync(p)) return { cmd: p, kind: 'csc' }
    }
  }
  for (const [cmd, kind] of [['csc', 'csc'], ['mcs', 'mcs']]) {
    try { execFileSync(cmd, ['-help'], { stdio: 'ignore' }); return { cmd, kind } } catch {}
  }
  return null
}

function skip(why) {
  console.warn(`[helper] not built: ${why}. Durv Software will compile the helper with PowerShell at startup instead.`)
  process.exit(strict ? 1 : 0)
}

const cc = findCompiler()
if (!cc) skip('no C# compiler found')
const args = cc.kind === 'csc'
  ? ['/nologo', '/target:exe', '/optimize+', '/platform:anycpu', '/langversion:5', ...(strict ? ['/warn:4', '/warnaserror+'] : []), `/out:${out}`, src]
  : ['-langversion:5', '-target:exe', '-optimize+', ...(strict ? ['-warn:4', '-warnaserror'] : []), `-out:${out}`, src]
try {
  execFileSync(cc.cmd, args, { stdio: 'inherit' })
  console.log(`[helper] built ${path.relative(root, out)} (${Math.round(fs.statSync(out).size / 1024)} KB) with ${cc.kind}`)
} catch {
  skip('the compiler reported errors')
}
