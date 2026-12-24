# Windows test checklist

Before starting, make sure you know this way out: Ctrl+Shift+Esc > File > Run new task > explorer.exe

## Install
- [ ] Install the Setup exe. Note the folder it lands in under %LOCALAPPDATA%\Programs
- [ ] Settings folder: bridge.log says "helper: compiled ...bridge.exe"

## Shell scripts and recovery
- [ ] Run install-shell.ps1, restart: you boot into Durv Software
- [ ] Ctrl+Alt+Shift+E gets you the desktop
- [ ] Safe mode: close the app, put {"unhealthy": 3} in boot-state.json, start it. You see the Safe Mode screen and the desktop; config.json is unchanged
- [ ] Run restore-shell.ps1, restart: normal desktop

## Screens
- [ ] At 1080p, Controls, Advanced settings and Safe Mode fit on screen
- [ ] All three can be used and closed with only a controller

## Controller (do once with Xbox, once with PlayStation)
- [ ] Hold L1+R1+L3+R3 from a game: you get home
- [ ] Same from a game running at a lower resolution: launcher fills the screen afterwards
- [ ] Switcher: opens, moves, picks, cancels; the game ignores the pad meanwhile
- [ ] Keyboard types into Notepad
- [ ] Controller Mouse: move, scroll, click, drag, right click, off again

## Launching
- [ ] A folder with a shortcut starts via the shortcut
- [ ] A folder with only an exe starts the exe
- [ ] Changing the priority setting changes which is used

## Diagnostics
- [ ] Export, open the file: your user name, computer name and PIN are not in it
