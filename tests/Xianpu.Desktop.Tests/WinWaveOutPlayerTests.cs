using System.Runtime.InteropServices;
using NAudio.Wave;
using Xunit;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop.Tests;

public sealed class WinWaveOutPlayerTests
{
    [Fact]
    public void FallbackReusesTheClipGainOffsetAndLoopAcrossPlays()
    {
        var primary = new RecordingOutput(failToOpen: true);
        var fallback = new RecordingOutput();
        using var player = new WinWaveOutPlayer(() => primary, () => fallback);

        var left = new double[4410];
        var right = new double[4410];
        left[2205] = 0.5;
        right[2205] = -0.5;
        var wav = Pcm16WaveWriter.Stereo(44100, left, right);
        Assert.True(player.TryPlayWav(wav, gain: 0.5, startOffsetMs: 50));
        Assert.True(primary.Disposed);
        Assert.Equal(1, fallback.OpenCount);

        var firstFrame = new byte[4];
        Assert.Equal(4, fallback.Read(firstFrame));
        Assert.Equal(8192, BitConverter.ToInt16(firstFrame));
        Assert.Equal(-8192, BitConverter.ToInt16(firstFrame, 2));
        fallback.Position = fallback.OutputWaveFormat.AverageBytesPerSecond / 100;
        Assert.True(player.TryGetPlaybackPositionMs(out var position));
        Assert.Equal(60, position);
        fallback.Stop();
        Assert.True(player.TryGetPlaybackPositionMs(out position));
        Assert.Equal(100, position);

        var intro = Pcm16WaveWriter.Stereo(44100, [0.25], [-0.25]);
        var loop = Pcm16WaveWriter.Stereo(44100, [0.5], [-0.5]);
        Assert.True(player.TryPlayIntroThenLoopWav(intro, loop, startClockOffsetMs: 125));
        Assert.Equal(1, fallback.OpenCount);
        var pcm = new byte[12];
        Assert.Equal(12, fallback.Read(pcm));
        Assert.Equal(8191, BitConverter.ToInt16(pcm));
        Assert.Equal(16383, BitConverter.ToInt16(pcm, 4));
        Assert.Equal(pcm[4..8], pcm[8..]);
        Assert.True(player.TryGetPlaybackPositionMs(out position));
        Assert.Equal(125, position);
        player.Stop();
        Assert.False(player.TryGetPlaybackPositionMs(out _));
        player.Dispose();
        Assert.True(fallback.Disposed);
    }

    [Fact]
    public void UnavailableOutputsReturnSilentlyAndAreDisposed()
    {
        var primary = new RecordingOutput(failToOpen: true);
        var fallback = new RecordingOutput(failToOpen: true);
        using var player = new WinWaveOutPlayer(() => primary, () => fallback);
        var wav = Pcm16WaveWriter.Mono(44100, [0.5], 1);

        Assert.False(player.TryPlayWav(wav));
        Assert.True(primary.Disposed);
        Assert.True(fallback.Disposed);
        Assert.False(player.TryGetPlaybackPositionMs(out _));
    }

    private sealed class RecordingOutput(bool failToOpen = false) : IWavePlayer, IWavePosition
    {
        private IWaveProvider? _source;
        public PlaybackState PlaybackState { get; private set; }
        public WaveFormat OutputWaveFormat { get; } = new(48000, 16, 2);
        public float Volume { get; set; } = 1;
        public int OpenCount { get; private set; }
        public bool Disposed { get; private set; }
        public long Position { get; set; }
        public event EventHandler<StoppedEventArgs>? PlaybackStopped;

        public void Init(IWaveProvider waveProvider)
        {
            OpenCount++;
            if (failToOpen)
                throw new COMException("Output device unavailable.");
            _source = waveProvider;
        }

        public long GetPosition() => Position;
        public int Read(Span<byte> buffer) => _source!.Read(buffer);
        public void Play() => PlaybackState = PlaybackState.Playing;
        public void Pause() => PlaybackState = PlaybackState.Paused;

        public void Stop()
        {
            if (PlaybackState == PlaybackState.Stopped)
                return;
            PlaybackState = PlaybackState.Stopped;
            Position = 0;
            PlaybackStopped?.Invoke(this, new StoppedEventArgs());
        }

        public void Dispose() => Disposed = true;
    }
}
