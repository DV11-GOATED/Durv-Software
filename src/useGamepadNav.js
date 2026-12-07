import { useEffect, useRef, useState } from 'react'

const DEADZONE = 0.55, FIRST_DELAY = 380, REPEAT = 130
const DIRS = ['up', 'down', 'left', 'right']
const REPEATING = [...DIRS, 'lb', 'rb']
// Single-button actions wait this long (ms) for a second button before firing, so a combo such as Select+LB never also
// lowers the volume. A and B (and the d-pad) fire at once, so menus stay snappy.
const GRACE = { lb: 130, rb: 130, x: 90, y: 90, start: 90 }
const HANDLER = { confirm: 'onConfirm', back: 'onBack', y: 'onY', x: 'onX', start: 'onStart', quick: 'onQuick' }
const KEYMAP = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'confirm', Escape: 'back', y: 'y', x: 'x', m: 'start', q: 'quick', '[': 'lb', ']': 'rb' }

/**
 * Standard mapping (Xbox / DualShock / DualSense):
 * D-pad 12-15, left stick axes 0/1, A/Cross 0, B/Circle 1, X/Square 2, Y/Triangle 3,
 * LB/RB 4/5, View/Select 8, Menu/Start 9, Guide/PS 16.
 * Handlers: onMove(dir) onConfirm onBack onX onY onStart onQuick onBumper(-1|1)
 * `paused: true` silences everything (Controller Mouse is driving the cursor instead).
 * Select/View is a chord prefix (Select+LB is a global combo), so it fires onQuick on RELEASE, and only if no other
 * button was pressed while it was held. The Guide/PS button still fires immediately.
 * Two or more buttons held together are a COMBO: none of them fires its own action until every button is released.
 * Keyboard for dev: arrows, Enter, Esc, X, Y, M (menu), Q (quick), [ ] (bumpers).
 */
export function useGamepadNav(handlers) {
  const ref = useRef(handlers)
  ref.current = handlers
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    const held = {}
    let raf
    let selDown = false, selArmed = false, block = false, selSince = 0
    const emit = (name) => {
      const h = ref.current
      if (h.paused) return
      if (DIRS.includes(name)) h.onMove?.(name)
      else if (name === 'lb') h.onBumper?.(-1)
      else if (name === 'rb') h.onBumper?.(1)
      else h[HANDLER[name]]?.()
    }
    const tick = (now) => {
      const pads = [...(navigator.getGamepads?.() || [])].filter(Boolean)
      setConnected(pads.length > 0)
      const down = new Set()
      let sel = false, other = false
      for (const p of pads) {
        const b = (i) => p.buttons[i]?.pressed
        if (b(8)) sel = true
        if ([0, 1, 2, 3, 4, 5, 6, 7, 9, 12, 13, 14, 15].some(b)) other = true
        const x = p.axes[0] || 0, y = p.axes[1] || 0
        if (b(12) || y < -DEADZONE) down.add('up')
        if (b(13) || y > DEADZONE) down.add('down')
        if (b(14) || x < -DEADZONE) down.add('left')
        if (b(15) || x > DEADZONE) down.add('right')
        if (b(0)) down.add('confirm')
        if (b(1)) down.add('back')
        if (b(2)) down.add('x')
        if (b(3)) down.add('y')
        if (b(4)) down.add('lb')
        if (b(5)) down.add('rb')
        if (b(16)) down.add('quick')
        if (b(9)) down.add('start')
      }
      const acts = [...down].filter((n) => !DIRS.includes(n))
      if (sel) { if (!selDown) { selDown = true; selArmed = true; selSince = now } if (other) selArmed = false }
      else if (selDown) { selDown = false; if (selArmed) emit('quick') }
      // Select is a chord prefix (Select+LB). A Select that has been "down" for 1.5 s is a stuck / odd button, not a chord: ignore it
      // so it can never lock the whole UI (this is what kept the lock screen from reacting).
      const selChord = sel && now - selSince < 1500
      const count = acts.length + (selChord ? 1 : 0)
      if (count >= 2) block = true                           // two buttons together = a combo, not two separate actions...
      else if (count === 0) block = false                    // ...until everything has been let go
      if (selChord || block) for (const n of acts) down.delete(n)     // actions wait; the d-pad / stick still move
      for (const name of [...REPEATING, ...Object.keys(HANDLER)]) {
        let h = held[name]
        if (!down.has(name)) { if (h) delete held[name]; continue }
        if (!h) h = held[name] = { start: now, last: now, fired: false }
        if (!h.fired) { if (now - h.start >= (GRACE[name] || 0)) { h.fired = true; h.last = now; emit(name) } }
        else if (REPEATING.includes(name) && now - h.start > FIRST_DELAY && now - h.last > REPEAT) { h.last = now; emit(name) }
      }
      raf = requestAnimationFrame(tick)
    }
    const onKey = (e) => { const n = KEYMAP[e.key]; if (n) { e.preventDefault(); emit(n) } }
    window.addEventListener('keydown', onKey)
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('keydown', onKey) }
  }, [])

  return { connected }
}
