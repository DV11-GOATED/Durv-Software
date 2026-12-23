// Node side of the global input bridge. ONE long-running PowerShell process (lib/bridge.cs, compiled once at start) reads
// XInput in the background, so combos work while a game has focus and nothing is ever spawned per poll.
// Events come back as lines on stdout; commands go in as lines on stdin. See the header of bridge.cs for the protocol.
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

// Also runnable by hand for diagnosis (see bridge.log): every setting falls back to a default when its variable is missing.
const PS1 = `$ErrorActionPreference = 'Stop'
$src = $env:CS_BRIDGE_SRC
if (-not $src) { $src = Join-Path $PSScriptRoot 'bridge.cs' }
Add-Type -TypeDefinition ([IO.File]::ReadAllText($src)) -IgnoreWarnings      # a compiler WARNING must never stop the helper starting
function Num($v, $d) { if ($v -match '^\\d+$') { [int]$v } else { $d } }
[Bridge]::Run((Num $env:CS_APP_PID 0), (Num $env:CS_RETURN_HOLD_MS 700), (Num $env:CS_COMBO_HOLD_MS 500), (Num $env:CS_SWITCH_HOLD_MS 500), [string]$env:CS_DEBUG)
`

let proc = null
let stopped = true
let ready = false
let fails = 0
let timer = null
let onEvent = () => {}
// What the process must be told again if it ever restarts.
const state = { mode: 'idle', shell: '', cursors: [], cursorSize: 64 }
let pendingFocus = ''
let helperMode = 'none'                            // 'exe' (the compiled helper, lib/bridge.exe) or 'powershell'
let useExe = true

// The compiled helper (built by `npm run build`, see scripts/build-helper.js) starts instantly and doesn't need PowerShell to compile
// anything at launch. If it isn't there, or Windows / antivirus won't run it, the PowerShell version (same code) is used instead.
function helperExe() {
  const here = path.join(__dirname, 'bridge.exe')
  for (const p of [here.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'), here]) { try { if (fs.existsSync(p)) return p } catch {} }
  return ''
}
let pendingClick = ''
let logFile = ''
const log = (m) => { if (!logFile) return; try { fs.appendFileSync(logFile, `[${new Date().toTimeString().slice(0, 8)}] ${m}\n`) } catch {} }

function send(line) {
  if (!proc || !ready) return false
  try { proc.stdin.write(line + '\n'); return true } catch { return false }
}

function start(dir, opts, handler) {
  if (process.platform !== 'win32' || proc) return
  stopped = false
  onEvent = handler || onEvent
  state.cursorSize = opts.cursorSize || 64
  state.cursors = opts.cursors || []               // custom cursors to show while Durv Software runs ([] = leave the Windows ones alone)
  logFile = path.join(dir, 'bridge.log')           // everything the helper says or complains about ends up here
  try { fs.writeFileSync(logFile, '') } catch {}
  log('starting the input bridge')
  const src = path.join(dir, 'bridge.cs')
  const ps1 = path.join(dir, 'bridge.ps1')
  fs.writeFileSync(src, fs.readFileSync(path.join(__dirname, 'bridge.cs')))      // Add-Type needs a real file path (not inside the asar)
  fs.writeFileSync(ps1, PS1)
  const env = {
    ...process.env,
    CS_BRIDGE_SRC: src,
    CS_APP_PID: String(opts.pid || process.pid),
    CS_RETURN_HOLD_MS: String(opts.returnHoldMs || 700),
    CS_SWITCH_HOLD_MS: String(opts.switcherHoldMs || 500),
    CS_DEBUG: opts.debug ? '1' : '',
    CS_COMBO_HOLD_MS: String(opts.comboHoldMs || 500),
    CS_PADFALLBACK: opts.padFallback === false ? '0' : '1',     // also read PlayStation / generic HID pads
  }
  useExe = true
  const run = () => {
    if (stopped) return
    let buf = ''
    ready = false
    const exe = useExe ? helperExe() : ''
    helperMode = exe ? 'exe' : 'powershell'
    log('helper: ' + (exe ? 'compiled ' + exe : 'PowerShell (no compiled helper found)'))
    let dead = false                                   // 'error' and 'exit' can both fire: handle the failure once
    proc = exe
      ? spawn(exe, [], { windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] })
    const failed = (why) => {
      if (dead) return
      dead = true
      const wasReady = ready
      proc = null; ready = false
      log('helper ' + why + (wasReady ? '' : ' before it was ready'))
      if (exe && !wasReady) { useExe = false; log('the compiled helper would not run: switching to PowerShell'); if (!stopped) timer = setTimeout(run, 200); return }
      if (!wasReady) fails += 1
      if (!stopped && fails < 5) timer = setTimeout(run, 3000)      // restart if it died; give up if it never gets going
      else if (!stopped) { log('giving up: the helper never started'); try { onEvent('BRIDGE_FAILED') } catch {} }
    }
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (d) => log('ERROR: ' + String(d).trim()))      // compile errors, antivirus blocks, ...
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (d) => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        if (!line.startsWith('NAV ')) log(line)
        if (line === 'READY') {
          ready = true; fails = 0
          send('MODE ' + state.mode)
          if (state.shell) send('SHELL ' + state.shell)
          if (state.cursors.length) send('CURSORSIZE ' + state.cursorSize)
          for (const c of state.cursors) send('CURSOR ' + c.name + ' ' + c.paths)
          if (pendingFocus) { send('FOCUS ' + pendingFocus); pendingFocus = '' }
          if (pendingClick) { send('CLICKWIN ' + pendingClick); pendingClick = '' }
        } else {
          try { onEvent(line) } catch (e) { console.error('[bridge]', e) }
        }
      }
    })
    proc.stdin.on('error', () => {})
    proc.on('error', (e) => failed('could not start: ' + e.message))
    proc.on('exit', (code) => failed('exited (code ' + code + ')'))
  }
  run()
}

function stop() {
  stopped = true
  clearTimeout(timer)
  const p = proc
  if (!p) return
  try { p.stdin.write('CURSOR \nQUIT\n') } catch {}          // put the Windows cursor back, then exit
  setTimeout(() => { try { p.kill() } catch {} }, 300)
  proc = null; ready = false
}

module.exports = {
  start, stop,
  // idle: combos only | mouse: virtual mouse | nav: forward d-pad / buttons to the overlay (mouse is paused)
  setMode(m) { state.mode = m; send('MODE ' + m) },
  setShell(hwnd) { state.shell = String(hwnd || ''); if (state.shell) send('SHELL ' + state.shell) },
  focus(hwnd) { if (!hwnd) return; if (!send('FOCUS ' + hwnd)) pendingFocus = String(hwnd) },
  // a real click in the corner of that (our own) window, so it is genuinely activated; waits for the helper if it isn't up yet
  clickWindow(hwnd) { if (!hwnd) return; if (!send('CLICKWIN ' + hwnd)) pendingClick = String(hwnd) },
  windows() { send('WINDOWS') },                 // -> a WINDOWS <base64 json> event
  activate(hwnd) { if (hwnd) send('ACTIVATE ' + hwnd) },
  // the strongest way to put OUR window in front (used by "go home"); minimize = also minimize whatever is in the way (never closes it)
  force(hwnd, minimize) { if (hwnd) send('FORCE ' + hwnd + (minimize ? ' min' : '')) },
  note(msg) { log(msg) },                          // write a line to bridge.log
  saveForeground() { send('SAVEFG') },
  restoreForeground() { send('RESTOREFG') },
  type(text) { if (text) send('TYPE ' + Buffer.from(String(text), 'utf8').toString('base64')) },
  key(name) { send('KEY ' + name) },
  switcher() { send('SWITCH') },
  isReady: () => ready,
  mode: () => helperMode,
}
