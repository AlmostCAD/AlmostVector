# Installs or updates JD Vector on a PC that has JDCAD (both run on the same Electron 44.5.1, so JD Vector reuses
# JDCAD's runtime files and only its own app.asar travels). Windows PowerShell 5.1+.
#   powershell -NoProfile -ExecutionPolicy Bypass -File Install-JDVector.ps1 [-Kit <folder>] [-NoLaunch]
# Result: %LOCALAPPDATA%\Programs\JD Vector\JD Vector.exe, Desktop + Start menu shortcuts named "JD Vector", .jdv files
# open in JD Vector (its own file type), and "Open with > JD Vector" for .svg and .dxf files (the default program for
# those two is left alone). Settings live in %APPDATA%\JD Vector. An older JD Vector is kept as
# "JD Vector.previous-<date>" (nothing is deleted). Every message is also written to install.log in the kit folder;
# "done" is the last line of the screen output and of that log on success, "STOPPED: <why>" (exit code 1) otherwise.
param(
  [string]$Kit = '',
  [string]$Dest = (Join-Path $env:LOCALAPPDATA 'Programs\JD Vector'),
  [string]$Jdcad = (Join-Path $env:LOCALAPPDATA 'Programs\JDCAD'),
  [switch]$NoLaunch
)
$ErrorActionPreference = 'Stop'
$script:LogFile = $null
function Say($m) {
  $line = "[JD Vector install] $m"
  Write-Host $line
  # best effort: a log that cannot be written never stops the install
  if ($script:LogFile) { try { [IO.File]::AppendAllText($script:LogFile, $line + "`r`n") } catch { } }
}
# creates a registry key only when it is not there yet (existing values in it are never touched)
function Ensure-Key($path) {
  if (-not (Test-Path -LiteralPath $path)) { New-Item -Path $path -Force | Out-Null }
}

try {
  if (-not $Kit) { $Kit = Split-Path -Parent $MyInvocation.MyCommand.Path }
  $script:LogFile = Join-Path $Kit 'install.log'
  try { [IO.File]::WriteAllText($script:LogFile, '') } catch { $script:LogFile = $null }
  foreach ($f in 'app.asar', 'patch-exe.cjs', 'jdvector.ico', 'version.txt') {
    if (-not (Test-Path -LiteralPath (Join-Path $Kit $f))) { throw "$f is missing from $Kit" }
  }
  $lines = @(Get-Content -LiteralPath (Join-Path $Kit 'version.txt'))
  $ver = $lines[0].Trim()
  if (Get-Process -Name 'JD Vector' -ErrorAction SilentlyContinue) { throw 'JD Vector is open: save your work, close JD Vector, then run this again' }
  $jdcadExe = Join-Path $Jdcad 'JDCAD.exe'
  if (-not (Test-Path -LiteralPath $jdcadExe)) { throw "JDCAD is not installed at $Jdcad (JD Vector borrows its runtime)" }

  # JD Vector needs the same Electron as the JDCAD it borrows from
  $want = if ($lines.Count -gt 1) { $lines[1] } else { '' }
  $verFile = Join-Path $Jdcad 'version'
  if ($want -and (Test-Path -LiteralPath $verFile)) {
    $have = (Get-Content -LiteralPath $verFile -Raw).Trim()
    if ($have -ne $want.Trim()) { throw "JDCAD runs Electron $have but this JD Vector needs $want - ask for the full JD Vector download" }
  }

  $parent = Split-Path -Parent $Dest
  New-Item -ItemType Directory -Force -Path $parent | Out-Null
  $tmp = Join-Path $parent ('JDVector-new-' + [guid]::NewGuid().ToString('N'))
  Say "building JD Vector $ver from the JDCAD runtime ..."
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  # every runtime file of JDCAD except its own app and executable
  Get-ChildItem -LiteralPath $Jdcad -Force | Where-Object { $_.Name -ne 'JDCAD.exe' -and $_.Name -ne 'resources' } | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $tmp -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path (Join-Path $tmp 'resources') | Out-Null
  Get-ChildItem -LiteralPath (Join-Path $Jdcad 'resources') -Force | Where-Object { $_.Name -notlike 'app.asar*' -and $_.Name -ne 'app' } | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $tmp 'resources') -Recurse -Force
  }
  $exe = Join-Path $tmp 'JD Vector.exe'
  Copy-Item -LiteralPath $jdcadExe -Destination $exe
  Copy-Item -LiteralPath (Join-Path $Kit 'app.asar') -Destination (Join-Path $tmp 'resources\app.asar')
  Copy-Item -LiteralPath (Join-Path $Kit 'jdvector.ico') -Destination (Join-Path $tmp 'jdvector.ico')

  # JD Vector's own icon and file details on the executable (JDCAD.exe runs the patcher as plain Node)
  Say 'putting the JD Vector icon and name on the program ...'
  # JDCAD.exe is a windowed program: PowerShell does not wait for it or see its output unless asked to
  $plog = Join-Path $Kit 'patch.log'
  $perr = Join-Path $Kit 'patch.err'
  $argList = @("`"$(Join-Path $Kit 'patch-exe.cjs')`"", "`"$exe`"", "`"$(Join-Path $Kit 'jdvector.ico')`"", $ver, '"JD Vector"')
  $env:ELECTRON_RUN_AS_NODE = '1'
  try {
    $pp = Start-Process -FilePath $jdcadExe -ArgumentList $argList -Wait -PassThru -NoNewWindow -RedirectStandardOutput $plog -RedirectStandardError $perr
  } finally {
    Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  }
  $said = ''
  foreach ($lf in $plog, $perr) {
    if (Test-Path -LiteralPath $lf) { $t = Get-Content -LiteralPath $lf -Raw; if ($t) { $said += $t } }
  }
  if ($said.Trim()) { Say $said.Trim() }
  if ($pp.ExitCode -ne 0) { Say 'icon patch failed - JD Vector still works, it just shows the JDCAD icon in Explorer' }

  # swap in (an older JD Vector is kept next to it)
  if (Test-Path -LiteralPath $Dest) {
    $old = $Dest + '.previous-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
    Move-Item -LiteralPath $Dest -Destination $old
    Say "the JD Vector that was installed is kept as $old"
  }
  Move-Item -LiteralPath $tmp -Destination $Dest
  $exe = Join-Path $Dest 'JD Vector.exe'
  $ico = Join-Path $Dest 'jdvector.ico'
  Say "installed: $exe"

  # shortcuts
  $ws = New-Object -ComObject WScript.Shell
  foreach ($lnk in @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'JD Vector.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'JD Vector.lnk'))) {
    $s = $ws.CreateShortcut($lnk)
    $s.TargetPath = $exe
    $s.WorkingDirectory = $Dest
    $s.IconLocation = "$ico,0"
    $s.Description = 'JD Vector - vector drawings and shop DXF files'
    $s.Save()
  }
  Say 'shortcuts on the Desktop and in the Start menu'

  # File types (current user only, nothing machine-wide). The program and its file type:
  $cmd = "`"$exe`" `"%1`""
  $app = 'HKCU:\Software\Classes\Applications\JD Vector.exe'
  Ensure-Key "$app\shell\open\command"
  Set-ItemProperty -Path "$app\shell\open\command" -Name '(default)' -Value $cmd
  Set-ItemProperty -Path $app -Name 'FriendlyAppName' -Value 'JD Vector'
  Ensure-Key "$app\SupportedTypes"
  foreach ($ext in '.jdv', '.svg', '.dxf') { Set-ItemProperty -Path "$app\SupportedTypes" -Name $ext -Value '' }
  $progId = 'JDVector.Drawing'
  $prog = "HKCU:\Software\Classes\$progId"
  Ensure-Key "$prog\shell\open\command"
  Set-ItemProperty -Path $prog -Name '(default)' -Value 'JD Vector drawing'
  Set-ItemProperty -Path "$prog\shell\open\command" -Name '(default)' -Value $cmd
  Ensure-Key "$prog\DefaultIcon"
  Set-ItemProperty -Path "$prog\DefaultIcon" -Name '(default)' -Value "$ico,0"

  # .jdv is JD Vector's own type: it opens in JD Vector by default. Whatever was registered for it before is kept as a
  # value (JDVector.PreviousDefault) on the same key, never deleted.
  $jdvKey = 'HKCU:\Software\Classes\.jdv'
  Ensure-Key $jdvKey
  $before = (Get-Item -LiteralPath $jdvKey).GetValue('')
  if ($before -and $before -ne $progId) {
    Set-ItemProperty -Path $jdvKey -Name 'JDVector.PreviousDefault' -Value $before
    Say "the program that was registered for .jdv ($before) is kept in the registry as JDVector.PreviousDefault"
  }
  Set-ItemProperty -Path $jdvKey -Name '(default)' -Value $progId
  Say '.jdv files open in JD Vector'

  # "Open with > JD Vector" for .jdv, .svg and .dxf. The default program for .svg and .dxf is NOT changed (the default
  # is in the extension's own (default) value and in UserChoice: neither is touched for those two).
  foreach ($ext in '.jdv', '.svg', '.dxf') {
    $owp = "HKCU:\Software\Classes\$ext\OpenWithProgids"
    Ensure-Key $owp
    Set-ItemProperty -Path $owp -Name $progId -Value ([byte[]]@()) -Type Binary
  }
  Say 'added JD Vector to "Open with" for .svg and .dxf files'

  # tell Explorer the file types changed, so the .jdv icon shows at once (harmless when it fails)
  try {
    Add-Type -Namespace JDVectorSetup -Name Shell -MemberDefinition '[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, uint flags, System.IntPtr item1, System.IntPtr item2);'
    [JDVectorSetup.Shell]::SHChangeNotify(0x08000000, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero)
  } catch {
    Say 'note: Explorer was not told about the new file type; the .jdv icon shows after the next sign-in'
  }

  if (-not $NoLaunch) {
    $p = Start-Process -FilePath $exe -WorkingDirectory $Dest -PassThru
    Start-Sleep -Seconds 6
    if ($p.HasExited) { throw "JD Vector closed right after starting (exit code $($p.ExitCode))" }
    Say 'JD Vector started'
  }
  Say 'done'
  exit 0
} catch {
  Say "STOPPED: $($_.Exception.Message)"
  if ($tmp -and (Test-Path -LiteralPath $tmp)) { Say "the half-built copy is left at $tmp" }
  exit 1
}
