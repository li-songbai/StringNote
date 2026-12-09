using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Windows;
using NuGet.Versioning;

namespace Xianpu.Desktop;

public sealed record UpdateCheckResult(
    bool HasUpdate,
    string LatestVersion,
    string ReleaseNotes,
    string DownloadUrl,
    string AssetName,
    string HtmlUrl);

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

            var (assetName, downloadUrl) = SelectPreferredAsset(root);
            var hasUpdate = VersionComparer.VersionRelease.Compare(latestVersion, currentVersion) > 0;

            return new UpdateCheckResult(
                HasUpdate: hasUpdate,
                LatestVersion: latestVersionText,
                ReleaseNotes: releaseNotes,
                DownloadUrl: downloadUrl,
                AssetName: assetName,
                HtmlUrl: htmlUrl);
        }
        finally
        {
            fallbackResponse?.Dispose();
        }
    }

    internal static int CompareVersionStrings(string latestRaw, string currentRaw) =>
        VersionComparer.VersionRelease.Compare(ParseVersion(latestRaw), ParseVersion(currentRaw));

    private static NuGetVersion? ParseVersion(string? raw) =>
        NuGetVersion.TryParse(NormalizeTag(raw), out var version) ? version : null;

    private static string NormalizeTag(string? raw) => raw?.Trim().TrimStart('v', 'V') ?? "";

    public static async Task<string> DownloadAssetAsync(
        string downloadUrl,
        string fileName,
        IProgress<double>? progress = null,
        CancellationToken ct = default)
    {
        if (!Uri.TryCreate(downloadUrl, UriKind.Absolute, out var uri) ||
            (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) &&
             !(HasCustomUpdateUrl && string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase))))
        {
            throw new InvalidOperationException("更新下载链接无效，仅支持 HTTPS 安全地址。");
        }

        var safeFileName = Path.GetFileName(fileName);
        if (string.IsNullOrWhiteSpace(safeFileName))
            safeFileName = "StringNote-Update.bin";

        var updateDir = Path.Combine(Path.GetTempPath(), "StringNote-Updates");
        Directory.CreateDirectory(updateDir);
        var targetPath = Path.Combine(updateDir, safeFileName);
        var partPath = targetPath + $".{Guid.NewGuid():N}.part";

        using var client = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("StringNote-Updater/1.0");

        try
        {
            using var response = await client.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
            response.EnsureSuccessStatusCode();

            var totalBytes = response.Content.Headers.ContentLength;
            await using var source = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            await using (var destination = new FileStream(partPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            {
                var buffer = new byte[81920];
                long totalRead = 0;
                int bytesRead;
                while ((bytesRead = await source.ReadAsync(buffer, ct).ConfigureAwait(false)) > 0)
                {
                    await destination.WriteAsync(buffer.AsMemory(0, bytesRead), ct).ConfigureAwait(false);
                    totalRead += bytesRead;
                    if (totalBytes is > 0)
                        progress?.Report(Math.Clamp((double)totalRead / totalBytes.Value, 0.0, 1.0));
                }
                await destination.FlushAsync(ct).ConfigureAwait(false);
            }

            File.Move(partPath, targetPath, overwrite: true);
            progress?.Report(1.0);
            return targetPath;
        }
        catch (TaskCanceledException ex) when (!ct.IsCancellationRequested)
        {
            TryDeleteFile(partPath);
            throw new TimeoutException("更新包下载超时，请检查网络连接后重试。", ex);
        }
        catch
        {
            TryDeleteFile(partPath);
            throw;
        }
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

    public static void LaunchInstallerAndExit(string installerPath)
    {
        var ext = Path.GetExtension(installerPath);
        if (string.Equals(ext, ".exe", StringComparison.OrdinalIgnoreCase))
        {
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

    private static (string AssetName, string DownloadUrl) SelectPreferredAsset(JsonElement root)
    {
        if (!root.TryGetProperty("assets", out var assetsProp) || assetsProp.ValueKind != JsonValueKind.Array)
            return ("", "");

        var candidates = new List<(string Name, string Url)>();
        foreach (var asset in assetsProp.EnumerateArray())
        {
            var name = asset.TryGetProperty("name", out var nameProp) ? nameProp.GetString() ?? "" : "";
            var url = asset.TryGetProperty("browser_download_url", out var urlProp) ? urlProp.GetString() ?? "" : "";
            if (!string.IsNullOrWhiteSpace(name) && !string.IsNullOrWhiteSpace(url))
                candidates.Add((name, url));
        }

        var setupExe = candidates.FirstOrDefault(a =>
            a.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) &&
            a.Name.Contains("Setup", StringComparison.OrdinalIgnoreCase));
        if (!string.IsNullOrEmpty(setupExe.Url))
            return setupExe;

        var firstExe = candidates.FirstOrDefault(a =>
            a.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase));
        if (!string.IsNullOrEmpty(firstExe.Url))
            return firstExe;

        var firstZip = candidates.FirstOrDefault(a =>
            a.Name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase));
        if (!string.IsNullOrEmpty(firstZip.Url))
            return firstZip;

        return ("", "");
    }
}
