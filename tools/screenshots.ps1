# Erzeugt die Screenshots für die Doku (docs/screenshots) aus der ECHTEN App.
# - Kamera = Testbild, Mikrofon = Windows-Sprachausgabe, Aufnahmen in einem Temp-Demo-Ordner
# - Fotografiert wird nur innerhalb des App-Fensters (kein privater Desktop im Bild)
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
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  // Gehört jeder Punkt des Bereichs zu Fenstern dieses Prozesses (oder seinem WebView2)? Sonst: fremdes Fenster im Bild.
  public static string Foreign(int l, int t, int r, int b, uint pid, uint[] allowed) {
    for (int i = 0; i < 5; i++) for (int j = 0; j < 5; j++) {
      POINT p; p.X = l + (r - l) * (2 * i + 1) / 10; p.Y = t + (b - t) * (2 * j + 1) / 10;
      IntPtr root = GetAncestor(WindowFromPoint(p), 2); uint wp; GetWindowThreadProcessId(root, out wp);
      if (Array.IndexOf(allowed, wp) < 0) { var sb = new StringBuilder(256); GetWindowText(root, sb, 256); return p.X + "," + p.Y + " -> " + sb; }
    }
    return null;
  }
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

function Shot([IntPtr]$h, [string]$file, [int]$pad = 0) {
  $r = [Win]::Bounds($h)
  $w = $r.R - $r.L + 2 * $pad; $hh = $r.B - $r.T + 2 * $pad
  # Datenschutz-Prüfung: nur speichern, wenn im ganzen Bereich ausschließlich QuickRec zu sehen ist
  $allowed = @([uint32]$p.Id) + @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -match 'app.quickrec.desktop' } | ForEach-Object { [uint32]$_.ProcessId })
  $deadline = (Get-Date).AddSeconds(3)
  do {
    $fremd = [Win]::Foreign($r.L - $pad, $r.T - $pad, $r.R + $pad, $r.B + $pad, [uint32]$p.Id, [uint32[]]$allowed)
    if ($fremd) { Start-Sleep -Milliseconds 200 }
  } while ($fremd -and (Get-Date) -lt $deadline)
  if ($fremd) { Stop-Process -Id $p.Id -Force; throw "Abbruch: fremdes Fenster im Bildbereich ($fremd) – nichts gespeichert." }
  $bmp = New-Object System.Drawing.Bitmap $w, $hh
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($r.L - $pad, $r.T - $pad, 0, 0, $bmp.Size)
  $g.Dispose(); $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  Write-Host "  📸 $(Split-Path $file -Leaf) ($w x $hh)"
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
  $foreground = if ($step -like 'settings-*') { [Win]::Find([uint32]$p.Id, 'QuickRec – Einstellungen') } else { $main }
  [Win]::SetForegroundWindow($foreground) | Out-Null
  Start-Sleep -Milliseconds 700
  switch -Wildcard ($step) {
    'main'     { Shot $main "$dest\hauptfenster.png" }
    'bubble-*' { Shot ([Win]::Find([uint32]$p.Id, 'QuickRec Kamera')) "$out\$step.png" 14 }
    'bar'      { Shot ([Win]::Find([uint32]$p.Id, 'QuickRec Steuerung')) "$dest\steuerleiste.png" 10 }
    'overview' { Shot $main "$dest\waehrend-der-aufnahme.png" }
    'meeting'  { Shot $main "$dest\meeting-modus.png" }
    'settings-*' { Shot ([Win]::Find([uint32]$p.Id, 'QuickRec – Einstellungen')) "$dest\$step.png" }
    'review-*' { Shot $main "$dest\$step.png" }
  }
  Set-Content $ackFile $step -NoNewline
}

# Die vier Formen nebeneinander
$shapes = 'circle', 'rounded', 'rect', 'wide'
$labels = @{ circle = 'Kreis'; rounded = 'Abgerundet'; rect = 'Rechteck 4:3'; wide = 'Breitbild 16:9' }
$imgs = @($shapes | ForEach-Object { [System.Drawing.Image]::FromFile("$out\bubble-$_.png") })
$gap = 24; $lab = 34
$W = $gap * ($imgs.Count + 1); $maxH = 0
foreach ($im in $imgs) { $W += $im.Width; if ($im.Height -gt $maxH) { $maxH = $im.Height } }
$H = $maxH + $lab + 2 * $gap
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'ClearTypeGridFit'
$g.Clear([System.Drawing.Color]::FromArgb(15, 17, 21))
$font = New-Object System.Drawing.Font('Segoe UI', 13, [System.Drawing.FontStyle]::Bold)
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(232, 234, 240))
$sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'
$x = $gap
for ($i = 0; $i -lt $imgs.Count; $i++) {
  $im = $imgs[$i]; $y = $gap + ($H - 2 * $gap - $lab - $im.Height) / 2
  $g.DrawImage($im, $x, $y, $im.Width, $im.Height)
  $g.DrawString($labels[$shapes[$i]], $font, $brush, (New-Object System.Drawing.RectangleF($x, ($H - $gap - $lab + 6), $im.Width, $lab)), $sf)
  $x += $im.Width + $gap
}
$bmp.Save("$dest\kamera-formen.png", [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose(); $imgs | ForEach-Object { $_.Dispose() }
Write-Host "  📸 kamera-formen.png"

$null = [Win]::PostMessage([Win]::Find([uint32]$p.Id, 'QuickRec'), 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
$null = $p.WaitForExit(8000)
Get-Content "$out\result.json" -Raw
Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
