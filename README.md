# Durv Software v1.0.0

A PlayStation-inspired, controller-first desktop shell and game launcher for Windows. Built to turn any Windows PC or laptop into a fast, console-style interface with zero login friction, custom themes, background music integration, and seamless fullscreen game launches.

---

## Downloads

Grab the latest release from the **[Releases](https://github.com/DV11-GOATED/Durv-Software/releases/latest)** page:

- **`Durv Software Setup 1.0.0.exe`** — Standard Windows installer (**recommended** for fastest startup, Start Menu shortcuts, and direct Windows shell boot).
- **`Durv Software 1.0.0.exe`** — Standalone portable executable (runs immediately with no installation required).

> **Windows SmartScreen Note:** Because this is an independent open-source release without a commercial code-signing certificate, Windows SmartScreen may display *"Windows protected your PC"* on first launch. Click **More info** → **Run anyway** to proceed.

---

## Key Features

- **Unified Game Library:** Imports installed **Steam** games and scans your games folder (`.exe` files and shortcuts). Epic games inside that folder start through the Epic launcher. Other stores work if you put a shortcut in the folder.
- **Controller-First UI:** PlayStation-style horizontal game library, full Xbox & PlayStation gamepad support, custom wallpapers, user avatars, and smooth fullscreen launch transitions.
- **Quick Menu & Background Music:** Built-in **Spotify** and **Apple Music** playback controls alongside system volume, Wi-Fi, and Bluetooth settings without leaving the launcher.
- **Fast Boot & Shell Mode:** Launch as a normal desktop app or configure as your default Windows user shell (`Winlogon\Shell`) so your PC boots straight into Durv Software.

---

## Controls

PlayStation names: ✕ = A, ○ = B, □ = X, △ = Y, L1/R1 = LB/RB, L2/R2 = LT/RT, Share = Select, Options = Start.

**Anywhere, even inside a game**

| Do this | What happens |
| :--- | :--- |
| Hold `L1 + R1 + L3 + R3` | Back to Durv Software |
| Hold `L2 + R2 + L3 + R3` | Window switcher (◀ ▶ choose, A switch, B cancel) |
| Hold `L1 + R1 + X` | On-screen keyboard |
| `Select + LB` | Controller Mouse on / off |

**Controller Mouse:** left stick or D-pad moves, right stick scrolls, A is left click (hold to drag), B is right click, X opens the keyboard.

**In the launcher**

| Action | Controller | Keyboard |
| :--- | :--- | :--- |
| Move / launch / back | D-pad or left stick / A / B | Arrows / Enter / Esc |
| Appearance / artwork / Settings | X / Y / Start | X / Y / Tab |
| Quick menu | Select | Q |
| Volume down / up | LB / RB | - / + |

## How games start

If a game folder has a shortcut (`.lnk` or `.url`), the shortcut is used, because it carries the right arguments and store link. Otherwise the largest `.exe` is used. Change the order in Settings or with `launchPriority` (`["shortcut","exe"]` or `["exe","shortcut"]`). A target you set by hand always wins.

## PlayStation controllers

Shortcuts read Xbox-style pads directly, and PlayStation pads through Windows' older joystick system (`padFallback`, on by default). Limits:

- The button layout assumed is the DualShock 4 / DualSense one. Other pads, including Switch Pro, may have buttons in the wrong places.
- L2 and R2 count as simply pressed or not pressed.

## Recovery and safe mode

- `Ctrl + Alt + Shift + E` closes Durv Software and starts the Windows desktop.
- After 3 starts in a row that fail, the next one is **Safe Mode**: the desktop is started as well, and the controller helper, custom cursors and return screen are off. Your saved settings are not changed.
- Safe Mode needs the app to get far enough to start. If you see only a blank screen, press `Ctrl + Shift + Esc`, then **File > Run new task > explorer.exe**.

## Settings file

`config.json` is in `%APPDATA%\\Durv Software`. Restart the app after editing it.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `gamesFolders` | `[]` | Where your games are |
| `scanDepth` | `4` | How many folder levels to search |
| `launchPriority` | `["shortcut","exe"]` | How game folders start |
| `importSteam` / `showSteam` | `true` | Steam games / Steam tile |
| `sort` | `"recent"` | `recent`, `playtime` or `name` |
| `startupAnimation` / `startupSound` | `true` | Intro |
| `inputBridge` | `true` | Controller shortcuts |
| `padFallback` | `true` | PlayStation pads for shortcuts |
| `returnHoldMs` | `700` | Hold time to go home (ms) |
| `overlayHoldMs` | `500` | Hold time for the keyboard |
| `switcherHoldMs` | `500` | Hold time for the switcher |
| `returnSplash` | `true` | Return screen |
| `returnMinimizesGame` | `true` | Minimize (never close) a game that blocks going home |
| `switcherTakesFocus` | `true` | Stops games reading the pad while switching |
| `returnTopMs` / `returnMinMs` / `returnOutMs` | `3000` / `1100` / `450` | Return timing (ms) |
| `customCursor` / `cursorSize` | `true` / `64` | Cursor (32 to 256) |
| `minimizeOnLaunch` | `false` | Minimize when a game opens |
| `closeExplorerWithMusic` | `true` | Close Explorer with music, if the app started it |
| `controlsSeen` | `false` | Controls screen already shown |
| `bridgeDebug` | `false` | Log every button press |
| `ignore` | installers etc. | Program names to skip |

## Troubleshooting

- **Shortcuts do nothing:** open `bridge.log` in the settings folder. `bridgeDebug: true` adds button presses.
- **Reporting a bug:** use the diagnostics export in Settings. User and computer names are removed and the PIN is never included, but read the file before sharing: game and folder names remain.

## Installation & Quick Start

### Option A: Standard App Mode (Recommended First)
1. Download and run **`Durv Software Setup 1.0.0.exe`**.
2. Once installed, Durv Software launches automatically and creates a Desktop and Start Menu shortcut.
3. Add your games, customize your wallpaper and avatar, and test controller navigation.

### Option B: Direct Console Boot Mode (Windows Shell Replacement)
If you want Windows to boot straight into **Durv Software** instead of the standard desktop:

Download `install-shell.ps1` and `restore-shell.ps1` from the `scripts` folder, then in PowerShell, in that folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-shell.ps1
```

Add `-ExePath "D:\path\Durv Software.exe"` if you installed elsewhere. It backs up your current setting and only changes your own user. Restart to boot into Durv Software. To undo:

```powershell
powershell -ExecutionPolicy Bypass -File .\restore-shell.ps1
```

---

## Updating Cleanly

To avoid duplicate entries in Windows **Installed apps** when upgrading to a newer version:

1. Press **`Ctrl + Shift + Esc`** to open Task Manager.
2. If **Durv Software** is currently running, select it and click **End task**.
3. Run the new **`Durv Software Setup`** installer—it will update your existing installation in-place while preserving your saved settings, wallpapers, and Registry `Shell` path.

---

## Uninstalling Safely

> ⚠️ **Important (If Using Direct Console Boot Mode):** Run `restore-shell.ps1` **before** uninstalling Durv Software. If `Winlogon\Shell` still points to a deleted `.exe`, Windows will hang on a grey/black screen for several seconds at startup before falling back to the desktop.

1. **Run `restore-shell.ps1` first** (see above).
2. **Close any running instance:**
   - Open Task Manager (**`Ctrl + Shift + Esc`**) and end any active **Durv Software** task.
3. **Uninstall the application:**
   - Press **`Win + I`** → **Apps** → **Installed apps** → search for **Durv Software** → click **`...`** → **Uninstall**. *(If you used the portable `.exe`, simply delete that file.)*
4. **Remove user data (optional):**
   - Press **`Win + R`**, type `%APPDATA%`, and delete the **`Durv Software`** folder if you want to wipe saved preferences and cached artwork.

---

## Building from Source

```bash
git clone https://github.com/DV11-GOATED/Durv-Software.git
cd Durv-Software
npm ci
npm run test:logic   # quick tests (needs a C# compiler; built into Windows)
npm run build
```

`npm test` also runs the app tests (run `npx vite build` first; on Linux also install `mono-mcs` and `xvfb`). They use a temporary settings folder, never your real one.

To publish a release, push a tag such as `v1.0.0`. To sign it, add the `CSC_LINK` and `CSC_KEY_PASSWORD` repository secrets.

Compiled Windows installer and portable executables will be generated inside the `release/` directory.
