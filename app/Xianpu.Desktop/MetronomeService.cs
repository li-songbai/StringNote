using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Threading;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop;

internal sealed class MetronomeService : IDisposable
{
    private const int SampleRate = 44100;
    private const uint SndSync = 0x0000;
    private const uint SndAsync = 0x0001;
    private const uint SndNoDefault = 0x0002;
    private const uint SndMemory = 0x0004;

    [DllImport("winmm.dll", SetLastError = false)]
    private static extern bool PlaySound(IntPtr pszSound, IntPtr hmod, uint fdwSound);

    private readonly WinWaveOutPlayer _waveOut = new();
    private byte[] _accentClickWav = [];
    private byte[] _normalClickWav = [];
    private GCHandle _accentHandle;
    private GCHandle _normalHandle;
    private IntPtr _accentPtr;
    private IntPtr _normalPtr;
    private readonly DispatcherTimer _timer;
    private readonly DispatcherTimer _volumeRestartDebounceTimer;
    private readonly Stopwatch _clock = new();

    public static double DefaultVolume { get; set; } = 0.85;

    private int _bpm = 80;
    private int _beatsPerBar = 4;
    private double _volume = DefaultVolume;
    private int _currentBeat;
    private int _lastReportedTotalBeat = -1;
    private double _nextFallbackBeatMs;
    private bool _running;
    private bool _externalSync;
    private bool _usingHardwareLoop;
    private bool _disposed;

    public event Action<int, int>? BeatTick;

    public bool IsRunning => _running;

    public double Volume
    {
        get => _volume;
        set
        {
            var clamped = Math.Clamp(value, 0.0, 1.0);
            if (Math.Abs(_volume - clamped) < 0.001) return;
            _volume = clamped;
            DefaultVolume = clamped;
            RebuildSingleClickBuffers();
            if (_running && !_externalSync)
            {
                _volumeRestartDebounceTimer.Stop();
                _volumeRestartDebounceTimer.Start();
            }
        }
    }

    public int Bpm
    {
        get => _bpm;
        set
        {
            var clamped = Math.Clamp(value, 30, 240);
            if (_bpm == clamped) return;
            _bpm = clamped;
            if (_running && !_externalSync)
                StartStandaloneHardwareLoop();
        }
    }

    public int BeatsPerBar
    {
        get => _beatsPerBar;
        set
        {
            var clamped = value is 2 or 3 or 4 or 6 ? value : 4;
            if (_beatsPerBar == clamped) return;
            _beatsPerBar = clamped;
            if (_currentBeat > _beatsPerBar)
                _currentBeat = 0;
            if (_running && !_externalSync)
                StartStandaloneHardwareLoop();
        }
    }

    private double BeatIntervalMs => 60000.0 / _bpm;

    public MetronomeService()
    {
        RebuildSingleClickBuffers();

        _timer = new DispatcherTimer(DispatcherPriority.Render)
        {
            Interval = TimeSpan.FromMilliseconds(16)
        };
        _timer.Tick += OnTimerTick;

        _volumeRestartDebounceTimer = new DispatcherTimer
        {
            Interval = TimeSpan.FromMilliseconds(90)
        };
        _volumeRestartDebounceTimer.Tick += (_, _) =>
        {
            _volumeRestartDebounceTimer.Stop();
            if (_running && !_externalSync && !_disposed)
                StartStandaloneHardwareLoop();
        };
    }

    private void RebuildSingleClickBuffers()
    {
        _accentPtr = IntPtr.Zero;
        _normalPtr = IntPtr.Zero;
        if (_accentHandle.IsAllocated) _accentHandle.Free();
        if (_normalHandle.IsAllocated) _normalHandle.Free();

        // 180ms full-tail woodblock clicks so Windows WASAPI / Bluetooth / USB DAC endpoints never swallow short bursts
        _accentClickWav = BuildWoodblockWav(frequencyHz: 1320.0, totalDurationMs: 180, amplitude: 0.92 * _volume);
        _normalClickWav = BuildWoodblockWav(frequencyHz: 920.0, totalDurationMs: 180, amplitude: 0.74 * _volume);
        _accentHandle = GCHandle.Alloc(_accentClickWav, GCHandleType.Pinned);
        _normalHandle = GCHandle.Alloc(_normalClickWav, GCHandleType.Pinned);
        _accentPtr = _accentHandle.AddrOfPinnedObject();
        _normalPtr = _normalHandle.AddrOfPinnedObject();
    }

    public void Start(int bpm, int beatsPerBar = 4, bool externalSync = false)
    {
        if (_disposed) return;
        _bpm = Math.Clamp(bpm <= 0 ? 80 : bpm, 30, 240);
        _beatsPerBar = beatsPerBar is 2 or 3 or 4 or 6 ? beatsPerBar : 4;
        _currentBeat = 0;
        _lastReportedTotalBeat = -1;
        _running = true;
        _externalSync = externalSync;
        if (_externalSync)
        {
            _usingHardwareLoop = false;
            _timer.Stop();
            _clock.Stop();
            _waveOut.Stop();
            return;
        }

        StartStandaloneHardwareLoop();
    }

    public void SetExternalSyncMode(bool enabled)
    {
        if (_disposed || _externalSync == enabled) return;
        _externalSync = enabled;
        if (!_running) return;

        if (_externalSync)
        {
            _usingHardwareLoop = false;
            _timer.Stop();
            _clock.Stop();
            _waveOut.Stop();
        }
        else
        {
            StartStandaloneHardwareLoop();
        }
    }

    public void TriggerSyncedBeat(int beatInBar, int beatsPerBar, int bpm, bool playClick = true)
    {
        if (_disposed || !_running) return;
        _bpm = Math.Clamp(bpm <= 0 ? _bpm : bpm, 30, 240);
        _beatsPerBar = beatsPerBar is 2 or 3 or 4 or 6 ? beatsPerBar : Math.Max(1, beatsPerBar);
        _currentBeat = Math.Clamp(beatInBar, 1, _beatsPerBar);
        if (playClick)
            PlaySingleClickSound(_currentBeat == 1);
        BeatTick?.Invoke(_currentBeat, _beatsPerBar);
    }

    public void Stop()
    {
        _externalSync = false;
        _usingHardwareLoop = false;
        if (!_running) return;
        _running = false;
        _timer.Stop();
        _volumeRestartDebounceTimer.Stop();
        _clock.Stop();
        _currentBeat = 0;
        _lastReportedTotalBeat = -1;
        _waveOut.Stop();
    }

    private void StartStandaloneHardwareLoop()
    {
        _timer.Stop();
        _lastReportedTotalBeat = -1;
        _currentBeat = 0;

        // Synthesize a continuous sample-accurate 1-bar stereo PCM loop so audio hardware never sleeps between slow beats (e.g., 30-45 BPM)
        var barLoopWav = BuildBarLoopWav(_bpm, _beatsPerBar, _volume);
        _usingHardwareLoop = _waveOut.TryPlayWav(barLoopWav, loop: true);
        _clock.Restart();

        if (_usingHardwareLoop)
        {
            _lastReportedTotalBeat = 0;
            _currentBeat = 1;
            BeatTick?.Invoke(1, _beatsPerBar);
            _timer.Start();
        }
        else
        {
            // Fallback timer-driven click if waveOut is unavailable
            _nextFallbackBeatMs = 0;
            TriggerFallbackBeat();
            _nextFallbackBeatMs = BeatIntervalMs;
            _timer.Start();
        }
    }

    private void OnTimerTick(object? sender, EventArgs e)
    {
        if (!_running || _externalSync || _disposed) return;

        if (_usingHardwareLoop)
        {
            var elapsedMs = _waveOut.TryGetPlaybackPositionMs(out var audioMs)
                ? audioMs
                : _clock.Elapsed.TotalMilliseconds;
            var totalBeat = (int)Math.Floor((elapsedMs + 8.0) / Math.Max(50.0, BeatIntervalMs));
            if (totalBeat >= 0 && totalBeat != _lastReportedTotalBeat)
            {
                _lastReportedTotalBeat = totalBeat;
                _currentBeat = (totalBeat % _beatsPerBar) + 1;
                BeatTick?.Invoke(_currentBeat, _beatsPerBar);
            }
            return;
        }

        var elapsed = _clock.Elapsed.TotalMilliseconds;
        if (elapsed + 2.0 < _nextFallbackBeatMs)
            return;

        TriggerFallbackBeat();

        var interval = BeatIntervalMs;
        _nextFallbackBeatMs += interval;
        if (_nextFallbackBeatMs < elapsed)
            _nextFallbackBeatMs = elapsed + interval;
    }

    private void TriggerFallbackBeat()
    {
        if (_disposed) return;
        _currentBeat = (_currentBeat % _beatsPerBar) + 1;
        PlaySingleClickSound(_currentBeat == 1);
        BeatTick?.Invoke(_currentBeat, _beatsPerBar);
    }

    private void PlaySingleClickSound(bool isAccent)
    {
        if (_volume <= 0.001) return;
        var wav = isAccent ? _accentClickWav : _normalClickWav;
        if (_waveOut.TryPlayWav(wav, loop: false))
            return;

        var wavPtr = isAccent ? _accentPtr : _normalPtr;
        if (wavPtr != IntPtr.Zero)
        {
            try
            {
                PlaySound(wavPtr, IntPtr.Zero, SndMemory | SndAsync | SndNoDefault);
            }
            catch
            {
                // Ignore audio device errors so practice mode never crashes
            }
        }
    }

    internal static byte[] BuildBarLoopWav(int bpm, int beatsPerBar, double volume = 1.0)
    {
        var clampedBpm = Math.Clamp(bpm <= 0 ? 80 : bpm, 30, 240);
        var clampedBeats = beatsPerBar is 2 or 3 or 4 or 6 ? beatsPerBar : 4;
        var clampedVol = Math.Clamp(volume, 0.0, 1.0);
        var samplesPerBeat = Math.Max(4410, (int)Math.Round(SampleRate * (60.0 / clampedBpm)));
        var totalSamples = samplesPerBeat * clampedBeats;
        var pcm = new double[totalSamples];

        if (clampedVol > 0.001)
        {
            for (var beat = 0; beat < clampedBeats; beat++)
            {
                var isDownbeat = beat == 0;
                var startSample = beat * samplesPerBeat;
                MixWoodblockClick(
                    pcm,
                    startSample,
                    frequencyHz: isDownbeat ? 1320.0 : 920.0,
                    amplitude: (isDownbeat ? 0.92 : 0.72) * clampedVol);
            }
        }

        return EncodeStereoWavFromMono(pcm);
    }

    internal static byte[] BuildWoodblockWav(double frequencyHz, int totalDurationMs, double amplitude)
    {
        var totalSamples = Math.Max(1024, (int)Math.Round(SampleRate * (Math.Clamp(totalDurationMs, 60, 1000) / 1000.0)));
        var pcm = new double[totalSamples];
        MixWoodblockClick(pcm, 0, frequencyHz, amplitude);
        return EncodeStereoWavFromMono(pcm);
    }

    private static void MixWoodblockClick(double[] buffer, int startSample, double frequencyHz, double amplitude)
    {
        // Crisp 48ms studio woodblock resonance with snappy 2.5ms mallet transient
        var clickSamples = Math.Min(buffer.Length - startSample, (int)(SampleRate * 0.048));
        if (clickSamples <= 0) return;

        for (var i = 0; i < clickSamples; i++)
        {
            var t = i / (double)SampleRate;
            var attack = i < 24 ? i / 24.0 : 1.0;
            var bodyEnv = Math.Exp(-t * 92.0);
            var transientEnv = Math.Exp(-t * 420.0);
            var body = Math.Sin(2.0 * Math.PI * frequencyHz * t) * 0.72
                       + Math.Sin(2.0 * Math.PI * frequencyHz * 2.38 * t) * 0.28;
            var mallet = Math.Sin(2.0 * Math.PI * frequencyHz * 3.85 * t) * 0.35 * transientEnv;
            var val = (body * bodyEnv + mallet) * attack * amplitude;
            buffer[startSample + i] = Math.Clamp(buffer[startSample + i] + val, -1.0, 1.0);
        }
    }

    private static byte[] EncodeStereoWavFromMono(double[] monoSamples)
    {
        const short bitsPerSample = 16;
        const short channels = 2;
        var dataSize = monoSamples.Length * channels * (bitsPerSample / 8);

        using var ms = new MemoryStream(44 + dataSize);
        using var writer = new BinaryWriter(ms);

        writer.Write("RIFF"u8);
        writer.Write(36 + dataSize);
        writer.Write("WAVE"u8);
        writer.Write("fmt "u8);
        writer.Write(16);
        writer.Write((short)1); // PCM
        writer.Write(channels);
        writer.Write(SampleRate);
        writer.Write(SampleRate * channels * (bitsPerSample / 8));
        writer.Write((short)(channels * (bitsPerSample / 8)));
        writer.Write(bitsPerSample);
        writer.Write("data"u8);
        writer.Write(dataSize);

        for (var i = 0; i < monoSamples.Length; i++)
        {
            var sample = (short)(Math.Clamp(monoSamples[i], -1.0, 1.0) * short.MaxValue);
            writer.Write(sample);
            writer.Write(sample);
        }

        return ms.ToArray();
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Stop();
        _timer.Tick -= OnTimerTick;
        _waveOut.Dispose();
        _accentPtr = IntPtr.Zero;
        _normalPtr = IntPtr.Zero;
        if (_accentHandle.IsAllocated) _accentHandle.Free();
        if (_normalHandle.IsAllocated) _normalHandle.Free();
    }
}
