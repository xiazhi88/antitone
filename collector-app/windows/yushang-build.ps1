# Local packaging only. Run in a new directory using verified CPython and tzdata archives.
param(
    [Parameter(Mandatory=$true)][string]$YushangArchiveDir,
    [Parameter(Mandatory=$true)][string]$YushangNewBuild,
    [Parameter(Mandatory=$true)][string]$YushangMakeNSIS,
    [string]$YushangBuildPython='python.exe'
)
$ErrorActionPreference='Stop'
$YushangTop=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$YushangPython=(Get-Command $YushangBuildPython -ErrorAction Stop).Source
$YushangNsis=(Resolve-Path -LiteralPath $YushangMakeNSIS).Path
$YushangRuntime=(Resolve-Path -LiteralPath $YushangArchiveDir).Path
$YushangCsc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if ((Test-Path -LiteralPath $YushangNewBuild) -or -not [Environment]::Is64BitOperatingSystem -or -not (Test-Path $YushangCsc)) { throw 'Use a fresh build directory on Windows x64 with .NET Framework 4.8.' }
$YushangWork=(New-Item -ItemType Directory -Path $YushangNewBuild).FullName
Push-Location -LiteralPath $YushangWork
try {
    & $YushangPython -IBS "$YushangTop\collector-app\yushang_stage.py" windows $YushangRuntime "$YushangWork\app"
    if ($LASTEXITCODE -ne 0) { throw 'Runtime staging failed.' }
    Copy-Item -LiteralPath "$YushangTop\src-tauri\icons\icon.ico" -Destination 'icon.ico'
    Copy-Item -LiteralPath "$PSScriptRoot\YushangCollector.cs" -Destination 'YushangCollector.cs'
    & $YushangCsc /nologo /target:winexe /platform:x64 /langversion:5 /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /win32icon:icon.ico /out:app\AntitoneCollector.exe YushangCollector.cs
    if ($LASTEXITCODE -ne 0) { throw 'Native build failed.' }
    $YushangUtf8=[Text.UTF8Encoding]::new($true)
    [IO.File]::WriteAllText("$YushangWork\License.txt",([IO.File]::ReadAllText("$YushangTop\LICENSE.md") -replace '\r?\n',"`r`n"),$YushangUtf8)
    [IO.File]::WriteAllText("$YushangWork\collector.nsi",([IO.File]::ReadAllText("$PSScriptRoot\yushang-installer.nsi") -replace '\r?\n',"`r`n"),$YushangUtf8)
    & $YushangPython -IBS "$PSScriptRoot\yushang_nsis.py" $YushangWork
    if ($LASTEXITCODE -ne 0) { throw 'Input check failed.' }
    & $YushangNsis /NOCONFIG /INPUTCHARSET UTF8 /V4 collector.nsi
    if ($LASTEXITCODE -ne 0) { throw 'NSIS failed.' }
    $YushangRelease=Join-Path $YushangWork 'Antitone-Collector-1.0.0-Windows-x64.exe'
    function Invoke-YushangCheck([string]$YushangExe,[string]$YushangArgs) {
        $YushangSI=[Diagnostics.ProcessStartInfo]::new()
        $YushangSI.FileName=$YushangExe
        $YushangSI.WorkingDirectory=[IO.Path]::GetDirectoryName($YushangExe)
        $YushangSI.Arguments=$YushangArgs
        $YushangSI.UseShellExecute=$false
        $YushangSI.CreateNoWindow=$true
        $YushangSI.EnvironmentVariables['PATH']="$env:WINDIR\System32;$env:WINDIR"
        $YushangP=[Diagnostics.Process]::Start($YushangSI)
        try {
            if (-not $YushangP.WaitForExit(120000) -or $YushangP.ExitCode -ne 0) { throw 'Verification failed or timed out.' }
        } finally { $YushangP.Dispose() }
    }
    Invoke-YushangCheck $YushangRelease '/S /VERIFYCOLLECTOR'
    $YushangOriginal=Get-ChildItem .\app -Recurse -File -Force
    $YushangExtracted=Get-ChildItem .\collector-check -Recurse -File -Force
    if ($YushangOriginal.Count -ne $YushangExtracted.Count) { throw 'Incomplete archive.' }
    foreach ($YushangInput in $YushangOriginal) {
        $YushangRelative=$YushangInput.FullName.Substring((Join-Path $YushangWork 'app').Length+1)
        $YushangCheck=Join-Path "$YushangWork\collector-check" $YushangRelative
        if ((Get-FileHash -LiteralPath $YushangCheck).Hash -ne (Get-FileHash -LiteralPath $YushangInput.FullName).Hash) { throw 'Archive file changed.' }
    }
    Invoke-YushangCheck "$YushangWork\collector-check\AntitoneCollector.exe" '--verify-app'
    & "$YushangWork\collector-check\runtime\python.exe" -IBS -X utf8 "$YushangTop\collector-app\test_yushang_host.py" "$YushangWork\collector-check"
    if ($LASTEXITCODE -ne 0) { throw 'Collector tests failed.' }
    Get-FileHash -Algorithm SHA256 -LiteralPath $YushangRelease
} finally { Pop-Location }
