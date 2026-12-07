# Launch an isolated real WebView2 session for tools/ui-review.mjs. Does not touch user recordings.
param([string]$Exe="$env:TEMP\qrtarget\debug\quickrec.exe",[int]$Port=9338)
$ErrorActionPreference='Stop'
$out=Join-Path $env:TEMP ('QuickRec-UI-Review-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory "$out\recordings" -Force | Out-Null
Add-Type -AssemblyName System.Speech
$s=New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile("$out\speech.wav",(New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000,'Sixteen','Mono')))
$s.Speak('Hallo zusammen. Das ist unsere Produktdemo. Bitte prueft die Aufnahme und sendet das Update an unser Team. Wir halten alle wichtigen Ideen lokal fest.');$s.Dispose()
$env:QR_DIR="$out\recordings"
Remove-Item Env:QR_SELFTEST -ErrorAction SilentlyContinue
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=$Port --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --auto-select-desktop-capture-source=`"Entire screen`" --use-file-for-fake-audio-capture=`"$out\speech.wav`""
$p=Start-Process $Exe -PassThru
@{pid=$p.Id;directory=$out;port=$Port}|ConvertTo-Json|Set-Content "$env:TEMP\quickrec-ui-review-session.json"
Write-Host "Review session: PID $($p.Id), $out, CDP $Port"
