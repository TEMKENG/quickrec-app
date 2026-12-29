# Automatischer End-to-End-Test der echten App (Kamera/Mikro simuliert, Bildschirm & Systemton echt).
# Aufruf: powershell -File selftest.ps1 [-Exe pfad\zu\quickrec.exe] [-Mode screencam|cam|screen|recclose|transcribe|import|dir|meetingblocked|meetingipc|meetingnemo|meetingsegments|edit|meetingvideo|settingswindow]
#   transcribe: Windows spricht einen deutschen Satz (simuliertes Mikrofon) -> Aufnahme -> Transkript wird geprüft.
#               Beim ersten Mal lädt die App whisper.cpp + Modell (~500 MB).
#   import:     Externe Audiodateien (WAV, mit ffmpeg auch OPUS/M4A/MP3/MP4/MOV/MKV) transkribieren, danach ein Video
#               mit simulierter Kamera aufnehmen und transkribieren. Nimmt keinen Bildschirm auf.
#   dir:        Speicherort wird auf einen Testordner umgestellt, aufgenommen, geprüft und danach zurückgesetzt.
#   meetingblocked: Prüft sichtbare Rückmeldungen bei fehlender NVIDIA-Runtime und fehlendem Whisper.
#   meetingipc:     Prüft, dass binäre Live-Audio-IPC-Aufrufe keine separate lang-Argument-Angabe verlangen.
#   meetingnemo:    Prüft Nemotron mit synthetischer Sprache über den vollständigen Live-Meeting-Pfad.
#   meetingsegments: Prüft Sprechergruppen, Millisekundenzeiten und Umbenennung ohne installierte Modelle.
#   settingswindow:  Prüft das separate Öffnen und Schließen des Einstellungsfensters.
param(
  [string]$Exe = "$env:TEMP\qrtarget\debug\quickrec.exe",
  [string]$Mode = 'screencam',
  [ValidatePattern('^[a-zA-Z0-9_-]*$')]
  [string]$RunId = '',
  # Nur Modus import: eigene Audio-/Videodateien statt der erzeugten Testsprache (es werden Kopien verwendet).
  [string[]]$Files = @()
)
$ErrorActionPreference = 'Stop'
$outName = if ($RunId) { "qrtest-out-$RunId" } else { 'qrtest-out' }
$out = Join-Path $env:TEMP $outName
Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory "$out\rec" | Out-Null

$fakeArgs = '--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --auto-select-desktop-capture-source="Entire screen"'
$env:QR_SELFTEST = $Mode
$env:QR_DIR = "$out\rec"
if ($Mode -eq 'dir') { $env:QR_SELFTEST = "dir|$out\neuer Ordner"; Remove-Item Env:QR_DIR }
if ($Mode -in 'transcribe', 'meetingnemo', 'import', 'meetingvideo') {
  # Echte Sprache als Mikrofon: Windows-Sprachausgabe (deutsche Stimme) erzeugt eine WAV-Datei
  $wav = "$out\sprache.wav"
  Add-Type -AssemblyName System.Speech
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $de = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'de*' } | Select-Object -First 1
  if ($de) { $s.SelectVoice($de.VoiceInfo.Name) }
  $s.SetOutputToWaveFile($wav, (New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, 'Sixteen', 'Mono')))
  $s.Rate = -1
  $s.Speak('Hallo zusammen. Das ist ein Test der Aufnahme App Quick Rec. Heute zeige ich euch, wie die Transkription funktioniert.')
  $s.Dispose()
  $fakeArgs += " --use-file-for-fake-audio-capture=`"$wav`""
  if ($Mode -eq 'import') {
    $quellen = @($wav)
    if (Get-Command ffmpeg -ErrorAction SilentlyContinue) {
      foreach ($ext in 'opus', 'm4a', 'mp3', 'mp4', 'mov', 'mkv') {
        $ziel = "$out\sprache-$ext.$ext"
        if ($ext -in 'mp4', 'mov', 'mkv') { & ffmpeg -loglevel error -f lavfi -i color=c=black:s=320x240 -i $wav -shortest -c:v libx264 -pix_fmt yuv420p -c:a aac $ziel }
        else { & ffmpeg -loglevel error -i $wav $ziel }
        if (Test-Path $ziel) { $quellen += $ziel }
      }
    }
    if ($Files.Count) {
      $quellen = @($Files | ForEach-Object { (Copy-Item -LiteralPath $_ -Destination $out -PassThru).FullName })
    }
    $env:QR_SELFTEST = 'import|' + ($quellen -join '|')
  }
}
$env:QR_SELFTEST_KEEP = '1'          # App bleibt nach dem Test offen -> wir schließen sie wie ein Mensch
$env:QR_SELFTEST_OUT = "$out\result.json"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $fakeArgs

# Tests ändern Einstellungen (z. B. das KI-Modell); danach gilt wieder genau die Datei von vorher.
$settingsFile = Join-Path $env:APPDATA 'app.quickrec.desktop\settings.json'
$settingsBefore = if (Test-Path $settingsFile) { [IO.File]::ReadAllBytes($settingsFile) }

$p = Start-Process $Exe -PassThru
$haenger = 0
for ($i = 0; $i -lt 1200 -and -not (Test-Path "$out\result.json"); $i++) {
  Start-Sleep -Milliseconds 500; $p.Refresh()
  if (-not $p.Responding) { $haenger++ }
  if ($p.HasExited) { break }
}
$result = Get-Content "$out\result.json" -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json

# Hauptfenster schließen (wie Klick auf X) und messen, ob ALLES verschwindet
$t = Get-Date
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class QW {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static IntPtr Find(uint pid, string title) { IntPtr f = IntPtr.Zero; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p);
    var sb = new StringBuilder(256); GetWindowText(h, sb, 256); if (p == pid && sb.ToString() == title) { f = h; return false; } return true; }, IntPtr.Zero); return f; }
}
'@
$h = [QW]::Find([uint32]$p.Id, 'QuickRec')        # genau das Hauptfenster DIESES Prozesses
$null = [QW]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)   # WM_CLOSE = Klick auf X
$null = $p.WaitForExit(8000)
$dauer = [math]::Round(((Get-Date) - $t).TotalSeconds, 1)
$beendet = $p.HasExited
if (-not $beendet) { Stop-Process -Id $p.Id -Force }
Start-Sleep 1
if ($settingsBefore) { [IO.File]::WriteAllBytes($settingsFile, $settingsBefore) }
$restFenster = @(Get-Process quickrec -ErrorAction SilentlyContinue).Count

$dateien = @(Get-ChildItem $out -Recurse -File -Include *.mp4, *.webm, *.txt, *.srt, *.part | Select-Object @{n = 'Name'; e = { $_.FullName.Substring($out.Length + 1) } }, @{n = 'KB'; e = { [math]::Round($_.Length / 1KB) } })
if ($Mode -in 'transcribe', 'import', 'dir', 'meetingblocked', 'meetingipc', 'meetingnemo', 'meetingsegments', 'settingswindow', 'edit', 'meetingvideo') {
  "--- Ergebnis aus der App ---"; Get-Content "$out\result.json" -Raw
  "--- Danach ---"
  "Hänger-Messungen: $haenger | Beendet nach X: $beendet nach $dauer s | Prozesse übrig: $restFenster"
  "Dateien: " + (($dateien | ForEach-Object { "$($_.Name) ($($_.KB) KB)" }) -join ' | ')
  return
}
[pscustomobject]@{
  Modus             = $Mode
  Datei             = $result.datei
  Pausiert          = $result.pausiert
  BlaseVerschoben   = ($result.nachVerschieben -join ',')
  Formen            = ($result.formen.PSObject.Properties | ForEach-Object { "$($_.Name)=$($_.Value -join 'x')" }) -join '  '
  LaeuftVorSchliessen = $result.laeuftVorSchliessen
  HaengerMessungen  = $haenger
  BeendetNachX      = "$beendet nach $dauer s"
  ProzesseUebrig    = $restFenster
  GespeicherteDateien = ($dateien | ForEach-Object { "$($_.Name) ($($_.KB) KB)" }) -join ' | '
  Fehler            = $result.FEHLER
} | Format-List
