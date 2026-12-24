const { app, BrowserWindow, ipcMain, shell, protocol, net, nativeImage, screen, globalShortcut } = require('electron')
const os = require('os')
const { exec, execFile, spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const fsp = fs.promises
const crypto = require('crypto')
const { pathToFileURL } = require('url')
const sys = require('./lib/sys')
const security = require('./lib/security')
const { redact } = require('./lib/redact')
const { steamGames } = require('./lib/steam')
const bridge = require('./lib/inputbridge')

// Same data folder in dev and packaged builds: %APPDATA%\Durv Software
// DURV_DATA_DIR moves it elsewhere (the tests use this so they never touch your real settings).
app.setName('Durv Software')
app.setPath('userData', process.env.DURV_DATA_DIR ? path.resolve(process.env.DURV_DATA_DIR) : path.join(app.getPath('appData'), 'Durv Software'))
protocol.registerSchemesAsPrivileged([{ scheme: 'art', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

// Smoother rendering on big / 4K screens
app.commandLine.appendSwitch('ignore-gpu-blocklist')
app.commandLine.appendSwitch('enable-gpu-rasterization')
app.commandLine.appendSwitch('enable-zero-copy')

const isDev = !!process.env.ELECTRON_DEV
let win
let scanned = []          // exe games found on disk
let steamLib = []         // installed Steam games
let library = []          // what the UI shows
let didScan = false

// ---------- files ----------
const dataDir = () => app.getPath('userData')
const P = {
  cfg: () => path.join(dataDir(), 'config.json'),
  ov: () => path.join(dataDir(), 'overrides.json'),
  apps: () => path.join(dataDir(), 'apps.json'),
  theme: () => path.join(dataDir(), 'theme.json'),
  stats: () => path.join(dataDir(), 'stats.json'),
  profile: () => path.join(dataDir(), 'profile.json'),
  art: () => path.join(dataDir(), 'art'),
}
const J = {
  read: (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } },
  write: (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)) },
}
const DEFAULT_CONFIG = {
  setupComplete: false,
  gamesFolders: [],
  scanDepth: 4,
  padFallback: true,              // also read PlayStation / other HID controllers for the global shortcuts (Xbox-style pads are always read)
  controlsSeen: false,            // the Controls screen has been shown once (first run)
  launchPriority: ['shortcut', 'exe'],   // how a game folder is started, first one that exists wins: a shortcut (.lnk / .url) in or beside the folder, else the .exe
  showSteam: true,
  importSteam: true,
  sort: 'recent',               // recent | playtime | name
  startupAnimation: true,
  startupSound: true,
  inputBridge: true,              // background controller reader: L2+R2+L3+R3 switcher, L1+R1+L3+R3 home, L1+R1+X keyboard, Controller Mouse
  returnHoldMs: 700,              // hold L1 + R1 + L3 + R3 this long to jump back to Durv Software
  overlayHoldMs: 500,             // hold L1 + R1 + X this long to show / hide the on-screen keyboard
  returnSplash: true,             // hold L1+R1+L3+R3 shows the editable return screen while Durv Software goes fullscreen behind it
  returnMinimizesGame: true,      // if going home still can't get in front of a game, minimize the game (never closes it)
  switcherTakesFocus: true,       // while the window switcher is open it takes focus, so games / apps stop reading the pad
  returnTopMs: 3000,              // after returning, the launcher stays always-on-top this long (ms) so nothing can cover it
  returnMinMs: 1100,              // the return screen stays up at least this long (ms)
  returnOutMs: 450,               // length of its fade-out (ms)
  cursorSize: 64,                 // custom cursor size in pixels: 32, 48, 64, 96, 128 or 256 (bigger = larger and sharper)
  customCursor: true,             // swap the Windows cursors for the ones in the config folder's cursors/ folder while Durv Software runs
  bridgeDebug: false,             // true = bridge.log also records every button press the helper sees
  switcherHoldMs: 500,            // hold L2 + R2 + L3 + R3 this long to open the Alt+Tab switcher
  minimizeOnLaunch: false,        // true = minimize the shell when a game's window appears (default: leave it fullscreen behind the game)
  closeExplorerWithMusic: true,   // "Close music" also closes Explorer, but only if Durv Software started it
  ignore: ['unins', 'setup', 'redist', 'vcredist', 'vc_redist', 'dxsetup', 'crash', 'dotnet', 'installer', 'updater', 'helper', 'easyanticheat', 'battleye'],
}
const DEFAULT_THEME = { preset: 'nebula', primary: '#8b5cff', secondary: '#ff4fb8', hints: 'auto', sounds: true }
const DEFAULT_PROFILE = { name: 'Player 1', avatar: null, wallpaper: null }
const loadProfile = () => ({ ...DEFAULT_PROFILE, ...J.read(P.profile(), {}) })
const loadCfg = () => ({ ...DEFAULT_CONFIG, ...J.read(P.cfg(), {}) })
// Safe mode (see "recovery" below) switches the risky extras off for that run WITHOUT touching what is saved on disk: effCfg() is
// what the features read, loadCfg() is what gets written back.
let safeMode = false
const effCfg = () => { const c = loadCfg(); return safeMode ? { ...c, inputBridge: false, customCursor: false, returnSplash: false } : c }
const loadTheme = () => ({ ...DEFAULT_THEME, ...J.read(P.theme(), {}) })
// The startup animation's base colour (splashPalette().DEEP_HEX in src/theme.js): the window and the page are painted with it
// BEFORE the animation starts, so there is no white (or differently coloured) flash first.
function bootColor() {
  try {
    const m = /^#?([0-9a-f]{6})$/i.exec(loadTheme().primary || '')
    if (!m) return '#0a0a12'
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].substr(i, 2), 16) / 255)
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l0 = (max + min) / 2, d = max - min
    let h = 0, s0 = 0
    if (d) { s0 = d / (1 - Math.abs(2 * l0 - 1)); h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; h = (h * 60 + 360) % 360 }
    const S = s0 < 0.08 ? 0.08 : 0.7, L = 0.065
    const c = (1 - Math.abs(2 * L - 1)) * S, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), mm = L - c / 2
    const [R, G, B] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
    return '#' + [R, G, B].map((v) => Math.round((v + mm) * 255).toString(16).padStart(2, '0')).join('')
  } catch { return '#0a0a12' }
}
const IMG = /\.(png|jpe?g|webp|gif|bmp)$/i
const hid = (s) => crypto.createHash('sha1').update(s.toLowerCase()).digest('hex').slice(0, 10)
const normPath = (p) => path.normalize(p).replace(/[\\/]+$/, '').toLowerCase()

function ensureFiles() {
  fs.mkdirSync(P.art(), { recursive: true })
  fs.writeFileSync(path.join(dataDir(), 'extract-icon.ps1'), PS_ICON)
  if (!fs.existsSync(P.cfg())) J.write(P.cfg(), DEFAULT_CONFIG)
  if (!fs.existsSync(P.theme())) J.write(P.theme(), DEFAULT_THEME)
  if (!fs.existsSync(P.ov())) J.write(P.ov(), {})
  if (!fs.existsSync(P.apps())) J.write(P.apps(), [])
}

// ---------- scanning ----------
const ignored = (name, cfg) => cfg.ignore.some((w) => name.toLowerCase().includes(w.toLowerCase()))

async function collectExes(dir, depth, cfg, out) {
  let ents
  try { ents = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
  for (const e of ents) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (depth > 0 && !e.name.startsWith('.') && !e.name.startsWith('$')) await collectExes(p, depth - 1, cfg, out)
    } else if (/\.exe$/i.test(e.name) && !ignored(e.name, cfg)) {
      try { out.push({ p, size: (await fsp.stat(p)).size }) } catch {}
    }
  }
}
const largest = (list) => list.sort((a, b) => b.size - a.size)[0]?.p

// ---------- shortcuts ----------
// A shortcut already knows how its game must be started (the right exe, arguments, working folder, "run as administrator", or a
// store link such as steam:// or the Epic launcher). So for a game folder a shortcut is tried FIRST and the plain .exe is the
// fallback. The order is `launchPriority` in config.json (default ["shortcut", "exe"]; ["exe"] switches shortcuts off).
const SHORTCUT_RE = /\.(lnk|url)$/i
const SHORTCUT_JUNK = /(uninstall|readme|manual|web ?site|support|help|changelog|licen[sc]e|eula|survey|feedback)/i
const normName = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, '')
const isInside = (child, parent) => normPath(child).startsWith(normPath(parent) + path.sep)

// Read a shortcut and decide whether it is a way to START a game. Returns null for documents, folders, web pages, uninstallers...
function readShortcut(file, cfg) {
  const name = path.parse(file).name
  if (ignored(name, cfg) || SHORTCUT_JUNK.test(name)) return null
  try {
    if (/\.lnk$/i.test(file)) {
      const l = shell.readShortcutLink(file)                      // Windows: { target, args, icon, appUserModelId, ... }
      const target = l.target || ''
      if (/\.(exe|bat|cmd|com)$/i.test(target)) { if (ignored(path.basename(target), cfg)) return null }
      else if (!(l.appUserModelId && !target)) return null        // not a program (a folder, a document...), and not a Store app
      return { file, kind: 'lnk', target, icon: l.icon || '' }
    }
    const txt = fs.readFileSync(file, 'utf8')
    const url = ((/^URL=(.+)$/im.exec(txt) || [])[1] || '').trim()
    if (!url || /^https?:/i.test(url)) return null                // a web page is not a game (steam://, com.epicgames.launcher:// are)
    return { file, kind: 'url', target: '', url, icon: ((/^IconFile=(.+)$/im.exec(txt) || [])[1] || '').trim() }
  } catch { return null }
}

async function collectShortcuts(dir, depth, cfg, out, level = 0) {
  let ents
  try { ents = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
  for (const e of ents) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (depth > 0 && !e.name.startsWith('.') && !e.name.startsWith('$')) await collectShortcuts(p, depth - 1, cfg, out, level + 1)
    } else if (SHORTCUT_RE.test(e.name)) {
      const sc = readShortcut(p, cfg)
      if (sc) out.push({ ...sc, level })
    }
  }
}

// Several shortcuts in one folder: the one named like the game wins, then the closest to the top, then one with a real exe.
function pickShortcut(list, gameName) {
  const key = normName(gameName)
  const score = (sc) => {
    const n = normName(path.parse(sc.file).name)
    let v = -sc.level * 10
    if (n === key) v += 100
    else if (n && key && (n.includes(key) || key.includes(n))) v += 60
    if (sc.target && fs.existsSync(sc.target)) v += 5
    return v
  }
  return [...list].sort((a, b) => score(b) - score(a))[0] || null
}

// Which way does this game start? The first kind in the priority list that exists for it.
function launchKind(cfg, has) {
  const order = (Array.isArray(cfg.launchPriority) ? cfg.launchPriority : []).filter((k) => k === 'shortcut' || k === 'exe')
  for (const k of order.length ? order : ['shortcut', 'exe']) if (has[k]) return k
  return has.shortcut ? 'shortcut' : 'exe'
}

// Attach a shortcut to a game if the priority says it should be used. `over`: a shortcut the user placed next to the game folder
// beats one found inside it.
function applyShortcut(g, sc, cfg, over = false) {
  if (!sc || (g.shortcut && !over)) return
  const hasExe = g.type === 'epic' || /\.exe$/i.test(g.target || '')
  if (launchKind(cfg, { shortcut: true, exe: hasExe }) !== 'shortcut') return
  g.shortcut = sc.file
  g.shortcutKind = sc.kind
  if (!g.target && /\.exe$/i.test(sc.target || '')) g.target = sc.target                  // lets us track the process and read its icon
  if (!/\.exe$/i.test(g.target || '') && !g.iconTarget) g.iconTarget = (sc.icon || '').replace(/,\s*-?\d+$/, '') || (sc.kind === 'lnk' ? sc.file : '')
}

// Epic Games Launcher records every install here; Epic games must be launched through it.
function epicInstalls() {
  const dir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.item')).map((f) => J.read(path.join(dir, f), null))
      .filter((x) => x && x.InstallLocation && x.AppName && x.CatalogItemId && x.CatalogNamespace)
  } catch { return [] }
}

async function scan(cfg) {
  const epics = epicInstalls()
  const found = []
  for (const root of cfg.gamesFolders) {
    let ents
    try { ents = await fsp.readdir(root, { withFileTypes: true }) } catch { continue }
    const loose = []
    for (const e of ents) {
      const p = path.join(root, e.name)
      if (e.isDirectory()) {
        const out = [], shorts = []
        await collectExes(p, cfg.scanDepth, cfg, out)
        await collectShortcuts(p, cfg.scanDepth, cfg, shorts)
        const epic = epics.find((x) => normPath(x.InstallLocation) === normPath(p))
        if (!out.length && !epic && !shorts.length) continue                 // (a folder holding only a shortcut is still a game)
        const g = { id: hid(p), name: e.name.replace(/_+/g, ' '), type: 'exe', folder: p, target: largest(out) || (epic?.LaunchExecutable ? path.join(epic.InstallLocation, epic.LaunchExecutable) : '') }
        if (epic) {
          g.type = 'epic'
          g.name = epic.DisplayName || g.name
          g.launch = `com.epicgames.launcher://apps/${epic.CatalogNamespace}%3A${epic.CatalogItemId}%3A${epic.AppName}?action=launch&silent=true`
        }
        applyShortcut(g, pickShortcut(shorts, g.name), cfg)
        found.push(g)
      } else if (/\.exe$/i.test(e.name) && !ignored(e.name, cfg)) {
        found.push({ id: hid(p), name: path.parse(e.name).name, type: 'exe', target: p })
      } else if (SHORTCUT_RE.test(e.name)) {
        const sc = readShortcut(p, cfg)
        if (sc) loose.push(sc)
      }
    }
    // Shortcuts lying directly in the games folder: one that points INTO a game's folder is that game's shortcut (and beats one found
    // inside it); any other is a game of its own (replacing a loose .exe of the same program).
    for (const sc of loose) {
      const home = sc.target ? found.find((x) => x.folder && isInside(sc.target, x.folder)) : null
      if (home) { applyShortcut(home, sc, cfg, true); continue }
      const dup = sc.target ? found.findIndex((x) => !x.folder && x.target && normPath(x.target) === normPath(sc.target)) : -1
      if (dup >= 0) found.splice(dup, 1)
      const g = { id: hid(sc.file), name: path.parse(sc.file).name, type: 'exe', target: /\.exe$/i.test(sc.target || '') ? sc.target : '' }
      applyShortcut(g, sc, cfg)
      if (!g.shortcut) g.shortcut = sc.file, g.shortcutKind = sc.kind                    // a standalone shortcut has nothing else to start
      found.push(g)
    }
  }
  scanned = found

  steamLib = []
  if (cfg.importSteam) {
    steamLib = await steamGames().catch(() => [])
    for (const g of steamLib) {              // find an exe in the install folder just to read its icon
      const out = []
      await collectExes(g.folder, cfg.scanDepth, cfg, out)
      g.iconTarget = largest(out)
    }
    const steamDirs = new Set(steamLib.map((g) => normPath(g.folder)))
    scanned = scanned.filter((g) => !g.folder || !steamDirs.has(normPath(g.folder)))   // don't list a Steam game twice
  }
}

// Full-resolution (256px) icon pulled out of the exe by a small PowerShell helper, cached in art\
const PS_ICON = [
  'param($Exe,$Out)',
  'Add-Type -AssemblyName System.Drawing',
  'Add-Type -TypeDefinition @"',
  'using System; using System.Runtime.InteropServices;',
  'public static class IconX {',
  '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern uint PrivateExtractIcons(string f, int i, int cx, int cy, IntPtr[] h, int[] ids, uint n, uint fl);',
  '  [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr h);',
  '}',
  '"@',
  '$h = New-Object IntPtr[] 1; $ids = New-Object int[] 1',
  '$n = [IconX]::PrivateExtractIcons($Exe,0,256,256,$h,$ids,1,0)',
  'if ($n -lt 1 -or $h[0] -eq [IntPtr]::Zero) { exit 1 }',
  '$bmp = [System.Drawing.Icon]::FromHandle($h[0]).ToBitmap()',
  '$bmp.Save($Out,[System.Drawing.Imaging.ImageFormat]::Png)',
  '[IconX]::DestroyIcon($h[0]) | Out-Null',
].join('\r\n')

const artUrl = (v) => (v ? 'art://local/' + encodeURIComponent(v) : null)
const profileOut = () => { const p = loadProfile(); return { name: p.name, avatar: artUrl(p.avatar), wallpaper: artUrl(p.wallpaper) } }

async function iconFor(exe) {
  const name = `icon-${hid(exe)}.png`
  const file = path.join(P.art(), name)
  const ok = () => fs.existsSync(file) && fs.statSync(file).size > 0
  if (!ok()) {
    await new Promise((res) => execFile('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dataDir(), 'extract-icon.ps1'), '-Exe', exe, '-Out', file],
      { windowsHide: true, timeout: 20000 }, () => res()))
  }
  if (ok()) return artUrl(name)
  try { return (await app.getFileIcon(exe, { size: 'large' })).toDataURL() } catch { return null }  // 32px fallback
}

// ---------- library ----------
const STEAM = { id: 'steam', name: 'Steam', sub: 'Big Picture', type: 'steam', target: 'steam://open/bigpicture' }

const sorter = (mode) =>
  mode === 'name' ? (a, b) => a.name.localeCompare(b.name)
  : mode === 'playtime' ? (a, b) => b.sec - a.sec || a.name.localeCompare(b.name)
  : (a, b) => b.last - a.last || a.name.localeCompare(b.name)

async function buildLibrary() {
  const cfg = loadCfg()
  const ov = J.read(P.ov(), {})
  const st = J.read(P.stats(), {})
  const manual = (J.read(P.apps(), []) || []).map((a) => ({ ...a, id: a.id || hid(a.target || a.name || 'x') }))
  const base = [...(cfg.showSteam ? [STEAM] : []), ...steamLib, ...scanned, ...manual]
  const seen = new Set()
  const out = []
  for (const g of base) {
    if (seen.has(g.id)) continue
    seen.add(g.id)
    const o = ov[g.id] || {}
    if (o.hidden) continue
    out.push({
      ...g,
      name: o.name || g.name,
      target: o.target || g.target,
      shortcut: o.target ? undefined : g.shortcut,                // a target the user set by hand beats an automatically found shortcut
      processName: o.processName || g.processName,
      tile: artUrl(o.tile),
      wallpaper: artUrl(o.wallpaper),
      accent: o.accent || g.accent || null,        // null = follow the theme colours
      fav: !!o.favorite,
      last: st[g.id]?.last || 0,
      sec: st[g.id]?.sec || 0,
    })
  }
  const cmp = sorter(cfg.sort)
  out.sort((a, b) => (a.id === 'steam' ? 0 : 1) - (b.id === 'steam' ? 0 : 1) || Number(b.fav) - Number(a.fav) || cmp(a, b))

  const queue = out.filter((g) => !g.tile && /\.(exe|lnk|ico)$/i.test(g.iconTarget || g.target || ''))
  await Promise.all([1, 2, 3].map(async () => { for (let g; (g = queue.shift()); ) g.icon = await iconFor(g.iconTarget || g.target) }))
  library = out
  return out
}

function storage(cfg) {
  const f = cfg.gamesFolders[0]
  if (!f) return null
  try { const s = fs.statfsSync(f); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize, root: path.parse(f).root } } catch { return null }
}

async function pack() {
  const config = loadCfg()
  return { config, games: await buildLibrary(), storage: storage(config), theme: loadTheme(), profile: profileOut(), security: security.status() }
}

// ---------- window ----------
// One borderless fullscreen window on the primary display. Not kiosk / always-on-top, so games and other apps come in front of it.
const hwndOf = (w) => {                  // native window handle as a decimal string, for the input bridge
  try { const b = w.getNativeWindowHandle(); return String(b.length >= 8 ? b.readBigUInt64LE(0) : b.readUInt32LE(0)) } catch { return '' }
}

function focusWin() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show(); win.moveTop(); win.focus(); win.webContents.focus()
  app.focus({ steal: true })
}
// Chromium only feeds the Gamepad API to a page whose window has OS focus, and Windows refuses focus to a background
// process. So: ask, then have the input bridge force it, and keep retrying until the page really has focus.
function grabFocus() {
  focusWin()
  let n = 0
  bridge.clickWindow(hwndOf(win))                       // a REAL click (once the helper is up): nothing else makes a freshly started shell take pad input
  let clicks = 0
  const t = setInterval(() => {
    if (!win || win.isDestroyed() || (win.isFocused() && win.webContents.isFocused()) || ++n > 25) return clearInterval(t)
    focusWin()
    bridge.focus(hwndOf(win))
    if ((n === 4 || n === 11 || n === 20) && clicks++ < 3) bridge.clickWindow(hwndOf(win))     // still not active: click again
  }, 700)
}

function createWindow() {
  const appIcon = path.join(__dirname, 'build', 'Durv Software_cover.ico')
  const b = screen.getPrimaryDisplay().bounds
  const bg = bootColor()
  win = new BrowserWindow({
    title: 'Durv Software',
    icon: fs.existsSync(appIcon) ? appIcon : undefined,
    x: b.x, y: b.y, width: b.width, height: b.height,      // open on the primary display
    fullscreen: true, frame: false,
    backgroundColor: bg, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',   // startup chime + UI sounds
    },
  })
  if (isDev) win.webContents.on('before-input-event', (e, input) => {      // F11 leaves / re-enters fullscreen while developing
    if (input.type === 'keyDown' && input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault() }
  })
  win.once('ready-to-show', () => { win.show(); bridge.setShell(hwndOf(win)); grabFocus() })
  // Whenever the window is activated (startup, back from a game, back from the overlay) the page must get focus too,
  // otherwise it ignores the controller until the first click.
  win.on('focus', () => { if (win && !win.isDestroyed()) win.webContents.focus() })
  win.on('restore', () => setTimeout(focusWin, 100))
  win.on('enter-full-screen', () => setTimeout(focusWin, 150))
  win.webContents.on('did-finish-load', () => { if (win && !win.isDestroyed() && win.isVisible()) win.webContents.focus() })
  isDev ? win.loadURL('http://localhost:5173/?bg=' + encodeURIComponent(bg)) : win.loadFile(path.join(__dirname, 'dist', 'index.html'), { query: { bg } })
}

// Bring the shell back over whatever is running (game ended, hold L1+R1+L3+R3, second launch of the exe).
// Smooth: the window is raised while fully transparent (so it can't pop in), then faded in. The running game is never touched.
let fadeTimer = null
let returning = false                // the return splash is up
let topTimer = null, fitTimer = null, lastFit = 0

// A game that runs at another resolution (720p, say) changes the display mode. When Windows switches back, Electron's fullscreen
// window can keep the OLD size, and the launcher ends up in one corner of the screen. So: if the window doesn't match the
// display, re-read the display and re-enter fullscreen. (Tolerance of a few px, and at most once every 700 ms, so it can't loop.)
const near = (a, b) => Math.abs(a - b) <= 3
const fits = (w) => {
  if (!w || w.isDestroyed() || !w.isFullScreen()) return false
  const d = screen.getPrimaryDisplay().bounds, b = w.getBounds()
  return near(b.x, d.x) && near(b.y, d.y) && near(b.width, d.width) && near(b.height, d.height)
}
const shellFits = () => fits(win)
function fitWindow(w, gap, maxFits = 8) {
  if (!w || w.isDestroyed()) return
  if (fits(w)) { w._bad = 0; return }
  w._bad = (w._bad || 0) + 1
  if (w._bad < 2) return                                // wrong on two checks in a row, not just mid-transition
  const now = Date.now()
  if (now - (w._lastFit || 0) < gap || (w._fitCount || 0) >= maxFits) return
  w._lastFit = now; w._fitCount = (w._fitCount || 0) + 1; w._bad = 0
  const d = screen.getPrimaryDisplay().bounds
  if (w.isFullScreen()) w.setFullScreen(false)
  w.setBounds(d); w.setBounds(d)                        // twice: the first move can land on another DPI scale and come out the wrong size
  w.setFullScreen(true)
  if (w === returnWin) w.setAlwaysOnTop(true, 'screen-saver')
}
function fitShell() { fitWindow(win, 1500, 3) }

// Always-on-top for `ms`, re-fitting to the display while it lasts, then back to normal.
function holdOnTop(ms) {
  clearTimeout(topTimer); clearInterval(fitTimer)
  win.setAlwaysOnTop(true)
  fitTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return clearInterval(fitTimer)
    fitShell()
    if (!win.isFocused()) win.moveTop()
  }, 300)
  if (win) win._fitCount = 0
  topTimer = setTimeout(() => {
    clearInterval(fitTimer)
    if (!win || win.isDestroyed()) return
    fitShell()
    win.setAlwaysOnTop(false)
  }, ms)
}

function raiseShell({ fade = true, topMs } = {}) {
  if (!win || win.isDestroyed()) return
  clearInterval(fadeTimer)
  const doFade = fade && (!win.isFocused() || win.isMinimized())       // already in front: nothing to fade
  if (doFade) win.setOpacity(0)
  if (win.isMinimized()) win.restore()
  win.show(); win.focus(); win.webContents.focus()
  bridge.focus(hwndOf(win))
  if (!win.isFullScreen()) win.setFullScreen(true)
  holdOnTop(topMs ?? (Number(loadCfg().returnTopMs) >= 0 ? Number(loadCfg().returnTopMs) : 3000))
  setTimeout(() => { if (win && !win.isDestroyed() && !(win.isFocused() && win.webContents.isFocused())) bridge.clickWindow(hwndOf(win)) }, 1200)
  if (!doFade) return
  const t0 = Date.now() + 90                                          // let Windows put the window in front before it appears
  fadeTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return clearInterval(fadeTimer)
    const k = (Date.now() - t0) / 280
    if (k < 0) return
    win.setOpacity(1 - Math.pow(1 - Math.min(1, k), 3))                // ease-out
    if (k >= 1) { win.setOpacity(1); clearInterval(fadeTimer) }
  }, 16)
  setTimeout(() => { if (win && !win.isDestroyed()) win.setOpacity(1) }, 1200)     // safety net: never stay see-through
}

function reclaim() {
  if (!win || win.isDestroyed()) return
  hideOverlay()
  raiseShell({ fade: !returning })
  win.webContents.send('shell:returned')
  sys.status().catch(() => {})
}

// Same, but silent: used after we start a music app so its window doesn't keep the shell hidden.
function bringBack() { raiseShell({ topMs: 700 }) }

// ---------- Controller Mouse + on-screen keyboard ----------
// A transparent, click-through, NEVER-focused window that shows the on-screen keyboard (and small toasts such as
// "Controller Mouse: On") over whatever is running. Because it never takes focus, typing goes to the app underneath.
// Its input does not come from the page's Gamepad API (silent while a game has focus) but from the input bridge.
let overlayWin = null
let overlayView = 'hidden'          // hidden | keyboard | hud
let overlayTimer = null
let mouseOn = false

const toBoth = (ch, ...args) => { for (const w of [win, overlayWin]) if (w && !w.isDestroyed()) w.webContents.send(ch, ...args) }
// nav: keyboard open (d-pad goes to it) | mouse: Controller Mouse | idle: only the global combos
let padPausedSent = false
const syncMode = () => {
  bridge.setMode(overlayView === 'keyboard' ? 'nav' : mouseOn ? 'mouse' : 'idle')
  // While the keyboard or the window switcher is up, the launcher page must ignore the pad, or it acts on the very same buttons
  // (opening a game behind the switcher, for instance).
  const paused = overlayView === 'keyboard' || overlayView === 'switcher'
  if (paused !== padPausedSent) { padPausedSent = paused; if (win && !win.isDestroyed()) win.webContents.send('input:pause', paused) }
}

function createOverlay() {
  if (overlayWin && !overlayWin.isDestroyed()) return overlayWin
  const b = screen.getPrimaryDisplay().bounds
  overlayWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    transparent: true, frame: false, alwaysOnTop: true, skipTaskbar: true, focusable: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  overlayWin.setAlwaysOnTop(true, 'screen-saver')       // above borderless / windowed games without minimizing them
  overlayWin.setIgnoreMouseEvents(true)
  overlayWin.hide()
  if (isDev) overlayWin.loadURL('http://localhost:5173/#overlay')
  else overlayWin.loadFile(path.join(__dirname, 'dist', 'index.html'), { hash: 'overlay' })
  overlayWin.on('closed', () => { overlayWin = null; overlayView = 'hidden' })
  return overlayWin
}

function showOverlay(view) {
  const o = createOverlay()
  clearTimeout(overlayTimer)
  o.setBounds(screen.getPrimaryDisplay().bounds)
  o.setAlwaysOnTop(true, 'screen-saver')
  overlayView = view
  syncMode()
  o.webContents.send('overlay:show', { view, mouse: mouseOn })
  o.showInactive()                                      // shown WITHOUT taking focus
}

function hideOverlay() {
  clearTimeout(overlayTimer)
  if (overlayView === 'hidden') return
  if (overlayView === 'switcher') { swOpen = false; sw = null; swFocused = false }
  overlayView = 'hidden'
  syncMode()
  if (overlayWin && !overlayWin.isDestroyed()) { overlayWin.webContents.send('overlay:show', { view: 'hidden' }); overlayWin.hide(); overlayWin.setFocusable(false) }   // reset the page too, or the next show reveals stale content
}

// Brief toast (e.g. "Controller Mouse: On") that never blocks clicks or steals focus.
function hud(text) {
  if (win && !win.isDestroyed() && win.isFocused()) return win.webContents.send('hud', text)
  if (overlayView === 'keyboard') return overlayWin && overlayWin.webContents.send('hud', text)
  const o = createOverlay()
  if (overlayView === 'hidden') { o.setBounds(screen.getPrimaryDisplay().bounds); o.setAlwaysOnTop(true, 'screen-saver') }
  overlayView = 'hud'
  syncMode()
  o.webContents.send('overlay:show', { view: 'hud', text, mouse: mouseOn })
  o.showInactive()
  clearTimeout(overlayTimer)
  overlayTimer = setTimeout(() => { if (overlayView === 'hud') hideOverlay() }, 1800)
}

function setMouse(on) {
  mouseOn = !!on
  syncMode()
  if (mouseOn && win && !win.isDestroyed()) { try { win.webContents.sendInputEvent({ type: 'mouseMove', x: 8, y: 8 }) } catch {} }   // make the page pick up the visible cursor
  toBoth('mouse:state', mouseOn)
  hud(`Controller Mouse: ${mouseOn ? 'On' : 'Off'}`)
  return mouseOn
}

// What the background helper sees (Xbox-style via XInput, or PlayStation / other HID pads): the launcher shows a hint if the controller
// it is using isn't one of those.
const helperPad = { connected: false, reported: false, kind: '' }
const sendHelperPad = () => { if (win && !win.isDestroyed()) win.webContents.send('pad:helper', helperPad) }
ipcMain.handle('pad:helper', () => helperPad)

function onBridge(line) {
  if (line === 'PAD 1' || line === 'PAD 0') { helperPad.reported = true; helperPad.connected = line === 'PAD 1'; if (!helperPad.connected) helperPad.kind = ''; sendHelperPad() }
  else if (line.startsWith('PADKIND ')) { helperPad.kind = line.slice(8); sendHelperPad() }
  else if (line === 'BRIDGE_FAILED') hud('Controller shortcuts unavailable. See bridge.log in the config folder.')
  else if (line === 'RETURN') { clearHold(true); returnToShell() }
  else if (line.startsWith('HOLD ')) { const [, name, pct, need] = line.split(' '); if (name === 'none') clearHold(); else showHold(name, Number(pct) || 0, Number(need) || 0) }
  else if (line === 'MOUSE_TOGGLE') setMouse(!mouseOn)
  else if (line === 'KEYBOARD') { if (overlayView !== 'keyboard') showOverlay('keyboard') }            // X while Controller Mouse is on
  else if (line === 'KEYBOARD_TOGGLE') { if (overlayView === 'keyboard') hideOverlay(); else showOverlay('keyboard') }   // hold L1 + R1 + X
  else if (line === 'SWITCH_START') { hideOverlay(); swOpen = true; bridge.windows() }
  else if (line.startsWith('WINDOWS ')) openSwitcher(line.slice(8))
  else if (line.startsWith('SWITCH_NAV ')) moveSwitcher(Number(line.slice(11)) || 0)
  else if (line === 'SWITCH_PICK') pickSwitcher()
  else if (line === 'SWITCH_CANCEL') closeSwitcher(true)
  else if (line.startsWith('NAV ')) {
    if (overlayView === 'keyboard' && overlayWin && !overlayWin.isDestroyed()) overlayWin.webContents.send('overlay:nav', line.slice(4))
  }
}

ipcMain.handle('overlay:hide', () => { hideOverlay(); return true })
ipcMain.handle('mouse:get', () => mouseOn)
ipcMain.handle('mouse:toggle', () => setMouse(!mouseOn))
ipcMain.handle('kb:type', (_e, text) => { bridge.type(String(text).slice(0, 64)); return true })
ipcMain.handle('kb:key', (_e, k) => { if (['bksp', 'enter', 'esc', 'tab'].includes(k)) bridge.key(k); return true })

// ---------- window switcher ----------
// Hold L2+R2+L3+R3: the input bridge reports the pad and THIS shows our own animated switcher (a row of app cards) in the overlay
// window. Windows itself still does the actual switching: choosing a card just activates that window. (The real Alt+Tab screen is a
// system window that nothing can be drawn over, so faking Alt+Tab behind ours would show both.)
let sw = null                          // { items, index } while the switcher is open
let swOpen = false
let swFocused = false                  // the switcher took focus, so cancelling must give it back
let swGen = 0                          // identifies one opening, so late icon loads can't touch the next one
const SW_NAMES = { chrome: 'Google Chrome', msedge: 'Microsoft Edge', firefox: 'Firefox', brave: 'Brave', opera: 'Opera', spotify: 'Spotify',
  explorer: 'File Explorer', code: 'VS Code', windowsterminal: 'Terminal', discord: 'Discord', steam: 'Steam', epicgameslauncher: 'Epic Games', notepad: 'Notepad' }
function swName(it) {
  const base = path.win32.basename(it.exe || '').replace(/\.exe$/i, '')     // these are Windows paths, whatever OS runs this
  if (!base || /^applicationframehost$/i.test(base)) return it.title
  return SW_NAMES[base.toLowerCase()] || base.charAt(0).toUpperCase() + base.slice(1)
}
const swSend = () => { if (overlayWin && !overlayWin.isDestroyed() && sw) overlayWin.webContents.send('overlay:switcher', { items: sw.items, index: sw.index }) }

function openSwitcher(b64) {
  if (!swOpen) return                                 // already cancelled / picked before the list arrived
  let list = []
  try { list = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) } catch {}
  if (!list.length) return closeSwitcher()
  const items = list.map((w) => ({ h: w.h, title: w.title, name: w.self ? 'Durv Software' : swName(w), exe: w.exe, self: !!w.self, min: !!w.min, icon: null }))
  const gen = ++swGen
  sw = { items, index: items.length > 1 ? 1 : 0, gen }  // like Alt+Tab: start on the NEXT window
  const o = createOverlay()
  clearTimeout(overlayTimer)
  o.setBounds(screen.getPrimaryDisplay().bounds)
  o.setAlwaysOnTop(true, 'screen-saver')
  const takeFocus = loadCfg().switcherTakesFocus !== false
  if (takeFocus) { bridge.saveForeground(); o.setFocusable(true) }    // remember what was in front so cancel can put it back
  overlayView = 'switcher'
  syncMode()
  o.webContents.send('overlay:show', { view: 'switcher', mouse: mouseOn })
  swSend()
  if (takeFocus) { swFocused = true; o.show(); o.moveTop(); o.focus(); bridge.focus(hwndOf(o)) }
  else o.showInactive()
  // App icons arrive one by one (the first time each is pulled out of its exe); the cards show a letter until then.
  const queue = items.filter((it) => it.exe)
  Promise.all([1, 2, 3].map(async () => {
    for (let it; (it = queue.shift()); ) {
      const icon = await iconFor(it.exe).catch(() => null)
      if (!sw || sw.gen !== gen) return
      if (icon) { it.icon = icon; swSend() }
    }
  }))
}
function closeSwitcher(restore = true) {
  const had = swFocused
  swOpen = false; sw = null; swFocused = false
  if (overlayView === 'switcher') hideOverlay()
  if (had && restore) bridge.restoreForeground()          // cancelled: hand focus straight back to what was in front
}
function moveSwitcher(dir) {
  if (!sw || !sw.items.length) return
  const n = sw.items.length
  sw.index = ((sw.index + dir) % n + n) % n
  swSend()
}
function pickSwitcher() {
  const it = sw && sw.items[sw.index]
  closeSwitcher(false)                                // (switching away, so no need to restore the old window)
  if (!it) return
  if (it.self) returnToShell()                        // choosing Durv Software = going home (with the return screen)
  else bridge.activate(it.h)
}

// ---------- hold-progress bar ----------
// While one of the hold combos is being held, the bridge reports how far along it is and this shows a small bar
// ("Return to Durv Software?" filling up) in the overlay window. Click-through, never takes focus.
let holdHideTimer = null
let holdAnim = null                        // { name, need, anchor }: what the on-screen bar is currently animating
function showHold(name, pct, need) {
  const now = Date.now()                            // read the clock first: showing the window takes a moment
  clearTimeout(holdHideTimer)                       // still holding: cancel any pending hide, so the bar never blinks
  const o = createOverlay()
  if (overlayView === 'hidden' || overlayView === 'hud') {
    clearTimeout(overlayTimer)
    o.setBounds(screen.getPrimaryDisplay().bounds)
    o.setAlwaysOnTop(true, 'screen-saver')
    overlayView = 'hold'
    syncMode()
    o.webContents.send('overlay:show', { view: 'hold', mouse: mouseOn })
    o.showInactive()
  }
  // The bar animates itself (requestAnimationFrame) from a start time ("anchor") and the total length, so it is smooth no matter how
  // irregularly these messages arrive. Send it only when a hold starts, or when our clock and the bridge's disagree noticeably.
  need = need > 0 ? need : 700
  const mine = holdAnim && holdAnim.name === name && holdAnim.need === need ? ((now - holdAnim.anchor) / need) * 100 : null
  if (mine === null || Math.abs(mine - pct) > 14) {
    holdAnim = { name, need, anchor: now - (pct / 100) * need }
    o.webContents.send('overlay:hold', holdAnim)
  }
}
function clearHold(now = false) {
  clearTimeout(holdHideTimer)
  holdAnim = null
  const done = () => {
    if (overlayWin && !overlayWin.isDestroyed()) overlayWin.webContents.send('overlay:hold', null)
    if (overlayView === 'hold') hideOverlay()
  }
  if (now) done(); else holdHideTimer = setTimeout(done, 280)   // hide a beat late: a quick re-press then just keeps the same bar
}

// ---------- return-to-home splash ----------
// Hold L1+R1+L3+R3 -> a fullscreen "returning" screen (an HTML page you can edit freely, see lib/return-screen/index.html) covers
// everything while Durv Software goes fullscreen behind it. A game <-> desktop resolution switch therefore happens out of sight.
// When the shell is really up (in front, fullscreen, display settled, page painted) the splash fades out. The game keeps running.
let returnWin = null

function returnScreenDir() {                 // <config folder>/return-screen, copied from the app the first time, then yours
  const dir = path.join(dataDir(), 'return-screen')
  try {
    fs.mkdirSync(dir, { recursive: true })
    const src = path.join(__dirname, 'lib', 'return-screen')
    for (const f of fs.readdirSync(src)) {
      const dst = path.join(dir, f)
      if (!fs.existsSync(dst)) fs.writeFileSync(dst, fs.readFileSync(path.join(src, f)))
    }
  } catch {}
  return dir
}

function createReturnWin() {
  if (returnWin && !returnWin.isDestroyed()) return returnWin
  const b = screen.getPrimaryDisplay().bounds
  returnWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    frame: false, alwaysOnTop: true, skipTaskbar: true, focusable: false, show: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: true, hasShadow: false,
    backgroundColor: '#05050b',
    webPreferences: { preload: path.join(__dirname, 'lib', 'return-preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  returnWin.setAlwaysOnTop(true, 'screen-saver')       // above the game and above the shell while it comes up
  returnWin.setIgnoreMouseEvents(true)
  returnWin.loadFile(path.join(returnScreenDir(), 'index.html')).catch(() => {})
  returnWin.on('closed', () => { returnWin = null })
  return returnWin
}

async function returnToShell() {
  if (!win || win.isDestroyed()) return
  const cfg = effCfg()
  const minimize = cfg.returnMinimizesGame !== false
  if (returning) {                                     // pressed again while it is still working: push harder instead of ignoring it
    if (!win.isFocused()) bridge.force(hwndOf(win), minimize)
    return
  }
  if (cfg.returnSplash === false) { reclaim(); bridge.force(hwndOf(win), minimize); return }
  returning = true
  const t0 = Date.now()
  const minMs = Number(cfg.returnMinMs) >= 0 ? Number(cfg.returnMinMs) : 1100
  const outMs = Number(cfg.returnOutMs) >= 0 ? Number(cfg.returnOutMs) : 450
  let lastMetrics = Date.now()
  let coverTimer = null
  let tries = 0
  const cover = () => {                                // the display mode changed underneath us
    lastMetrics = Date.now()
    if (returnWin && !returnWin.isDestroyed()) fitWindow(returnWin, 0, 10)
  }
  try {
    const r = createReturnWin()
    hideOverlay()
    r._fitCount = 0
    r.setBounds(screen.getPrimaryDisplay().bounds)
    r.setFullScreen(true)                              // real fullscreen (like the shell): covers the whole screen, taskbar included
    r.setAlwaysOnTop(true, 'screen-saver')
    screen.on('display-metrics-changed', cover)
    coverTimer = setInterval(() => fitWindow(r, 300, 8), 100)      // the display mode changes under us: keep covering all of it
    r.webContents.send('return:start', { outMs })
    r.showInactive()
    // Bring the shell up BEHIND the splash (no fade: the splash is hiding the switch), and keep trying until it really is in front.
    raiseShell({ fade: false })
    bridge.force(hwndOf(win), false)                   // the strongest grab, straight away
    win.webContents.send('return:cover')               // the launcher page hides itself under the splash...
    win.webContents.send('shell:returned')
    sys.status().catch(() => {})
    let lastTry = Date.now()
    while (Date.now() - t0 < 9000) {
      await sleep(100)
      if (!win || win.isDestroyed()) break
      const focused = win.isFocused()
      if (focused && shellFits() && Date.now() - lastMetrics > 450 && Date.now() - t0 >= minMs) break
      if (!focused && tries < 12 && Date.now() - lastTry > 400) {     // not in front yet: try again, getting firmer each time
        lastTry = Date.now(); tries++
        bridge.force(hwndOf(win), minimize && tries >= 3)             // from the 3rd try on, minimize whatever is in the way
        win.show(); win.moveTop(); win.focus()
      }
    }
    bridge.note(`return: focused=${win && !win.isDestroyed() && win.isFocused()} fits=${shellFits()} tries=${tries} ms=${Date.now() - t0}`)
    // ...and make sure the page has really painted a frame, so the reveal is never a black / stale one.
    try { await Promise.race([win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'), sleep(1200)]) } catch {}
    if (r && !r.isDestroyed()) {
      win.webContents.send('return:reveal', { outMs })  // ...and fades back in while the splash fades out: one smooth crossfade
      r.webContents.send('return:end', { outMs })
      await sleep(outMs)
      r.hide()
    }
  } catch (e) {
    console.error('[return]', e)
    if (returnWin && !returnWin.isDestroyed()) returnWin.hide()
  } finally {
    clearInterval(coverTimer)
    screen.removeListener('display-metrics-changed', cover)
    if (win && !win.isDestroyed()) win.webContents.send('return:reveal', { outMs: 0 })     // never leave the launcher hidden
    returning = false
    if (win && !win.isDestroyed() && win.getOpacity() < 1) win.setOpacity(1)
  }
}

// Custom cursors. They live in <config folder>/cursors so you can replace any of them (a .cur, or an animated .ani for loading).
// The defaults are copied there the first time. The Windows cursors come back when Durv Software closes.
const CURSORS = [                   // [Windows cursor, files to try in order]
  ['arrow', ['arrow.cur']], ['hand', ['hand.cur']], ['ibeam', ['ibeam.cur']],
  ['wait', ['loading.ani', 'loading.cur']], ['working', ['loading.ani', 'loading.cur']],
]
function cursorFiles() {
  try {
    const dir = path.join(dataDir(), 'cursors')
    fs.mkdirSync(dir, { recursive: true })
    for (const f of ['arrow.cur', 'hand.cur', 'ibeam.cur', 'loading.ani', 'loading.cur']) {
      const dst = path.join(dir, f)
      if (!fs.existsSync(dst)) fs.writeFileSync(dst, fs.readFileSync(path.join(__dirname, 'lib', 'cursors', f)))
    }
    return CURSORS
      .map(([name, files]) => ({ name, paths: files.map((f) => path.join(dir, f)).filter((p) => fs.existsSync(p)).join('|') }))
      .filter((c) => c.paths)
  } catch { return [] }
}

// Is a URL scheme (e.g. com.epicgames.launcher) actually registered in Windows?
const protocolRegistered = (scheme) => new Promise((res) =>
  execFile('reg', ['query', `HKCR\\${scheme}\\shell\\open\\command`], { windowsHide: true }, (err) => res(!err)))

// ---------- running-game detection ----------
const procRunning = (name) => new Promise((res) => {
  if (!/^[\w.\- ]+$/.test(name)) return res(false)
  execFile('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/NH'], { windowsHide: true }, (_e, out = '') => res(String(out).toLowerCase().includes(name.toLowerCase())))
})
// Steam keeps the running game's id in the registry.
const steamRunning = (appid) => new Promise((res) => {
  execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'RunningAppID'], { windowsHide: true }, (_e, out = '') => {
    const m = /0x([0-9a-f]+)/i.exec(String(out))
    res(!!m && parseInt(m[1], 16) === Number(appid))
  })
})

// Polls until the game has appeared and then disappeared; onEnd gets the time it first appeared.
function watch(isRunning, onEnd, graceSec = 90) {
  let seenAt = null, waited = 0
  const timer = setInterval(async () => {
    const r = await isRunning()
    if (r) { if (!seenAt) seenAt = Date.now() }
    else if (seenAt || (waited += 2) > graceSec) { clearInterval(timer); onEnd(seenAt) }
  }, 2000)
}

const stat = {
  launch(id) { const s = J.read(P.stats(), {}); s[id] = { ...(s[id] || {}), last: Date.now(), count: ((s[id] || {}).count || 0) + 1 }; J.write(P.stats(), s) },
  play(id, sec) { const s = J.read(P.stats(), {}); s[id] = { ...(s[id] || {}), sec: ((s[id] || {}).sec || 0) + Math.round(sec) }; J.write(P.stats(), s) },
}

// ---------- launch screen: keep the shell up until the game's window is really there ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let launchToken = null
let lastLaunchAt = 0
const sendGame = (state) => { if (win && !win.isDestroyed()) win.webContents.send('shell:game', { state }) }

// Resolves to 'ready' | 'timeout' | 'cancelled'. Never throws.
async function waitForGame(g, proc, token, isRunning) {
  const t0 = Date.now()
  const limit = g.type === 'steam' || g.type === 'epic' || g.shortcutKind === 'url' ? 120000 : 60000      // store links can take a while
  const needsRunning = g.type === 'steam' && g.appid          // Steam pops its own windows first: wait until the game itself is up
  let fgHits = 0, helperErrors = 0
  while (!token.cancelled && Date.now() - t0 < limit) {
    await sleep(700)
    if (token.cancelled) break
    let st = null
    try { st = await sys.windowState(proc || null); helperErrors = 0 } catch { helperErrors += 1 }
    if (!st) {                                                  // no helper (not Windows / PowerShell blocked): old behaviour, a short fixed wait
      if (helperErrors >= 3 && Date.now() - t0 > 3500) return 'ready'
      continue
    }
    const otherFg = st.fgPid > 0 && st.fgPid !== process.pid
    let up = false
    if (needsRunning) up = (await isRunning().catch(() => false)) && otherFg
    else if (proc) up = !!st.visible
    else { fgHits = otherFg ? fgHits + 1 : 0; up = fgHits >= 2 && Date.now() - t0 > 1500 }
    if (up) { await sleep(700); return token.cancelled ? 'cancelled' : 'ready' }    // let it finish switching to fullscreen
  }
  return token.cancelled ? 'cancelled' : 'timeout'
}

// ---------- IPC ----------
const POWER = {
  shutdown: 'shutdown /s /f /t 0',
  restart: 'shutdown /r /f /t 0',
  sleep: 'rundll32.exe powrprof.dll,SetSuspendState 0,1,0',
  desktop: 'start "" explorer.exe',
}
const safeId = (id) => typeof id === 'string' && /^[\w-]+$/.test(id)

ipcMain.handle('lib:state', async () => {
  const cfg = loadCfg()
  if (cfg.setupComplete && !didScan) { didScan = true; await scan(cfg) }
  return pack()
})
ipcMain.handle('lib:rescan', async () => { await scan(loadCfg()); return pack() })

ipcMain.handle('cfg:patch', async (_e, patch) => {
  const cfg = loadCfg()
  if (['recent', 'playtime', 'name'].includes(patch?.sort)) cfg.sort = patch.sort
  if (typeof patch?.importSteam === 'boolean') { cfg.importSteam = patch.importSteam; J.write(P.cfg(), cfg); await scan(cfg) }
  J.write(P.cfg(), cfg)
  return pack()
})

ipcMain.handle('setup:defaults', () => ['D:\\Games', 'D:\\Game', 'D:\\Games Library', 'D:\\'].find((d) => fs.existsSync(d)) || null)

ipcMain.handle('cfg:setFolder', async (_e, folder) => {
  const cfg = loadCfg()
  if (folder && fs.existsSync(folder)) cfg.gamesFolders = [folder]
  cfg.setupComplete = true
  J.write(P.cfg(), cfg)
  didScan = true
  await scan(cfg)
  return pack()
})

ipcMain.handle('fs:start', (_e, mode) => {
  if (mode === 'image') return app.getPath('pictures')
  return ['D:\\Games', 'D:\\'].find((d) => fs.existsSync(d)) || ''
})

ipcMain.handle('fs:list', async (_e, dir, mode) => {
  if (!dir) {
    const drives = []
    for (const l of 'CDEFGHIJKLMNOPQRSTUVWXYZ') { const d = `${l}:\\`; if (fs.existsSync(d)) drives.push({ name: d, path: d, dir: true }) }
    return { dir: '', parent: '', entries: drives }
  }
  let ents = []
  try { ents = await fsp.readdir(dir, { withFileTypes: true }) } catch {}
  const entries = ents
    .filter((e) => !e.name.startsWith('.') && !e.name.startsWith('$') && e.name !== 'System Volume Information' && (e.isDirectory() || (mode === 'image' && IMG.test(e.name))))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name), dir: e.isDirectory() }))
    .sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name))
    .slice(0, 500)
  const parent = path.dirname(dir)
  return { dir, parent: parent === dir ? '' : parent, entries }
})

ipcMain.handle('art:set', async (_e, id, kind, src) => {
  if (!safeId(id) || !['tile', 'wallpaper'].includes(kind) || typeof src !== 'string' || !IMG.test(src) || !fs.existsSync(src)) return pack()
  const ov = J.read(P.ov(), {})
  const o = (ov[id] = ov[id] || {})
  const name = `${id}-${kind}-${Date.now()}${path.extname(src).toLowerCase()}`
  await fsp.copyFile(src, path.join(P.art(), name))
  if (o[kind] && !path.isAbsolute(o[kind])) fsp.unlink(path.join(P.art(), path.basename(o[kind]))).catch(() => {})
  o[kind] = name
  J.write(P.ov(), ov)
  return pack()
})

ipcMain.handle('art:reset', async (_e, id) => {
  if (!safeId(id)) return pack()
  const ov = J.read(P.ov(), {})
  const o = ov[id] || {}
  for (const k of ['tile', 'wallpaper']) if (o[k] && !path.isAbsolute(o[k])) fsp.unlink(path.join(P.art(), path.basename(o[k]))).catch(() => {})
  delete o.tile; delete o.wallpaper
  ov[id] = o
  J.write(P.ov(), ov)
  return pack()
})

const patchOverride = (id, fn) => {
  if (!safeId(id)) return
  const ov = J.read(P.ov(), {})
  ov[id] = fn(ov[id] || {})
  J.write(P.ov(), ov)
}
ipcMain.handle('game:hide', async (_e, id) => { patchOverride(id, (o) => ({ ...o, hidden: true })); return pack() })
ipcMain.handle('game:favorite', async (_e, id) => { patchOverride(id, (o) => ({ ...o, favorite: !o.favorite })); return pack() })

ipcMain.handle('theme:set', (_e, t) => {
  const HEX = /^#[0-9a-f]{6}$/i
  if (!t || !HEX.test(t.primary) || !HEX.test(t.secondary)) return false
  J.write(P.theme(), { preset: String(t.preset || 'custom').slice(0, 20), primary: t.primary, secondary: t.secondary, hints: t.hints === 'always' ? 'always' : 'auto', sounds: t.sounds !== false })
  return true
})

// Everything the UI needs before the first frame: theme (for the startup animation), PIN state, profile.
ipcMain.handle('boot:get', () => {
  const cfg = loadCfg()
  return {
    theme: loadTheme(),
    config: { startupAnimation: cfg.startupAnimation, startupSound: cfg.startupSound, setupComplete: cfg.setupComplete },
    safeMode,
    version: app.getVersion(),
    security: security.status(),
    profile: profileOut(),
  }
})

// ----- PIN lock -----
ipcMain.handle('pin:status', () => security.status())
ipcMain.handle('pin:verify', (_e, pin) => security.verify(pin))
ipcMain.handle('pin:set', (_e, pin, current) => ({ ...security.set(pin, current), security: security.status() }))
ipcMain.handle('pin:clear', (_e, current) => ({ ...security.clear(current), security: security.status() }))
ipcMain.handle('pin:skip', () => { security.skipPrompt(); return security.status() })
ipcMain.handle('pin:lock', () => { security.lock(); return security.status() })

// ----- profile: picture, name, wallpaper -----
const dropOldArt = (name) => { if (name && !path.isAbsolute(name)) fsp.unlink(path.join(P.art(), path.basename(name))).catch(() => {}) }
ipcMain.handle('profile:setImage', async (_e, kind, src) => {
  if (!['avatar', 'wallpaper'].includes(kind) || typeof src !== 'string' || !IMG.test(src) || !fs.existsSync(src)) return pack()
  const prof = loadProfile()
  const stamp = Date.now()
  let name = `profile-${kind}-${stamp}${path.extname(src).toLowerCase()}`
  let done = false
  if (kind === 'avatar') {                                      // centre-crop to a square and shrink: keeps the top bar light
    try {
      const img = nativeImage.createFromPath(src)
      const { width, height } = img.getSize()
      if (width && height) {
        const side = Math.min(width, height)
        const sq = img.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
        name = `profile-avatar-${stamp}.png`
        await fsp.writeFile(path.join(P.art(), name), (side > 384 ? sq.resize({ width: 384, height: 384, quality: 'best' }) : sq).toPNG())
        done = true
      }
    } catch {}
  }
  if (!done) await fsp.copyFile(src, path.join(P.art(), name))   // formats nativeImage can't read (webp, gif) are copied as they are
  dropOldArt(prof[kind])
  prof[kind] = name
  J.write(P.profile(), prof)
  return pack()
})
ipcMain.handle('profile:clear', async (_e, kind) => {
  if (!['avatar', 'wallpaper'].includes(kind)) return pack()
  const prof = loadProfile()
  dropOldArt(prof[kind]); prof[kind] = null
  J.write(P.profile(), prof)
  return pack()
})
ipcMain.handle('profile:setName', async (_e, name) => {
  const clean = String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 16)
  if (clean) J.write(P.profile(), { ...loadProfile(), name: clean })
  return pack()
})

// ----- music: control whatever is playing + start a streaming app in the background -----
const MUSIC = {
  spotify: { name: 'Spotify', app: 'Spotify', scheme: 'spotify', web: 'https://open.spotify.com' },
  apple: { name: 'Apple Music', app: 'Apple Music', scheme: 'music', web: 'https://music.apple.com' },
  ytmusic: { name: 'YouTube Music', app: null, scheme: null, web: 'https://music.youtube.com' },
}
// ----- Windows shell (Explorer) -----
// When Durv Software is the Windows shell there is no Explorer, and the Store music apps need one. Start it and wait for the
// taskbar window to exist before launching anything. We remember that we started it so "Close music" can stop it again.
let startedExplorer = false
async function ensureWindows() {
  if (process.platform !== 'win32') return
  if (!(await procRunning('explorer.exe'))) {
    spawn('explorer.exe', [], { detached: true, stdio: 'ignore' }).unref()
    startedExplorer = true
  }
  const t0 = Date.now()
  while (Date.now() - t0 < 25000) {
    const r = await sys.shellReady().catch(() => null)
    if (!r) { await sleep(3000); return }          // helper unavailable: fixed wait instead
    if (r.ready) { await sleep(1500); return }     // taskbar is up; give the shell a moment to settle
    await sleep(500)
  }
}

const killProc = (name) => new Promise((res) =>
  execFile('taskkill', ['/F', '/T', '/IM', name], { windowsHide: true }, (err) => res(!err)))
const MUSIC_PROCS = ['Spotify.exe', 'AppleMusic*', 'Apple Music*']

ipcMain.handle('media:get', () => sys.media().catch(() => ({ active: false })))
ipcMain.handle('media:cmd', (_e, action) => sys.mediaCmd(action).catch(() => ({ active: false })))
ipcMain.handle('music:open', async (_e, id) => {
  const m = MUSIC[id]
  if (!m) return { ok: false, error: 'Unknown service' }
  const openedAt = Date.now()
  let via = null
  try {
    if (m.app) await ensureWindows()          // Windows (Explorer) must be up before a music app is started
    const found = m.app ? await sys.findApp(m.app).catch(() => null) : null
    if (found && found.id) { spawn('explorer.exe', [`shell:AppsFolder\\${found.id}`], { detached: true, stdio: 'ignore' }).unref(); via = 'app' }
    else if (m.scheme && await protocolRegistered(m.scheme)) { shell.openExternal(`${m.scheme}:`); via = 'protocol' }
    else { shell.openExternal(m.web); via = 'web' }
  } catch { return { ok: false, error: `Could not open ${m.name}` } }
  // These apps grab the screen when they start. Take it back, unless a game was launched in the meantime.
  for (const ms of [2500, 6000]) setTimeout(() => { if (lastLaunchAt < openedAt) bringBack() }, ms)
  return { ok: true, via, name: m.name }
})

ipcMain.handle('music:close', async () => {
  let closed = false
  for (const name of MUSIC_PROCS) if (await killProc(name)) closed = true
  let explorer = false
  if (startedExplorer && loadCfg().closeExplorerWithMusic !== false) {      // never touch an Explorer that was already the user's desktop
    explorer = await killProc('explorer.exe')
    startedExplorer = false
  }
  bringBack()
  return { ok: true, closed, explorer }
})

ipcMain.handle('launch:cancel', () => { if (launchToken) launchToken.cancelled = true; return true })

ipcMain.handle('sys:openConfig', () => shell.openPath(dataDir()))
ipcMain.handle('sys:openSettings', (_e, page) => {
  const url = { bluetooth: 'ms-settings:bluetooth', wifi: 'ms-settings:network-wifi', sound: 'ms-settings:sound' }[page]
  if (url) shell.openExternal(url)
})
ipcMain.handle('sys:status', () => sys.status())
ipcMain.handle('sys:volume', (_e, v) => sys.setVolume(v))
ipcMain.handle('sys:mute', (_e, m) => sys.setMute(m))
ipcMain.handle('sys:volKey', (_e, key, times) => sys.volKey(key, times))
ipcMain.handle('sys:brightness', (_e, v) => sys.setBrightness(v))
ipcMain.handle('sys:radio', (_e, kind, on) => sys.setRadio(kind, on))
ipcMain.handle('sys:btDevices', () => sys.btDevices())
ipcMain.handle('sys:btBattery', () => sys.btBattery())
ipcMain.handle('sys:wifiScan', () => sys.wifiScan())
ipcMain.handle('sys:wifiConnect', (_e, ssid, pw, auth) => sys.wifiConnect(ssid, pw, auth))

ipcMain.handle('app:launch', async (_e, id) => {
  if (!security.isUnlocked()) return { ok: false, error: 'Locked' }
  const g = library.find((a) => a.id === id)
  if (!g) return { ok: false, error: 'Unknown app' }
  const isExe = /\.exe$/i.test(g.target || '')
  const viaShortcut = !!g.shortcut && fs.existsSync(g.shortcut)      // the shortcut is the preferred way to start it (see launchPriority)
  if (g.type === 'exe' && isExe && !viaShortcut && !fs.existsSync(g.target)) return { ok: false, error: `Not found: ${path.basename(g.target)}. Was it moved or uninstalled?` }

  const proc = g.processName || (isExe ? path.basename(g.target) : null)
  const spawnExe = () => {
    const child = spawn(g.target, g.args || [], { detached: true, stdio: 'ignore', cwd: path.dirname(g.target) })
    child.on('error', reclaim)
    child.unref()
  }
  let isRunning = proc ? () => procRunning(proc) : null

  if (viaShortcut) {
    // Run the shortcut exactly as Windows would (its arguments, working folder, run-as-admin, store link...).
    const err = await shell.openPath(g.shortcut)
    if (err && /\.url$/i.test(g.shortcut)) {
      const url = ((/^URL=(.+)$/im.exec(fs.readFileSync(g.shortcut, 'utf8')) || [])[1] || '').trim()
      if (url) shell.openExternal(url); else return { ok: false, error: `Couldn't open the shortcut: ${err}` }
    } else if (err) {
      if (isExe && fs.existsSync(g.target)) spawnExe()                // the shortcut is broken: fall back to the exe
      else return { ok: false, error: `Couldn't open the shortcut: ${err}` }
    }
  } else if (g.type === 'steam') {
    shell.openExternal(g.target)
    if (g.appid) isRunning = () => steamRunning(g.appid)
  } else if (g.type === 'url') shell.openExternal(g.target)
  else if (g.type === 'epic') {
    if (await protocolRegistered('com.epicgames.launcher')) shell.openExternal(g.launch)   // Epic games must start through the launcher
    else if (isExe && fs.existsSync(g.target)) spawnExe()
    else return { ok: false, error: 'Epic Games Launcher is not installed' }
  } else if (g.type === 'uwp') spawn('explorer.exe', [`shell:AppsFolder\\${g.target}`], { detached: true, stdio: 'ignore' }).unref()
  else if (g.type === 'cmd') exec(g.target)
  else spawnExe()

  stat.launch(g.id)
  if (isRunning) watch(isRunning, (seenAt) => { if (seenAt) stat.play(g.id, (Date.now() - seenAt) / 1000); reclaim() })
  // Keep the shell (and its loading screen) on screen until the game's own window shows up, then step aside.
  if (launchToken) launchToken.cancelled = true
  const token = (launchToken = { cancelled: false })
  lastLaunchAt = Date.now()
  waitForGame(g, proc, token, isRunning || (async () => false)).then((r) => {
    if (launchToken === token) launchToken = null
    if (r === 'ready') { sendGame('ready'); if (loadCfg().minimizeOnLaunch) setTimeout(() => win && !win.isDestroyed() && win.minimize(), 600) }
    else if (r === 'timeout') sendGame('timeout')
  })
  return { ok: true }
})

ipcMain.handle('system:power', (_e, action) => {
  if (action === 'quit') { app.quit(); return { ok: true } }
  const cmd = POWER[action]
  if (!cmd) return { ok: false }
  exec(cmd, (err) => err && console.error('[power]', action, err.message))
  return { ok: true }
})

// ---------- recovery: never get locked out ----------
// If Durv Software is your Windows shell and it keeps failing at startup, you would be left with a blank screen. So: every start is
// counted, and a start only counts as "good" once the launcher has been up for a few seconds (or you quit it normally). After three
// bad starts in a row, the next start is SAFE MODE: the Windows desktop is started alongside, and the risky extras (controller
// helper, custom cursors, return screen) stay off for that run. A global shortcut, Ctrl+Alt+Shift+E, always exits to Windows.
const BOOT_FILE = () => path.join(dataDir(), 'boot-state.json')
function bootGuard() {
  const st = J.read(BOOT_FILE(), { unhealthy: 0 })
  safeMode = (st.unhealthy || 0) >= 3
  J.write(BOOT_FILE(), { ...st, unhealthy: (st.unhealthy || 0) + 1, lastStart: new Date().toISOString() })
}
const markHealthy = () => { try { J.write(BOOT_FILE(), { unhealthy: 0, lastHealthy: new Date().toISOString() }) } catch {} }
async function startWindowsDesktop() {
  if (process.platform !== 'win32') return
  if (!(await procRunning('explorer.exe'))) spawn('explorer.exe', [], { detached: true, stdio: 'ignore' }).unref()
}
async function exitToWindows() { await startWindowsDesktop(); app.quit() }
ipcMain.on('shell:ready', () => { setTimeout(markHealthy, 8000) })        // the launcher page loaded and has been up for 8 s: that was a good start
ipcMain.handle('app:exitToWindows', () => { exitToWindows(); return true })

// ---------- diagnostics: one file you can attach to a bug report ----------
async function exportDiagnostics() {
  const lines = []
  const add = (k, v) => lines.push(`${k}: ${v}`)
  const tail = (f, n) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).slice(-n).join('\n') } catch { return '(none)' } }
  add('Durv Software', app.getVersion())
  add('Electron / Chromium / Node', `${process.versions.electron} / ${process.versions.chrome} / ${process.versions.node}`)
  add('Windows', `${os.type()} ${os.release()} ${os.arch()}`)
  add('Mode', `${isDev ? 'development' : 'installed'}${safeMode ? ', SAFE MODE' : ''}`)
  add('Controller helper', `${bridge.mode()} (ready: ${bridge.isReady()})`)
  add('Displays', screen.getAllDisplays().map((d) => `${d.size.width}x${d.size.height} @${d.scaleFactor}x${d.id === screen.getPrimaryDisplay().id ? ' (primary)' : ''}`).join(', '))
  add('Explorer running', await procRunning('explorer.exe'))
  const cfg = loadCfg()
  add('Library', `${(await pack()).games?.length ?? '?'} entries`)
  lines.push('', '--- config.json ---', JSON.stringify(cfg, null, 2))
  lines.push('', '--- boot-state.json ---', JSON.stringify(J.read(BOOT_FILE(), {}), null, 2))
  lines.push('', '--- bridge.log (last 200 lines) ---', tail(path.join(dataDir(), 'bridge.log'), 200))
  let user = ''
  try { user = os.userInfo().username } catch {}
  const text = redact(lines.join('\n'), { user, host: os.hostname() })     // keep personal names out of the file (the PIN is in security.json, never included)
  const file = path.join(dataDir(), `diagnostics-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.txt`)
  fs.writeFileSync(file, text)
  shell.showItemInFolder(file)
  return { ok: true, file }
}
ipcMain.handle('diag:export', () => exportDiagnostics().catch((e) => ({ ok: false, error: String(e && e.message || e) })))

// ---------- settings: only these keys, only these values ----------
const OPTION_RULES = {
  launchPriority: (v) => (Array.isArray(v) && v.length && v.length <= 2 && v.every((k) => k === 'shortcut' || k === 'exe') ? v : undefined),
  cursorSize: (v) => ([32, 48, 64, 96, 128, 256].includes(Number(v)) ? Number(v) : undefined),
  customCursor: (v) => (typeof v === 'boolean' ? v : undefined),
  returnSplash: (v) => (typeof v === 'boolean' ? v : undefined),
  switcherTakesFocus: (v) => (typeof v === 'boolean' ? v : undefined),
  returnMinimizesGame: (v) => (typeof v === 'boolean' ? v : undefined),
  inputBridge: (v) => (typeof v === 'boolean' ? v : undefined),
  padFallback: (v) => (typeof v === 'boolean' ? v : undefined),
  controlsSeen: (v) => (typeof v === 'boolean' ? v : undefined),
}
ipcMain.handle('cfg:set', async (_e, key, value) => {
  const rule = OPTION_RULES[key]
  const v = rule ? rule(value) : undefined
  if (v === undefined) return pack()
  const cfg = loadCfg()
  cfg[key] = v
  J.write(P.cfg(), cfg)
  if (key === 'launchPriority') await scan(cfg)           // a different shortcut / exe choice for every game
  return pack()
})
// A bad setting must never be a dead end: back the file up and start from the defaults.
ipcMain.handle('cfg:reset', async () => {
  try { if (fs.existsSync(P.cfg())) fs.copyFileSync(P.cfg(), path.join(dataDir(), `config.backup-${Date.now()}.json`)) } catch {}
  const keep = (({ gamesFolders, setupComplete }) => ({ gamesFolders, setupComplete }))(loadCfg())     // your games folder stays
  J.write(P.cfg(), { ...DEFAULT_CONFIG, ...keep })
  await scan(loadCfg())
  return pack()
})

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', reclaim)
  app.on('before-quit', () => { markHealthy(); globalShortcut.unregisterAll(); bridge.stop(); sys.stop() })
  app.on('session-end', markHealthy)                // Windows shutting down: that is a clean exit too
  app.whenReady().then(() => {
    ensureFiles()
    if (!isDev) bootGuard()                          // counts this start; safeMode after three bad ones in a row
    if (safeMode) startWindowsDesktop()               // make sure there is a desktop to fall back to
    globalShortcut.register('CommandOrControl+Alt+Shift+E', exitToWindows)       // the emergency exit: always works, even if the UI is stuck
    sys.init(dataDir())
    security.init(dataDir())
    sys.status().catch(() => {})     // warm up the helper so the first menu open is instant
    protocol.handle('art', (req) => {
      const v = decodeURIComponent(new URL(req.url).pathname.slice(1))
      const file = path.isAbsolute(v) ? v : path.join(P.art(), path.basename(v))
      if (!IMG.test(file)) return new Response('forbidden', { status: 403 })
      return net.fetch(pathToFileURL(file).toString())
    })
    createWindow()
    createOverlay()                  // created hidden, so the first L1 + R1 + X is instant
    let metricsTimer = null
    screen.on('display-metrics-changed', () => {      // a game changed (or restored) the display mode
      clearTimeout(metricsTimer)
      metricsTimer = setTimeout(() => { if (win && !win.isDestroyed() && (returning || win.isFocused())) fitShell() }, 350)
    })
    const cfg = effCfg()
    if (cfg.inputBridge !== false) bridge.start(dataDir(), { pid: process.pid, padFallback: cfg.padFallback, returnHoldMs: cfg.returnHoldMs, comboHoldMs: cfg.overlayHoldMs, switcherHoldMs: cfg.switcherHoldMs, debug: cfg.bridgeDebug, cursors: cfg.customCursor !== false ? cursorFiles() : [], cursorSize: cfg.cursorSize }, onBridge)
  })
  app.on('window-all-closed', () => app.quit())
}
