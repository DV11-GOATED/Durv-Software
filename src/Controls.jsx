// The Controls screen: every shortcut on one page. Shown automatically the first time, and from Settings > Controls.
import { Overlay, glass } from './ui'

const GROUPS = [
  { title: 'Anywhere, even inside a game', rows: [
    ['Hold  L1 + R1 + L3 + R3', 'Back to Durv Software'],
    ['Hold  L2 + R2 + L3 + R3', 'Window switcher   (◀ ▶ choose · A switch · B cancel)'],
    ['Hold  L1 + R1 + X', 'On-screen keyboard (types into the app in front)'],
    ['Select + LB', 'Controller Mouse on / off'],
  ] },
  { title: 'Controller Mouse', rows: [
    ['Left stick / D-pad', 'Move the cursor'],
    ['Right stick', 'Scroll'],
    ['A   /   B', 'Left click (hold to drag)   /   right click'],
    ['X', 'On-screen keyboard'],
  ] },
  { title: 'In the launcher', rows: [
    ['D-pad / left stick', 'Move   ·   A launch   ·   B back'],
    ['X   /   Y   /   Start', 'Appearance   /   change art   /   Settings'],
    ['Select (tap)', 'Quick menu'],
    ['LB / RB', 'Volume down / up'],
  ] },
  { title: 'If something goes wrong', rows: [
    ['Ctrl + Alt + Shift + E', 'Exit to the Windows desktop (keyboard)'],
    ['Power > Desktop', 'Exit to Windows from the menu'],
  ] },
]

export default function ControlsView() {
  return (
    <Overlay>
      <div className={`w-[1180px] rounded-[32px] p-9 ${glass}`}>
        <h2 className="text-4xl font-semibold">Controls</h2>
        <p className="mt-1 text-xl text-white/55">Xbox button names. On a PlayStation pad: ✕ = A, ○ = B, □ = X, △ = Y, L1 / R1 = LB / RB, L2 / R2 = LT / RT, Share = Select, Options = Start.</p>
        <div className="mt-6 grid grid-cols-2 gap-x-10 gap-y-6">
          {GROUPS.map((g) => (
            <div key={g.title}>
              <div className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-white/45">{g.title}</div>
              <div className="flex flex-col gap-2">
                {g.rows.map(([k, v]) => (
                  <div key={k} className="flex items-baseline gap-4">
                    <span className="min-w-[250px] rounded-lg bg-white/10 px-3 py-1 text-xl font-medium" style={{ boxShadow: 'inset 0 -2px 0 rgb(var(--p) / .55)' }}>{k}</span>
                    <span className="text-xl text-white/75">{v}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-7 text-center text-lg text-white/45">Press  A  or  B  to close · find this again in Settings &gt; Controls</div>
      </div>
    </Overlay>
  )
}
