using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;

namespace Xianpu.Desktop;

public sealed partial class EarTrainerStageView
{
    private MediaPlayer? _deckPlayer;
    private readonly DispatcherTimer _deckTimer = new();
    private string _deckFilePath = "";
    private bool _deckIsPlaying;
    private bool _deckDraggingSlider;
    private double _deckDurationSec;
    private double _deckSpeed = 1.0;
    private double? _deckLoopA;
    private double? _deckLoopB;
    private bool _deckLoopEnabled;
    private int? _deckLastFretPc;
    private bool _deckPickedMinor;
    private AudioKeyEstimateResult? _deckAnalysisResult;
    private bool _deckAnalyzing;

    // Deck UI references
    private TextBlock? _deckFileText;
    private Button? _deckPlayPauseBtn;
    private Slider? _deckSeekSlider;
    private TextBlock? _deckTimeText;
    private TextBlock? _deckLoopStatusText;
    private TextBlock? _deckFretHintText;
    private StackPanel? _deckAnalysisHost;
    private Button? _deckAnalyzeBtn;
    private readonly Dictionary<double, Button> _deckSpeedBtns = [];

    private void InitAudioDeckTimer()
    {
        _deckTimer.Interval = TimeSpan.FromMilliseconds(120);
        _deckTimer.Tick += OnDeckTimerTick;
    }

    private void DisposeAudioDeck()
    {
        _deckTimer.Stop();
        if (_deckPlayer is not null)
        {
            try
            {
                _deckPlayer.Stop();
                _deckPlayer.Close();
            }
            catch
            {
                // Ignore cleanup exceptions
            }
            _deckPlayer = null;
        }
        _deckIsPlaying = false;
    }

    private void StopAudioDeckPlayback()
    {
        if (_deckPlayer is not null && _deckIsPlaying)
        {
            try { _deckPlayer.Pause(); } catch { }
            _deckIsPlaying = false;
            _deckTimer.Stop();
            if (_deckPlayPauseBtn is not null)
                _deckPlayPauseBtn.Content = "▶ 播放原曲";
        }
    }

    private void BuildRealSongKeyDeckUi()
    {
        _questionTitleText.Text = "🎧 真歌定调工作台（导入本地 MP3 / WAV / M4A）";
        _questionSubText.Text = "像高手一样实战定调：拖入或导入任意歌曲 → 框选副歌 10~15 秒开启 A–B 循环 → 播放时直接点击上方 2D 指板叠音试找最稳的「1 级回家音」，再点自动检测参考调性核对！";

        _replayBarWrap.Children.Clear();
        _workspacePanel.Children.Clear();
        _deckSpeedBtns.Clear();

        // Top sub-mode switcher inside KeyFinder
        BuildKeyFinderSubModeBar();

        var importBtn = CreatePillBtn("📂 导入本地歌曲 (MP3 / WAV / M4A)", isPrimary: true);
        importBtn.Margin = new Thickness(0, 0, 8, 4);
        importBtn.Click += (_, _) => OpenLocalAudioFileDialog();
        _replayBarWrap.Children.Add(importBtn);

        _deckAnalyzeBtn = CreatePillBtn("🔍 自动检测参考调性", isPrimary: false,
            toolTip: "纯本地算法分析 12 音色度分布，估算最可能的大/小调（WAV 原生支持；MP3/M4A 需本机已装 ffmpeg）");
        _deckAnalyzeBtn.Margin = new Thickness(0, 0, 8, 4);
        _deckAnalyzeBtn.Click += (_, _) => RunDeckKeyAnalysisAsync();
        _replayBarWrap.Children.Add(_deckAnalyzeBtn);

        // Drop-zone & Player card
        var deckCard = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 12, 14, 12),
            AllowDrop = true
        };
        deckCard.DragOver += (_, e) =>
        {
            e.Effects = e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
            e.Handled = true;
        };
        deckCard.Drop += (_, e) =>
        {
            if (e.Data.GetData(DataFormats.FileDrop) is string[] files && files.Length > 0)
                LoadDeckAudioFile(files[0]);
        };

        var st = new StackPanel();

        _deckFileText = new TextBlock
        {
            Text = string.IsNullOrEmpty(_deckFilePath)
                ? "未加载音频 — 点上方「导入本地歌曲」或直接把 MP3 / WAV / M4A 文件拖拽到此卡片"
                : $"🎵 当前曲目：{Path.GetFileName(_deckFilePath)}",
            FontSize = 12.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            TextTrimming = TextTrimming.CharacterEllipsis,
            Margin = new Thickness(0, 0, 0, 8)
        };
        st.Children.Add(_deckFileText);

        // Transport + Seek row
        var transportDock = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        _deckPlayPauseBtn = CreatePillBtn(_deckIsPlaying ? "⏸ 暂停" : "▶ 播放原曲", isPrimary: true);
        _deckPlayPauseBtn.Margin = new Thickness(0, 0, 10, 0);
        _deckPlayPauseBtn.Click += (_, _) => ToggleDeckPlayPause();
        DockPanel.SetDock(_deckPlayPauseBtn, Dock.Left);
        transportDock.Children.Add(_deckPlayPauseBtn);

        _deckTimeText = new TextBlock
        {
            Text = FormatDeckTime(),
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(10, 0, 0, 0),
            MinWidth = 88
        };
        DockPanel.SetDock(_deckTimeText, Dock.Right);
        transportDock.Children.Add(_deckTimeText);

        _deckSeekSlider = new Slider
        {
            Minimum = 0,
            Maximum = Math.Max(1, _deckDurationSec),
            Value = _deckPlayer is not null ? _deckPlayer.Position.TotalSeconds : 0,
            VerticalAlignment = VerticalAlignment.Center,
            IsMoveToPointEnabled = true
        };
        _deckSeekSlider.AddHandler(Thumb.DragStartedEvent, new DragStartedEventHandler((_, _) => _deckDraggingSlider = true));
        _deckSeekSlider.AddHandler(Thumb.DragCompletedEvent, new DragCompletedEventHandler((_, _) =>
        {
            _deckDraggingSlider = false;
            if (_deckPlayer is not null && _deckDurationSec > 0)
                _deckPlayer.Position = TimeSpan.FromSeconds(Math.Clamp(_deckSeekSlider.Value, 0, _deckDurationSec));
        }));
        _deckSeekSlider.PreviewMouseLeftButtonUp += (_, _) =>
        {
            if (!_deckDraggingSlider && _deckPlayer is not null && _deckDurationSec > 0)
                _deckPlayer.Position = TimeSpan.FromSeconds(Math.Clamp(_deckSeekSlider.Value, 0, _deckDurationSec));
        };
        transportDock.Children.Add(_deckSeekSlider);
        st.Children.Add(transportDock);

        // Speed + A-B Loop controls
        var ctrlWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };

        var speedSeg = CreateSegContainer();
        speedSeg.Margin = new Thickness(0, 0, 10, 4);
        var speedStack = (StackPanel)speedSeg.Child;
        foreach (var sp in new[] { 0.75, 0.85, 1.0 })
        {
            var targetSp = sp;
            var btn = CreateSegBtn($"{sp:0.##}x");
            btn.Click += (_, _) => SetDeckSpeed(targetSp);
            _deckSpeedBtns[sp] = btn;
            speedStack.Children.Add(btn);
        }
        UpdateDeckSpeedStyles();
        ctrlWrap.Children.Add(speedSeg);

        var setABtn = CreatePillBtn("设为 A 点", isPrimary: false);
        setABtn.Margin = new Thickness(0, 0, 6, 4);
        setABtn.Click += (_, _) =>
        {
            if (_deckPlayer is null) return;
            _deckLoopA = _deckPlayer.Position.TotalSeconds;
            if (_deckLoopB.HasValue && _deckLoopB <= _deckLoopA) _deckLoopB = null;
            RefreshDeckLoopStatus();
        };
        ctrlWrap.Children.Add(setABtn);

        var setBBtn = CreatePillBtn("设为 B 点并循环", isPrimary: false);
        setBBtn.Margin = new Thickness(0, 0, 6, 4);
        setBBtn.Click += (_, _) =>
        {
            if (_deckPlayer is null) return;
            var pos = _deckPlayer.Position.TotalSeconds;
            _deckLoopA ??= Math.Max(0, pos - 12);
            if (pos <= _deckLoopA.Value + 1.0)
                _deckLoopB = Math.Min(_deckDurationSec, _deckLoopA.Value + 12);
            else
                _deckLoopB = pos;
            _deckLoopEnabled = true;
            _deckPlayer.Position = TimeSpan.FromSeconds(_deckLoopA.Value);
            RefreshDeckLoopStatus();
        };
        ctrlWrap.Children.Add(setBBtn);

        var clearLoopBtn = CreatePillBtn("清除循环", isPrimary: false);
        clearLoopBtn.Margin = new Thickness(0, 0, 10, 4);
        clearLoopBtn.Click += (_, _) =>
        {
            _deckLoopA = null;
            _deckLoopB = null;
            _deckLoopEnabled = false;
            RefreshDeckLoopStatus();
        };
        ctrlWrap.Children.Add(clearLoopBtn);

        _deckLoopStatusText = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        RefreshDeckLoopStatus();
        ctrlWrap.Children.Add(_deckLoopStatusText);
        st.Children.Add(ctrlWrap);

        // Live Fretboard Overlay Tonic-Picking Helper
        var fretBox = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(0, 2, 0, 8)
        };
        var fretDock = new DockPanel();
        var applyWrap = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

        var modeBtn = CreatePillBtn(_deckPickedMinor ? "调式：小调" : "调式：大调", isPrimary: false);
        modeBtn.Margin = new Thickness(0, 0, 6, 0);
        modeBtn.Click += (_, _) =>
        {
            _deckPickedMinor = !_deckPickedMinor;
            modeBtn.Content = _deckPickedMinor ? "调式：小调" : "调式：大调";
            RefreshDeckFretHint();
        };
        applyWrap.Children.Add(modeBtn);

        var applyToFretBtn = CreatePillBtn("📌 同步此调号到指板", isPrimary: true);
        applyToFretBtn.Click += (_, _) =>
        {
            if (!_deckLastFretPc.HasValue)
            {
                _setStatus("请先在上方 2D 指板上点选你听出的主音「1」！(或先运行自动检测)");
                return;
            }
            ApplyKeyToFretboard(_deckLastFretPc.Value, _deckPickedMinor);
        };
        applyWrap.Children.Add(applyToFretBtn);
        DockPanel.SetDock(applyWrap, Dock.Right);
        fretDock.Children.Add(applyWrap);

        _deckFretHintText = new TextBlock
        {
            FontSize = 12,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 10, 0)
        };
        RefreshDeckFretHint();
        fretDock.Children.Add(_deckFretHintText);
        fretBox.Child = fretDock;
        st.Children.Add(fretBox);

        // Auto Key Analysis Result Area (Top-3 candidates + 12-bin Chroma bar)
        _deckAnalysisHost = new StackPanel();
        RenderDeckAnalysisResult();
        st.Children.Add(_deckAnalysisHost);

        deckCard.Child = st;
        _workspacePanel.Children.Add(deckCard);
    }

    private void OpenLocalAudioFileDialog()
    {
        var dlg = new OpenFileDialog
        {
            Title = "选择要练习定调的本地音频",
            Filter = "音频文件 (*.mp3;*.wav;*.m4a;*.wma)|*.mp3;*.wav;*.m4a;*.wma|WAV 音频 (*.wav)|*.wav|所有文件 (*.*)|*.*"
        };
        if (dlg.ShowDialog() == true)
            LoadDeckAudioFile(dlg.FileName);
    }

    private void LoadDeckAudioFile(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return;

        StopAudioDeckPlayback();
        _deckFilePath = path;
        _deckLoopA = null;
        _deckLoopB = null;
        _deckLoopEnabled = false;
        _deckDurationSec = 0;
        _deckAnalysisResult = null;

        _deckPlayer ??= new MediaPlayer();
        _deckPlayer.MediaOpened -= OnDeckMediaOpened;
        _deckPlayer.MediaEnded -= OnDeckMediaEnded;
        _deckPlayer.MediaOpened += OnDeckMediaOpened;
        _deckPlayer.MediaEnded += OnDeckMediaEnded;

        try
        {
            _deckPlayer.Open(new Uri(path));
            _deckPlayer.SpeedRatio = _deckSpeed;
            if (_deckFileText is not null)
                _deckFileText.Text = $"🎵 当前曲目：{Path.GetFileName(path)}";
            RefreshDeckLoopStatus();
            RenderDeckAnalysisResult();
            _setStatus($"已加载本地曲目：{Path.GetFileName(path)}（可直接播放并点击上方指板叠音找 1 级主音）");
        }
        catch (Exception ex)
        {
            _setStatus($"音频加载失败：{ex.Message}");
        }
    }

    private void OnDeckMediaOpened(object? sender, EventArgs e)
    {
        if (_deckPlayer is null) return;
        if (_deckPlayer.NaturalDuration.HasTimeSpan)
        {
            _deckDurationSec = _deckPlayer.NaturalDuration.TimeSpan.TotalSeconds;
            if (_deckSeekSlider is not null)
                _deckSeekSlider.Maximum = Math.Max(1, _deckDurationSec);
        }
        if (_deckTimeText is not null)
            _deckTimeText.Text = FormatDeckTime();
    }

    private void OnDeckMediaEnded(object? sender, EventArgs e)
    {
        if (_deckPlayer is null) return;
        if (_deckLoopEnabled && _deckLoopA.HasValue)
        {
            _deckPlayer.Position = TimeSpan.FromSeconds(_deckLoopA.Value);
            _deckPlayer.Play();
            return;
        }
        _deckIsPlaying = false;
        _deckTimer.Stop();
        if (_deckPlayPauseBtn is not null)
            _deckPlayPauseBtn.Content = "▶ 播放原曲";
    }

    private void ToggleDeckPlayPause()
    {
        if (string.IsNullOrEmpty(_deckFilePath) || _deckPlayer is null)
        {
            OpenLocalAudioFileDialog();
            return;
        }

        if (_deckIsPlaying)
        {
            _deckPlayer.Pause();
            _deckIsPlaying = false;
            _deckTimer.Stop();
            if (_deckPlayPauseBtn is not null)
                _deckPlayPauseBtn.Content = "▶ 播放原曲";
        }
        else
        {
            _deckPlayer.SpeedRatio = _deckSpeed;
            _deckPlayer.Play();
            _deckIsPlaying = true;
            _deckTimer.Start();
            if (_deckPlayPauseBtn is not null)
                _deckPlayPauseBtn.Content = "⏸ 暂停";
        }
    }

    private void SetDeckSpeed(double speed)
    {
        _deckSpeed = speed;
        if (_deckPlayer is not null)
        {
            try { _deckPlayer.SpeedRatio = speed; } catch { }
        }
        UpdateDeckSpeedStyles();
    }

    private void UpdateDeckSpeedStyles()
    {
        foreach (var (sp, btn) in _deckSpeedBtns)
            StyleSegBtn(btn, Math.Abs(sp - _deckSpeed) < 0.01);
    }

    private void OnDeckTimerTick(object? sender, EventArgs e)
    {
        if (_deckPlayer is null || !_deckIsPlaying) return;
        var pos = _deckPlayer.Position.TotalSeconds;

        if (_deckLoopEnabled && _deckLoopA.HasValue && _deckLoopB.HasValue && pos >= _deckLoopB.Value)
        {
            _deckPlayer.Position = TimeSpan.FromSeconds(_deckLoopA.Value);
            pos = _deckLoopA.Value;
        }

        if (!_deckDraggingSlider && _deckSeekSlider is not null)
            _deckSeekSlider.Value = Math.Clamp(pos, 0, Math.Max(1, _deckDurationSec));
        if (_deckTimeText is not null)
            _deckTimeText.Text = FormatDeckTime();
    }

    private string FormatDeckTime()
    {
        var cur = _deckPlayer is not null ? _deckPlayer.Position : TimeSpan.Zero;
        var tot = TimeSpan.FromSeconds(_deckDurationSec);
        return $"{cur:mm\\:ss} / {tot:mm\\:ss}";
    }

    private void RefreshDeckLoopStatus()
    {
        if (_deckLoopStatusText is null) return;
        if (_deckLoopEnabled && _deckLoopA.HasValue && _deckLoopB.HasValue)
            _deckLoopStatusText.Text = $"🔁 A–B 循环中：{TimeSpan.FromSeconds(_deckLoopA.Value):mm\\:ss} → {TimeSpan.FromSeconds(_deckLoopB.Value):mm\\:ss}";
        else if (_deckLoopA.HasValue)
            _deckLoopStatusText.Text = $"已设 A 点：{TimeSpan.FromSeconds(_deckLoopA.Value):mm\\:ss}（再点「设为 B 点并循环」）";
        else
            _deckLoopStatusText.Text = "提示：听到副歌时点「设为 A 点 / B 点」可循环听辨";
    }

    private void RefreshDeckFretHint()
    {
        if (_deckFretHintText is null) return;
        if (!_deckLastFretPc.HasValue)
        {
            _deckFretHintText.Text = "🎸 播放原曲时，直接点击上方 2D 吉他指板叠音试弹——找到听起来最稳、能收尾落脚的音，它就是本曲主音「1」！";
            return;
        }
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(_deckLastFretPc.Value);
        var name = MusicTheoryCatalog.NoteName(_deckLastFretPc.Value, pf);
        _deckFretHintText.Text = $"当前指板试定主音：{name} {(_deckPickedMinor ? "小调" : "大调")}（继续点指板可实时更换对比）";
    }

    private void OnRealSongDeckFretClicked(int midi)
    {
        _deckLastFretPc = ((midi % 12) + 12) % 12;
        RefreshDeckFretHint();
    }

    private async void RunDeckKeyAnalysisAsync()
    {
        if (_deckAnalyzing) return;
        if (string.IsNullOrEmpty(_deckFilePath) || !File.Exists(_deckFilePath))
        {
            _setStatus("请先导入一首本地音频再检测参考调性！");
            return;
        }

        _deckAnalyzing = true;
        if (_deckAnalyzeBtn is not null)
        {
            _deckAnalyzeBtn.IsEnabled = false;
            _deckAnalyzeBtn.Content = "⏳ 正在分析色度...";
        }

        var path = _deckFilePath;
        var result = await Task.Run(() => EarTrainerEngine.AnalyzeAudioFile(path));

        _deckAnalyzing = false;
        if (_deckAnalyzeBtn is not null)
        {
            _deckAnalyzeBtn.IsEnabled = true;
            _deckAnalyzeBtn.Content = "🔍 自动检测参考调性";
        }

        _deckAnalysisResult = result;
        if (result.Success && result.Candidates.Count > 0)
        {
            _deckLastFretPc = result.Candidates[0].TonicPitch;
            _deckPickedMinor = result.Candidates[0].IsMinor;
            RefreshDeckFretHint();
        }
        RenderDeckAnalysisResult();
    }

    private void RenderDeckAnalysisResult()
    {
        if (_deckAnalysisHost is null) return;
        _deckAnalysisHost.Children.Clear();
        if (_deckAnalysisResult is null) return;

        var box = new Border
        {
            Background = _deckAnalysisResult.Success ? WarmPaperBg : new SolidColorBrush(Color.FromRgb(255, 251, 235)),
            BorderBrush = _deckAnalysisResult.Success ? WarmPaperBorder : new SolidColorBrush(Color.FromRgb(252, 211, 77)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 9, 12, 9)
        };
        var st = new StackPanel();
        st.Children.Add(new TextBlock
        {
            Text = _deckAnalysisResult.Success
                ? $"🎯 算法参考定调（已分析前 {_deckAnalysisResult.AnalyzedSeconds:0.0} 秒，点任意候选可直接套用到指板）"
                : "ℹ 调性检测说明",
            FontSize = 12,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            Margin = new Thickness(0, 0, 0, 6)
        });

        if (!_deckAnalysisResult.Success)
        {
            st.Children.Add(new TextBlock
            {
                Text = _deckAnalysisResult.Message,
                FontSize = 11.5,
                Foreground = AppDialogs.BodyBrush,
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 18
            });
        }
        else
        {
            var candWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
            for (var i = 0; i < _deckAnalysisResult.Candidates.Count; i++)
            {
                var c = _deckAnalysisResult.Candidates[i];
                var btn = CreatePillBtn($"{(i == 0 ? "★ " : "")}{c.DisplayName} ({c.ConfidencePercent}%)", isPrimary: i == 0);
                btn.Margin = new Thickness(0, 0, 8, 4);
                btn.Click += (_, _) =>
                {
                    _deckLastFretPc = c.TonicPitch;
                    _deckPickedMinor = c.IsMinor;
                    RefreshDeckFretHint();
                    ApplyKeyToFretboard(c.TonicPitch, c.IsMinor);
                };
                candWrap.Children.Add(btn);
            }
            st.Children.Add(candWrap);

            // 12-pitch Chroma energy mini bar chart
            var chromaGrid = new Grid { Height = 44, Margin = new Thickness(0, 2, 0, 0) };
            for (var p = 0; p < 12; p++)
            {
                chromaGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                var energy = p < _deckAnalysisResult.ChromaEnergy.Length ? _deckAnalysisResult.ChromaEnergy[p] : 0;
                var isTop = _deckAnalysisResult.Candidates.Count > 0 && _deckAnalysisResult.Candidates[0].TonicPitch == p;

                var col = new StackPanel { VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(2, 0, 2, 0) };
                col.Children.Add(new Border
                {
                    Height = Math.Max(3, Math.Round(energy * 26)),
                    Background = isTop ? AppDialogs.AccentBrush : new SolidColorBrush(Color.FromRgb(148, 191, 164)),
                    CornerRadius = new CornerRadius(2, 2, 0, 0)
                });
                col.Children.Add(new TextBlock
                {
                    Text = MusicTheoryCatalog.NoteName(p, preferFlats: false),
                    FontSize = 9.5,
                    FontWeight = isTop ? FontWeights.Bold : FontWeights.Normal,
                    Foreground = isTop ? AppDialogs.AccentHoverBrush : AppDialogs.MutedBrush,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    Margin = new Thickness(0, 2, 0, 0)
                });
                Grid.SetColumn(col, p);
                chromaGrid.Children.Add(col);
            }
            st.Children.Add(chromaGrid);
        }

        box.Child = st;
        _deckAnalysisHost.Children.Add(box);
    }

    private void ApplyKeyToFretboard(int tonicPitch, bool isMinor)
    {
        _fretboard.TonicPitch = ((tonicPitch % 12) + 12) % 12;
        _fretboard.Scale = MusicTheoryCatalog.GetScale(isMinor ? "natural_minor" : "major");
        _fretboard.HighlightedChord = null;
        _fretboard.Refresh();
        _syncTopControlsFromFretboard?.Invoke();

        var pf = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        var keyName = $"{MusicTheoryCatalog.NoteName(_fretboard.TonicPitch, pf)} {(isMinor ? "小调" : "大调")}";
        _setStatus($"已将上方 2D 指板同步为「{keyName}」，现在可以直接跟着原曲试弹音阶或切到和弦进行台扒谱！");
    }
}
