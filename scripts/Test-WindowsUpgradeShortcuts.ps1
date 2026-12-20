[CmdletBinding()]
param([string] $MakeNsis = "$env:LOCALAPPDATA\tauri\NSIS-3.13\makensis.exe")

$ErrorActionPreference = 'Stop'
$configDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'app\Xianpu.Tauri\src-tauri'
$config = Get-Content -LiteralPath (Join-Path $configDir 'tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$nsis = $config.bundle.windows.nsis
if ($nsis.installMode -ne 'currentUser' -or $nsis.installerHooks -ne 'windows/windows-upgrade-shortcuts.nsh' -or
    $config.productName -cne 'StringNote' -or $config.mainBinaryName -cne 'StringNote') {
    throw 'Windows shortcut fixture no longer matches the Windows packaging configuration'
}
$hook = Join-Path $configDir $nsis.installerHooks
$fixture = Join-Path $PSScriptRoot 'windows-upgrade-shortcuts-fixture.nsi'

function Assert-Equal($Actual, $Expected, $Reason) {
    if ($Actual -ne $Expected) {
        throw "$Reason (expected: $Expected, actual: $Actual)"
    }
}

# No live installation, registry changes, real shell folders, or music library.
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$root = Join-Path $temp "StringNote-Shortcut-QA-$([Guid]::NewGuid().ToString('N'))"
$null = New-Item -ItemType Directory -Path $root
$junctions = [System.Collections.Generic.List[string]]::new()
try {
    $repair = Join-Path $root 'repair.exe'
    & $MakeNsis /WX /V2 "/DFIXTURE_OUT=$repair" "/DMIGRATION_HOOK=$hook" $fixture
    if ($LASTEXITCODE -ne 0) { throw "NSIS fixture compilation failed: $LASTEXITCODE" }

    $markerSource = Join-Path $root 'Marker.cs'
    $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    foreach ($version in '2.0.0', '2.0.5') {
        @"
using System;
using System.IO;
using System.Reflection;
[assembly: AssemblyFileVersion("$version.0")]
internal static class Marker {
    private static void Main(string[] args) {
        if (args.Length != 2) throw new ArgumentException("Expected receipt path and label");
        File.WriteAllLines(args[0], new[] { "$version", args[1], Environment.CurrentDirectory, Assembly.GetExecutingAssembly().Location });
    }
}
"@ | Set-Content -LiteralPath $markerSource -Encoding utf8
        & $csc /nologo /target:winexe "/out:$root\$version.exe" $markerSource
        if ($LASTEXITCODE -ne 0) { throw "Marker compilation failed: $LASTEXITCODE" }
    }
    $shell = New-Object -ComObject WScript.Shell
    $legacy = Join-Path $root '2.0.0.exe'
    $modern = Join-Path $root '2.0.5.exe'

    function New-Fixture([string] $Name, [switch] $WithoutModernExe) {
        $base = Join-Path $root $Name
        $install = Join-Path $base 'LocalAppData\StringNote'
        $current = Join-Path $install 'current'
        $desktop = Join-Path $base 'Desktop'
        $programs = Join-Path $base 'Programs'
        $custom = Join-Path $base 'Custom Working Directory'
        $null = New-Item -ItemType Directory -Path $current, $desktop, $programs, $custom
        $old = Join-Path $current 'StringNote.exe'
        $new = Join-Path $install 'StringNote.exe'
        Copy-Item -LiteralPath $legacy -Destination $old
        if (!$WithoutModernExe) { Copy-Item -LiteralPath $modern -Destination $new }
        $runner = Join-Path $base 'repair.exe'
        Copy-Item -LiteralPath $repair -Destination $runner
        @{
            Base = $base; Install = $install; Current = $current; Desktop = $desktop; Programs = $programs
            Custom = $custom; Old = $old; New = $new; Runner = $runner
            DesktopLink = Join-Path $desktop 'StringNote.lnk'; ProgramsLink = Join-Path $programs 'StringNote.lnk'
        }
    }

    function New-Shortcut([string] $Path, [string] $Target, [string] $Working, [string] $Icon, [string] $Receipt) {
        $link = $shell.CreateShortcut($Path)
        $link.TargetPath = $Target
        $link.WorkingDirectory = $Working
        $link.IconLocation = $Icon
        $link.Arguments = '"' + $Receipt + '" "guitar practice"'
        $link.Description = 'Disposition: keep this metadata'
        $link.WindowStyle = 7
        $link.Save()
    }

    function Invoke-Repair($Case, [string[]] $Switches) {
        $process = Start-Process -FilePath $Case.Runner -ArgumentList $Switches -WindowStyle Hidden -Wait -PassThru
        Assert-Equal $process.ExitCode 0 'Fixture installer exit'
    }

    function Assert-Launch([string] $Link, [string] $Receipt, [string] $Version, [string] $Exe, [string] $Working) {
        [IO.File]::Delete($Receipt)
        $launch = [Diagnostics.ProcessStartInfo]::new($Link)
        $launch.UseShellExecute = $true
        $process = [Diagnostics.Process]::Start($launch)
        if ($process -and !$process.WaitForExit(10000)) { throw "Fixture launch timed out: $Link" }
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while (!(Test-Path -LiteralPath $Receipt) -and $timer.Elapsed.TotalSeconds -lt 10) {
            Start-Sleep -Milliseconds 50
        }
        $result = Get-Content -LiteralPath $Receipt
        Assert-Equal $result[0] $Version 'Shell-opened shortcut executable version'
        Assert-Equal $result[1] 'guitar practice' 'Quoted argument'
        Assert-Equal $result[2] $Working 'Actual working directory'
        Assert-Equal $result[3] $Exe 'Actual running executable'
    }

    function Get-Digest([string] $Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }

    $f = New-Fixture 'Upgrade Legacy'
    $desktopReceipt = Join-Path $f.Base 'desktop receipt.txt'
    $programsReceipt = Join-Path $f.Base 'programs receipt.txt'
    New-Shortcut $f.DesktopLink $f.Old $f.Current "$($f.Old),2" $desktopReceipt
    New-Shortcut $f.ProgramsLink $f.Old $f.Custom "$modern,1" $programsReceipt
    $beforeDesktop = $shell.CreateShortcut($f.DesktopLink)
    $beforePrograms = $shell.CreateShortcut($f.ProgramsLink)
    $oldDigest = Get-Digest $f.Old
    $newDigest = Get-Digest $f.New
    Assert-Launch $f.DesktopLink $desktopReceipt '2.0.0' $f.Old $f.Current
    Assert-Launch $f.ProgramsLink $programsReceipt '2.0.0' $f.Old $f.Custom

    Invoke-Repair $f @('/S', '/UPDATE')
    Assert-Launch $f.DesktopLink $desktopReceipt '2.0.5' $f.New $f.Install
    Assert-Launch $f.ProgramsLink $programsReceipt '2.0.5' $f.New $f.Custom
    $afterDesktop = $shell.CreateShortcut($f.DesktopLink)
    $afterPrograms = $shell.CreateShortcut($f.ProgramsLink)
    Assert-Equal $afterDesktop.IconLocation "$($f.New),2" 'Legacy icon path migrated with its index'
    Assert-Equal $afterPrograms.IconLocation $beforePrograms.IconLocation 'Custom icon left intact'
    foreach ($property in 'Arguments', 'Description', 'WindowStyle') {
        Assert-Equal $afterDesktop.$property $beforeDesktop.$property "Desktop $property preserved"
        Assert-Equal $afterPrograms.$property $beforePrograms.$property "Programs $property preserved"
    }
    Assert-Equal (Get-Digest $f.Old) $oldDigest 'Old executable not removed or changed'
    Assert-Equal (Get-Digest $f.New) $newDigest 'New executable not changed'
    $desktopDigest = Get-Digest $f.DesktopLink
    $programsDigest = Get-Digest $f.ProgramsLink
    Invoke-Repair $f @('/S', '/UPDATE')
    Assert-Equal (Get-Digest $f.DesktopLink) $desktopDigest 'Idempotent Desktop link'
    Assert-Equal (Get-Digest $f.ProgramsLink) $programsDigest 'Idempotent Programs link'
    Write-Output 'PASS: Desktop and Programs shell-launch old before and new after /UPDATE; metadata, executables, and idempotence'

    $f = New-Fixture 'Manual stale desktop'
    $receipt = Join-Path $f.Base 'manual receipt.txt'
    New-Shortcut $f.DesktopLink $f.Old $f.Current "$($f.Old),0" $receipt
    Invoke-Repair $f @('/S')
    Assert-Launch $f.DesktopLink $receipt '2.0.5' $f.New $f.Install
    Assert-Equal (Test-Path -LiteralPath $f.ProgramsLink) $false 'Did not create nonexistent Start Menu link'
    Write-Output 'PASS: post-install hook without /UPDATE repairs a remaining exact link and does not create one'

    $f = New-Fixture 'Missing legacy binary'
    $receipt = Join-Path $f.Base 'missing legacy receipt.txt'
    New-Shortcut $f.DesktopLink $f.Old $f.Current "$($f.Old),0" $receipt
    [IO.File]::Delete($f.Old)
    Invoke-Repair $f @('/S', '/UPDATE')
    Assert-Launch $f.DesktopLink $receipt '2.0.5' $f.New $f.Install
    Write-Output 'PASS: link works even if the old executable was already missing'

    $f = New-Fixture 'Scope'
    $nested = Join-Path $f.Programs 'StringNote'
    $taskbar = Join-Path $f.Base 'TaskBar'
    $null = New-Item -ItemType Directory -Path $nested, $taskbar
    $paths = @(
        $f.DesktopLink, (Join-Path $nested 'StringNote.lnk'), (Join-Path $taskbar 'StringNote.lnk'),
        (Join-Path $f.Desktop 'StringNote (personal).lnk'), $f.ProgramsLink
    )
    New-Shortcut $paths[0] $legacy $f.Custom "$legacy,0" "$root\unused"
    foreach ($path in $paths[1..3]) { New-Shortcut $path $f.Old $f.Current "$($f.Old),0" "$root\unused" }
    Set-Content -LiteralPath $paths[4] 'not a shortcut'
    $digests = $paths | ForEach-Object { Get-Digest $_ }
    Invoke-Repair $f @('/S', '/UPDATE')
    for ($i = 0; $i -lt $paths.Count; $i++) {
        Assert-Equal (Get-Digest $paths[$i]) $digests[$i] "Out-of-scope link untouched: $($paths[$i])"
    }
    Write-Output 'PASS: same name/different target, nested Start Menu, TaskBar, custom name, and invalid link untouched'

    $f = New-Fixture 'Guards'
    New-Shortcut $f.DesktopLink $f.Old $f.Current "$($f.Old),0" "$root\unused"
    $digest = Get-Digest $f.DesktopLink
    Invoke-Repair $f @('/S', '/UPDATE', '/NS')
    Assert-Equal (Get-Digest $f.DesktopLink) $digest '/NS leaves the legacy shortcut unchanged'
    Invoke-Repair $f @('/S', '/UPDATE', "/D=$($f.Current)")
    Assert-Equal (Get-Digest $f.DesktopLink) $digest 'Non-default install location is skipped'
    [IO.File]::Delete($f.New)
    Invoke-Repair $f @('/S', '/UPDATE')
    Assert-Equal (Get-Digest $f.DesktopLink) $digest 'A missing replacement executable is skipped'
    Write-Output 'PASS: /NS, custom install root, and missing replacement executable leave the shortcut unchanged'

    $f = New-Fixture 'Redirected folder'
    [IO.Directory]::Delete($f.Desktop)
    $null = New-Item -ItemType Junction -Path $f.Desktop -Target $f.Custom
    $junctions.Add($f.Desktop)
    New-Shortcut $f.DesktopLink $f.Old $f.Current "$($f.Old),0" "$root\unused"
    $digest = Get-Digest $f.DesktopLink
    Invoke-Repair $f @('/S', '/UPDATE')
    Assert-Equal (Get-Digest $f.DesktopLink) $digest 'Do not write a link through a junction'
    Write-Output 'PASS: junction-backed shortcut directory untouched'
}
finally {
    if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($root)) -ne $temp.TrimEnd('\') -or
        [IO.Path]::GetFileName($root) -notmatch '^StringNote-Shortcut-QA-[a-f0-9]{32}$') {
        throw "Unexpected fixture directory; refusing cleanup: $root"
    }
    foreach ($junction in $junctions) { [IO.Directory]::Delete($junction) }
    Remove-Item -LiteralPath $root -Recurse -Force
}
