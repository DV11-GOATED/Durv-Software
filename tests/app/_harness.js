// Shared setup for the real-app tests (these run the actual main.js inside Electron):
//  - a private, throw-away config folder, so nothing touches your real settings
//  - a stand-in for the Windows-only controller helper that records what the app asks of it, and lets a test inject controller events
//  - tiny assertions that print PASS / FAIL lines for tests/run.js
const Module = require('module')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { app, BrowserWindow } = require('electron')
const { assertTemp } = require('../safe-dir')

app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'durv-test-'))
process.env.DURV_DATA_DIR = path.join(sandbox, 'userData')     // main.js honours this
fs.mkdirSync(process.env.DURV_DATA_DIR, { recursive: true })
app.setPath('userData', process.env.DURV_DATA_DIR)

const T = module.exports
T.root = path.join(__dirname, '..', '..')
T.sandbox = sandbox
T.userData = app.getPath('userData')
T.rec = []                                    // everything the app asked the helper to do: [name, ...args]
T.startOpts = null
T.fails = []
T.sleep = (ms) => new Promise((r) => setTimeout(r, ms))
T.writeJson = (file, obj) => fs.writeFileSync(path.join(T.userData, file), JSON.stringify(obj))
T.readJson = (file, d) => { try { return JSON.parse(fs.readFileSync(path.join(T.userData, file), 'utf8')) } catch { return d } }

const rec = (name) => (...a) => { T.rec.push([name, ...a, Date.now()]) }
T.fakeBridge = {
  start(dir, opts, handler) { T.handler = handler; T.startOpts = opts; T.rec.push(['start']) },
  stop() {}, setMode: rec('mode'), setShell() {}, focus: rec('focus'), saveForeground: rec('save'), restoreForeground: rec('restore'),
  type: rec('type'), key: rec('key'), switcher() {}, clickWindow: rec('click'), windows: rec('windows'), activate: rec('activate'),
  force: rec('force'), note: rec('note'), isReady: () => true, mode: () => 'fake',
}
const realLoad = Module._load
Module._load = function (request, parent, ...rest) { return request === './lib/inputbridge' ? T.fakeBridge : realLoad.call(this, request, parent, ...rest) }

T.check = (name, cond, extra) => {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || extra === undefined ? '' : '   -> ' + JSON.stringify(extra)))
  if (!cond) T.fails.push(name)
}
T.find = (pred) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && pred(w))
T.shellWin = () => T.find((w) => w.webContents.getURL().includes('index.html') && !w.webContents.getURL().includes('#overlay'))
T.overlayWin = () => T.find((w) => w.webContents.getURL().includes('#overlay'))
T.splashWin = () => T.find((w) => w.webContents.getURL().includes('return-screen'))
T.text = (w) => w.webContents.executeJavaScript('document.body.innerText')
T.fire = (line) => T.handler(line)            // pretend the helper sent this line (e.g. 'RETURN', 'HOLD home 40 700')
T.b64 = (o) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64')

// T.run(fn): start the app (main.js), wait for the windows to settle, run the test, print the verdict, exit with the right code.
T.run = (fn, { settle = 4500, timeout = 120000, before } = {}) => {
  process.on('uncaughtException', (e) => { console.log('UNCAUGHT', e && e.stack); T.fails.push('uncaught exception') })
  process.on('unhandledRejection', (e) => { console.log('UNHANDLED', e && e.stack); T.fails.push('unhandled rejection') })
  if (before) before()                       // e.g. put a boot-state.json or config.json in place before the app starts
  require(path.join(T.root, 'main.js'))
  try { assertTemp(app.getPath('userData')) } catch (e) { console.log('TEST ERROR', e.message); process.exit(3) }     // before the app is ready, so nothing has been written
  setTimeout(() => { console.log('TIMEOUT'); app.exit(2) }, timeout)
  app.whenReady().then(async () => {
    await T.sleep(settle)
    try { await fn() } catch (e) { console.log('TEST ERROR', e && e.stack); T.fails.push('test error: ' + (e && e.message)) }
    console.log(T.fails.length ? 'FAILURES: ' + T.fails.length + '\n - ' + T.fails.join('\n - ') : 'ALL PASSED')
    app.exit(T.fails.length ? 1 : 0)
  })
}
