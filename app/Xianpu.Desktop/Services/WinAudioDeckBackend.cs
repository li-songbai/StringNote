using NAudio.Wave;
using SoundTouch;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Clean, zero-copy NAudio 3.x <see cref="ISampleProvider"/> wrapper around <see cref="SoundTouchProcessor"/>
/// for real-time streaming pitch-preserving time-stretch (0.50x–1.50x) and pitch-shifting (±12 semitones).
/// </summary>
public sealed class SoundTouchSampleProvider : ISampleProvider
{
    private readonly ISampleProvider _source;
    private readonly SoundTouchProcessor _processor;
    private readonly int _channels;
    private readonly float[] _readBuffer;
    private readonly object _procLock = new();
    private bool _sourceEnded;

    public SoundTouchSampleProvider(ISampleProvider source)
    {
        _source = source ?? throw new ArgumentNullException(nameof(source));
        _channels = Math.Max(1, source.WaveFormat.Channels);
        _processor = new SoundTouchProcessor
        {
            SampleRate = source.WaveFormat.SampleRate,
            Channels = _channels,
            Tempo = 1.0,
            PitchSemiTones = 0.0
        };
        // Optimize SoundTouch settings for full-mix music / guitar (smooth transients, low warble)
        _processor.SetSetting(SettingId.UseAntiAliasFilter, 1);
        _processor.SetSetting(SettingId.UseQuickSeek, 0);
        _readBuffer = new float[Math.Max(2048, _channels * 1024)];
    }

    public WaveFormat WaveFormat => _source.WaveFormat;

    public double Tempo
    {
        get { lock (_procLock) return _processor.Tempo; }
        set { lock (_procLock) _processor.Tempo = Math.Clamp(value, 0.5, 1.5); }
    }

    public double PitchSemiTones
    {
        get { lock (_procLock) return _processor.PitchSemiTones; }
        set { lock (_procLock) _processor.PitchSemiTones = Math.Clamp(value, -12.0, 12.0); }
    }

    public void Clear()
    {
        lock (_procLock)
        {
            _processor.Clear();
            _sourceEnded = false;
        }
    }

    public int Read(Span<float> buffer)
    {
        lock (_procLock)
        {
            var totalRead = 0;
            var count = buffer.Length;
            while (totalRead < count)
            {
                var remainingFrames = (count - totalRead) / _channels;
                if (remainingFrames <= 0)
                    break;

                var gotFrames = _processor.ReceiveSamples(buffer.Slice(totalRead, remainingFrames * _channels), remainingFrames);
                if (gotFrames > 0)
                {
                    totalRead += gotFrames * _channels;
                    continue;
                }

                if (_sourceEnded)
                    break;

                var srcRead = _source.Read(_readBuffer.AsSpan());
                if (srcRead <= 0)
                {
                    _sourceEnded = true;
                    _processor.Flush();
                }
                else
                {
                    _processor.PutSamples(_readBuffer.AsSpan(0, srcRead), srcRead / _channels);
                }
            }
            return totalRead;
        }
    }
}

/// <summary>
/// Industrial-grade Windows audio playback engine for the Real-Song Deck & Practice Backing Bar,
/// powered by NAudio 3.x + SoundTouch.Net real-time streaming DSP.
/// Features:
/// - Instant streaming tempo control (0.50x–1.50x) with zero pre-render wait and studio-grade transient clarity.
/// - Instant real-time pitch shifting (±12 semitones) without altering tempo.
/// - Silky-smooth live volume adjustment without restarting the audio stream.
/// - Exact native timeline + effective stretched duration/position readouts across any audio length.
/// </summary>
internal sealed class WinAudioDeckBackend : IDisposable
{
    private readonly System.Windows.Threading.Dispatcher? _dispatcher = System.Windows.Threading.Dispatcher.CurrentDispatcher;
    private readonly object _lock = new();

    private AudioFileReader? _reader;
    private SoundTouchSampleProvider? _soundTouch;
    private IWavePlayer? _output;
    private long _outputBytesPerSec;
    private double _anchorNativeSec;
    private long _anchorOutputBytes;

    private string _currentPath = "";
    private bool _mediaReady;
    private bool _isPlaying;
    private double _durationSec;
    private double _speedRatio = 1.0;
    private double _pitchSemitones;
    private double _volume = 0.92;
    private bool _disposed;

    public event Action<double>? MediaReady;
    public event Action? MediaEnded;
    public event Action<string>? MediaError;

    public bool HasMedia => !string.IsNullOrEmpty(_currentPath);
    public bool IsPlaying => _isPlaying;
    public bool IsPlayingOrPending => _isPlaying;
    public double DurationSeconds => _durationSec;
    public double EffectiveDurationSeconds => _durationSec / Math.Clamp(_speedRatio, 0.5, 1.5);
    public double EffectivePositionSeconds => PositionSeconds / Math.Clamp(_speedRatio, 0.5, 1.5);

    public double Volume
    {
        get => _volume;
        set
        {
            _volume = Math.Clamp(value, 0.0, 1.0);
            lock (_lock)
            {
                if (_reader is not null)
                    _reader.Volume = (float)_volume;
            }
        }
    }

    public double SpeedRatio
    {
        get => _speedRatio;
        set
        {
            var next = Math.Clamp(value, 0.5, 1.5);
            if (Math.Abs(_speedRatio - next) < 0.002) return;
            lock (_lock)
            {
                if (_mediaReady)
                {
                    _anchorNativeSec = GetHardwareNativePositionLocked();
                    _anchorOutputBytes = GetHardwarePlayedBytesLocked();
                }
                _speedRatio = next;
                if (_soundTouch is not null)
                    _soundTouch.Tempo = _speedRatio;
            }
        }
    }

    public double PitchSemitones
    {
        get => _pitchSemitones;
        set
        {
            var next = Math.Clamp(value, -12.0, 12.0);
            if (Math.Abs(_pitchSemitones - next) < 0.01) return;
            _pitchSemitones = next;
            lock (_lock)
            {
                if (_soundTouch is not null)
                    _soundTouch.PitchSemiTones = _pitchSemitones;
            }
        }
    }

    public double PositionSeconds
    {
        get
        {
            lock (_lock)
            {
                if (!_mediaReady || _reader is null) return 0;
                return GetHardwareNativePositionLocked();
            }
        }
    }

    private long GetHardwarePlayedBytesLocked()
    {
        if (_output is IWavePosition wp)
        {
            try { return wp.GetPosition(); } catch { }
        }
        return _anchorOutputBytes;
    }

    private double GetHardwareNativePositionLocked()
    {
        if (_outputBytesPerSec > 0 && _output is IWavePosition)
        {
            var deltaBytes = Math.Max(0L, GetHardwarePlayedBytesLocked() - _anchorOutputBytes);
            var playedOutSec = deltaBytes / (double)_outputBytesPerSec;
            return Math.Clamp(_anchorNativeSec + playedOutSec * _speedRatio, 0.0, _durationSec);
        }
        return _reader is not null ? Math.Clamp(_reader.CurrentTime.TotalSeconds, 0.0, _durationSec) : 0.0;
    }

    public void Open(string filePath, double initialSpeed = 1.0, double? initialSeekSec = null, bool autoPlay = false)
    {
        if (_disposed) return;
        CloseCurrent();

        _currentPath = System.IO.Path.GetFullPath(filePath);
        _speedRatio = Math.Clamp(initialSpeed, 0.5, 1.5);

        try
        {
            var reader = new AudioFileReader(_currentPath)
            {
                Volume = (float)_volume
            };

            var soundTouch = new SoundTouchSampleProvider(reader)
            {
                Tempo = _speedRatio,
                PitchSemiTones = _pitchSemitones
            };

            IWavePlayer output = new WaveOut { NumberOfBuffers = 3 };
            output.PlaybackStopped += OnOutputPlaybackStopped;
            output.Init(soundTouch);

            lock (_lock)
            {
                _reader = reader;
                _soundTouch = soundTouch;
                _output = output;
                _outputBytesPerSec = output is IWavePosition wp && wp.OutputWaveFormat?.AverageBytesPerSecond > 0
                    ? wp.OutputWaveFormat.AverageBytesPerSecond
                    : Math.Max(1L, reader.WaveFormat.AverageBytesPerSecond);
                _durationSec = Math.Max(0.0, reader.TotalTime.TotalSeconds);
                var startSec = (initialSeekSec.HasValue && initialSeekSec.Value > 0 && _durationSec > 0)
                    ? Math.Clamp(initialSeekSec.Value, 0.0, _durationSec)
                    : 0.0;
                if (startSec > 0)
                    reader.CurrentTime = TimeSpan.FromSeconds(startSec);
                _anchorNativeSec = startSec;
                _anchorOutputBytes = GetHardwarePlayedBytesLocked();
                _mediaReady = true;
            }

            if (autoPlay)
                Play();

            MediaReady?.Invoke(_durationSec);
        }
        catch (Exception ex)
        {
            var ext = System.IO.Path.GetExtension(_currentPath);
            CloseCurrent();
            MediaError?.Invoke($"无法解码该音频文件（{ext}，原因：{ex.Message}）。请确认文件是标准 MP3/WAV/M4A/FLAC，而非加密缓存文件。");
        }
    }

    public void Play()
    {
        if (_disposed || !_mediaReady) return;
        lock (_lock)
        {
            if (_reader is null || _output is null) return;
            if (_durationSec > 0.5 && GetHardwareNativePositionLocked() >= _durationSec - 0.35)
            {
                _reader.CurrentTime = TimeSpan.Zero;
                _soundTouch?.Clear();
                _anchorNativeSec = 0.0;
                _anchorOutputBytes = GetHardwarePlayedBytesLocked();
            }
            else
            {
                _anchorNativeSec = GetHardwareNativePositionLocked();
                _anchorOutputBytes = GetHardwarePlayedBytesLocked();
            }
            _reader.Volume = (float)_volume;
            if (_soundTouch is not null)
            {
                _soundTouch.Tempo = _speedRatio;
                _soundTouch.PitchSemiTones = _pitchSemitones;
            }
            _output.Play();
            _isPlaying = true;
        }
    }

    public void Pause()
    {
        lock (_lock)
        {
            if (!_isPlaying) return;
            _anchorNativeSec = GetHardwareNativePositionLocked();
            _anchorOutputBytes = GetHardwarePlayedBytesLocked();
            _isPlaying = false;
            try { _output?.Pause(); } catch { }
        }
    }

    public void Seek(double seconds)
    {
        lock (_lock)
        {
            if (!_mediaReady || _reader is null) return;
            var clamped = _durationSec > 0 ? Math.Clamp(seconds, 0.0, _durationSec) : Math.Max(0.0, seconds);
            _reader.CurrentTime = TimeSpan.FromSeconds(clamped);
            _soundTouch?.Clear();
            _anchorNativeSec = clamped;
            _anchorOutputBytes = GetHardwarePlayedBytesLocked();
        }
    }

    /// <summary>
    /// Called periodically by the UI timer to detect track end cleanly.
    /// </summary>
    public void PollTick()
    {
        if (_disposed || !_mediaReady) return;
        var ended = false;
        lock (_lock)
        {
            if (_isPlaying && _reader is not null && _durationSec > 0.1 &&
                (GetHardwareNativePositionLocked() >= _durationSec - 0.05 || _output?.PlaybackState == PlaybackState.Stopped))
            {
                _isPlaying = false;
                try { _output?.Pause(); } catch { }
                ended = true;
            }
        }
        if (ended)
            MediaEnded?.Invoke();
    }

    private void OnOutputPlaybackStopped(object? sender, StoppedEventArgs e)
    {
        if (_disposed) return;
        var shouldRaiseEnd = false;
        lock (_lock)
        {
            if (_isPlaying && _reader is not null && _durationSec > 0.1 &&
                _reader.CurrentTime.TotalSeconds >= _durationSec - 0.25)
            {
                _isPlaying = false;
                shouldRaiseEnd = true;
            }
        }
        if (shouldRaiseEnd)
        {
            if (_dispatcher is not null)
                _dispatcher.BeginInvoke(new Action(() => MediaEnded?.Invoke()));
            else
                MediaEnded?.Invoke();
        }
    }

    public void Close() => CloseCurrent();

    private void CloseCurrent()
    {
        IWavePlayer? oldOutput;
        AudioFileReader? oldReader;
        lock (_lock)
        {
            _isPlaying = false;
            _mediaReady = false;
            _durationSec = 0;
            _currentPath = "";
            oldOutput = _output;
            oldReader = _reader;
            _output = null;
            _soundTouch = null;
            _reader = null;
        }

        if (oldOutput is not null)
        {
            try
            {
                oldOutput.PlaybackStopped -= OnOutputPlaybackStopped;
                oldOutput.Stop();
                oldOutput.Dispose();
            }
            catch { }
        }
        if (oldReader is not null)
        {
            try { oldReader.Dispose(); } catch { }
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        CloseCurrent();
    }
}
