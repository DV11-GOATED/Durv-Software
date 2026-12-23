// A normal start: helper starts, the start counts as good after a few seconds or on a clean quit, and the emergency exit key is registered.
const T = require('./_harness')
const { app, globalShortcut } = require('electron')
T.run(async () => {
  T.check('normal start: the controller helper is started', T.rec.some((r) => r[0] === 'start'))
  T.check('the start is counted (1 -> 2)', T.readJson('boot-state.json', {}).unhealthy === 2, T.readJson('boot-state.json', {}))
  T.check('Ctrl+Alt+Shift+E (exit to Windows) is registered', globalShortcut.isRegistered('CommandOrControl+Alt+Shift+E'))
  await T.sleep(9000)
  T.check('a start that stays up for a few seconds counts as good (counter back to 0)', T.readJson('boot-state.json', {}).unhealthy === 0, T.readJson('boot-state.json', {}))
  T.writeJson('boot-state.json', { unhealthy: 2 })
  await new Promise((res) => { app.once('quit', res); app.quit() })
  T.check('a normal quit also counts as good', T.readJson('boot-state.json', {}).unhealthy === 0, T.readJson('boot-state.json', {}))
}, { before: () => { T.writeJson('boot-state.json', { unhealthy: 1 }); T.writeJson('config.json', { setupComplete: true, gamesFolders: [], importSteam: false, showSteam: false }) } })
