// Boot colours + the boot click, the return flow (full-screen splash, crossfade, never gives up trying), and the window switcher
// (focus handling, the launcher ignoring the pad meanwhile, picking / cancelling).
const T = require('./_harness')
const { screen } = require('electron')

T.run(async () => {
  const shell = T.shellWin(), overlay = T.overlayWin()
  const d = screen.getPrimaryDisplay().bounds
  const near = (a, b) => Math.abs(a - b) <= 3
  const sent = []; const realSend = shell.webContents.send.bind(shell.webContents); shell.webContents.send = (ch, ...a) => { sent.push([ch, ...a]); return realSend(ch, ...a) }

  // ---------- boot ----------
  T.check('boot: the launcher gets a real click (so it is the operated window)', T.rec.some((r) => r[0] === 'click'), T.rec)
  T.check('boot: the launcher is fullscreen at the display size', shell.isFullScreen() && near(shell.getBounds().width, d.width) && near(shell.getBounds().height, d.height))
  T.check('boot: window colour is dark, not white', /^#?0[0-9a-f]/i.test(shell.getBackgroundColor()), shell.getBackgroundColor())
  T.check('boot: the page is told the startup colour (?bg=) and paints it at once', /[?&]bg=%23[0-9a-f]{6}/i.test(shell.webContents.getURL()))
  const ov = JSON.parse(await overlay.webContents.executeJavaScript('JSON.stringify({ html: document.documentElement.style.background, boot: window.__bootBg || null })'))
  T.check('boot: the overlay window stays transparent (no dark rectangle)', ov.html === '' && ov.boot === null, ov)

  // ---------- return: full-screen splash, crossfade ----------
  T.fire('RETURN'); await T.sleep(700)
  const splash = T.splashWin()
  T.check('return: the splash is real fullscreen at the display size', splash.isFullScreen() && near(splash.getBounds().width, d.width) && near(splash.getBounds().height, d.height) && splash.isAlwaysOnTop())
  T.check('return: the launcher page hides under it', await shell.webContents.executeJavaScript('document.body.classList.contains("returning")'))
  splash.setFullScreen(false); splash.setBounds({ x: 0, y: 0, width: 640, height: 360 })
  await T.sleep(1500)
  T.check('return: the splash re-fits the whole screen by itself if the display changes', splash.isFullScreen() && near(splash.getBounds().width, d.width) && near(splash.getBounds().height, d.height), splash.getBounds())
  await T.sleep(9500)
  const after = JSON.parse(await shell.webContents.executeJavaScript('JSON.stringify({ ret: document.body.classList.contains("returning"), op: getComputedStyle(document.getElementById("root")).opacity })'))
  T.check('return: afterwards the splash is gone and the launcher is revealed, not stuck hidden', !splash.isVisible() && !after.ret && after.op === '1', after)

  // ---------- return: when Windows will not give focus, it keeps trying and gets firmer ----------
  shell.isFocused = () => false
  T.rec.length = 0
  T.fire('RETURN'); await T.sleep(3800)
  const forces = T.rec.filter((r) => r[0] === 'force')
  T.check(`return, never focused: keeps trying (${forces.length} attempts in 3.8 s)`, forces.length >= 6, forces.length)
  T.check('return: the first attempts are gentle, later ones minimize what is in the way', forces.slice(0, 3).every((f) => !f[1]) && forces.slice(3).some((f) => f[1]), forces)
  const gaps = forces.slice(1).map((f, i) => f[2] - forces[i][2]).filter((g) => g > 0)
  T.check('return: attempts are spaced out (no key spam into the game)', gaps.every((g) => g >= 300), gaps)
  const n0 = forces.length
  T.fire('RETURN'); await T.sleep(150)
  const f2 = T.rec.filter((r) => r[0] === 'force')
  T.check('return: pressing the combo again is not ignored, it pushes harder', f2.length === n0 + 1 && f2[f2.length - 1][1] === true)
  await T.sleep(6500)
  const note = T.rec.find((r) => r[0] === 'note' && /^return:/.test(r[1]))
  T.check('return: the outcome is written to bridge.log, and it gives up politely', note && /focused=false/.test(note[1]) && /tries=12/.test(note[1]), note)
  T.check('return: the splash is dismissed and the launcher is never left hidden', !splash.isVisible() && shell.getOpacity() === 1)
  delete shell.isFocused

  // ---------- window switcher ----------
  const list = [
    { h: '1001', title: 'Fortnite', exe: 'C:\\Games\\FortniteClient.exe', min: false, self: false },
    { h: '1002', title: 'YouTube - Chrome', exe: 'C:\\Chrome\\chrome.exe', min: false, self: false },
    { h: '1003', title: 'Spotify Premium', exe: 'C:\\Spotify\\Spotify.exe', min: true, self: false },
    { h: '1004', title: 'Durv Software', exe: 'C:\\App\\Durv.exe', min: false, self: true },
  ]
  T.rec.length = 0; sent.length = 0
  T.fire('SWITCH_START'); T.fire('WINDOWS ' + T.b64(list)); await T.sleep(800)
  T.check('switcher: asks the helper for the open windows, and remembers what was in front', T.rec.some((r) => r[0] === 'windows') && T.rec.some((r) => r[0] === 'save'))
  T.check('switcher: shows our own screen and takes focus (so games stop reading the pad)', overlay.isVisible() && overlay.isFocusable())
  T.check('switcher: the launcher page is told to ignore the pad meanwhile', sent.some((s) => s[0] === 'input:pause' && s[1] === true))
  let t = await T.text(overlay)
  T.check('switcher: starts on the next window (like Alt+Tab) with its title', t.includes('Google Chrome') && t.includes('YouTube - Chrome'), t)
  T.fire('SWITCH_NAV 1'); await T.sleep(450); t = await T.text(overlay)
  T.check('switcher: next shows Spotify and the minimized tag', t.includes('Spotify') && /minimized/i.test(t))
  T.fire('SWITCH_NAV 1'); await T.sleep(400); t = await T.text(overlay)
  T.check('switcher: wraps around to Durv Software', t.includes('Durv Software'))
  T.fire('SWITCH_NAV -1'); T.fire('SWITCH_NAV -1'); await T.sleep(400)
  T.rec.length = 0; sent.length = 0
  T.fire('SWITCH_PICK'); await T.sleep(500)
  T.check('switcher: choosing a card activates that window and does not restore the old one', T.rec.some((r) => r[0] === 'activate' && r[1] === '1002') && !T.rec.some((r) => r[0] === 'restore'), T.rec)
  T.check('switcher: closes and the launcher listens to the pad again', !overlay.isVisible() && sent.some((s) => s[0] === 'input:pause' && s[1] === false))
  T.fire('SWITCH_START'); T.fire('WINDOWS ' + T.b64(list)); await T.sleep(500)
  T.rec.length = 0
  T.fire('SWITCH_CANCEL'); await T.sleep(400)
  T.check('switcher: cancel hands focus back and switches nothing', T.rec.some((r) => r[0] === 'restore') && !T.rec.some((r) => r[0] === 'activate') && !overlay.isVisible(), T.rec)
  T.fire('SWITCH_START'); T.fire('SWITCH_CANCEL'); T.fire('WINDOWS ' + T.b64(list)); await T.sleep(400)
  T.check('switcher: a late window list after a cancel does not pop it up', !overlay.isVisible())
  sent.length = 0
  T.fire('KEYBOARD_TOGGLE'); await T.sleep(400)
  T.check('keyboard: the launcher ignores the pad while it is open', sent.some((s) => s[0] === 'input:pause' && s[1] === true))
  T.fire('KEYBOARD_TOGGLE'); await T.sleep(300)
  T.fire('SWITCH_START'); T.fire('WINDOWS ' + T.b64(list)); await T.sleep(400)
  T.fire('SWITCH_NAV 1'); T.fire('SWITCH_NAV 1'); await T.sleep(300)
  T.rec.length = 0
  T.fire('SWITCH_PICK'); await T.sleep(900)
  T.check('switcher: choosing Durv Software goes home with the return screen', splash.isVisible() && !T.rec.some((r) => r[0] === 'activate'), T.rec)
  await T.sleep(9500)
}, { before: () => T.writeJson('config.json', { setupComplete: true, gamesFolders: [], importSteam: false, showSteam: false, returnMinMs: 3000 }), timeout: 150000 })
