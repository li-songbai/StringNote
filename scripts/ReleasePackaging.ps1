function Get-StringNoteReleasePlan {
    param([Parameter(Mandatory)][string]$Version)

    $normalizedVersion = $Version.Trim() -replace '^v', ''
    if ($normalizedVersion -notmatch '^(?<core>(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))(?<preview>-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$') {
        throw "无效的弦笺版本：$Version"
    }

    $lastInnoOnlyVersion = [version]'1.6.6'
    $useVelopack = [version]$Matches.core -gt $lastInnoOnlyVersion
    $isPrerelease = -not [string]::IsNullOrEmpty($Matches.preview)
    [pscustomobject]@{
        Version = $normalizedVersion
        UseVelopack = $useVelopack
        IsPrerelease = $isPrerelease
        Channel = if ($isPrerelease) { 'win-preview' } else { 'win' }
    }
}

function New-StringNoteVelopackArtifacts {
    param(
        [Parameter(Mandatory)]$Plan,
        [Parameter(Mandatory)][string]$PublishPath,
        [Parameter(Mandatory)][string]$DistPath,
        [string]$GitHubRepository,
        [string]$ReleaseNotesPath
    )

    $ErrorActionPreference = 'Stop'
    $root = Split-Path -Parent $PSScriptRoot
    $feed = Join-Path $DistPath ('.velopack-' + [guid]::NewGuid().ToString('N'))
    $manifestName = "releases.$($Plan.Channel).json"
    New-Item -ItemType Directory -Path $feed -Force | Out-Null

    if ($GitHubRepository -and !$Plan.IsPrerelease) {
        $headers = @{ Accept = 'application/vnd.github+json'; 'User-Agent' = 'StringNote-Packaging' }
        if ($env:GITHUB_TOKEN) { $headers.Authorization = "Bearer $env:GITHUB_TOKEN" }
        $releases = Invoke-RestMethod -Uri "https://api.github.com/repos/$GitHubRepository/releases?per_page=30" -Headers $headers
        $previousRelease = $releases | Where-Object {
            -not $_.draft -and -not $_.prerelease -and
                $_.tag_name -match '^v?(?<stable>[0-9]+\.[0-9]+\.[0-9]+)$' -and
                [version]$Matches.stable -lt [version]$Plan.Version -and
                @($_.assets | Where-Object name -EQ $manifestName).Count -gt 0
        } | Select-Object -First 1
        if ($previousRelease) {
            $previousFull = $previousRelease.assets | Where-Object name -Like 'StringNote-*-full.nupkg' | Select-Object -First 1
            if ($previousFull -and $previousFull.name -match '^StringNote-[0-9A-Za-z.-]+-full\.nupkg$') {
                Invoke-WebRequest -Uri $previousFull.browser_download_url -OutFile (Join-Path $feed $previousFull.name)
            }
        }
    }

    Push-Location $root
    try {
        dotnet tool restore
        if ($LASTEXITCODE -ne 0) { throw "Velopack 工具还原失败：$LASTEXITCODE" }
        $packArgs = @('pack', '-u', 'StringNote', '-v', $Plan.Version, '-p', $PublishPath, '-e', 'Xianpu.Desktop.exe',
            '-r', 'win-x64', '--packTitle', 'StringNote', '--channel', $Plan.Channel, '-o', $feed,
            '-i', (Join-Path $root 'app/Xianpu.Desktop/Assets/StringNote.ico'))
        if ($ReleaseNotesPath) { $packArgs += @('--releaseNotes', $ReleaseNotesPath) }
        dotnet tool run vpk -- @packArgs
        if ($LASTEXITCODE -ne 0) { throw "Velopack 打包失败：$LASTEXITCODE" }
    }
    finally {
        Pop-Location
    }

    # Keep Setup in the legacy asset name only. v1.6.5 picks the first EXE with Setup in its name.
    $installer = Join-Path $feed "StringNote-$($Plan.Channel)-Setup.exe"
    $manifestPath = Join-Path $feed $manifestName
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    $packages = @($manifest.Assets | Where-Object { $_.PackageId -eq 'StringNote' -and $_.Version -eq $Plan.Version })
    if (@($packages | Where-Object Type -EQ 'Full').Count -ne 1) {
        throw "Velopack 清单中缺少 v$($Plan.Version) 的完整更新包。"
    }

    foreach ($package in $packages) {
        Copy-Item -LiteralPath (Join-Path $feed $package.FileName) -Destination $DistPath -Force
    }
    Copy-Item -LiteralPath $installer -Destination (Join-Path $DistPath "StringNote-Install-$($Plan.Version).exe") -Force
    Copy-Item -LiteralPath $manifestPath -Destination $DistPath -Force
}
