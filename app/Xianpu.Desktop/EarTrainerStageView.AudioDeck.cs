using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop;

public sealed partial class EarTrainerStageView
{
    private readonly WinAudioDeckBackend _deckBackend = new();
    private readonly DispatcherTimer _deckTimer = new();
    private string _deckFilePath = "";
    private AudioDeckTrackRecord? _deckActiveTrack;
    private bool _deckDraggingSlider;
    private double _deckDurationSec;
    private double _deckSpeed = 1.0;
    private double _deckVolume = 0.92;
    private double? _deckLoopA;
    private double? _deckLoopB;
    private bool _deckLoopEnabled;
    private int? _deckLastFretPc;
    private bool _deckPickedMinor;
    private AudioKeyEstimateResult? _deckAnalysisResult;
    private bool _deckAnalyzing;
    private int _deckAnalysisGeneration;
    private bool _deckImporting;
    private string _deckSearchQuery = "";
    private string _deckErrorMessage = "";

    // Master-Detail Deck UI references
    private TextBlock? _deckLibraryCountText;
    private StackPanel? _deckTrackListPanel;
    private TextBox? _deckSearchBox;
    private Border? _deckEmptyDropZone;
    private StackPanel? _deckActiveWorkspaceStack;
    private TextBlock? _deckFileText;
    private TextBlock? _deckFileMetaText;
    private Border? _deckErrorBanner;
    private TextBlock? _deckErrorText;
    private Button? _deckPlayPauseBtn;
    private Slider? _deckSeekSlider;
    private Slider? _deckVolumeSlider;
    private Grid? _deckLoopTrackGrid;
    private Border? _deckLoopRangeBar;
    private TextBlock? _deckTimeText;
    private TextBlock? _deckLoopStatusText;
    private TextBlock? _deckFretHintText;
    private StackPanel? _deckAnalysisHost;
    private Button? _deckAnalyzeBtn;
    private Button? _deckModeToggleBtn;
    private readonly Dictionary<double, Button> _deckSpeedBtns = [];

    private void InitAudioDeckTimer()
    {
        _deckTimer.Interval = TimeSpan.FromMilliseconds(120);
        _deckTimer.Tick += OnDeckTimerTick;

        _deckBackend.MediaReady += OnDeckBackendMediaReady;
        _deckBackend.MediaEnded += OnDeckBackendMediaEnded;
        _deckBackend.MediaError += OnDeckBackendMediaError;
    }

    private void DisposeAudioDeck()
    {
        _deckTimer.Stop();
        _deckBackend.Dispose();
    }

    private void StopAudioDeckPlayback()
    {
        if (_deckBackend.IsPlayingOrPending)
        {
            _deckBackend.Pause();
            _deckTimer.Stop();
            if (_deckPlayPauseBtn is not null)
                _deckPlayPauseBtn.Content = "▶ 播放原曲";
        }
    }

    internal void ResetAudioDeckForLibraryChange()
    {
        _deckAnalysisGeneration++;
        StopAudioDeckPlayback();
        _deckTimer.Stop();
        _deckBackend.Close();
        _deckActiveTrack = null;
        _deckFilePath = "";
        _deckAnalysisResult = null;
        _deckDurationSec = 0;
        _deckLoopA = null;
        _deckLoopB = null;
        _deckLoopEnabled = false;
        _deckLastFretPc = null;
        _deckErrorMessage = "";
        if (_mode == EarTrainerMode.RealSongDeck)
            BuildRealSongKeyDeckUi();
    }

    private void BuildRealSongKeyDeckUi()
    {
        _questionTitleText.Text = "真歌定调工作台（托管歌曲库 · A–B 副歌循环 · 原生色度定调）";
        _questionSubText.Text = "导入 MP3 / FLAC / WAV / M4A / AAC 自动按内容去重托管到软件资源库；左侧随时切歌，右侧一键慢放、框选副歌循环、点上方 2D 指板叠音定调！";

        _replayBarWrap.Children.Clear();
        _workspacePanel.Children.Clear();
        _deckSpeedBtns.Clear();

        // Master-Detail 2-Column Layout (consistent with Theory Notebook & Lessons)
        var outerGrid = new Grid
        {
            AllowDrop = true
        };
        outerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(252) });
        outerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(14) });
        outerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        // ─── LEFT SIDEBAR: Managed Real-Song Track Library ───────────────────────
        var sidebarCard = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(10, 10, 10, 10)
        };

        var leftGrid = new Grid();
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        // Row 0: Header + Import Button
        var libHeaderDock = new DockPanel { Margin = new Thickness(2, 0, 2, 8) };
        var importBtn = CreatePillBtn("＋ 导入歌曲", isPrimary: true,
            toolTip: "导入本地 MP3 / FLAC / WAV / M4A / AAC（支持多选，自动去重托管入库）");
        importBtn.Padding = new Thickness(10, 4, 10, 4);
        importBtn.FontSize = 11.5;
        importBtn.Click += (_, _) => OpenLocalAudioFileDialog();
        DockPanel.SetDock(importBtn, Dock.Right);
        libHeaderDock.Children.Add(importBtn);

        _deckLibraryCountText = new TextBlock
        {
            Text = "真歌库",
            FontSize = 12.5,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        libHeaderDock.Children.Add(_deckLibraryCountText);
        Grid.SetRow(libHeaderDock, 0);
        leftGrid.Children.Add(libHeaderDock);

        // Row 1: Quick Search Filter Box
        var searchBorder = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(7),
            Padding = new Thickness(8, 4, 8, 4),
            Margin = new Thickness(0, 0, 0, 8)
        };
        var searchDock = new DockPanel();
        var searchIcon = AppDialogs.CreateFluentIcon(Wpf.Ui.Controls.SymbolRegular.Search24, 13, AppDialogs.MutedBrush);
        searchIcon.Margin = new Thickness(0, 0, 5, 0);
        searchDock.Children.Add(searchIcon);
        var searchInputGrid = new Grid();
        var searchPlaceholder = new TextBlock
        {
            Text = "搜索歌名或调号...",
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(3, 0, 0, 0),
            IsHitTestVisible = false,
            Visibility = string.IsNullOrEmpty(_deckSearchQuery) ? Visibility.Visible : Visibility.Collapsed
        };
        _deckSearchBox = new TextBox
        {
            Text = _deckSearchQuery,
            FontSize = 11.5,
            BorderThickness = new Thickness(0),
            Background = Brushes.Transparent,
            Foreground = AppDialogs.BodyBrush,
            VerticalContentAlignment = VerticalAlignment.Center,
            Tag = "搜索歌名或调号..."
        };
        _deckSearchBox.TextChanged += (_, _) =>
        {
            _deckSearchQuery = _deckSearchBox.Text.Trim();
            searchPlaceholder.Visibility = string.IsNullOrEmpty(_deckSearchBox.Text) ? Visibility.Visible : Visibility.Collapsed;
            RebuildSavedDeckTracksList();
        };
        _deckSearchBox.PreviewKeyDown += (_, e) =>
        {
            if (e.Key == Key.Escape)
            {
                Keyboard.ClearFocus();
                e.Handled = true;
            }
        };
        searchInputGrid.Children.Add(searchPlaceholder);
        searchInputGrid.Children.Add(_deckSearchBox);
        searchDock.Children.Add(searchInputGrid);
        searchBorder.Child = searchDock;
        Grid.SetRow(searchBorder, 1);
        leftGrid.Children.Add(searchBorder);

        // Row 3: Scrollable Vertical Track Cards
        _deckTrackListPanel = new StackPanel();
        var listScroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            MaxHeight = 360,
            MinHeight = 230,
            Content = _deckTrackListPanel
        };
        Grid.SetRow(listScroll, 3);
        leftGrid.Children.Add(listScroll);

        sidebarCard.Child = leftGrid;
        Grid.SetColumn(sidebarCard, 0);
        outerGrid.Children.Add(sidebarCard);

        // ─── RIGHT WORKSPACE: Active Song Transport, A–B Loop & Key Finder ───────
        var rightCard = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(16, 14, 16, 14)
        };

        // Drag-and-drop highlight on the entire outerGrid
        outerGrid.DragEnter += (_, e) =>
        {
            if (e.Data.GetDataPresent(DataFormats.FileDrop))
            {
                rightCard.Background = SoftHoverBg;
                rightCard.BorderBrush = AppDialogs.AccentBrush;
            }
        };
        outerGrid.DragLeave += (_, _) =>
        {
            rightCard.Background = SoftSurface;
            rightCard.BorderBrush = CardBorder;
        };
        outerGrid.DragOver += (_, e) =>
        {
            e.Effects = e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
            e.Handled = true;
        };
        outerGrid.Drop += (_, e) =>
        {
            rightCard.Background = SoftSurface;
            rightCard.BorderBrush = CardBorder;
            if (e.Data.GetData(DataFormats.FileDrop) is string[] { Length: > 0 } files)
            {
                e.Handled = true;
                ImportAndLoadMultipleAudioFiles(files);
            }
        };

        var rightRoot = new StackPanel();

        // Inline Error / Format Diagnostic Banner (visible directly inside card if playback/import fails!)
        _deckErrorBanner = new Border
        {
            Visibility = string.IsNullOrEmpty(_deckErrorMessage) ? Visibility.Collapsed : Visibility.Visible,
            Background = WrongCardBg,
            BorderBrush = WrongCardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(0, 0, 0, 10)
        };
        _deckErrorText = new TextBlock
        {
            Text = _deckErrorMessage,
            FontSize = 12,
            Foreground = AppDialogs.DangerBrush,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 18
        };
        _deckErrorBanner.Child = _deckErrorText;
        rightRoot.Children.Add(_deckErrorBanner);

        // Empty-state drop zone (shown when no track is currently loaded)
        _deckEmptyDropZone = new Border
        {
            Visibility = string.IsNullOrEmpty(_deckFilePath) ? Visibility.Visible : Visibility.Collapsed,
            Background = Brushes.White,
            BorderBrush = SoftHoverBorder,
            BorderThickness = new Thickness(1.4),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(24, 38, 24, 38),
            Cursor = Cursors.Hand
        };
        _deckEmptyDropZone.MouseLeftButtonUp += (_, _) => OpenLocalAudioFileDialog();
        var emptyStack = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
        emptyStack.Children.Add(new TextBlock
        {
            Text = "点击此处或将 MP3 / FLAC / WAV / M4A 歌曲拖入工作台",
            FontSize = 14,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            HorizontalAlignment = HorizontalAlignment.Center,
            TextWrapping = TextWrapping.Wrap
        });
        emptyStack.Children.Add(new TextBlock
        {
            Text = "支持一次拖入多首歌曲 · 自动去重托管入库 · 记住每首歌的 A–B 副歌循环点与定调结果",
            FontSize = 12,
            Foreground = AppDialogs.MutedBrush,
            HorizontalAlignment = HorizontalAlignment.Center,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 6, 0, 0)
        });
        _deckEmptyDropZone.Child = emptyStack;
        rightRoot.Children.Add(_deckEmptyDropZone);

        // Active Song Player & Key-Finding Controls (shown when a track is loaded)
        _deckActiveWorkspaceStack = new StackPanel
        {
            Visibility = string.IsNullOrEmpty(_deckFilePath) ? Visibility.Collapsed : Visibility.Visible
        };

        // 1. Song Title Header + Auto Chroma Key Detect Button
        var songHeaderCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(14, 10, 14, 10),
            Margin = new Thickness(0, 0, 0, 10)
        };
        var songHeaderDock = new DockPanel();
        _deckAnalyzeBtn = CreatePillBtn("自动检测参考调性", isPrimary: false,
            toolTip: "内置 Windows Media Foundation 原生解码 + 12 音色度相关性算法，无需安装任何插件即可分析 MP3 / FLAC / WAV / M4A 的参考大/小调",
            icon: Wpf.Ui.Controls.SymbolRegular.Search24);
        _deckAnalyzeBtn.VerticalAlignment = VerticalAlignment.Center;
        _deckAnalyzeBtn.Margin = new Thickness(10, 0, 0, 0);
        _deckAnalyzeBtn.Click += (_, _) => RunDeckKeyAnalysisAsync();
        DockPanel.SetDock(_deckAnalyzeBtn, Dock.Right);
        songHeaderDock.Children.Add(_deckAnalyzeBtn);

        var songTitleStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        _deckFileText = new TextBlock
        {
            Text = FormatCurrentDeckTitle(),
            FontSize = 14,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        _deckFileMetaText = new TextBlock
        {
            Text = FormatCurrentDeckMeta(),
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 3, 0, 0),
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        songTitleStack.Children.Add(_deckFileText);
        songTitleStack.Children.Add(_deckFileMetaText);
        songHeaderDock.Children.Add(songTitleStack);
        songHeaderCard.Child = songHeaderDock;
        _deckActiveWorkspaceStack.Children.Add(songHeaderCard);

        // 2. Transport + Seek Slider + Volume + A–B Loop Controls Card
        var playerBox = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(14, 12, 14, 12),
            Margin = new Thickness(0, 0, 0, 10)
        };
        var playerStack = new StackPanel();

        var transportDock = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
        var leftTransport = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 12, 0)
        };

        var back5Btn = CreatePillBtn("« -5s", isPrimary: false, toolTip: "后退 5 秒");
        back5Btn.Padding = new Thickness(9, 5, 9, 5);
        back5Btn.Margin = new Thickness(0, 0, 6, 0);
        back5Btn.Click += (_, _) => ScrubDeckSeconds(-5);

        _deckPlayPauseBtn = CreatePillBtn(_deckBackend.IsPlaying ? "⏸ 暂停" : "▶ 播放原曲", isPrimary: true);
        _deckPlayPauseBtn.Padding = new Thickness(14, 5, 14, 5);
        _deckPlayPauseBtn.Margin = new Thickness(0, 0, 6, 0);
        _deckPlayPauseBtn.Click += (_, _) => ToggleDeckPlayPause();

        var fwd5Btn = CreatePillBtn("+5s »", isPrimary: false, toolTip: "前进 5 秒");
        fwd5Btn.Padding = new Thickness(9, 5, 9, 5);
        fwd5Btn.Click += (_, _) => ScrubDeckSeconds(5);

        leftTransport.Children.Add(back5Btn);
        leftTransport.Children.Add(_deckPlayPauseBtn);
        leftTransport.Children.Add(fwd5Btn);
        DockPanel.SetDock(leftTransport, Dock.Left);
        transportDock.Children.Add(leftTransport);

        // Right: Time Counter + Volume Slider
        var rightTimeVol = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(10, 0, 0, 0)
        };
        _deckTimeText = new TextBlock
        {
            Text = FormatDeckTime(),
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            MinWidth = 94
        };
        rightTimeVol.Children.Add(_deckTimeText);

        var volIcon = AppDialogs.CreateFluentIcon(Wpf.Ui.Controls.SymbolRegular.Speaker224, 14, AppDialogs.MutedBrush);
        volIcon.Margin = new Thickness(8, 0, 4, 0);
        rightTimeVol.Children.Add(volIcon);
        _deckVolumeSlider = new Slider
        {
            Minimum = 0,
            Maximum = 1.0,
            Value = _deckVolume,
            Width = 68,
            VerticalAlignment = VerticalAlignment.Center,
            IsMoveToPointEnabled = true,
            ToolTip = "调节原曲音量（方便与上方吉他指板试弹音量平衡）"
        };
        _deckVolumeSlider.ValueChanged += (_, _) =>
        {
            _deckVolume = _deckVolumeSlider.Value;
            _deckBackend.Volume = _deckVolume;
        };
        rightTimeVol.Children.Add(_deckVolumeSlider);

        DockPanel.SetDock(rightTimeVol, Dock.Right);
        transportDock.Children.Add(rightTimeVol);

        // Center: Seek Slider + Visual A–B Loop Track
        var sliderStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        _deckSeekSlider = new Slider
        {
            Minimum = 0,
            Maximum = Math.Max(1, _deckDurationSec),
            Value = Math.Clamp(_deckBackend.PositionSeconds, 0, Math.Max(1, _deckDurationSec)),
            VerticalAlignment = VerticalAlignment.Center,
            IsMoveToPointEnabled = true
        };
        _deckSeekSlider.AddHandler(Thumb.DragStartedEvent, new DragStartedEventHandler((_, _) => _deckDraggingSlider = true));
        _deckSeekSlider.AddHandler(Thumb.DragCompletedEvent, new DragCompletedEventHandler((_, _) =>
        {
            _deckDraggingSlider = false;
            if (_deckDurationSec > 0)
            {
                _deckBackend.Seek(_deckSeekSlider.Value);
                if (_deckTimeText is not null)
                    _deckTimeText.Text = FormatDeckTime();
            }
        }));
        _deckSeekSlider.PreviewMouseLeftButtonUp += (_, _) =>
        {
            if (!_deckDraggingSlider && _deckDurationSec > 0)
            {
                _deckBackend.Seek(_deckSeekSlider.Value);
                if (_deckTimeText is not null)
                    _deckTimeText.Text = FormatDeckTime();
            }
        };
        sliderStack.Children.Add(_deckSeekSlider);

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
        playerStack.Children.Add(transportDock);

        // Speed + A–B Loop Row
        var ctrlWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        var speedSeg = CreateSegContainer();
        speedSeg.Margin = new Thickness(0, 2, 10, 2);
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
        setABtn.Padding = new Thickness(10, 4, 10, 4);
        setABtn.Margin = new Thickness(0, 2, 6, 2);
        setABtn.Click += (_, _) =>
        {
            if (!_deckBackend.HasMedia) return;
            _deckLoopA = _deckBackend.PositionSeconds;
            if (_deckLoopB.HasValue && _deckLoopB <= _deckLoopA + 0.5)
            {
                _deckLoopB = null;
                _deckLoopEnabled = false;
            }
            RefreshDeckLoopStatus();
            PersistActiveDeckTrackState(refreshSidebar: false);
        };
        ctrlWrap.Children.Add(setABtn);

        var setBBtn = CreatePillBtn("设为 B 点并循环", isPrimary: false);
        setBBtn.Padding = new Thickness(10, 4, 10, 4);
        setBBtn.Margin = new Thickness(0, 2, 6, 2);
        setBBtn.Click += (_, _) =>
        {
            if (!_deckBackend.HasMedia) return;
            var pos = _deckBackend.PositionSeconds;
            _deckLoopA ??= Math.Max(0, pos - 12);
            if (_deckDurationSec > 2.0 && _deckLoopA.Value >= _deckDurationSec - 1.5)
                _deckLoopA = Math.Max(0, _deckDurationSec - 6.0);
            if (pos <= _deckLoopA.Value + 1.5)
                _deckLoopB = _deckDurationSec > 0 ? Math.Min(_deckDurationSec, _deckLoopA.Value + 12) : _deckLoopA.Value + 12;
            else
                _deckLoopB = pos;
            if (_deckLoopB.Value - _deckLoopA.Value < 1.5)
            {
                _deckLoopEnabled = false;
                RefreshDeckLoopStatus();
                _setStatus("选段过短（至少需 1.5 秒），请延后设置 B 点。");
                return;
            }
            _deckLoopEnabled = true;
            _deckBackend.Seek(_deckLoopA.Value);
            if (_deckTimeText is not null)
                _deckTimeText.Text = FormatDeckTime();
            RefreshDeckLoopStatus();
            PersistActiveDeckTrackState(refreshSidebar: false);
        };
        ctrlWrap.Children.Add(setBBtn);

        var clearLoopBtn = CreatePillBtn("清除循环", isPrimary: false);
        clearLoopBtn.Padding = new Thickness(10, 4, 10, 4);
        clearLoopBtn.Margin = new Thickness(0, 2, 10, 2);
        clearLoopBtn.Click += (_, _) =>
        {
            _deckLoopA = null;
            _deckLoopB = null;
            _deckLoopEnabled = false;
            RefreshDeckLoopStatus();
            PersistActiveDeckTrackState(refreshSidebar: false);
        };
        ctrlWrap.Children.Add(clearLoopBtn);

        _deckLoopStatusText = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 2, 0, 2)
        };
        RefreshDeckLoopStatus();
        ctrlWrap.Children.Add(_deckLoopStatusText);
        playerStack.Children.Add(ctrlWrap);

        playerBox.Child = playerStack;
        _deckActiveWorkspaceStack.Children.Add(playerBox);

        // 3. Live Fretboard Tonic-Picking & Apply Bar
        var fretBox = new Border
        {
            Background = WarmPaperBg,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(14, 9, 14, 9),
            Margin = new Thickness(0, 0, 0, 10)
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
            PersistActiveDeckTrackState(refreshSidebar: true);
        };
        applyWrap.Children.Add(_deckModeToggleBtn);

        var applyToFretBtn = CreatePillBtn("同步此调号到指板", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.Pin24);
        applyToFretBtn.Click += (_, _) =>
        {
            if (!_deckLastFretPc.HasValue)
            {
                _setStatus("请先在上方 2D 指板上点选你听出的主音「1」，或点右上角「自动检测参考调性」！");
                return;
            }
            PersistActiveDeckTrackState(refreshSidebar: true);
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
        _deckActiveWorkspaceStack.Children.Add(fretBox);

        // 3.5 Musician Workflow Bridge: Bind Track to Current Song OR Create New Song from Deck
        if (_onBindDeckTrackToCurrentSong is not null || _onCreateSongFromDeckTrack is not null)
        {
            var bridgeBox = new Border
            {
                Background = AppDialogs.AccentLightBrush,
                BorderBrush = SoftHoverBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(14, 9, 14, 9),
                Margin = new Thickness(0, 0, 0, 10)
            };
            var bridgeDock = new DockPanel();
            var bridgeBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            if (_onBindDeckTrackToCurrentSong is not null)
            {
                var bindBtn = CreatePillBtn("绑定到当前曲谱", isPrimary: false,
                    toolTip: "把当前原曲、A–B 副歌循环与倍速直接绑定为当前曲谱的「上琴练曲」专属伴奏（并按需同步调号）",
                    icon: Wpf.Ui.Controls.SymbolRegular.Link24);
                bindBtn.Margin = new Thickness(0, 0, 8, 0);
                bindBtn.Click += (_, _) => TriggerDeckSongBridge(createNew: false);
                bridgeBtns.Children.Add(bindBtn);
            }

            if (_onCreateSongFromDeckTrack is not null)
            {
                var createBtn = CreatePillBtn("以此调号+伴奏新建曲谱", isPrimary: true,
                    toolTip: "按当前原曲歌名、定调结果与 A–B 循环直接新建一张曲谱并自动绑定本伴奏，立即进入「写谱编曲」",
                    icon: Wpf.Ui.Controls.SymbolRegular.Sparkle24);
                createBtn.Click += (_, _) => TriggerDeckSongBridge(createNew: true);
                bridgeBtns.Children.Add(createBtn);
            }

            DockPanel.SetDock(bridgeBtns, Dock.Right);
            bridgeDock.Children.Add(bridgeBtns);

            bridgeDock.Children.Add(new TextBlock
            {
                Text = "扒谱闭环：测出调号、标好副歌 A–B 后，可一键绑定到曲谱直接切去「上琴练曲」慢速跟练。",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.AccentHoverBrush,
                VerticalAlignment = VerticalAlignment.Center,
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 0, 10, 0)
            });

            bridgeBox.Child = bridgeDock;
            _deckActiveWorkspaceStack.Children.Add(bridgeBox);
        }

        // 4. Auto Key Analysis Result Area (Top-3 candidates + 12-bin Chroma bar)
        _deckAnalysisHost = new StackPanel();
        RenderDeckAnalysisResult();
        _deckActiveWorkspaceStack.Children.Add(_deckAnalysisHost);

        rightRoot.Children.Add(_deckActiveWorkspaceStack);
        rightCard.Child = rightRoot;
        Grid.SetColumn(rightCard, 2);
        outerGrid.Children.Add(rightCard);

        _workspacePanel.Children.Add(outerGrid);

        // Auto-select the most recently played track on first entry so the workspace isn't blank when tracks exist
        if (string.IsNullOrEmpty(_deckFilePath))
        {
            var latest = _getStore?.Invoke()?.MediaAssets.ListDeckTracks().FirstOrDefault();
            if (latest is not null)
                LoadManagedDeckTrack(latest, autoPlay: false);
        }

        RebuildSavedDeckTracksList();
    }

    private string FormatCurrentDeckTitle()
    {
        if (_deckActiveTrack is not null)
            return _deckActiveTrack.Title;
        return string.IsNullOrEmpty(_deckFilePath)
            ? "未选择曲目"
            : Path.GetFileNameWithoutExtension(_deckFilePath);
    }

    private string FormatCurrentDeckMeta()
    {
        if (_deckActiveTrack is not null)
        {
            var parts = new List<string>();
            if (!string.IsNullOrWhiteSpace(_deckActiveTrack.UserKey))
                parts.Add($"已定调：{_deckActiveTrack.UserKey}");
            else if (!string.IsNullOrWhiteSpace(_deckActiveTrack.DetectedKey))
                parts.Add($"算法参考：{_deckActiveTrack.DetectedKey}");
            else
                parts.Add("待定调（播放时点上方指板找主音，或点右侧自动检测）");

            if (_deckActiveTrack.SizeBytes > 0)
                parts.Add($"{_deckActiveTrack.SizeBytes / (1024.0 * 1024.0):0.1} MB · 已托管入库");
            return string.Join("  ·  ", parts);
        }

        return string.IsNullOrEmpty(_deckFilePath) ? "" : Path.GetFileName(_deckFilePath);
    }

    private void RebuildSavedDeckTracksList()
    {
        if (_deckTrackListPanel is null) return;
        _deckTrackListPanel.Children.Clear();

        var store = _getStore?.Invoke();
        var allTracks = store?.MediaAssets.ListDeckTracks() ?? [];
        if (_deckLibraryCountText is not null)
            _deckLibraryCountText.Text = $"真歌库 ({allTracks.Count})";

        var filtered = string.IsNullOrWhiteSpace(_deckSearchQuery)
            ? allTracks
            : allTracks.Where(t =>
                t.Title.Contains(_deckSearchQuery, StringComparison.OrdinalIgnoreCase) ||
                t.UserKey.Contains(_deckSearchQuery, StringComparison.OrdinalIgnoreCase) ||
                t.DetectedKey.Contains(_deckSearchQuery, StringComparison.OrdinalIgnoreCase)).ToList();

        if (filtered.Count == 0)
        {
            _deckTrackListPanel.Children.Add(new Border
            {
                Background = Brushes.White,
                BorderBrush = CardBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(12, 18, 12, 18),
                Child = new TextBlock
                {
                    Text = allTracks.Count == 0
                        ? "暂未导入真歌。\n点击右上角「＋ 导入歌曲」或把音频拖入右侧即可永久托管保存。"
                        : "没有匹配的曲目。",
                    FontSize = 11.5,
                    Foreground = AppDialogs.MutedBrush,
                    TextWrapping = TextWrapping.Wrap,
                    LineHeight = 18,
                    TextAlignment = TextAlignment.Center
                }
            });
            return;
        }

        foreach (var tr in filtered)
        {
            var item = tr;
            var isCurrent = _deckActiveTrack is not null && string.Equals(_deckActiveTrack.Id, item.Id, StringComparison.Ordinal);
            var keyText = !string.IsNullOrWhiteSpace(item.UserKey)
                ? item.UserKey
                : (!string.IsNullOrWhiteSpace(item.DetectedKey) ? $"参考 {item.DetectedKey}" : "待定调");
            var hasKey = !string.IsNullOrWhiteSpace(item.UserKey) || !string.IsNullOrWhiteSpace(item.DetectedKey);

            var card = new Border
            {
                Background = isCurrent ? AppDialogs.AccentLightBrush : Brushes.White,
                BorderBrush = isCurrent ? AppDialogs.AccentBrush : CardBorder,
                BorderThickness = new Thickness(isCurrent ? 1.5 : 1),
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(10, 7, 8, 7),
                Margin = new Thickness(0, 0, 0, 6),
                Cursor = Cursors.Hand
            };

            var rowDock = new DockPanel();
            var delBtn = new Button
            {
                Content = "×",
                FontSize = 13,
                Foreground = AppDialogs.MutedBrush,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(6, 2, 6, 2),
                VerticalAlignment = VerticalAlignment.Center,
                Cursor = Cursors.Hand,
                ToolTip = "从真歌库移除此曲目",
                Template = BuildRoundedButtonTemplate(WrongCardBg, null, cornerRadius: 6)
            };
            delBtn.Click += (_, e) =>
            {
                e.Handled = true;
                DeleteDeckTrackItem(item);
            };
            DockPanel.SetDock(delBtn, Dock.Right);
            rowDock.Children.Add(delBtn);

            var infoStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            infoStack.Children.Add(new TextBlock
            {
                Text = (isCurrent ? "▶ " : "") + item.Title,
                FontSize = 12,
                FontWeight = isCurrent ? FontWeights.Bold : FontWeights.SemiBold,
                Foreground = isCurrent ? AppDialogs.AccentHoverBrush : AppDialogs.TitleBrush,
                TextTrimming = TextTrimming.CharacterEllipsis,
                ToolTip = item.Title
            });

            var metaRow = new WrapPanel { Margin = new Thickness(0, 3, 0, 0), VerticalAlignment = VerticalAlignment.Center };
            metaRow.Children.Add(new Border
            {
                Background = hasKey ? CorrectCardBg : SegTrackBg,
                CornerRadius = new CornerRadius(4),
                Padding = new Thickness(5, 1, 5, 1),
                Margin = new Thickness(0, 0, 6, 0),
                Child = new TextBlock
                {
                    Text = keyText,
                    FontSize = 10,
                    FontWeight = hasKey ? FontWeights.Bold : FontWeights.Normal,
                    Foreground = hasKey ? AppDialogs.AccentHoverBrush : AppDialogs.MutedBrush
                }
            });

            if (item.LoopASec.HasValue && item.LoopBSec.HasValue)
            {
                metaRow.Children.Add(new TextBlock
                {
                    Text = "↻ A–B",
                    FontSize = 10,
                    Foreground = AppDialogs.MutedBrush,
                    VerticalAlignment = VerticalAlignment.Center
                });
            }

            infoStack.Children.Add(metaRow);
            rowDock.Children.Add(infoStack);
            card.Child = rowDock;

            card.MouseEnter += (_, _) =>
            {
                if (!isCurrent) card.Background = SoftHoverBg;
            };
            card.MouseLeave += (_, _) =>
            {
                if (!isCurrent) card.Background = Brushes.White;
            };
            card.MouseLeftButtonUp += (_, _) => LoadManagedDeckTrack(item, autoPlay: true);

            _deckTrackListPanel.Children.Add(card);
        }
    }

    private void DeleteDeckTrackItem(AudioDeckTrackRecord item)
    {
        var store = _getStore?.Invoke();
        var wasActive = _deckActiveTrack?.Id == item.Id;

        store?.MediaAssets.DeleteDeckTrack(item.Id);

        if (wasActive)
        {
            StopAudioDeckPlayback();
            _deckBackend.Close();
            _deckActiveTrack = null;
            _deckFilePath = "";
            _deckDurationSec = 0;
            _deckLoopA = null;
            _deckLoopB = null;
            _deckLoopEnabled = false;
            _deckAnalysisResult = null;
            ShowDeckError("");

            var nextTrack = store?.MediaAssets.ListDeckTracks().FirstOrDefault();
            if (nextTrack is not null)
            {
                LoadManagedDeckTrack(nextTrack, autoPlay: false);
            }
            else
            {
                if (_deckSeekSlider is not null) _deckSeekSlider.Value = 0;
                if (_deckTimeText is not null) _deckTimeText.Text = FormatDeckTime();
                if (_deckEmptyDropZone is not null) _deckEmptyDropZone.Visibility = Visibility.Visible;
                if (_deckActiveWorkspaceStack is not null) _deckActiveWorkspaceStack.Visibility = Visibility.Collapsed;
                RefreshDeckLoopStatus();
                RenderDeckAnalysisResult();
            }
        }

        RebuildSavedDeckTracksList();
        _setStatus($"已从真歌定调库移除「{item.Title}」。");
    }

    private void OpenLocalAudioFileDialog()
    {
        var dlg = new OpenFileDialog
        {
            Title = "选择要练习定调的本地歌曲（支持多选）",
            Multiselect = true,
            Filter = "音频文件 (*.mp3;*.flac;*.wav;*.m4a;*.aac;*.wma)|*.mp3;*.flac;*.wav;*.m4a;*.aac;*.wma|WAV / FLAC 无损 (*.wav;*.flac)|*.wav;*.flac|所有文件 (*.*)|*.*"
        };
        if (dlg.ShowDialog() == true && dlg.FileNames.Length > 0)
            ImportAndLoadMultipleAudioFiles(dlg.FileNames);
    }

    private async void ImportAndLoadMultipleAudioFiles(IReadOnlyList<string> paths)
    {
        if (_disposed || _deckImporting || paths.Count == 0) return;
        var validPaths = paths.Where(p => !string.IsNullOrWhiteSpace(p) && File.Exists(p)).ToList();
        if (validPaths.Count == 0) return;

        _deckImporting = true;
        ShowDeckError("");
        try
        {
            var store = _getStore?.Invoke();
            if (store is not null)
            {
                AudioDeckTrackRecord? lastImported = null;
                var errors = new List<string>();

                _setStatus(validPaths.Count == 1
                    ? $"正在导入并校验音频：{Path.GetFileName(validPaths[0])} ..."
                    : $"正在批量导入 {validPaths.Count} 首音频...");

                await Task.Run(() =>
                {
                    foreach (var p in validPaths)
                    {
                        try
                        {
                            lastImported = store.MediaAssets.ImportAndRegisterAudioDeckTrack(p);
                        }
                        catch (Exception ex)
                        {
                            errors.Add($"{Path.GetFileName(p)}：{ex.Message}");
                        }
                    }
                });

                if (_disposed) return;

                if (lastImported is not null)
                {
                    LoadManagedDeckTrack(lastImported, autoPlay: true);
                    if (errors.Count > 0)
                    {
                        var errMsg = string.Join("\n", errors);
                        ShowDeckError(errMsg);
                        _setStatus($"部分音频导入失败：{errors[0]}");
                    }
                    return;
                }

                if (errors.Count > 0)
                {
                    var errMsg = string.Join("\n", errors);
                    ShowDeckError(errMsg);
                    _setStatus(errors[0]);
                    return; // Encrypted/invalid file — do not attempt raw open
                }
            }

            if (_disposed) return;
            _deckActiveTrack = null;
            LoadDeckAudioFileCore(validPaths[0], loopA: null, loopB: null, speed: _deckSpeed, keyHint: "", autoPlay: true);
        }
        catch (Exception ex)
        {
            if (!_disposed)
            {
                ShowDeckError($"导入音频失败：{ex.Message}");
                _setStatus($"导入音频失败：{ex.Message}");
            }
        }
        finally
        {
            _deckImporting = false;
        }
    }

    private void LoadManagedDeckTrack(AudioDeckTrackRecord track, bool autoPlay)
    {
        Keyboard.ClearFocus();
        var store = _getStore?.Invoke();
        if (store is null) return;

        var absPath = store.MediaAssets.ResolveAssetPath(track.RelativePath);
        if (!File.Exists(absPath))
        {
            ShowDeckError($"找不到托管音频文件：{track.Title}（路径：{absPath}）");
            return;
        }

        // Verify previously imported file isn't a disguised encrypted NCM/KGM file
        var (isDrm, drmKind, _) = MediaAssetStore.InspectAudioHeader(absPath);
        if (isDrm)
        {
            StopAudioDeckPlayback();
            _deckBackend.Close();
            _deckActiveTrack = null;
            _deckFilePath = "";
            if (_deckEmptyDropZone is not null) _deckEmptyDropZone.Visibility = Visibility.Visible;
            if (_deckActiveWorkspaceStack is not null) _deckActiveWorkspaceStack.Visibility = Visibility.Collapsed;
            ShowDeckError($"「{track.Title}」实为{drmKind}，无法解码播放。请点左侧该曲目右侧的 × 移除后，重新导入标准未加密音频！");
            RebuildSavedDeckTracksList();
            return;
        }

        _deckActiveTrack = track with { LastPlayedAt = DateTime.Now };
        store.MediaAssets.SaveDeckTrack(_deckActiveTrack);

        var keyHint = !string.IsNullOrWhiteSpace(track.UserKey) ? track.UserKey : track.DetectedKey;
        LoadDeckAudioFileCore(absPath, track.LoopASec, track.LoopBSec, track.SpeedRatio, keyHint, autoPlay);
        RebuildSavedDeckTracksList();
    }

    private void LoadDeckAudioFileCore(string path, double? loopA, double? loopB, double speed, string keyHint, bool autoPlay)
    {
        _deckAnalysisGeneration++;
        StopAudioDeckPlayback();
        ShowDeckError("");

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

        if (_deckEmptyDropZone is not null)
            _deckEmptyDropZone.Visibility = Visibility.Collapsed;
        if (_deckActiveWorkspaceStack is not null)
            _deckActiveWorkspaceStack.Visibility = Visibility.Visible;
        if (_deckFileText is not null)
            _deckFileText.Text = FormatCurrentDeckTitle();
        if (_deckFileMetaText is not null)
            _deckFileMetaText.Text = FormatCurrentDeckMeta();
        if (_deckModeToggleBtn is not null)
            _deckModeToggleBtn.Content = _deckPickedMinor ? "调式：小调" : "调式：大调";

        UpdateDeckSpeedStyles();
        RefreshDeckLoopStatus();
        RefreshDeckFretHint();
        RenderDeckAnalysisResult();

        if (_deckSeekSlider is not null)
        {
            _deckSeekSlider.Maximum = 1;
            _deckSeekSlider.Value = 0;
        }

        var initialSeek = _deckLoopEnabled && _deckLoopA.HasValue ? _deckLoopA.Value : (double?)null;
        _deckBackend.Volume = _deckVolume;
        _deckBackend.Open(path, initialSpeed: _deckSpeed, initialSeekSec: initialSeek, autoPlay: autoPlay);
        _deckTimer.Start();

        if (_deckPlayPauseBtn is not null)
            _deckPlayPauseBtn.Content = autoPlay ? "⏸ 暂停" : "▶ 播放原曲";

        if (_deckTimeText is not null)
            _deckTimeText.Text = FormatDeckTime();

        _setStatus(_deckActiveTrack is not null
            ? $"已就绪：「{_deckActiveTrack.Title}」{(autoPlay ? "（正在播放，点上方 2D 指板可叠音找主音）" : "（按 Space 即可播放）")}"
            : $"已加载本地曲目：{Path.GetFileName(path)}");
    }

    private void OnDeckBackendMediaReady(double durationSec)
    {
        if (_disposed) return;
        if (durationSec > 0)
        {
            _deckDurationSec = durationSec;
            if (_deckSeekSlider is not null)
            {
                _deckSeekSlider.Maximum = Math.Max(1, _deckDurationSec);
                _deckSeekSlider.Value = Math.Clamp(_deckBackend.PositionSeconds, 0, Math.Max(1, _deckDurationSec));
            }
            if (!_deckBackend.IsPlaying)
                _deckTimer.Stop();
        }
        if (_deckPlayPauseBtn is not null)
            _deckPlayPauseBtn.Content = _deckBackend.IsPlaying ? "⏸ 暂停" : "▶ 播放原曲";
        if (_deckTimeText is not null)
            _deckTimeText.Text = FormatDeckTime();
        UpdateDeckLoopRangeVisual();
    }

    private void OnDeckBackendMediaEnded()
    {
        if (_disposed) return;
        if (_deckLoopEnabled && _deckLoopA.HasValue)
        {
            _deckBackend.Seek(_deckLoopA.Value);
            _deckBackend.Play();
            return;
        }
        _deckTimer.Stop();
        if (_deckPlayPauseBtn is not null)
            _deckPlayPauseBtn.Content = "▶ 播放原曲";
    }

    private void OnDeckBackendMediaError(string message)
    {
        if (_disposed) return;
        _deckTimer.Stop();
        if (_deckPlayPauseBtn is not null)
            _deckPlayPauseBtn.Content = "▶ 播放原曲";
        ShowDeckError(message);
        _setStatus(message);
    }

    private void ShowDeckError(string message)
    {
        _deckErrorMessage = message ?? "";
        if (_deckErrorBanner is not null && _deckErrorText is not null)
        {
            _deckErrorText.Text = _deckErrorMessage;
            _deckErrorBanner.Visibility = string.IsNullOrWhiteSpace(_deckErrorMessage) ? Visibility.Collapsed : Visibility.Visible;
        }
    }

    private void PersistActiveDeckTrackState(bool refreshSidebar)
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
            _deckFileText.Text = FormatCurrentDeckTitle();
        if (_deckFileMetaText is not null)
            _deckFileMetaText.Text = FormatCurrentDeckMeta();
        if (refreshSidebar)
            RebuildSavedDeckTracksList();
    }

    private void ScrubDeckSeconds(double deltaSeconds)
    {
        if (!_deckBackend.HasMedia) return;
        var max = _deckDurationSec > 0 ? _deckDurationSec : 3600;
        var next = Math.Clamp(_deckBackend.PositionSeconds + deltaSeconds, 0, max);
        _deckBackend.Seek(next);
        if (_deckSeekSlider is not null)
            _deckSeekSlider.Value = Math.Clamp(next, 0, Math.Max(1, _deckDurationSec));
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

    private void ToggleDeckPlayPause()
    {
        if (string.IsNullOrEmpty(_deckFilePath) || !_deckBackend.HasMedia)
        {
            OpenLocalAudioFileDialog();
            return;
        }

        if (_deckBackend.IsPlayingOrPending)
        {
            _deckBackend.Pause();
            _deckTimer.Stop();
            if (_deckPlayPauseBtn is not null)
                _deckPlayPauseBtn.Content = "▶ 播放原曲";
        }
        else
        {
            ShowDeckError("");
            _deckBackend.SpeedRatio = _deckSpeed;
            _deckBackend.Play();
            _deckTimer.Start();
            if (_deckPlayPauseBtn is not null)
                _deckPlayPauseBtn.Content = "⏸ 暂停";
        }
    }

    private void SetDeckSpeed(double speed)
    {
        _deckSpeed = speed;
        _deckBackend.SpeedRatio = speed;
        UpdateDeckSpeedStyles();
        PersistActiveDeckTrackState(refreshSidebar: false);
        if (Math.Abs(speed - 1.0) > 0.01)
            _setStatus($"提示：当前慢放速度 {speed:0.##}x（系统原生播放器会连带降低音高，精确对音定调时请切回 1x 原速）。");
        else
            _setStatus("已恢复 1x 原速原调播放。");
    }

    private void UpdateDeckSpeedStyles()
    {
        foreach (var (sp, btn) in _deckSpeedBtns)
            StyleSegBtn(btn, Math.Abs(sp - _deckSpeed) < 0.01);
    }

    private void OnDeckTimerTick(object? sender, EventArgs e)
    {
        if (!_deckBackend.HasMedia) return;
        _deckBackend.PollTick();

        if (!_deckBackend.IsPlaying) return;
        var pos = _deckBackend.PositionSeconds;

        if (_deckLoopEnabled && _deckLoopA.HasValue && _deckLoopB.HasValue && pos >= _deckLoopB.Value)
        {
            _deckBackend.Seek(_deckLoopA.Value);
            pos = _deckLoopA.Value;
        }

        if (!_deckDraggingSlider && _deckSeekSlider is not null)
            _deckSeekSlider.Value = Math.Clamp(pos, 0, Math.Max(1, _deckDurationSec));
        if (_deckTimeText is not null)
            _deckTimeText.Text = FormatDeckTime();
    }

    private string FormatDeckTime()
    {
        var cur = TimeSpan.FromSeconds(Math.Max(0, _deckBackend.PositionSeconds));
        var tot = TimeSpan.FromSeconds(Math.Max(0, _deckDurationSec));
        return $"{cur:mm\\:ss} / {tot:mm\\:ss}";
    }

    private void RefreshDeckLoopStatus()
    {
        var hasValidLoop = _deckLoopEnabled && _deckLoopA.HasValue && _deckLoopB.HasValue && _deckLoopB.Value - _deckLoopA.Value >= 2.5;
        if (_deckLoopStatusText is not null)
        {
            if (_deckLoopEnabled && _deckLoopA.HasValue && _deckLoopB.HasValue)
                _deckLoopStatusText.Text = $"↻ A–B 循环中：{TimeSpan.FromSeconds(_deckLoopA.Value):mm\\:ss} → {TimeSpan.FromSeconds(_deckLoopB.Value):mm\\:ss}";
            else if (_deckLoopA.HasValue)
                _deckLoopStatusText.Text = $"已设 A 点：{TimeSpan.FromSeconds(_deckLoopA.Value):mm\\:ss}（再点「设为 B 点并循环」）";
            else
                _deckLoopStatusText.Text = "听到副歌时点「设为 A 点 / B 点」自动循环记忆";
        }
        if (_deckAnalyzeBtn is not null && !_deckAnalyzing)
        {
            _deckAnalyzeBtn.Content = AppDialogs.CreateIconLabel(
                Wpf.Ui.Controls.SymbolRegular.Search24,
                hasValidLoop ? "检测 A–B 选段调性" : "自动检测参考调性",
                iconSize: 13);
        }
        UpdateDeckLoopRangeVisual();
    }

    private void RefreshDeckFretHint()
    {
        if (_deckFretHintText is null) return;
        if (!_deckLastFretPc.HasValue)
        {
            _deckFretHintText.Text = "播放原曲时，直接点击上方 2D 吉他指板叠音试弹——找到听起来最稳、能收尾落脚的音，它就是本曲主音「1」。";
            return;
        }
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(_deckLastFretPc.Value);
        var name = MusicTheoryCatalog.NoteName(_deckLastFretPc.Value, pf);
        _deckFretHintText.Text = $"当前指板试定主音：{name} {(_deckPickedMinor ? "小调" : "大调")}（继续点指板可实时更换对比）";
    }

    private void OnRealSongDeckFretClicked(int midi)
    {
        Keyboard.ClearFocus();
        _deckLastFretPc = ((midi % 12) + 12) % 12;
        RefreshDeckFretHint();
        PersistActiveDeckTrackState(refreshSidebar: true);
    }

    private async void RunDeckKeyAnalysisAsync()
    {
        if (_deckAnalyzing || _disposed) return;
        if (string.IsNullOrEmpty(_deckFilePath) || !File.Exists(_deckFilePath))
        {
            _setStatus("请先在左侧选择或导入一首本地音频再检测参考调性！");
            return;
        }

        _deckAnalyzing = true;
        var generation = ++_deckAnalysisGeneration;
        if (_deckAnalyzeBtn is not null)
        {
            _deckAnalyzeBtn.IsEnabled = false;
            _deckAnalyzeBtn.Content = "正在分析色度...";
        }

        var analyzedPath = _deckFilePath;
        var loopA = _deckLoopEnabled ? _deckLoopA : null;
        var loopB = _deckLoopEnabled ? _deckLoopB : null;
        try
        {
            var result = await Task.Run(() => EarTrainerEngine.AnalyzeAudioFile(analyzedPath, loopA, loopB));
            if (_disposed) return;

            if (generation != _deckAnalysisGeneration ||
                !string.Equals(_deckFilePath, analyzedPath, StringComparison.OrdinalIgnoreCase))
                return;

            _deckAnalysisResult = result;
            if (result.Success && result.Candidates.Count > 0)
            {
                var hasConfirmedUserKey = !string.IsNullOrWhiteSpace(_deckActiveTrack?.UserKey) && _deckLastFretPc.HasValue;
                if (!hasConfirmedUserKey)
                {
                    _deckLastFretPc = result.Candidates[0].TonicPitch;
                    _deckPickedMinor = result.Candidates[0].IsMinor;
                    if (_deckModeToggleBtn is not null)
                        _deckModeToggleBtn.Content = _deckPickedMinor ? "调式：小调" : "调式：大调";
                    RefreshDeckFretHint();
                    ApplyKeyToFretboard(result.Candidates[0].TonicPitch, result.Candidates[0].IsMinor);
                }
                PersistActiveDeckTrackState(refreshSidebar: true);
            }
            RenderDeckAnalysisResult();
        }
        catch (Exception ex)
        {
            if (!_disposed)
            {
                ShowDeckError($"调性分析失败：{ex.Message}");
                _setStatus($"调性分析失败：{ex.Message}");
            }
        }
        finally
        {
            _deckAnalyzing = false;
            if (!_disposed && _deckAnalyzeBtn is not null)
            {
                _deckAnalyzeBtn.IsEnabled = true;
                var hasValidLoop = _deckLoopEnabled && _deckLoopA.HasValue && _deckLoopB.HasValue && _deckLoopB.Value - _deckLoopA.Value >= 2.5;
                _deckAnalyzeBtn.Content = AppDialogs.CreateIconLabel(
                    Wpf.Ui.Controls.SymbolRegular.Search24,
                    hasValidLoop ? "检测 A–B 选段调性" : "自动检测参考调性",
                    iconSize: 13);
            }
        }
    }

    private void AuditionCandidateTonicChord(int tonicPitch, bool isMinor)
    {
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonicPitch);
        var chordSym = MusicTheoryCatalog.NoteName(tonicPitch, pf) + (isMinor ? "m" : "");
        var shape = ResolveChordShape(chordSym);
        if (shape is null) return;

        ApplyKeyToFretboard(tonicPitch, isMinor);
        _fretboard.HighlightedChord = shape;
        _fretboard.Refresh();

        var notes = MusicTheoryCatalog.GetChordMidiNotes(shape, _fretboard.Tuning, _fretboard.Capo);
        _audio.PlayChord(notes, arpeggio: false);
        _setStatus($"正在叠听主和弦「{chordSym}」：请对比原曲收尾处是否具有稳定落叶归根感。");
    }

    private void RenderDeckAnalysisResult()
    {
        if (_deckAnalysisHost is null) return;
        _deckAnalysisHost.Children.Clear();
        if (_deckAnalysisResult is null) return;

        var warnTone = !_deckAnalysisResult.Success || _deckAnalysisResult.IsLowConfidence;
        var box = new Border
        {
            Background = warnTone ? new SolidColorBrush(Color.FromRgb(255, 251, 235)) : Brushes.White,
            BorderBrush = warnTone ? new SolidColorBrush(Color.FromRgb(252, 211, 77)) : CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(14, 10, 14, 10)
        };
        var st = new StackPanel();
        var scopeLabel = _deckAnalysisResult.UsedLoopWindow
            ? $"已定向分析 A–B 选段 {_deckAnalysisResult.AnalyzedSeconds:0.0} 秒"
            : $"已扫描全曲 {_deckAnalysisResult.AnalyzedSeconds:0.0} 秒 · 融合高精色度 + 贝斯根音 + 收尾终止式";

        var resultTitleRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 0, 6) };
        var titleIconSym = !_deckAnalysisResult.Success
            ? Wpf.Ui.Controls.SymbolRegular.Info24
            : (_deckAnalysisResult.IsLowConfidence ? Wpf.Ui.Controls.SymbolRegular.ErrorCircle24 : Wpf.Ui.Controls.SymbolRegular.Target24);
        var titleBrush = warnTone ? new SolidColorBrush(Color.FromRgb(180, 83, 9)) : AppDialogs.TitleBrush;
        resultTitleRow.Children.Add(AppDialogs.CreateFluentIcon(titleIconSym, 14, warnTone ? titleBrush : AppDialogs.AccentBrush));
        resultTitleRow.Children.Add(new TextBlock
        {
            Text = _deckAnalysisResult.Success
                ? (_deckAnalysisResult.IsLowConfidence
                    ? $"调性特征偏弱（{scopeLabel}）"
                    : $"多特征参考定调（{scopeLabel}）")
                : "调性检测说明",
            FontSize = 12,
            FontWeight = FontWeights.Bold,
            Foreground = titleBrush,
            Margin = new Thickness(5, 0, 0, 0),
            VerticalAlignment = VerticalAlignment.Center
        });
        st.Children.Add(resultTitleRow);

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
            // Candidate Key Pills
            var candWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 6) };
            for (var i = 0; i < _deckAnalysisResult.Candidates.Count; i++)
            {
                var c = _deckAnalysisResult.Candidates[i];
                var badgePrefix = i == 0
                    ? (_deckAnalysisResult.IsAmbiguousRelativePair ? "⇄ " : "★ ")
                    : (i == 1 && _deckAnalysisResult.IsAmbiguousRelativePair ? "⇄ " : "");
                var btn = CreatePillBtn($"{badgePrefix}{c.DisplayName} ({c.ConfidencePercent}%)", isPrimary: i == 0 && !_deckAnalysisResult.IsLowConfidence);
                btn.Margin = new Thickness(0, 0, 8, 4);
                btn.ToolTip = "点击将此调同步到上方 2D 指板并设为当前曲目定调";
                btn.Click += (_, _) =>
                {
                    _deckLastFretPc = c.TonicPitch;
                    _deckPickedMinor = c.IsMinor;
                    if (_deckModeToggleBtn is not null)
                        _deckModeToggleBtn.Content = _deckPickedMinor ? "调式：小调" : "调式：大调";
                    RefreshDeckFretHint();
                    PersistActiveDeckTrackState(refreshSidebar: true);
                    ApplyKeyToFretboard(c.TonicPitch, c.IsMinor);
                };
                candWrap.Children.Add(btn);
            }
            st.Children.Add(candWrap);

            // 1-Click Acoustic Tonic Chord Ear-Verification Strip (Top 2 candidates)
            var verifyWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8), VerticalAlignment = VerticalAlignment.Center };
            verifyWrap.Children.Add(new TextBlock
            {
                Text = "耳朵终审对比：",
                FontSize = 11,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 6, 4)
            });
            for (var i = 0; i < Math.Min(2, _deckAnalysisResult.Candidates.Count); i++)
            {
                var c = _deckAnalysisResult.Candidates[i];
                var pf = MusicTheoryCatalog.PreferFlatsForTonic(c.TonicPitch);
                var chordSym = MusicTheoryCatalog.NoteName(c.TonicPitch, pf) + (c.IsMinor ? "m" : "");
                var audBtn = CreatePillBtn($"叠听 {chordSym} 主和弦归宿", isPrimary: false,
                    toolTip: $"扫弦试听 {chordSym} 主和弦并在上方指板高亮，边播原曲边听它是否有“彻底收尾回家”的稳定感",
                    icon: Wpf.Ui.Controls.SymbolRegular.Play24);
                audBtn.FontSize = 11;
                audBtn.Padding = new Thickness(9, 3, 9, 3);
                audBtn.Margin = new Thickness(0, 0, 6, 4);
                audBtn.Click += (_, _) => AuditionCandidateTonicChord(c.TonicPitch, c.IsMinor);
                verifyWrap.Children.Add(audBtn);
            }
            st.Children.Add(verifyWrap);

            // Modulation Alert Banner (if mid/late song key change detected!)
            if (!string.IsNullOrWhiteSpace(_deckAnalysisResult.ModulationHint))
            {
                st.Children.Add(new Border
                {
                    Background = new SolidColorBrush(Color.FromRgb(254, 243, 199)),
                    BorderBrush = new SolidColorBrush(Color.FromRgb(245, 158, 11)),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(7),
                    Padding = new Thickness(10, 6, 10, 6),
                    Margin = new Thickness(0, 0, 0, 8),
                    Child = new TextBlock
                    {
                        Text = _deckAnalysisResult.ModulationHint,
                        FontSize = 11.5,
                        FontWeight = FontWeights.SemiBold,
                        Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14)),
                        TextWrapping = TextWrapping.Wrap,
                        LineHeight = 17.5
                    }
                });
            }

            // Anti-Misleading Guitar Teacher Verification Tip
            if (!string.IsNullOrWhiteSpace(_deckAnalysisResult.VerificationTip))
            {
                st.Children.Add(new Border
                {
                    Background = SoftSurface,
                    BorderBrush = CardBorder,
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(7),
                    Padding = new Thickness(10, 7, 10, 7),
                    Margin = new Thickness(0, 0, 0, 8),
                    Child = new TextBlock
                    {
                        Text = _deckAnalysisResult.VerificationTip,
                        FontSize = 11.5,
                        Foreground = AppDialogs.BodyBrush,
                        TextWrapping = TextWrapping.Wrap,
                        LineHeight = 18
                    }
                });
            }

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

    private void TriggerDeckSongBridge(bool createNew)
    {
        if (_deckActiveTrack is null)
        {
            _setStatus("请先导入并选中一首音频曲目。");
            return;
        }

        PersistActiveDeckTrackState(refreshSidebar: false);
        string? resolvedKey = null;
        var resolvedMinor = _deckPickedMinor;

        if (_deckLastFretPc.HasValue)
        {
            var pf = MusicTheoryCatalog.PreferFlatsForTonic(_deckLastFretPc.Value);
            resolvedKey = MusicTheoryCatalog.NoteName(_deckLastFretPc.Value, pf) + (_deckPickedMinor ? "m" : "");
        }
        else if (_deckAnalysisResult is { Candidates.Count: > 0 })
        {
            var top = _deckAnalysisResult.Candidates[0];
            var pf = MusicTheoryCatalog.PreferFlatsForTonic(top.TonicPitch);
            resolvedMinor = top.IsMinor;
            resolvedKey = MusicTheoryCatalog.NoteName(top.TonicPitch, pf) + (top.IsMinor ? "m" : "");
        }
        else if (!string.IsNullOrWhiteSpace(_deckActiveTrack.UserKey))
        {
            resolvedKey = _deckActiveTrack.UserKey.Trim();
            resolvedMinor = _deckActiveTrack.IsMinor;
        }
        else if (!string.IsNullOrWhiteSpace(_deckActiveTrack.DetectedKey))
        {
            resolvedKey = _deckActiveTrack.DetectedKey.Trim();
            resolvedMinor = _deckActiveTrack.IsMinor;
        }

        var snapshot = _deckActiveTrack with
        {
            LoopASec = _deckLoopEnabled ? _deckLoopA : null,
            LoopBSec = _deckLoopEnabled ? _deckLoopB : null,
            SpeedRatio = _deckSpeed,
            UserKey = resolvedKey ?? _deckActiveTrack.UserKey,
            IsMinor = resolvedMinor,
            LastPlayedAt = DateTime.Now
        };

        if (createNew)
            _onCreateSongFromDeckTrack?.Invoke(snapshot, resolvedKey);
        else
            _onBindDeckTrackToCurrentSong?.Invoke(snapshot, resolvedKey);
    }
}
