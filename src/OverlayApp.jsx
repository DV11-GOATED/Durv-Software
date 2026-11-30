// A transparent window (see createOverlay in main.js) that shows the on-screen keyboard, and small toasts, over whatever is
// running. It never takes focus, so what you type goes to the app underneath. It does not use the page's Gamepad API (that goes
// silent whenever a game has focus): all input arrives as `NAV <name>` lines from the input bridge via window.shell.onNav.
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import { KeyboardView, buildRows, moveKey } from './Keyboard'
import { Toast } from './ui'
import { applyTheme, DEFAULT_THEME } from './theme'

const FRESH_KB = { title: 'Type into the app', value: '', mask: false, show: false, layer: 'abc', r: 1, c: 0 }
const KEYMAP = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'confirm', Escape: 'back', x: 'x', y: 'y', m: 'start' }
const tail = (v) => v.slice(-28)

export default function OverlayApp() {
  const [view, setView] = useState('hidden')          // hidden | keyboard | hud
  const [kb, setKb] = useState(FRESH_KB)
  const [toast, setToast] = useState(null)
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
    window.shell.onNav((n) => navRef.current(n))
    window.shell.onOverlayShow((d) => {
      if (d.view === 'keyboard') { setKb(FRESH_KB); setView('keyboard'); theme() }
      else if (d.view === 'hud') { setView('hud'); if (d.text) notify(d.text) }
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
      <Toast t={toast} />
    </div>
  )
}
