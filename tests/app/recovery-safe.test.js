// Three bad starts in a row -> the next start is SAFE MODE: risky extras off (without touching saved settings), explanation shown.
const T = require('./_harness')
T.run(async () => {
  const win = T.shellWin()
  const boot = await win.webContents.executeJavaScript('window.shell.boot()')
  T.check('the launcher is told it is in safe mode', boot.safeMode === true)
  T.check('safe mode: the controller helper is NOT started', !T.rec.some((r) => r[0] === 'start'), T.rec)
  T.check('safe mode: the start is counted (3 -> 4)', T.readJson('boot-state.json', {}).unhealthy === 4, T.readJson('boot-state.json', {}))
  const cfg = T.readJson('config.json', {})
  T.check('safe mode never rewrites your saved settings', cfg.inputBridge !== false && cfg.returnSplash !== false && cfg.customCursor !== false, cfg)
  await T.sleep(6500)                                                       // the startup animation, then the notice
  const text = await T.text(win)
  T.check('an explanation screen appears first, before anything else', /safe mode/i.test(text) && /did not start properly/i.test(text) && /exit to windows/i.test(text), text.slice(0, 300))
}, { before: () => { T.writeJson('boot-state.json', { unhealthy: 3 }); T.writeJson('config.json', { setupComplete: true, gamesFolders: [], importSteam: false, showSteam: false }) }, settle: 4500 })
