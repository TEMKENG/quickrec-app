# Erzeugt die Screenshots für die Doku (docs/screenshots) aus der ECHTEN App.
# - Kamera = Testbild, Mikrofon = Windows-Sprachausgabe, Aufnahmen in einem Temp-Demo-Ordner
# - Jedes Fenster zeichnet sich selbst (PrintWindow); der Bildschirm wird nie fotografiert, fremde Fenster können nicht ins Bild
# Aufruf (im Projektordner):  powershell -ExecutionPolicy Bypass -File tools\screenshots.ps1 [-Exe pfad\zu\quickrec.exe]
param([string]$Exe = "$env:TEMP\qrtarget\debug\quickrec.exe")
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$dest = Join-Path $root 'docs\screenshots'
New-Item -ItemType Directory $dest -Force | Out-Null
$out = Join-Path $env:TEMP ("QuickRec-Demo-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory "$out\Aufnahmen" | Out-Null

Add-Type -AssemblyName System.Drawing, System.Speech
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class Win {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  public static IntPtr Find(uint pid, string title) { IntPtr f = IntPtr.Zero; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p);
    var sb = new StringBuilder(256); GetWindowText(h, sb, 256); if (p == pid && sb.ToString() == title) { f = h; return false; } return true; }, IntPtr.Zero); return f; }
  // Sichtbarer Fensterrahmen ohne Schatten
  public static RECT Bounds(IntPtr h) { RECT r; DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))); return r; }
}
'@
[Win]::SetProcessDPIAware() | Out-Null

# Gesprochener Demo-Text als Mikrofon
$wav = "$out\sprache.wav"
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$de = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'de*' } | Select-Object -First 1
if ($de) { $s.SelectVoice($de.VoiceInfo.Name) }
$s.SetOutputToWaveFile($wav, (New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, 'Sixteen', 'Mono')))
$s.Rate = -1
$s.Speak('Hallo zusammen. In diesem kurzen Video zeige ich euch, wie die Aufnahme funktioniert. Ihr nehmt Bildschirm und Kamera auf, und am Ende bekommt ihr den gesprochenen Text zum Mitlesen.')
$s.Dispose()

$env:QR_SELFTEST = 'docs'; $env:QR_DOCS = '1'; $env:QR_SELFTEST_KEEP = '1'
$env:QR_DIR = "$out\Aufnahmen"; $env:QR_SELFTEST_OUT = "$out\result.json"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-audio-capture=`"$wav`""
$p = Start-Process $Exe -PassThru

# Fensterinhalt ohne Schatten; 2 = PW_RENDERFULLCONTENT (nötig für WebView2)
function Grab([IntPtr]$h) {
  if ($h -eq [IntPtr]::Zero) { throw 'QuickRec-Fenster nicht gefunden.' }
  $outer = New-Object Win+RECT; $null = [Win]::GetWindowRect($h, [ref]$outer); $r = [Win]::Bounds($h)
  $full = New-Object System.Drawing.Bitmap ($outer.R - $outer.L), ($outer.B - $outer.T)
  $g = [System.Drawing.Graphics]::FromImage($full); $dc = $g.GetHdc()
  $ok = [Win]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc); $g.Dispose()
  if (-not $ok) { throw 'Fensterinhalt konnte nicht gelesen werden.' }
  $area = New-Object System.Drawing.Rectangle ($r.L - $outer.L), ($r.T - $outer.T), ($r.R - $r.L), ($r.B - $r.T)
  $bmp = $full.Clone($area, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb); $full.Dispose()
  return @{ Image = $bmp; Rect = $r }
}
function Shot([IntPtr]$h, [string]$file, [IntPtr[]]$overlays = @()) {
  $shot = Grab $h
  $g = [System.Drawing.Graphics]::FromImage($shot.Image)
  foreach ($o in $overlays) {
    $top = Grab $o; $top.Image.MakeTransparent([System.Drawing.Color]::Black)
    $g.DrawImage($top.Image, ($top.Rect.L - $shot.Rect.L), ($top.Rect.T - $shot.Rect.T), $top.Image.Width, $top.Image.Height); $top.Image.Dispose()
  }
  $g.Dispose(); $shot.Image.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  Write-Host "  $(Split-Path $file -Leaf) ($($shot.Image.Width) x $($shot.Image.Height))"; $shot.Image.Dispose()
}

$stepFile = "$out\result.json.step"; $ackFile = "$out\result.json.ack"
$seen = @{}
$deadlineAll = (Get-Date).AddMinutes(10)
while (-not $p.HasExited -and -not (Test-Path "$out\result.json")) {
  if ((Get-Date) -gt $deadlineAll) { Stop-Process -Id $p.Id -Force; throw 'Screenshot-Lauf hat das Zeitlimit überschritten.' }
  Start-Sleep -Milliseconds 200
  if (-not (Test-Path $stepFile)) { continue }
  $step = (Get-Content $stepFile -Raw).Trim()
  if ($seen[$step]) { continue }
  $seen[$step] = $true
  $main = [Win]::Find([uint32]$p.Id, 'QuickRec')
  Start-Sleep -Milliseconds 700
  switch -Wildcard ($step) {
    'bubble-*' { Shot ([Win]::Find([uint32]$p.Id, 'QuickRec Kamera')) "$out\$step.png" }
    'toolbar'  { Shot ([Win]::Find([uint32]$p.Id, 'QuickRec Steuerung')) "$dest\toolbar.png" }
    'recording' { Shot $main "$dest\recording.png" @([Win]::Find([uint32]$p.Id, 'QuickRec Kamera'), [Win]::Find([uint32]$p.Id, 'QuickRec Steuerung')) }
    'settings-*' { Shot ([Win]::Find([uint32]$p.Id, 'QuickRec – Einstellungen')) "$dest\$step.png" }
    default    { Shot $main "$dest\$step.png" }
  }
  Set-Content $ackFile $step -NoNewline
}

# Die vier Formen nebeneinander
$shapes = 'circle', 'rounded', 'rect', 'wide'
$labels = @{ circle = 'Circle'; rounded = 'Rounded'; rect = '4:3'; wide = '16:9' }
$imgs = @($shapes | ForEach-Object { [System.Drawing.Image]::FromFile("$out\bubble-$_.png") })
$gap = 24; $lab = 34
$W = $gap * ($imgs.Count + 1); $maxH = 0
foreach ($im in $imgs) { $W += $im.Width; if ($im.Height -gt $maxH) { $maxH = $im.Height } }
$H = $maxH + $lab + 2 * $gap
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'ClearTypeGridFit'
$g.Clear([System.Drawing.Color]::FromArgb(11, 11, 10))
$font = New-Object System.Drawing.Font('Segoe UI', 13, [System.Drawing.FontStyle]::Bold)
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(242, 237, 228))
$sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'
$x = $gap
for ($i = 0; $i -lt $imgs.Count; $i++) {
  $im = $imgs[$i]; $y = $gap + ($H - 2 * $gap - $lab - $im.Height) / 2
  $g.DrawImage($im, $x, $y, $im.Width, $im.Height)
  $g.DrawString($labels[$shapes[$i]], $font, $brush, (New-Object System.Drawing.RectangleF($x, ($H - $gap - $lab + 6), $im.Width, $lab)), $sf)
  $x += $im.Width + $gap
}
$bmp.Save("$dest\camera-shapes.png", [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose(); $imgs | ForEach-Object { $_.Dispose() }
Write-Host "  camera-shapes.png"

$null = [Win]::PostMessage([Win]::Find([uint32]$p.Id, 'QuickRec'), 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
$null = $p.WaitForExit(8000)
Get-Content "$out\result.json" -Raw
Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
