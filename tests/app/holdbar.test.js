// The "keep holding" bar must be smooth: it animates itself every display frame from a start time, so uneven progress messages
// (as real helper output is) cannot make it stutter. Measured frame by frame in the real overlay window.
const T = require('./_harness')

// Records every value the bar is given, timestamped at the instant it is written (not sampled later, which is off by a frame or more).
const REC = `(() => { window.__rec = []; const t0 = performance.now()
  const seen = new MutationObserver((list) => { for (const m of list) { const x = /translate3d\\((-?[\\d.]+)%/.exec(m.target.style.transform || ''); if (x) window.__rec.push([performance.now() - t0, 100 + parseFloat(x[1]), 0, Date.now()]) } })
  seen.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['style'] })
  setTimeout(() => seen.disconnect(), 1500); return true })()`

T.run(async () => {
  const overlay = T.overlayWin()
  await overlay.webContents.executeJavaScript(REC)
  const start = Date.now()
  T.fire('HOLD home 0 700')                                     // the hold starts exactly now
  for (const t of [40, 230, 250, 520]) {                        // uneven, jittery arrival, but always the truth (timers can run late)
    await T.sleep(Math.max(0, t - (Date.now() - start))); T.fire(`HOLD home ${Math.min(100, Math.round((Date.now() - start) / 7))} 700`)
  }
  await T.sleep(900); T.fire('HOLD none'); await T.sleep(300)
  const pts = (await overlay.webContents.executeJavaScript('window.__rec')).filter((r) => r[1] != null)
  T.check('the bar was drawn over many frames', pts.length > 20, pts.length)
  let mono = true, outside = 0, maxStep = 0, n = 0
  for (let i = 1; i < pts.length; i++) {
    const dp = pts[i][1] - pts[i - 1][1]
    if (dp < -0.001) mono = false
    if (pts[i][1] >= 99.9 || pts[i - 1][1] >= 99.9) continue
    const truth = ((pts[i][3] - start) / 700) * 100        // written right after it was computed: must agree with the clock
    if (Math.abs(pts[i][1] - truth) > 5) outside++
    maxStep = Math.max(maxStep, dp - ((pts[i][3] - pts[i - 1][3]) / 700) * 100); n++     // more than the elapsed time explains
  }
  T.check('the bar never goes backwards', mono)
  T.check(`all ${n} frames match the real clock, whenever the messages arrived`, outside === 0, outside)
  T.check('no jumps beyond what the elapsed time explains (worst ' + maxStep.toFixed(1) + ' points)', maxStep < 5, maxStep)
  await overlay.webContents.executeJavaScript(REC)
  T.fire('HOLD home 5 700'); await T.sleep(250); T.fire('HOLD home 90 700'); await T.sleep(300)
  const last = (await overlay.webContents.executeJavaScript('window.__rec')).filter((r) => r[1] != null).pop()
  T.check('a big disagreement with the helper re-syncs the bar', last && last[1] > 85, last)
  T.fire('HOLD none'); await T.sleep(500)
  T.check('the bar hides after the hold ends', !overlay.isVisible())
})
