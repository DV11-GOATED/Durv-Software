// The "keep holding" bar must be smooth: it animates itself every display frame from a start time, so uneven progress messages
// (as real helper output is) cannot make it stutter. Measured frame by frame in the real overlay window.
const T = require('./_harness')

const REC = `(() => { window.__rec = []; const t0 = performance.now(); const loop = () => {
  const el = document.querySelector('[style*="translate3d"]')
  if (el) { const m = /translate3d\\((-?[\\d.]+)%/.exec(el.style.transform); window.__rec.push([performance.now() - t0, m ? 100 + parseFloat(m[1]) : null, 0, Date.now()]) }
  if (performance.now() - t0 < 1500) requestAnimationFrame(loop) }; loop(); return true })()`

T.run(async () => {
  const overlay = T.overlayWin()
  await overlay.webContents.executeJavaScript(REC)
  const start = Date.now()
  for (const [t, pct] of [[0, 0], [40, 10], [230, 33], [250, 36], [520, 74]]) {      // uneven, jittery arrival, but always the truth
    await T.sleep(Math.max(0, t - (Date.now() - start))); T.fire(`HOLD home ${pct} 700`)
  }
  await T.sleep(900); T.fire('HOLD none'); await T.sleep(300)
  const pts = (await overlay.webContents.executeJavaScript('window.__rec')).filter((r) => r[1] != null)
  T.check('the bar was drawn over many frames', pts.length > 20, pts.length)
  let mono = true, outside = 0, maxStep = 0, n = 0
  for (let i = 1; i < pts.length; i++) {
    const dp = pts[i][1] - pts[i - 1][1]
    if (dp < -0.001) mono = false
    if (pts[i][1] >= 99.9 || pts[i - 1][1] >= 99.9) continue
    maxStep = Math.max(maxStep, dp); n++
    // the value was computed from the clock in this frame or the previous one: it must lie between those two clock readings
    const lo = ((pts[i - 1][3] - start) / 700) * 100 - 1.5, hi = ((pts[i][3] - start) / 700) * 100 + 1.5
    if (pts[i][1] < lo || pts[i][1] > hi) outside++
  }
  T.check('the bar never goes backwards', mono)
  T.check(`all ${n} frames match the real clock, whenever the messages arrived`, outside === 0, outside)
  T.check('no jumps (largest single-frame step ' + maxStep.toFixed(1) + ' points)', maxStep < 14, maxStep)
  await overlay.webContents.executeJavaScript(REC)
  T.fire('HOLD home 5 700'); await T.sleep(250); T.fire('HOLD home 90 700'); await T.sleep(300)
  const last = (await overlay.webContents.executeJavaScript('window.__rec')).filter((r) => r[1] != null).pop()
  T.check('a big disagreement with the helper re-syncs the bar', last && last[1] > 85, last)
  T.fire('HOLD none'); await T.sleep(500)
  T.check('the bar hides after the hold ends', !overlay.isVisible())
})
