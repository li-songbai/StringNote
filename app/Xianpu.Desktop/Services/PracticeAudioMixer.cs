using System.IO;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace Xianpu.Desktop.Services;

internal readonly record struct PracticeLoop(double StartSeconds, long FirstEndFrame, long CycleFrames)
{
    public double GetSourcePosition(long playedFrames, double origin, double secondsPerFrame) =>
        playedFrames < FirstEndFrame
            ? origin + playedFrames * secondsPerFrame
            : StartSeconds + (playedFrames - FirstEndFrame) % CycleFrames * secondsPerFrame;
}

/// <summary>Mixes the practice overlays against the same output frame counter as the backing audio.</summary>
internal sealed class PracticeAudioMixer : ISampleProvider
{
    private readonly object _gate = new();
    private readonly ISampleProvider _backing;
    private readonly MixingSampleProvider _mixer;
    private readonly float[] _accent;
    private readonly float[] _click;
    private readonly ClipInput _guitarInput;
    private readonly SoundTouchSampleProvider _guitar;
    private long _framesWritten;
    private long _guitarStartFrame;
    private double _origin;
    private double _speed = 1;
    private double _scoreStart;
    private double _beatSeconds;
    private int _beatsPerBar = 4;
    private TabBeatClock? _beatClock;
    private float _guitarGain;
    private float _clickGain;
    private int _backingRead;
    private PracticeLoop? _loop;
    private long _segmentEnd = long.MaxValue;
    private Action<double>? _seekBacking;

    public PracticeAudioMixer(ISampleProvider backing, float[] accent, float[] click)
    {
        _backing = backing;
        WaveFormat = backing.WaveFormat;
        _accent = accent;
        _click = click;
        _guitarInput = new ClipInput(WaveFormat);
        _guitar = new SoundTouchSampleProvider(_guitarInput);
        _mixer = new MixingSampleProvider([
            new MixInput(WaveFormat, ReadBacking),
            new MixInput(WaveFormat, ReadGuitar),
            new MixInput(WaveFormat, ReadClicks)
        ]);
    }

    public WaveFormat WaveFormat { get; }
    private int Channels => WaveFormat.Channels;
    private int SampleRate => WaveFormat.SampleRate;

    public static float[] ReadClip(byte[] wav, WaveFormat outputFormat)
    {
        using var stream = new MemoryStream(wav, writable: false);
        using var reader = new WaveFileReader(stream);
        ISampleProvider samples = reader.ToSampleProvider();
        if (samples.WaveFormat.SampleRate != outputFormat.SampleRate)
            samples = new WdlResamplingSampleProvider(samples, outputFormat.SampleRate);
        var sourceChannels = samples.WaveFormat.Channels;
        if (sourceChannels != outputFormat.Channels)
        {
            var weights = new float[sourceChannels, outputFormat.Channels];
            if (outputFormat.Channels == 1)
            {
                for (var channel = 0; channel < sourceChannels; channel++)
                    weights[channel, 0] = 1f / sourceChannels;
            }
            else
            {
                weights[0, 0] = 1;
                weights[Math.Min(1, sourceChannels - 1), 1] = 1;
            }
            samples = new ChannelMixerSampleProvider(samples, weights);
        }

        var frames = (int)Math.Ceiling(reader.TotalTime.TotalSeconds * outputFormat.SampleRate);
        var clip = new float[frames * outputFormat.Channels];
        var written = 0;
        while (written < clip.Length)
        {
            var count = samples.Read(clip.AsSpan(written, Math.Min(4096, frames - written / outputFormat.Channels) * outputFormat.Channels));
            if (count == 0)
                break;
            written += count;
        }
        if (written != clip.Length)
            Array.Resize(ref clip, written);
        return clip;
    }

    public void Reset(double sourceSeconds, double speed, PracticeLoop? loop, Action<double> seekBacking)
    {
        lock (_gate)
        {
            _speed = speed;
            _loop = loop;
            _seekBacking = seekBacking;
            ResetSegment(sourceSeconds, loop?.FirstEndFrame ?? long.MaxValue);
        }
    }

    private void ResetSegment(double sourceSeconds, long endFrame)
    {
        _seekBacking!(sourceSeconds);
        _origin = sourceSeconds;
        _framesWritten = 0;
        _segmentEnd = endFrame;
        ResetGuitar();
    }

    public void SetOverlays(float[]? guitar, double scoreStart, double beatSeconds, int beatsPerBar, TabBeatClock? beatClock = null)
    {
        lock (_gate)
        {
            var resetGuitar = !ReferenceEquals(_guitarInput.Samples, guitar) || _scoreStart != scoreStart;
            _guitarInput.Samples = guitar;
            _scoreStart = scoreStart;
            _beatSeconds = beatSeconds;
            _beatsPerBar = Math.Max(1, beatsPerBar);
            _beatClock = beatClock;
            if (resetGuitar)
                ResetGuitar();
        }
    }

    public void SetVolumes(double guitarGain, double clickGain)
    {
        lock (_gate)
        {
            _guitarGain = (float)guitarGain;
            _clickGain = (float)clickGain;
        }
    }

    private void ResetGuitar()
    {
        var relative = _origin + _framesWritten * _speed / SampleRate - _scoreStart;
        _guitarStartFrame = _framesWritten + (long)Math.Round(Math.Max(0, -relative) * SampleRate / _speed);
        var frames = Math.Clamp(Math.Round(relative * SampleRate), 0, (_guitarInput.Samples?.Length ?? 0) / Channels);
        _guitarInput.SampleIndex = (int)frames * Channels;
        _guitar.Clear();
        _guitar.Tempo = _speed;
    }

    public int Read(Span<float> buffer)
    {
        lock (_gate)
        {
            var written = 0;
            while (buffer.Length - written >= Channels)
            {
                if (_loop is { } loop && _framesWritten >= _segmentEnd)
                    ResetSegment(loop.StartSeconds, loop.CycleFrames);

                var frames = (int)Math.Min((buffer.Length - written) / Channels, _segmentEnd - _framesWritten);
                var block = buffer.Slice(written, frames * Channels);
                _mixer.Read(block);
                // A short final SoundTouch block can end before the exact loop frame.
                // Keep the loop boundary on the common clock and pad the remaining backing frames.
                var count = _loop.HasValue ? block.Length : _backingRead;
                for (var i = 0; i < count; i++)
                    block[i] = Math.Clamp(block[i], -1f, 1f);
                written += count;
                _framesWritten += count / Channels;
                if (count < block.Length)
                    break;
            }
            return written;
        }
    }

    private int ReadBacking(Span<float> buffer)
    {
        _backingRead = _backing.Read(buffer);
        buffer[_backingRead..].Clear();
        return buffer.Length;
    }

    private int ReadGuitar(Span<float> buffer)
    {
        buffer.Clear();
        if (_guitarInput.Samples is null)
            return buffer.Length;

        var delay = (int)Math.Clamp(_guitarStartFrame - _framesWritten, 0, buffer.Length / Channels) * Channels;
        if (delay < buffer.Length)
        {
            var audible = buffer[delay..];
            var read = _speed == 1 ? _guitarInput.Read(audible) : _guitar.Read(audible);
            for (var i = 0; i < read; i++)
                audible[i] *= _guitarGain;
        }
        return buffer.Length;
    }

    private int ReadClicks(Span<float> buffer)
    {
        buffer.Clear();
        if (_clickGain <= 0 || _beatSeconds <= 0)
            return buffer.Length;

        if (_beatClock is { } clock)
        {
            var framesPerMs = SampleRate / (_speed * 1000);
            var firstFrame = (_scoreStart - _origin) * SampleRate / _speed;
            var tailFrames = Math.Max(_accent.Length, _click.Length) / Channels;
            var beat = clock.At((_framesWritten - firstFrame - tailFrames - 1) / framesPerMs);
            var endFrame = _framesWritten + buffer.Length / Channels;
            while (true)
            {
                var start = (long)Math.Round(firstFrame + beat.StartMs * framesPerMs);
                if (start >= endFrame)
                    break;
                var next = (long)Math.Round(firstFrame + beat.EndMs * framesPerMs);
                MixClick(buffer, beat.Beat == 1, start, next, endFrame);
                beat = clock.At(beat.EndMs + 1e-6);
            }
            return buffer.Length;
        }

        var framesPerBeat = _beatSeconds * SampleRate / _speed;
        var firstBeat = (_scoreStart - _origin) * SampleRate / _speed;
        var blockEnd = _framesWritten + buffer.Length / Channels;
        var tail = Math.Min(framesPerBeat, Math.Max(_accent.Length, _click.Length) / Channels);
        var first = Math.Max(0, (long)Math.Ceiling((_framesWritten - tail - firstBeat - 0.5) / framesPerBeat));
        for (var beat = first; ; beat++)
        {
            var start = (long)Math.Round(firstBeat + beat * framesPerBeat);
            if (start >= blockEnd)
                break;

            var nextBeat = (long)Math.Round(firstBeat + (beat + 1) * framesPerBeat);
            MixClick(buffer, beat % _beatsPerBar == 0, start, nextBeat, blockEnd);
        }
        return buffer.Length;
    }

    private void MixClick(Span<float> buffer, bool accent, long start, long nextBeat, long blockEnd)
    {
        var clip = accent ? _accent : _click;
        var end = Math.Min(blockEnd, Math.Min(nextBeat, start + clip.Length / Channels));
        for (var frame = Math.Max(start, _framesWritten); frame < end; frame++)
        {
            var dst = (int)(frame - _framesWritten) * Channels;
            var src = (int)(frame - start) * Channels;
            for (var channel = 0; channel < Channels; channel++)
                buffer[dst + channel] = clip[src + channel] * _clickGain;
        }
    }

    private delegate int SampleRead(Span<float> buffer);

    private sealed class MixInput(WaveFormat format, SampleRead read) : ISampleProvider
    {
        public WaveFormat WaveFormat => format;
        public int Read(Span<float> buffer) => read(buffer);
    }

    private sealed class ClipInput(WaveFormat format) : ISampleProvider
    {
        public WaveFormat WaveFormat => format;
        public float[]? Samples { get; set; }
        public int SampleIndex { get; set; }

        public int Read(Span<float> buffer)
        {
            if (Samples is null)
                return 0;
            var count = Math.Min(buffer.Length, Samples.Length - SampleIndex);
            Samples.AsSpan(SampleIndex, count).CopyTo(buffer);
            SampleIndex += count;
            return count;
        }
    }
}
