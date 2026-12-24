# Changelog

## 1.0.0

First release: controller-first game launcher with optional Windows shell mode.

### Features
- Steam import and games-folder scanning, shortcut-first launching
- Global controller shortcuts: home, window switcher, on-screen keyboard, Controller Mouse
- PlayStation controller support for those shortcuts
- Safe mode after 3 failed starts, emergency exit key, diagnostics export
- Shell install and restore scripts

### Fixed before release
- Diagnostics could include your Windows user name (inside the settings section)
- Window switcher name handling for Windows paths
- The "keep holding" bar lagged slightly behind
- Install script looked in the wrong folder, and could back up Durv Software as the "original" shell

### Known limits
- Unsigned builds show a SmartScreen warning
- Only the DualShock 4 / DualSense layout is assumed for non-Xbox pads
