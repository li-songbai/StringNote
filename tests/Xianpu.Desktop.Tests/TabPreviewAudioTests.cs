using System.IO;
using System.Threading;
using NAudio.Wave;
using Xunit;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop.Tests;

public sealed class TabPreviewAudioTests
{
    [Fact]
    public void FullPreviewContinuesAtTheSameFrameAndGainChangesWithoutReset()
    {
        using var source = new TabPreviewAudio.PreviewSamples(
            MakeWave(100, 0.1f), Task.FromResult(MakeWave(200, 0.3f)), CancellationToken.None);
        var buffer = new float[64];
        Assert.Equal(64, source.Read(buffer));
        Assert.All(buffer, x => Assert.Equal(0.1f, x, 4));
        source.Volume = 0.5f;
        var remaining = new float[200 * 8 * 2 - 64];
        Assert.Equal(remaining.Length, source.Read(remaining));
        Assert.Equal(0.05f, remaining[0], 4);
        Assert.Equal(0.15f, remaining[^1], 4);
        Assert.Equal(0, source.Read(buffer));
    }

    private static TabRenderedPlayback MakeWave(int durationMs, float value)
    {
        using var stream = new MemoryStream();
        var samples = Enumerable.Repeat(value, durationMs * 16).ToArray();
        using (var writer = new WaveFileWriter(stream, WaveFormat.CreateIeeeFloatWaveFormat(8000, 2)))
            writer.WriteSamples(samples, 0, samples.Length);
        return new(stream.ToArray(), [], durationMs);
    }
}
