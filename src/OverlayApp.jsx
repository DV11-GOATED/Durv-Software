// A transparent window (see createOverlay in main.js) that shows the on-screen keyboard, the window switcher, the hold-progress
// card and small toasts, over whatever is
// running. It never takes focus, so what you type goes to the app underneath. It does not use the page's Gamepad API (that goes
// silent whenever a game has focus): all input arrives as `NAV <name>` lines from the input bridge via window.shell.onNav.
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { KeyboardView, buildRows, moveKey } from './Keyboard'
import { Toast, glass, grad } from './ui'
import { applyTheme, DEFAULT_THEME } from './theme'

const FRESH_KB = { title: 'Type into the app', value: '', mask: false, show: false, layer: 'abc', r: 1, c: 0 }
const KEYMAP = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'confirm', Escape: 'back', x: 'x', y: 'y', m: 'start' }
const tail = (v) => v.slice(-28)

// ---------- window switcher: a row of app cards; the selected one grows and glows, the rest slide aside ----------
const CARD = 230, GAP = 44
function SwitcherView({ sw }) {
  const { items, index } = sw
  const n = items.length
  const cur = items[index] || {}
  return (
    <motion.div className="absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}
      style={{ background: 'radial-gradient(ellipse at 50% 46%, rgba(14,14,34,.84), rgba(3,3,10,.95))' }}>
      <motion.div className="absolute inset-x-0" style={{ top: '27%', height: CARD + 80 }} initial={{ y: 26, scale: 0.97 }} animate={{ y: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 380, damping: 32 }}>
        {items.map((it, i) => {
          let d = i - index
          if (d > n / 2) d -= n; else if (d < -n / 2) d += n          // wrap around: the row is a loop
          const sel = d === 0
          const vis = Math.abs(d) <= 2
          return (
            <motion.div key={it.h} initial={false} className="absolute top-0"
              animate={{ x: d * (CARD + GAP), y: sel ? -16 : 0, scale: sel ? 1.16 : 0.84, opacity: vis ? (sel ? 1 : 0.55 - (Math.abs(d) - 1) * 0.25) : 0 }}
              transition={{ type: 'spring', stiffness: 470, damping: 36, mass: 0.8 }}
              style={{ left: `calc(50% - ${CARD / 2}px)`, width: CARD, height: CARD, zIndex: sel ? 2 : 1 }}>
              <div className="relative h-full w-full overflow-hidden rounded-[36px]"
                style={{ background: 'linear-gradient(160deg,#26263b,#14141f)', boxShadow: sel ? '0 0 0 4px rgb(var(--p) / .95), 0 26px 80px rgb(var(--p) / .5)' : '0 16px 40px rgba(0,0,0,.5)' }}>
                {it.icon
                  ? <img src={it.icon} alt="" draggable={false} className="absolute object-contain" style={{ inset: '14%', width: '72%', height: '72%' }} />
                  : <div className="grid h-full w-full place-items-center text-7xl font-semibold text-white/70">{(it.name || '?').charAt(0).toUpperCase()}</div>}
                {it.min && <div className="absolute bottom-3 right-3 rounded-full bg-black/60 px-3 py-0.5 text-sm text-white/75">minimized</div>}
              </div>
            </motion.div>
          )
        })}
      </motion.div>
      <div className="absolute inset-x-0 text-center" style={{ top: 'calc(27% + 400px)' }}>
        <motion.div key={cur.h} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
          <div className="text-[46px] font-semibold">{cur.name}</div>
          <div className="mx-auto mt-1 max-w-[1000px] truncate text-2xl text-white/55">{cur.title}</div>
        </motion.div>
        <div className="mt-7 flex items-center justify-center gap-2.5">
          {n <= 14 ? items.map((it, i) => (
            <motion.div key={it.h} animate={{ width: i === index ? 34 : 10, opacity: i === index ? 1 : 0.35 }} className="h-2.5 rounded-full" style={{ background: i === index ? 'rgb(var(--p))' : '#fff' }} />
          )) : <div className="text-xl text-white/55">{index + 1} / {n}</div>}
        </div>
        <div className="mt-7 text-xl text-white/45">◀ ▶  choose   ·   A  switch   ·   B  cancel</div>
      </div>
    </motion.div>
  )
}

// The little "keep holding" card: it fills as you hold a combo, and the action happens when it is full.
const HOLD_TEXT = {
  home: ['Return to Durv Software?', 'Keep holding  L1 + R1 + L3 + R3'],
  switcher: ['Switch window', 'Keep holding  L2 + R2 + L3 + R3'],
  keyboard: ['On-screen keyboard', 'Keep holding  L1 + R1 + X'],
}
function HoldCard({ hold }) {
  const [title, sub] = HOLD_TEXT[hold.name] || ['Keep holding', '']
  const fill = useRef(null), label = useRef(null)
  // The bar is NOT driven by the stream of progress messages (those arrive in irregular little steps, which looked like stutter). It runs
  // its own animation every display frame from the moment the hold started and its total length, so it is as smooth as the screen.
  useEffect(() => {
    let raf
    const tick = () => {
      const p = Math.max(0, Math.min(1, (Date.now() - hold.anchor) / hold.need))
      if (fill.current) fill.current.style.transform = `translate3d(${(p - 1) * 100}%, 0, 0)`
      if (label.current) label.current.textContent = Math.round(p * 100) + '%'
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [hold.anchor, hold.need])
  return (
    <div className="absolute inset-x-0 bottom-16 z-40 grid place-items-center">
      <div className={`w-[600px] rounded-3xl px-9 py-6 ${glass}`}>
        <div className="flex items-baseline justify-between">
          <div className="text-[26px] font-semibold">{title}</div>
          <div ref={label} className="text-xl tabular-nums text-white/60">0%</div>
        </div>
        <div className="mt-1 text-lg text-white/55">{sub}</div>
        <div className="mt-4 h-3.5 overflow-hidden rounded-full bg-white/15" style={{ boxShadow: '0 0 22px rgb(var(--p) / .25)' }}>
          <div ref={fill} className="h-full w-full rounded-full" style={{ background: grad(100), transform: 'translate3d(-100%, 0, 0)', willChange: 'transform' }} />
        </div>
      </div>
    </div>
  )
}

export default function OverlayApp() {
  const [view, setView] = useState('hidden')          // hidden | keyboard | hud
  const [kb, setKb] = useState(FRESH_KB)
  const [toast, setToast] = useState(null)
  const [sw, setSw] = useState(null)               // { items, index } while the window switcher is open
  const [hold, setHold] = useState(null)             // { name, pct } while a hold combo is being held
  const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight })
  const toastTimer = useRef()

  const notify = (text) => { setToast({ text }); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), 1600) }
  const close = () => { setView('hidden'); window.shell.overlayHide() }

  const pressKey = () => {
    const kr = buildRows(kb)
    const row = kr[Math.min(kb.r, kr.length - 1)]
    const k = row[Math.min(kb.c, row.length - 1)]
    switch (k.a) {
      case 'char': window.shell.kbType(k.v); setKb((m) => ({ ...m, value: tail(m.value + k.v), layer: m.layer === 'ABC' ? 'abc' : m.layer })); break
      case 'space': window.shell.kbType(' '); setKb((m) => ({ ...m, value: tail(m.value + ' ') })); break
      case 'bksp': window.shell.kbKey('bksp'); setKb((m) => ({ ...m, value: m.value.slice(0, -1) })); break
      case 'shift': setKb((m) => ({ ...m, layer: m.layer === 'abc' ? 'ABC' : 'abc' })); break
      case 'sym': setKb((m) => ({ ...m, layer: m.layer === 'sym' ? 'abc' : 'sym' })); break
      default: close()                                   // "Done"
    }
  }

  const onNav = (name) => {
    if (view !== 'keyboard') return
    if (['up', 'down', 'left', 'right'].includes(name)) return setKb((m) => moveKey(m, name))
    if (name === 'confirm') return pressKey()
    if (name === 'x') { window.shell.kbKey('bksp'); return setKb((m) => ({ ...m, value: m.value.slice(0, -1) })) }
    if (name === 'y') { window.shell.kbType(' '); return setKb((m) => ({ ...m, value: tail(m.value + ' ') })) }
    if (name === 'start') { window.shell.kbKey('enter'); return close() }          // Enter, then put the keyboard away
    if (name === 'back') return close()
  }
  const navRef = useRef(onNav)
  navRef.current = onNav

  useEffect(() => {
    const theme = () => window.shell.boot().then((b) => applyTheme({ ...DEFAULT_THEME, ...b.theme })).catch(() => {})
    theme()
    window.shell.onHud(notify)
    window.shell.onHold(setHold)
    window.shell.onSwitcher(setSw)
    window.shell.onNav((n) => navRef.current(n))
    window.shell.onOverlayShow((d) => {
      if (d.view === 'keyboard') { setKb(FRESH_KB); setView('keyboard'); theme() }
      else if (d.view === 'hud') { setView('hud'); if (d.text) notify(d.text) }
      else if (d.view === 'hold') { setView('hold'); setHold(null) }
      else if (d.view === 'switcher') { setView('switcher') }
      else { setView('hidden'); setHold(null); setSw(null) }                  // hidden: forget everything, so the next show starts clean
    })
    const onKey = (e) => { const n = KEYMAP[e.key]; if (n) { e.preventDefault(); navRef.current(n) } }     // keyboard for development
    const f = () => setVp({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', f)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('resize', f) }
  }, [])   // eslint-disable-line react-hooks/exhaustive-deps

  const scale = Math.min(vp.h / 1080, vp.w / 1700)
  return (
    <div className="relative overflow-hidden text-white" style={{ width: vp.w / scale, height: vp.h / scale, transform: `scale(${scale})`, transformOrigin: '0 0' }}>
      <AnimatePresence>
        {view === 'keyboard' && <KeyboardView key="kb" m={kb} dock hint="A type  ·  X delete  ·  Y space  ·  Start enter  ·  B close  ·  L1 + R1 + X hide" />}
      </AnimatePresence>
      {view === 'switcher' && sw && <SwitcherView sw={sw} />}
      {hold && <HoldCard hold={hold} />}
      <Toast t={toast} />
    </div>
  )
}
