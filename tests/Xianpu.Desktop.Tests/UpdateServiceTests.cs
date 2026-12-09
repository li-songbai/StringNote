using System.Net;
using System.Net.Http;
using System.Text.Json;
using Xunit;

namespace Xianpu.Desktop.Tests;

public sealed class UpdateServiceTests
{
    [Fact]
    public async Task UpdateCheckSkipsPreviewAndDraftEntriesAndAcceptsARevision()
    {
        var current = Version.Parse(UpdateService.CurrentVersion.Split('-', '+')[0]);
        var revision = Math.Max(0, current.Revision) + 1;
        var stable = $"{current.Major}.{current.Minor}.{Math.Max(0, current.Build)}.{revision}";
        const string installer = "StringNote-Setup.exe";
        const string download = "https://example.com/StringNote-Setup.exe";
        using var handler = new ReleaseFeedHandler(JsonSerializer.Serialize(new[]
        {
            new { tag_name = $"v{stable}-beta.10", prerelease = true, draft = false, assets = Array.Empty<object>() },
            new { tag_name = $"v{stable}", prerelease = false, draft = true, assets = Array.Empty<object>() },
            new { tag_name = $"V{stable}", prerelease = false, draft = false, assets = new object[] { new { name = installer, browser_download_url = download } } }
        }));

        var result = await UpdateService.CheckForUpdatesAsync(handler);

        Assert.NotNull(result);
        Assert.True(result.HasUpdate);
        Assert.Equal(stable, result.LatestVersion);
        Assert.Equal(installer, result.AssetName);
        Assert.Equal(download, result.DownloadUrl);
    }

    [Fact]
    public async Task UpdateCheckRejectsAMalformedVersionTag()
    {
        using var handler = new ReleaseFeedHandler("""{ "tag_name": "v9.0.0-bad suffix" }""");
        Assert.Null(await UpdateService.CheckForUpdatesAsync(handler));
    }

    private sealed class ReleaseFeedHandler(string json) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json) });
    }
}
