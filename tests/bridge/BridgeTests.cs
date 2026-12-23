// Controller-logic tests. Compiled together with lib/bridge.cs by tests/run.js (entry point: class T). No Windows needed: the decisions are
// made by Core, which talks to a fake "sink" here, so every combo, hold time, dropout and mapping can be checked with simulated pad input.
using System; using System.Collections.Generic;
class Fake : ISink {
  public List<string> log = new List<string>(); public int fg = 999; public int sw = 1920; public int mx, my, wheel;
  public void Emit(string l){ log.Add(l); } public void MoveBy(int dx,int dy){ mx+=dx; my+=dy; } public void Wheel(int d){ wheel+=d; }
  public void MouseButton(int w,bool d){ log.Add("M"+w+(d?"d":"u")); } public void Key(int vk,bool d){ log.Add("K"+vk.ToString("X")+(d?"d":"u")); }
  public int ForegroundPid(){ return fg; } public void TakeShell(){ log.Add("TAKE"); } public int ScreenWidth(){ return sw; }
  public int Count(string s){ int n=0; foreach(var x in log) if(x==s) n++; return n; } public bool Has(string s){ return Count(s)>0; }
  public int CountPrefix(string p){ int n=0; foreach(var x in log) if(x.StartsWith(p)) n++; return n; }
}
class T {
  static int fails=0;
  static void Check(string n,bool c,object extra=null){ Console.WriteLine((c?"PASS ":"FAIL ")+n+(c||extra==null?"":"   -> "+extra)); if(!c) fails++; }
  static PadState P(int b=0,int lt=0,int rt=0,int lx=0,int ly=0,int rx=0,int ry=0){ var p=new PadState(); p.Connected=true;p.Buttons=b;p.LT=lt;p.RT=rt;p.LX=lx;p.LY=ly;p.RX=rx;p.RY=ry;return p; }
  static long now=1000;
  static void Hold(Core c,PadState p,int ms,int step=16){ for(int t=0;t<ms;t+=step){ now+=step; c.Tick(p,now);} }
  static Core New(Fake f){ return new Core(f,100,700,300,500); }
  static JOYINFOEX Joy(){ JOYINFOEX j = new JOYINFOEX(); j.dwXpos=32768; j.dwYpos=32768; j.dwZpos=32768; j.dwRpos=32768; j.dwPOV=65535; return j; }
  static void Main(){
    int HOME = Core.LB|Core.RB|0x40|0x80, SW = 0x40|0x80, KB = Core.LB|Core.RB|Core.BTN_X;
    // ---- home combo
    { var f=new Fake(); var c=New(f); Hold(c,P(),100); Hold(c,P(b:HOME),1500); Check("hold L1+R1+L3+R3 -> one RETURN", f.Count("RETURN")==1); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:HOME),300); Hold(c,P(),300); Check("short home press -> no RETURN", !f.Has("RETURN")); }
    { var f=new Fake(); f.fg=100; var c=New(f); Hold(c,P(b:HOME),1500); Check("home combo while already in the shell -> no RETURN", !f.Has("RETURN")); }
    { var f=new Fake(); var c=New(f); Hold(c,P(rt:255),2000); Hold(c,P(),100); Hold(c,P(lt:255,rt:255),2000); Check("hold RT / LT+RT alone do nothing", f.log.Count==0); }
    // ---- progress messages: format, count, ordering
    { var f=new Fake(); var c=New(f); Hold(c,P(),50); Hold(c,P(b:HOME),1200);
      var holds = f.log.FindAll(x=>x.StartsWith("HOLD home "));
      Check("progress uses the format 'HOLD home <pct> <total ms>'", holds.Count>=2 && holds[0].Split(' ').Length==4 && holds[0].EndsWith(" 700"), holds.Count>0?holds[0]:"none");
      Check("only a handful of progress messages per hold (<= 12), not one per poll", holds.Count>=2 && holds.Count<=12, holds.Count);
      int last=-1; bool mono=true; foreach(var h in holds){ int v=int.Parse(h.Split(' ')[2]); if(v<last) mono=false; last=v; }
      Check("percentages only go up and stay within 0-100", mono && last>=0 && last<=100);
      Check("the bar is cleared BEFORE RETURN fires", f.log.IndexOf("HOLD none")>=0 && f.log.IndexOf("RETURN")>f.log.IndexOf("HOLD none")); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:HOME),100); Hold(c,P(),100); Check("a 0.1 s accidental press never shows a bar", f.CountPrefix("HOLD home ")==0); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:HOME),400); Hold(c,P(),300);
      Check("releasing mid-hold shows then clears the bar, no return", f.CountPrefix("HOLD home ")>0 && f.Has("HOLD none") && !f.Has("RETURN")); }
    // ---- jitter
    { var f=new Fake(); var c=New(f); Hold(c,P(),50); Hold(c,P(b:HOME),400); Hold(c,P(),64); Hold(c,P(b:HOME),400);
      Check("a 64 ms dropout mid-hold: no flicker (one 'HOLD none', just before RETURN) and it completes", f.Count("HOLD none")==1 && f.log.IndexOf("HOLD none")<f.log.IndexOf("RETURN") && f.Count("RETURN")==1); }
    { var f=new Fake(); var c=New(f); Hold(c,P(),50); Hold(c,P(b:HOME),400); Hold(c,P(),400); Hold(c,P(b:HOME),400); Check("a 400 ms break resets the hold", !f.Has("RETURN")); }
    { var f=new Fake(); var c=New(f); Hold(c,P(),50); Hold(c,P(b:HOME),620); Hold(c,P(),300); Check("letting go at 0.62 s never fires", !f.Has("RETURN")); }
    // ---- switcher (L2+R2+L3+R3, 0.5 s)
    { var f=new Fake(); var c=New(f); Hold(c,P(b:SW,lt:255,rt:255),400); Check("L2+R2+L3+R3 for 0.4 s -> not yet", !f.Has("SWITCH_START"));
      Hold(c,P(b:SW,lt:255,rt:255),300); Check("...after 0.5 s -> SWITCH_START (no fake keys)", f.Count("SWITCH_START")==1 && !f.log.Exists(x=>x.StartsWith("K")));
      Hold(c,P(),100); Hold(c,P(b:Core.RB),50); Hold(c,P(),50); Hold(c,P(b:Core.LB),50); Hold(c,P(),50);
      Check("RB / LB -> SWITCH_NAV 1 / -1", f.Count("SWITCH_NAV 1")==1 && f.Count("SWITCH_NAV -1")==1);
      Hold(c,P(b:Core.BTN_A),200); Check("A held: nothing picked yet (acts on RELEASE)", !f.Has("SWITCH_PICK"));
      Hold(c,P(),50); Check("A released -> SWITCH_PICK", f.Count("SWITCH_PICK")==1); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:SW,lt:255,rt:255),700); Hold(c,P(),100); Hold(c,P(b:Core.BTN_B),50); Hold(c,P(),50); Check("B (on release) -> SWITCH_CANCEL", f.Count("SWITCH_CANCEL")==1 && !f.Has("SWITCH_PICK")); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:Core.BTN_A),300); Hold(c,P(b:SW,lt:255,rt:255),700); Hold(c,P(),100); Check("an A already down before the switcher opened does not pick", !f.Has("SWITCH_PICK")); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:SW,lt:255,rt:255,lx:30000),700); Hold(c,P(b:SW,lt:255,rt:255,lx:30000),300); Check("tilted stick during the opening combo does not navigate", f.Count("SWITCH_NAV 1")==0); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:SW,lt:255,rt:255),700); Hold(c,P(),11000); Check("switcher cancels itself after 10 s idle", f.Has("SWITCH_CANCEL")); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:SW,lt:255,rt:255),700); Hold(c,P(),100); Hold(c,P(b:HOME),1500); Check("home combo ignored while the switcher is open", !f.Has("RETURN")); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:HOME|0x40|0x80,lt:255,rt:255),2000); Check("all six pressed -> neither home nor switcher", !f.Has("RETURN") && !f.Has("SWITCH_START")); }
    // ---- keyboard combo
    { var f=new Fake(); var c=New(f); Hold(c,P(b:KB),200); Check("L1+R1+X for 0.2 s -> not yet", !f.Has("KEYBOARD_TOGGLE")); Hold(c,P(b:KB),800); Check("held -> exactly one KEYBOARD_TOGGLE", f.Count("KEYBOARD_TOGGLE")==1); }
    { var f=new Fake(); var c=New(f); Hold(c,P(b:KB),900); Check("keyboard hold reports progress, cleared before the toggle", f.CountPrefix("HOLD keyboard ")>0 && f.log.IndexOf("HOLD none")<f.log.IndexOf("KEYBOARD_TOGGLE")); }
    // ---- mouse toggle + mouse mode
    { var f=new Fake(); var c=New(f); Hold(c,P(b:Core.BACK),100); Hold(c,P(b:Core.BACK|Core.LB),500); Check("Select+LB -> one MOUSE_TOGGLE", f.Count("MOUSE_TOGGLE")==1); }
    { var f=new Fake(); var c=New(f); c.SetMode("mouse"); Hold(c,P(),50); Hold(c,P(lx:32767),1000,8);
      Check("full stick right moves the cursor ~1500 px/s", f.mx>1300 && f.mx<1700);
      f.mx=0; f.my=0; Hold(c,P(lx:4000,ly:3000),1000,8); Check("stick drift inside the deadzone -> no movement", f.mx==0&&f.my==0);
      f.log.Clear(); Hold(c,P(b:Core.BTN_A),100); Hold(c,P(),50); Check("A -> left click down then up", f.log.IndexOf("M0d")>=0 && f.log.IndexOf("M0u")>f.log.IndexOf("M0d"));
      f.log.Clear(); Hold(c,P(b:Core.BTN_X),100); Hold(c,P(),50); Check("X -> KEYBOARD", f.Count("KEYBOARD")==1);
      f.log.Clear(); Hold(c,P(b:KB),300); Check("X with L1+R1 held is not a plain X", !f.Has("KEYBOARD")); }
    // ---- nav mode
    { var f=new Fake(); var c=New(f); c.SetMode("nav"); Hold(c,P(),50); Hold(c,P(b:Core.DPAD_DOWN),1000); int d=f.Count("NAV down");
      Check("nav: d-pad down repeats (1 + ~5)", d>=5 && d<=8, d);
      Hold(c,P(),50); f.log.Clear(); Hold(c,P(b:Core.BTN_A),50); Hold(c,P(),50); Check("nav: A -> confirm", f.Has("NAV confirm")); }
    // ---- PlayStation (HID) pads through the fallback mapping
    { var j = Joy(); var p = PadMap.FromJoy(j);
      Check("PS pad at rest: connected, nothing pressed, sticks centred", p.Connected && p.Buttons==0 && p.LT==0 && p.RT==0 && Math.Abs(p.LX)<2 && Math.Abs(p.LY)<2 && Math.Abs(p.RX)<2 && Math.Abs(p.RY)<2, p.Buttons); }
    { var j = Joy(); j.dwButtons = (1u<<1)|(1u<<2)|(1u<<0)|(1u<<3); var p = PadMap.FromJoy(j);
      Check("PS face buttons: cross=A circle=B square=X triangle=Y", p.Buttons == (0x1000|0x2000|0x4000|0x8000), p.Buttons); }
    { var j = Joy(); j.dwButtons = (1u<<4)|(1u<<5)|(1u<<8)|(1u<<9)|(1u<<10)|(1u<<11); var p = PadMap.FromJoy(j);
      Check("PS L1/R1/Share/Options/L3/R3 -> LB/RB/Back/Start/L3/R3", p.Buttons == (0x0100|0x0200|0x0020|0x0010|0x0040|0x0080), p.Buttons); }
    { var j = Joy(); j.dwButtons = (1u<<6)|(1u<<7); var p = PadMap.FromJoy(j); Check("PS L2/R2 -> triggers fully pressed", p.LT==255 && p.RT==255); }
    { var j = Joy(); j.dwPOV = 0; var p = PadMap.FromJoy(j); Check("hat up", p.Buttons==0x0001, p.Buttons); j.dwPOV = 9000; p = PadMap.FromJoy(j); Check("hat right", p.Buttons==0x0008, p.Buttons);
      j.dwPOV = 18000; p = PadMap.FromJoy(j); Check("hat down", p.Buttons==0x0002, p.Buttons); j.dwPOV = 27000; p = PadMap.FromJoy(j); Check("hat left", p.Buttons==0x0004, p.Buttons);
      j.dwPOV = 4500; p = PadMap.FromJoy(j); Check("hat up-right = both", p.Buttons==0x0009, p.Buttons); j.dwPOV = 22500; p = PadMap.FromJoy(j); Check("hat down-left = both", p.Buttons==0x0006, p.Buttons);
      j.dwPOV = 31500; p = PadMap.FromJoy(j); Check("hat up-left = both", p.Buttons==0x0005, p.Buttons); j.dwPOV = 65535; p = PadMap.FromJoy(j); Check("hat centred = none", p.Buttons==0); }
    { var j = Joy(); j.dwXpos = 65535; j.dwYpos = 0; j.dwZpos = 0; j.dwRpos = 65535; var p = PadMap.FromJoy(j);
      Check("left stick right+up -> LX +, LY + (up is positive)", p.LX > 32000 && p.LY > 32000, new int[]{p.LX,p.LY});
      Check("right stick left+down -> RX -, RY - (down is negative)", p.RX < -32000 && p.RY < -32000, new int[]{p.RX,p.RY}); }
    { var j = Joy(); j.dwYpos = 0; var p = PadMap.FromJoy(j); Check("full up never overflows past +32767", p.LY == 32767, p.LY); }
    // the PS "go home" and "switcher" combos work end to end through the mapping + Core
    { var f=new Fake(); var c=New(f); var j = Joy(); j.dwButtons = (1u<<4)|(1u<<5)|(1u<<10)|(1u<<11);
      Hold(c,PadMap.FromJoy(Joy()),50); Hold(c,PadMap.FromJoy(j),1200); Check("PS pad: L1+R1+L3+R3 held -> RETURN", f.Count("RETURN")==1); }
    { var f=new Fake(); var c=New(f); var j = Joy(); j.dwButtons = (1u<<6)|(1u<<7)|(1u<<10)|(1u<<11);
      Hold(c,PadMap.FromJoy(Joy()),50); Hold(c,PadMap.FromJoy(j),700); Check("PS pad: L2+R2+L3+R3 held -> switcher", f.Count("SWITCH_START")==1); }
    { var f=new Fake(); var c=New(f); var j = Joy(); j.dwButtons = (1u<<4)|(1u<<5)|(1u<<0);
      Hold(c,PadMap.FromJoy(Joy()),50); Hold(c,PadMap.FromJoy(j),800); Check("PS pad: L1+R1+Square held -> keyboard toggle", f.Count("KEYBOARD_TOGGLE")==1); }
    // ---- window-title JSON escaping
    { var m = typeof(WinSink).GetMethod("Json", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static);
      string o = (string)m.Invoke(null, new object[]{ "a\"b\\c\nd\u00e9" });
      Check("window-title JSON escaping", o == "\"a\\\"b\\\\c d\u00e9\"", o); }
    Console.WriteLine(fails==0?"ALL PASSED":"FAILURES: "+fails);
    Environment.Exit(fails==0?0:1);
  }
}
