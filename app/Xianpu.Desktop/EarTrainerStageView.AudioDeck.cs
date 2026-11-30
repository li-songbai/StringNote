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
    private AudioDeckTrackRecord? _deckActiveTrack;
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
    private bool _deckImporting;

    // Deck UI references
    private TextBlock? _deckFileText;
    private Border? _deckEmptyDropZone;
    private Button? _deckPlayPauseBtn;
    private Slider? _deckSeekSlider;
    private Grid? _deckLoopTrackGrid;
    private Border? _deckLoopRangeBar;
    private TextBlock? _deckTimeText;
    private TextBlock? _deckLoopStatusText;
    private TextBlock? _deckFretHintText;
    private StackPanel? _deckAnalysisHost;
    private WrapPanel? _deckSavedTracksWrap;
    private Button? _deckAnalyzeBtn;
    private Button? _deckModeToggleBtn;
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
        _questionTitleText.Text = "🎧 真歌定调工作台（托管音频库 · 支持 MP3 / WAV / M4A）";
        _questionSubText.Text = "导入的音频会自动按内容去重存入软件内资源仓库（原文件移动或删除也不会失效），并持久化记住你框好的 A–B 副歌循环点、倍速与定调结果！";

        _replayBarWrap.Children.Clear();
        _workspacePanel.Children.Clear();
        _deckSpeedBtns.Clear();

        // Top sub-mode switcher inside KeyFinder
        BuildKeyFinderSubModeBar();

        var importBtn = CreatePillBtn("📂 导入本地歌曲 (自动托管入库)", isPrimary: true);
        importBtn.Margin = new Thickness(0, 0, 8, 4);
        importBtn.Click += (_, _) => OpenLocalAudioFileDialog();
        _replayBarWrap.Children.Add(importBtn);

        _deckAnalyzeBtn = CreatePillBtn("🔍 自动检测参考调性", isPrimary: false,
            toolTip: "纯本地算法分析 12 音色度分布，估算最可能的大/小调（WAV 原生支持；MP3/M4A 需本机已装 ffmpeg）");
        _deckAnalyzeBtn.Margin = new Thickness(0, 0, 8, 4);
        _deckAnalyzeBtn.Click += (_, _) => RunDeckKeyAnalysisAsync();
        _replayBarWrap.Children.Add(_deckAnalyzeBtn);

        // Drop-zone & Player card with active drag-over highlight
        var deckCard = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 12, 14, 12),
            AllowDrop = true
        };
        deckCard.DragEnter += (_, e) =>
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop))
            {
                deckCard.Background = SoftHoverBg;
                deckCard.BorderBrush = AppDialogs.AccentBrush;
                deckCard.BorderThickness = new Thickness(1.8);
            }
        };
        deckCard.DragLeave += (_, _) =>
        {
            deckCard.Background = SoftSurface;
            deckCard.BorderBrush = CardBorder;
            deckCard.BorderThickness = new Thickness(1);
        };
        deckCard.DragOver += (_, e) =>
        {
            e.Effects = e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
            e.Handled = true;
        };
        deckCard.Drop += (_, e) =>
        {
            deckCard.Background = SoftSurface;
            deckCard.BorderBrush = CardBorder;
            deckCard.BorderThickness = new Thickness(1);
            if (e.Data.GetData(DataFormats.FileDrop) is string[] files && files.Length > 0)
            {
                e.Handled = true;
                ImportAndLoadDeckAudioFile(files[0]);
            }
        };

        var st = new StackPanel();

        // Saved Managed Audio Tracks Strip (from SQLite audio_deck_tracks)
        var savedHost = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 6, 10, 6),
            Margin = new Thickness(0, 0, 0, 10)
        };
        _deckSavedTracksWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        savedHost.Child = _deckSavedTracksWrap;
        st.Children.Add(savedHost);
        RebuildSavedDeckTracksStrip();

        // Empty-state drop prompt (shown until a track is loaded)
        _deckEmptyDropZone = new Border
        {
            Visibility = string.IsNullOrEmpty(_deckFilePath) ? Visibility.Visible : Visibility.Collapsed,
            Background = Brushes.White,
            BorderBrush = SoftHoverBorder,
            BorderThickness = new Thickness(1.2),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(16, 14, 16, 14),
            Margin = new Thickness(0, 0, 0, 10),
            Cursor = Cursors.Hand
        };
        _deckEmptyDropZone.MouseLeftButtonUp += (_, _) => OpenLocalAudioFileDialog();
        var emptyStack = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
        emptyStack.Children.Add(new TextBlock
        {
            Text = "🎵 拖入 MP3 / WAV / M4A 歌曲文件到此处，或点击导入",
            FontSize = 13,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.AccentHoverBrush,
            HorizontalAlignment = HorizontalAlignment.Center
        });
        emptyStack.Children.Add(new TextBlock
        {
            Text = "自动按 SHA-256 去重存入软件内资源仓库 · 播放时点上方 2D 指板实时叠音找主音「1」",
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            HorizontalAlignment = HorizontalAlignment.Center,
            Margin = new Thickness(0, 4, 0, 0)
        });
        _deckEmptyDropZone.Child = emptyStack;
        st.Children.Add(_deckEmptyDropZone);

        _deckFileText = new TextBlock
        {
            Text = FormatCurrentDeckFileLabel(),
            Visibility = string.IsNullOrEmpty(_deckFilePath) ? Visibility.Collapsed : Visibility.Visible,
            FontSize = 12.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            TextTrimming = TextTrimming.CharacterEllipsis,
            Margin = new Thickness(0, 0, 0, 8)
        };
        st.Children.Add(_deckFileText);

        // Transport + Quick Scrub (-5s/+5s) + Seek + Visual A-B Loop Range Bar
        var transportDock = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var leftTransport = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 10, 0) };

        var back5Btn = CreatePillBtn("⏪ -5s", isPrimary: false, toolTip: "后退 5 秒");
        back5Btn.Padding = new Thickness(8, 4, 8, 4);
        back5Btn.Margin = new Thickness(0, 0, 5, 0);
        back5Btn.Click += (_, _) => ScrubDeckSeconds(-5);

        _deckPlayPauseBtn = CreatePillBtn(_deckIsPlaying ? "⏸ 暂停" : "▶ 播放原曲", isPrimary: true);
        _deckPlayPauseBtn.Margin = new Thickness(0, 0, 5, 0);
        _deckPlayPauseBtn.Click += (_, _) => ToggleDeckPlayPause();

        var fwd5Btn = CreatePillBtn("+5s ⏩", isPrimary: false, toolTip: "前进 5 秒");
        fwd5Btn.Padding = new Thickness(8, 4, 8, 4);
        fwd5Btn.Click += (_, _) => ScrubDeckSeconds(5);

        leftTransport.Children.Add(back5Btn);
        leftTransport.Children.Add(_deckPlayPauseBtn);
        leftTransport.Children.Add(fwd5Btn);
        DockPanel.SetDock(leftTransport, Dock.Left);
        transportDock.Children.Add(leftTransport);

        _deckTimeText = new TextBlock
        {
            Text = FormatDeckTime(),
            FontSize = 11.5,
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(10, 0, 0, 0),
            MinWidth = 92
        };
        DockPanel.SetDock(_deckTimeText, Dock.Right);
        transportDock.Children.Add(_deckTimeText);

        var sliderStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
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
        sliderStack.Children.Add(_deckSeekSlider);

        // Visual A-B Loop Range Indicator Track
        _deckLoopTrackGrid = new Grid { Height = 5, Margin = new Thickness(6, 2, 6, 0) };
        _deckLoopTrackGrid.Children.Add(new Border
        {
            Background = SegTrackBg,
            CornerRadius = new CornerRadius(2.5)
        });
        _deckLoopRangeBar = new Border
        {
            Background = AppDialogs.AccentBrush,
            CornerRadius = new CornerRadius(2.5),
            HorizontalAlignment = HorizontalAlignment.Left,
            Visibility = Visibility.Collapsed
        };
        _deckLoopTrackGrid.Children.Add(_deckLoopRangeBar);
        _deckLoopTrackGrid.SizeChanged += (_, _) => UpdateDeckLoopRangeVisual();
        sliderStack.Children.Add(_deckLoopTrackGrid);

        transportDock.Children.Add(sliderStack);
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
            PersistActiveDeckTrackState();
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
            PersistActiveDeckTrackState();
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
            PersistActiveDeckTrackState();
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

        _deckModeToggleBtn = CreatePillBtn(_deckPickedMinor ? "调式：小调" : "调式：大调", isPrimary: false);
        _deckModeToggleBtn.Margin = new Thickness(0, 0, 6, 0);
        _deckModeToggleBtn.Click += (_, _) =>
        {
            _deckPickedMinor = !_deckPickedMinor;
            _deckModeToggleBtn.Content = _deckPickedMinor ? "调式：小调" : "调式：大调";
            RefreshDeckFretHint();
            PersistActiveDeckTrackState();
        };
        applyWrap.Children.Add(_deckModeToggleBtn);

        var applyToFretBtn = CreatePillBtn("📌 同步此调号到指板", isPrimary: true);
        applyToFretBtn.Click += (_, _) =>
        {
            if (!_deckLastFretPc.HasValue)
            {
                _setStatus("请先在上方 2D 指板上点选你听出的主音「1」！(或先运行自动检测)");
                return;
            }
            PersistActiveDeckTrackState();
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

    private string FormatCurrentDeckFileLabel()
    {
        if (_deckActiveTrack is not null)
        {
            var keyBadge = !string.IsNullOrWhiteSpace(_deckActiveTrack.UserKey)
                ? $" · 已定调：{_deckActiveTrack.UserKey}"
                : (!string.IsNullOrWhiteSpace(_deckActiveTrack.DetectedKey) ? $" · 参考调：{_deckActiveTrack.DetectedKey}" : "");
            return $"🎵 当前托管曲目：{_deckActiveTrack.Title}{keyBadge}";
        }
        return string.IsNullOrEmpty(_deckFilePath)
            ? "未加载音频 — 点上方「导入本地歌曲」或直接把 MP3 / WAV / M4A 文件拖拽到此卡片（自动入库保存）"
            : $"🎵 当前曲目：{Path.GetFileName(_deckFilePath)}";
    }

    private void RebuildSavedDeckTracksStrip()
    {
        if (_deckSavedTracksWrap is null) return;
        _deckSavedTracksWrap.Children.Clear();

        var store = _getStore?.Invoke();
        var tracks = store?.MediaAssets.ListDeckTracks() ?? [];

        _deckSavedTracksWrap.Children.Add(new TextBlock
        {
            Text = $"📚 已存真歌库（{tracks.Count}）：",
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 6, 2)
        });

        if (tracks.Count == 0)
        {
            _deckSavedTracksWrap.Children.Add(new TextBlock
            {
                Text = "尚未入库任何音频，导入后会自动保存到软件内资源库并记住 A–B 循环与定调。",
                FontSize = 11.5,
                Foreground = AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Center
            });
            return;
        }

        foreach (var tr in tracks.Take(10))
        {
            var item = tr;
            var isCurrent = _deckActiveTrack is not null && string.Equals(_deckActiveTrack.Id, item.Id, StringComparison.Ordinal);
            var keySuffix = !string.IsNullOrWhiteSpace(item.UserKey)
                ? $" [{item.UserKey}]"
                : (!string.IsNullOrWhiteSpace(item.DetectedKey) ? $" [{item.DetectedKey}]" : "");

            var chipBorder = new Border
            {
                Background = isCurrent ? AppDialogs.AccentLightBrush : SoftSurface,
                BorderBrush = isCurrent ? AppDialogs.AccentBrush : CardBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(8, 2, 4, 2),
                Margin = new Thickness(0, 2, 6, 2)
            };
            var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            var openBtn = new Button
            {
                Content = $"{item.Title}{keySuffix}",
                FontSize = 11,
                FontWeight = isCurrent ? FontWeights.Bold : FontWeights.Normal,
                Foreground = isCurrent ? AppDialogs.AccentHoverBrush : AppDialogs.BodyBrush,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(4, 1, 4, 1),
                Cursor = Cursors.Hand,
                Template = BuildRoundedButtonTemplate(SoftHoverBg, null, cornerRadius: 8)
            };
            openBtn.Click += (_, _) => LoadManagedDeckTrack(item);

            var delBtn = new Button
            {
                Content = "×",
                FontSize = 11,
                Foreground = AppDialogs.MutedBrush,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(4, 1, 4, 1),
                Cursor = Cursors.Hand,
                ToolTip = "从真歌定调历史移除（可在设置中清理未引用音频文件）",
                Template = BuildRoundedButtonTemplate(WrongCardBg, null, cornerRadius: 8)
            };
            delBtn.Click += (_, _) =>
            {
                if (_deckActiveTrack?.Id == item.Id)
                {
                    StopAudioDeckPlayback();
                    try { _deckPlayer?.Close(); } catch { }
                    _deckActiveTrack = null;
                    _deckFilePath = "";
                    _deckDurationSec = 0;
                    _deckLoopA = null;
                    _deckLoopB = null;
                    _deckLoopEnabled = false;
                    _deckAnalysisResult = null;
                    if (_deckSeekSlider is not null) _deckSeekSlider.Value = 0;
                    if (_deckTimeText is not null) _deckTimeText.Text = FormatDeckTime();
                    if (_deckEmptyDropZone is not null) _deckEmptyDropZone.Visibility = Visibility.Visible;
                    if (_deckFileText is not null) _deckFileText.Visibility = Visibility.Collapsed;
                    RefreshDeckLoopStatus();
                    RenderDeckAnalysisResult();
                }
                store?.MediaAssets.DeleteDeckTrack(item.Id);
                RebuildSavedDeckTracksStrip();
                if (_deckFileText is not null)
                    _deckFileText.Text = FormatCurrentDeckFileLabel();
                _setStatus($"已从真歌定调库移除「{item.Title}」。");
            };

            row.Children.Add(openBtn);
            row.Children.Add(delBtn);
            chipBorder.Child = row;
            _deckSavedTracksWrap.Children.Add(chipBorder);
        }
    }

    private void OpenLocalAudioFileDialog()
    {
        var dlg = new OpenFileDialog
        {
            Title = "选择要练习定调的本地音频",
            Filter = "音频文件 (*.mp3;*.wav;*.m4a;*.wma)|*.mp3;*.wav;*.m4a;*.wma|WAV 音频 (*.wav)|*.wav|所有文件 (*.*)|*.*"
        };
        if (dlg.ShowDialog() == true)
            ImportAndLoadDeckAudioFile(dlg.FileName);
    }

    private async void ImportAndLoadDeckAudioFile(string path)
    {
        if (_disposed || _deckImporting || string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return;

        _deckImporting = true;
        try
        {
            var store = _getStore?.Invoke();
            if (store is not null)
            {
                _setStatus($"正在导入并托管音频：{Path.GetFileName(path)} ...");
                try
                {
                    var track = await Task.Run(() => store.MediaAssets.ImportAndRegisterAudioDeckTrack(path));
                    if (_disposed) return;
                    LoadManagedDeckTrack(track);
                    return;
                }
                catch (Exception ex)
                {
                    if (_disposed) return;
                    _setStatus($"音频入库失败，改为直接播放原路径：{ex.Message}");
                }
            }

            if (_disposed) return;
            _deckActiveTrack = null;
            LoadDeckAudioFileCore(path, loopA: null, loopB: null, speed: _deckSpeed, keyHint: "");
        }
        finally
        {
            _deckImporting = false;
        }
    }

    private void LoadManagedDeckTrack(AudioDeckTrackRecord track)
    {
        var store = _getStore?.Invoke();
        if (store is null) return;

        var absPath = store.MediaAssets.ResolveAssetPath(track.RelativePath);
        if (!File.Exists(absPath))
        {
            _setStatus($"找不到托管音频文件：{track.Title}（可能已被手动删除）");
            return;
        }

        _deckActiveTrack = track with { LastPlayedAt = DateTime.Now };
        store.MediaAssets.SaveDeckTrack(_deckActiveTrack);

        var keyHint = !string.IsNullOrWhiteSpace(track.UserKey) ? track.UserKey : track.DetectedKey;
        LoadDeckAudioFileCore(absPath, track.LoopASec, track.LoopBSec, track.SpeedRatio, keyHint);
        RebuildSavedDeckTracksStrip();
    }

    private void LoadDeckAudioFileCore(string path, double? loopA, double? loopB, double speed, string keyHint)
    {
        StopAudioDeckPlayback();
        _deckFilePath = path;
        _deckLoopA = loopA;
        _deckLoopB = loopB;
        _deckLoopEnabled = loopA.HasValue && loopB.HasValue && loopB > loopA;
        _deckSpeed = speed is >= 0.5 and <= 1.25 ? speed : 1.0;
        _deckDurationSec = 0;
        _deckAnalysisResult = null;

        if (!string.IsNullOrWhiteSpace(keyHint) && EarTrainerEngine.TryParseKeyName(keyHint, out var pc, out var isMin))
        {
            _deckLastFretPc = pc;
            _deckPickedMinor = isMin;
        }
        else
        {
            _deckLastFretPc = null;
        }

        _deckPlayer ??= new MediaPlayer();
        _deckPlayer.MediaOpened -= OnDeckMediaOpened;
        _deckPlayer.MediaEnded -= OnDeckMediaEnded;
        _deckPlayer.MediaFailed -= OnDeckMediaFailed;
        _deckPlayer.MediaOpened += OnDeckMediaOpened;
        _deckPlayer.MediaEnded += OnDeckMediaEnded;
        _deckPlayer.MediaFailed += OnDeckMediaFailed;

        try
        {
            _deckPlayer.Open(new Uri(Path.GetFullPath(path)));
            _deckPlayer.SpeedRatio = _deckSpeed;
            if (_deckLoopEnabled && _deckLoopA.HasValue)
                _deckPlayer.Position = TimeSpan.FromSeconds(_deckLoopA.Value);

            if (_deckEmptyDropZone is not null)
                _deckEmptyDropZone.Visibility = Visibility.Collapsed;
            if (_deckFileText is not null)
            {
                _deckFileText.Text = FormatCurrentDeckFileLabel();
                _deckFileText.Visibility = Visibility.Visible;
            }
            if (_deckModeToggleBtn is not null)
                _deckModeToggleBtn.Content = _deckPickedMinor ? "调式：小调" : "调式：大调";

            UpdateDeckSpeedStyles();
            RefreshDeckLoopStatus();
            RefreshDeckFretHint();
            RenderDeckAnalysisResult();
            _setStatus(_deckActiveTrack is not null
                ? $"已加载托管曲目「{_deckActiveTrack.Title}」（A–B 循环与定调记录已自动同步到 SQLite）"
                : $"已加载本地曲目：{Path.GetFileName(path)}");
        }
        catch (Exception ex)
        {
            _setStatus($"音频加载失败：{ex.Message}");
        }
    }

    private void OnDeckMediaFailed(object? sender, ExceptionEventArgs e)
    {
        _deckIsPlaying = false;
        _deckTimer.Stop();
        if (_deckPlayPauseBtn is not null)
            _deckPlayPauseBtn.Content = "▶ 播放原曲";
        _setStatus($"音频无法解码播放（可能是加密或损坏格式）：{e.ErrorException?.Message ?? "未知格式"}");
    }

    private void PersistActiveDeckTrackState()
    {
        var store = _getStore?.Invoke();
        if (store is null || _deckActiveTrack is null) return;

        var userKeyText = "";
        if (_deckLastFretPc.HasValue)
        {
            var pf = MusicTheoryCatalog.PreferFlatsForTonic(_deckLastFretPc.Value);
            userKeyText = $"{MusicTheoryCatalog.NoteName(_deckLastFretPc.Value, pf)} {(_deckPickedMinor ? "小调" : "大调")}";
        }

        var detected = _deckAnalysisResult is { Success: true, Candidates.Count: > 0 }
            ? _deckAnalysisResult.Candidates[0].DisplayName
            : _deckActiveTrack.DetectedKey;

        _deckActiveTrack = _deckActiveTrack with
        {
            LoopASec = _deckLoopA,
            LoopBSec = _deckLoopB,
            SpeedRatio = _deckSpeed,
            DetectedKey = detected,
            UserKey = userKeyText,
            IsMinor = _deckPickedMinor,
            LastPlayedAt = DateTime.Now
        };
        store.MediaAssets.SaveDeckTrack(_deckActiveTrack);
        if (_deckFileText is not null)
            _deckFileText.Text = FormatCurrentDeckFileLabel();
        RebuildSavedDeckTracksStrip();
    }

    private void ScrubDeckSeconds(double deltaSeconds)
    {
        if (_deckPlayer is null || _deckDurationSec <= 0) return;
        var next = Math.Clamp(_deckPlayer.Position.TotalSeconds + deltaSeconds, 0, _deckDurationSec);
        _deckPlayer.Position = TimeSpan.FromSeconds(next);
        if (_deckSeekSlider is not null)
            _deckSeekSlider.Value = next;
        if (_deckTimeText is not null)
            _deckTimeText.Text = FormatDeckTime();
    }

    private void UpdateDeckLoopRangeVisual()
    {
        if (_deckLoopTrackGrid is null || _deckLoopRangeBar is null) return;
        var width = _deckLoopTrackGrid.ActualWidth;
        if (width <= 4 || _deckDurationSec <= 0 || !_deckLoopA.HasValue)
        {
            _deckLoopRangeBar.Visibility = Visibility.Collapsed;
            return;
        }

        var startRatio = Math.Clamp(_deckLoopA.Value / _deckDurationSec, 0, 1);
        var endSec = _deckLoopB ?? Math.Min(_deckDurationSec, _deckLoopA.Value + 2.0);
        var endRatio = Math.Clamp(endSec / _deckDurationSec, startRatio, 1);

        var leftPx = startRatio * width;
        var barWidth = Math.Max(8, (endRatio - startRatio) * width);
        _deckLoopRangeBar.Margin = new Thickness(leftPx, 0, 0, 0);
        _deckLoopRangeBar.Width = Math.Min(barWidth, Math.Max(0, width - leftPx));
        _deckLoopRangeBar.Background = _deckLoopEnabled
            ? AppDialogs.AccentBrush
            : new SolidColorBrush(Color.FromRgb(217, 119, 6));
        _deckLoopRangeBar.Visibility = Visibility.Visible;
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
        UpdateDeckLoopRangeVisual();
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
        PersistActiveDeckTrackState();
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
        if (_deckLoopStatusText is not null)
        {
            if (_deckLoopEnabled && _deckLoopA.HasValue && _deckLoopB.HasValue)
                _deckLoopStatusText.Text = $"🔁 A–B 循环中：{TimeSpan.FromSeconds(_deckLoopA.Value):mm\\:ss} → {TimeSpan.FromSeconds(_deckLoopB.Value):mm\\:ss}";
            else if (_deckLoopA.HasValue)
                _deckLoopStatusText.Text = $"已设 A 点：{TimeSpan.FromSeconds(_deckLoopA.Value):mm\\:ss}（再点「设为 B 点并循环」）";
            else
                _deckLoopStatusText.Text = "提示：听到副歌时点「设为 A 点 / B 点」可循环并自动保存点位";
        }
        UpdateDeckLoopRangeVisual();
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
        PersistActiveDeckTrackState();
    }

    private async void RunDeckKeyAnalysisAsync()
    {
        if (_deckAnalyzing || _disposed) return;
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

        var analyzedPath = _deckFilePath;
        try
        {
            var result = await Task.Run(() => EarTrainerEngine.AnalyzeAudioFile(analyzedPath));
            if (_disposed) return;

            // Discard stale result if the user switched tracks or cleared the deck while analyzing
            if (!string.Equals(_deckFilePath, analyzedPath, StringComparison.OrdinalIgnoreCase))
                return;

            _deckAnalysisResult = result;
            if (result.Success && result.Candidates.Count > 0)
            {
                _deckLastFretPc = result.Candidates[0].TonicPitch;
                _deckPickedMinor = result.Candidates[0].IsMinor;
                if (_deckModeToggleBtn is not null)
                    _deckModeToggleBtn.Content = _deckPickedMinor ? "调式：小调" : "调式：大调";
                RefreshDeckFretHint();
                PersistActiveDeckTrackState();
            }
            RenderDeckAnalysisResult();
        }
        catch (Exception ex)
        {
            if (!_disposed)
                _setStatus($"调性分析失败：{ex.Message}");
        }
        finally
        {
            _deckAnalyzing = false;
            if (!_disposed && _deckAnalyzeBtn is not null)
            {
                _deckAnalyzeBtn.IsEnabled = true;
                _deckAnalyzeBtn.Content = "🔍 自动检测参考调性";
            }
        }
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
                    if (_deckModeToggleBtn is not null)
                        _deckModeToggleBtn.Content = _deckPickedMinor ? "调式：小调" : "调式：大调";
                    RefreshDeckFretHint();
                    PersistActiveDeckTrackState();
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
