// Durv Software input bridge. Compiled by PowerShell's Add-Type (C# 5 only: no ?. , no $"" , no out var).
// ONE long-running process reads XInput for every pad, runs the global combos, drives the virtual mouse, and talks to
// the Electron main process over stdin / stdout (one line per message). Nothing is spawned per poll.
//
// stdout (events):   READY | PAD 0/1 | PADKIND xinput|hid | DBG ... (only with CS_DEBUG=1) | HOLD <home|switcher|keyboard> <0-100> <total ms> / HOLD none | RETURN | KEYBOARD_TOGGLE | MOUSE_TOGGLE | KEYBOARD | SWITCH_START | SWITCH_END | NAV <name>
// Combos: hold L2+R2+L3+R3 = task switcher | hold L1+R1+L3+R3 = back to Durv Software | hold L1+R1+X = on-screen keyboard | Select+LB = mouse.
// stdin  (commands): MODE idle|mouse|nav | SHELL <hwnd> | FOCUS <hwnd> | SAVEFG | RESTOREFG | TYPE <base64 utf8> |
//                    KEY bksp|enter|esc|tab | SWITCH | WINDOWS | ACTIVATE <hwnd> | FORCE <hwnd> [min] | CLICKWIN <hwnd> | CURSORSIZE <px> | CURSOR <arrow|hand|ibeam|wait|working> <file[|file]> (empty = restore all) | QUIT
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public struct PadState
{
    public bool Connected;
    public int Buttons;            // XInput button bits
    public int LT, RT;             // 0..255
    public int LX, LY, RX, RY;     // -32768..32767
}

public interface ISink
{
    void Emit(string line);                 // event to Electron
    void MoveBy(int dx, int dy);            // move the Windows cursor
    void Wheel(int delta);                  // 120 = one notch, positive = up
    void MouseButton(int which, bool down); // 0 = left, 1 = right
    void Key(int vk, bool down);
    int ForegroundPid();
    void TakeShell();
    int ScreenWidth();
}

// All the decisions live here (no Windows calls), so they can be unit-tested with simulated pad input.
public class Core
{
    public const int DPAD_UP = 0x0001, DPAD_DOWN = 0x0002, DPAD_LEFT = 0x0004, DPAD_RIGHT = 0x0008;
    public const int START = 0x0010, BACK = 0x0020, LB = 0x0100, RB = 0x0200;
    public const int THUMB_L = 0x0040, THUMB_R = 0x0080;           // L3 / R3 (stick clicks)
    public const int BTN_A = 0x1000, BTN_B = 0x2000, BTN_X = 0x4000, BTN_Y = 0x8000;
    public const int VK_TAB = 0x09, VK_ESC = 0x1B, VK_LSHIFT = 0xA0, VK_LMENU = 0xA4;

    const int TRIG_ON = 170, TRIG_OFF = 110;
    const double STICK_DZ = 0.20;

    readonly ISink s;
    readonly int appPid, returnHold, comboHold;
    readonly long switchHold;              // L2 + R2 + L3 + R3 must be down this long (ms) to open the switcher
    string mode = "idle";
    public string Mode { get { return mode; } }

    int prevB; long last;
    bool ltOn, rtOn, homeWas;
    long swSince = -1; bool swFired;
    long homeSince; bool homeFired;
    long cooldownUntil;
    long kbSince = -1; bool kbFired;       // L1 + R1 + X held: on-screen keyboard on / off
    // A combo that drops out for less than this (finger jitter, analog trigger noise) counts as still held, so the progress bar
    // keeps filling instead of flickering. Firing still needs the real buttons down, so letting go never triggers by accident.
    const long DROP_GRACE = 150;
    long homeLast = -10000, swLastSeen = -10000, kbLastSeen = -10000;
    bool swallow;
    string progName; int progPct = -1;     // hold-progress bar state (see Progress)

    bool swActive; long swLast; bool swNavArmed, swAHeld, swBHeld;
    readonly bool[] swRepWas = new bool[2];
    readonly long[] swRepNext = new long[2];

    bool leftDown, rightDown;
    double accX, accY, wheelAcc, dpadHold;

    readonly bool[] repWas = new bool[6];
    readonly long[] repNext = new long[6];
    static readonly string[] RepNames = { "up", "down", "left", "right", "lb", "rb" };

    public Core(ISink sink, int appPid, int returnHoldMs, int comboHoldMs, int switcherHoldMs = 500)
    {
        s = sink; this.appPid = appPid;
        switchHold = switcherHoldMs < 100 ? 500 : switcherHoldMs;
        returnHold = returnHoldMs < 200 ? 700 : returnHoldMs;
        comboHold = comboHoldMs < 100 ? 500 : comboHoldMs;
    }

    static double Norm(int v) { double d = v / 32767.0; return d > 1 ? 1 : d < -1 ? -1 : d; }

    public void SetMode(string m)
    {
        if (m != "idle" && m != "mouse" && m != "nav") return;
        if (m == mode) return;
        ReleaseMouse();
        mode = m;
        swallow = true;                      // ignore whatever is already held when the mode changes
        for (int i = 0; i < repWas.Length; i++) repWas[i] = false;
        accX = accY = wheelAcc = dpadHold = 0;
    }

    void ReleaseMouse()
    {
        if (leftDown) { s.MouseButton(0, false); leftDown = false; }
        if (rightDown) { s.MouseButton(1, false); rightDown = false; }
    }

    // Everything held down (Alt for the task switcher, mouse buttons) is let go. Call before exiting.
    public void Shutdown()
    {
        ReleaseMouse();
        swActive = false;
    }


    // Progress for the on-screen hold bar: "HOLD <name> <0-100>" while a combo is being held (only after 120 ms, so a brief
    // accidental press never flashes a bar), and "HOLD none" when it ends. Throttled to a handful of updates per hold.
    void Progress(string name, long since, long need, long lastDown)
    {
        long el = lastDown - since;                    // time the buttons were really down (frozen during a dropout)
        if (name != null && el < 120) name = null;
        int pct = name == null ? -1 : (int)Math.Min(100L, el * 100 / need);
        // Only a few updates per hold: the on-screen bar animates ITSELF from the start time and the total length (smooth at the
        // display's frame rate); these just correct it if the two ever disagree (e.g. during a short dropout).
        if (name == progName && (name == null || (pct < 100 && Math.Abs(pct - progPct) < 10))) return;
        progName = name; progPct = pct;
        s.Emit(name == null ? "HOLD none" : "HOLD " + name + " " + pct + " " + need);
    }
    void ClearProgress() { Progress(null, 0, 1, 0); }

    public void StartSwitcher(long now)
    {
        if (swActive) return;
        ReleaseMouse();
        swActive = true; swLast = now; swNavArmed = false; swAHeld = swBHeld = false;
        swRepWas[0] = swRepWas[1] = false;
        s.Emit("SWITCH_START");              // Electron lists the open windows and shows its own switcher; this class just reports the pad
    }

    // pick = true: switch to the chosen window; false: close the switcher and stay where you were
    void EndSwitcher(bool pick, long now)
    {
        if (!swActive) return;
        swActive = false;
        cooldownUntil = now + 500;
        swallow = true;
        s.Emit(pick ? "SWITCH_PICK" : "SWITCH_CANCEL");
    }

    // Left / right through the open windows, with key-repeat while held.
    void SwRep(int i, bool down, int dir, long now)
    {
        if (!down) { swRepWas[i] = false; return; }
        if (!swRepWas[i]) { swRepWas[i] = true; swRepNext[i] = now + 380; s.Emit("SWITCH_NAV " + dir); swLast = now; }
        else if (now >= swRepNext[i]) { swRepNext[i] = now + 130; s.Emit("SWITCH_NAV " + dir); swLast = now; }
    }

    public void Tick(PadState p, long now)
    {
        long dtl = last == 0 ? 16 : now - last;
        last = now;
        double dt = dtl < 1 ? 1 : dtl > 100 ? 100 : dtl;

        if (!p.Connected)
        {
            ReleaseMouse();
            if (swActive) EndSwitcher(false, now);
            prevB = 0; ltOn = rtOn = homeWas = false; swSince = -1; swFired = false; kbSince = -1; kbFired = false;
            ClearProgress();
            return;
        }

        int b = p.Buttons;
        int pressed = b & ~prevB, released = ~b & prevB;
        prevB = b;
        ltOn = ltOn ? p.LT > TRIG_OFF : p.LT > TRIG_ON;
        rtOn = rtOn ? p.RT > TRIG_OFF : p.RT > TRIG_ON;
        bool selHeld = (b & BACK) != 0;

        // ---- L1 + R1 + X, held: on-screen keyboard on / off (triggers and sticks must be up, so it never fights the home / switcher combos) ----
        const int KEYBOARD_COMBO = LB | RB | BTN_X;
        bool kbRaw = (b & KEYBOARD_COMBO) == KEYBOARD_COMBO && !ltOn && !rtOn && (b & (THUMB_L | THUMB_R)) == 0 && !selHeld;
        if (kbRaw) kbLastSeen = now;
        bool kbHeld = kbRaw || (kbSince >= 0 && now - kbLastSeen < DROP_GRACE);
        if (kbHeld)
        {
            if (kbSince < 0) kbSince = now;
            if (kbRaw && !kbFired && now - kbSince >= comboHold && !swActive) { kbFired = true; ClearProgress(); s.Emit("KEYBOARD_TOGGLE"); }
        }
        else { kbSince = -1; kbFired = false; }

        // ---- Select + LB: virtual mouse on/off ----
        if (selHeld && (b & LB) != 0 && (pressed & (BACK | LB)) != 0 && !swActive) s.Emit("MOUSE_TOGGLE");

        // L1+R1+L3+R3 = home, L2+R2+L3+R3 = switcher. They share L3+R3, so each one requires the other's pair to be UP:
        // pressing all six opens neither.
        const int HOME_COMBO = LB | RB | THUMB_L | THUMB_R;
        const int STICKS = THUMB_L | THUMB_R;
        bool homeRaw = (b & HOME_COMBO) == HOME_COMBO && !ltOn && !rtOn;
        if (homeRaw) homeLast = now;
        bool homeHeld = homeRaw || (homeWas && now - homeLast < DROP_GRACE);

        // ---- L2 + R2 + L3 + R3 held together: Alt+Tab style switcher ----
        bool swRaw = ltOn && rtOn && (b & STICKS) == STICKS && (b & (LB | RB)) == 0;
        if (swRaw) swLastSeen = now;
        bool swHeld = swRaw || (swSince >= 0 && now - swLastSeen < DROP_GRACE);
        bool swEdge = false;
        if (swHeld)
        {
            if (swSince < 0) swSince = now;
            if (swRaw && !swFired && now - swSince >= switchHold) { swFired = true; swEdge = true; }
        }
        else { swSince = -1; swFired = false; }

        // ---- hold L1 + R1 + L3 + R3 together: back to Durv Software ----
        if (homeHeld && !homeWas) { homeSince = now; homeFired = false; }
        if (homeRaw && !homeFired && !swActive && now - homeSince >= returnHold && now >= cooldownUntil)
        {
            homeFired = true;
            cooldownUntil = now + 1200;
            ClearProgress();
            if (s.ForegroundPid() != appPid) s.Emit("RETURN");     // Electron raises its own window behind the "returning" splash
        }
        homeWas = homeHeld;

        // ---- progress bar for whichever hold combo is being held ----
        if (swActive) ClearProgress();
        else if (homeHeld && !homeFired && now >= cooldownUntil) Progress("home", homeSince, returnHold, homeLast);
        else if (swHeld && !swFired) Progress("switcher", swSince, switchHold, swLastSeen);
        else if (kbHeld && !kbFired) Progress("keyboard", kbSince, comboHold, kbLastSeen);
        else ClearProgress();

        // ---- switcher is open: it owns the pad ----
        if (swActive)
        {
            double sx = Norm(p.LX);
            // Ignore the stick / d-pad until everything from the opening combo has been let go (L3 and R3 are stick clicks).
            if (!swNavArmed && Math.Abs(sx) < 0.4 && (b & (DPAD_LEFT | DPAD_RIGHT | LB | RB)) == 0) swNavArmed = true;
            if (swNavArmed)
            {
                SwRep(0, (b & (LB | DPAD_LEFT)) != 0 || sx < -0.6, -1, now);
                SwRep(1, (b & (RB | DPAD_RIGHT)) != 0 || sx > 0.6, 1, now);
                if (swEdge) { s.Emit("SWITCH_NAV 1"); swLast = now; }          // L2+R2+L3+R3 again = next window
            }
            // A / B act on RELEASE, and only if they were pressed while the switcher was open. Otherwise the window you switch TO
            // (a game library, say) would receive the A that is still held down and launch something.
            if ((pressed & BTN_A) != 0) swAHeld = true;
            if ((pressed & BTN_B) != 0) swBHeld = true;
            if ((released & BTN_A) != 0 && swAHeld) EndSwitcher(true, now);
            else if ((released & BTN_B) != 0 && swBHeld) EndSwitcher(false, now);
            else if (now - swLast > 10000) EndSwitcher(false, now);              // nothing touched for 10 s: close it
            return;
        }
        if (swEdge && now >= cooldownUntil) { StartSwitcher(now); return; }

        // ---- mode specific ----
        if (swallow)
        {
            const int ANY = DPAD_UP | DPAD_DOWN | DPAD_LEFT | DPAD_RIGHT | START | BACK | LB | RB | BTN_A | BTN_B | BTN_X | BTN_Y;
            bool stickBusy = mode == "nav" && (Math.Abs(Norm(p.LX)) > 0.55 || Math.Abs(Norm(p.LY)) > 0.55);
            if ((b & ANY) == 0 && !stickBusy) swallow = false; else return;
        }
        if (selHeld) { ReleaseMouse(); return; }           // Select is a chord prefix: nothing else acts while it is down

        if (mode == "mouse") MouseTick(p, b, pressed, released, dt);
        else if (mode == "nav") NavTick(p, b, pressed, released, now);
    }

    // ---------------- virtual mouse ----------------
    void MouseTick(PadState p, int b, int pressed, int released, double dt)
    {
        double scale = s.ScreenWidth() / 1920.0;
        if (scale < 0.5) scale = 0.5; else if (scale > 2.5) scale = 2.5;

        double lx = Norm(p.LX), ly = Norm(p.LY);
        double mag = Math.Sqrt(lx * lx + ly * ly);
        double vx = 0, vy = 0;
        if (mag > STICK_DZ)
        {
            double m = (mag - STICK_DZ) / (1.0 - STICK_DZ);
            if (m > 1) m = 1;
            double speed = (40.0 + 1460.0 * m * m) * scale;       // gentle near the centre, fast at full deflection
            vx += lx / mag * speed;
            vy += -ly / mag * speed;                               // XInput Y is up, the screen's Y is down
        }
        int dx = ((b & DPAD_RIGHT) != 0 ? 1 : 0) - ((b & DPAD_LEFT) != 0 ? 1 : 0);
        int dy = ((b & DPAD_DOWN) != 0 ? 1 : 0) - ((b & DPAD_UP) != 0 ? 1 : 0);
        if (dx != 0 || dy != 0)
        {
            dpadHold += dt;
            double sp = (260.0 + 1100.0 * Math.Min(1.0, dpadHold / 1200.0)) * scale;
            vx += dx * sp; vy += dy * sp;
        }
        else dpadHold = 0;

        accX += vx * dt / 1000.0; accY += vy * dt / 1000.0;
        int ix = (int)accX, iy = (int)accY;
        if (ix != 0 || iy != 0) { accX -= ix; accY -= iy; s.MoveBy(ix, iy); }

        double ry = Norm(p.RY), ary = Math.Abs(ry);
        if (ary > STICK_DZ)
        {
            double m = (ary - STICK_DZ) / (1.0 - STICK_DZ);
            wheelAcc += Math.Sign(ry) * m * m * 1800.0 * dt / 1000.0;    // up to 15 notches a second
            if (Math.Abs(wheelAcc) >= 20) { int w = (int)wheelAcc; wheelAcc -= w; s.Wheel(w); }
        }
        else wheelAcc = 0;

        if ((pressed & BTN_A) != 0 && !leftDown) { s.MouseButton(0, true); leftDown = true; }
        if ((released & BTN_A) != 0 && leftDown) { s.MouseButton(0, false); leftDown = false; }
        if ((pressed & BTN_B) != 0 && !rightDown) { s.MouseButton(1, true); rightDown = true; }
        if ((released & BTN_B) != 0 && rightDown) { s.MouseButton(1, false); rightDown = false; }
        if ((pressed & BTN_X) != 0 && (b & (LB | RB)) == 0) s.Emit("KEYBOARD");    // L1+R1+X is the keyboard toggle, not a plain X
    }

    // ---------------- navigation forwarded to the overlay / on-screen keyboard ----------------
    void Rep(int i, bool down, long now)
    {
        if (!down) { repWas[i] = false; return; }
        if (!repWas[i]) { repWas[i] = true; s.Emit("NAV " + RepNames[i]); repNext[i] = now + 380; }
        else if (now >= repNext[i]) { s.Emit("NAV " + RepNames[i]); repNext[i] = now + 120; }
    }

    void NavTick(PadState p, int b, int pressed, int released, long now)
    {
        if ((b & (LB | RB)) == (LB | RB)) return;           // L1 + R1 together is the start of the overlay combo: not menu input
        double lx = Norm(p.LX), ly = Norm(p.LY);
        Rep(0, (b & DPAD_UP) != 0 || ly > 0.55, now);
        Rep(1, (b & DPAD_DOWN) != 0 || ly < -0.55, now);
        Rep(2, (b & DPAD_LEFT) != 0 || lx < -0.55, now);
        Rep(3, (b & DPAD_RIGHT) != 0 || lx > 0.55, now);
        Rep(4, (b & LB) != 0, now);
        Rep(5, (b & RB) != 0, now);
        if ((pressed & BTN_A) != 0) s.Emit("NAV confirm");
        if ((pressed & BTN_B) != 0) s.Emit("NAV back");
        if ((pressed & BTN_X) != 0) s.Emit("NAV x");
        if ((pressed & BTN_Y) != 0) s.Emit("NAV y");
        if ((released & START) != 0) s.Emit("NAV start");     // on release
    }
}

// ---------------- the Windows side ----------------
[StructLayout(LayoutKind.Sequential)] public struct XGP { public ushort Buttons; public byte LT; public byte RT; public short LX; public short LY; public short RX; public short RY; }
[StructLayout(LayoutKind.Sequential)] public struct XST { public uint Packet; public XGP Pad; }
[StructLayout(LayoutKind.Sequential)] public struct PT { public int X; public int Y; }
[StructLayout(LayoutKind.Sequential)] public struct JOYINFOEX { public uint dwSize, dwFlags, dwXpos, dwYpos, dwZpos, dwRpos, dwUpos, dwVpos, dwButtons, dwButtonNumber, dwPOV, dwReserved1, dwReserved2; }
[StructLayout(LayoutKind.Sequential)] public struct RC { public int L, T, R, B; }
[StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public PT pt; }
public delegate bool EnumProc(IntPtr h, IntPtr l);
[StructLayout(LayoutKind.Sequential)] public struct KBI { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
[StructLayout(LayoutKind.Sequential)] public struct MSI { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
[StructLayout(LayoutKind.Explicit)] public struct INU { [FieldOffset(0)] public MSI mi; [FieldOffset(0)] public KBI ki; }
[StructLayout(LayoutKind.Sequential)] public struct INP { public uint type; public INU u; }

public static class Native
{
    [DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")] public static extern int XGet14(int user, out XST s);
    [DllImport("xinput9_1_0.dll", EntryPoint = "XInputGetState")] public static extern int XGet91(int user, out XST s);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool altTab);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RC r);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(PT p);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CURSORINFO ci);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);
    [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder sb, ref uint size);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out PT p);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INP[] inputs, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadCursorFromFile(string path);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr LoadImage(IntPtr hinst, string name, uint type, int cx, int cy, uint load);
    [DllImport("user32.dll")] public static extern bool SetSystemCursor(IntPtr h, uint id);
    [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, uint param, IntPtr pv, uint winIni);
    [DllImport("winmm.dll")] public static extern uint joyGetPosEx(uint id, ref JOYINFOEX info);
    [DllImport("winmm.dll")] public static extern uint timeBeginPeriod(uint ms);
    [DllImport("winmm.dll")] public static extern uint timeEndPeriod(uint ms);
}

public class WinSink : ISink
{
    static readonly object outLock = new object();
    public IntPtr Shell = IntPtr.Zero;
    public IntPtr Saved = IntPtr.Zero;
    readonly int appPid;
    public WinSink(int appPid) { this.appPid = appPid; }

    public void Emit(string line) { lock (outLock) { Console.Out.WriteLine(line); Console.Out.Flush(); } }

    // Moves the pointer with a real, injected mouse input event (absolute, across the whole virtual desktop) instead of
    // SetCursorPos. SetCursorPos produces no input event, which is why a pad-driven cursor could stay dead / invisible until a
    // physical mouse had been touched. The position is tracked as a float so slow movement doesn't lose sub-pixel steps.
    double fx, fy; bool fvalid; int lastX, lastY;
    public void MoveBy(int dx, int dy)
    {
        PT p;
        if (!Native.GetCursorPos(out p)) return;
        if (!fvalid || Math.Abs(p.X - lastX) > 2 || Math.Abs(p.Y - lastY) > 2) { fx = p.X; fy = p.Y; fvalid = true; }   // something else moved it: follow
        int vx = Native.GetSystemMetrics(76), vy = Native.GetSystemMetrics(77), vw = Native.GetSystemMetrics(78), vh = Native.GetSystemMetrics(79);
        if (vw < 2 || vh < 2) { Native.SetCursorPos(p.X + dx, p.Y + dy); return; }
        fx = Math.Max(vx, Math.Min(vx + vw - 1, fx + dx));
        fy = Math.Max(vy, Math.Min(vy + vh - 1, fy + dy));
        INP[] a = new INP[1];
        a[0].type = 0;                                                         // INPUT_MOUSE
        a[0].u.mi.dx = (int)Math.Round((fx - vx) * 65535.0 / (vw - 1));
        a[0].u.mi.dy = (int)Math.Round((fy - vy) * 65535.0 / (vh - 1));
        a[0].u.mi.flags = 0x0001 | 0x8000 | 0x4000;                            // MOVE | ABSOLUTE | VIRTUALDESK
        if (Native.SendInput(1, a, Marshal.SizeOf(typeof(INP))) == 0) Native.SetCursorPos((int)Math.Round(fx), (int)Math.Round(fy));
        lastX = (int)Math.Round(fx); lastY = (int)Math.Round(fy);
    }

    // Called when Controller Mouse turns on: a 1 px out-and-back nudge is a genuine mouse event, which makes Windows show the
    // pointer. Also logs the pointer state (flags: 1 = showing, 2 = suppressed, 0 = hidden) so bridge.log can tell us what happened.
    public void WakeCursor()
    {
        INP[] a = new INP[2];
        a[0].type = 0; a[0].u.mi.dx = 1; a[0].u.mi.flags = 0x0001;
        a[1].type = 0; a[1].u.mi.dx = -1; a[1].u.mi.flags = 0x0001;
        Native.SendInput(2, a, Marshal.SizeOf(typeof(INP)));
        fvalid = false;
        CURSORINFO ci = new CURSORINFO();
        ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
        if (Native.GetCursorInfo(ref ci)) Emit("CURSORINFO flags=" + ci.flags);
    }

    // A real click in the top-left corner of one of OUR windows, so that window is genuinely activated and its page has focus
    // (nothing else makes a freshly started shell take controller input before the first click). Only clicks if that window is
    // really the one under the pointer there, so it can never click into a game or another app.
    public bool ClickWindow(IntPtr h)
    {
        RC r;
        if (h == IntPtr.Zero || !Native.IsWindow(h) || !Native.GetWindowRect(h, out r)) return false;
        PT t = new PT(); t.X = r.L + 12; t.Y = r.T + 12;
        IntPtr under = Native.WindowFromPoint(t);
        if (under == IntPtr.Zero || Native.GetAncestor(under, 2) != h) return false;     // 2 = GA_ROOT
        PT old; Native.GetCursorPos(out old);
        Native.SetCursorPos(t.X, t.Y);
        Native.mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
        Thread.Sleep(30);
        Native.mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
        Native.SetCursorPos(old.X, old.Y);
        fvalid = false;
        return true;
    }

    // ---- the open windows, in Alt+Tab order (front-most first), as JSON ----
    static string Title(IntPtr h)
    {
        int n = Native.GetWindowTextLength(h);
        if (n <= 0) return "";
        StringBuilder sb = new StringBuilder(n + 2);
        Native.GetWindowText(h, sb, sb.Capacity);
        return sb.ToString();
    }
    static string ClassOf(IntPtr h) { StringBuilder sb = new StringBuilder(256); Native.GetClassName(h, sb, 256); return sb.ToString(); }
    static string ExeOf(uint pid)
    {
        IntPtr ph = Native.OpenProcess(0x1000, false, pid);                     // PROCESS_QUERY_LIMITED_INFORMATION
        if (ph == IntPtr.Zero) return "";
        try
        {
            StringBuilder sb = new StringBuilder(1024); uint sz = 1024;
            if (Native.QueryFullProcessImageName(ph, 0, sb, ref sz)) return sb.ToString();
        }
        finally { Native.CloseHandle(ph); }
        return "";
    }
    static string Json(string s)
    {
        StringBuilder sb = new StringBuilder("\"");
        foreach (char c in s)
        {
            if (c == '"') sb.Append("\\\"");
            else if (c == '\\') sb.Append("\\\\");
            else if (c < 32) sb.Append(' ');
            else sb.Append(c);
        }
        return sb.Append('"').ToString();
    }
    public string ListWindows()
    {
        List<string> items = new List<string>();
        Native.EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (items.Count >= 40) return false;
            bool self = Shell != IntPtr.Zero && h == Shell;
            if (!Native.IsWindowVisible(h)) return true;
            int ex = Native.GetWindowLong(h, -20);                                // GWL_EXSTYLE
            bool appwin = (ex & 0x00040000) != 0;                                 // WS_EX_APPWINDOW
            if ((ex & 0x00000080) != 0 && !appwin) return true;                   // tool windows are not in Alt+Tab
            if (!self && !appwin && Native.GetWindow(h, 4) != IntPtr.Zero) return true;   // owned windows (dialogs) neither
            int cloaked = 0;
            Native.DwmGetWindowAttribute(h, 14, out cloaked, 4);                  // DWMWA_CLOAKED: suspended UWP, other desktops
            if (cloaked != 0) return true;
            string title = Title(h);
            if (title.Length == 0) return true;
            string cls = ClassOf(h);
            if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return true;
            uint pid; Native.GetWindowThreadProcessId(h, out pid);
            if ((int)pid == appPid && !self) return true;                         // our own overlay / splash windows
            items.Add("{\"h\":\"" + h.ToInt64() + "\",\"title\":" + Json(title) + ",\"exe\":" + Json(ExeOf(pid)) + ",\"cls\":" + Json(cls)
                + ",\"min\":" + (Native.IsIconic(h) ? "true" : "false") + ",\"self\":" + (self ? "true" : "false") + "}");
            return true;
        }, IntPtr.Zero);
        return "[" + string.Join(",", items.ToArray()) + "]";
    }
    public void Wheel(int delta) { Native.mouse_event(0x0800, 0, 0, delta, UIntPtr.Zero); }
    public void MouseButton(int which, bool down)
    {
        uint f = which == 0 ? (down ? 0x0002u : 0x0004u) : (down ? 0x0008u : 0x0010u);
        Native.mouse_event(f, 0, 0, 0, UIntPtr.Zero);
    }
    public void Key(int vk, bool down)
    {
        bool ext = vk >= 0x21 && vk <= 0x2E;                       // arrows, home/end, insert/delete...
        uint flags = (down ? 0u : 2u) | (ext ? 1u : 0u);
        Native.keybd_event((byte)vk, 0, flags, UIntPtr.Zero);
    }
    public int ForegroundPid() { uint p; Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out p); return (int)p; }
    public int ScreenWidth() { return Native.GetSystemMetrics(0); }
    public void TakeShell() { Take(Shell); }

    // Windows only lets a process that just produced input steal the foreground, so tap Alt first.
    // Not needed (and skipped) when the window is already in front: that Alt tap would reach the page as a real keydown.
    public bool Take(IntPtr h)
    {
        if (h == IntPtr.Zero || !Native.IsWindow(h)) return false;
        if (Native.GetForegroundWindow() == h) return true;      // already in front: skip the Alt tap, it would reach the page as a real keydown
        if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
        // Windows only lets a process steal the foreground under certain conditions, so use every trick together:
        // an Alt tap (we just produced input), attaching to the current foreground thread's input queue, then asking three ways.
        Native.keybd_event(0x12, 0, 0, UIntPtr.Zero);
        Native.keybd_event(0x12, 0, 2, UIntPtr.Zero);
        IntPtr fg = Native.GetForegroundWindow();
        uint fgPid = 0;
        uint fgTid = fg != IntPtr.Zero ? Native.GetWindowThreadProcessId(fg, out fgPid) : 0;
        uint me = Native.GetCurrentThreadId();
        bool attached = fgTid != 0 && fgTid != me && Native.AttachThreadInput(me, fgTid, true);
        Native.BringWindowToTop(h);
        Native.SetForegroundWindow(h);
        Native.SwitchToThisWindow(h, true);
        if (attached) Native.AttachThreadInput(me, fgTid, false);
        return Native.GetForegroundWindow() == h;
    }

    // The "go home" version: if the window still isn't in front (a game that fights for the foreground), minimize whatever IS in
    // front (never closes it) and try again. Reports what happened to bridge.log: "FORCE ok=1 tries=2 was=<exe>".
    public bool ForceFront(IntPtr h, bool allowMinimize)
    {
        IntPtr fg0 = Native.GetForegroundWindow();
        uint pid0 = 0; Native.GetWindowThreadProcessId(fg0, out pid0);
        string was = ExeOf(pid0);
        int tries = 1;
        bool ok = Take(h);
        if (!ok) { Thread.Sleep(80); tries++; ok = Take(h); }
        if (!ok && allowMinimize && fg0 != IntPtr.Zero && fg0 != h && (int)pid0 != appPid)
        {
            Native.ShowWindow(fg0, 6);                                            // SW_MINIMIZE: get it out of the way
            Thread.Sleep(150); tries++; ok = Take(h);
        }
        Emit("FORCE ok=" + (ok ? 1 : 0) + " tries=" + tries + " was=" + (was.Length > 0 ? System.IO.Path.GetFileName(was) : "?"));
        return ok;
    }

    // The Windows arrow is swapped for our own while Durv Software runs, and put back afterwards.
    // SPI_SETCURSORS reloads the user's own cursor scheme, so restoring never loses their settings.
    public bool CursorSwapped;
    public int CursorSize = 64;          // pixels; the .cur files hold 32 / 48 / 64 / 96 / 128 / 256, so these load pixel-exact
    bool cursorHealed;
    static uint CursorId(string name)
    {
        switch (name)
        {
            case "arrow": return 32512;      // OCR_NORMAL
            case "ibeam": return 32513;      // OCR_IBEAM  (text select)
            case "wait": return 32514;       // OCR_WAIT   (busy)
            case "hand": return 32649;       // OCR_HAND   (link select)
            case "working": return 32650;    // OCR_APPSTARTING (arrow + busy)
        }
        return 0;
    }
    // pathList = candidate files separated by '|', tried in order (e.g. an animated .ani first, a plain .cur as the fallback).
    public void CursorApply(string name, string pathList)
    {
        uint id = CursorId(name);
        if (id == 0) return;
        if (!cursorHealed) { cursorHealed = true; Native.SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0); }   // heal anything a crashed earlier run left behind
        foreach (string p in pathList.Split('|'))
        {
            string file = p.Trim();
            // IMAGE_CURSOR = 2, LR_LOADFROMFILE = 0x10. Asking for an explicit size is what makes the cursor big and sharp
            // (LoadCursorFromFile always gives the small system size).
            IntPtr h = CursorSize > 0 ? Native.LoadImage(IntPtr.Zero, file, 2, CursorSize, CursorSize, 0x10) : IntPtr.Zero;
            if (h == IntPtr.Zero) h = Native.LoadCursorFromFile(file);
            if (h == IntPtr.Zero) continue;
            if (Native.SetSystemCursor(h, id)) CursorSwapped = true;
            return;
        }
    }
    public void CursorRestore()
    {
        if (!CursorSwapped) return;
        CursorSwapped = false;
        Native.SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0);
    }

    public void SaveForeground()
    {
        IntPtr h = Native.GetForegroundWindow();
        uint pid; Native.GetWindowThreadProcessId(h, out pid);
        Saved = (int)pid == appPid ? IntPtr.Zero : h;
    }
    public void RestoreForeground()
    {
        IntPtr h = Saved; Saved = IntPtr.Zero;
        if (h != IntPtr.Zero) Take(h);
    }

    // Types text into whatever has focus (Unicode, so any layout / symbol works).
    public void TypeText(string text)
    {
        List<INP> list = new List<INP>();
        foreach (char c in text)
        {
            INP d = new INP(); d.type = 1; d.u.ki.scan = c; d.u.ki.flags = 0x0004;
            INP u = new INP(); u.type = 1; u.u.ki.scan = c; u.u.ki.flags = 0x0004 | 0x0002;
            list.Add(d); list.Add(u);
        }
        if (list.Count > 0) Native.SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INP)));
    }
}

// PlayStation pads (DualShock 4 / DualSense) are not XInput devices, so XInput never sees them. Windows' older joystick API does
// (it keeps reporting while another app is in front). This turns one of its readings into the same PadState the rest of the code uses:
// buttons 0..13 = square, cross, circle, triangle, L1, R1, L2, R2, share, options, L3, R3, PS, touchpad; X/Y = left stick,
// Z/R = right stick, the hat = d-pad. (Pure function, so it is unit-tested.)
public static class PadMap
{
    static int Axis(uint v) { int a = (int)v - 32768; return a > 32767 ? 32767 : a < -32768 ? -32768 : a; }
    static int Up(int a) { a = -a; return a > 32767 ? 32767 : a; }                     // joystick Y grows downward, XInput's grows upward
    public static PadState FromJoy(JOYINFOEX j)
    {
        PadState p = new PadState(); p.Connected = true;
        uint bt = j.dwButtons; int b = 0;
        if ((bt & (1u << 1)) != 0) b |= 0x1000;      // cross    -> A
        if ((bt & (1u << 2)) != 0) b |= 0x2000;      // circle   -> B
        if ((bt & (1u << 0)) != 0) b |= 0x4000;      // square   -> X
        if ((bt & (1u << 3)) != 0) b |= 0x8000;      // triangle -> Y
        if ((bt & (1u << 4)) != 0) b |= 0x0100;      // L1 -> LB
        if ((bt & (1u << 5)) != 0) b |= 0x0200;      // R1 -> RB
        if ((bt & (1u << 8)) != 0) b |= 0x0020;      // share / create -> Back
        if ((bt & (1u << 9)) != 0) b |= 0x0010;      // options -> Start
        if ((bt & (1u << 10)) != 0) b |= 0x0040;     // L3
        if ((bt & (1u << 11)) != 0) b |= 0x0080;     // R3
        p.LT = (bt & (1u << 6)) != 0 ? 255 : 0;      // L2 / R2 as plain buttons: the combos only need "pressed"
        p.RT = (bt & (1u << 7)) != 0 ? 255 : 0;
        uint pov = j.dwPOV;                           // hundredths of a degree, 65535 = centred
        if (pov <= 35999)
        {
            if (pov >= 31500 || pov <= 4500) b |= 0x0001;      // up
            if (pov >= 4500 && pov <= 13500) b |= 0x0008;      // right
            if (pov >= 13500 && pov <= 22500) b |= 0x0002;     // down
            if (pov >= 22500 && pov <= 31500) b |= 0x0004;     // left
        }
        p.Buttons = b;
        p.LX = Axis(j.dwXpos); p.LY = Up(Axis(j.dwYpos));
        p.RX = Axis(j.dwZpos); p.RY = Up(Axis(j.dwRpos));
        return p;
    }
}

// Entry point when the helper is built as a stand-alone program (lib/bridge.exe, see scripts/build-helper.js). Settings come in as
// environment variables, exactly as bridge.ps1 receives them.
public static class Program
{
    static int Num(string v, int d) { int n; return int.TryParse(v, out n) ? n : d; }
    public static void Main()
    {
        Bridge.Run(Num(Environment.GetEnvironmentVariable("CS_APP_PID"), 0), Num(Environment.GetEnvironmentVariable("CS_RETURN_HOLD_MS"), 700),
            Num(Environment.GetEnvironmentVariable("CS_COMBO_HOLD_MS"), 500), Num(Environment.GetEnvironmentVariable("CS_SWITCH_HOLD_MS"), 500),
            Environment.GetEnvironmentVariable("CS_DEBUG") ?? "");
    }
}

public static class Bridge
{
    static readonly object gate = new object();
    static volatile bool running = true;

    static int XGet(int i, out XST s)
    {
        try { return Native.XGet14(i, out s); }
        catch (DllNotFoundException) { return Native.XGet91(i, out s); }
    }

    static IntPtr Hwnd(string s) { long v; return long.TryParse(s, out v) ? new IntPtr(v) : IntPtr.Zero; }

    static void Command(string line, WinSink sink, Core core)
    {
        string[] parts = line.Trim().Split(new char[] { ' ' }, 2);
        string cmd = parts[0].ToUpperInvariant();
        string arg = parts.Length > 1 ? parts[1].Trim() : "";
        lock (gate)
        {
            switch (cmd)
            {
                case "MODE": core.SetMode(arg.ToLowerInvariant()); if (arg.ToLowerInvariant() == "mouse") sink.WakeCursor(); break;
                case "SHELL": sink.Shell = Hwnd(arg); break;
                case "FOCUS": sink.Take(Hwnd(arg)); break;
                case "ACTIVATE": sink.Take(Hwnd(arg)); break;
                case "FORCE": { string[] fp = arg.Split(new char[] { ' ' }, 2); sink.ForceFront(Hwnd(fp[0]), fp.Length > 1 && fp[1].Trim() == "min"); break; }
                case "CLICKWIN": sink.Emit(sink.ClickWindow(Hwnd(arg)) ? "CLICKED" : "CLICKSKIP"); break;
                case "WINDOWS": sink.Emit("WINDOWS " + Convert.ToBase64String(Encoding.UTF8.GetBytes(sink.ListWindows()))); break;
                case "SAVEFG": sink.SaveForeground(); break;
                case "RESTOREFG": sink.RestoreForeground(); break;
                case "SWITCH": core.StartSwitcher(Environment.TickCount); break;
                case "CURSORSIZE": { int px; if (int.TryParse(arg, out px) && px >= 16 && px <= 256) sink.CursorSize = px; break; }
                case "CURSOR":
                    if (arg.Length == 0) { sink.CursorRestore(); break; }
                    string[] cp = arg.Split(new char[] { ' ' }, 2);
                    if (cp.Length == 2) sink.CursorApply(cp[0].ToLowerInvariant(), cp[1]);
                    break;
                case "TYPE":
                    try { sink.TypeText(Encoding.UTF8.GetString(Convert.FromBase64String(arg))); } catch (FormatException) { }
                    break;
                case "KEY":
                    int vk = arg == "bksp" ? 0x08 : arg == "enter" ? 0x0D : arg == "esc" ? 0x1B : arg == "tab" ? 0x09 : 0;
                    if (vk != 0) { sink.Key(vk, true); sink.Key(vk, false); }
                    break;
                case "QUIT": running = false; break;
            }
        }
    }

    public static void Run(int appPid, int returnHoldMs, int comboHoldMs, int switcherHoldMs, string debug)
    {
        bool dbg = debug == "1";
        bool padSeen = false, lastConn = false;
        string lastKind = "";
        bool fallback = Environment.GetEnvironmentVariable("CS_PADFALLBACK") != "0";
        int joyId = -1; long joyRetry = 0;
        int lastBtn = -1, lastTrig = -1;
        try { Native.SetProcessDPIAware(); } catch (Exception) { }     // physical pixels, so SetCursorPos matches what is on screen
        try { Native.timeBeginPeriod(1); } catch (Exception) { }
        WinSink sink = new WinSink(appPid);
        Core core = new Core(sink, appPid, returnHoldMs, comboHoldMs, switcherHoldMs);

        Thread reader = new Thread(delegate ()
        {
            try
            {
                string line;
                while (running && (line = Console.In.ReadLine()) != null) Command(line, sink, core);
            }
            catch (Exception) { }
            running = false;                                              // stdin closed: Durv Software is gone
        });
        reader.IsBackground = true;
        reader.Start();

        sink.Emit("READY");

        Stopwatch sw = Stopwatch.StartNew();
        long[] retry = new long[4];
        long nextAlive = 2000;
        while (running)
        {
            long now = sw.ElapsedMilliseconds;
            PadState p = new PadState();
            double bestL = -1, bestR = -1;
            for (int i = 0; i < 4; i++)
            {
                if (retry[i] > now) continue;                              // empty slots are slow to query: look every 1.5 s
                XST st;
                int r;
                try { r = XGet(i, out st); } catch (Exception) { running = false; break; }   // no XInput at all
                if (r != 0) { retry[i] = now + 1500; continue; }
                p.Connected = true;
                p.Buttons |= st.Pad.Buttons;
                if (st.Pad.LT > p.LT) p.LT = st.Pad.LT;
                if (st.Pad.RT > p.RT) p.RT = st.Pad.RT;
                double ml = Math.Abs((double)st.Pad.LX) + Math.Abs((double)st.Pad.LY);
                double mr = Math.Abs((double)st.Pad.RX) + Math.Abs((double)st.Pad.RY);
                if (ml > bestL) { bestL = ml; p.LX = st.Pad.LX; p.LY = st.Pad.LY; }
                if (mr > bestR) { bestR = mr; p.RX = st.Pad.RX; p.RY = st.Pad.RY; }
            }
            // No Xbox-style pad: look for a PlayStation / generic HID pad through the old joystick API.
            string kind = "xinput";
            if (!p.Connected && fallback && now >= joyRetry)
            {
                JOYINFOEX j = new JOYINFOEX();
                bool got = false;
                try
                {
                    for (int pass = 0; pass < 2 && !got; pass++)
                    {
                        uint from = (uint)(pass == 0 && joyId >= 0 ? joyId : 0), to = (uint)(pass == 0 && joyId >= 0 ? joyId + 1 : 16);
                        if (pass == 0 && joyId < 0) continue;
                        for (uint i = from; i < to && !got; i++)
                        {
                            j.dwSize = (uint)Marshal.SizeOf(typeof(JOYINFOEX)); j.dwFlags = 0xFF;        // JOY_RETURNALL
                            if (Native.joyGetPosEx(i, ref j) == 0) { joyId = (int)i; got = true; }
                        }
                        if (!got && pass == 0) joyId = -1;
                    }
                }
                catch (Exception) { fallback = false; }                                      // winmm missing: give up quietly
                if (got) { p = PadMap.FromJoy(j); kind = "hid"; } else joyRetry = now + 1500;
            }
            else if (!p.Connected) kind = "";
            if (p.Connected && kind != lastKind && kind.Length > 0) { lastKind = kind; sink.Emit("PADKIND " + kind); }

            // Tell the log whether a pad is visible at all. No "PAD 1" ever = the pad is not an XInput device.
            if (!padSeen || p.Connected != lastConn) { padSeen = true; lastConn = p.Connected; sink.Emit(p.Connected ? "PAD 1" : "PAD 0"); }
            if (dbg && p.Connected)
            {
                int trig = (p.LT > 170 ? 1 : 0) | (p.RT > 170 ? 2 : 0);
                if (p.Buttons != lastBtn || trig != lastTrig)
                {
                    lastBtn = p.Buttons; lastTrig = trig;
                    sink.Emit("DBG buttons=0x" + p.Buttons.ToString("X4") + " LT=" + p.LT + " RT=" + p.RT);
                }
            }
            string mode;
            lock (gate) { core.Tick(p, now); mode = core.Mode; }

            if (now > nextAlive)
            {
                nextAlive = now + 2000;
                try { Process.GetProcessById(appPid); } catch (ArgumentException) { running = false; }
            }
            Thread.Sleep(mode == "idle" ? 33 : 8);                         // ~30 polls/s when idle, ~125/s while the mouse / menu needs it
        }
        lock (gate) { core.Shutdown(); sink.CursorRestore(); }
        try { Native.timeEndPeriod(1); } catch (Exception) { }
    }
}
