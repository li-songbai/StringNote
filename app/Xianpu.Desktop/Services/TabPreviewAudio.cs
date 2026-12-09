using System.IO;
using System.Runtime.InteropServices;
using NAudio;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace Xianpu.Desktop.Services;

internal sealed class TabPreviewAudio : IDisposable
{
    private readonly IWavePlayer _output;
    private readonly PreviewSamples _samples;
    private readonly CancellationTokenSource _stop = new();
    private double _lastPositionMs;
    public Exception? Error { get; private set; }
    public bool IsPlaying => _output.PlaybackState == PlaybackState.Playing;
    public double PositionMs
    {
        get
        {
            if (_output is not IWavePosition pos)
                return _lastPositionMs;
            try
            {
                var format = pos.OutputWaveFormat ?? _samples.WaveFormat;
                _lastPositionMs = pos.GetPosition() * 1000.0 / Math.Max(1, format.AverageBytesPerSecond);
            }
            catch (Exception ex) when (IsOutputFailure(ex))
            {
                // Keep last known position if the audio device is transiently unavailable.
            }
            return _lastPositionMs;
        }
    }
    public float Volume { set => _samples.Volume = value; }

    public TabPreviewAudio(TabRenderedPlayback opening, Task<TabRenderedPlayback>? full, double volume)
    {
        _samples = new(opening, full, _stop.Token) { Volume = (float)volume };
        try
        {
            _output = CreateAndInitOutput(_samples);
            _output.PlaybackStopped += (_, e) => Error = e.Exception;
        }
        catch
        {
            _stop.Cancel();
            _samples.Dispose();
            _stop.Dispose();
            throw;
        }
    }

    private static IWavePlayer CreateAndInitOutput(ISampleProvider samples)
    {
        IWavePlayer primary = new WaveOut { BufferMilliseconds = 30, NumberOfBuffers = 3 };
        try
        {
            primary.Init(samples);
            return primary;
        }
        catch (Exception ex) when (IsOutputFailure(ex))
        {
            try { primary.Dispose(); } catch { }
            IWavePlayer fallback = new WasapiPlayerBuilder()
                .WithSharedMode()
                .WithEventSync()
                .WithLatency(40)
                .Build();
            try
            {
                fallback.Init(samples);
                return fallback;
            }
            catch
            {
                try { fallback.Dispose(); } catch { }
                throw;
            }
        }
    }

    private static bool IsOutputFailure(Exception exception) =>
        exception is MmException or COMException or InvalidOperationException or NotSupportedException;

    public void Play() => _output.Play();

    public void Dispose()
    {
        _stop.Cancel();
        try { _output.Dispose(); }
        catch (Exception ex) when (IsOutputFailure(ex)) { }
        finally
        {
            _samples.Dispose();
            _stop.Dispose();
        }
    }

    internal sealed class PreviewSamples : ISampleProvider, IDisposable
    {
        private readonly WaveFileReader _opening;
        private readonly ISampleProvider _openingSamples;
        private readonly Task<TabRenderedPlayback>? _fullTask;
        private readonly CancellationToken _stop;
        private readonly int _switchSample;
        private readonly int _fadeSamples;
        private readonly float[] _overlap;
        private WaveFileReader? _full;
        private ISampleProvider? _fullSamples;
        private int _position;
        public volatile float Volume = 1;
        public WaveFormat WaveFormat { get; }

        public PreviewSamples(TabRenderedPlayback opening, Task<TabRenderedPlayback>? full, CancellationToken stop)
        {
            _opening = Open(opening.WavBytes);
            _openingSamples = Stereo(_opening);
            WaveFormat = _openingSamples.WaveFormat;
            _fullTask = full;
            _stop = stop;
            _fadeSamples = Math.Max(2, WaveFormat.SampleRate / 50 * 2);
            _overlap = new float[_fadeSamples];
            _switchSample = full is null ? int.MaxValue : Math.Max(0,
                (int)Math.Round(opening.TotalDurationMs * WaveFormat.SampleRate / 1000.0) * 2 - _fadeSamples * 2);
        }

        public int Read(Span<float> buffer)
        {
            if (_stop.IsCancellationRequested)
                return 0;
            var written = 0;
            if (_position < _switchSample)
            {
                written = _openingSamples.Read(buffer[..Math.Min(buffer.Length, _switchSample - _position)]);
                _position += written;
            }
            if (_fullTask is not null && _position >= _switchSample && written < buffer.Length)
            {
                if (_fullSamples is null)
                {
                    TabRenderedPlayback complete;
                    try { complete = _fullTask.WaitAsync(_stop).GetAwaiter().GetResult(); }
                    catch (OperationCanceledException) when (_stop.IsCancellationRequested) { return 0; }
                    _full = Open(complete.WavBytes);
                    _full.Position = (long)(_position / 2) * _full.WaveFormat.BlockAlign;
                    _fullSamples = Stereo(_full);
                }

                var tail = buffer[written..];
                var count = _fullSamples.Read(tail);
                var blended = Math.Min(count, Math.Max(0, _switchSample + _fadeSamples - _position));
                if (blended > 0)
                {
                    var overlap = _overlap.AsSpan(0, blended);
                    overlap.Clear();
                    _openingSamples.Read(overlap);
                    for (var i = 0; i < blended; i++)
                    {
                        var mix = (double)((_position - _switchSample + i) / 2) / (_fadeSamples / 2);
                        tail[i] = (float)(overlap[i] * (1 - mix) + tail[i] * mix);
                    }
                }
                _position += count;
                written += count;
            }
            var gain = Volume;
            for (var i = 0; i < written; i++)
                buffer[i] *= gain;
            return written;
        }

        private static WaveFileReader Open(byte[] wav) => new(new MemoryStream(wav, writable: false));

        private static ISampleProvider Stereo(WaveFileReader wave)
        {
            var source = wave.ToSampleProvider();
            return source.WaveFormat.Channels == 1 ? new MonoToStereoSampleProvider(source) : source;
        }

        public void Dispose()
        {
            _opening.Dispose();
            _full?.Dispose();
        }
    }
}
