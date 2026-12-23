// Game folders: a shortcut (.lnk / .url) is found and used first, the .exe is the fallback, junk is ignored, and the order is configurable.
const T = require('./_harness')
const path = require('path')
const fs = require('fs')
const { shell } = require('electron')

const games = path.join(T.sandbox, 'games')
const mk = (rel, data = '') => { const f = path.join(games, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f }
const lnk = (rel, target, extra = {}) => mk(rel, JSON.stringify({ target, ...extra }))        // fake .lnk: JSON that the stub below "reads"
const P = (rel) => path.join(games, rel)
const big = 'x'.repeat(5000)

// readShortcutLink only exists on Windows, so it is stubbed to read the fake files; openPath / openExternal record instead of opening
const opened = [], externals = []
shell.readShortcutLink = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
shell.openPath = async (p) => { opened.push(p); return '' }
shell.openExternal = (u) => { externals.push(u) }

function build() {
  mk('Alpha/alpha.exe', big); mk('Alpha/helper.exe', 'x'.repeat(100))
  lnk('Alpha/Alpha.lnk', P('Alpha/alpha.exe'), { args: '-windowed' })
  lnk('Alpha/Uninstall Alpha.lnk', P('Alpha/unins000.exe'))                     // junk: uninstaller
  mk('Alpha/Website.url', '[InternetShortcut]\nURL=https://example.com\n')      // junk: a web page
  lnk('Alpha/Manual.lnk', P('Alpha/manual.pdf'))                                // junk: a document
  mk('Beta/beta.exe', big)                                                      // exe only
  mk('Gamma/Play Gamma.url', '[InternetShortcut]\nURL=steam://rungameid/12345\n')   // a store link and nothing else
  mk('Delta/delta.exe', big); mk('Delta/bin/delta64.exe', big + big)
  lnk('Delta/bin/Delta (Launcher).lnk', P('Delta/bin/delta64.exe'))             // buried in a subfolder
  lnk('Delta/Settings Tool.lnk', P('Delta/tool.exe'))                           // a worse-named second shortcut
  mk('Epsilon/epsilon.exe', big)
  lnk('Epsilon/Inner Epsilon.lnk', P('Epsilon/epsilon.exe'), { args: '--inner' })
  lnk('Epsilon.lnk', P('Epsilon/epsilon.exe'), { args: '--outer' })             // beside the folder: beats the one inside
  lnk('Loose Game.lnk', path.join(T.sandbox, 'elsewhere', 'loose.exe'))         // a game with no folder at all
  mk('Solo.exe', big); lnk('Solo.lnk', P('Solo.exe'))                           // a loose exe + a shortcut to it = one game
  lnk('Docs.lnk', P('readme.txt')); lnk('Folder.lnk', P('Beta'))                // not games
  lnk('Zeta.lnk', '', { appUserModelId: 'Pub.Zeta_abc!App' })                  // a Microsoft Store app
}

T.run(async () => {
  const win = T.shellWin()
  const call = (js) => win.webContents.executeJavaScript(js)
  const state = async (js = 'window.shell.state()') => JSON.parse(await call(`${js}.then((s) => JSON.stringify(s))`))
  const byName = (st) => Object.fromEntries(st.games.map((g) => [g.name, g]))

  let st = await state(); let G = byName(st)
  const list = st.games
  T.check('Alpha: uses its shortcut', G.Alpha && G.Alpha.shortcut === P('Alpha/Alpha.lnk'), G.Alpha && G.Alpha.shortcut)
  T.check('Alpha: the exe is still known (process tracking / icon)', G.Alpha.target === P('Alpha/alpha.exe'))
  T.check('Beta: no shortcut, falls back to the exe', G.Beta && !G.Beta.shortcut && G.Beta.target === P('Beta/beta.exe'), G.Beta)
  T.check('Gamma: a folder with only a store link is a game', G.Gamma && G.Gamma.shortcutKind === 'url', G.Gamma)
  T.check('Delta: a shortcut buried in a subfolder wins over the exe', G.Delta && G.Delta.shortcut === P('Delta/bin/Delta (Launcher).lnk'), G.Delta && G.Delta.shortcut)
  T.check('Epsilon: the shortcut beside the folder beats the one inside it', G.Epsilon && G.Epsilon.shortcut === P('Epsilon.lnk'), G.Epsilon && G.Epsilon.shortcut)
  T.check('Epsilon.lnk did not become a second tile', list.filter((g) => /epsilon/i.test(g.name)).length === 1)
  T.check('Loose Game: a standalone shortcut is its own tile', G['Loose Game'] && G['Loose Game'].shortcut === P('Loose Game.lnk'))
  T.check('Solo: a loose exe + its shortcut is ONE tile, started by the shortcut', list.filter((g) => /solo/i.test(g.name)).length === 1 && G.Solo.shortcut === P('Solo.lnk'))
  T.check('Store (UWP) shortcut without a target is accepted', G.Zeta && G.Zeta.shortcut === P('Zeta.lnk'))
  T.check('shortcuts to documents / folders / uninstallers / web pages are ignored', !G.Docs && !G.Folder && !/uninstall|website|manual/i.test(G.Alpha.shortcut))

  const launch = async (name) => {
    opened.length = 0; externals.length = 0
    const r = await call(`window.shell.launch(${JSON.stringify(G[name].id)})`)
    await call('window.shell.cancelLaunch && window.shell.cancelLaunch()')
    return r
  }
  let r = await launch('Alpha');      T.check('launch Alpha: runs Alpha.lnk, not the exe', opened[0] === P('Alpha/Alpha.lnk') && r && r.ok !== false, { opened, r })
  await launch('Delta');              T.check('launch Delta: runs the nested shortcut', opened[0] === P('Delta/bin/Delta (Launcher).lnk'), opened)
  await launch('Epsilon');            T.check('launch Epsilon: runs the shortcut beside the folder', opened[0] === P('Epsilon.lnk'), opened)
  await launch('Loose Game');         T.check('launch Loose Game: runs its shortcut', opened[0] === P('Loose Game.lnk'), opened)
  await launch('Gamma');              T.check('launch Gamma: runs the store-link shortcut', opened[0] === P('Gamma/Play Gamma.url'), opened)
  await launch('Beta');               T.check('launch Beta: no shortcut, so nothing goes to the shell (the exe is started)', opened.length === 0, opened)

  // the order is a setting
  st = await state('window.shell.setOption("launchPriority", ["exe", "shortcut"])'); G = byName(st)
  T.check('priority exe-first: Alpha now uses its exe', !G.Alpha.shortcut && G.Alpha.target === P('Alpha/alpha.exe'), G.Alpha)
  T.check('priority exe-first: a shortcut-only game (Gamma) still launches', !!G.Gamma.shortcut)
  st = await state('window.shell.setOption("launchPriority", ["shortcut", "exe"])'); G = byName(st)
  T.check('priority shortcut-first again: Alpha back on its shortcut', G.Alpha.shortcut === P('Alpha/Alpha.lnk'))
  fs.writeFileSync(path.join(T.userData, 'config.json'), JSON.stringify({ setupComplete: true, gamesFolders: [games], importSteam: false, showSteam: false, launchPriority: 'nonsense' }))
  st = await state('window.shell.rescan()'); G = byName(st)
  T.check('a broken launchPriority value falls back to the default', G.Alpha.shortcut === P('Alpha/Alpha.lnk'))
}, { before: () => { build(); T.writeJson('config.json', { setupComplete: true, gamesFolders: [games], importSteam: false, showSteam: false }) } })
