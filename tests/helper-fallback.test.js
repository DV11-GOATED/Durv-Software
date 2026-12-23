// The helper launcher (lib/inputbridge.js): uses the compiled lib/bridge.exe when it runs, and falls back to PowerShell when it is
// missing or will not start. Uses stand-in "bridge.exe" shell scripts, so it runs on Linux / macOS only (skipped on Windows).
if (process.platform === 'win32') { console.log('SKIP (uses shell-script stand-ins for bridge.exe)'); console.log('ALL PASSED'); process.exit(0) }
const fs = require('fs'), os = require('os'), path = require('path')
Object.defineProperty(process, 'platform', { value: 'win32' })              // inputbridge.js only runs on Windows: pretend
const root = path.join(__dirname, '..')
let fails = 0
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c || x === undefined ? '' : '   -> ' + JSON.stringify(x))); if (!c) fails++ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function scenario(exeBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'durv-helper-'))
  const lib = path.join(dir, 'lib'); fs.mkdirSync(lib); fs.mkdirSync(path.join(dir, 'data'))
  fs.copyFileSync(path.join(root, 'lib', 'inputbridge.js'), path.join(lib, 'inputbridge.js'))
  fs.copyFileSync(path.join(root, 'lib', 'bridge.cs'), path.join(lib, 'bridge.cs'))
  if (exeBody) { fs.writeFileSync(path.join(lib, 'bridge.exe'), exeBody); fs.chmodSync(path.join(lib, 'bridge.exe'), 0o755) }
  const bridge = require(path.join(lib, 'inputbridge.js'))
  const events = []
  const log = () => { try { return fs.readFileSync(path.join(dir, 'data', 'bridge.log'), 'utf8') } catch { return '' } }
  return { bridge, events, log, start: (opts = {}) => bridge.start(path.join(dir, 'data'), { pid: process.pid, ...opts }, (l) => events.push(l)) }
}

;(async () => {
  // 1. a working compiled helper is used, and commands reach it
  let s = scenario('#!/bin/sh\necho READY\necho "PAD 1"\nwhile read line; do echo "ECHO $line"; done\n')
  s.start(); await sleep(700)
  check('compiled helper present and working: it is the one used', s.bridge.mode() === 'exe' && s.bridge.isReady(), s.bridge.mode())
  s.bridge.setMode('nav'); await sleep(300)
  check('commands reach it, and its events come back', s.events.includes('PAD 1') && s.events.includes('ECHO MODE nav'), s.events)
  s.bridge.stop(); await sleep(200)

  // 2. a compiled helper that will not run: fall back to PowerShell without counting it as a failure
  s = scenario('#!/bin/sh\nexit 1\n')
  s.start(); await sleep(900)
  check('compiled helper that exits at once: the log says it switched to PowerShell', /switching to PowerShell/.test(s.log()), s.log())
  check('...and the mode is now PowerShell', s.bridge.mode() === 'powershell', s.bridge.mode())
  s.bridge.stop(); await sleep(100)

  // 3. no compiled helper at all
  s = scenario(null)
  s.start(); await sleep(500)
  check('no bridge.exe: PowerShell is used', s.bridge.mode() === 'powershell' && /no compiled helper found/.test(s.log()), s.log())
  s.bridge.stop(); await sleep(100)

  // 4. pad fallback switch reaches the helper
  s = scenario('#!/bin/sh\necho "ENV $CS_PADFALLBACK"\necho READY\nread x\n')
  s.start({ padFallback: false }); await sleep(600)
  check('padFallback: false is passed to the helper', s.events.includes('ENV 0'), s.events)
  s.bridge.stop(); await sleep(100)
  s = scenario('#!/bin/sh\necho "ENV $CS_PADFALLBACK"\necho READY\nread x\n')
  s.start(); await sleep(600)
  check('padFallback defaults to on', s.events.includes('ENV 1'), s.events)
  s.bridge.stop(); await sleep(100)

  console.log(fails ? 'FAILURES: ' + fails : 'ALL PASSED')
  process.exit(fails ? 1 : 0)
})()
