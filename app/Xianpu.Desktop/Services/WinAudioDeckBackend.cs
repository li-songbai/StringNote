using System.Runtime.InteropServices;
using NAudio;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;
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

/// <summary>Streaming file playback and output-device position for the real-song deck and practice mode.</summary>
internal sealed class WinAudioDeckBackend : IDisposable
{
    // Transport commands are issued by the owning view on its UI thread.
    private readonly System.Windows.Threading.Dispatcher _dispatcher = System.Windows.Threading.Dispatcher.CurrentDispatcher;
    private AudioFileReader? _reader;
    private SoundTouchSampleProvider? _soundTouch;
    private VolumeSampleProvider? _backingGain;
    private ISampleProvider? _pipeline;
    private PracticeAudioMixer? _practiceMixer;
    private IWavePlayer? _output;
    private double _anchorNativeSec;
    private long _anchorOutputBytes;
    private bool _outputUsed;
    private (double Start, double End)? _loopRange;
    private PracticeLoop? _loop;
    private double _speedRatio = 1.0;
    private double _pitchSemitones;
    private double _volume = 0.92;
    private bool _disposed;

    public event Action<double>? MediaReady;
    public event Action? MediaEnded;
    public event Action<string>? MediaError;

    public bool MixPracticeOverlays { get; init; }
    public WaveFormat? PracticeMixFormat => _practiceMixer?.WaveFormat;
    public bool HasMedia => _reader is not null;
    public bool IsPlaying { get; private set; }
    public bool IsPlayingOrPending => IsPlaying;
    public double DurationSeconds { get; private set; }
    public double EffectiveDurationSeconds => DurationSeconds / _speedRatio;
    public double EffectivePositionSeconds => PositionSeconds / _speedRatio;

    public double Volume
    {
        get => _volume;
        set
        {
            _volume = Math.Clamp(value, 0, 1);
            if (_backingGain is not null)
                _backingGain.Volume = (float)_volume;
        }
    }

    public double SpeedRatio
    {
        get => _speedRatio;
        set
        {
            var next = Math.Clamp(value, 0.5, 1.5);
            if (next == _speedRatio)
                return;
            var position = PositionSeconds;
            _speedRatio = next;
            Seek(position);
        }
    }

    public double PitchSemitones
    {
        get => _pitchSemitones;
        set
        {
            var next = Math.Clamp(value, -12, 12);
            if (next == _pitchSemitones)
                return;
            _pitchSemitones = next;
            Seek(PositionSeconds);
        }
    }

    public double PositionSeconds
    {
        get
        {
            if (_output is null || _pipeline is null)
                return 0;
            var playedBytes = Math.Max(0, GetPlayedBytes() - _anchorOutputBytes);
            var outputFormat = (_output as IWavePosition)?.OutputWaveFormat ?? _pipeline.WaveFormat;
            var frames = playedBytes / outputFormat.BlockAlign;
            var secondsPerFrame = _speedRatio / outputFormat.SampleRate;
            var position = _loop?.GetSourcePosition(frames, _anchorNativeSec, secondsPerFrame)
                ?? _anchorNativeSec + frames * secondsPerFrame;
            return Math.Clamp(position, 0, DurationSeconds);
        }
    }

    public void SetPracticeOverlays(float[]? guitar, double scoreStart, double beatSeconds, int beatsPerBar, TabBeatClock? beatClock) =>
        _practiceMixer?.SetOverlays(guitar, scoreStart, beatSeconds, beatsPerBar, beatClock);

    public void SetPracticeVolumes(double guitar, double metronome) =>
        _practiceMixer?.SetVolumes(guitar, metronome);

    public void SetPracticeLoop(double? startSeconds, double? endSeconds, bool jumpToStart = false)
    {
        if (_practiceMixer is null)
            return;

        var end = Math.Min(endSeconds ?? 0, DurationSeconds);
        (double Start, double End)? range = startSeconds is double start && start >= 0 && end > start + 0.05
            ? (start, end) : null;
        if (_loopRange == range && !jumpToStart)
            return;

        var position = jumpToStart && range.HasValue ? range.Value.Start : PositionSeconds;
        _loopRange = range;
        Seek(position);
    }

    private long GetPlayedBytes()
    {
        try { return (_output as IWavePosition)?.GetPosition() ?? 0; }
        catch (Exception ex) when (IsOutputFailure(ex)) { return _anchorOutputBytes; }
    }

    private static bool IsOutputFailure(Exception exception) =>
        exception is MmException or COMException or InvalidOperationException or NotSupportedException;

    public void Open(string filePath, double initialSpeed = 1.0, double? initialSeekSec = null, bool autoPlay = false)
    {
        if (_disposed)
            return;
        Close();
        _speedRatio = Math.Clamp(initialSpeed, 0.5, 1.5);

        try
        {
            _reader = new AudioFileReader(filePath);
            _soundTouch = new SoundTouchSampleProvider(_reader);
            _backingGain = new VolumeSampleProvider(_soundTouch) { Volume = (float)_volume };
            if (MixPracticeOverlays)
            {
                var format = _backingGain.WaveFormat;
                var accent = PracticeAudioMixer.ReadClip(MetronomeService.BuildWoodblockWav(1320, 180, 0.92), format);
                var click = PracticeAudioMixer.ReadClip(MetronomeService.BuildWoodblockWav(920, 180, 0.74), format);
                _practiceMixer = new PracticeAudioMixer(_backingGain, accent, click);
            }
            _pipeline = _practiceMixer is not null ? _practiceMixer : _backingGain;

            OpenOutput();
            DurationSeconds = _reader.TotalTime.TotalSeconds;
            Reposition(Math.Clamp(initialSeekSec ?? 0, 0, DurationSeconds));
            if (autoPlay)
                StartOutput();
        }
        catch (Exception ex)
        {
            Close();
            MediaError?.Invoke($"无法打开音频文件：{ex.Message}");
            return;
        }
        MediaReady?.Invoke(DurationSeconds);
    }

    public void Play()
    {
        if (_output is null || IsPlaying)
            return;
        try
        {
            if (PositionSeconds >= DurationSeconds || (_outputUsed && _output.PlaybackState == PlaybackState.Stopped))
                Reposition(0);
            StartOutput();
        }
        catch (Exception ex)
        {
            FailOutput(ex);
        }
    }

    private void StartOutput()
    {
        _output!.Play();
        _outputUsed = true;
        IsPlaying = true;
    }

    private void OpenOutput()
    {
        _anchorOutputBytes = 0;
        _output = CreateAndInitOutput();
        _output.PlaybackStopped += OnOutputPlaybackStopped;
        _outputUsed = false;
    }

    private IWavePlayer CreateAndInitOutput()
    {
        IWavePlayer primary = new WaveOut { NumberOfBuffers = 3, BufferMilliseconds = MixPracticeOverlays ? 30 : 100 };
        try
        {
            primary.Init(_pipeline!);
            return primary;
        }
        catch (Exception ex) when (IsOutputFailure(ex))
        {
            try { primary.Dispose(); } catch { }
            IWavePlayer fallback = new WasapiPlayerBuilder()
                .WithSharedMode()
                .WithEventSync()
                .WithLatency(MixPracticeOverlays ? 30 : 60)
                .Build();
            try
            {
                fallback.Init(_pipeline!);
                return fallback;
            }
            catch
            {
                try { fallback.Dispose(); } catch { }
                throw;
            }
        }
    }

    private void CloseOutput()
    {
        var output = _output;
        _output = null;
        if (output is not null)
        {
            output.PlaybackStopped -= OnOutputPlaybackStopped;
            output.Dispose();
        }
    }

    public void Pause()
    {
        if (!IsPlaying)
            return;
        try
        {
            var position = PositionSeconds;
            _output?.Pause();
            IsPlaying = false;
            if (_practiceMixer is not null)
                Reposition(position);
        }
        catch (Exception ex)
        {
            FailOutput(ex);
        }
    }

    public void Seek(double seconds)
    {
        if (_output is null)
            return;
        try
        {
            Reposition(Math.Clamp(seconds, 0, DurationSeconds));
        }
        catch (Exception ex)
        {
            FailOutput(ex);
        }
    }

    private void Reposition(double position)
    {
        var resume = IsPlaying;
        if (_outputUsed)
        {
            // Discard queued samples and wait for the old writer before changing the source position.
            CloseOutput();
            OpenOutput();
        }

        _loop = null;
        if (_loopRange is { } range && _practiceMixer is not null)
        {
            if (position >= range.End)
                position = range.Start;
            var framesPerSourceSecond = _practiceMixer.WaveFormat.SampleRate / _speedRatio;
            var firstEnd = Math.Max(1L, (long)Math.Round((range.End - position) * framesPerSourceSecond));
            var cycle = Math.Max(1L, (long)Math.Round((range.End - range.Start) * framesPerSourceSecond));
            _loop = new PracticeLoop(range.Start, firstEnd, cycle);
        }

        var reader = _reader!;
        var soundTouch = _soundTouch!;
        var speed = _speedRatio;
        var pitch = _pitchSemitones;
        void ResetBacking(double seconds)
        {
            reader.CurrentTime = TimeSpan.FromSeconds(seconds);
            soundTouch.Clear();
            soundTouch.Tempo = speed;
            soundTouch.PitchSemiTones = pitch;
        }

        if (_practiceMixer is not null)
            _practiceMixer.Reset(position, _speedRatio, _loop, ResetBacking);
        else
            ResetBacking(position);

        _anchorNativeSec = position;
        _anchorOutputBytes = GetPlayedBytes();
        if (resume)
            StartOutput();
    }

    private void OnOutputPlaybackStopped(object? sender, StoppedEventArgs e)
    {
        // A queued notification from Stop during a seek must not end the restarted stream.
        _dispatcher.BeginInvoke(new Action(() =>
        {
            if (ReferenceEquals(sender, _output) && IsPlaying && _output?.PlaybackState == PlaybackState.Stopped)
                CompletePlayback(e.Exception);
        }));
    }

    private void CompletePlayback(Exception? error)
    {
        if (error is not null)
        {
            FailOutput(error);
            return;
        }
        IsPlaying = false;
        _anchorNativeSec = DurationSeconds;
        _anchorOutputBytes = GetPlayedBytes();
        MediaEnded?.Invoke();
    }

    private void FailOutput(Exception error)
    {
        Close();
        MediaError?.Invoke($"音频输出失败：{error.Message}");
    }

    public void Close()
    {
        IsPlaying = false;
        DurationSeconds = 0;
        var reader = _reader;
        try { CloseOutput(); } catch (Exception ex) when (IsOutputFailure(ex)) { }
        _reader = null;
        _outputUsed = false;
        _loopRange = null;
        _loop = null;
        _soundTouch = null;
        _backingGain = null;
        _pipeline = null;
        _practiceMixer = null;

        reader?.Dispose();
    }

    public void Dispose()
    {
        if (_disposed)
            return;
        _disposed = true;
        Close();
    }
}
