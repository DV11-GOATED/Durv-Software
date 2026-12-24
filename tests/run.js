// Runs every test:  npm test            (everything)
//                   npm run test:logic  (no Electron: just the controller logic, launcher input and helper tests; fast)
// Needs: Node, a C# compiler (Windows has one built in; Linux/macOS: Mono's `mcs`). On Linux the app tests also need `xvfb-run`.
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const root = path.join(__dirname, '..')
const noApp = process.argv.includes('--no-app')
const only = process.argv.slice(2).find((a) => !a.startsWith('--'))
const results = []

function run(name, cmd, args, opts = {}) {
  if (only && !name.includes(only)) return
  process.stdout.write(`\n=== ${name}\n`)
  const t0 = Date.now()
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 240000, ...opts })
  const out = (r.stdout || '') + (r.stderr || '')
  const lines = out.split(/\r?\n/).filter((l) => /^(PASS|FAIL|ALL PASSED|FAILURES|SKIP|UNCAUGHT|UNHANDLED|TIMEOUT|TEST ERROR| - )/.test(l))
  for (const l of lines) if (!l.startsWith('PASS')) console.log('  ' + l)
  const passed = lines.filter((l) => l.startsWith('PASS')).length
  const ok = r.status === 0 && lines.some((l) => /ALL PASSED/.test(l))
  if (!ok && !lines.length) console.log(out.split(/\r?\n/).slice(-15).join('\n'))
  console.log(`  ${ok ? 'OK' : 'FAILED'}: ${passed} checks passed (${((Date.now() - t0) / 1000).toFixed(1)} s)`)
  results.push({ name, ok, passed })
}

// ---- 1. controller logic (C#): compile lib/bridge.cs + the tests, run
function csharp() {
  const exe = path.join(os.tmpdir(), 'durv-bridge-tests.exe')
  let cmd, args, runner = []
  const win = process.platform === 'win32'
  const csc = win && [path.join(process.env.windir || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')].find((p) => fs.existsSync(p))
  if (csc) { cmd = csc; args = ['/nologo', '/langversion:5', '/main:T', `/out:${exe}`, 'lib/bridge.cs', 'tests/bridge/BridgeTests.cs'] }
  else { cmd = 'mcs'; args = ['-langversion:5', '-main:T', `-out:${exe}`, 'lib/bridge.cs', 'tests/bridge/BridgeTests.cs']; if (!win) runner = ['mono'] }
  const c = spawnSync(cmd, args, { cwd: root, encoding: 'utf8' })
  if (c.error || c.status !== 0) { console.log(`\n=== controller logic (C#)\n  FAILED to compile: ${c.error ? c.error.message : (c.stdout + c.stderr).slice(-600)}`); results.push({ name: 'controller logic (C#)', ok: false, passed: 0 }); return }
  run('controller logic (C#)', runner[0] || exe, runner[0] ? [exe] : [])
}
csharp()

// ---- 2. launcher input (jsdom + the real hook), bundled with esbuild
const bundle = path.join(os.tmpdir(), 'durv-hook-test.cjs')
require('esbuild').buildSync({ entryPoints: [path.join(__dirname, 'hook.test.js')], bundle: true, platform: 'node', format: 'cjs', outfile: bundle, external: ['jsdom'], logLevel: 'error', nodePaths: [path.join(root, 'node_modules')] })
run('launcher input (jsdom)', process.execPath, [bundle], { env: { ...process.env, NODE_PATH: path.join(root, 'node_modules') } })

// ---- 3. helper launcher
run('helper launcher / fallback', process.execPath, [path.join(__dirname, 'helper-fallback.test.js')])

run('diagnostics redaction', process.execPath, [path.join(__dirname, 'redact.test.js')])

// ---- 4. the real app, in Electron
if (!noApp) {
  const { assertTemp } = require('./safe-dir')
  if (process.env.DURV_DATA_DIR) assertTemp(process.env.DURV_DATA_DIR)
  if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) { console.log('\nThe app tests need the built page. Run: npx vite build'); process.exit(1) }
  const electron = require('electron')
  const needsXvfb = process.platform === 'linux' && !process.env.DISPLAY
  for (const f of fs.readdirSync(path.join(__dirname, 'app')).filter((x) => x.endsWith('.test.js')).sort()) {
    const base = [electron, '--no-sandbox', path.join(__dirname, 'app', f)]
    run(`app: ${f.replace('.test.js', '')}`, needsXvfb ? 'xvfb-run' : base[0], needsXvfb ? ['-a', '-s', '-screen 0 1280x720x24', ...base] : base.slice(1))
  }
}

const bad = results.filter((r) => !r.ok)
console.log(`\n${results.length - bad.length}/${results.length} test groups passed, ${results.reduce((a, r) => a + r.passed, 0)} checks in total`)
if (bad.length) { console.log('FAILED: ' + bad.map((r) => r.name).join(', ')); process.exit(1) }
