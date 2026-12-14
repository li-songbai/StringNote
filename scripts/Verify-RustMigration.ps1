param(
    [ValidateRange(1, 16)]
    [int] $Jobs = 3
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Assert-Exit([string] $Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit $LASTEXITCODE)" }
}

if ($env:OS -ne 'Windows_NT') { throw 'Run this Windows verification script on Windows.' }
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Visual Studio MSVC x64 build tools were not found.' }
& (Join-Path $vs 'Common7\Tools\Launch-VsDevShell.ps1') -Arch amd64 -HostArch amd64 -SkipAutomaticLocation

Push-Location (Join-Path $root 'app\Xianpu.Tauri')
try {
    npm.cmd run build
    Assert-Exit 'TypeScript and Vite'
    npm.cmd test
    Assert-Exit 'Frontend regression tests'
} finally { Pop-Location }

Push-Location $root
try {
    cargo test --offline --locked --workspace -j $Jobs
    Assert-Exit 'Rust workspace regression tests'
    cargo build --offline --locked -p stringnote-tauri --features tauri/custom-protocol -j $Jobs
    Assert-Exit 'Windows Tauri executable'
} finally { Pop-Location }
