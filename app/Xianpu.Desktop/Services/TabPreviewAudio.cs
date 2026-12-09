using System.IO;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace Xianpu.Desktop.Services;

internal sealed class TabPreviewAudio : IDisposable
{
    private readonly WaveOut _output = new() { BufferMilliseconds = 30, NumberOfBuffers = 3 };
    private readonly PreviewSamples _samples;
    private readonly CancellationTokenSource _stop = new();
    public Exception? Error { get; private set; }
    public bool IsPlaying => _output.PlaybackState == PlaybackState.Playing;
    public double PositionMs => _output.GetPosition() * 1000.0 /
        (_output.OutputWaveFormat ?? _samples.WaveFormat).AverageBytesPerSecond;
    public float Volume { set => _samples.Volume = value; }

    public TabPreviewAudio(TabRenderedPlayback opening, Task<TabRenderedPlayback>? full, double volume)
    {
        _samples = new(opening, full, _stop.Token) { Volume = (float)volume };
        _output.PlaybackStopped += (_, e) => Error = e.Exception;
        try { _output.Init(_samples); }
        catch
        {
            Dispose();
            throw;
        }
    }

    public void Play() => _output.Play();

    public void Dispose()
    {
        _stop.Cancel();
        try { _output.Dispose(); }
        catch (NAudio.MmException) { }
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
