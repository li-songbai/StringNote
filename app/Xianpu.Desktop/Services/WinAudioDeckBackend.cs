using System.Runtime.InteropServices;
using System.Text;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Reliable Windows native audio playback engine for the Real-Song Deck:
/// - Primary: WPF MediaPlayer WITH proper MediaOpened state machine (never touches SpeedRatio/Position before MediaOpened fires!).
/// - Automatic Fallback: Windows MCI ("winmm.dll" mciSendString MPEGVideo) whenever WMP/ActiveX is missing, disabled
///   (e.g. Windows N / LTSC / corporate images), or fails to open/report duration within 900 ms.
/// All calls MUST happen on the UI (STA) thread.
/// </summary>
internal sealed class WinAudioDeckBackend : IDisposable
{
    [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
    private static extern int mciSendString(string command, StringBuilder? returnValue, int returnLength, IntPtr winHandle);

    private System.Windows.Media.MediaPlayer? _wmp;
    private System.Windows.Threading.DispatcherTimer? _openWatchdog;
    private readonly string _mciAlias = $"sn_deck_{Guid.NewGuid():N}"[..20];

    private string _currentPath = "";
    private bool _usingMci;
    private bool _mediaReady;
    private bool _wantPlay;
    private bool _isPlaying;
    private double _durationSec;
    private double _speedRatio = 1.0;
    private double _volume = 0.92;
    private double? _pendingSeekSec;
    private bool _disposed;

    public event Action<double>? MediaReady;
    public event Action? MediaEnded;
    public event Action<string>? MediaError;

    public bool HasMedia => !string.IsNullOrEmpty(_currentPath);
    public bool IsPlaying => _isPlaying;
    public double DurationSeconds => _durationSec;

    public double Volume
    {
        get => _volume;
        set
        {
            _volume = Math.Clamp(value, 0.0, 1.0);
            if (_usingMci)
            {
                var mciVol = (int)Math.Round(_volume * 1000);
                MciExec($"setaudio {_mciAlias} volume to {mciVol}");
            }
            else if (_wmp is not null)
            {
                try { _wmp.Volume = _volume; } catch { }
            }
        }
    }

    public double SpeedRatio
    {
        get => _speedRatio;
        set
        {
            _speedRatio = Math.Clamp(value, 0.5, 1.5);
            if (!_mediaReady) return;

            if (_usingMci)
            {
                var mciSpeed = (int)Math.Round(_speedRatio * 1000);
                MciExec($"set {_mciAlias} speed {mciSpeed}");
            }
            else if (_wmp is not null)
            {
                try { _wmp.SpeedRatio = _speedRatio; } catch { }
            }
        }
    }

    public double PositionSeconds
    {
        get
        {
            if (!_mediaReady) return _pendingSeekSec ?? 0;
            if (_usingMci)
            {
                if (MciQuery($"status {_mciAlias} position", out var text) && long.TryParse(text, out var ms))
                    return Math.Max(0, ms / 1000.0);
                return 0;
            }

            if (_wmp is not null)
            {
                try { return Math.Max(0, _wmp.Position.TotalSeconds); } catch { }
            }
            return 0;
        }
    }

    public void Open(string filePath, double initialSpeed = 1.0, double? initialSeekSec = null, bool autoPlay = false)
    {
        if (_disposed) return;
        CloseCurrent();

        _currentPath = System.IO.Path.GetFullPath(filePath);
        _speedRatio = Math.Clamp(initialSpeed, 0.5, 1.5);
        _pendingSeekSec = initialSeekSec;
        _wantPlay = autoPlay;

        // First try WPF MediaPlayer cleanly (WITHOUT touching SpeedRatio/Position before MediaOpened!)
        try
        {
            _wmp = new System.Windows.Media.MediaPlayer
            {
                Volume = _volume,
                ScrubbingEnabled = false
            };
            _wmp.MediaOpened += OnWmpMediaOpened;
            _wmp.MediaEnded += OnWmpMediaEnded;
            _wmp.MediaFailed += OnWmpMediaFailed;
            _wmp.Open(new Uri(_currentPath, UriKind.Absolute));

            // Watchdog: on machines without WMP ActiveX (Windows N / LTSC), MediaOpened & MediaFailed may NEVER fire!
            _openWatchdog = new System.Windows.Threading.DispatcherTimer
            {
                Interval = TimeSpan.FromMilliseconds(950)
            };
            _openWatchdog.Tick += (_, _) =>
            {
                _openWatchdog?.Stop();
                if (!_mediaReady && !_usingMci && !_disposed && !string.IsNullOrEmpty(_currentPath))
                    SwitchToMciFallback("WPF MediaPlayer 未响应，切换系统原生 MCI 引擎");
            };
            _openWatchdog.Start();
        }
        catch (Exception ex)
        {
            SwitchToMciFallback(ex.Message);
        }
    }

    public void Play()
    {
        if (_disposed || string.IsNullOrEmpty(_currentPath)) return;
        _wantPlay = true;

        if (!_mediaReady)
            return; // Will auto-start inside OnWmpMediaOpened or SwitchToMciFallback!

        var nearEnd = _durationSec > 0.5 && PositionSeconds >= _durationSec - 0.35;
        if (_usingMci)
        {
            var err = nearEnd ? MciExec($"play {_mciAlias} from 0") : MciExec($"play {_mciAlias}");
            if (err != 0)
            {
                _isPlaying = false;
                _wantPlay = false;
                MediaError?.Invoke($"音频播放启动失败（MCI 错误码 {err}），请确认文件未损坏且非平台加密缓存。");
                return;
            }
            _isPlaying = true;
        }
        else if (_wmp is not null)
        {
            try
            {
                if (nearEnd)
                    _wmp.Position = TimeSpan.Zero;
                _wmp.Volume = _volume;
                _wmp.SpeedRatio = _speedRatio;
                _wmp.Play();
                _isPlaying = true;
            }
            catch (Exception ex)
            {
                SwitchToMciFallback(ex.Message);
            }
        }
    }

    public void Pause()
    {
        _wantPlay = false;
        if (!_isPlaying) return;
        _isPlaying = false;

        if (_usingMci)
        {
            MciExec($"pause {_mciAlias}");
        }
        else if (_wmp is not null)
        {
            try { _wmp.Pause(); } catch { }
        }
    }

    public bool IsPlayingOrPending => _isPlaying || _wantPlay;

    public void Seek(double seconds)
    {
        var clamped = _durationSec > 0 ? Math.Clamp(seconds, 0, _durationSec) : Math.Max(0, seconds);
        if (!_mediaReady)
        {
            _pendingSeekSec = clamped;
            return;
        }

        if (_usingMci)
        {
            var ms = (long)Math.Round(clamped * 1000);
            if (_isPlaying)
                MciExec($"play {_mciAlias} from {ms}");
            else
                MciExec($"seek {_mciAlias} to {ms}");
        }
        else if (_wmp is not null)
        {
            try { _wmp.Position = TimeSpan.FromSeconds(clamped); } catch { }
        }
    }

    /// <summary>
    /// Called periodically by the UI timer to refresh duration (for VBR MP3s) and detect MCI track end.
    /// </summary>
    public void PollTick()
    {
        if (_disposed || !_mediaReady) return;

        if (_usingMci)
        {
            if (_durationSec <= 0 && MciQuery($"status {_mciAlias} length", out var lenStr) && long.TryParse(lenStr, out var lenMs) && lenMs > 0)
            {
                _durationSec = lenMs / 1000.0;
                MediaReady?.Invoke(_durationSec);
            }

            if (_isPlaying && MciQuery($"status {_mciAlias} mode", out var mode))
            {
                if (mode.Equals("stopped", StringComparison.OrdinalIgnoreCase))
                {
                    _isPlaying = false;
                    _wantPlay = false;
                    MediaEnded?.Invoke();
                }
            }
        }
        else if (_wmp is not null)
        {
            if (_durationSec <= 0 && _wmp.NaturalDuration.HasTimeSpan)
            {
                var sec = _wmp.NaturalDuration.TimeSpan.TotalSeconds;
                if (sec > 0)
                {
                    _durationSec = sec;
                    MediaReady?.Invoke(_durationSec);
                }
            }
        }
    }

    private void OnWmpMediaOpened(object? sender, EventArgs e)
    {
        if (_disposed || _usingMci || _wmp is null) return;
        _openWatchdog?.Stop();

        if (!_wmp.HasAudio)
        {
            SwitchToMciFallback("未检测到音频轨");
            return;
        }

        _mediaReady = true;
        if (_wmp.NaturalDuration.HasTimeSpan)
            _durationSec = Math.Max(0, _wmp.NaturalDuration.TimeSpan.TotalSeconds);

        try { _wmp.Volume = _volume; } catch { }
        if (Math.Abs(_speedRatio - 1.0) > 0.005)
        {
            try { _wmp.SpeedRatio = _speedRatio; } catch { }
        }

        if (_pendingSeekSec.HasValue && _pendingSeekSec.Value > 0)
        {
            var target = _durationSec > 0 ? Math.Min(_pendingSeekSec.Value, _durationSec) : _pendingSeekSec.Value;
            try { _wmp.Position = TimeSpan.FromSeconds(target); } catch { }
            _pendingSeekSec = null;
        }

        if (_wantPlay)
        {
            try
            {
                _wmp.Play();
                _isPlaying = true;
            }
            catch (Exception ex)
            {
                SwitchToMciFallback(ex.Message);
                return;
            }
        }

        MediaReady?.Invoke(_durationSec);
    }

    private void OnWmpMediaEnded(object? sender, EventArgs e)
    {
        if (_disposed || _usingMci) return;
        _isPlaying = false;
        _wantPlay = false;
        MediaEnded?.Invoke();
    }

    private void OnWmpMediaFailed(object? sender, System.Windows.Media.ExceptionEventArgs e)
    {
        if (_disposed || _usingMci) return;
        _openWatchdog?.Stop();
        SwitchToMciFallback(e.ErrorException?.Message ?? "MediaPlayer 解码失败");
    }

    private void SwitchToMciFallback(string reason)
    {
        if (_disposed || string.IsNullOrEmpty(_currentPath)) return;
        _openWatchdog?.Stop();
        DisposeWmpOnly();

        _usingMci = true;
        MciExec($"close {_mciAlias}");

        // Try MPEGVideo first (handles MP3, WAV, M4A, WMA); if that fails on pure WAV, try waveaudio
        var err = MciExec($"open \"{_currentPath}\" type mpegvideo alias {_mciAlias}");
        if (err != 0)
            err = MciExec($"open \"{_currentPath}\" alias {_mciAlias}");

        if (err != 0)
        {
            _usingMci = false;
            _mediaReady = false;
            _isPlaying = false;
            _wantPlay = false;
            var ext = System.IO.Path.GetExtension(_currentPath);
            MediaError?.Invoke($"无法解码该音频文件（{ext}，原因：{reason} / MCI={err}）。请确认文件是标准 MP3/WAV/M4A，而非网易云 .ncm 或 QQ 音乐加密缓存改后缀的文件！");
            return;
        }

        MciExec($"set {_mciAlias} time format milliseconds");
        var mciVol = (int)Math.Round(_volume * 1000);
        MciExec($"setaudio {_mciAlias} volume to {mciVol}");
        if (Math.Abs(_speedRatio - 1.0) > 0.005)
        {
            var mciSpeed = (int)Math.Round(_speedRatio * 1000);
            MciExec($"set {_mciAlias} speed {mciSpeed}");
        }

        _durationSec = 0;
        if (MciQuery($"status {_mciAlias} length", out var lenStr) && long.TryParse(lenStr, out var lenMs) && lenMs > 0)
            _durationSec = lenMs / 1000.0;

        _mediaReady = true;

        if (_pendingSeekSec.HasValue && _pendingSeekSec.Value > 0)
        {
            var seekMs = (long)Math.Round(_pendingSeekSec.Value * 1000);
            MciExec($"seek {_mciAlias} to {seekMs}");
            _pendingSeekSec = null;
        }

        if (_wantPlay)
            Play();

        MediaReady?.Invoke(_durationSec);
    }

    public void Close() => CloseCurrent();

    private void CloseCurrent()
    {
        _openWatchdog?.Stop();
        _openWatchdog = null;
        _wantPlay = false;
        _isPlaying = false;
        _mediaReady = false;
        _durationSec = 0;
        _pendingSeekSec = null;

        if (_usingMci)
        {
            MciExec($"stop {_mciAlias}");
            MciExec($"close {_mciAlias}");
            _usingMci = false;
        }

        DisposeWmpOnly();
        _currentPath = "";
    }

    private void DisposeWmpOnly()
    {
        if (_wmp is null) return;
        try
        {
            _wmp.MediaOpened -= OnWmpMediaOpened;
            _wmp.MediaEnded -= OnWmpMediaEnded;
            _wmp.MediaFailed -= OnWmpMediaFailed;
            _wmp.Stop();
            _wmp.Close();
        }
        catch
        {
            // Ignore cleanup errors
        }
        _wmp = null;
    }

    private static int MciExec(string cmd)
    {
        try { return mciSendString(cmd, null, 0, IntPtr.Zero); }
        catch { return -1; }
    }

    private static bool MciQuery(string cmd, out string value)
    {
        value = "";
        try
        {
            var sb = new StringBuilder(128);
            var err = mciSendString(cmd, sb, sb.Capacity, IntPtr.Zero);
            if (err != 0) return false;
            value = sb.ToString().Trim();
            return value.Length > 0;
        }
        catch
        {
            return false;
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        CloseCurrent();
    }
}
