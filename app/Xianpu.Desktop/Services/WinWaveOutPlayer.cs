using System.Buffers.Binary;
using System.IO;
using System.Runtime.InteropServices;
using NAudio;
using NAudio.Wave;

namespace Xianpu.Desktop.Services;

/// <summary>Plays generated PCM through WaveOut and falls back to WASAPI if the default output fails to open.</summary>
internal sealed class WinWaveOutPlayer : IDisposable
{
    private const int SampleRate = 44100;
    private const int BitsPerSample = 16;
    private const int Channels = 2;
    private const int BytesPerFrame = Channels * (BitsPerSample / 8);
    private const int StopTimeoutMs = 250;

    private readonly object _lock = new();
    private readonly Func<IWavePlayer> _createPrimary;
    private readonly Func<IWavePlayer> _createFallback;
    private PcmPlaybackSource _source = new();
    private IWavePlayer? _output;
    private Task<StoppedEventArgs>? _playbackEnded;
    private long? _startOutputBytes;
    private double _startOffsetMs;
    private bool _disposed;

    public WinWaveOutPlayer() : this(
        static () => new WaveOut { BufferMilliseconds = 20, NumberOfBuffers = 3 },
        static () => new WasapiPlayerBuilder().WithSharedMode().WithEventSync().WithLatency(40).Build())
    {
    }

    internal WinWaveOutPlayer(Func<IWavePlayer> createPrimary, Func<IWavePlayer> createFallback)
    {
        _createPrimary = createPrimary;
        _createFallback = createFallback;
    }

    public bool TryPlayWav(byte[] wav, bool loop = false, double gain = 1.0, double startOffsetMs = 0.0)
    {
        if (!TryExtractStereoPcm16(wav, out var pcm))
            return false;

        var startFrame = 0;
        if (!loop && startOffsetMs > 0.5)
        {
            var requestedFrame = Math.Round(startOffsetMs * SampleRate / 1000.0);
            if (requestedFrame >= pcm.Length / BytesPerFrame - 16)
                return true;
            startFrame = (int)requestedFrame;
        }

        var clampedGain = Math.Clamp(gain, 0.0, 1.5);
        if (Math.Abs(clampedGain - 1.0) > 0.001)
            ApplyPcm16GainInPlace(pcm, clampedGain);

        var clip = pcm.AsMemory(startFrame * BytesPerFrame);
        return Play(clip, loop ? pcm : null, startFrame * 1000.0 / SampleRate);
    }

    public bool TryPlayIntroThenLoopWav(byte[]? introWav, byte[] loopWav, double startClockOffsetMs = 0.0)
    {
        if (!TryExtractStereoPcm16(introWav, out var introPcm))
            return TryPlayWav(loopWav, loop: true);

        return TryExtractStereoPcm16(loopWav, out var loopPcm) &&
            Play(introPcm, loopPcm, Math.Max(0.0, startClockOffsetMs));
    }

    private bool Play(ReadOnlyMemory<byte> clip, byte[]? loop, double startOffsetMs)
    {
        lock (_lock)
        {
            if (_disposed)
                return true;

            StopPlayback();
            if (_output is { } active && TryStart(active, clip, loop, startOffsetMs))
                return true;

            return TryOpenAndStart(_createPrimary, clip, loop, startOffsetMs) ||
                TryOpenAndStart(_createFallback, clip, loop, startOffsetMs);
        }
    }

    private bool TryOpenAndStart(Func<IWavePlayer> createOutput, ReadOnlyMemory<byte> clip, byte[]? loop, double startOffsetMs)
    {
        try
        {
            var output = CreateOutput(createOutput);
            _output = output;
            output.Init(_source);
            return TryStart(output, clip, loop, startOffsetMs);
        }
        catch (Exception ex) when (IsOutputFailure(ex))
        {
            CloseOutput();
            return false;
        }
    }

    private bool TryStart(IWavePlayer output, ReadOnlyMemory<byte> clip, byte[]? loop, double startOffsetMs)
    {
        _source.Reset(clip, loop);
        _startOffsetMs = startOffsetMs;
        _startOutputBytes = GetOutputPosition(output);

        var ended = new TaskCompletionSource<StoppedEventArgs>(TaskCreationOptions.RunContinuationsAsynchronously);
        _playbackEnded = ended.Task;
        output.PlaybackStopped += OnPlaybackStopped;
        try
        {
            output.Play();
            return true;
        }
        catch (Exception ex) when (IsOutputFailure(ex))
        {
            output.PlaybackStopped -= OnPlaybackStopped;
            CloseOutput();
            return false;
        }

        void OnPlaybackStopped(object? sender, StoppedEventArgs args)
        {
            output.PlaybackStopped -= OnPlaybackStopped;
            ended.TrySetResult(args);
        }
    }

    private static bool IsOutputFailure(Exception exception) =>
        exception is MmException or COMException or InvalidOperationException or NotSupportedException;

    private static IWavePlayer CreateOutput(Func<IWavePlayer> createOutput)
    {
        // Stop waits for the audio worker to exit before the shared PCM source is reused.
        // Deliver that notification on the worker so the UI can safely stop or replace a clip.
        var context = SynchronizationContext.Current;
        try
        {
            SynchronizationContext.SetSynchronizationContext(null);
            return createOutput();
        }
        finally
        {
            SynchronizationContext.SetSynchronizationContext(context);
        }
    }

    public bool TryGetPlaybackPositionMs(out double positionMs)
    {
        positionMs = 0.0;
        lock (_lock)
        {
            if (_output is not { } output || _playbackEnded is not { } ended)
                return false;

            var clipDurationMs = _source.ClipLength * 1000.0 / _source.WaveFormat.AverageBytesPerSecond;
            if (ended.IsCompletedSuccessfully)
            {
                if (ended.Result.Exception is not null || _source.LoopLength > 0)
                    return false;

                // WASAPI resets its position at EOF. The finished clip still ends at its full duration.
                positionMs = _startOffsetMs + clipDurationMs;
                return true;
            }

            if (_startOutputBytes is not { } start || GetOutputPosition(output) is not { } position ||
                output.PlaybackState == PlaybackState.Stopped)
                return false;

            var elapsedMs = Math.Max(0L, position - start) * 1000.0 / output.OutputWaveFormat.AverageBytesPerSecond;
            if (_source.LoopLength == 0)
                elapsedMs = Math.Min(elapsedMs, clipDurationMs);
            positionMs = _startOffsetMs + elapsedMs;
            return true;
        }
    }

    private static long? GetOutputPosition(IWavePlayer output)
    {
        try { return (output as IWavePosition)?.GetPosition(); }
        catch (Exception ex) when (IsOutputFailure(ex)) { return null; }
    }

    public void Stop()
    {
        lock (_lock)
            StopPlayback();
    }

    private void StopPlayback()
    {
        if (_output is null || _playbackEnded is null)
            return;

        try
        {
            _output.Stop();
            if (!_playbackEnded.Wait(StopTimeoutMs) || _playbackEnded.Result.Exception is not null)
                CloseOutput();
        }
        catch (Exception ex) when (IsOutputFailure(ex))
        {
            CloseOutput();
        }
        finally
        {
            _playbackEnded = null;
            // A timed-out output is retired with its source. Its worker may still be unwinding.
            if (_output is not null)
                _source.Reset(ReadOnlyMemory<byte>.Empty, null);
        }
    }

    public void Dispose()
    {
        lock (_lock)
        {
            if (_disposed)
                return;
            _disposed = true;
            StopPlayback();
            CloseOutput();
        }
    }

    private void CloseOutput()
    {
        var output = _output;
        _output = null;
        _playbackEnded = null;
        _source = new PcmPlaybackSource();
        try { output?.Dispose(); }
        catch (Exception ex) when (IsOutputFailure(ex)) { }
    }

    internal sealed class PcmPlaybackSource : IWaveProvider
    {
        private ReadOnlyMemory<byte> _remaining;
        private byte[]? _loop;

        public WaveFormat WaveFormat { get; } = new(SampleRate, BitsPerSample, Channels);
        public int ClipLength { get; private set; }
        public int LoopLength => _loop?.Length ?? 0;

        public void Reset(ReadOnlyMemory<byte> clip, byte[]? loop)
        {
            ClipLength = clip.Length;
            _remaining = clip;
            _loop = loop;
        }

        public int Read(Span<byte> buffer)
        {
            var targetLength = buffer.Length - buffer.Length % BytesPerFrame;
            var written = 0;
            while (written < targetLength)
            {
                if (_remaining.IsEmpty)
                {
                    if (_loop is not { Length: > 0 })
                        break;
                    _remaining = _loop;
                }

                var count = Math.Min(_remaining.Length, targetLength - written);
                _remaining.Span[..count].CopyTo(buffer[written..]);
                _remaining = _remaining[count..];
                written += count;
            }

            return written;
        }
    }

    internal static void ApplyPcm16GainInPlace(byte[] pcm16, double gain)
    {
        if (gain <= 0.0001)
        {
            Array.Clear(pcm16);
            return;
        }

        for (var offset = 0; offset + sizeof(short) <= pcm16.Length; offset += sizeof(short))
        {
            var bytes = pcm16.AsSpan(offset, sizeof(short));
            var sample = BinaryPrimitives.ReadInt16LittleEndian(bytes);
            var scaled = Math.Clamp((int)Math.Round(sample * gain), short.MinValue, short.MaxValue);
            BinaryPrimitives.WriteInt16LittleEndian(bytes, (short)scaled);
        }
    }

    internal static bool TryExtractStereoPcm16(byte[]? wav, out byte[] stereoPcm)
    {
        stereoPcm = [];
        if (wav is null || wav.Length < 44)
            return false;

        try
        {
            using var stream = new MemoryStream(wav, writable: false);
            using var reader = new WaveFileReader(stream);
            var format = reader.WaveFormat;
            if (format.Encoding != WaveFormatEncoding.Pcm || format.BitsPerSample != BitsPerSample ||
                format.SampleRate != SampleRate || format.Channels is < 1 or > Channels ||
                format.BlockAlign != format.Channels * (BitsPerSample / 8))
                return false;

            var dataLength = Math.Min(reader.Length, stream.Length - stream.Position);
            var frames = (int)(dataLength / format.BlockAlign);
            if (frames == 0 || frames > int.MaxValue / BytesPerFrame)
                return false;

            var pcm = new byte[frames * format.BlockAlign];
            reader.ReadExactly(pcm);
            if (format.Channels == Channels)
            {
                stereoPcm = pcm;
                return true;
            }

            stereoPcm = new byte[frames * BytesPerFrame];
            for (var frame = 0; frame < frames; frame++)
            {
                var sample = pcm.AsSpan(frame * sizeof(short), sizeof(short));
                sample.CopyTo(stereoPcm.AsSpan(frame * BytesPerFrame));
                sample.CopyTo(stereoPcm.AsSpan(frame * BytesPerFrame + sizeof(short)));
            }
            return true;
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or FormatException or ArgumentException)
        {
            return false;
        }
    }
}
