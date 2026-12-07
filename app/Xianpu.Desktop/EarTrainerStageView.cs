using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace Xianpu.Desktop;

public enum EarTrainerMode
{
    KeyFinder = 0,
    ScaleDegreeHunt = 1,
    ChordQualityQuiz = 2,
    ProgressionTranscriber = 3,
    NonDiatonicRadar = 4,
    RealSongDeck = 5
}

public enum EarStageScope
{
    PureEarTraining = 0,
    RealSongDeckOnly = 1
}

public enum EarDifficulty
{
    Beginner = 0,
    Intermediate = 1,
    Master = 2
}

/// <summary>
/// Interactive Acoustic Guitar Ear-Training &amp; Song-Transcribing Stage ("👂 练耳扒谱室"):
/// - Mode 0: Key &amp; Tonic Finder (Blind Quiz)
/// - Mode 5 (Top Bar #2): Real-Song Key-Finding Deck (Master-Detail Track Library + Dual-Engine Player + Native Chroma Detector)
/// - Mode 1: Scale Degree &amp; Fretboard Note Hunt (Tonic Drone mode + Tendency Resolution playback)
/// - Mode 2: Chord Quality Blind Ear Quiz (Same-root Warmup Strip + Wrong-Answer A/B Comparison Lab)
/// - Mode 3: 4-Bar Chord Progression Transcriber (Full / Bass-Boost / Bass-Only Filter + User Library Real Songs)
/// - Mode 4: Non-Diatonic Color Radar (Bass Filter + Diatonic vs Non-Diatonic A/B Comparison)
/// - Plus: 8-Question Daily 5-Minute Comprehensive Ear Warmup &amp; Per-Mode Accuracy Stats.
/// </summary>
public sealed partial class EarTrainerStageView : UserControl, IDisposable
{
    private static readonly Brush SoftSurface = Freeze(new SolidColorBrush(Color.FromRgb(250, 250, 250)));
    private static readonly Brush CardBorder = Freeze(new SolidColorBrush(Color.FromRgb(228, 228, 231)));
    private static readonly Brush SegTrackBg = Freeze(new SolidColorBrush(Color.FromRgb(244, 244, 245)));
    private static readonly Brush WarmPaperBg = Freeze(new SolidColorBrush(Color.FromRgb(255, 255, 255)));
    private static readonly Brush WarmPaperBorder = Freeze(new SolidColorBrush(Color.FromRgb(239, 239, 241)));
    private static readonly Brush SoftHoverBg = Freeze(new SolidColorBrush(Color.FromRgb(238, 246, 241)));
    private static readonly Brush SoftHoverBorder = Freeze(new SolidColorBrush(Color.FromRgb(188, 218, 199)));
    private static readonly Brush CorrectCardBg = Freeze(new SolidColorBrush(Color.FromRgb(232, 246, 237)));
    private static readonly Brush WrongCardBg = Freeze(new SolidColorBrush(Color.FromRgb(254, 242, 242)));
    private static readonly Brush WrongCardBorder = Freeze(new SolidColorBrush(Color.FromRgb(248, 113, 113)));

    private readonly FretboardCanvas _fretboard;
    private readonly GuitarAudioService _audio;
    private readonly Func<LibraryData?> _getLibrary;
    private readonly Action _onLibraryMutated;
    private readonly Action<List<ProgressionStep>> _exportToProgressionTab;
    private readonly Action<string> _setStatus;
    private readonly Action? _syncTopControlsFromFretboard;
    private readonly Func<LibraryStore?>? _getStore;
    private readonly EarStageScope _scope;
    private readonly Action? _onOpenRealSongDeckPortal;
    private readonly Action<AudioDeckTrackRecord, string?>? _onBindDeckTrackToCurrentSong;
    private readonly Action<AudioDeckTrackRecord, string?>? _onCreateSongFromDeckTrack;
    private readonly Random _rng = new();
    private readonly DispatcherTimer _seqTimer = new();

    private EarTrainerMode _mode = EarTrainerMode.KeyFinder;
    private EarDifficulty _difficulty = EarDifficulty.Beginner;
    private bool _fixedKeyRoot = true;
    private bool _useDroneInDegreeHunt = true;
    private BassFilterMode _bassFilter = BassFilterMode.Full;
    private bool _useLibrarySongsInProgression;
    private int _currentStreak;
    private bool _questionSolved;
    private bool _questionMissedOnce;

    // Daily 5-minute 8-question mixed warmup state
    private bool _warmupActive;
    private int _warmupIndex;
    private int _warmupCorrect;
    private static readonly EarTrainerMode[] WarmupPlan =
    [
        EarTrainerMode.KeyFinder,
        EarTrainerMode.KeyFinder,
        EarTrainerMode.ScaleDegreeHunt,
        EarTrainerMode.ScaleDegreeHunt,
        EarTrainerMode.ChordQualityQuiz,
        EarTrainerMode.ChordQualityQuiz,
        EarTrainerMode.ProgressionTranscriber,
        EarTrainerMode.NonDiatonicRadar
    ];

    // UI Controls
    private readonly Dictionary<EarTrainerMode, Button> _modeBtns = [];
    private readonly Dictionary<EarDifficulty, Button> _diffBtns = [];
    private Border _diffSegBorder = null!;
    private Button _fixedRootToggleBtn = null!;
    private Button _warmupToggleBtn = null!;
    private Border _warmupBanner = null!;
    private TextBlock _warmupBannerText = null!;
    private StackPanel _warmupDotsPanel = null!;
    private WrapPanel _skillRadarWrap = null!;
    private Border _statsPill = null!;
    private TextBlock _statsBadgeText = null!;
    private TextBlock _questionTitleText = null!;
    private TextBlock _questionSubText = null!;
    private TextBlock _shortcutHintText = null!;
    private WrapPanel _replayBarWrap = null!;
    private StackPanel _workspacePanel = null!;
    private Border _feedbackBanner = null!;
    private TextBlock _feedbackTitleText = null!;
    private TextBlock _feedbackBodyText = null!;
    private WrapPanel _feedbackActionsWrap = null!;
    private ChordDiagramView _revealDiagram = null!;
    private Border _revealDiagramBox = null!;
    private Button _nextQuestionBtn = null!;

    // Mode 0 State (Key Finder Blind Quiz)
    private KeyFindChallenge? _keyChallenge;
    private List<(string Roman, string ChordSymbol, ChordShape Shape)> _keyChallengeBars = [];
    private int? _keySelectedTonicPc;
    private bool? _keySelectedMinor;
    private readonly Dictionary<int, Button> _keyTonicBtns = [];
    private Button? _keyMajBtn;
    private Button? _keyMinBtn;

    // Mode 1 State (Scale Degree & Fretboard Hunt)
    private int _targetMidi = 60;
    private int _targetStringIdx = 2;
    private int _targetFret = 5;
    private string _targetDegreeLabel = "1";
    private int _anchorTonicMidi = 48;

    // Mode 2 State (Chord Quality Quiz)
    private int _quizChordRootPc;
    private string _quizChordSuffix = "";
    private string _quizChordSymbol = "C";
    private string _quizChordCue = "";
    private ChordShape? _quizChordShape;

    // Mode 3 State (4-Bar Progression Transcriber / Real Song Blind Clips)
    private List<(string Roman, string ChordSymbol, ChordShape Shape)> _progQuizBars = [];
    private SongBlindClip? _activeSongClip;
    private readonly string[] _progUserGuesses = new string[4];
    private int _progSelectedSlot;
    private int _progPlayingBarIdx = -1;
    private WrapPanel _progSlotsWrap = null!;

    // Mode 4 State (Non-Diatonic Color Radar)
    private string _radarCorrectTag = "";
    private string _radarExplanation = "";
    private List<(string Roman, string ChordSymbol, ChordShape Shape)> _radarBars = [];
    private List<(string Roman, string ChordSymbol, ChordShape Shape)> _radarDiatonicCompareBars = [];

    // Async playback queue for multi-chord or anchor->target sequences
    private readonly Queue<Action> _playbackSteps = new();
    private bool _disposed;

    public EarTrainerStageView(
        FretboardCanvas fretboard,
        GuitarAudioService audio,
        Func<LibraryData?> getLibrary,
        Action onLibraryMutated,
        Action<List<ProgressionStep>> exportToProgressionTab,
        Action<string> setStatus,
        Action? syncTopControlsFromFretboard = null,
        Func<LibraryStore?>? getStore = null,
        EarStageScope scope = EarStageScope.PureEarTraining,
        Action? onOpenRealSongDeckPortal = null,
        Action<AudioDeckTrackRecord, string?>? onBindDeckTrackToCurrentSong = null,
        Action<AudioDeckTrackRecord, string?>? onCreateSongFromDeckTrack = null)
    {
        _fretboard = fretboard;
        _audio = audio;
        _getLibrary = getLibrary;
        _onLibraryMutated = onLibraryMutated;
        _exportToProgressionTab = exportToProgressionTab;
        _setStatus = setStatus;
        _syncTopControlsFromFretboard = syncTopControlsFromFretboard;
        _getStore = getStore;
        _scope = scope;
        _onOpenRealSongDeckPortal = onOpenRealSongDeckPortal;
        _onBindDeckTrackToCurrentSong = onBindDeckTrackToCurrentSong;
        _onCreateSongFromDeckTrack = onCreateSongFromDeckTrack;
        if (_scope == EarStageScope.RealSongDeckOnly)
            _mode = EarTrainerMode.RealSongDeck;

        _seqTimer.Tick += OnSequenceTimerTick;
        InitAudioDeckTimer();
        Content = BuildLayout();
        UpdateModeAndDifficultyStyles();
        RefreshStatsBadge();
        GenerateNewQuestion(playAudio: false);
    }

    public void StartDailyWarmupFromShortcut()
    {
        if (_scope == EarStageScope.RealSongDeckOnly) return;
        if (!_warmupActive)
            ToggleDailyWarmup();
    }

    public void OnTabActivated()
    {
        _fretboard.HighlightedChord = null;
        _fretboard.JamTargetColorMode = false;
        _fretboard.Refresh();
        RefreshStatsBadge();
        if (_mode == EarTrainerMode.RealSongDeck)
            return;
        if (_progQuizBars.Count == 0 && _mode == EarTrainerMode.ProgressionTranscriber)
            GenerateNewQuestion(playAudio: false);
    }

    public void StopPlayback()
    {
        _seqTimer.Stop();
        _playbackSteps.Clear();
        _progPlayingBarIdx = -1;
        StopAudioDeckPlayback();
        if (_mode == EarTrainerMode.ProgressionTranscriber && _progSlotsWrap is not null)
            RebuildProgressionSlotsVisual();
    }

    public void HandleSpaceKey()
    {
        if (_mode == EarTrainerMode.RealSongDeck)
        {
            ToggleDeckPlayPause();
            return;
        }
        PlayCurrentQuestionAudio();
    }

    public bool HandleEnterKey()
    {
        if (_mode == EarTrainerMode.RealSongDeck)
            return false;
        if (_questionSolved)
        {
            AdvanceNextQuestion();
            return true;
        }
        return false;
    }

    public void OnFretboardClicked(int stringIdx, int fret, int midi)
    {
        if (_mode == EarTrainerMode.RealSongDeck)
        {
            OnRealSongDeckFretClicked(midi);
            return;
        }

        if (_mode == EarTrainerMode.KeyFinder)
        {
            if (!_questionSolved)
            {
                var pc = ((midi % 12) + 12) % 12;
                _keySelectedTonicPc = pc;
                UpdateKeyFinderSelectionStyles();
                TrySubmitKeyFinderIfReady();
            }
            return;
        }

        if (_mode != EarTrainerMode.ScaleDegreeHunt || _questionSolved)
            return;

        var clickedPc = ((midi % 12) + 12) % 12;
        var targetPc = ((_targetMidi % 12) + 12) % 12;
        var deg = MusicTheoryCatalog.GetDegreeLabel(clickedPc, _fretboard.TonicPitch);
        SubmitDegreeGuess(deg, clickedPc == targetPc, fromFretboard: true, clickedMidi: midi);
    }

    private UIElement BuildLayout()
    {
        var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        var root = new StackPanel();

        // ─── Top Bar: 5 Pure Ear Modes (+ Portal) + Difficulty + Daily Warmup + Stats Badge ─
        var topBar = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(0, 0, 0, 10),
            Visibility = _scope == EarStageScope.RealSongDeckOnly ? Visibility.Collapsed : Visibility.Visible
        };
        var topDock = new DockPanel();

        var rightStats = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        _warmupToggleBtn = CreatePillBtn("⏱ 每日 5 分钟热身", isPrimary: false,
            toolTip: "一键连刷 8 题综合实战（2 题定调 + 2 题音级 + 2 题色彩 + 1 题四小节 + 1 题离调）");
        _warmupToggleBtn.Margin = new Thickness(0, 0, 8, 0);
        _warmupToggleBtn.Click += (_, _) => ToggleDailyWarmup();
        rightStats.Children.Add(_warmupToggleBtn);

        _statsPill = new Border
        {
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = new SolidColorBrush(Color.FromRgb(148, 191, 164)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(10, 4, 10, 4),
            VerticalAlignment = VerticalAlignment.Center
        };
        _statsBadgeText = new TextBlock
        {
            FontSize = 11.5,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.AccentHoverBrush
        };
        _statsPill.Child = _statsBadgeText;
        rightStats.Children.Add(_statsPill);
        DockPanel.SetDock(rightStats, Dock.Right);
        topDock.Children.Add(rightStats);

        var leftControls = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };

        var modeSeg = CreateSegContainer();
        modeSeg.Margin = new Thickness(0, 2, 10, 2);
        var modeStack = (StackPanel)modeSeg.Child;
        (EarTrainerMode Mode, string Label, Wpf.Ui.Controls.SymbolRegular Icon)[] modes = _scope == EarStageScope.PureEarTraining
            ? [
                (EarTrainerMode.KeyFinder, "听音定调", Wpf.Ui.Controls.SymbolRegular.CompassNorthwest24),
                (EarTrainerMode.ScaleDegreeHunt, "音级寻音", Wpf.Ui.Controls.SymbolRegular.Target24),
                (EarTrainerMode.ChordQualityQuiz, "色彩盲听", Wpf.Ui.Controls.SymbolRegular.MusicNote224),
                (EarTrainerMode.ProgressionTranscriber, "级数扒谱", Wpf.Ui.Controls.SymbolRegular.List24),
                (EarTrainerMode.NonDiatonicRadar, "离调雷达", Wpf.Ui.Controls.SymbolRegular.Flash24)
            ]
            : [
                (EarTrainerMode.RealSongDeck, "真歌定调台", Wpf.Ui.Controls.SymbolRegular.Headphones24)
            ];
        foreach (var (m, lb, ic) in modes)
        {
            var targetM = m;
            var btn = CreateSegBtn(lb, ic);
            btn.Click += (_, _) =>
            {
                if (_warmupActive) StopDailyWarmup();
                _mode = targetM;
                UpdateModeAndDifficultyStyles();
                GenerateNewQuestion(playAudio: _mode != EarTrainerMode.RealSongDeck);
            };
            _modeBtns[m] = btn;
            modeStack.Children.Add(btn);
        }
        leftControls.Children.Add(modeSeg);

        if (_scope == EarStageScope.PureEarTraining && _onOpenRealSongDeckPortal is not null)
        {
            var deckPortalBtn = CreatePillBtn("真歌扒谱定调 ↗", isPrimary: false,
                toolTip: "前往「扒谱与指板 → 真歌扒谱定调台」导入本地原曲定调、A–B 慢放并一键绑定到曲谱",
                icon: Wpf.Ui.Controls.SymbolRegular.Headphones24);
            deckPortalBtn.Margin = new Thickness(0, 2, 10, 2);
            deckPortalBtn.Click += (_, _) => _onOpenRealSongDeckPortal.Invoke();
            leftControls.Children.Add(deckPortalBtn);
        }

        _diffSegBorder = CreateSegContainer();
        _diffSegBorder.Margin = new Thickness(0, 2, 10, 2);
        var diffStack = (StackPanel)_diffSegBorder.Child;
        (EarDifficulty Diff, string Label)[] diffs =
        [
            (EarDifficulty.Beginner, "入门"),
            (EarDifficulty.Intermediate, "进阶"),
            (EarDifficulty.Master, "大师")
        ];
        foreach (var (d, lb) in diffs)
        {
            var targetD = d;
            var btn = CreateSegBtn(lb);
            btn.Click += (_, _) =>
            {
                _difficulty = targetD;
                UpdateModeAndDifficultyStyles();
                GenerateNewQuestion(playAudio: _mode != EarTrainerMode.RealSongDeck);
            };
            _diffBtns[d] = btn;
            diffStack.Children.Add(btn);
        }
        leftControls.Children.Add(_diffSegBorder);

        _fixedRootToggleBtn = CreatePillBtn("锚定当前调号", isPrimary: false,
            toolTip: "色彩盲听开启时固定围绕当前指板调号根音出题；关闭时随机 12 音根音盲测",
            icon: Wpf.Ui.Controls.SymbolRegular.Pin24);
        _fixedRootToggleBtn.Margin = new Thickness(0, 2, 0, 2);
        _fixedRootToggleBtn.Click += (_, _) =>
        {
            _fixedKeyRoot = !_fixedKeyRoot;
            UpdateModeAndDifficultyStyles();
            if (_mode == EarTrainerMode.ChordQualityQuiz)
                GenerateNewQuestion(playAudio: true);
        };
        leftControls.Children.Add(_fixedRootToggleBtn);

        topDock.Children.Add(leftControls);
        topBar.Child = topDock;
        root.Children.Add(topBar);

        // ─── Daily 5-Minute Warmup Progress Banner (with 8-Dot Step Track) ───────
        _warmupBanner = new Border
        {
            Visibility = Visibility.Collapsed,
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = SoftHoverBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 8, 14, 8),
            Margin = new Thickness(0, 0, 0, 10)
        };
        var warmupDock = new DockPanel();
        _warmupDotsPanel = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center
        };
        DockPanel.SetDock(_warmupDotsPanel, Dock.Right);
        warmupDock.Children.Add(_warmupDotsPanel);

        _warmupBannerText = new TextBlock
        {
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.AccentHoverBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 12, 0)
        };
        warmupDock.Children.Add(_warmupBannerText);
        _warmupBanner.Child = warmupDock;
        root.Children.Add(_warmupBanner);

        // ─── Main Interactive Challenge Card ─────────────────────────────────────
        var mainCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(20, 16, 20, 18),
            Effect = new System.Windows.Media.Effects.DropShadowEffect
            {
                BlurRadius = 14,
                ShadowDepth = 2,
                Opacity = 0.06,
                Color = Color.FromRgb(15, 23, 42)
            }
        };
        var mainStack = new StackPanel();

        var headerDock = new DockPanel { Margin = new Thickness(0, 0, 0, 12) };
        var rightHeaderStack = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Top
        };
        _shortcutHintText = new TextBlock
        {
            Text = "Space 重听 · Enter 下一题",
            FontSize = 10.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 10, 0)
        };
        rightHeaderStack.Children.Add(_shortcutHintText);

        _nextQuestionBtn = CreatePillBtn("下一题 →", isPrimary: true);
        _nextQuestionBtn.Padding = new Thickness(15, 6, 15, 6);
        _nextQuestionBtn.Click += (_, _) => AdvanceNextQuestion();
        rightHeaderStack.Children.Add(_nextQuestionBtn);
        DockPanel.SetDock(rightHeaderStack, Dock.Right);
        headerDock.Children.Add(rightHeaderStack);

        var titleStack = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };
        _questionTitleText = new TextBlock
        {
            FontSize = 16,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush
        };
        _questionSubText = new TextBlock
        {
            FontSize = 12,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 4, 0, 0),
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 18
        };
        titleStack.Children.Add(_questionTitleText);
        titleStack.Children.Add(_questionSubText);
        headerDock.Children.Add(titleStack);
        mainStack.Children.Add(headerDock);

        // Audio Replay & Filter Strip
        _replayBarWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 14) };
        mainStack.Children.Add(_replayBarWrap);

        // Dynamic Answer Workspace
        _workspacePanel = new StackPanel { Margin = new Thickness(0, 0, 0, 12) };
        mainStack.Children.Add(_workspacePanel);

        // Feedback + Chord Reveal + A/B Comparison Actions Banner
        _feedbackBanner = new Border
        {
            Visibility = Visibility.Collapsed,
            Background = WarmPaperBg,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 11, 14, 11)
        };
        var fbDock = new DockPanel();
        _revealDiagram = new ChordDiagramView { Width = 92, Height = 110 };
        _revealDiagramBox = new Border
        {
            Visibility = Visibility.Collapsed,
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(6, 4, 6, 4),
            Margin = new Thickness(0, 0, 14, 0),
            Child = _revealDiagram
        };
        DockPanel.SetDock(_revealDiagramBox, Dock.Left);
        fbDock.Children.Add(_revealDiagramBox);

        var fbTextStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        _feedbackTitleText = new TextBlock { FontSize = 13.5, FontWeight = FontWeights.Bold, Margin = new Thickness(0, 0, 0, 4) };
        _feedbackBodyText = new TextBlock { FontSize = 12, Foreground = AppDialogs.BodyBrush, TextWrapping = TextWrapping.Wrap, LineHeight = 19 };
        _feedbackActionsWrap = new WrapPanel { Margin = new Thickness(0, 8, 0, 0), Visibility = Visibility.Collapsed };
        fbTextStack.Children.Add(_feedbackTitleText);
        fbTextStack.Children.Add(_feedbackBodyText);
        fbTextStack.Children.Add(_feedbackActionsWrap);
        fbDock.Children.Add(fbTextStack);
        _feedbackBanner.Child = fbDock;
        mainStack.Children.Add(_feedbackBanner);

        mainCard.Child = mainStack;
        root.Children.Add(mainCard);

        // ─── Bottom 5-Stage Accuracy Radar Strip (Quick-Jump to Weak Spots, Pure Ear Training Only) ──────
        var radarCard = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12, 7, 12, 7),
            Margin = new Thickness(0, 10, 0, 4),
            Visibility = _scope == EarStageScope.RealSongDeckOnly ? Visibility.Collapsed : Visibility.Visible
        };
        _skillRadarWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        radarCard.Child = _skillRadarWrap;
        root.Children.Add(radarCard);

        scroll.Content = root;
        return scroll;
    }

    // ─── Daily 5-Minute Comprehensive Warmup ─────────────────────────────────────

    private void ToggleDailyWarmup()
    {
        if (_warmupActive)
        {
            StopDailyWarmup();
            return;
        }

        _warmupActive = true;
        _warmupIndex = 0;
        _warmupCorrect = 0;
        _mode = WarmupPlan[0];
        UpdateModeAndDifficultyStyles();
        UpdateWarmupBanner();
        GenerateNewQuestion(playAudio: true);
        _setStatus("已开启「每日 5 分钟综合热身」：共 8 题，依次涵盖定调 → 音级 → 色彩 → 走向 → 离调！");
    }

    private void StopDailyWarmup()
    {
        _warmupActive = false;
        _warmupBanner.Visibility = Visibility.Collapsed;
        UpdateModeAndDifficultyStyles();
    }

    private void UpdateWarmupBanner()
    {
        if (!_warmupActive)
        {
            _warmupBanner.Visibility = Visibility.Collapsed;
            return;
        }
        _warmupBanner.Visibility = Visibility.Visible;
        _warmupBannerText.Text = $"⏱ 每日 5 分钟综合热身 · 第 {_warmupIndex + 1} / {WarmupPlan.Length} 题（命中 {_warmupCorrect} 题）";

        _warmupDotsPanel.Children.Clear();
        for (var i = 0; i < WarmupPlan.Length; i++)
        {
            var isDone = i < _warmupIndex || (i == _warmupIndex && _questionSolved);
            var isCurrent = i == _warmupIndex;
            _warmupDotsPanel.Children.Add(new Border
            {
                Width = isCurrent ? 18 : 8,
                Height = 8,
                CornerRadius = new CornerRadius(4),
                Margin = new Thickness(3, 0, 0, 0),
                Background = isDone
                    ? AppDialogs.AccentBrush
                    : (isCurrent ? new SolidColorBrush(Color.FromRgb(217, 119, 6)) : new SolidColorBrush(Color.FromRgb(203, 213, 225)))
            });
        }
    }

    private void AdvanceNextQuestion()
    {
        if (_warmupActive)
        {
            if (_warmupIndex + 1 < WarmupPlan.Length)
            {
                _warmupIndex++;
                _mode = WarmupPlan[_warmupIndex];
                UpdateModeAndDifficultyStyles();
                UpdateWarmupBanner();
                GenerateNewQuestion(playAudio: true);
                return;
            }

            var finalScore = _warmupCorrect;
            StopDailyWarmup();
            ShowFeedback(
                success: true,
                $"每日 5 分钟综合热身完成！本轮首次命中 {finalScore} / {WarmupPlan.Length} 题",
                "坚持每天 5 分钟「定调 → 音级 → 色彩 → 贝斯走向 → 离调」五步连刷，大脑会在 1~2 个月内建立真正的听歌级数直觉！");
            return;
        }

        GenerateNewQuestion(playAudio: _mode != EarTrainerMode.RealSongDeck);
    }

    // ─── Question Generation & Audio Playback ────────────────────────────────────

    private void GenerateNewQuestion(bool playAudio)
    {
        StopPlayback();
        _questionSolved = false;
        _questionMissedOnce = false;
        _feedbackBanner.Visibility = Visibility.Collapsed;
        _feedbackActionsWrap.Children.Clear();
        _feedbackActionsWrap.Visibility = Visibility.Collapsed;
        _revealDiagramBox.Visibility = Visibility.Collapsed;
        _fretboard.HighlightedChord = null;
        _fretboard.Refresh();

        if (_scope == EarStageScope.RealSongDeckOnly)
            _mode = EarTrainerMode.RealSongDeck;

        var isAudioDeck = _mode == EarTrainerMode.RealSongDeck;
        _nextQuestionBtn.Visibility = isAudioDeck ? Visibility.Collapsed : Visibility.Visible;
        _replayBarWrap.Visibility = isAudioDeck ? Visibility.Collapsed : Visibility.Visible;
        if (_shortcutHintText is not null)
            _shortcutHintText.Text = isAudioDeck ? "Space 播放/暂停原曲" : "Space 重听 · Enter 下一题";

        switch (_mode)
        {
            case EarTrainerMode.KeyFinder:
                SetupKeyFinderQuizQuestion();
                break;
            case EarTrainerMode.RealSongDeck:
                BuildRealSongKeyDeckUi();
                break;
            case EarTrainerMode.ScaleDegreeHunt:
                SetupScaleDegreeQuestion();
                break;
            case EarTrainerMode.ChordQualityQuiz:
                SetupChordQualityQuestion();
                break;
            case EarTrainerMode.ProgressionTranscriber:
                SetupProgressionQuestion();
                break;
            case EarTrainerMode.NonDiatonicRadar:
                SetupNonDiatonicRadarQuestion();
                break;
        }

        if (playAudio && _mode != EarTrainerMode.RealSongDeck)
            PlayCurrentQuestionAudio();
    }

    private void PlayCurrentQuestionAudio()
    {
        StopPlayback();

        switch (_mode)
        {
            case EarTrainerMode.KeyFinder:
                PlayChordBarSequence(_keyChallengeBars, updateSlotsVisual: false, BassFilterMode.Full);
                break;

            case EarTrainerMode.ScaleDegreeHunt:
                if (_useDroneInDegreeHunt)
                {
                    _audio.PlayTonicDroneWithTarget(_anchorTonicMidi, _targetMidi);
                }
                else
                {
                    _audio.PlayNote(_anchorTonicMidi, 620);
                    _playbackSteps.Enqueue(() => _audio.PlayNote(_targetMidi, 1050));
                    _seqTimer.Interval = TimeSpan.FromMilliseconds(560);
                    _seqTimer.Start();
                }
                break;

            case EarTrainerMode.ChordQualityQuiz:
                if (_quizChordShape is not null)
                    _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
                break;

            case EarTrainerMode.ProgressionTranscriber:
                PlayChordBarSequence(_progQuizBars, updateSlotsVisual: true, _bassFilter);
                break;

            case EarTrainerMode.NonDiatonicRadar:
                PlayChordBarSequence(_radarBars, updateSlotsVisual: false, _bassFilter);
                break;
        }
    }

    private void PlayChordBarSequence(
        List<(string Roman, string ChordSymbol, ChordShape Shape)> bars,
        bool updateSlotsVisual,
        BassFilterMode bassMode)
    {
        StopPlayback();
        if (bars.Count == 0) return;

        void TriggerBar(int bIdx)
        {
            _progPlayingBarIdx = bIdx;
            if (updateSlotsVisual)
                RebuildProgressionSlotsVisual();
            var notes = MusicTheoryCatalog.GetChordMidiNotes(bars[bIdx].Shape, _fretboard.Tuning, _fretboard.Capo);
            _audio.PlayChordWithBassMode(notes, bassMode, arpeggio: false);
        }

        TriggerBar(0);
        for (var i = 1; i < bars.Count; i++)
        {
            var idx = i;
            _playbackSteps.Enqueue(() => TriggerBar(idx));
        }
        _playbackSteps.Enqueue(() =>
        {
            _progPlayingBarIdx = -1;
            if (updateSlotsVisual)
                RebuildProgressionSlotsVisual();
        });

        _seqTimer.Interval = TimeSpan.FromMilliseconds(1020);
        _seqTimer.Start();
    }

    private void OnSequenceTimerTick(object? sender, EventArgs e)
    {
        if (_playbackSteps.Count == 0)
        {
            _seqTimer.Stop();
            return;
        }
        var next = _playbackSteps.Dequeue();
        next();
        if (_playbackSteps.Count == 0)
            _seqTimer.Stop();
    }

    // ─── Mode 0: Key & Tonic Finder (Blind Quiz) ─────────────────────────────────

    private void SetupKeyFinderQuizQuestion()
    {
        int[] tonicPool = _difficulty switch
        {
            EarDifficulty.Beginner => [0, 2, 4, 7, 9],          // C, D, E, G, A
            EarDifficulty.Intermediate => [0, 2, 4, 5, 7, 9, 10], // + F, Bb
            _ => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
        };
        var tonic = tonicPool[_rng.Next(tonicPool.Length)];
        var isMinor = _difficulty != EarDifficulty.Beginner && _rng.Next(2) == 1;

        _keyChallenge = EarTrainerEngine.BuildKeyFindChallenge(tonic, isMinor, _difficulty, _rng);
        _keyChallengeBars = _keyChallenge.Romans.Zip(_keyChallenge.ChordSymbols, (r, sym) =>
        {
            var sh = ResolveChordShape(sym);
            return (Roman: r, ChordSymbol: sym, Shape: sh);
        }).ToList();

        _keySelectedTonicPc = null;
        _keySelectedMinor = _difficulty == EarDifficulty.Beginner ? false : null;

        _questionTitleText.Text = _difficulty == EarDifficulty.Beginner
            ? "听音定调 · 找“回家音”（大调入门）"
            : "听音定调 · 找“回家音”（大调 / 小调盲测）";
        _questionSubText.Text = "先听这段 4 小节进行，用嘴哼出最稳、最像收尾落脚的「1 级主音」——然后直接点击上方 2D 指板或下方音名按钮锁定调号！";

        _replayBarWrap.Children.Clear();

        var playBtn = CreatePillBtn("播放 4 小节进行", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.Speaker224);
        playBtn.Margin = new Thickness(0, 0, 8, 4);
        playBtn.Click += (_, _) => PlayCurrentQuestionAudio();

        var bassBtn = CreatePillBtn("仅听贝斯低音线", isPrimary: false,
            toolTip: "听不清主音时，先抓最低音（贝斯线）的落脚点",
            icon: Wpf.Ui.Controls.SymbolRegular.Speaker124);
        bassBtn.Margin = new Thickness(0, 0, 8, 4);
        bassBtn.Click += (_, _) => PlayChordBarSequence(_keyChallengeBars, updateSlotsVisual: false, BassFilterMode.BassOnly);

        var openDeckBtn = CreatePillBtn("去真歌定调台 →", isPrimary: false,
            toolTip: "跳转到「扒谱与指板 · 真歌扒谱定调」，导入本地歌曲 A–B 循环慢放与自动检测参考调性");
        openDeckBtn.Margin = new Thickness(0, 0, 0, 4);
        openDeckBtn.Click += (_, _) =>
        {
            if (_warmupActive) StopDailyWarmup();
            if (_onOpenRealSongDeckPortal is not null)
            {
                _onOpenRealSongDeckPortal.Invoke();
                return;
            }
            _mode = EarTrainerMode.RealSongDeck;
            UpdateModeAndDifficultyStyles();
            GenerateNewQuestion(playAudio: false);
        };

        _replayBarWrap.Children.Add(playBtn);
        _replayBarWrap.Children.Add(bassBtn);
        _replayBarWrap.Children.Add(openDeckBtn);

        _workspacePanel.Children.Clear();
        _keyTonicBtns.Clear();

        // Step 1: Pick Tonic Note
        _workspacePanel.Children.Add(new TextBlock
        {
            Text = "第一步：选择主音（也可直接点击上方 2D 指板任意品格试音并作答）",
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 0, 0, 6)
        });

        var noteWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        for (var pc = 0; pc < 12; pc++)
        {
            var targetPc = pc;
            var label = MusicTheoryCatalog.NoteName(pc, preferFlats: pc is 1 or 3 or 8 or 10);
            var btn = CreateAnswerCardButton(label, pc is 1 or 3 or 6 or 8 or 10 ? "升降音" : "自然音", minWidth: 64);
            btn.Click += (_, _) =>
            {
                if (_questionSolved) return;
                _keySelectedTonicPc = targetPc;
                _audio.PlayNote(48 + targetPc, 700);
                UpdateKeyFinderSelectionStyles();
                TrySubmitKeyFinderIfReady();
            };
            _keyTonicBtns[pc] = btn;
            noteWrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(noteWrap);

        // Step 2: Pick Major / Minor
        var modeRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        modeRow.Children.Add(new TextBlock
        {
            Text = "第二步：听色彩选调式：",
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 8, 0)
        });

        _keyMajBtn = CreatePillBtn("大调（明亮稳定）", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.WeatherSunny24);
        _keyMajBtn.Margin = new Thickness(0, 0, 8, 0);
        _keyMajBtn.Click += (_, _) =>
        {
            if (_questionSolved) return;
            _keySelectedMinor = false;
            UpdateKeyFinderSelectionStyles();
            TrySubmitKeyFinderIfReady();
        };

        _keyMinBtn = CreatePillBtn("小调（忧郁内敛）", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.WeatherMoon24);
        _keyMinBtn.Click += (_, _) =>
        {
            if (_questionSolved) return;
            _keySelectedMinor = true;
            UpdateKeyFinderSelectionStyles();
            TrySubmitKeyFinderIfReady();
        };

        modeRow.Children.Add(_keyMajBtn);
        modeRow.Children.Add(_keyMinBtn);
        _workspacePanel.Children.Add(modeRow);
        UpdateKeyFinderSelectionStyles();
    }

    private void UpdateKeyFinderSelectionStyles()
    {
        foreach (var (pc, btn) in _keyTonicBtns)
        {
            var sel = _keySelectedTonicPc == pc;
            btn.Background = sel ? AppDialogs.AccentLightBrush : SoftSurface;
            btn.BorderBrush = sel ? AppDialogs.AccentBrush : CardBorder;
            btn.BorderThickness = new Thickness(sel ? 2.0 : 1.2);
        }
        if (_keyMajBtn is not null)
        {
            var sel = _keySelectedMinor == false;
            _keyMajBtn.Background = sel ? AppDialogs.AccentBrush : Brushes.White;
            _keyMajBtn.Foreground = sel ? Brushes.White : AppDialogs.BodyBrush;
        }
        if (_keyMinBtn is not null)
        {
            var sel = _keySelectedMinor == true;
            _keyMinBtn.Background = sel ? AppDialogs.AccentBrush : Brushes.White;
            _keyMinBtn.Foreground = sel ? Brushes.White : AppDialogs.BodyBrush;
        }
    }

    private void TrySubmitKeyFinderIfReady()
    {
        if (_questionSolved || _keyChallenge is null || !_keySelectedTonicPc.HasValue || !_keySelectedMinor.HasValue)
            return;

        var rightTonic = _keySelectedTonicPc.Value == _keyChallenge.TonicPitch;
        var rightMode = _keySelectedMinor.Value == _keyChallenge.IsMinor;

        if (rightTonic && rightMode)
        {
            _questionSolved = true;
            RecordAttempt(EarTrainerMode.KeyFinder, correct: true);
            var progText = string.Join(" → ", _keyChallengeBars.Select(b => $"{b.ChordSymbol}({b.Roman})"));
            ShowFeedback(
                success: true,
                $"✓ 定调精准！正是「{_keyChallenge.KeyDisplayName}」（{_keyChallenge.PatternName}）",
                $"刚才听到的 4 小节走向为：{progText}。可以点下方按钮听一次「落回主音 1 的回家感」，或同步到指板！");

            var resolveBtn = CreatePillBtn("听落回主音（回家感）", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.Play24);
            resolveBtn.Margin = new Thickness(0, 0, 8, 4);
            resolveBtn.Click += (_, _) =>
            {
                var rootMidi = 48 + _keyChallenge.TonicPitch;
                var third = _keyChallenge.IsMinor ? 3 : 4;
                _audio.PlayNoteSequence([rootMidi + 7, rootMidi + third, rootMidi], stepMs: 260, noteDurationMs: 850);
            };

            var syncBtn = CreatePillBtn("同步此调号到上方指板", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.Pin24);
            syncBtn.Margin = new Thickness(0, 0, 0, 4);
            syncBtn.Click += (_, _) => ApplyKeyToFretboard(_keyChallenge.TonicPitch, _keyChallenge.IsMinor);

            SetFeedbackActions(resolveBtn, syncBtn);
        }
        else
        {
            RecordAttempt(EarTrainerMode.KeyFinder, correct: false);
            var hint = rightTonic
                ? "主音找对了！但大调/小调色彩反了——仔细听主和弦是明亮阳光（大调）还是内敛忧郁（小调）。"
                : "主音还没落准！试着在心里哼出这 4 小节结束后最稳的那个音，再点上方「仅听贝斯低音线」或直接在指板上滑找。";
            ShowFeedback(false, "× 定调差一点，再听一次锁定回家音！", hint);
            _keySelectedTonicPc = null;
            UpdateKeyFinderSelectionStyles();
        }
    }

    // ─── Mode 1: Scale Degree & Fretboard Note Hunt (with Tonic Drone) ───────────

    private void SetupScaleDegreeQuestion()
    {
        var tonic = _fretboard.TonicPitch;
        var isMinor = _fretboard.Scale.IsMinorFamily;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        var keyName = $"{MusicTheoryCatalog.NoteName(tonic, pf)} {(isMinor ? "小调" : "大调")}";

        int[] allowedSemis = _difficulty switch
        {
            EarDifficulty.Beginner => isMinor ? [0, 3, 5, 7, 10] : [0, 2, 4, 7, 9],
            EarDifficulty.Intermediate => isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11],
            _ => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
        };

        var candidates = new List<(int Str, int Fret, int Midi, int Semi)>();
        var minF = Math.Max(_fretboard.Capo, 2);
        var maxF = Math.Min(FretboardCanvas.TotalFrets, minF + 5);
        for (var s = 1; s <= 5; s++)
        {
            for (var f = minF; f <= maxF; f++)
            {
                var midi = _fretboard.Tuning.OpenMidi[s] + f;
                var semi = ((midi - tonic) % 12 + 12) % 12;
                if (allowedSemis.Contains(semi))
                    candidates.Add((s, f, midi, semi));
            }
        }

        if (candidates.Count == 0)
            candidates.Add((2, _fretboard.Capo + 2, _fretboard.Tuning.OpenMidi[2] + _fretboard.Capo + 2, 0));

        var pick = candidates[_rng.Next(candidates.Count)];
        _targetStringIdx = pick.Str;
        _targetFret = pick.Fret;
        _targetMidi = pick.Midi;
        _targetDegreeLabel = MusicTheoryCatalog.GetDegreeLabel(_targetMidi % 12, tonic);

        _anchorTonicMidi = 48 + tonic;
        if (_anchorTonicMidi > _targetMidi - 2)
            _anchorTonicMidi -= 12;

        _questionTitleText.Text = $"音级引力寻音（当前锚定：{keyName}）";
        _questionSubText.Text = _useDroneInDegreeHunt
            ? "已开启「持续主音底衬 (Drone)」：感受目标音叠加在主音地基上的引力情绪（如 4 想下掉 3、7 想上吸 1），点按钮或直接点指板作答！"
            : "系统会先弹响 1 级主音参照，随后弹响目标音。你可以点下方音级按钮，或直接点击上方吉他指板作答！";

        _replayBarWrap.Children.Clear();
        var replayBothBtn = CreatePillBtn(
            _useDroneInDegreeHunt ? "重听（持续底衬 + 目标音）" : "重听（1级参照 → 目标音）",
            isPrimary: true,
            icon: Wpf.Ui.Controls.SymbolRegular.Speaker224);
        replayBothBtn.Margin = new Thickness(0, 0, 8, 4);
        replayBothBtn.Click += (_, _) => PlayCurrentQuestionAudio();

        var droneBtn = CreatePillBtn(
            _useDroneInDegreeHunt ? "持续主音 Drone：开" : "持续主音 Drone：关",
            isPrimary: false,
            toolTip: "开启时播放柔和的持续主音底衬并叠加目标音，对建立首调倾向听觉效果极佳",
            icon: Wpf.Ui.Controls.SymbolRegular.MusicNote224);
        droneBtn.Margin = new Thickness(0, 0, 8, 4);
        StyleTogglePill(droneBtn, _useDroneInDegreeHunt);
        droneBtn.Click += (_, _) =>
        {
            _useDroneInDegreeHunt = !_useDroneInDegreeHunt;
            StyleTogglePill(droneBtn, _useDroneInDegreeHunt);
            droneBtn.Content = AppDialogs.CreateIconLabel(
                Wpf.Ui.Controls.SymbolRegular.MusicNote224,
                _useDroneInDegreeHunt ? "持续主音 Drone：开" : "持续主音 Drone：关",
                iconSize: 13);
            replayBothBtn.Content = AppDialogs.CreateIconLabel(
                Wpf.Ui.Controls.SymbolRegular.Speaker224,
                _useDroneInDegreeHunt ? "重听（持续底衬 + 目标音）" : "重听（1级参照 → 目标音）",
                iconSize: 13);
            PlayCurrentQuestionAudio();
        };

        var replayTargetBtn = CreatePillBtn("只听目标音", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.Play24);
        replayTargetBtn.Margin = new Thickness(0, 0, 8, 4);
        replayTargetBtn.Click += (_, _) =>
        {
            StopPlayback();
            _audio.PlayNote(_targetMidi, 1050);
        };

        var replayRootBtn = CreatePillBtn("只听 1 级主音", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.Pin24);
        replayRootBtn.Margin = new Thickness(0, 0, 0, 4);
        replayRootBtn.Click += (_, _) =>
        {
            StopPlayback();
            _audio.PlayNote(_anchorTonicMidi, 900);
        };

        _replayBarWrap.Children.Add(replayBothBtn);
        _replayBarWrap.Children.Add(droneBtn);
        _replayBarWrap.Children.Add(replayTargetBtn);
        _replayBarWrap.Children.Add(replayRootBtn);

        _workspacePanel.Children.Clear();
        var btnWrap = new WrapPanel();
        foreach (var semi in allowedSemis)
        {
            var deg = MusicTheoryCatalog.GetDegreeLabel((tonic + semi) % 12, tonic);
            var noteName = MusicTheoryCatalog.NoteName((tonic + semi) % 12, pf);
            var isTarget = semi == pick.Semi;
            var btn = CreateAnswerCardButton($"{deg} 级", $"({noteName})", minWidth: 74);
            btn.Click += (_, _) =>
            {
                if (_questionSolved) return;
                MarkAnswerCardState(btn, isTarget);
                SubmitDegreeGuess(deg, isTarget, fromFretboard: false, clickedMidi: _anchorTonicMidi + semi);
            };
            btnWrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(btnWrap);
    }

    private void SubmitDegreeGuess(string guessedDeg, bool isCorrect, bool fromFretboard, int clickedMidi)
    {
        if (_questionSolved) return;

        var tonic = _fretboard.TonicPitch;
        var isMinor = _fretboard.Scale.IsMinorFamily;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        var targetNote = MusicTheoryCatalog.MidiToNoteWithOctave(_targetMidi, pf);

        if (isCorrect)
        {
            _questionSolved = true;
            RecordAttempt(EarTrainerMode.ScaleDegreeHunt, correct: true);
            _fretboard.FlashNote(_targetStringIdx, _targetFret, 900);
            _audio.PlayNote(_targetMidi, 950);
            ShowFeedback(
                success: true,
                $"✓ 回答精准！正是 {_targetDegreeLabel} 级（{targetNote} · {6 - _targetStringIdx}弦{_targetFret}品）",
                DescribeDegreeEarCue(_targetDegreeLabel));

            var resMidis = EarTrainerEngine.GetDegreeResolutionMidis(_targetMidi, tonic, isMinor);
            if (resMidis.Count > 1)
            {
                var resLabels = string.Join(" → ", resMidis.Select(m => MusicTheoryCatalog.GetDegreeLabel(m % 12, tonic)));
                var resBtn = CreatePillBtn($"▶ 听倾向解决（{resLabels}）", isPrimary: true);
                resBtn.Click += (_, _) => _audio.PlayNoteSequence(resMidis, stepMs: 280, noteDurationMs: 760);
                SetFeedbackActions(resBtn);
            }
        }
        else
        {
            RecordAttempt(EarTrainerMode.ScaleDegreeHunt, correct: false);
            if (!fromFretboard)
                _audio.PlayNote(clickedMidi, 600);
            ShowFeedback(
                success: false,
                $"× 刚才点选的是 {guessedDeg} 级，再对比听一次目标音！",
                "小技巧：在持续主音底衬上，顺着音阶把目标音哼回 1 级（例如 4→3→1 或 7→1），立刻就能锁定它的引力位置。");
        }
    }

    private static string DescribeDegreeEarCue(string deg) => deg switch
    {
        "1" => "【听感特征】1 级主音：完全静止、落叶归根的终点稳定感。",
        "2" => "【听感特征】2 级上主音：悬在半空的过渡感，天然想落回 1 级或推向 3 级。",
        "b3" => "【听感特征】b3 小三度：瞬间赋予音乐深沉、叙事或蓝调忧郁色彩。",
        "3" => "【听感特征】3 级大三度：温暖明亮的阳光色彩，决定大调性格的灵魂音。",
        "4" => "【听感特征】4 级纯四度：开阔且带轻微紧绷感，极易半音下行解决到 3 级。",
        "5" => "【听感特征】5 级纯五度：仅次于根音的英雄式空灵支撑音，明亮有力。",
        "b6" or "6" => "【听感特征】6 级音：温柔抒情的田园/叙事感（五声音阶高频落点）。",
        "b7" => "【听感特征】b7 降七级：摇滚、民谣与属七和弦最具律动冲劲的特征音。",
        "7" => "【听感特征】7 级导音：距离高八度主音仅差半音，带着强烈的向上吸附张力！",
        _ => "【听感特征】变化半音色彩音：自带爵士/布鲁斯擦音张力，常向邻近顺阶音半音解决。"
    };

    // ─── Mode 2: Chord Quality Blind Ear Quiz (+ Warmup Strip + A/B Lab) ─────────

    private void SetupChordQualityQuestion()
    {
        (string Suffix, string Label, string Cue)[] pool = _difficulty switch
        {
            EarDifficulty.Beginner =>
            [
                ("", "大三和弦 (Major)", "明亮、开阔、圆满正气（1–3–5）。"),
                ("m", "小三和弦 (Minor)", "柔和、伤感、内敛叙事（b3 音是识别关键）。"),
                ("7", "属七和弦 (Dom 7)", "大三和弦里混入 b7，产生明显的蓝调感与想回主和弦的推力。")
            ],
            EarDifficulty.Intermediate =>
            [
                ("", "大三和弦 (Major)", "纯净明亮，不带七音与挂留摩擦。"),
                ("m", "小三和弦 (Minor)", "纯净柔和的暗色三和弦。"),
                ("7", "属七和弦 (Dom 7)", "内含 3 与 b7 的三全音张力，蓝调/副属味十足。"),
                ("maj7", "大七和弦 (Maj7)", "都市梦幻、慵懒漂浮的高级温柔感（1–3–5–7）。"),
                ("m7", "小七和弦 (m7)", "比小三和弦更松弛圆润，R&B 与流行最常用小和弦。"),
                ("sus4", "挂四和弦 (sus4)", "4 音取代 3 音，失去大小调倾向，像悬在空中等待落回 3 音。")
            ],
            _ =>
            [
                ("", "大三 (Major)", "纯净明亮三和弦。"),
                ("m", "小三 (Minor)", "柔和暗色三和弦。"),
                ("7", "属七 (Dom 7)", "三全音张力，强烈推进感。"),
                ("maj7", "大七 (Maj7)", "梦幻温暖大七度色彩。"),
                ("m7", "小七 (m7)", "温润松弛的都市小七色彩。"),
                ("sus4", "挂四 (sus4)", "4 音悬停感，渴望解决到 3 音。"),
                ("add9", "加九 (add9)", "在大三和弦高音点缀清脆 9 音，现代民谣指弹水晶质感。"),
                ("m7-5", "半减七 (m7-5)", "小三+减五度，带着浓郁电影悬疑与爵士 iiø7 深情感。")
            ]
        };

        _quizChordRootPc = _fixedKeyRoot ? _fretboard.TonicPitch : _rng.Next(12);
        var chosen = pool[_rng.Next(pool.Length)];
        _quizChordSuffix = chosen.Suffix;
        _quizChordCue = chosen.Cue;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(_quizChordRootPc);
        var rootName = MusicTheoryCatalog.NoteName(_quizChordRootPc, pf);
        _quizChordSymbol = rootName + chosen.Suffix;
        _quizChordShape = ResolveChordShape(_quizChordSymbol);

        _questionTitleText.Text = _fixedKeyRoot
            ? $"和弦色彩盲听（固定根音：{rootName}）"
            : "和弦色彩盲听（随机根音）";
        _questionSubText.Text = "先用下方「同根音色彩热身条」校准耳朵，再盲听本题色彩；若答错会自动弹出 A/B 对比台，左右切着听 3 秒记住差别！";

        _replayBarWrap.Children.Clear();
        var strumBtn = CreatePillBtn("扫弦重听本题", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.Speaker224);
        strumBtn.Margin = new Thickness(0, 0, 8, 4);
        strumBtn.Click += (_, _) =>
        {
            if (_quizChordShape is not null)
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
        };

        var arpBtn = CreatePillBtn("分解逐弦听（听清内音）", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.Play24);
        arpBtn.Margin = new Thickness(0, 0, 0, 4);
        arpBtn.Click += (_, _) =>
        {
            if (_quizChordShape is not null)
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: true);
        };

        _replayBarWrap.Children.Add(strumBtn);
        _replayBarWrap.Children.Add(arpBtn);

        _workspacePanel.Children.Clear();

        // Same-Root Color Warmup Strip
        var warmupStrip = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 6, 10, 6),
            Margin = new Thickness(0, 0, 0, 10)
        };
        var warmupWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        warmupWrap.Children.Add(new TextBlock
        {
            Text = "同根音热身对比（以 C 为标尺）：",
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 6, 2)
        });
        foreach (var (suf, tag) in new[] { ("", "C"), ("m", "Cm"), ("maj7", "Cmaj7"), ("m7", "Cm7"), ("7", "C7"), ("sus4", "Csus4"), ("add9", "Cadd9") })
        {
            var sym = "C" + suf;
            var chip = CreatePillBtn($"▶ {tag}", isPrimary: false);
            chip.FontSize = 11;
            chip.Padding = new Thickness(8, 2, 8, 2);
            chip.Margin = new Thickness(0, 0, 5, 2);
            chip.Click += (_, _) =>
            {
                var sh = ResolveChordShape(sym);
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(sh, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
            };
            warmupWrap.Children.Add(chip);
        }
        warmupStrip.Child = warmupWrap;
        _workspacePanel.Children.Add(warmupStrip);

        var wrap = new WrapPanel();
        foreach (var opt in pool)
        {
            var optItem = opt;
            var isMatch = string.Equals(optItem.Suffix, _quizChordSuffix, StringComparison.Ordinal);
            var btn = CreateAnswerCardButton(optItem.Label, string.IsNullOrEmpty(optItem.Suffix) ? "R-3-5" : $"后缀 {optItem.Suffix}", minWidth: 132);
            btn.Click += (_, _) =>
            {
                if (_questionSolved) return;
                if (isMatch)
                {
                    MarkAnswerCardState(btn, isCorrect: true);
                    _questionSolved = true;
                    RecordAttempt(EarTrainerMode.ChordQualityQuiz, true);
                    if (_quizChordShape is not null)
                    {
                        _fretboard.HighlightedChord = _quizChordShape;
                        _fretboard.Refresh();
                        _revealDiagram.Shape = _quizChordShape;
                        _revealDiagramBox.Visibility = Visibility.Visible;
                        _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
                    }
                    ShowFeedback(true, $"✓ 听感敏锐！正是「{_quizChordSymbol}」（{optItem.Label}）", _quizChordCue);
                    SetFeedbackActions();
                }
                else
                {
                    MarkAnswerCardState(btn, isCorrect: false);
                    RecordAttempt(EarTrainerMode.ChordQualityQuiz, false);
                    var wrongSym = rootName + optItem.Suffix;
                    var wrongShape = ResolveChordShape(wrongSym);
                    _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(wrongShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);

                    ShowFeedback(false,
                        $"× 你选的是「{wrongSym}」，点下方 A/B 对比台左右切换听出色彩差别！",
                        $"【你选的 {wrongSym}】：{optItem.Cue} 再点右侧按钮回听本题原和弦，感受高音与三音的细微差异。");

                    var playWrongBtn = CreatePillBtn($"▶ A：听你选的 {wrongSym}", isPrimary: false);
                    playWrongBtn.Margin = new Thickness(0, 0, 8, 4);
                    playWrongBtn.Click += (_, _) =>
                        _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(wrongShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);

                    var playTargetBtn = CreatePillBtn("▶ B：听本题原和弦（扫弦）", isPrimary: true);
                    playTargetBtn.Margin = new Thickness(0, 0, 8, 4);
                    playTargetBtn.Click += (_, _) =>
                    {
                        if (_quizChordShape is not null)
                            _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
                    };

                    var playTargetArpBtn = CreatePillBtn("▶ B：分解听原和弦", isPrimary: false);
                    playTargetArpBtn.Margin = new Thickness(0, 0, 0, 4);
                    playTargetArpBtn.Click += (_, _) =>
                    {
                        if (_quizChordShape is not null)
                            _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: true);
                    };

                    SetFeedbackActions(playWrongBtn, playTargetBtn, playTargetArpBtn);
                }
            };
            wrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(wrap);
    }

    // ─── Mode 3: 4-Bar Progression Transcriber (+ Bass Filter + Real Library Songs) ─

    private void SetupProgressionQuestion()
    {
        _activeSongClip = null;
        int tonic;
        bool isMinor;
        bool pf;
        string keyName;
        List<string> choiceTokens;

        if (_useLibrarySongsInProgression)
        {
            var clips = EarTrainerEngine.ExtractLibraryProgressionClips(_getLibrary?.Invoke());
            _activeSongClip = clips[_rng.Next(clips.Count)];
            tonic = _activeSongClip.TonicPitch;
            isMinor = _activeSongClip.IsMinor;
            pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
            keyName = _activeSongClip.KeyDisplayName;

            _progQuizBars = _activeSongClip.Bars.Select(b =>
                (Roman: b.Roman, ChordSymbol: b.ChordSymbol, Shape: ResolveChordShape(b.ChordSymbol))).ToList();

            var baseChoices = isMinor
                ? new[] { "i", "bIII", "iv", "v", "V", "bVI", "bVII" }
                : new[] { "I", "ii", "iii", "IV", "V", "vi" };
            choiceTokens = baseChoices.Concat(_progQuizBars.Select(b => b.Roman)).Distinct(StringComparer.Ordinal).ToList();
        }
        else
        {
            tonic = _fretboard.TonicPitch;
            isMinor = _fretboard.Scale.IsMinorFamily;
            pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
            keyName = $"{MusicTheoryCatalog.NoteName(tonic, pf)} {(isMinor ? "小调" : "大调")}";

            string[][] templates = isMinor
                ? _difficulty switch
                {
                    EarDifficulty.Beginner =>
                    [
                        ["i", "bVI", "bIII", "bVII"],
                        ["i", "iv", "bVII", "bIII"],
                        ["i", "bVII", "bVI", "bVII"],
                        ["i", "iv", "V", "i"],
                        ["bVI", "bVII", "i", "i"]
                    ],
                    EarDifficulty.Intermediate =>
                    [
                        ["i", "bVII", "bVI", "V7"],
                        ["i", "iv", "bVI", "V"],
                        ["bVI", "bIII", "bVII", "i"],
                        ["i", "bIII", "bVII", "iv"],
                        ["iv", "i", "V7", "i"]
                    ],
                    _ =>
                    [
                        ["i", "bVII", "bVI", "V7"],
                        ["i", "IV", "bVI", "V7"],
                        ["i", "ii°", "V7", "i"],
                        ["bVI", "bVII", "i", "V7"],
                        ["i", "bIII", "IV", "bVI"]
                    ]
                }
                : _difficulty switch
                {
                    EarDifficulty.Beginner =>
                    [
                        ["I", "V", "vi", "IV"],
                        ["I", "vi", "IV", "V"],
                        ["I", "IV", "V", "I"],
                        ["vi", "IV", "I", "V"],
                        ["IV", "V", "I", "vi"]
                    ],
                    EarDifficulty.Intermediate =>
                    [
                        ["IV", "V", "iii", "vi"],
                        ["I", "iii", "IV", "V"],
                        ["ii", "V", "I", "vi"],
                        ["vi", "ii", "V", "I"],
                        ["I", "V", "vi", "iii"]
                    ],
                    _ =>
                    [
                        ["I", "V7/vi", "vi", "IV"],
                        ["I", "IV", "iv", "I"],
                        ["I", "V", "bVII", "IV"],
                        ["IV", "iv", "iii", "vi"],
                        ["I", "V7/ii", "ii", "V"]
                    ]
                };

            var chosen = templates[_rng.Next(templates.Length)];
            _progQuizBars = chosen.Select(r =>
            {
                var sym = EarTrainerEngine.RomanToChordSymbol(r, tonic, isMinorKey: isMinor, pf);
                return (Roman: r, ChordSymbol: sym, Shape: ResolveChordShape(sym));
            }).ToList();

            choiceTokens = isMinor
                ? _difficulty switch
                {
                    EarDifficulty.Beginner => ["i", "bIII", "iv", "V", "bVI", "bVII"],
                    EarDifficulty.Intermediate => ["i", "bIII", "iv", "v", "V", "V7", "bVI", "bVII"],
                    _ => ["i", "ii°", "bIII", "iv", "IV", "V", "V7", "bVI", "bVII"]
                }
                : _difficulty switch
                {
                    EarDifficulty.Beginner => ["I", "IV", "V", "vi"],
                    EarDifficulty.Intermediate => ["I", "ii", "iii", "IV", "V", "vi"],
                    _ => ["I", "ii", "iii", "IV", "V", "vi", "iv", "V7/vi", "V7/ii", "bVII"]
                };
        }

        for (var i = 0; i < 4; i++) _progUserGuesses[i] = "";
        _progSelectedSlot = 0;

        _questionTitleText.Text = _useLibrarySongsInProgression
            ? $"曲库真歌盲扒（隐藏歌名 · 当前基准调：{keyName}）"
            : $"四小节级数扒谱（当前调号：{keyName}）";
        _questionSubText.Text = _useLibrarySongsInProgression
            ? (_activeSongClip?.IsFromUserLibrary == true
                ? "已从你的曲库中随机抽取 4 小节真实和弦片段！听不清时可切换「仅听贝斯」抓根音线条，全中后揭晓原曲歌名与和声解析！"
                : "当前曲库暂未找到带 4 个以上和弦的歌曲，已自动启用内置经典流行真歌范例！可切换「仅听贝斯」练抓低音线。")
            : "高手扒歌秘诀：先切到「仅听贝斯」抓出 4 个根音低音线，再切回「完整和弦」分辨大/小调明暗！";

        _replayBarWrap.Children.Clear();

        // Source toggle: Random Templates vs My Library Real Songs
        var srcSeg = CreateSegContainer();
        srcSeg.Margin = new Thickness(0, 0, 8, 4);
        var srcStack = (StackPanel)srcSeg.Child;
        var tplBtn = CreateSegBtn("套路题库", Wpf.Ui.Controls.SymbolRegular.List24);
        var libBtn = CreateSegBtn("曲库真歌", Wpf.Ui.Controls.SymbolRegular.MusicNote224);
        StyleSegBtn(tplBtn, !_useLibrarySongsInProgression);
        StyleSegBtn(libBtn, _useLibrarySongsInProgression);
        tplBtn.Click += (_, _) =>
        {
            if (!_useLibrarySongsInProgression) return;
            _useLibrarySongsInProgression = false;
            GenerateNewQuestion(playAudio: true);
        };
        libBtn.Click += (_, _) =>
        {
            if (_useLibrarySongsInProgression) return;
            _useLibrarySongsInProgression = true;
            GenerateNewQuestion(playAudio: true);
        };
        srcStack.Children.Add(tplBtn);
        srcStack.Children.Add(libBtn);
        _replayBarWrap.Children.Add(srcSeg);

        var playAllBtn = CreatePillBtn("连播 4 小节", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.Speaker224);
        playAllBtn.Margin = new Thickness(0, 0, 8, 4);
        playAllBtn.Click += (_, _) => PlayCurrentQuestionAudio();
        _replayBarWrap.Children.Add(playAllBtn);

        // Bass Filter Segmented Control (Full / Bass Boost / Bass Only)
        _replayBarWrap.Children.Add(CreateBassFilterControl(() => PlayCurrentQuestionAudio()));

        var tonicSym = EarTrainerEngine.RomanToChordSymbol(isMinor ? "i" : "I", tonic, isMinor, pf);
        var playTonicBtn = CreatePillBtn($"听主和弦 ({tonicSym})", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.Pin24);
        playTonicBtn.Margin = new Thickness(0, 0, 8, 4);
        playTonicBtn.Click += (_, _) =>
        {
            StopPlayback();
            var sh = ResolveChordShape(tonicSym);
            _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(sh, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
        };
        _replayBarWrap.Children.Add(playTonicBtn);

        var checkBtn = CreatePillBtn("核对答案", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.Checkmark24);
        checkBtn.Margin = new Thickness(0, 0, 0, 4);
        checkBtn.Click += (_, _) => CheckProgressionAnswer();
        _replayBarWrap.Children.Add(checkBtn);

        _workspacePanel.Children.Clear();
        _progSlotsWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 10) };
        _workspacePanel.Children.Add(_progSlotsWrap);
        RebuildProgressionSlotsVisual();

        var chipsWrap = new WrapPanel();
        foreach (var tok in choiceTokens)
        {
            var token = tok;
            var symHint = _activeSongClip?.Bars.FirstOrDefault(b => b.Roman == token)?.ChordSymbol
                ?? EarTrainerEngine.RomanToChordSymbol(token, tonic, isMinor, pf);
            var btn = CreateAnswerCardButton(token, symHint, minWidth: 80);
            btn.Click += (_, _) =>
            {
                if (_questionSolved) return;
                _progUserGuesses[_progSelectedSlot] = token;
                if (_progSelectedSlot < 3) _progSelectedSlot++;
                RebuildProgressionSlotsVisual();

                if (_progUserGuesses.All(g => !string.IsNullOrEmpty(g)))
                    CheckProgressionAnswer();
            };
            chipsWrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(chipsWrap);
    }

    private Border CreateBassFilterControl(Action onChangedReplay)
    {
        var seg = CreateSegContainer();
        seg.Margin = new Thickness(0, 0, 8, 4);
        var stack = (StackPanel)seg.Child;
        (BassFilterMode Mode, string Label, string Tip, Wpf.Ui.Controls.SymbolRegular Icon)[] opts =
        [
            (BassFilterMode.Full, "完整", "正常吉他扫弦声响", Wpf.Ui.Controls.SymbolRegular.Speaker224),
            (BassFilterMode.BassBoost, "突出根音", "放大最低根音、压低高音弦，过渡训练低音听觉", Wpf.Ui.Controls.SymbolRegular.MusicNote224),
            (BassFilterMode.BassOnly, "仅听贝斯", "只播放每个和弦的最低贝斯根音，模拟高手低通滤波听法", Wpf.Ui.Controls.SymbolRegular.Speaker124)
        ];
        var btns = new List<(BassFilterMode Mode, Button Btn)>();
        foreach (var (m, lb, tip, ic) in opts)
        {
            var target = m;
            var b = CreateSegBtn(lb, ic);
            b.ToolTip = tip;
            StyleSegBtn(b, m == _bassFilter);
            b.Click += (_, _) =>
            {
                _bassFilter = target;
                foreach (var (bm, bb) in btns) StyleSegBtn(bb, bm == _bassFilter);
                onChangedReplay();
            };
            btns.Add((m, b));
            stack.Children.Add(b);
        }
        return seg;
    }

    private void RebuildProgressionSlotsVisual()
    {
        if (_progSlotsWrap is null) return;
        _progSlotsWrap.Children.Clear();

        for (var i = 0; i < 4; i++)
        {
            var slotIdx = i;
            var isSel = !_questionSolved && slotIdx == _progSelectedSlot;
            var isPlaying = slotIdx == _progPlayingBarIdx;
            var guess = _progUserGuesses[i];
            var isRight = _questionSolved && string.Equals(guess, _progQuizBars[i].Roman, StringComparison.Ordinal);

            var borderBrush = _questionSolved
                ? (isRight ? AppDialogs.AccentBrush : AppDialogs.DangerBrush)
                : (isPlaying ? new SolidColorBrush(Color.FromRgb(217, 119, 6)) : (isSel ? AppDialogs.AccentBrush : CardBorder));

            var slotCard = new Border
            {
                Width = 128,
                Background = isSel || isPlaying ? AppDialogs.AccentLightBrush : SoftSurface,
                BorderBrush = borderBrush,
                BorderThickness = new Thickness(isSel || isPlaying || _questionSolved ? 2.0 : 1.0),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(10, 8, 10, 8),
                Margin = new Thickness(0, 0, 10, 6),
                Cursor = Cursors.Hand
            };

            var st = new StackPanel();
            var topRow = new DockPanel();
            var soloBtn = new Button
            {
                Content = "▶ 单听",
                FontSize = 10,
                Padding = new Thickness(6, 2, 6, 2),
                Background = Brushes.White,
                BorderBrush = CardBorder,
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand,
                Template = BuildRoundedButtonTemplate(SoftHoverBg, SoftHoverBorder, cornerRadius: 6)
            };
            soloBtn.Click += (_, e) =>
            {
                e.Handled = true;
                StopPlayback();
                if (slotIdx < _progQuizBars.Count)
                {
                    var sh = _progQuizBars[slotIdx].Shape;
                    _audio.PlayChordWithBassMode(
                        MusicTheoryCatalog.GetChordMidiNotes(sh, _fretboard.Tuning, _fretboard.Capo),
                        _bassFilter,
                        arpeggio: false);
                }
            };
            DockPanel.SetDock(soloBtn, Dock.Right);
            topRow.Children.Add(soloBtn);
            topRow.Children.Add(new TextBlock { Text = $"第 {i + 1} 小节", FontSize = 10.5, Foreground = AppDialogs.MutedBrush, VerticalAlignment = VerticalAlignment.Center });
            st.Children.Add(topRow);

            var mainLabel = _questionSolved
                ? $"{_progQuizBars[i].Roman} ({_progQuizBars[i].ChordSymbol})"
                : (string.IsNullOrEmpty(guess) ? "？ 待填" : guess);

            st.Children.Add(new TextBlock
            {
                Text = mainLabel,
                FontSize = 16,
                FontWeight = FontWeights.Bold,
                Foreground = string.IsNullOrEmpty(guess) && !_questionSolved ? AppDialogs.MutedBrush : AppDialogs.TitleBrush,
                Margin = new Thickness(0, 6, 0, 2)
            });

            slotCard.Child = st;
            slotCard.MouseLeftButtonDown += (_, _) =>
            {
                if (_questionSolved) return;
                _progSelectedSlot = slotIdx;
                RebuildProgressionSlotsVisual();
            };
            _progSlotsWrap.Children.Add(slotCard);
        }
    }

    private void CheckProgressionAnswer()
    {
        if (_questionSolved || _progQuizBars.Count < 4) return;
        if (_progUserGuesses.Any(string.IsNullOrEmpty))
        {
            _setStatus("请先填满全部 4 个小节再核对！");
            return;
        }

        var allCorrect = true;
        for (var i = 0; i < 4; i++)
        {
            if (!string.Equals(_progUserGuesses[i], _progQuizBars[i].Roman, StringComparison.Ordinal))
                allCorrect = false;
        }

        if (allCorrect)
        {
            _questionSolved = true;
            RecordAttempt(EarTrainerMode.ProgressionTranscriber, true);
            RebuildProgressionSlotsVisual();
            var summary = string.Join("  →  ", _progQuizBars.Select(b => $"{b.Roman}({b.ChordSymbol})"));

            string title;
            string body;
            if (_activeSongClip is not null)
            {
                var artistPart = string.IsNullOrWhiteSpace(_activeSongClip.Artist) ? "" : $" · {_activeSongClip.Artist}";
                title = $"✓ 盲扒全中！原曲：《{_activeSongClip.SongTitle}》{artistPart}（{_activeSongClip.KeyDisplayName}）";
                var specialNotes = _activeSongClip.Bars
                    .Where(b => b.RoleBadge is not ("调内顺阶" or "小调顺阶" or "顺阶和弦"))
                    .Select(b => $"{b.ChordSymbol}【{b.RoleBadge}】")
                    .Distinct()
                    .ToList();
                body = specialNotes.Count > 0
                    ? $"真实走向：{summary}。亮点和声：{string.Join("、", specialNotes)}。"
                    : $"真实走向：{summary}（全顺阶自然和声骨架）。可一键送入和弦进行台继续练即兴或套律动！";
            }
            else
            {
                title = $"✓ 四小节全中！真实走向：{summary}";
                body = "你已经掌握了流行扒歌最核心的首调级数与贝斯低音线听辨力！可点击右上角「下一题」继续强化，或导入进行台练即兴。";
            }

            ShowFeedback(true, title, body);

            var sendBtn = CreatePillBtn("送入「和弦进行台」练即兴", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.ArrowDownload24);
            sendBtn.Click += (_, _) =>
            {
                var steps = _progQuizBars.Select(b => new ProgressionStep(b.ChordSymbol, b.Roman, 4)).ToList();
                _exportToProgressionTab(steps);
            };
            SetFeedbackActions(sendBtn);
        }
        else
        {
            RecordAttempt(EarTrainerMode.ProgressionTranscriber, false);
            var correctCount = Enumerable.Range(0, 4).Count(i => string.Equals(_progUserGuesses[i], _progQuizBars[i].Roman, StringComparison.Ordinal));
            var firstWrong = Enumerable.Range(0, 4).First(i => !string.Equals(_progUserGuesses[i], _progQuizBars[i].Roman, StringComparison.Ordinal));
            _progSelectedSlot = firstWrong;
            RebuildProgressionSlotsVisual();
            ShowFeedback(false,
                $"已命中 {correctCount} / 4 小节（第 {firstWrong + 1} 小节有误，已为你定位到该小节）",
                "扒谱窍门：把上方滤镜切到「仅听贝斯」先锁定根音高低，再切回「完整」听清大小调明暗！");
            SetFeedbackActions();
        }
    }

    // ─── Mode 4: Non-Diatonic Color Radar (+ Bass Filter + Diatonic A/B Compare) ─

    private void SetupNonDiatonicRadarQuestion()
    {
        var tonic = _fretboard.TonicPitch;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        var keyName = $"{MusicTheoryCatalog.NoteName(tonic, pf)} 大调";

        (string Tag, string[] Romans, string[] DiatonicCounterpart, string Explain)[] pool =
        [
            ("全顺阶调内自然进行", ["I", "V", "vi", "IV"], ["I", "V", "vi", "IV"],
                "四个和弦全部由本调自然七声音阶构成，平稳顺畅，没有任何调外变音刺激。"),
            ("V7/vi 副属离调（推向六级）", ["I", "V7/vi", "vi", "IV"], ["I", "iii", "vi", "IV"],
                "第 2 小节把温和的 iii 级换成了大三属七 V7/vi（含 #5 导音），产生强烈的戏剧性吸力落入 vi 级小调！"),
            ("iv 平行小调催泪借用", ["I", "iii", "IV", "iv"], ["I", "iii", "IV", "IV"],
                "第 4 小节将明亮的 IV 级瞬间变暗为同主音小调借用的 iv 级（6 → b6 → 5 半音叹息线），流行情歌第一催泪手法！"),
            ("bVI → bVII → I 史诗借用", ["I", "vi", "bVI", "bVII"], ["I", "vi", "IV", "V"],
                "后两小节借用同主音自然小调的 bVI 与 bVII 级大三和弦全音阶上扬，营造电影感与摇滚史诗高潮！"),
            ("V7/IV 副歌推进离调 (I7)", ["I", "V7/IV", "IV", "V"], ["I", "I", "IV", "V"],
                "第 2 小节在 I 级主和弦上加入 b7 音变成属七 V7/IV，瞬间打开通往下属 IV 级（副歌入口）的张力大门！")
        ];

        var chosen = pool[_rng.Next(pool.Length)];
        _radarCorrectTag = chosen.Tag;
        _radarExplanation = chosen.Explain;
        _radarBars = chosen.Romans.Select(r =>
        {
            var sym = EarTrainerEngine.RomanToChordSymbol(r, tonic, isMinorKey: false, pf);
            return (Roman: r, ChordSymbol: sym, Shape: ResolveChordShape(sym));
        }).ToList();
        _radarDiatonicCompareBars = chosen.DiatonicCounterpart.Select(r =>
        {
            var sym = EarTrainerEngine.RomanToChordSymbol(r, tonic, isMinorKey: false, pf);
            return (Roman: r, ChordSymbol: sym, Shape: ResolveChordShape(sym));
        }).ToList();

        _questionTitleText.Text = $"离调与借用色彩雷达（基准调：{keyName}）";
        _questionSubText.Text = "聆听这段 4 小节和弦连接，捕捉其中是否出现了『突然揪心、戏剧转折或史诗抬升』的调外和声手法：";

        _replayBarWrap.Children.Clear();
        var playBtn = CreatePillBtn("播放 4 小节和声片段", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.Speaker224);
        playBtn.Margin = new Thickness(0, 0, 8, 4);
        playBtn.Click += (_, _) => PlayCurrentQuestionAudio();
        _replayBarWrap.Children.Add(playBtn);
        _replayBarWrap.Children.Add(CreateBassFilterControl(() => PlayCurrentQuestionAudio()));

        _workspacePanel.Children.Clear();
        var wrap = new WrapPanel();
        foreach (var item in pool)
        {
            var opt = item;
            var btn = CreateAnswerCardButton(opt.Tag, string.Join(" → ", opt.Romans), minWidth: 185);
            btn.Click += (_, _) =>
            {
                if (_questionSolved) return;
                if (string.Equals(opt.Tag, _radarCorrectTag, StringComparison.Ordinal))
                {
                    MarkAnswerCardState(btn, isCorrect: true);
                    _questionSolved = true;
                    RecordAttempt(EarTrainerMode.NonDiatonicRadar, true);
                    var revealChords = string.Join(" → ", _radarBars.Select(b => $"{b.ChordSymbol}({b.Roman})"));
                    ShowFeedback(true, $"✓ 雷达锁定成功！实际和弦：{revealChords}", _radarExplanation);

                    if (!_radarCorrectTag.StartsWith("全顺阶", StringComparison.Ordinal))
                    {
                        var playPlainBtn = CreatePillBtn("A：听普通顺阶版", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.Play24);
                        playPlainBtn.Margin = new Thickness(0, 0, 8, 4);
                        playPlainBtn.Click += (_, _) => PlayChordBarSequence(_radarDiatonicCompareBars, false, BassFilterMode.Full);

                        var playSpicyBtn = CreatePillBtn("B：听离调/借用原版", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.Play24);
                        playSpicyBtn.Margin = new Thickness(0, 0, 0, 4);
                        playSpicyBtn.Click += (_, _) => PlayChordBarSequence(_radarBars, false, BassFilterMode.Full);

                        SetFeedbackActions(playPlainBtn, playSpicyBtn);
                    }
                }
                else
                {
                    MarkAnswerCardState(btn, isCorrect: false);
                    RecordAttempt(EarTrainerMode.NonDiatonicRadar, false);
                    ShowFeedback(false, "× 还差一点！再重听一次第 2～4 小节的色彩转折点：",
                        "提示：第 2 小节突然变亮并吸向伤感小和弦多半是 V7/vi；结尾大四级突然变暗叹息多半是 iv 小调借用！");
                    SetFeedbackActions();
                }
            };
            wrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(wrap);
    }

    private ChordShape ResolveChordShape(string sym)
    {
        var isStandardZeroCapo = _fretboard.Capo == 0
            && string.Equals(_fretboard.Tuning.Id, "standard", StringComparison.OrdinalIgnoreCase);

        if (isStandardZeroCapo)
        {
            return ChordCatalog.ByName(sym)
                ?? ChordVoicingEngine.DeriveCandidates(sym, 1).FirstOrDefault()
                ?? new ChordShape { Id = sym, Name = sym, Frets = [null, 3, 2, 0, 1, 0] };
        }

        return ChordVoicingEngine.DeriveCandidatesForTuning(sym, _fretboard.Tuning, _fretboard.Capo, 1).FirstOrDefault()
            ?? ChordCatalog.ByName(sym)
            ?? new ChordShape { Id = sym, Name = sym, Frets = [null, 3, 2, 0, 1, 0] };
    }

    // ─── Feedback & Per-Mode Stats Persistence ───────────────────────────────────

    private void ShowFeedback(bool success, string title, string body)
    {
        _feedbackBanner.Visibility = Visibility.Visible;
        _feedbackBanner.Background = success
            ? new SolidColorBrush(Color.FromRgb(236, 245, 238))
            : new SolidColorBrush(Color.FromRgb(254, 242, 242));
        _feedbackBanner.BorderBrush = success
            ? new SolidColorBrush(Color.FromRgb(148, 191, 164))
            : new SolidColorBrush(Color.FromRgb(252, 165, 165));
        _feedbackTitleText.Foreground = success ? AppDialogs.AccentHoverBrush : AppDialogs.DangerBrush;
        _feedbackTitleText.Text = title;
        _feedbackBodyText.Text = body;
    }

    private void SetFeedbackActions(params UIElement[] buttons)
    {
        _feedbackActionsWrap.Children.Clear();
        foreach (var b in buttons)
            _feedbackActionsWrap.Children.Add(b);
        _feedbackActionsWrap.Visibility = buttons.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void RecordAttempt(EarTrainerMode mode, bool correct)
    {
        if (correct)
        {
            _currentStreak++;
            if (_warmupActive)
            {
                if (!_questionMissedOnce)
                    _warmupCorrect++;
                UpdateWarmupBanner();
            }
        }
        else
        {
            _questionMissedOnce = true;
            _currentStreak = 0;
        }

        var lib = _getLibrary?.Invoke();
        if (lib is not null)
        {
            lib.EarTotalAttempts++;
            if (correct)
                lib.EarTotalCorrect++;
            if (_currentStreak > lib.EarBestStreak)
                lib.EarBestStreak = _currentStreak;

            var key = mode.ToString();
            if (!lib.EarStatsByMode.TryGetValue(key, out var stat))
            {
                stat = new EarModeStat();
                lib.EarStatsByMode[key] = stat;
            }
            stat.Attempts++;
            if (correct)
                stat.Correct++;

            var store = _getStore?.Invoke();
            if (store is not null)
                store.SaveEarStats(lib);
            else
                _onLibraryMutated();
        }
        RefreshStatsBadge();
    }

    private void RefreshStatsBadge()
    {
        if (_statsBadgeText is null) return;
        var lib = _getLibrary?.Invoke();
        var total = lib?.EarTotalAttempts ?? 0;
        var ok = lib?.EarTotalCorrect ?? 0;
        var best = Math.Max(_currentStreak, lib?.EarBestStreak ?? 0);
        var rate = total > 0 ? (int)Math.Round(100.0 * ok / total) : 0;
        _statsBadgeText.Text = $"连对 {_currentStreak}（最高 {best}） · 总正确率 {rate}% ({ok}/{total})";

        (EarTrainerMode M, string ShortName, string FullName)[] labels =
        [
            (EarTrainerMode.KeyFinder, "定调", "听音定调"),
            (EarTrainerMode.ScaleDegreeHunt, "音级", "音级寻音"),
            (EarTrainerMode.ChordQualityQuiz, "色彩", "色彩盲听"),
            (EarTrainerMode.ProgressionTranscriber, "扒谱", "级数扒谱"),
            (EarTrainerMode.NonDiatonicRadar, "离调", "离调雷达")
        ];

        if (_statsPill is not null)
        {
            var lines = new List<string> { "分项命中率雷达（点击底部胶囊可直达对应阶段）：" };
            foreach (var (m, _, fullName) in labels)
            {
                var st = lib?.EarStatsByMode.TryGetValue(m.ToString(), out var s) == true ? s : null;
                if (st is not null && st.Attempts > 0)
                    lines.Add($"  {fullName}：{(int)Math.Round(100.0 * st.Correct / st.Attempts)}% ({st.Correct}/{st.Attempts})");
                else
                    lines.Add($"  {fullName}：尚未练习");
            }
            _statsPill.ToolTip = string.Join("\n", lines);
        }

        if (_skillRadarWrap is not null && _scope != EarStageScope.RealSongDeckOnly)
        {
            _skillRadarWrap.Children.Clear();
            var radarLbl = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 8, 0) };
            radarLbl.Children.Add(AppDialogs.CreateFluentIcon(Wpf.Ui.Controls.SymbolRegular.DataBarVertical24, 13, AppDialogs.MutedBrush));
            radarLbl.Children.Add(new TextBlock
            {
                Text = "五阶能力雷达：",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.MutedBrush,
                Margin = new Thickness(4, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            });
            _skillRadarWrap.Children.Add(radarLbl);

            foreach (var (m, shortName, fullName) in labels)
            {
                var targetMode = m;
                var st = lib?.EarStatsByMode.TryGetValue(m.ToString(), out var s) == true ? s : null;
                var hasData = st is not null && st.Attempts > 0;
                var pct = hasData ? (int)Math.Round(100.0 * st!.Correct / st.Attempts) : -1;
                var isCurrent = m == _mode;

                var text = hasData ? $"{shortName} {pct}% ({st!.Correct}/{st.Attempts})" : $"{shortName} 待练";
                var chip = new Button
                {
                    Content = text,
                    FontSize = 11,
                    FontWeight = isCurrent ? FontWeights.Bold : FontWeights.Medium,
                    Padding = new Thickness(9, 3, 9, 3),
                    Margin = new Thickness(0, 2, 6, 2),
                    Background = isCurrent
                        ? AppDialogs.AccentLightBrush
                        : (pct >= 80 ? CorrectCardBg : (pct >= 0 && pct < 60 ? WrongCardBg : Brushes.White)),
                    Foreground = isCurrent
                        ? AppDialogs.AccentHoverBrush
                        : (pct >= 0 && pct < 60 ? AppDialogs.DangerBrush : AppDialogs.BodyBrush),
                    BorderBrush = isCurrent
                        ? AppDialogs.AccentBrush
                        : (pct >= 0 && pct < 60 ? WrongCardBorder : CardBorder),
                    BorderThickness = new Thickness(1),
                    Cursor = Cursors.Hand,
                    ToolTip = $"点击切换到「{fullName}」强化练习",
                    Template = BuildRoundedButtonTemplate(SoftHoverBg, SoftHoverBorder, cornerRadius: 12)
                };
                chip.Click += (_, _) =>
                {
                    if (_warmupActive) StopDailyWarmup();
                    _mode = targetMode;
                    UpdateModeAndDifficultyStyles();
                    RefreshStatsBadge();
                    GenerateNewQuestion(playAudio: _mode != EarTrainerMode.RealSongDeck);
                };
                _skillRadarWrap.Children.Add(chip);
            }
        }
    }

    private void UpdateModeAndDifficultyStyles()
    {
        foreach (var (m, b) in _modeBtns) StyleSegBtn(b, m == _mode);
        foreach (var (d, b) in _diffBtns) StyleSegBtn(b, d == _difficulty);
        if (_diffSegBorder is not null)
            _diffSegBorder.Visibility = _mode == EarTrainerMode.RealSongDeck ? Visibility.Collapsed : Visibility.Visible;
        if (_fixedRootToggleBtn is not null)
        {
            _fixedRootToggleBtn.Visibility = _mode == EarTrainerMode.ChordQualityQuiz ? Visibility.Visible : Visibility.Collapsed;
            StyleTogglePill(_fixedRootToggleBtn, _fixedKeyRoot);
        }
        if (_warmupToggleBtn is not null)
        {
            StyleTogglePill(_warmupToggleBtn, _warmupActive);
            _warmupToggleBtn.Content = _warmupActive ? "⏹ 结束热身" : "⏱ 每日 5 分钟热身";
        }
        RefreshStatsBadge();
    }

    private static void StyleTogglePill(Button btn, bool active)
    {
        btn.Background = active ? AppDialogs.AccentLightBrush : Brushes.White;
        btn.BorderBrush = active ? AppDialogs.AccentBrush : CardBorder;
        btn.Foreground = active ? AppDialogs.AccentHoverBrush : AppDialogs.BodyBrush;
        btn.FontWeight = active ? FontWeights.Bold : FontWeights.Normal;
    }

    private static void MarkAnswerCardState(Button btn, bool isCorrect)
    {
        btn.Background = isCorrect ? CorrectCardBg : WrongCardBg;
        btn.BorderBrush = isCorrect ? AppDialogs.AccentBrush : WrongCardBorder;
        btn.BorderThickness = new Thickness(1.8);
    }

    private static ControlTemplate BuildRoundedButtonTemplate(Brush hoverBg, Brush? hoverBorder, double cornerRadius)
    {
        var template = new ControlTemplate(typeof(Button));
        var chrome = new FrameworkElementFactory(typeof(Border), "Chrome");
        chrome.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
        chrome.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Control.BorderBrushProperty));
        chrome.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Control.BorderThicknessProperty));
        chrome.SetValue(Border.CornerRadiusProperty, new CornerRadius(cornerRadius));
        chrome.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Control.PaddingProperty));

        var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
        presenter.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
        presenter.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
        chrome.AppendChild(presenter);

        template.VisualTree = chrome;

        var hover = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
        hover.Setters.Add(new Setter(Border.BackgroundProperty, hoverBg, "Chrome"));
        if (hoverBorder is not null)
            hover.Setters.Add(new Setter(Border.BorderBrushProperty, hoverBorder, "Chrome"));
        template.Triggers.Add(hover);

        var pressed = new Trigger { Property = System.Windows.Controls.Primitives.ButtonBase.IsPressedProperty, Value = true };
        pressed.Setters.Add(new Setter(UIElement.OpacityProperty, 0.84, "Chrome"));
        template.Triggers.Add(pressed);

        var disabled = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
        disabled.Setters.Add(new Setter(UIElement.OpacityProperty, 0.48, "Chrome"));
        template.Triggers.Add(disabled);

        return template;
    }

    private static Border CreateSegContainer() => new()
    {
        Background = SegTrackBg,
        CornerRadius = new CornerRadius(8),
        Padding = new Thickness(3),
        Child = new StackPanel { Orientation = Orientation.Horizontal }
    };

    private static Button CreateSegBtn(string text, Wpf.Ui.Controls.SymbolRegular? icon = null) => new()
    {
        Content = icon.HasValue ? AppDialogs.CreateIconLabel(icon.Value, text, iconSize: 13) : text,
        FontSize = 11.5,
        Padding = new Thickness(10, 4, 10, 4),
        BorderThickness = new Thickness(0),
        Background = Brushes.Transparent,
        Foreground = AppDialogs.MutedBrush,
        Cursor = Cursors.Hand,
        Template = BuildRoundedButtonTemplate(SoftHoverBg, null, cornerRadius: 6)
    };

    private static void StyleSegBtn(Button btn, bool active)
    {
        btn.Background = active ? Brushes.White : Brushes.Transparent;
        btn.Foreground = active ? AppDialogs.AccentHoverBrush : AppDialogs.MutedBrush;
        btn.FontWeight = active ? FontWeights.Bold : FontWeights.Normal;
    }

    private static Button CreatePillBtn(
        string text,
        bool isPrimary,
        string? toolTip = null,
        Wpf.Ui.Controls.SymbolRegular? icon = null) => new()
    {
        Content = icon.HasValue ? AppDialogs.CreateIconLabel(icon.Value, text, iconSize: 13) : text,
        FontSize = 12,
        FontWeight = isPrimary ? FontWeights.Bold : FontWeights.SemiBold,
        Padding = new Thickness(12, 5, 12, 5),
        Background = isPrimary ? AppDialogs.AccentBrush : Brushes.White,
        Foreground = isPrimary ? Brushes.White : AppDialogs.BodyBrush,
        BorderBrush = isPrimary ? AppDialogs.AccentBrush : CardBorder,
        BorderThickness = new Thickness(1),
        Cursor = Cursors.Hand,
        ToolTip = toolTip,
        Template = BuildRoundedButtonTemplate(
            isPrimary ? AppDialogs.AccentHoverBrush : SoftHoverBg,
            isPrimary ? AppDialogs.AccentHoverBrush : SoftHoverBorder,
            cornerRadius: 8)
    };

    private static Button CreateAnswerCardButton(string mainText, string subText, double minWidth)
    {
        var st = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
        st.Children.Add(new TextBlock
        {
            Text = mainText,
            FontSize = 13.5,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            HorizontalAlignment = HorizontalAlignment.Center
        });
        st.Children.Add(new TextBlock
        {
            Text = subText,
            FontSize = 10.5,
            Foreground = AppDialogs.MutedBrush,
            HorizontalAlignment = HorizontalAlignment.Center,
            Margin = new Thickness(0, 2, 0, 0)
        });

        return new Button
        {
            Content = st,
            MinWidth = minWidth,
            Padding = new Thickness(13, 9, 13, 9),
            Margin = new Thickness(0, 0, 8, 8),
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1.2),
            Cursor = Cursors.Hand,
            Template = BuildRoundedButtonTemplate(SoftHoverBg, SoftHoverBorder, cornerRadius: 10)
        };
    }

    public void OnLibraryReplaced()
    {
        StopPlayback();
        ResetAudioDeckForLibraryChange();
        RefreshStatsBadge();
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _seqTimer.Stop();
        DisposeAudioDeck();
    }

    private static T Freeze<T>(T freezable) where T : Freezable
    {
        freezable.Freeze();
        return freezable;
    }
}
