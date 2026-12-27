# Real-application regression suite. Each existing test uses its own temporary recording directory.
param([string]$Exe="$env:TEMP\qrtarget\debug\quickrec.exe",[string[]]$Modes=@('meetingipc','meetingblocked','meetingsegments','settingswindow','cam','screen','screencam','recclose','dir','transcribe','import','edit','meetingvideo'))
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$results=@()
foreach($mode in $Modes){
  $run='premium-'+$mode
  & (Join-Path $root 'selftest.ps1') -Exe $Exe -Mode $mode -RunId $run | Out-Host
  $file=Join-Path $env:TEMP "qrtest-out-$run\result.json"
  if(-not(Test-Path $file)){throw "No result for $mode"}
  $result=Get-Content $file -Raw|ConvertFrom-Json
  if($result.FEHLER){throw "$mode failed: $($result.FEHLER)"}
  if($mode -eq 'meetingsegments' -and -not $result.valid){throw 'Speaker/transcript regression'}
  if($mode -eq 'import' -and -not $result.valid){throw 'File import or video transcription regression'}
  if($mode -eq 'edit' -and -not $result.valid){throw 'Transcript editing or chat regression'}
  if($mode -eq 'meetingvideo' -and -not $result.valid){throw 'Meeting video regression'}
  if($mode -eq 'meetingipc' -and -not $result.rawPcmIpcAccepted){throw 'Raw IPC regression'}
  if($mode -in 'cam','screen','screencam','recclose' -and $result.datei -eq 'KEINE DATEI'){throw "No recording in $mode"}
  $directory=Split-Path $file -Parent
  $parts=@(Get-ChildItem $directory -Recurse -Filter *.part)
  if($parts.Count){throw "$mode left $($parts.Count) unfinished recording file(s)"}
  $results+=@{mode=$mode;result=$result;unfinishedFiles=$parts.Count}

}
$dest=Join-Path $env:TEMP 'quickrec-validate-ui'
New-Item -ItemType Directory $dest -Force|Out-Null
$json=$results|ConvertTo-Json -Depth 10
$json=$json.Replace($env:TEMP.Replace('\','\\'),'%TEMP%').Replace($env:USERPROFILE.Replace('\','\\'),'%USERPROFILE%')
$json|Set-Content (Join-Path $dest 'native-regression-results.json') -Encoding UTF8
