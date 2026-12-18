# Pins the running Hermes Workstation to the taskbar the way a person does: right-click its taskbar button, click "Pin to taskbar".
# Windows offers no supported API for this and its menu is not exposed to UI Automation here, so the menu item is clicked by position:
# on this taskbar it sits one row under the menu header, about 90 px above the button's top edge (measured from a capture).
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class HwMouse3 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  public static void Click(int x, int y, bool right) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(150);
    mouse_event(right ? 0x0008u : 0x0002u, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(60);
    mouse_event(right ? 0x0010u : 0x0004u, 0, 0, 0, UIntPtr.Zero);
  }
}
"@
$pinned = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Hermes Workstation.lnk'
if (Test-Path $pinned) { 'ALREADY PINNED'; exit 0 }
$auto = [System.Windows.Automation.AutomationElement]
$tree = [System.Windows.Automation.TreeScope]
$tray = $auto::RootElement.FindFirst($tree::Children, (New-Object System.Windows.Automation.PropertyCondition($auto::ClassNameProperty, 'Shell_TrayWnd')))
$b = $tray.FindAll($tree::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -like 'Hermes Workstation*' } | Select-Object -First 1
if (-not $b) { 'NO TASKBAR BUTTON: start Hermes Workstation first'; exit 1 }
$r = $b.Current.BoundingRectangle
$before = [System.Windows.Forms.Cursor]::Position
[HwMouse3]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2), $true)
Start-Sleep -Milliseconds 1300
[HwMouse3]::Click([int]($r.X + $r.Width / 2 + 17), [int]($r.Y - 90), $false)
Start-Sleep -Milliseconds 1500
[HwMouse3]::SetCursorPos($before.X, $before.Y) | Out-Null
if (Test-Path $pinned) { 'PINNED' } else { 'NOT PINNED (no shortcut appeared in the pinned folder)'; exit 2 }
