using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using System.Windows;
using NuGet.Versioning;
using Velopack;
using Velopack.Sources;

namespace Xianpu.Desktop;

public sealed record UpdateCheckResult(
    bool HasUpdate,
    string LatestVersion,
    string ReleaseNotes,
    string DownloadUrl,
    string AssetName,
    string HtmlUrl)
{
    public long? AssetSizeBytes { get; init; }
    public string? AssetDigest { get; init; }
    internal UpdateInfo? VelopackUpdate { get; init; }
}

public static class UpdateService
{
    public const string DefaultOwner = "li-songbai";
    public const string DefaultRepo = "StringNote";

    public static string CurrentVersion
    {
        get
        {
            var infoAttr = typeof(UpdateService).Assembly
                .GetCustomAttributes(typeof(System.Reflection.AssemblyInformationalVersionAttribute), false)
                .OfType<System.Reflection.AssemblyInformationalVersionAttribute>()
                .FirstOrDefault()?.InformationalVersion;
            if (!string.IsNullOrWhiteSpace(infoAttr))
            {
                var plusIdx = infoAttr.IndexOf('+');
                return plusIdx >= 0 ? infoAttr[..plusIdx] : infoAttr;
            }
            return typeof(UpdateService).Assembly.GetName().Version is { } v
                ? $"{v.Major}.{v.Minor}.{Math.Max(0, v.Build)}"
                : "0.1.0-beta.1";
        }
    }

    public static bool IsRepositoryConfigured =>
        !string.Equals(DefaultOwner, "YOUR_GITHUB_USER", StringComparison.OrdinalIgnoreCase);

    public static bool HasCustomUpdateUrl =>
        !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("STRINGNOTE_UPDATE_URL"));

    public static string ReleasesPageUrl => $"https://github.com/{DefaultOwner}/{DefaultRepo}/releases";

    public static string IssuesPageUrl => $"https://github.com/{DefaultOwner}/{DefaultRepo}/issues";

    public static string LatestApiUrl =>
        Environment.GetEnvironmentVariable("STRINGNOTE_UPDATE_URL") is { Length: > 0 } envUrl
            ? envUrl
            : $"https://api.github.com/repos/{DefaultOwner}/{DefaultRepo}/releases/latest";

    public static string ReleasesApiListUrl =>
        $"https://api.github.com/repos/{DefaultOwner}/{DefaultRepo}/releases?per_page=10";

    public static async Task<UpdateCheckResult?> CheckForUpdatesAsync(
        HttpMessageHandler? handler = null,
        CancellationToken ct = default)
    {
        if (handler is null && !HasCustomUpdateUrl)
        {
            var manager = CreateVelopackManager();
            if (manager.IsInstalled && manager.AppId == "StringNote")
            {
                var update = await manager.CheckForUpdatesAsync().WaitAsync(TimeSpan.FromSeconds(15), ct).ConfigureAwait(false);
                var target = update?.TargetFullRelease;
                return new UpdateCheckResult(target is not null, target?.Version.ToString() ?? CurrentVersion,
                    target?.NotesMarkdown ?? "", "", target?.FileName ?? "", ReleasesPageUrl)
                {
                    VelopackUpdate = update
                };
            }
        }

        using var client = handler is null
            ? new HttpClient()
            : new HttpClient(handler, disposeHandler: false);

        client.Timeout = TimeSpan.FromSeconds(8);
        client.DefaultRequestHeaders.UserAgent.ParseAdd("StringNote-Updater/1.0");
        client.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));

        using var response = await client.GetAsync(LatestApiUrl, ct).ConfigureAwait(false);
        HttpResponseMessage activeResponse = response;
        HttpResponseMessage? fallbackResponse = null;

        try
        {
            if (response.StatusCode == System.Net.HttpStatusCode.NotFound && !HasCustomUpdateUrl)
            {
                fallbackResponse = await client.GetAsync(ReleasesApiListUrl, ct).ConfigureAwait(false);
                activeResponse = fallbackResponse;
            }

            if (!activeResponse.IsSuccessStatusCode)
                return null;

            await using var stream = await activeResponse.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct).ConfigureAwait(false);
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Array)
            {
                JsonElement? stableRelease = null;
                foreach (var rel in root.EnumerateArray())
                {
                    var isDraft = rel.TryGetProperty("draft", out var dProp) && dProp.ValueKind == JsonValueKind.True;
                    var isPre = rel.TryGetProperty("prerelease", out var pProp) && pProp.ValueKind == JsonValueKind.True;
                    if (!isDraft && !isPre)
                    {
                        stableRelease = rel;
                        break;
                    }
                }
                if (stableRelease is null) return null;
                root = stableRelease.Value;
            }

            var tagName = root.TryGetProperty("tag_name", out var tagProp) && tagProp.ValueKind == JsonValueKind.String
                ? tagProp.GetString()
                : null;
            var latestVersionText = NormalizeTag(tagName);
            if (!NuGetVersion.TryParse(latestVersionText, out var latestVersion))
                return null;

            var currentVersion = ParseVersion(CurrentVersion) ?? new NuGetVersion(0, 1, 0);

            var releaseNotes = root.TryGetProperty("body", out var bodyProp) ? bodyProp.GetString() ?? "" : "";
            var htmlUrl = root.TryGetProperty("html_url", out var htmlProp) ? htmlProp.GetString() ?? ReleasesPageUrl : ReleasesPageUrl;

            var preferVelopackMigration = TryFindInnoUninstallerPath() is not null;
            var asset = SelectPreferredAsset(root, preferVelopackMigration);
            var hasUpdate = VersionComparer.VersionRelease.Compare(latestVersion, currentVersion) > 0;

            return new UpdateCheckResult(
                HasUpdate: hasUpdate,
                LatestVersion: latestVersionText,
                ReleaseNotes: releaseNotes,
                DownloadUrl: asset?.Url ?? "",
                AssetName: asset?.Name ?? "",
                HtmlUrl: htmlUrl)
            {
                AssetSizeBytes = asset?.SizeBytes,
                AssetDigest = asset?.Digest
            };
        }
        finally
        {
            fallbackResponse?.Dispose();
        }
    }

    private static UpdateManager CreateVelopackManager() =>
        new(new GithubSource($"https://github.com/{DefaultOwner}/{DefaultRepo}",
            accessToken: null, prerelease: CurrentVersion.Contains('-')));

    internal static Task DownloadVelopackUpdateAsync(UpdateInfo update, IProgress<double> progress, CancellationToken ct) =>
        CreateVelopackManager().DownloadUpdatesAsync(update, percent => progress.Report(percent / 100.0), ct);

    internal static void ScheduleVelopackUpdate(UpdateInfo update) =>
        CreateVelopackManager().WaitExitThenApplyUpdates(update.TargetFullRelease, silent: true, restart: true);

    internal static int CompareVersionStrings(string latestRaw, string currentRaw) =>
        VersionComparer.VersionRelease.Compare(ParseVersion(latestRaw), ParseVersion(currentRaw));

    private static NuGetVersion? ParseVersion(string? raw) =>
        NuGetVersion.TryParse(NormalizeTag(raw), out var version) ? version : null;

    private static string NormalizeTag(string? raw) => raw?.Trim().TrimStart('v', 'V') ?? "";

    public static async Task<string> DownloadAssetAsync(
        string downloadUrl,
        string fileName,
        IProgress<double>? progress = null,
        CancellationToken ct = default,
        long? expectedSizeBytes = null,
        string? expectedDigest = null)
    {
        using var client = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("StringNote-Updater/1.0");
        var updateDir = Path.Combine(Path.GetTempPath(), "StringNote-Updates");
        return await DownloadAssetAsync(client, updateDir, downloadUrl, fileName, expectedSizeBytes, expectedDigest, progress, ct)
            .ConfigureAwait(false);
    }

    internal static async Task<string> DownloadAssetAsync(
        HttpClient client,
        string updateDir,
        string downloadUrl,
        string fileName,
        long? expectedSizeBytes,
        string? expectedDigest,
        IProgress<double>? progress = null,
        CancellationToken ct = default)
    {
        if (!Uri.TryCreate(downloadUrl, UriKind.Absolute, out var uri) ||
            (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) &&
             !(HasCustomUpdateUrl && string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase))))
        {
            throw new InvalidOperationException("更新下载链接无效，仅支持 HTTPS 安全地址。");
        }

        if (expectedSizeBytes is <= 0)
            throw new InvalidDataException("发布源提供的更新包大小无效。");
        var expectedHash = ParseExpectedHash(expectedDigest);

        var safeFileName = Path.GetFileName(fileName);
        if (string.IsNullOrWhiteSpace(safeFileName))
            safeFileName = "StringNote-Update.bin";

        Directory.CreateDirectory(updateDir);
        var targetPath = Path.Combine(updateDir, safeFileName);
        var partPath = targetPath + $".{Guid.NewGuid():N}.part";

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(10));
        var token = timeout.Token;

        try
        {
            using var response = await client.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
            response.EnsureSuccessStatusCode();
            var contentLength = response.Content.Headers.ContentLength;
            if (response.StatusCode == HttpStatusCode.PartialContent ||
                (expectedSizeBytes.HasValue && contentLength.HasValue && expectedSizeBytes != contentLength))
                throw new InvalidDataException("更新包大小与发布信息不符，请重新下载。");

            var totalBytes = expectedSizeBytes ?? contentLength;
            using var hash = expectedHash is null ? null : IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            await using var source = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
            await using (var destination = new FileStream(partPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            {
                var buffer = new byte[81920];
                long totalRead = 0;
                int bytesRead;
                while ((bytesRead = await source.ReadAsync(buffer, token).ConfigureAwait(false)) > 0)
                {
                    totalRead += bytesRead;
                    if (totalBytes is { } limit && totalRead > limit)
                        throw new InvalidDataException("更新包大小与预期不符，请重新下载。");

                    hash?.AppendData(buffer, 0, bytesRead);
                    await destination.WriteAsync(buffer.AsMemory(0, bytesRead), token).ConfigureAwait(false);
                    if (totalBytes is > 0 && totalRead < totalBytes.Value)
                        progress?.Report((double)totalRead / totalBytes.Value);
                }

                if (totalRead == 0 || (totalBytes.HasValue && totalRead != totalBytes.Value))
                    throw new InvalidDataException("更新包没有下载完整，请重新下载。");
                if (hash is not null && !CryptographicOperations.FixedTimeEquals(hash.GetHashAndReset(), expectedHash))
                    throw new InvalidDataException("更新包的 SHA-256 校验失败，请重新下载。");
            }

            token.ThrowIfCancellationRequested();
            File.Move(partPath, targetPath, overwrite: true);
            progress?.Report(1.0);
            return targetPath;
        }
        catch (OperationCanceledException ex) when (!ct.IsCancellationRequested)
        {
            throw new TimeoutException("更新包下载超时，请检查网络连接后重试。", ex);
        }
        finally
        {
            TryDeleteFile(partPath);
        }
    }

    private static byte[]? ParseExpectedHash(string? digest)
    {
        if (string.IsNullOrWhiteSpace(digest))
            return null;

        const string prefix = "sha256:";
        digest = digest.Trim();
        if (!digest.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) || digest.Length != prefix.Length + 64)
            throw new InvalidDataException("发布源提供的更新包 SHA-256 摘要无效。");

        try { return Convert.FromHexString(digest.AsSpan(prefix.Length)); }
        catch (FormatException ex) { throw new InvalidDataException("发布源提供的更新包 SHA-256 摘要无效。", ex); }
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
                File.Delete(path);
        }
        catch
        {
            // Ignore temp cleanup failures.
        }
    }

    internal static string? TryFindInnoUninstallerPath(string? baseDirectory = null)
    {
        try
        {
            var dir = string.IsNullOrWhiteSpace(baseDirectory) ? AppContext.BaseDirectory : baseDirectory;
            if (string.IsNullOrWhiteSpace(dir))
                return null;
            var candidate = Path.Combine(dir, "unins000.exe");
            return File.Exists(candidate) ? candidate : null;
        }
        catch
        {
            return null;
        }
    }

    internal static bool IsVelopackInstallerPath(string? installerPath) =>
        !string.IsNullOrWhiteSpace(installerPath) &&
        Path.GetFileName(installerPath).StartsWith("StringNote-Install-", StringComparison.OrdinalIgnoreCase) &&
        installerPath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase);

    internal static string BuildInnoToVelopackMigrationScript(int currentPid, string velopackInstallerPath, string innoUninstallerPath) =>
        $"""
        @echo off
        chcp 65001 >nul
        setlocal
        set "WAIT=0"
        :wait_exit
        tasklist /FI "PID eq {currentPid}" 2>nul | find /I "{currentPid}" >nul
        if errorlevel 1 goto run_install
        set /a WAIT+=1
        if %WAIT% GEQ 15 goto run_install
        ping -n 2 127.0.0.1 >nul
        goto wait_exit
        :run_install
        "{velopackInstallerPath}" --silent
        if not errorlevel 1 (
            if exist "{innoUninstallerPath}" (
                "{innoUninstallerPath}" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART
            )
        )
        del "%~f0" >nul 2>&1
        """;

    public static void LaunchInstallerAndExit(string installerPath)
    {
        var ext = Path.GetExtension(installerPath);
        if (string.Equals(ext, ".exe", StringComparison.OrdinalIgnoreCase))
        {
            if (IsVelopackInstallerPath(installerPath))
            {
                var oldUninstaller = TryFindInnoUninstallerPath();
                if (!string.IsNullOrWhiteSpace(oldUninstaller))
                {
                    var scriptDir = Path.Combine(Path.GetTempPath(), "StringNote-Updates");
                    Directory.CreateDirectory(scriptDir);
                    var scriptPath = Path.Combine(scriptDir, $"migrate-{Guid.NewGuid():N}.cmd");
                    var script = BuildInnoToVelopackMigrationScript(Environment.ProcessId, installerPath, oldUninstaller);
                    File.WriteAllText(scriptPath, script, new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
                    Process.Start(new ProcessStartInfo("cmd.exe", $"/c \"\"{scriptPath}\"\"")
                    {
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WindowStyle = ProcessWindowStyle.Hidden
                    });
                    Application.Current?.Shutdown();
                    return;
                }

                Process.Start(new ProcessStartInfo(installerPath, "--silent")
                {
                    UseShellExecute = true
                });
                Application.Current?.Shutdown();
                return;
            }

            Process.Start(new ProcessStartInfo(installerPath, "/SILENT /CLOSEAPPLICATIONS /RESTARTAPPLICATIONS /LAUNCHAFTERUPDATE")
            {
                UseShellExecute = true
            });
            Application.Current?.Shutdown();
            return;
        }

        if (string.Equals(ext, ".zip", StringComparison.OrdinalIgnoreCase))
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{installerPath}\"")
            {
                UseShellExecute = true
            });
        }
    }

    internal sealed record ReleaseAsset(string Name, string Url, long? SizeBytes, string? Digest);

    internal static ReleaseAsset? SelectPreferredAsset(JsonElement root, bool preferVelopackMigration = false)
    {
        if (!root.TryGetProperty("assets", out var assetsProp) || assetsProp.ValueKind != JsonValueKind.Array)
            return null;

        var candidates = new List<ReleaseAsset>();
        foreach (var asset in assetsProp.EnumerateArray())
        {
            var name = asset.TryGetProperty("name", out var nameProp) ? nameProp.GetString() ?? "" : "";
            var url = asset.TryGetProperty("browser_download_url", out var urlProp) ? urlProp.GetString() ?? "" : "";
            if (string.IsNullOrWhiteSpace(name) || string.IsNullOrWhiteSpace(url))
                continue;

            long? size = asset.TryGetProperty("size", out var sizeProp) && sizeProp.ValueKind != JsonValueKind.Null
                ? (sizeProp.ValueKind == JsonValueKind.Number && sizeProp.TryGetInt64(out var bytes) ? bytes : 0)
                : null;
            var digest = asset.TryGetProperty("digest", out var digestProp) && digestProp.ValueKind != JsonValueKind.Null
                ? (digestProp.ValueKind == JsonValueKind.String ? digestProp.GetString() : digestProp.GetRawText())
                : null;
            candidates.Add(new ReleaseAsset(name, url, size, digest));
        }

        if (preferVelopackMigration)
        {
            var velopackInstaller = candidates.FirstOrDefault(a =>
                a.Name.StartsWith("StringNote-Install-", StringComparison.OrdinalIgnoreCase) &&
                a.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase));
            if (velopackInstaller is not null)
                return velopackInstaller;
        }

        return candidates.FirstOrDefault(a => a.Name.StartsWith("StringNote-Setup-", StringComparison.OrdinalIgnoreCase) &&
                                              a.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            ?? candidates.FirstOrDefault(a => a.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) &&
                                              a.Name.Contains("Setup", StringComparison.OrdinalIgnoreCase))
            ?? candidates.FirstOrDefault(a => a.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            ?? candidates.FirstOrDefault(a => a.Name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase));
    }
}
