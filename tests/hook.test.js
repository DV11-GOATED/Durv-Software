// The launcher's own controller handling (src/useGamepadNav.js), driven by simulated gamepads inside jsdom: the grace window that stops
// combos firing single-button actions, Select as a chord prefix, held-button repeat, and the safeguard against a stuck Select.
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
global.window = dom.window; global.document = dom.window.document
global.IS_REACT_ACT_ENVIRONMENT = true
let pads = []
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', getGamepads: () => pads }, configurable: true })
let queue = []
global.requestAnimationFrame = (cb) => { queue.push(cb); return queue.length }
global.cancelAnimationFrame = () => {}
const React = require('react')
const { createRoot } = require('react-dom/client')
const act = React.act || require('react-dom/test-utils').act
const { useGamepadNav } = require('../src/useGamepadNav.js')

let log = []
let paused = false
function Comp() {
  useGamepadNav({
    paused,
    onMove: (d) => log.push('move:' + d), onConfirm: () => log.push('A'), onBack: () => log.push('B'),
    onX: () => log.push('X'), onY: () => log.push('Y'), onStart: () => log.push('start'), onQuick: () => log.push('quick'),
    onBumper: (d) => log.push(d < 0 ? 'LB' : 'RB'),
  })
  return null
}
const root = createRoot(document.getElementById('root'))
let now = 1000
const IDX = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, SEL: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, GUIDE: 16 }
function setPad(names) {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false }))
  for (const n of names) buttons[IDX[n]].pressed = true
  pads = [{ buttons, axes: [0, 0, 0, 0] }]
}
function run(names, ms) { setPad(names); for (let t = 0; t < ms; t += 16) { now += 16; const q = queue; queue = []; act(() => { q.forEach((cb) => cb(now)) }) } }
const reset = () => { log = []; run([], 200); log = [] }
let fails = 0
const check = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '   got: ' + JSON.stringify(log))); if (!cond) fails++ }
const count = (x) => log.filter((l) => l === x).length

act(() => { root.render(React.createElement(Comp)) })
run([], 100); log = []

run(['LB'], 1500); check('LB alone: fires, then repeats while held', count('LB') >= 5 && count('LB') <= 14); reset()
run(['LB'], 60); run([], 100); check('LB: a 60 ms tap never fires (130 ms grace)', count('LB') === 0); reset()
run(['LB'], 300); run([], 100); check('LB tap (300 ms) fires once', count('LB') === 1); reset()
run(['SEL'], 48); run(['SEL', 'LB'], 800); run([], 100); check('Select then LB: no volume, no menu', log.length === 0); reset()
run(['LB'], 80); run(['LB', 'SEL'], 800); run([], 100); check('LB then Select (80 ms apart): no volume, no menu', log.length === 0); reset()
run(['SEL', 'LB'], 400); run(['LB'], 800); run([], 100); check('Select released first while LB is still held: LB stays silent', log.length === 0); reset()
run(['LB'], 400); const before = count('LB'); run(['LB', 'SEL'], 1000); run([], 100); check('LB already repeating, then Select joins: repeating stops', count('LB') === before && count('quick') === 0); reset()
run(['SEL'], 100); run([], 100); check('Select tap -> quick menu on release', count('quick') === 1 && log.length === 1); reset()
run(['A'], 16); check('A fires immediately (same frame)', count('A') === 1); run([], 100); reset()
run(['B'], 16); check('B fires immediately', count('B') === 1); run([], 100); reset()
run(['DOWN'], 16); check('d-pad fires immediately', count('move:down') === 1); run([], 100); reset()
run(['X'], 400); run([], 100); check('X alone fires once', count('X') === 1); reset()
run(['X', 'Y'], 800); run([], 100); check('X + Y together: neither fires', log.length === 0); reset()
run(['LB', 'RB'], 800); run([], 100); check('LB + RB together: neither fires', log.length === 0); reset()
run(['LB'], 50); run(['LB', 'RB'], 800); run([], 100); check('LB then RB shortly after: neither fires', log.length === 0); reset()
run(['START'], 400); run([], 100); check('Start alone fires once', count('start') === 1); reset()
run(['LB', 'RB', 'X'], 1000); run([], 100); check('L1+R1+X (the keyboard combo) does nothing in the launcher', log.length === 0); reset()
run(['LB'], 300); run([], 100); run(['RB'], 300); run([], 100); check('LB then RB separately both work', count('LB') === 1 && count('RB') === 1); reset()
run(['GUIDE'], 16); check('Guide fires immediately', count('quick') === 1); run([], 100); reset()
run(['A', 'DOWN'], 100); check('A + d-pad: both act (directions are not chords)', count('A') === 1 && count('move:down') >= 1); run([], 100); reset()
run(['SEL', 'DOWN'], 48); check('Select + d-pad: the d-pad still moves', count('move:down') >= 1); run([], 100); reset()
run(['SEL'], 1800); log = []; run(['SEL', 'A'], 48); check('Select stuck for 1.8 s: A works again (no longer a chord prefix)', count('A') === 1); run([], 100); reset()
run(['SEL'], 1800); log = []; run(['SEL', 'DOWN'], 100); check('Select stuck for 1.8 s: the d-pad works', count('move:down') >= 1); run([], 100); reset()
paused = true; act(() => { root.render(React.createElement(Comp)) }); run([], 50); log = []
run(['A'], 100); run(['DOWN'], 100); run(['LB'], 400); run([], 100); check('paused (Controller Mouse / switcher open): the launcher ignores the pad completely', log.length === 0)
paused = false; act(() => { root.render(React.createElement(Comp)) }); reset()
run(['A'], 16); check('...and listens again when unpaused', count('A') === 1)

console.log(fails === 0 ? 'ALL PASSED' : 'FAILURES: ' + fails)
process.exit(fails ? 1 : 0)
