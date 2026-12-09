using NAudio.Wave;
using Xunit;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop.Tests;

public sealed class PracticeAudioMixerTests
{
    [Theory]
    [InlineData(1.0, 800)]
    [InlineData(0.5, 1600)]
    public void ClickFollowsSourceBeatAtEitherSpeed(double speed, int expectedFrame)
    {
        var backing = new TestBacking();
        var mixer = new PracticeAudioMixer(backing, [0.4f], [0.25f]);
        mixer.SetOverlays(null, scoreStart: 0.1, beatSeconds: 0.8, beatsPerBar: 4);
        mixer.SetVolumes(0, 1);
        mixer.Reset(0, speed, null, backing.Seek);

        var samples = new float[expectedFrame + 2];
        Assert.Equal(samples.Length, mixer.Read(samples));
        Assert.Equal(0.1f, samples[expectedFrame - 1], 5);
        Assert.Equal(0.5f, samples[expectedFrame], 5);
        Assert.Equal(0.1f, samples[expectedFrame + 1], 5);
    }

    [Fact]
    public void HalfSpeedAccentsTheFirstBeatAfterAShortBar()
    {
        var backing = new TestBacking();
        var mixer = new PracticeAudioMixer(backing, [0.4f], [0.25f]);
        var section = new TabSection { Bars = [new(), new() { TimeSignature = "2/4" }, new()] };
        var clock = new TabBeatClock(section, [new(0, 0, 4000), new(1, 4000, 6000), new(2, 6000, 10000)]);
        mixer.SetOverlays(null, 0, 1, 4, clock);
        mixer.SetVolumes(0, 1);
        mixer.Reset(4, 0.5, null, backing.Seek);
        var samples = new float[32001];
        Assert.Equal(samples.Length, mixer.Read(samples));
        Assert.Equal(0.5f, samples[0], 5);
        Assert.Equal(0.35f, samples[16000], 5);
        Assert.Equal(0.5f, samples[32000], 5);
    }

    [Fact]
    public void LoopWrapsBackingGuitarAndClickInsideOneOutputBuffer()
    {
        var backing = new TestBacking();
        var mixer = new PracticeAudioMixer(backing, [0.4f], [0.25f]);
        var guitar = new float[6400];
        guitar[0] = 0.2f;
        const double loopStart = 0.2;
        var loop = new PracticeLoop(loopStart, FirstEndFrame: 3, CycleFrames: 4800);
        mixer.SetOverlays(guitar, scoreStart: loopStart, beatSeconds: 0.8, beatsPerBar: 4);
        mixer.SetVolumes(0.5, 0.5);
        mixer.Reset(0.8 - 3.0 / 8000, 1, loop, backing.Seek);

        var samples = new float[7];
        Assert.Equal(7, mixer.Read(samples));
        Assert.Equal(0.1f, samples[2], 5);
        Assert.Equal(0.4f, samples[3], 5);
        Assert.Equal(0.1f, samples[4], 5);
        Assert.Equal(loopStart, backing.LastSeek);
        Assert.Equal(loopStart, loop.GetSourcePosition(3, 0.8 - 3.0 / 8000, 1.0 / 8000), 8);
        Assert.Equal(loopStart, loop.GetSourcePosition(4803, 0.8 - 3.0 / 8000, 1.0 / 8000), 8);
    }

    [Fact]
    public void ChangingOverlayVolumesKeepsPlaybackPositionAndBackingGain()
    {
        var backing = new TestBacking();
        var mixer = new PracticeAudioMixer(backing, [], []);
        mixer.SetOverlays([0.2f, 0.4f, 0.6f, 0.8f], scoreStart: 0, beatSeconds: 0, beatsPerBar: 4);
        mixer.Reset(0, 1, null, backing.Seek);
        mixer.SetVolumes(0.5, 0);

        var sample = new float[1];
        Assert.Equal(1, mixer.Read(sample));
        Assert.Equal(0.2f, sample[0], 5);
        mixer.SetVolumes(0, 0);
        Assert.Equal(1, mixer.Read(sample));
        Assert.Equal(0.1f, sample[0], 5);
        mixer.SetVolumes(1, 0);
        Assert.Equal(1, mixer.Read(sample));
        Assert.Equal(0.7f, sample[0], 5);
    }

    private sealed class TestBacking : ISampleProvider
    {
        public WaveFormat WaveFormat { get; } = WaveFormat.CreateIeeeFloatWaveFormat(8000, 1);
        public double LastSeek { get; private set; }
        public void Seek(double position) => LastSeek = position;

        public int Read(Span<float> buffer)
        {
            buffer.Fill(0.1f);
            return buffer.Length;
        }
    }
}
