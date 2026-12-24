// Settings are validated (only known keys, only sensible values), reset keeps your games folder and a backup, diagnostics redact the user name.
const T = require('./_harness')
const fs = require('fs')
const path = require('path')
const { shell } = require('electron')
shell.showItemInFolder = () => {}

T.run(async () => {
  const win = T.shellWin()
  const call = (js) => win.webContents.executeJavaScript(js)
  const cfg = () => T.readJson('config.json', {})
  const live = async () => (await call('window.shell.state().then((s) => JSON.stringify(s.config))').then(JSON.parse))     // saved values + defaults

  await call('window.shell.setOption("cursorSize", 999)')
  T.check('an out-of-range cursor size is refused', (await live()).cursorSize === 64, cfg().cursorSize)
  await call('window.shell.setOption("cursorSize", 96)')
  T.check('a valid cursor size is saved', cfg().cursorSize === 96)
  await call('window.shell.setOption("launchPriority", ["bogus"])')
  T.check('a bad launch priority is refused', JSON.stringify((await live()).launchPriority) === JSON.stringify(['shortcut', 'exe']), cfg().launchPriority)
  await call('window.shell.setOption("launchPriority", ["exe", "shortcut"])')
  T.check('a valid launch priority is saved', JSON.stringify(cfg().launchPriority) === JSON.stringify(['exe', 'shortcut']))
  await call('window.shell.setOption("returnSplash", "yes")')
  T.check('a non-boolean for an on/off setting is refused', (await live()).returnSplash === true, cfg().returnSplash)
  await call('window.shell.setOption("returnSplash", false)')
  T.check('an on/off setting is saved', cfg().returnSplash === false)
  await call('window.shell.setOption("gamesFolders", ["C:/evil"])')
  T.check('a key that is not a setting option cannot be set this way', JSON.stringify(cfg().gamesFolders) === JSON.stringify([path.join(T.sandbox, 'g')]), cfg().gamesFolders)

  await call('window.shell.resetConfig()')
  T.check('reset: settings are back to the defaults', cfg().cursorSize === 64 && cfg().returnSplash === true && JSON.stringify(cfg().launchPriority) === JSON.stringify(['shortcut', 'exe']), cfg())
  T.check('reset: your games folder is kept', JSON.stringify(cfg().gamesFolders) === JSON.stringify([path.join(T.sandbox, 'g')]) && cfg().setupComplete === true)
  T.check('reset: a backup of the old file was kept', fs.readdirSync(T.userData).some((f) => /^config\.backup-\d+\.json$/.test(f)), fs.readdirSync(T.userData))

  fs.writeFileSync(path.join(T.userData, 'bridge.log'), 'line one\nC:\\Users\\SomeoneSecret\\AppData\\thing happened\nlast line\n')
  T.writeJson('config.json', { ...cfg(), gamesFolders: ['C:\\Users\\SomeoneSecret\\Games'] })
  await call('window.shell.pinSet("482913")')
  const r = await call('window.shell.exportDiag()')
  T.check('diagnostics: a file was written', r.ok && fs.existsSync(r.file), r)
  const txt = fs.readFileSync(r.file, 'utf8')
  T.check('diagnostics: has the version, system, displays and helper sections', /Durv Software:/.test(txt) && /Windows:/.test(txt) && /Displays:/.test(txt) && /Controller helper:/.test(txt) && /--- config\.json ---/.test(txt) && /--- bridge\.log/.test(txt))
  T.check('diagnostics: never includes the PIN or its hash', !/482913|"salt"|"hash"/.test(txt))
  T.check('diagnostics: includes the recent helper log', /last line/.test(txt))
  T.check('diagnostics: the Windows user name is redacted everywhere', !/SomeoneSecret/.test(txt) && /C:\\+Users\\+<user>\\+Games/.test(txt), txt.match(/C:\\Users[^\r\n"]*/g))
}, { before: () => T.writeJson('config.json', { setupComplete: true, gamesFolders: [require('path').join(T.sandbox, 'g')], importSteam: false, showSteam: false }) })
