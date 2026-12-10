using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using Xunit;

namespace Xianpu.Desktop.Tests;

public sealed class UpdateServiceTests : IDisposable
{
    private const string Installer = "StringNote-Setup.exe";
    private const string DownloadUrl = "https://example.com/StringNote-Setup.exe";
    private readonly string _downloadDir = Path.Combine(Path.GetTempPath(), $"stringnote-update-test-{Guid.NewGuid():N}");

    [Fact]
    public async Task UpdateCheckSkipsPreviewAndDraftEntriesAndAcceptsARevision()
    {
        var current = Version.Parse(UpdateService.CurrentVersion.Split('-', '+')[0]);
        var revision = Math.Max(0, current.Revision) + 1;
        var stable = $"{current.Major}.{current.Minor}.{Math.Max(0, current.Build)}.{revision}";
        var digest = Sha256([1, 2, 3]);
        using var handler = new ReleaseFeedHandler(JsonSerializer.Serialize(new[]
        {
            new { tag_name = $"v{stable}-beta.10", prerelease = true, draft = false, assets = Array.Empty<object>() },
            new { tag_name = $"v{stable}", prerelease = false, draft = true, assets = Array.Empty<object>() },
            new { tag_name = $"V{stable}", prerelease = false, draft = false, assets = new object[]
            {
                new { name = "StringNote-Portable.zip", browser_download_url = "https://example.com/portable.zip", size = 8, digest = Sha256([4]) },
                new { name = Installer, browser_download_url = DownloadUrl, size = 3, digest }
            } }
        }));

        var result = await UpdateService.CheckForUpdatesAsync(handler);

        Assert.NotNull(result);
        Assert.True(result.HasUpdate);
        Assert.Equal(stable, result.LatestVersion);
        Assert.Equal(Installer, result.AssetName);
        Assert.Equal(DownloadUrl, result.DownloadUrl);
        Assert.Equal(3, result.AssetSizeBytes);
        Assert.Equal(digest, result.AssetDigest);
    }

    [Fact]
    public async Task UpdateCheckRejectsAMalformedVersionTag()
    {
        using var handler = new ReleaseFeedHandler("""{ "tag_name": "v9.0.0-bad suffix" }""");
        Assert.Null(await UpdateService.CheckForUpdatesAsync(handler));
    }

    [Fact]
    public async Task LegacyUpdatePrefersTheInnoInstallerInADualRelease()
    {
        using var handler = new ReleaseFeedHandler("""
            {
                "tag_name": "v1.6.7",
                "assets": [
                    {"name":"StringNote-Install-1.6.7.exe", "browser_download_url":"https://example.com/velosetup.exe"},
                    {"name":"StringNote-Setup-1.6.7.exe", "browser_download_url":"https://example.com/inno.exe"}
                ]
            }
            """);

        var result = await UpdateService.CheckForUpdatesAsync(handler);

        Assert.NotNull(result);
        Assert.Equal("StringNote-Setup-1.6.7.exe", result.AssetName);
    }

    [Fact]
    public void InnoInstallationPrefersVelopackInstallerForSeamlessMigration()
    {
        using var doc = JsonDocument.Parse("""
            {
                "assets": [
                    {"name":"StringNote-Setup-1.6.9.exe", "browser_download_url":"https://example.com/inno.exe"},
                    {"name":"StringNote-Install-1.6.9.exe", "browser_download_url":"https://example.com/velopack.exe"}
                ]
            }
            """);

        var migrated = UpdateService.SelectPreferredAsset(doc.RootElement, preferVelopackMigration: true);
        Assert.NotNull(migrated);
        Assert.Equal("StringNote-Install-1.6.9.exe", migrated!.Name);
        Assert.True(UpdateService.IsVelopackInstallerPath(@"C:\Temp\StringNote-Install-1.6.9.exe"));
        Assert.False(UpdateService.IsVelopackInstallerPath(@"C:\Temp\StringNote-Setup-1.6.9.exe"));

        var script = UpdateService.BuildInnoToVelopackMigrationScript(12345, @"C:\Temp\StringNote-Install-1.6.9.exe", @"D:\Programs\StringNote\unins000.exe");
        Assert.Contains("12345", script);
        Assert.Contains("--silent", script);
        Assert.Contains("if not errorlevel 1", script);
        Assert.Contains("/VERYSILENT /SUPPRESSMSGBOXES /NORESTART", script);

        Directory.CreateDirectory(_downloadDir);
        Assert.Null(UpdateService.TryFindInnoUninstallerPath(_downloadDir));
        var fakeUnins = Path.Combine(_downloadDir, "unins000.exe");
        File.WriteAllBytes(fakeUnins, [1, 2, 3]);
        Assert.Equal(fakeUnins, UpdateService.TryFindInnoUninstallerPath(_downloadDir));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DownloadPromotesACompleteFileWithOrWithoutReleaseMetadata(bool hasReleaseMetadata)
    {
        byte[] bytes = [1, 3, 5, 7];
        using var client = new HttpClient(new AssetHandler(bytes));
        var progress = new List<double>();
        var result = await UpdateService.DownloadAssetAsync(client, _downloadDir, DownloadUrl, Installer,
            hasReleaseMetadata ? bytes.Length : null, hasReleaseMetadata ? Sha256(bytes) : null, new InlineProgress(progress.Add));

        Assert.Equal(Path.Combine(_downloadDir, Installer), result);
        Assert.Equal(bytes, await File.ReadAllBytesAsync(result));
        Assert.Equal(1d, Assert.Single(progress));
        Assert.Equal(result, Assert.Single(Directory.GetFiles(_downloadDir)));
    }

    [Fact]
    public async Task TruncatedDownloadLeavesAnExistingInstallerUntouched()
    {
        Directory.CreateDirectory(_downloadDir);
        var target = Path.Combine(_downloadDir, Installer);
        byte[] previousInstaller = [8, 1, 3];
        await File.WriteAllBytesAsync(target, previousInstaller);
        using var client = new HttpClient(new AssetHandler([1, 2], contentLength: 4));
        var progress = new List<double>();

        await Assert.ThrowsAsync<InvalidDataException>(() => UpdateService.DownloadAssetAsync(client, _downloadDir,
            DownloadUrl, Installer, expectedSizeBytes: 4, expectedDigest: null, progress: new InlineProgress(progress.Add)));

        Assert.Equal(previousInstaller, await File.ReadAllBytesAsync(target));
        Assert.Equal(target, Assert.Single(Directory.GetFiles(_downloadDir)));
        Assert.DoesNotContain(1d, progress);
    }

    [Fact]
    public async Task WrongDigestDoesNotPromoteASameLengthFile()
    {
        using var client = new HttpClient(new AssetHandler([1, 2, 3]));
        var ex = await Assert.ThrowsAsync<InvalidDataException>(() => UpdateService.DownloadAssetAsync(client, _downloadDir,
            DownloadUrl, Installer, expectedSizeBytes: 3, expectedDigest: Sha256([1, 2, 4])));

        Assert.Contains("SHA-256", ex.Message);
        Assert.Empty(Directory.GetFiles(_downloadDir));
    }

    [Fact]
    public async Task MalformedDigestIsRejectedBeforeDownloading()
    {
        using var client = new HttpClient(new AssetHandler([1, 2, 3]));
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdateService.DownloadAssetAsync(client, _downloadDir,
            DownloadUrl, Installer, expectedSizeBytes: 3, expectedDigest: "sha256:abc"));
        Assert.False(Directory.Exists(_downloadDir));
    }

    [Fact]
    public async Task CancelDuringDownloadRemovesThePartialFile()
    {
        using var client = new HttpClient(new AssetHandler(new byte[100_000]));
        using var cancellation = new CancellationTokenSource();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => UpdateService.DownloadAssetAsync(client, _downloadDir,
            DownloadUrl, Installer, expectedSizeBytes: 100_000, expectedDigest: null,
            progress: new InlineProgress(_ => cancellation.Cancel()), ct: cancellation.Token));
        Assert.Empty(Directory.GetFiles(_downloadDir));
    }

    private static string Sha256(byte[] bytes) => "sha256:" + Convert.ToHexString(SHA256.HashData(bytes));

    public void Dispose()
    {
        if (Directory.Exists(_downloadDir))
            Directory.Delete(_downloadDir, recursive: true);
    }

    private sealed class ReleaseFeedHandler(string json) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json) });
    }

    private sealed class AssetHandler(byte[] bytes, long? contentLength = null) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var content = new ByteArrayContent(bytes);
            content.Headers.ContentLength = contentLength ?? bytes.Length;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = content });
        }
    }

    private sealed class InlineProgress(Action<double> report) : IProgress<double>
    {
        public void Report(double value) => report(value);
    }
}
