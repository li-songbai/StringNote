using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Threading;

namespace Xianpu.Desktop;

public enum StudioWorkbench
{
    DailyGym = 0,
    TranscribeAndTheory = 1
}

/// <summary>
/// Redesigned Modern Instrument-Grade Guitar Music Theory &amp; CAGED Fretboard Studio:
/// - Warm paper-grey canvas + soft-elevated white cards + segmented pill controls (no cluttered WinForms toolbars)
/// - Native 5-color CAGED pill bar synced with clickable badges directly on the panoramic fretboard
/// - Animated note-by-note fretboard highlights synced with audio playback (scale / CAGED / arpeggio / beat LEDs)
/// - Click-to-audition Chord Anatomy with clickable 6-string decoder columns
/// - DAW-style Progression timeline with 1-click diatonic builder, beat LEDs, and auditionable Coach cards
/// - Auto-saving Journal-style Personal Music Theory Notebook with starter templates
/// </summary>
public sealed class TheoryStudioView : UserControl, IDisposable
{
    private static readonly Brush StudioBg = Freeze(new SolidColorBrush(Colors.White));
    private static readonly Brush CardBorder = Freeze(new SolidColorBrush(Color.FromRgb(228, 228, 231)));     // #E4E4E7
    private static readonly Brush SoftSurface = Freeze(new SolidColorBrush(Color.FromRgb(250, 250, 250)));    // #FAFAFA
    private static readonly Brush SegTrackBg = Freeze(new SolidColorBrush(Color.FromRgb(244, 244, 245)));     // #F4F4F5
    private static readonly Brush WarmPaperBg = Freeze(new SolidColorBrush(Colors.White));                    // Pure white editorial surface
    private static readonly Brush WarmPaperBorder = Freeze(new SolidColorBrush(Color.FromRgb(239, 239, 241))); // #EFEFF1 hairline

    private static readonly Dictionary<string, string> CagedColorMap = new(StringComparer.OrdinalIgnoreCase)
    {
        ["C"] = "#7C9A46",
        ["A"] = "#D96B8A",
        ["G"] = "#8B74C4",
        ["E"] = "#4A8FD2",
        ["D"] = "#39A089"
    };

    private static readonly Dictionary<string, (string Bg, string Fg)> NoteTagColors = new(StringComparer.OrdinalIgnoreCase)
    {
        ["CAGED"] = ("#EEF6F1", "#1B5437"),
        ["音阶"] = ("#EFF4FF", "#1D4ED8"),
        ["和弦"] = ("#FEF3E7", "#C2410C"),
        ["即兴"] = ("#F3EEFF", "#6D28D9"),
        ["调弦"] = ("#ECFEFF", "#0E7490"),
        ["笔记"] = ("#F4F4F5", "#52525B")
    };

    private readonly GuitarAudioService _audio = new();
    private readonly FretboardCanvas _fretboard = new();
    private readonly DispatcherTimer _progBeatTimer = new();
    private readonly DispatcherTimer _noteAutoSaveTimer = new();

    private Func<SongModel?>? _getCurrentSong;
    private Func<LibraryData>? _getLibrary;
    private Action? _onLibraryMutated;
    private Action? _onSongMutated;
    private Action<string>? _setStatus;
    private Action<ElectricSoloFretboardContext>? _onOpenElectricSoloImport;
    private Action<string>? _onOpenTuner;
    private Action<StudioWorkbench>? _onWorkbenchRequested;
    private Action<AudioDeckTrackRecord, string?>? _onBindDeckTrackToCurrentSong;
    private Action<AudioDeckTrackRecord, string?>? _onCreateSongFromDeckTrack;
    private Action<GuitarToneKind>? _onToneChanged;
    private Action<UIElement>? _onOpenVolumeMixer;
    private LibraryStore? _store;

    // Top fretboard bar controls
    private TextBlock _summaryKeyText = null!;
    private TextBlock _summarySubText = null!;
    private StackPanel _legendPanel = null!;
    private ComboBox _tonicBox = null!;
    private ComboBox _scaleBox = null!;
    private ComboBox _tuningBox = null!;
    private ComboBox _capoBox = null!;
    private ComboBox _toneBox = null!;
    private readonly Dictionary<FretboardLabelMode, Button> _labelModeBtns = [];
    private Button _coordCagedBtn = null!;
    private Button _coord3NpsBtn = null!;
    private Border _cagedTrackBorder = null!;
    private Border _threeNpsTrackBorder = null!;
    private readonly Dictionary<string, Button> _cagedFilterBtns = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<int, Button> _threeNpsBtns = [];
    private Button _capsulePillBtn = null!;
    private Button _mapleWoodBtn = null!;
    private Button _roseWoodBtn = null!;
    private Button _muteBtn = null!;

    // Internal tab indices (stable across workbenches)
    private const int TabLessons = 0;
    private const int TabChordAnatomy = 1;
    private const int TabProgression = 2;
    private const int TabDrills = 3;
    private const int TabEarTrainer = 4;
    private const int TabNotebook = 5;
    private const int TabRealSongDeck = 6;

    // Bottom workbench navigation (7 pages partitioned across DailyGym & TranscribeAndTheory)
    private StudioWorkbench _workbench = StudioWorkbench.TranscribeAndTheory;
    private int _lastDailyGymTab = TabDrills;
    private int _lastTranscribeTab = TabLessons;
    private StackPanel _tabBarPanel = null!;
    private StackPanel _dailyGymNavRight = null!;
    private StackPanel _transcribeNavRight = null!;
    private TextBlock _dailyGymSummaryText = null!;
    private readonly StackPanel[] _tabWrappers = new StackPanel[7];
    private readonly Button[] _tabButtons = new Button[7];
    private readonly Border[] _tabIndicators = new Border[7];
    private readonly UIElement[] _tabPages = new UIElement[7];
    private ScaleDrillStageView _drillStage = null!;
    private EarTrainerStageView _earStage = null!;
    private EarTrainerStageView _realSongDeckStage = null!;
    private int _activeTab;

    // Tab 0: Lessons (4 Tiers · 28 Interactive Practical Guitar Theory Lessons)
    private TextBlock _lessonProgressText = null!;
    private TextBlock _lessonShowAllLink = null!;
    private ProgressBar _lessonProgressBar = null!;
    private UniformGrid _lessonTierSegGrid = null!;
    private TheoryLessonTier? _lessonTierFilter = TheoryLessonTier.Beginner;
    private StackPanel _lessonListPanel = null!;
    private StackPanel _lessonStepTabsPanel = null!;
    private TextBlock _lessonStepCounter = null!;
    private TextBlock _lessonUnitBadge = null!;
    private Button _lessonMasteredBtn = null!;
    private TextBlock _lessonTitleText = null!;
    private TextBlock _lessonSummaryText = null!;
    private TextBlock _lessonStepHeadingText = null!;
    private TextBlock _lessonBodyText = null!;
    private Border _lessonFormulaCard = null!;
    private TextBlock _lessonFormulaText = null!;
    private Border _lessonGlossaryCard = null!;
    private StackPanel _lessonGlossaryList = null!;
    private Border _lessonCompareCard = null!;
    private WrapPanel _lessonCompareWrap = null!;
    private TextBlock _lessonCompareHintText = null!;
    private int _activeCompareIdx = -1;
    private Border _lessonQuizCard = null!;
    private TextBlock _lessonQuizPromptText = null!;
    private Border _lessonQuizFeedbackBorder = null!;
    private TextBlock _lessonQuizFeedbackText = null!;
    private bool _quizSolvedInCurrentStep;
    private WrapPanel _lessonScalePillsWrap = null!;
    private StackPanel _lessonCagedSection = null!;
    private WrapPanel _lessonCagedCardsWrap = null!;
    private WrapPanel _lessonPortalWrap = null!;
    private Button _lessonPrevBtn = null!;
    private Button _lessonNextBtn = null!;
    private Button _lessonApplyDemoBtn = null!;
    private int _activeLessonIndex; // Start at Lesson 01
    private int _activeStepIndex;

    // Tab 1: Chord Anatomy & Reverse Chord Finder
    private bool _reverseFinderMode;
    private VoicingLensKind _activeVoicingLens = VoicingLensKind.AllPositions;
    private bool _chordDiatonicMode = true;
    private bool _chordExploreMode;
    private bool _showChordFingers = true;
    private Button _chordForwardModeBtn = null!;
    private Button _chordReverseModeBtn = null!;
    private StackPanel _chordForwardPanel = null!;
    private StackPanel _chordReversePanel = null!;
    private WrapPanel _reverseStringStripWrap = null!;
    private StackPanel _reverseCandidatesPanel = null!;
    private WrapPanel _voicingLensWrap = null!;
    private StackPanel _chordGallerySection = null!;
    private Button _chordDiatonicBtn = null!;
    private Button _chordFreeBtn = null!;
    private Button _chordBasicBtn = null!;
    private Button _chordExploreBtn = null!;
    private WrapPanel _chordRootWrap = null!;
    private WrapPanel _chordQualityWrap = null!;
    private TextBox _chordCustomSearchBox = null!;
    private TextBlock _chordFunctionText = null!;
    private WrapPanel _chordVariationsWrap = null!;
    private TextBlock _chordAnatomyTitle = null!;
    private TextBlock _chordAnatomySub = null!;
    private Border _chordPagerBox = null!;
    private TextBlock _chordVoicingCounter = null!;
    private ChordDiagramView _chordDiagramView = null!;
    private Grid _chordDecodeGrid = null!;
    private WrapPanel _chordGalleryWrap = null!;
    private TextBlock _chordGalleryHeader = null!;
    private int _selectedChordRootPitch;
    private string _selectedChordQuality = "";
    private string _activeChordSymbol = "C";
    private IReadOnlyList<CagedChordVoicing> _chordVoicings = [];
    private int _chordCandidateIdx;
    private IReadOnlyList<ReverseChordMatch> _reverseMatches = [];
    private int _selectedReverseMatchIdx;

    // Tab 2: Progression & Jam Target Notes
    private VoicingLensKind _voiceLeadLens = VoicingLensKind.Triads234;
    private int _voiceLeadAnchorFret = 5;
    private GrooveCategory? _grooveCategoryFilter;
    private string _selectedGrooveId = "fs_53231323";
    private readonly DispatcherTimer _groovePlayTimer = new();
    private List<TabPlaybackStep> _groovePlaySteps = [];
    private int _groovePlayIdx;
    private bool _groovePlaying;
    private Button? _groovePlayBtn;
    private ScaleDrillStageView.DrillTabSurface? _grooveTabSurface;
    private WrapPanel _progPresetPillsWrap = null!;
    private string _activePresetId = "pop_1564";
    private Button _progPlayBtn = null!;
    private Button _progLoopBtn = null!;
    private Button _progStrumBtn = null!;
    private Button _progArpBtn = null!;
    private ComboBox _progPatternBox = null!;
    private bool _syncingProgPattern;
    private string _lastStrumPatternId = "st_campfire";
    private string _lastFingerPatternId = "fs_53231323";
    private Button _progJamColorsBtn = null!;
    private TextBlock _progBpmText = null!;
    private TextBlock _progActiveBanner = null!;
    private WrapPanel _progQuickAddWrap = null!;
    private WrapPanel _progTimelineWrap = null!;
    private ChordDiagramView _progLiveDiagram = null!;
    private TextBlock _progLiveChordTitle = null!;
    private TextBlock _progLiveChordTones = null!;
    private StackPanel _progLiveTargetPanel = null!;
    private Border _progSuggestionCard = null!;
    private StackPanel _progSuggestionList = null!;
    private List<ProgressionStep> _progressionSteps = [];
    private List<ProgressionStep>? _progReharmBackup;
    private bool _reharmPanelActive;
    private int _reharmTargetIndex = -1;
    private int _reharmTempTonicPitch;
    private bool _reharmTempIsMinor;
    private readonly DispatcherTimer _reharmPreviewTimer = new();
    private List<ProgressionStep> _reharmPreviewQueue = [];
    private int _reharmPreviewIdx;
    private int _progPlayIndex = -1;
    private int _progCurrentBeat; // 0..beats-1
    private int _progBpm = 90;
    private bool _progLoop = true;
    private bool _progArpeggio;
    private bool _progJamColors = true;
    private bool _progPlaying;

    // Tab 3: Personal Theory Notebook
    private string _noteTagFilter = "全部";
    private WrapPanel _noteTagFilterWrap = null!;
    private StackPanel _noteListPanel = null!;
    private TextBox _noteTitleBox = null!;
    private ComboBox _noteTagBox = null!;
    private TextBlock _noteSnapshotBadge = null!;
    private TextBlock _noteSaveStateText = null!;
    private TextBox _noteContentBox = null!;
    private Button _noteApplySnapshotBtn = null!;
    private Button _noteUpdateSnapBtn = null!;
    private Button _noteDeleteBtn = null!;
    private TheoryNoteItem? _selectedNote;
    private bool _populatingNoteEditor;

    private bool _syncingControls;
    private bool _disposed;

    public TheoryStudioView()
    {
        Background = StudioBg;
        Content = BuildLayout();

        _fretboard.FretClicked += (stringIdx, fret, midi) =>
        {
            _audio.PlayNote(midi);
            var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
            var note = MusicTheoryCatalog.MidiToNoteWithOctave(midi, preferFlats);
            var deg = MusicTheoryCatalog.GetDegreeLabel(midi % 12, _fretboard.TonicPitch);
            _setStatus?.Invoke($"指板发声：{note}（{6 - stringIdx}弦 {fret}品 · 当前调内音级：{deg}）");
            if (_activeTab == TabLessons)
                HandleLessonQuizFretClick(stringIdx, fret, midi);
            else if (_activeTab == TabEarTrainer)
                _earStage?.OnFretboardClicked(stringIdx, fret, midi);
            else if (_activeTab == TabRealSongDeck)
                _realSongDeckStage?.OnFretboardClicked(stringIdx, fret, midi);
        };

        _fretboard.CagedBadgeClicked += letter =>
        {
            var isAlreadyFocused = _fretboard.ShowCagedBoxes &&
                                   string.Equals(_fretboard.ActiveCagedFilter, letter, StringComparison.OrdinalIgnoreCase);
            _fretboard.ShowCagedBoxes = true;
            _fretboard.ActiveCagedFilter = isAlreadyFocused ? "ALL" : letter;
            _fretboard.HighlightedChord = null;
            _fretboard.ClearTeachingOverlay();
            SyncTopControlsFromFretboard();
            _fretboard.Refresh();

            if (!isAlreadyFocused)
            {
                PlayAnimatedFretboardTriad();
                _setStatus?.Invoke($"已聚焦 CAGED「{letter}形」把位（再次点击徽章可恢复全指板 5 把位）。");
            }
            else
            {
                _setStatus?.Invoke("已恢复全指板 CAGED 五色咬合全景。");
            }
        };

        _fretboard.ThreeNpsBadgeClicked += npsPos =>
        {
            var isAlready = _fretboard.ShowThreeNpsBoxes && _fretboard.ActiveThreeNpsPosition == npsPos;
            _fretboard.ShowThreeNpsBoxes = true;
            _fretboard.ActiveThreeNpsPosition = isAlready ? 0 : npsPos;
            _fretboard.HighlightedChord = null;
            _fretboard.ClearTeachingOverlay();
            SyncTopControlsFromFretboard();
            _fretboard.Refresh();

            if (!isAlready)
            {
                PlayAnimatedFretboardSequence();
                _setStatus?.Invoke($"已聚焦 3NPS（每弦三音）第 {npsPos} 把位（再次点击恢复全部 7 把位）。");
            }
            else
            {
                _setStatus?.Invoke("已恢复全指板 3NPS 七把位全景。");
            }
        };

        _fretboard.ReversePickedChanged += () =>
        {
            if (_activeTab == 1 && _reverseFinderMode)
                RefreshReverseChordFinder(autoAudition: false);
        };

        _progBeatTimer.Tick += OnProgressionBeatTick;
        _groovePlayTimer.Tick += OnGroovePlayTick;
        _reharmPreviewTimer.Tick += OnReharmPreviewTick;
        _noteAutoSaveTimer.Interval = TimeSpan.FromMilliseconds(550);
        _noteAutoSaveTimer.Tick += (_, _) =>
        {
            _noteAutoSaveTimer.Stop();
            SaveSelectedNote(silent: true);
        };

        SyncTopControlsFromFretboard();
        LoadLesson(0, 0, applyToFretboard: false);
        SelectChordBySymbol("C", syncToFretboard: false, autoAudition: false);
        LoadProgressionPreset(MusicTheoryCatalog.ProgressionPresets[0]);
        SetWorkbench(StudioWorkbench.TranscribeAndTheory, notifyHost: false);
    }

    public void AttachHost(
        Func<SongModel?> getCurrentSong,
        Func<LibraryData> getLibrary,
        Action onLibraryMutated,
        Action<string> setStatus,
        Action? onSongMutated = null,
        LibraryStore? store = null,
        Action<ElectricSoloFretboardContext>? onOpenElectricSoloImport = null,
        Action<string>? onOpenTuner = null,
        Action<StudioWorkbench>? onWorkbenchRequested = null,
        Action<AudioDeckTrackRecord, string?>? onBindDeckTrackToCurrentSong = null,
        Action<AudioDeckTrackRecord, string?>? onCreateSongFromDeckTrack = null,
        Action<GuitarToneKind>? onToneChanged = null,
        Action<UIElement>? onOpenVolumeMixer = null)
    {
        _getCurrentSong = getCurrentSong;
        _getLibrary = getLibrary;
        _onLibraryMutated = onLibraryMutated;
        _onSongMutated = onSongMutated;
        _setStatus = setStatus;
        _store = store;
        _onOpenElectricSoloImport = onOpenElectricSoloImport;
        _onOpenTuner = onOpenTuner;
        _onWorkbenchRequested = onWorkbenchRequested;
        _onBindDeckTrackToCurrentSong = onBindDeckTrackToCurrentSong;
        _onCreateSongFromDeckTrack = onCreateSongFromDeckTrack;
        _onToneChanged = onToneChanged;
        _onOpenVolumeMixer = onOpenVolumeMixer;
        SetTone(GuitarAudioService.DefaultTone, notifyHost: false);
        SetVolume(GuitarAudioService.DefaultVolume);
        RebuildLessonList();
        UpdateLessonMasteredButton();
        RefreshNotesList();
        RefreshDailyGymSummary();
    }

    public void SetTone(GuitarToneKind tone, bool notifyHost = false)
    {
        _audio.Tone = tone;
        GuitarAudioService.DefaultTone = tone;
        if (_toneBox is not null)
        {
            _syncingControls = true;
            try
            {
                for (var i = 0; i < _toneBox.Items.Count; i++)
                {
                    if (_toneBox.Items[i] is ComboBoxItem { Tag: GuitarToneKind tk } && tk == tone)
                    {
                        _toneBox.SelectedIndex = i;
                        break;
                    }
                }
            }
            finally
            {
                _syncingControls = false;
            }
        }
        if (notifyHost)
            _onToneChanged?.Invoke(tone);
        _drillStage?.OnToneChanged();
    }

    public void SetVolume(double volume)
    {
        var clamped = Math.Clamp(volume, 0.0, 1.0);
        _audio.Volume = clamped;
        GuitarAudioService.DefaultVolume = clamped;
        _drillStage?.OnAudioVolumesChanged();
    }

    public void SetAudioVolumes(double auditionVolume, double metronomeVolume)
    {
        var clampedAud = Math.Clamp(auditionVolume, 0.0, 1.0);
        var clampedMet = Math.Clamp(metronomeVolume, 0.0, 1.0);
        _audio.Volume = clampedAud;
        GuitarAudioService.DefaultVolume = clampedAud;
        MetronomeService.DefaultVolume = clampedMet;
        _drillStage?.OnAudioVolumesChanged();
    }

    public void SetWorkbench(StudioWorkbench workbench, bool notifyHost = false)
    {
        _workbench = workbench;
        SyncNavRightActionsVisibility();

        RebuildWorkbenchTabStrip();
        RefreshDailyGymSummary();

        var targetTab = workbench == StudioWorkbench.DailyGym ? _lastDailyGymTab : _lastTranscribeTab;
        if (!TabBelongsToWorkbench(targetTab, workbench))
            targetTab = workbench == StudioWorkbench.DailyGym ? TabDrills : TabLessons;

        SwitchTab(targetTab, allowWorkbenchSync: false);
        if (notifyHost)
            _onWorkbenchRequested?.Invoke(workbench);
    }

    private void SyncNavRightActionsVisibility()
    {
        var isDailyGym = _workbench == StudioWorkbench.DailyGym;
        if (_dailyGymNavRight is not null)
            _dailyGymNavRight.Visibility = isDailyGym ? Visibility.Visible : Visibility.Collapsed;
        if (_transcribeNavRight is not null)
            _transcribeNavRight.Visibility = isDailyGym ? Visibility.Collapsed : Visibility.Visible;
    }

    public void OpenGrooveWorkshopForCurrentSong()
    {
        SetWorkbench(StudioWorkbench.TranscribeAndTheory, notifyHost: true);
        SyncWithCurrentSong(silent: true);
        SwitchTab(TabProgression, allowWorkbenchSync: false);
        ImportProgressionFromCurrentSong();
        ShowGrooveWorkshop();
    }

    public void OnEnteredStudio(StudioWorkbench? targetWorkbench = null)
    {
        if (targetWorkbench.HasValue)
            SetWorkbench(targetWorkbench.Value, notifyHost: false);
        RebuildLessonList();
        UpdateLessonMasteredButton();
        RefreshNotesList();
        RefreshDailyGymSummary();
    }

    public void OnLeftStudio()
    {
        FlushPendingNoteSave();
        StopProgressionPlayback();
        StopGroovePreviewPlayback();
        StopReharmPreviewPlayback();
        _drillStage?.StopPlayback();
        _earStage?.StopPlayback();
        _realSongDeckStage?.StopPlayback();
        _fretboard.StopAnimations();
        _audio.Stop();
    }

    public bool HandleSpaceKey()
    {
        if (_activeTab == TabRealSongDeck)
        {
            _realSongDeckStage?.HandleSpaceKey();
            return true;
        }
        if (_activeTab == TabEarTrainer)
        {
            _earStage?.HandleSpaceKey();
            return true;
        }
        if (_activeTab == TabDrills)
        {
            _drillStage?.TogglePlaybackFromShortcut();
            return true;
        }
        if (_activeTab == TabProgression)
        {
            ToggleProgressionPlayback();
            return true;
        }
        if (_activeTab == TabChordAnatomy)
        {
            PlayActiveChord(arpeggio: false);
            return true;
        }
        if (_activeTab == TabLessons)
        {
            PlayAnimatedFretboardSequence();
            return true;
        }
        return false;
    }

    public bool HandleEnterKey()
    {
        if (_activeTab == TabEarTrainer)
            return _earStage?.HandleEnterKey() == true;
        return false;
    }

    public void OpenChordInAnatomy(string chordSymbol)
    {
        if (string.IsNullOrWhiteSpace(chordSymbol)) return;
        _reverseFinderMode = false;
        _activeVoicingLens = VoicingLensKind.AllPositions;
        SyncWithCurrentSong(silent: true);
        SwitchTab(TabChordAnatomy);
        SelectChordBySymbol(chordSymbol, syncToFretboard: true, autoAudition: true);
        RebuildChordRootButtons();
        RebuildChordQualityButtons();
    }

    public void SyncWithCurrentSong(bool silent = false)
    {
        var song = _getCurrentSong?.Invoke();
        if (song is null) return;

        var hasSelectedKey = !string.IsNullOrWhiteSpace(song.SelectedKey);
        var keyStr = hasSelectedKey ? song.SelectedKey : song.OriginalKey;
        var capo = MusicTheoryCatalog.ParseCapoNumber(song.Capo);
        var parsedKey = ChordTranspose.ReadKey(keyStr);
        if (parsedKey is { } pk)
        {
            // SelectedKey is the fingering/play key on the score; concert pitch on FretboardCanvas shifts by Capo.
            _fretboard.TonicPitch = hasSelectedKey ? ((pk.Pitch + capo) % 12 + 12) % 12 : pk.Pitch;
            if (pk.Minor && !_fretboard.Scale.IsMinorFamily)
                _fretboard.Scale = MusicTheoryCatalog.GetScale("natural_minor");
            else if (!pk.Minor && _fretboard.Scale.IsMinorFamily)
                _fretboard.Scale = MusicTheoryCatalog.GetScale("major");
        }

        _fretboard.Capo = capo;
        _fretboard.HighlightedChord = null;
        _fretboard.JamTargetColorMode = false;
        SyncTopControlsFromFretboard();
        RebuildChordRootButtons();
        RebuildProgressionQuickAddBar();
        _fretboard.Refresh();

        if (!silent)
        {
            var capoHint = _fretboard.Capo > 0 ? $" · Capo {_fretboard.Capo}" : "";
            _setStatus?.Invoke($"已同步当前曲谱《{song.Title}》调性：{MusicTheoryCatalog.NoteName(_fretboard.TonicPitch, MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch))} {_fretboard.Scale.Name}{capoHint}。");
        }
    }

    private ElectricSoloFretboardContext BuildCurrentFretboardSoloContext()
    {
        var tonic = ((_fretboard.TonicPitch % 12) + 12) % 12;
        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        var isMinor = _fretboard.Scale.IsMinorFamily;
        var keyLabel = MusicTheoryCatalog.NoteName(tonic, preferFlats) + (isMinor ? "m" : "");
        var tuning = _fretboard.Tuning;

        var posLabel = "中把位甜区 (5–12品)";
        var minFret = 5;
        var maxFret = 12;

        if (_fretboard.ShowThreeNpsBoxes && _fretboard.ActiveThreeNpsPosition is >= 1 and <= 7)
        {
            var npsBoxes = MusicTheoryCatalog.ComputeThreeNpsBoxes(tonic, _fretboard.Scale, tuning, FretboardCanvas.TotalFrets);
            var matched = npsBoxes
                .Where(b => b.PositionNumber == _fretboard.ActiveThreeNpsPosition)
                .OrderBy(b => Math.Abs((b.MinFret + b.MaxFret) * 0.5 - 8.5))
                .FirstOrDefault();
            if (matched is not null)
            {
                minFret = matched.MinFret;
                maxFret = matched.MaxFret;
                posLabel = $"3NPS 第 {matched.PositionNumber} 把位 ({minFret}–{maxFret}品)";
            }
        }
        else if (_fretboard.ShowCagedBoxes &&
                 !string.IsNullOrWhiteSpace(_fretboard.ActiveCagedFilter) &&
                 !string.Equals(_fretboard.ActiveCagedFilter, "ALL", StringComparison.OrdinalIgnoreCase))
        {
            var cagedBoxes = MusicTheoryCatalog.ComputeCagedBoxes(tonic, isMinor, tuning, FretboardCanvas.TotalFrets);
            var matched = cagedBoxes
                .Where(b => string.Equals(b.ShapeLetter, _fretboard.ActiveCagedFilter, StringComparison.OrdinalIgnoreCase))
                .OrderBy(b => Math.Abs((b.MinFret + b.MaxFret) * 0.5 - 8.5))
                .FirstOrDefault();
            if (matched is not null)
            {
                var (_, _, spanMin, spanMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(
                    matched, tonic, _fretboard.Scale, tuning, _fretboard.Capo, FretboardCanvas.TotalFrets);
                minFret = spanMin;
                maxFret = spanMax;
                posLabel = $"CAGED {matched.ShapeLetter} 形 ({minFret}–{maxFret}品)";
            }
        }

        var currentSong = _getCurrentSong?.Invoke();
        IReadOnlyList<string>? progChords = _activeTab == 2 && _progressionSteps.Count > 0
            ? _progressionSteps.Select(s => s.ChordName).ToList()
            : null;

        return new ElectricSoloFretboardContext(
            TonicPitch: tonic,
            KeyLabel: keyLabel,
            IsMinor: isMinor,
            ScaleName: _fretboard.Scale.Name,
            TuningId: tuning.Id,
            TuningName: tuning.Name,
            PositionLabel: posLabel,
            MinFret: minFret,
            MaxFret: maxFret,
            SourceSongTitle: currentSong is { Title.Length: > 0 } && currentSong.Title != "未命名歌曲" ? currentSong.Title : null,
            ProgressionChords: progChords);
    }

    // ─── Top-Level Visual Architecture ────────────────────────────────────────────────

    private UIElement BuildLayout()
    {
        var root = new Grid { Background = Brushes.White };
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        // ─── Row 0: Flush Pure-White Fretboard Instrument Deck (Zero Box-in-Box) ──────
        var boardCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(0, 0, 0, 1),
            Padding = new Thickness(18, 7, 18, 6)
        };

        var boardStack = new StackPanel();

        // Top minimal status + legend + clean monochrome audio controls
        var topStrip = new DockPanel { Margin = new Thickness(0, 0, 0, 3) };

        var rightActions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

        var playShapeBtn = CreatePillButton("", isPrimary: false, toolTip: "按音阶/CAGED 把位顺序逐音试听并在指板同步发光");
        playShapeBtn.Content = AppIcons.IconLabel(AppIcons.PlayTriangle, "播指型", iconSize: 10.5, filled: true, gap: 5);
        playShapeBtn.FontWeight = FontWeights.SemiBold;
        playShapeBtn.Margin = new Thickness(0, 0, 6, 0);
        playShapeBtn.Click += (_, _) => PlayAnimatedFretboardSequence();

        var playTriadBtn = CreateGhostActionButton("听和弦", toolTip: "扫弦试听当前把位内置核心和弦");
        playTriadBtn.Margin = new Thickness(0, 0, 4, 0);
        playTriadBtn.Click += (_, _) => PlayAnimatedFretboardTriad();

        var syncSongBtn = CreateGhostActionButton("", toolTip: "读取当前正在编辑曲谱的调号与变调夹");
        syncSongBtn.Content = AppIcons.IconLabel(AppIcons.SyncLink, "同步曲谱", iconSize: 12.5, gap: 5);
        syncSongBtn.Margin = new Thickness(0, 0, 4, 0);
        syncSongBtn.Click += (_, _) => SyncWithCurrentSong(silent: false);

        var isCompactScreen = SystemParameters.WorkArea.Height <= 760;
        _fretboard.Height = isCompactScreen ? 182 : 202;
        _fretboard.Margin = new Thickness(0, 0, 0, 2);

        var compactBtn = CreateGhostActionButton("", toolTip: "收紧或展开指板高度，留出更多下方学习与练功房空间");
        compactBtn.Content = AppIcons.IconLabel(isCompactScreen ? AppIcons.ChevronDown : AppIcons.ChevronUp, isCompactScreen ? "展开" : "精简", iconSize: 12, gap: 4);
        compactBtn.Margin = new Thickness(0, 0, 4, 0);
        var isCompactBoard = isCompactScreen;
        compactBtn.Click += (_, _) =>
        {
            isCompactBoard = !isCompactBoard;
            _fretboard.Height = isCompactBoard ? 178 : 220;
            compactBtn.Content = AppIcons.IconLabel(isCompactBoard ? AppIcons.ChevronDown : AppIcons.ChevronUp, isCompactBoard ? "展开" : "精简", iconSize: 12, gap: 4);
        };

        var woodSeg = CreateSegmentedContainer();
        woodSeg.Margin = new Thickness(0, 0, 6, 0);
        var woodStack = (StackPanel)woodSeg.Child;
        _mapleWoodBtn = CreateSegButton("枫木");
        _mapleWoodBtn.Click += (_, _) => { _fretboard.DarkRosewood = false; UpdateWoodSegStyles(); _fretboard.Refresh(); };
        _roseWoodBtn = CreateSegButton("玫瑰木");
        _roseWoodBtn.Click += (_, _) => { _fretboard.DarkRosewood = true; UpdateWoodSegStyles(); _fretboard.Refresh(); };
        woodStack.Children.Add(_mapleWoodBtn);
        woodStack.Children.Add(_roseWoodBtn);

        _toneBox = new ComboBox { Width = 104, Height = 26, Margin = new Thickness(0, 0, 6, 0), ToolTip = "切换指板、和弦与练功房的吉他物理建模音色（全应用同步）" };
        foreach (var (kind, label) in GuitarAudioService.AllTones)
            _toneBox.Items.Add(new ComboBoxItem { Content = label, Tag = kind });
        _toneBox.SelectedIndex = 0;
        _toneBox.SelectionChanged += (_, _) =>
        {
            if (_syncingControls || _toneBox.SelectedItem is not ComboBoxItem { Tag: GuitarToneKind tk }) return;
            _audio.Tone = tk;
            GuitarAudioService.DefaultTone = tk;
            Services.SoundFontGuitarEngine.PrewarmToneAsync(tk);
            _onToneChanged?.Invoke(tk);
            _setStatus?.Invoke($"已切换吉他试听音色：{GuitarAudioService.GetToneDisplayName(tk)}。");
        };

        _muteBtn = CreateGhostActionButton("", toolTip: "静音 / 取消静音");
        _muteBtn.Content = AppIcons.Icon(AppIcons.VolumeOn, size: 14);
        _muteBtn.Padding = new Thickness(7, 4, 7, 4);
        _muteBtn.Click += (_, _) =>
        {
            _audio.IsMuted = !_audio.IsMuted;
            _muteBtn.Content = AppIcons.Icon(_audio.IsMuted ? AppIcons.VolumeOff : AppIcons.VolumeOn, size: 14);
            StyleTogglePill(_muteBtn, _audio.IsMuted, "#DC2626");
        };

        rightActions.Children.Add(woodSeg);
        rightActions.Children.Add(_toneBox);
        rightActions.Children.Add(new Border { Width = 1, Height = 14, Background = CardBorder, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 0) });
        rightActions.Children.Add(playShapeBtn);
        rightActions.Children.Add(playTriadBtn);
        rightActions.Children.Add(syncSongBtn);
        rightActions.Children.Add(compactBtn);
        rightActions.Children.Add(_muteBtn);
        DockPanel.SetDock(rightActions, Dock.Right);
        topStrip.Children.Add(rightActions);

        var leftInfo = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        _summaryKeyText = new TextBlock
        {
            FontSize = 15,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 10, 0)
        };

        _summarySubText = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 12, 0)
        };
        var legendDivider = new Border
        {
            Width = 1,
            Height = 13,
            Background = CardBorder,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 12, 0)
        };
        _legendPanel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

        leftInfo.Children.Add(_summaryKeyText);
        leftInfo.Children.Add(_summarySubText);
        leftInfo.Children.Add(legendDivider);
        leftInfo.Children.Add(_legendPanel);
        topStrip.Children.Add(leftInfo);

        boardStack.Children.Add(topStrip);
        boardStack.Children.Add(_fretboard);
        boardStack.Children.Add(BuildSleekControlDock());

        boardCard.Child = boardStack;
        Grid.SetRow(boardCard, 0);
        root.Children.Add(boardCard);

        // ─── Row 1: Flush Pure-White Lower Workspace (Unified Tab + Contextual Actions Bar) ──
        var studioGrid = new Grid { Background = Brushes.White };
        studioGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Single-row Underline Tabs + Contextual Right Actions
        studioGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Active Stage

        // Modern Linear-Style Underline Tab Navigation Bar (Merges DailyGym summary cleanly on the right)
        var navBorder = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(0, 0, 0, 1),
            Padding = new Thickness(20, 0, 20, 0)
        };
        var navDock = new DockPanel();

        var navRightHost = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(12, 0, 0, 0)
        };

        // Contextual right actions for DailyGym: quiet summary pill + quick 5-min ear warmup (no redundant extra row!)
        _dailyGymNavRight = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center,
            Visibility = Visibility.Collapsed
        };
        _dailyGymSummaryText = new TextBlock
        {
            Text = "今日 0 分钟 · 练耳待开启",
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        var summaryPill = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(9, 3, 9, 3),
            Margin = new Thickness(0, 0, 8, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Child = _dailyGymSummaryText
        };
        _dailyGymNavRight.Children.Add(summaryPill);

        var startEarWarmupBtn = CreateGhostActionButton("",
            toolTip: "切入「五阶练耳训练」并立即开始 8 题综合热身");
        startEarWarmupBtn.Content = AppIcons.IconLabel(AppIcons.Clock, "5 分钟练耳热身", iconSize: 12.5, gap: 5);
        startEarWarmupBtn.Click += (_, _) =>
        {
            SwitchTab(TabEarTrainer, allowWorkbenchSync: false);
            _earStage?.StartDailyWarmupFromShortcut();
        };
        _dailyGymNavRight.Children.Add(startEarWarmupBtn);

        // Contextual right actions for TranscribeAndTheory: Solo composer + fretboard snapshot
        _transcribeNavRight = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center
        };

        var soloFromBoardBtn = CreateGhostActionButton("",
            toolTip: "把当前指板的调性、音阶、调弦与 CAGED/3NPS 把位区间带入「AI 识谱导入 · 电吉他 Solo」，一键生成专属 Prompt");
        soloFromBoardBtn.Content = AppIcons.IconLabel(AppIcons.Sparkle, "按当前把位编 Solo", iconSize: 12.5, gap: 5);
        soloFromBoardBtn.Margin = new Thickness(0, 0, 4, 0);
        soloFromBoardBtn.Click += (_, _) =>
        {
            var ctx = BuildCurrentFretboardSoloContext();
            _onOpenElectricSoloImport?.Invoke(ctx);
        };
        _transcribeNavRight.Children.Add(soloFromBoardBtn);

        var navSep = new Border { Width = 1, Height = 12, Background = CardBorder, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(2, 0, 4, 0) };
        _transcribeNavRight.Children.Add(navSep);

        var quickSaveSnapBtn = CreateGhostActionButton("", toolTip: "随时把上方指板的调号、CAGED 把位与和弦拍成快照存入「我的乐理收集本」");
        quickSaveSnapBtn.Content = AppIcons.IconLabel(AppIcons.Bookmark, "收藏当前指板", iconSize: 12.5, gap: 5);
        quickSaveSnapBtn.Click += (_, _) =>
        {
            SwitchTab(5);
            CreateTheoryNoteFromCurrentFretboard();
        };
        _transcribeNavRight.Children.Add(quickSaveSnapBtn);

        navRightHost.Children.Add(_dailyGymNavRight);
        navRightHost.Children.Add(_transcribeNavRight);
        DockPanel.SetDock(navRightHost, Dock.Right);
        navDock.Children.Add(navRightHost);

        _tabBarPanel = new StackPanel { Orientation = Orientation.Horizontal };
        (string IconPath, string Label)[] tabSpecs =
        [
            (AppIcons.BookOpen, "28 节乐理课"),
            (AppIcons.GridChord, "和弦解剖"),
            (AppIcons.RhythmBars, "进行与律动"),
            (AppIcons.Bolt, "指板练功房 (39)"),
            (AppIcons.EarWave, "五阶练耳训练"),
            (AppIcons.Bookmark, "收集本"),
            (AppIcons.Headphones, "真歌扒谱定调")
        ];
        for (var i = 0; i < tabSpecs.Length; i++)
        {
            var idx = i;
            var wrapper = new StackPanel { Margin = new Thickness(0, 0, 22, 0) };
            var btn = new Button
            {
                Content = AppIcons.IconLabel(tabSpecs[i].IconPath, tabSpecs[i].Label, iconSize: 13.5, gap: 6),
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Padding = new Thickness(2, 10, 2, 9),
                FontSize = 12.8,
                Cursor = Cursors.Hand
            };
            btn.Click += (_, _) => SwitchTab(idx);
            var indicator = new Border
            {
                Height = 2,
                CornerRadius = new CornerRadius(1),
                Background = AppDialogs.InkBrush,
                Visibility = Visibility.Hidden
            };
            _tabWrappers[i] = wrapper;
            _tabButtons[i] = btn;
            _tabIndicators[i] = indicator;
            wrapper.Children.Add(btn);
            wrapper.Children.Add(indicator);
        }
        var tabBarScroll = new ScrollViewer
        {
            HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = _tabBarPanel
        };
        navDock.Children.Add(tabBarScroll);
        navBorder.Child = navDock;
        Grid.SetRow(navBorder, 0);
        studioGrid.Children.Add(navBorder);

        _drillStage = new ScaleDrillStageView(
            _fretboard,
            _audio,
            SyncTopControlsFromFretboard,
            () => _getCurrentSong?.Invoke(),
            () => _getLibrary?.Invoke(),
            () =>
            {
                _onLibraryMutated?.Invoke();
                RefreshDailyGymSummary();
            },
            () =>
            {
                _onSongMutated?.Invoke();
                _onLibraryMutated?.Invoke();
            },
            msg => _setStatus?.Invoke(msg),
            target => _onOpenVolumeMixer?.Invoke(target));

        _earStage = new EarTrainerStageView(
            _fretboard,
            _audio,
            () => _getLibrary?.Invoke(),
            () =>
            {
                _onLibraryMutated?.Invoke();
                RefreshDailyGymSummary();
            },
            exportedSteps =>
            {
                StopProgressionPlayback();
                _progressionSteps = exportedSteps;
                RebuildProgressionTimeline();
                UpdateProgressionLivePanel(_progressionSteps.FirstOrDefault());
                SwitchTab(TabProgression);
                ActivateProgressionStep(0, playSound: true);
                _setStatus?.Invoke($"已从「五阶练耳训练」将 4 小节和弦走向导入进行台：{string.Join(" → ", exportedSteps.Select(s => s.ChordName))}");
            },
            msg => _setStatus?.Invoke(msg),
            SyncTopControlsFromFretboard,
            () => _store,
            scope: EarStageScope.PureEarTraining,
            onOpenRealSongDeckPortal: () => SwitchTab(TabRealSongDeck));

        _realSongDeckStage = new EarTrainerStageView(
            _fretboard,
            _audio,
            () => _getLibrary?.Invoke(),
            () => _onLibraryMutated?.Invoke(),
            _ => { },
            msg => _setStatus?.Invoke(msg),
            SyncTopControlsFromFretboard,
            () => _store,
            scope: EarStageScope.RealSongDeckOnly,
            onBindDeckTrackToCurrentSong: (track, key) => _onBindDeckTrackToCurrentSong?.Invoke(track, key),
            onCreateSongFromDeckTrack: (track, key) => _onCreateSongFromDeckTrack?.Invoke(track, key));

        var tabHost = new Grid();
        _tabPages[TabLessons] = BuildLessonsTab();
        _tabPages[TabChordAnatomy] = WrapStagePadding(BuildChordAnatomyTab());
        _tabPages[TabProgression] = WrapStagePadding(BuildProgressionTab());
        _tabPages[TabDrills] = WrapStagePadding(_drillStage);
        _tabPages[TabEarTrainer] = WrapStagePadding(_earStage);
        _tabPages[TabNotebook] = WrapStagePadding(BuildNotebookTab());
        _tabPages[TabRealSongDeck] = WrapStagePadding(_realSongDeckStage);
        foreach (var page in _tabPages)
            tabHost.Children.Add(page);

        Grid.SetRow(tabHost, 1);
        studioGrid.Children.Add(tabHost);

        Grid.SetRow(studioGrid, 1);
        root.Children.Add(studioGrid);

        return root;
    }

    private static Border WrapStagePadding(UIElement content) => new()
    {
        Padding = new Thickness(20, 14, 20, 14),
        Background = Brushes.White,
        Child = content
    };

    private static Button CreateGhostActionButton(string text, string? toolTip = null) => new()
    {
        Content = text,
        Background = Brushes.Transparent,
        BorderBrush = Brushes.Transparent,
        BorderThickness = new Thickness(1),
        Foreground = AppDialogs.MutedBrush,
        Padding = new Thickness(9, 4, 9, 4),
        FontSize = 11.8,
        Cursor = Cursors.Hand,
        ToolTip = toolTip
    };

    private UIElement BuildSleekControlDock()
    {
        var dock = new Border
        {
            Background = Brushes.Transparent,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(0, 1, 0, 0),
            Padding = new Thickness(0, 5, 0, 0),
            Margin = new Thickness(0, 2, 0, 0)
        };

        var wrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };

        // 1. Key + Scale
        wrap.Children.Add(MakeDockLabel("调号"));
        _tonicBox = new ComboBox { Width = 50, Height = 26, Margin = new Thickness(0, 2, 6, 2) };
        for (var i = 0; i < 12; i++)
            _tonicBox.Items.Add(new ComboBoxItem { Content = MusicTheoryCatalog.TonicLabels[i], Tag = i });
        _tonicBox.SelectionChanged += (_, _) =>
        {
            if (_syncingControls || _tonicBox.SelectedItem is not ComboBoxItem { Tag: int pc }) return;
            _fretboard.TonicPitch = pc;
            _fretboard.HighlightedChord = null;
            NotifyFretboardManualChange();
        };
        wrap.Children.Add(_tonicBox);

        _scaleBox = new ComboBox { Width = 148, Height = 26, Margin = new Thickness(0, 2, 8, 2) };
        foreach (var sc in MusicTheoryCatalog.Scales)
            _scaleBox.Items.Add(new ComboBoxItem { Content = $"{sc.Name}", Tag = sc.Id });
        _scaleBox.SelectionChanged += (_, _) =>
        {
            if (_syncingControls || _scaleBox.SelectedItem is not ComboBoxItem { Tag: string id }) return;
            _fretboard.Scale = MusicTheoryCatalog.GetScale(id);
            NotifyFretboardManualChange();
        };
        wrap.Children.Add(_scaleBox);

        // 2. Segmented Label Mode Switcher (音级 | 音名 | 音程)
        var labelSeg = CreateSegmentedContainer();
        labelSeg.Margin = new Thickness(0, 2, 8, 2);
        var labelSegStack = (StackPanel)labelSeg.Child;
        (FretboardLabelMode Mode, string Text)[] labelItems =
        [
            (FretboardLabelMode.ScaleDegree, "音级"),
            (FretboardLabelMode.NoteName, "音名"),
            (FretboardLabelMode.Interval, "音程")
        ];
        foreach (var (mode, text) in labelItems)
        {
            var m = mode;
            var b = CreateSegButton(text);
            b.Click += (_, _) =>
            {
                _fretboard.LabelMode = m;
                UpdateLabelSegStyles();
                _fretboard.Refresh();
            };
            _labelModeBtns[m] = b;
            labelSegStack.Children.Add(b);
        }
        wrap.Children.Add(labelSeg);

        // 3. Coordinate System Switcher (CAGED | 3NPS) + Dynamic Position Track
        var coordSeg = CreateSegmentedContainer();
        coordSeg.Margin = new Thickness(0, 2, 6, 2);
        var coordStack = (StackPanel)coordSeg.Child;
        _coordCagedBtn = CreateSegButton("CAGED");
        _coordCagedBtn.ToolTip = "五把位盒子坐标系（最适合和弦内音定位与弹唱加花）";
        _coordCagedBtn.Click += (_, _) =>
        {
            _fretboard.ShowThreeNpsBoxes = false;
            _fretboard.ShowCagedBoxes = true;
            _drillStage?.SyncPositionModeFromFretboard();
            SyncTopControlsFromFretboard();
            _fretboard.Refresh();
        };
        _coord3NpsBtn = CreateSegButton("3NPS");
        _coord3NpsBtn.ToolTip = "每弦三音斜向七把位坐标系（最适合音阶模进、跨把与高速连奏）";
        _coord3NpsBtn.Click += (_, _) =>
        {
            _fretboard.ShowThreeNpsBoxes = true;
            _fretboard.ShowCapsules = false;
            _drillStage?.SyncPositionModeFromFretboard();
            SyncTopControlsFromFretboard();
            _fretboard.Refresh();
        };
        coordStack.Children.Add(_coordCagedBtn);
        coordStack.Children.Add(_coord3NpsBtn);
        wrap.Children.Add(coordSeg);

        _cagedTrackBorder = CreateSegmentedContainer();
        _cagedTrackBorder.Margin = new Thickness(0, 2, 6, 2);
        var cagedStack = (StackPanel)_cagedTrackBorder.Child;
        (string Code, string Label, string Tip)[] cagedItems =
        [
            ("OFF", "关", "隐藏 CAGED 把位框"),
            ("ALL", "全", "显示全指板 5 个咬合把位"),
            ("C", "C", "聚焦 C 指型把位（橄榄绿）"),
            ("A", "A", "聚焦 A 指型把位（樱桃粉）"),
            ("G", "G", "聚焦 G 指型把位（薰衣草紫）"),
            ("E", "E", "聚焦 E 指型把位（钴蓝）"),
            ("D", "D", "聚焦 D 指型把位（青碧）")
        ];
        foreach (var (code, label, tip) in cagedItems)
        {
            var c = code;
            var btn = CreateSegButton(label, minWidth: c.Length == 1 ? 22 : 25);
            btn.ToolTip = tip;
            btn.Click += (_, _) =>
            {
                _fretboard.ShowThreeNpsBoxes = false;
                if (c == "OFF")
                {
                    _fretboard.ShowCagedBoxes = false;
                }
                else
                {
                    _fretboard.ShowCagedBoxes = true;
                    _fretboard.ActiveCagedFilter = c;
                    _fretboard.HighlightedChord = null;
                }
                SyncTopControlsFromFretboard();
                _fretboard.Refresh();
            };
            _cagedFilterBtns[c] = btn;
            cagedStack.Children.Add(btn);
        }
        wrap.Children.Add(_cagedTrackBorder);

        _threeNpsTrackBorder = CreateSegmentedContainer();
        _threeNpsTrackBorder.Visibility = Visibility.Collapsed;
        _threeNpsTrackBorder.Margin = new Thickness(0, 2, 6, 2);
        var npsStack = (StackPanel)_threeNpsTrackBorder.Child;
        for (var p = 0; p <= 7; p++)
        {
            var posNum = p;
            var lbl = posNum == 0 ? "全" : $"{posNum}把";
            var nb = CreateSegButton(lbl, minWidth: 25);
            nb.ToolTip = posNum == 0 ? "显示全部 7 个每弦三音把位" : $"聚焦 3NPS 第 {posNum} 把位";
            nb.Click += (_, _) =>
            {
                _fretboard.ShowThreeNpsBoxes = true;
                _fretboard.ActiveThreeNpsPosition = posNum;
                _fretboard.HighlightedChord = null;
                SyncTopControlsFromFretboard();
                _fretboard.Refresh();
            };
            _threeNpsBtns[posNum] = nb;
            npsStack.Children.Add(nb);
        }
        wrap.Children.Add(_threeNpsTrackBorder);

        _capsulePillBtn = CreatePillButton("双音胶囊", isPrimary: false, toolTip: "用柔和胶囊圈出每根弦上的五声音阶双音对");
        _capsulePillBtn.Padding = new Thickness(8, 3, 8, 3);
        _capsulePillBtn.Margin = new Thickness(0, 2, 6, 2);
        _capsulePillBtn.Click += (_, _) =>
        {
            _fretboard.ShowCapsules = !_fretboard.ShowCapsules;
            if (_fretboard.ShowCapsules) _fretboard.ShowCagedBoxes = true;
            SyncTopControlsFromFretboard();
            _fretboard.Refresh();
        };
        wrap.Children.Add(_capsulePillBtn);

        // 4. Tuning + Capo (now fits comfortably on 1 single row with full labels unclipped)
        _tuningBox = new ComboBox { Width = 156, Height = 26, Margin = new Thickness(0, 2, 6, 2), ToolTip = "切换吉他调弦（Standard / Drop D / DADGAD / Open G 等）" };
        foreach (var t in MusicTheoryCatalog.Tunings)
            _tuningBox.Items.Add(new ComboBoxItem { Content = t.Name, Tag = t.Id });
        _tuningBox.SelectionChanged += (_, _) =>
        {
            if (_syncingControls || _tuningBox.SelectedItem is not ComboBoxItem { Tag: string tid }) return;
            _fretboard.Tuning = MusicTheoryCatalog.GetTuning(tid);
            NotifyFretboardManualChange();
        };
        wrap.Children.Add(_tuningBox);

        _capoBox = new ComboBox { Width = 84, Height = 26, Margin = new Thickness(0, 2, 0, 2), ToolTip = "变调夹品位" };
        _capoBox.Items.Add(new ComboBoxItem { Content = "不夹", Tag = 0 });
        for (var c = 1; c <= 11; c++)
            _capoBox.Items.Add(new ComboBoxItem { Content = $"Capo {c}", Tag = c });
        _capoBox.SelectionChanged += (_, _) =>
        {
            if (_syncingControls || _capoBox.SelectedItem is not ComboBoxItem { Tag: int capo }) return;
            _fretboard.Capo = capo;
            NotifyFretboardManualChange();
        };
        wrap.Children.Add(_capoBox);

        dock.Child = wrap;
        return dock;
    }

    // ─── Tab 0: Interactive Theory & CAGED Academy (4 Tiers · 28 Lessons) ──────────

    private UIElement BuildLessonsTab()
    {
        var grid = new Grid { Background = Brushes.White };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(268) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        // ── Left: Flush #FAFAFA Course Sidebar (Zero Box-in-Box) ──
        var leftRail = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(0, 0, 1, 0)
        };
        var leftGrid = new Grid();
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var sidebarTop = new Border
        {
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(0, 0, 0, 1),
            Padding = new Thickness(14, 12, 14, 10)
        };
        var topStack = new StackPanel();

        // Single-row 4-tier segmented switcher
        var tierSegShell = new Border
        {
            Background = SegTrackBg,
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(2),
            Margin = new Thickness(0, 0, 0, 10)
        };
        _lessonTierSegGrid = new UniformGrid { Rows = 1, Columns = 4 };
        tierSegShell.Child = _lessonTierSegGrid;
        topStack.Children.Add(tierSegShell);

        // Clean progress row + right-aligned "全部 28 课" link
        var progRow = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
        _lessonShowAllLink = new TextBlock
        {
            Text = $"全部 {MusicTheoryCatalog.Lessons.Count} 课",
            FontSize = 11,
            FontWeight = FontWeights.Medium,
            Foreground = AppDialogs.MutedBrush,
            Cursor = Cursors.Hand,
            VerticalAlignment = VerticalAlignment.Center,
            ToolTip = "展开或收起全部四阶 28 节实用乐理课"
        };
        _lessonShowAllLink.MouseLeftButtonDown += (_, _) =>
        {
            _lessonTierFilter = _lessonTierFilter is null
                ? MusicTheoryCatalog.Lessons[Math.Clamp(_activeLessonIndex, 0, MusicTheoryCatalog.Lessons.Count - 1)].Tier
                : null;
            RebuildLessonTierFilterPills();
            RebuildLessonList();
        };
        DockPanel.SetDock(_lessonShowAllLink, Dock.Right);
        progRow.Children.Add(_lessonShowAllLink);

        _lessonProgressText = new TextBlock
        {
            Text = $"已掌握 0 / {MusicTheoryCatalog.Lessons.Count} 课",
            FontSize = 11,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        progRow.Children.Add(_lessonProgressText);
        topStack.Children.Add(progRow);

        _lessonProgressBar = new ProgressBar
        {
            Minimum = 0,
            Maximum = Math.Max(1, MusicTheoryCatalog.Lessons.Count),
            Value = 0,
            Height = 4,
            Foreground = AppDialogs.AccentBrush,
            Background = CardBorder,
            BorderThickness = new Thickness(0)
        };
        topStack.Children.Add(_lessonProgressBar);

        RebuildLessonTierFilterPills();

        sidebarTop.Child = topStack;
        Grid.SetRow(sidebarTop, 0);
        leftGrid.Children.Add(sidebarTop);

        _lessonListPanel = new StackPanel { Margin = new Thickness(8, 6, 8, 12) };
        var listScroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = _lessonListPanel
        };
        Grid.SetRow(listScroll, 1);
        leftGrid.Children.Add(listScroll);

        leftRail.Child = leftGrid;
        Grid.SetColumn(leftRail, 0);
        grid.Children.Add(leftRail);

        // ── Right: Borderless Editorial Lesson Stage (Pure White) ──
        var rightGrid = new Grid { Background = Brushes.White };
        rightGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Editorial Header + Minimal Underline Stepper
        rightGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Open 2-Col Reading + Glossary
        rightGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Minimal Action Footer

        // ── Row 0: Editorial Header ──
        var headerBar = new Border
        {
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(0, 0, 0, 1),
            Padding = new Thickness(28, 16, 28, 0)
        };
        var headerStack = new StackPanel();

        var metaRow = new DockPanel { Margin = new Thickness(0, 0, 0, 5) };
        var rightMetaStack = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        _lessonStepCounter = new TextBlock
        {
            FontSize = 11.5,
            FontFamily = new FontFamily("Consolas, Segoe UI"),
            Foreground = AppDialogs.FaintBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 10, 0)
        };
        rightMetaStack.Children.Add(_lessonStepCounter);

        _lessonMasteredBtn = CreatePillButton("", isPrimary: false, toolTip: "手动标记或通过指板随堂闯关自动点亮已掌握进度");
        _lessonMasteredBtn.FontSize = 11.2;
        _lessonMasteredBtn.Padding = new Thickness(10, 3.5, 10, 3.5);
        _lessonMasteredBtn.Click += (_, _) => ToggleCurrentLessonMastered();
        rightMetaStack.Children.Add(_lessonMasteredBtn);
        DockPanel.SetDock(rightMetaStack, Dock.Right);
        metaRow.Children.Add(rightMetaStack);

        _lessonUnitBadge = new TextBlock
        {
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.AccentBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        metaRow.Children.Add(_lessonUnitBadge);
        headerStack.Children.Add(metaRow);

        _lessonTitleText = new TextBlock
        {
            FontSize = 19,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 3)
        };
        _lessonSummaryText = new TextBlock
        {
            FontSize = 12.5,
            Foreground = AppDialogs.MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 12)
        };
        headerStack.Children.Add(_lessonTitleText);
        headerStack.Children.Add(_lessonSummaryText);

        // Minimal Horizontal Underline Stepper (hugs the header hairline, zero gray shell!)
        _lessonStepTabsPanel = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Margin = new Thickness(0, 0, 0, -1)
        };
        headerStack.Children.Add(_lessonStepTabsPanel);

        headerBar.Child = headerStack;
        Grid.SetRow(headerBar, 0);
        rightGrid.Children.Add(headerBar);

        // ── Row 1: Open 2-Column Editorial Flow (Reading | Hairline | Glossary Margin) ──
        var editorialGrid = new Grid { Background = Brushes.White };
        editorialGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        editorialGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(296) });

        // Left Column: Directly on Pure White (Zero Card Wrapping!)
        var leftColStack = new StackPanel { Margin = new Thickness(28, 20, 28, 20) };

        _lessonStepHeadingText = new TextBlock
        {
            FontSize = 15,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 10)
        };
        leftColStack.Children.Add(_lessonStepHeadingText);

        _lessonBodyText = new TextBlock
        {
            FontSize = 13.8,
            Foreground = AppDialogs.BodyBrush,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 25.5,
            Margin = new Thickness(0, 0, 0, 18)
        };
        leftColStack.Children.Add(_lessonBodyText);

        // Notion-Style Left-Bar Formula Quote Callout
        _lessonFormulaCard = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(245, 249, 246)),
            BorderBrush = AppDialogs.AccentBrush,
            BorderThickness = new Thickness(3, 0, 0, 0),
            CornerRadius = new CornerRadius(0, 8, 8, 0),
            Padding = new Thickness(16, 12, 16, 12),
            Margin = new Thickness(0, 0, 0, 18),
            Visibility = Visibility.Collapsed
        };
        var formulaStack = new StackPanel();
        formulaStack.Children.Add(new TextBlock
        {
            Text = "核心口诀与推导公式",
            FontSize = 10.8,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.AccentBrush,
            Margin = new Thickness(0, 0, 0, 5)
        });
        _lessonFormulaText = new TextBlock
        {
            FontSize = 13.2,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 22
        };
        formulaStack.Children.Add(_lessonFormulaText);
        _lessonFormulaCard.Child = formulaStack;
        leftColStack.Children.Add(_lessonFormulaCard);

        // Clean Inline Scale Formula Pills Strip (Zero Outer Box!)
        var scaleFormulaStack = new StackPanel { Margin = new Thickness(0, 0, 0, 16) };
        scaleFormulaStack.Children.Add(new TextBlock
        {
            Text = "本步音阶配方 · 点击任意音级全指板闪烁发声",
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.FaintBrush,
            Margin = new Thickness(0, 0, 0, 8)
        });
        _lessonScalePillsWrap = new WrapPanel();
        scaleFormulaStack.Children.Add(_lessonScalePillsWrap);
        leftColStack.Children.Add(scaleFormulaStack);

        // Interactive Fretboard Point-and-Click Quiz Callout (Clean Left-Bar Style)
        _lessonQuizCard = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(255, 251, 235)),
            BorderBrush = new SolidColorBrush(Color.FromRgb(217, 119, 6)),
            BorderThickness = new Thickness(3, 0, 0, 0),
            CornerRadius = new CornerRadius(0, 8, 8, 0),
            Padding = new Thickness(16, 12, 16, 12),
            Margin = new Thickness(0, 0, 0, 14),
            Visibility = Visibility.Collapsed
        };
        var quizStack = new StackPanel();
        var quizHead = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
        var hintBtn = CreatePillButton("", isPrimary: false, toolTip: "在上方指板短暂闪烁目标音位置");
        hintBtn.Content = AppIcons.IconLabel(AppIcons.Sparkle, "闪烁提示", iconSize: 12, gap: 4);
        hintBtn.FontSize = 11;
        hintBtn.Padding = new Thickness(9, 2.5, 9, 2.5);
        hintBtn.Click += (_, _) => FlashCurrentLessonQuizHint();
        DockPanel.SetDock(hintBtn, Dock.Right);
        quizHead.Children.Add(hintBtn);
        var quizLabel = AppIcons.IconLabel(AppIcons.Target, "随堂指板点按闯关", iconSize: 13, gap: 6);
        quizLabel.SetValue(TextElement.ForegroundProperty, new SolidColorBrush(Color.FromRgb(180, 83, 9)));
        quizLabel.SetValue(TextElement.FontWeightProperty, FontWeights.Bold);
        quizLabel.SetValue(TextElement.FontSizeProperty, 11.5);
        quizHead.Children.Add(quizLabel);
        quizStack.Children.Add(quizHead);

        _lessonQuizPromptText = new TextBlock
        {
            FontSize = 12.8,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 20,
            Margin = new Thickness(0, 0, 0, 8)
        };
        quizStack.Children.Add(_lessonQuizPromptText);

        _lessonQuizFeedbackBorder = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(254, 243, 199)),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(10, 6, 10, 6)
        };
        _lessonQuizFeedbackText = new TextBlock
        {
            Text = "请点击上方全景指板中的目标音品格作答…",
            FontSize = 11.5,
            Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14)),
            TextWrapping = TextWrapping.Wrap
        };
        _lessonQuizFeedbackBorder.Child = _lessonQuizFeedbackText;
        quizStack.Children.Add(_lessonQuizFeedbackBorder);
        _lessonQuizCard.Child = quizStack;
        leftColStack.Children.Add(_lessonQuizCard);

        Grid.SetColumn(leftColStack, 0);
        editorialGrid.Children.Add(leftColStack);

        // Right Margin Column: Hairline Divider + Borderless Glossary & AB Bench
        var rightMarginBorder = new Border
        {
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(1, 0, 0, 0),
            Padding = new Thickness(22, 20, 24, 20)
        };
        var rightColStack = new StackPanel();

        // Interactive AB Ear-Comparison Bench (Left-Bar Editorial Style)
        _lessonCompareCard = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(245, 248, 255)),
            BorderBrush = new SolidColorBrush(Color.FromRgb(37, 99, 235)),
            BorderThickness = new Thickness(3, 0, 0, 0),
            CornerRadius = new CornerRadius(0, 8, 8, 0),
            Padding = new Thickness(14, 11, 14, 11),
            Margin = new Thickness(0, 0, 0, 18),
            Visibility = Visibility.Collapsed
        };
        var cmpStack = new StackPanel();
        var cmpHead = AppIcons.IconLabel(AppIcons.Headphones, "AB 听感对比试验台", iconSize: 13, gap: 6);
        cmpHead.SetValue(TextElement.ForegroundProperty, new SolidColorBrush(Color.FromRgb(29, 78, 216)));
        cmpHead.SetValue(TextElement.FontWeightProperty, FontWeights.Bold);
        cmpHead.SetValue(TextElement.FontSizeProperty, 11.5);
        cmpHead.Margin = new Thickness(0, 0, 0, 3);
        cmpStack.Children.Add(cmpHead);
        cmpStack.Children.Add(new TextBlock
        {
            Text = "点击切换上方指板同步变形并试听差异",
            FontSize = 10.8,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 0, 0, 8)
        });
        _lessonCompareWrap = new WrapPanel();
        cmpStack.Children.Add(_lessonCompareWrap);
        _lessonCompareHintText = new TextBlock
        {
            FontSize = 11.8,
            Foreground = AppDialogs.BodyBrush,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 19,
            Margin = new Thickness(0, 7, 0, 0),
            Visibility = Visibility.Collapsed
        };
        cmpStack.Children.Add(_lessonCompareHintText);
        _lessonCompareCard.Child = cmpStack;
        rightColStack.Children.Add(_lessonCompareCard);

        // Borderless Bilingual Terminology Margin List
        _lessonGlossaryCard = new Border
        {
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
            Margin = new Thickness(0, 0, 0, 16),
            Visibility = Visibility.Collapsed
        };
        var glossaryStack = new StackPanel();
        glossaryStack.Children.Add(new TextBlock
        {
            Text = "本课必知专业术语 · GLOSSARY",
            FontSize = 10.8,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.FaintBrush,
            Margin = new Thickness(0, 0, 0, 8)
        });
        _lessonGlossaryList = new StackPanel();
        glossaryStack.Children.Add(_lessonGlossaryList);
        _lessonGlossaryCard.Child = glossaryStack;
        rightColStack.Children.Add(_lessonGlossaryCard);

        // Interactive CAGED 5-Box Quick-Jump (Advanced / Master only, hairline top divider)
        _lessonCagedSection = new StackPanel();
        var cagedBoxBorder = new Border
        {
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(0, 1, 0, 0),
            Padding = new Thickness(0, 14, 0, 0),
            Margin = new Thickness(0, 2, 0, 6)
        };
        var cagedBoxInner = new StackPanel();
        cagedBoxInner.Children.Add(new TextBlock
        {
            Text = "本调 CAGED 五把位直切速览",
            FontSize = 10.8,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.FaintBrush,
            Margin = new Thickness(0, 0, 0, 8)
        });
        _lessonCagedCardsWrap = new WrapPanel();
        cagedBoxInner.Children.Add(_lessonCagedCardsWrap);
        cagedBoxBorder.Child = cagedBoxInner;
        _lessonCagedSection.Children.Add(cagedBoxBorder);
        rightColStack.Children.Add(_lessonCagedSection);

        rightMarginBorder.Child = rightColStack;
        Grid.SetColumn(rightMarginBorder, 1);
        editorialGrid.Children.Add(rightMarginBorder);

        var bodyScroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            Content = editorialGrid
        };
        Grid.SetRow(bodyScroll, 1);
        rightGrid.Children.Add(bodyScroll);

        // ── Row 2: Minimal Action Footer (Single Charcoal Primary CTA) ──
        var footerBorder = new Border
        {
            Background = Brushes.White,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(0, 1, 0, 0),
            Padding = new Thickness(28, 11, 28, 11)
        };
        var bottomBar = new DockPanel();
        var navBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        _lessonPrevBtn = CreatePillButton("← 上一步", isPrimary: false);
        _lessonPrevBtn.Padding = new Thickness(12, 5, 12, 5);
        _lessonPrevBtn.Margin = new Thickness(0, 0, 8, 0);
        _lessonPrevBtn.Click += (_, _) => StepLesson(-1);

        _lessonNextBtn = CreatePillButton("下一步 →", isPrimary: true);
        _lessonNextBtn.Padding = new Thickness(14, 5, 14, 5);
        _lessonNextBtn.Click += (_, _) => StepLesson(1);

        navBtns.Children.Add(_lessonPrevBtn);
        navBtns.Children.Add(_lessonNextBtn);
        DockPanel.SetDock(navBtns, Dock.Right);
        bottomBar.Children.Add(navBtns);

        var leftDemoWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        var playShapeBtn = CreatePillButton("", isPrimary: false, toolTip: "逐音拨弦试听当前把位/音阶，上方指板同步点亮对应圆点");
        playShapeBtn.Content = AppIcons.IconLabel(AppIcons.PlayTriangle, "动画弹音阶", iconSize: 10.5, filled: true, gap: 5);
        playShapeBtn.FontWeight = FontWeights.SemiBold;
        playShapeBtn.Padding = new Thickness(12, 5, 12, 5);
        playShapeBtn.Margin = new Thickness(0, 2, 8, 2);
        playShapeBtn.Click += (_, _) => PlayAnimatedFretboardSequence();

        var playChordBtn = CreatePillButton("", isPrimary: false, toolTip: "扫弦试听藏在当前把位里的核心和弦");
        playChordBtn.Content = AppIcons.IconLabel(AppIcons.MusicNote, "听核心和弦", iconSize: 12.5, gap: 5);
        playChordBtn.Padding = new Thickness(12, 5, 12, 5);
        playChordBtn.Margin = new Thickness(0, 2, 8, 2);
        playChordBtn.Click += (_, _) => PlayAnimatedFretboardTriad();

        _lessonApplyDemoBtn = CreatePillButton("", isPrimary: false, toolTip: "将上方指板的调号与变调夹切到本步教材示范设定（同步显示教学箭头与标注）");
        _lessonApplyDemoBtn.Padding = new Thickness(11, 5, 11, 5);
        _lessonApplyDemoBtn.Margin = new Thickness(0, 2, 8, 2);
        _lessonApplyDemoBtn.Visibility = Visibility.Collapsed;
        _lessonApplyDemoBtn.Click += (_, _) => LoadLesson(_activeLessonIndex, _activeStepIndex, applyToFretboard: true, applyLessonKeyAndCapo: true);

        _lessonPortalWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        leftDemoWrap.Children.Add(playShapeBtn);
        leftDemoWrap.Children.Add(playChordBtn);
        leftDemoWrap.Children.Add(_lessonApplyDemoBtn);
        leftDemoWrap.Children.Add(_lessonPortalWrap);
        bottomBar.Children.Add(leftDemoWrap);

        footerBorder.Child = bottomBar;
        Grid.SetRow(footerBorder, 2);
        rightGrid.Children.Add(footerBorder);

        Grid.SetColumn(rightGrid, 1);
        grid.Children.Add(rightGrid);

        RebuildLessonList();
        return grid;
    }

    // ─── Tab 1: Chord Anatomy Workspace (Audition + Clickable 6-String Decoder) ───────

    private UIElement BuildChordAnatomyTab()
    {
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.84, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(16) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.46, GridUnitType.Star) });

        // Left: Tactile Chord Picker + Reverse Fretboard Chord Identifier
        var leftScroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        var leftStack = new StackPanel { Margin = new Thickness(0, 0, 4, 0) };

        // Top Mode Switcher: Forward Chord Lookup vs Reverse Fretboard Click Identifier
        var topModeSeg = CreateSegmentedContainer();
        topModeSeg.HorizontalAlignment = HorizontalAlignment.Left;
        topModeSeg.Margin = new Thickness(0, 0, 0, 10);
        var topModeStack = (StackPanel)topModeSeg.Child;
        _chordForwardModeBtn = CreateSegButton("查和弦指法", minWidth: 96);
        _chordForwardModeBtn.Click += (_, _) => SetReverseFinderMode(false);
        _chordReverseModeBtn = CreateSegButton("点弦识和弦", minWidth: 96);
        _chordReverseModeBtn.Click += (_, _) => SetReverseFinderMode(true);
        topModeStack.Children.Add(_chordForwardModeBtn);
        topModeStack.Children.Add(_chordReverseModeBtn);
        leftStack.Children.Add(topModeSeg);

        // ── Forward Mode Panel ──
        _chordForwardPanel = new StackPanel();

        var filterBar = new WrapPanel { Margin = new Thickness(0, 0, 0, 10), VerticalAlignment = VerticalAlignment.Center };

        var modeSeg = CreateSegmentedContainer();
        modeSeg.Margin = new Thickness(0, 2, 10, 2);
        var modeStack = (StackPanel)modeSeg.Child;
        _chordDiatonicBtn = CreateSegButton("调内 1–7级", minWidth: 74);
        _chordDiatonicBtn.Click += (_, _) => { _chordDiatonicMode = true; RebuildChordRootButtons(); };
        _chordFreeBtn = CreateSegButton("自由 12音", minWidth: 68);
        _chordFreeBtn.Click += (_, _) => { _chordDiatonicMode = false; RebuildChordRootButtons(); };
        modeStack.Children.Add(_chordDiatonicBtn);
        modeStack.Children.Add(_chordFreeBtn);
        filterBar.Children.Add(modeSeg);

        var qualSeg = CreateSegmentedContainer();
        qualSeg.Margin = new Thickness(0, 2, 0, 2);
        var qualStack = (StackPanel)qualSeg.Child;
        _chordBasicBtn = CreateSegButton("常用和弦", minWidth: 64);
        _chordBasicBtn.Click += (_, _) => { _chordExploreMode = false; RebuildChordQualityButtons(); };
        _chordExploreBtn = CreateSegButton("全色彩探索", minWidth: 74);
        _chordExploreBtn.Click += (_, _) => { _chordExploreMode = true; RebuildChordQualityButtons(); };
        qualStack.Children.Add(_chordBasicBtn);
        qualStack.Children.Add(_chordExploreBtn);
        filterBar.Children.Add(qualSeg);

        _chordForwardPanel.Children.Add(filterBar);

        _chordForwardPanel.Children.Add(new TextBlock { Text = "根音（点击自动试听并高亮指板）", FontSize = 11, FontWeight = FontWeights.SemiBold, Foreground = AppDialogs.MutedBrush, Margin = new Thickness(0, 0, 0, 5) });
        _chordRootWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 10) };
        _chordForwardPanel.Children.Add(_chordRootWrap);

        _chordForwardPanel.Children.Add(new TextBlock { Text = "性质与色彩", FontSize = 11, FontWeight = FontWeights.SemiBold, Foreground = AppDialogs.MutedBrush, Margin = new Thickness(0, 0, 0, 5) });
        _chordQualityWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 10) };
        _chordForwardPanel.Children.Add(_chordQualityWrap);

        var searchRow = new DockPanel { Margin = new Thickness(0, 2, 0, 0) };
        var searchBtn = CreatePillButton("解剖", isPrimary: true);
        searchBtn.Margin = new Thickness(6, 0, 0, 0);
        searchBtn.Click += (_, _) =>
        {
            var sym = ChordCatalog.NormalizeChordName(_chordCustomSearchBox.Text);
            if (!string.IsNullOrWhiteSpace(sym))
                SelectChordBySymbol(sym, syncToFretboard: true, autoAudition: true);
        };
        DockPanel.SetDock(searchBtn, Dock.Right);
        searchRow.Children.Add(searchBtn);

        _chordCustomSearchBox = new TextBox
        {
            FontSize = 12.5,
            Padding = new Thickness(10, 5, 10, 5),
            ToolTip = "直接键入任意和弦记号（如 C9、Am7sus4、Dm7/G、E7#9）回车立即推导指法并解剖"
        };
        _chordCustomSearchBox.PreviewKeyDown += (_, e) =>
        {
            if (e.Key == Key.Return)
            {
                var sym = ChordCatalog.NormalizeChordName(_chordCustomSearchBox.Text);
                if (!string.IsNullOrWhiteSpace(sym))
                    SelectChordBySymbol(sym, syncToFretboard: true, autoAudition: true);
                e.Handled = true;
            }
        };
        searchRow.Children.Add(_chordCustomSearchBox);
        _chordForwardPanel.Children.Add(new TextBlock { Text = "自由输入任意延伸 / 转位和弦（回车即查）", FontSize = 11, Foreground = AppDialogs.MutedBrush, Margin = new Thickness(0, 2, 0, 4) });
        _chordForwardPanel.Children.Add(searchRow);
        leftStack.Children.Add(_chordForwardPanel);

        // ── Reverse Chord Finder Panel ──
        _chordReversePanel = new StackPanel { Visibility = Visibility.Collapsed };
        var revGuideCard = new Border
        {
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = new SolidColorBrush(Color.FromRgb(148, 191, 164)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(10, 8, 10, 8),
            Margin = new Thickness(0, 0, 0, 8),
            Child = new TextBlock
            {
                Text = "在上方指板直接点击各弦按品（再次点击同一品格变为哑音 ×；点击指板最左侧 6E~1e 圆标可切换「空弦 ○ / 哑音 ×」）。支持 Drop D / DADGAD 等任意特殊调弦与变调夹实时识别！",
                FontSize = 11,
                Foreground = AppDialogs.AccentHoverBrush,
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 17.5
            }
        };
        _chordReversePanel.Children.Add(revGuideCard);

        _reverseStringStripWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        _chordReversePanel.Children.Add(_reverseStringStripWrap);

        var revActionRow = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        var revStrumBtn = CreatePillButton("▶ 扫弦所点音", isPrimary: true);
        revStrumBtn.FontSize = 11;
        revStrumBtn.Margin = new Thickness(0, 2, 5, 2);
        revStrumBtn.Click += (_, _) => PlayActiveChord(arpeggio: false);

        var revAllOpenBtn = CreatePillButton("全空弦 ○", isPrimary: false);
        revAllOpenBtn.FontSize = 11;
        revAllOpenBtn.Margin = new Thickness(0, 2, 5, 2);
        revAllOpenBtn.Click += (_, _) =>
        {
            for (var s = 0; s < 6; s++) _fretboard.ReversePickedRelFrets[s] = 0;
            _fretboard.Refresh();
            RefreshReverseChordFinder(autoAudition: true);
        };

        var revAllMuteBtn = CreatePillButton("全哑音 ×", isPrimary: false);
        revAllMuteBtn.FontSize = 11;
        revAllMuteBtn.Margin = new Thickness(0, 2, 5, 2);
        revAllMuteBtn.Click += (_, _) =>
        {
            for (var s = 0; s < 6; s++) _fretboard.ReversePickedRelFrets[s] = null;
            _fretboard.Refresh();
            RefreshReverseChordFinder(autoAudition: false);
        };

        var revFromCurBtn = CreatePillButton("载入当前和弦", isPrimary: false);
        revFromCurBtn.FontSize = 11;
        revFromCurBtn.Margin = new Thickness(0, 2, 0, 2);
        revFromCurBtn.Click += (_, _) =>
        {
            var cur = _chordVoicings.Count > 0
                ? _chordVoicings[Math.Clamp(_chordCandidateIdx, 0, _chordVoicings.Count - 1)].Shape
                : ChordCatalog.ByName(_activeChordSymbol);
            if (cur is not null)
            {
                for (var s = 0; s < 6; s++) _fretboard.ReversePickedRelFrets[s] = cur.Frets[s];
                _fretboard.Refresh();
                RefreshReverseChordFinder(autoAudition: true);
            }
        };

        revActionRow.Children.Add(revStrumBtn);
        revActionRow.Children.Add(revAllOpenBtn);
        revActionRow.Children.Add(revAllMuteBtn);
        revActionRow.Children.Add(revFromCurBtn);
        _chordReversePanel.Children.Add(revActionRow);

        _chordReversePanel.Children.Add(new TextBlock
        {
            Text = "识别候选（按根音完整度、低音位置与和声常见度智能排序）",
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 0, 0, 5)
        });
        _reverseCandidatesPanel = new StackPanel();
        _chordReversePanel.Children.Add(_reverseCandidatesPanel);
        leftStack.Children.Add(_chordReversePanel);

        // Lower-left fill: Harmonic Function Card + Same-Root Color Variations
        var funcCard = new Border
        {
            Background = WarmPaperBg,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(11, 9, 11, 9),
            Margin = new Thickness(0, 12, 0, 10)
        };
        var funcStack = new StackPanel();
        funcStack.Children.Add(new TextBlock
        {
            Text = "本调和声功能速览",
            FontSize = 11,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.AccentHoverBrush,
            Margin = new Thickness(0, 0, 0, 4)
        });
        _chordFunctionText = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.BodyBrush,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 19
        };
        funcStack.Children.Add(_chordFunctionText);
        funcCard.Child = funcStack;
        leftStack.Children.Add(funcCard);

        leftStack.Children.Add(new TextBlock
        {
            Text = "同根音色彩变体 · 一键切听对比",
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 0, 0, 5)
        });
        _chordVariationsWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 6) };
        leftStack.Children.Add(_chordVariationsWrap);

        leftScroll.Content = leftStack;
        Grid.SetColumn(leftScroll, 0);
        grid.Children.Add(leftScroll);

        // Right: Sleek Chord Anatomy Card
        var rightCard = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(16, 14, 16, 14)
        };
        var rightScroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        var rightStack = new StackPanel();

        var headDock = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };

        var voicingCtrl = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        var fingerCheck = new CheckBox
        {
            Content = "显示指法",
            IsChecked = true,
            FontSize = 11.5,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 10, 0)
        };
        fingerCheck.Checked += (_, _) => { _showChordFingers = true; RefreshChordAnatomyDisplay(); };
        fingerCheck.Unchecked += (_, _) => { _showChordFingers = false; RefreshChordAnatomyDisplay(); };

        _chordPagerBox = CreateSegmentedContainer();
        var pagerStack = (StackPanel)_chordPagerBox.Child;
        var prevV = CreateSegButton("‹", minWidth: 24);
        prevV.Click += (_, _) => CycleChordCandidate(-1);
        _chordVoicingCounter = new TextBlock { Text = "1 / 1", FontSize = 11.5, FontWeight = FontWeights.SemiBold, Foreground = AppDialogs.TitleBrush, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(6, 0, 6, 0) };
        var nextV = CreateSegButton("›", minWidth: 24);
        nextV.Click += (_, _) => CycleChordCandidate(1);
        pagerStack.Children.Add(prevV);
        pagerStack.Children.Add(_chordVoicingCounter);
        pagerStack.Children.Add(nextV);

        voicingCtrl.Children.Add(fingerCheck);
        voicingCtrl.Children.Add(_chordPagerBox);
        DockPanel.SetDock(voicingCtrl, Dock.Right);
        headDock.Children.Add(voicingCtrl);

        var titleStack = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        _chordAnatomyTitle = new TextBlock { Text = "C", FontSize = 20, FontWeight = FontWeights.Bold, Foreground = AppDialogs.TitleBrush, VerticalAlignment = VerticalAlignment.Center };
        _chordAnatomySub = new TextBlock { Text = "开放和弦", FontSize = 12, Foreground = AppDialogs.MutedBrush, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(8, 0, 0, 2) };
        titleStack.Children.Add(_chordAnatomyTitle);
        titleStack.Children.Add(_chordAnatomySub);
        headDock.Children.Add(titleStack);
        rightStack.Children.Add(headDock);

        // Diagram + Clickable 6-String Decoder Card
        var bodyDock = new DockPanel { Margin = new Thickness(0, 0, 0, 12) };
        _chordDiagramView = new ChordDiagramView { Width = 114, Height = 138, VerticalAlignment = VerticalAlignment.Center };
        var diagramBox = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(8, 6, 8, 6),
            Margin = new Thickness(0, 0, 14, 0),
            Cursor = Cursors.Hand,
            ToolTip = "点击和弦图扫弦试听",
            Child = _chordDiagramView
        };
        diagramBox.MouseLeftButtonDown += (_, _) => PlayActiveChord(arpeggio: false);
        DockPanel.SetDock(diagramBox, Dock.Left);
        bodyDock.Children.Add(diagramBox);

        var tableCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(10, 8, 10, 8),
            VerticalAlignment = VerticalAlignment.Center
        };
        var tableWrapStack = new StackPanel();
        _chordDecodeGrid = new Grid();
        tableWrapStack.Children.Add(_chordDecodeGrid);
        tableWrapStack.Children.Add(new TextBlock
        {
            Text = "提示：点击任意一列弦位，可单独拨响该弦并在上方指板闪烁定位",
            FontSize = 10.5,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(2, 6, 0, 0)
        });
        tableCard.Child = tableWrapStack;
        bodyDock.Children.Add(tableCard);
        rightStack.Children.Add(bodyDock);

        // Action Pills
        var actionWrap = new WrapPanel();
        var strumBtn = CreatePillButton("▶ 扫弦试听", isPrimary: true);
        strumBtn.Margin = new Thickness(0, 2, 8, 2);
        strumBtn.Click += (_, _) => PlayActiveChord(arpeggio: false);

        var arpBtn = CreatePillButton("▶ 分解试听", isPrimary: false);
        arpBtn.Margin = new Thickness(0, 2, 8, 2);
        arpBtn.Click += (_, _) => PlayActiveChord(arpeggio: true);

        var addToProgBtn = CreatePillButton("+ 加入和弦进行", isPrimary: false);
        addToProgBtn.Margin = new Thickness(0, 2, 8, 2);
        addToProgBtn.Click += (_, _) =>
        {
            var pf = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
            var keyStr = MusicTheoryCatalog.NoteName(_fretboard.TonicPitch, pf) + (_fretboard.Scale.IsMinorFamily ? "m" : "");
            var deg = ChordTranspose.ToDegree(_activeChordSymbol, keyStr);
            _progressionSteps.Add(new ProgressionStep(_activeChordSymbol, deg, 4));
            RebuildProgressionTimeline();
            _setStatus?.Invoke($"已将「{_activeChordSymbol}」加入和弦进行末尾。");
        };

        var clearHiBtn = CreatePillButton("显示全指板音阶", isPrimary: false);
        clearHiBtn.Margin = new Thickness(0, 2, 8, 2);
        clearHiBtn.Click += (_, _) =>
        {
            _fretboard.HighlightedChord = null;
            UpdateSummaryAndLegend();
            _fretboard.Refresh();
        };

        var pinCustomBtn = CreatePillButton("收录到曲谱常用和弦", isPrimary: false, toolTip: "将当前选中的和弦指法直接收录到主曲谱本调常用和弦栏，回「编辑制谱」马上就能点选使用", icon: Wpf.Ui.Controls.SymbolRegular.Pin24);
        pinCustomBtn.Margin = new Thickness(0, 2, 0, 2);
        pinCustomBtn.Click += (_, _) => PinActiveChordToLibraryCustomChords();

        actionWrap.Children.Add(strumBtn);
        actionWrap.Children.Add(arpBtn);
        actionWrap.Children.Add(addToProgBtn);
        actionWrap.Children.Add(clearHiBtn);
        actionWrap.Children.Add(pinCustomBtn);
        rightStack.Children.Add(actionWrap);

        // Visual CAGED, Close-Voice Triads & R-3-7 Shell Hand-Shape Gallery
        _chordGallerySection = new StackPanel();
        var gallerySep = new Border
        {
            Height = 1,
            Background = new SolidColorBrush(Color.FromRgb(226, 232, 228)),
            Margin = new Thickness(0, 12, 0, 10)
        };
        _chordGallerySection.Children.Add(gallerySep);

        _voicingLensWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8), VerticalAlignment = VerticalAlignment.Center };
        _chordGallerySection.Children.Add(_voicingLensWrap);

        _chordGalleryHeader = new TextBlock
        {
            Text = "CAGED 全指板五手型（点击任意手型卡片，上方指板同步高亮并发声）",
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            Margin = new Thickness(2, 0, 0, 8)
        };
        _chordGallerySection.Children.Add(_chordGalleryHeader);

        _chordGalleryWrap = new WrapPanel();
        _chordGallerySection.Children.Add(_chordGalleryWrap);
        rightStack.Children.Add(_chordGallerySection);

        rightScroll.Content = rightStack;
        rightCard.Child = rightScroll;
        Grid.SetColumn(rightCard, 2);
        grid.Children.Add(rightCard);

        StyleSegButton(_chordForwardModeBtn, !_reverseFinderMode);
        StyleSegButton(_chordReverseModeBtn, _reverseFinderMode);
        RebuildVoicingLensBar();
        RebuildChordRootButtons();
        RebuildChordQualityButtons();
        return grid;
    }

    // ─── Tab 2: DAW-Style Chord Progression & 4-Color Jam Target Notes ────────────────

    private UIElement BuildProgressionTab()
    {
        var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        var stack = new StackPanel();

        // Row 1: Transport + Presets + Coach
        var controlBar = new Border
        {
            Background = SoftSurface,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(0, 0, 0, 10)
        };
        var row1 = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };

        _progPlayBtn = CreatePillButton("▶ 播放进行", isPrimary: true);
        _progPlayBtn.Margin = new Thickness(0, 2, 8, 2);
        _progPlayBtn.Click += (_, _) => ToggleProgressionPlayback();
        row1.Children.Add(_progPlayBtn);

        _progLoopBtn = CreatePillButton("↻ 循环", isPrimary: false);
        _progLoopBtn.Margin = new Thickness(0, 2, 8, 2);
        _progLoopBtn.Click += (_, _) => { _progLoop = !_progLoop; StyleTogglePill(_progLoopBtn, _progLoop); };
        StyleTogglePill(_progLoopBtn, _progLoop);
        row1.Children.Add(_progLoopBtn);

        var playModeSeg = CreateSegmentedContainer();
        playModeSeg.Margin = new Thickness(0, 2, 6, 2);
        var playModeStack = (StackPanel)playModeSeg.Child;
        _progStrumBtn = CreateSegButton("扫弦");
        _progStrumBtn.Click += (_, _) =>
        {
            _progArpeggio = false;
            UpdateProgModeSeg();
            PopulateProgPatternBox();
        };
        _progArpBtn = CreateSegButton("分解");
        _progArpBtn.Click += (_, _) =>
        {
            _progArpeggio = true;
            UpdateProgModeSeg();
            PopulateProgPatternBox();
        };
        playModeStack.Children.Add(_progStrumBtn);
        playModeStack.Children.Add(_progArpBtn);
        UpdateProgModeSeg();
        row1.Children.Add(playModeSeg);

        // Accompaniment groove pattern selector paired with 扫弦 / 分解
        _progPatternBox = new ComboBox
        {
            Width = 196,
            Height = 26,
            Margin = new Thickness(0, 2, 10, 2),
            ToolTip = "选择「播放进行」时使用的真实吉他伴奏型（扫弦节奏 / 指弹分解 / 打板切音 / 单次长音）"
        };
        _progPatternBox.SelectionChanged += (_, _) =>
        {
            if (_syncingProgPattern || _progPatternBox.SelectedItem is not ComboBoxItem { Tag: string pid }) return;
            if (_progArpeggio) _lastFingerPatternId = pid;
            else _lastStrumPatternId = pid;

            if (pid != "__single__")
            {
                _selectedGrooveId = pid;
                if (_progSuggestionCard.Visibility == Visibility.Visible && _grooveTabSurface is not null)
                    ShowGrooveWorkshop();
            }
        };
        PopulateProgPatternBox();
        row1.Children.Add(_progPatternBox);

        // Tactile BPM Stepper
        var bpmSeg = CreateSegmentedContainer();
        bpmSeg.Margin = new Thickness(0, 2, 12, 2);
        var bpmStack = (StackPanel)bpmSeg.Child;
        var bpmMinus = CreateSegButton("−", minWidth: 22);
        bpmMinus.Click += (_, _) => AdjustProgBpm(-5);
        _progBpmText = new TextBlock { Text = "90 BPM", FontSize = 11.5, FontWeight = FontWeights.SemiBold, Foreground = AppDialogs.TitleBrush, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(6, 0, 6, 0) };
        var bpmPlus = CreateSegButton("+", minWidth: 22);
        bpmPlus.Click += (_, _) => AdjustProgBpm(5);
        bpmStack.Children.Add(bpmMinus);
        bpmStack.Children.Add(_progBpmText);
        bpmStack.Children.Add(bpmPlus);
        row1.Children.Add(bpmSeg);

        var importSongBtn = CreatePillButton("读取当前曲谱", isPrimary: false, toolTip: "提取当前打开曲谱里的和弦走向直接练习即兴");
        importSongBtn.Margin = new Thickness(0, 2, 6, 2);
        importSongBtn.Click += (_, _) => ImportProgressionFromCurrentSong();
        row1.Children.Add(importSongBtn);

        var smootherBtn = CreatePillButton("更顺滑", isPrimary: false, toolTip: "推荐转位低音斜杠连接");
        smootherBtn.Margin = new Thickness(0, 2, 6, 2);
        smootherBtn.Click += (_, _) => ShowProgressionSuggestions(isRicher: false);
        row1.Children.Add(smootherBtn);

        var richerBtn = CreatePillButton("更丰富", isPrimary: false, toolTip: "推荐 7 / maj7 / add9 / 6 色彩升级");
        richerBtn.Margin = new Thickness(0, 2, 6, 2);
        richerBtn.Click += (_, _) => ShowProgressionSuggestions(isRicher: true);
        row1.Children.Add(richerBtn);

        var reharmBtn = CreatePillButton("离调编配", isPrimary: false, toolTip: "针对选中的某一小节和弦，自选临时首调做离调 2–5–1 / 副属 / 三全音代理 / 后门进行编配（不覆盖原走向，可先试听对比）");
        reharmBtn.Margin = new Thickness(0, 2, 6, 2);
        reharmBtn.Click += (_, _) => ShowReharmonizationCoach();
        row1.Children.Add(reharmBtn);

        var voiceLeadBtn = CreatePillButton("同把位连接", isPrimary: false, toolTip: "三弦组三和弦 / R-3-7 壳和弦同把位最小位移声部连接（Voice Leading）");
        voiceLeadBtn.Margin = new Thickness(0, 2, 6, 2);
        voiceLeadBtn.Click += (_, _) => ShowVoiceLeadingCoach();
        row1.Children.Add(voiceLeadBtn);

        var grooveBtn = CreatePillButton("伴奏律动工坊", isPrimary: false, toolTip: "展开 16 套指弹分解 / 扫弦 / 打板 / R&B 伴奏织体预览六线谱，并支持一键插入当前曲谱");
        grooveBtn.Margin = new Thickness(0, 2, 6, 2);
        grooveBtn.Click += (_, _) => ShowGrooveWorkshop();
        row1.Children.Add(grooveBtn);

        _progJamColorsBtn = CreatePillButton("四色靶向音", isPrimary: false, toolTip: "播放时在指板上用红/金/蓝/灰四色标注当前和弦落点");
        _progJamColorsBtn.Margin = new Thickness(0, 2, 0, 2);
        _progJamColorsBtn.Click += (_, _) =>
        {
            _progJamColors = !_progJamColors;
            StyleTogglePill(_progJamColorsBtn, _progJamColors);
            UpdateJamTargetVisual();
            UpdateSummaryAndLegend();
        };
        StyleTogglePill(_progJamColorsBtn, _progJamColors);
        row1.Children.Add(_progJamColorsBtn);

        controlBar.Child = row1;
        stack.Children.Add(controlBar);

        // Row 1.5: 1-Click Classic Preset Style Pills (no more buried dropdown!)
        _progPresetPillsWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8), VerticalAlignment = VerticalAlignment.Center };
        RebuildProgressionPresetPills();
        stack.Children.Add(_progPresetPillsWrap);

        // Row 2: 1-Click Diatonic Builder Strip
        var quickAddRow = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var clearProgBtn = CreatePillButton("清空", isPrimary: false);
        clearProgBtn.Padding = new Thickness(8, 2, 8, 2);
        clearProgBtn.FontSize = 11;
        clearProgBtn.Click += (_, _) =>
        {
            StopProgressionPlayback();
            _progressionSteps.Clear();
            RebuildProgressionTimeline();
            UpdateProgressionLivePanel(null);
        };
        DockPanel.SetDock(clearProgBtn, Dock.Right);
        quickAddRow.Children.Add(clearProgBtn);

        _progQuickAddWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        quickAddRow.Children.Add(_progQuickAddWrap);
        stack.Children.Add(quickAddRow);

        // Row 3: Live Banner + DAW Measure Timeline Cards
        _progActiveBanner = new TextBlock
        {
            Text = "点击任意和弦小节试听，或点击「▶ 播放进行」跟着四色靶向音练习即兴",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.AccentHoverBrush,
            Margin = new Thickness(2, 0, 0, 8)
        };
        stack.Children.Add(_progActiveBanner);

        _progTimelineWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 10) };
        stack.Children.Add(_progTimelineWrap);

        // Row 4: Coach Suggestions Card
        _progSuggestionList = new StackPanel();
        _progSuggestionCard = new Border
        {
            Visibility = Visibility.Collapsed,
            Background = WarmPaperBg,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 10, 14, 10),
            Margin = new Thickness(0, 0, 0, 10),
            Child = _progSuggestionList
        };
        stack.Children.Add(_progSuggestionCard);

        // Row 5: Live Active-Chord Diagram + Clickable Jam Target Notes Split Panel (fills lower 55%!)
        var liveGrid = new Grid();
        liveGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0.92, GridUnitType.Star) });
        liveGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(14) });
        liveGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1.38, GridUnitType.Star) });

        // Left live card: Real-time Chord Diagram following playback
        var liveChordCard = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(11),
            Padding = new Thickness(14, 10, 14, 10)
        };
        var liveChordDock = new DockPanel();
        _progLiveDiagram = new ChordDiagramView { Width = 96, Height = 114, VerticalAlignment = VerticalAlignment.Center };
        var liveDiagBox = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(6, 4, 6, 4),
            Margin = new Thickness(0, 0, 12, 0),
            Cursor = Cursors.Hand,
            ToolTip = "点击试听当前小节和弦",
            Child = _progLiveDiagram
        };
        liveDiagBox.MouseLeftButtonDown += (_, _) =>
        {
            if (_progLiveDiagram.Shape is { } sh)
            {
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(sh, _fretboard.Tuning, _fretboard.Capo), _progArpeggio);
                _fretboard.FlashChordShape(sh, _progArpeggio);
            }
        };
        DockPanel.SetDock(liveDiagBox, Dock.Left);
        liveChordDock.Children.Add(liveDiagBox);

        var liveMetaStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        liveMetaStack.Children.Add(new TextBlock { Text = "当前小节和弦实时同步", FontSize = 10.5, FontWeight = FontWeights.SemiBold, Foreground = AppDialogs.MutedBrush });
        _progLiveChordTitle = new TextBlock { Text = "C", FontSize = 20, FontWeight = FontWeights.Bold, Foreground = AppDialogs.TitleBrush, Margin = new Thickness(0, 2, 0, 2) };
        _progLiveChordTones = new TextBlock { Text = "构成音：C · E · G", FontSize = 11.5, Foreground = AppDialogs.BodyBrush, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 8) };
        var inspectBtn = CreatePillButton("去解剖库看 CAGED 五把位 →", isPrimary: false);
        inspectBtn.HorizontalAlignment = HorizontalAlignment.Left;
        inspectBtn.Click += (_, _) =>
        {
            var sym = _progLiveDiagram.Shape?.Name ?? _progressionSteps.FirstOrDefault()?.ChordName;
            if (!string.IsNullOrWhiteSpace(sym))
            {
                SelectChordBySymbol(sym, syncToFretboard: true, autoAudition: false);
                SwitchTab(1);
            }
        };
        liveMetaStack.Children.Add(_progLiveChordTitle);
        liveMetaStack.Children.Add(_progLiveChordTones);
        liveMetaStack.Children.Add(inspectBtn);
        liveChordDock.Children.Add(liveMetaStack);
        liveChordCard.Child = liveChordDock;
        Grid.SetColumn(liveChordCard, 0);
        liveGrid.Children.Add(liveChordCard);

        // Right live card: Clickable Red / Gold / Blue Jam Target Notes Guide
        var liveTargetCard = new Border
        {
            Background = WarmPaperBg,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(11),
            Padding = new Thickness(14, 10, 14, 10)
        };
        var targetOuter = new StackPanel();
        targetOuter.Children.Add(new TextBlock
        {
            Text = "即兴靶向音落点攻略 · 点击任意音胶囊，全指板该音立即闪烁发声",
            FontSize = 11.5,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            Margin = new Thickness(0, 0, 0, 8)
        });
        _progLiveTargetPanel = new StackPanel();
        targetOuter.Children.Add(_progLiveTargetPanel);
        liveTargetCard.Child = targetOuter;
        Grid.SetColumn(liveTargetCard, 2);
        liveGrid.Children.Add(liveTargetCard);

        stack.Children.Add(liveGrid);

        RebuildProgressionQuickAddBar();
        scroll.Content = stack;
        return scroll;
    }

    // ─── Tab 3: Journal-Style Personal Theory Notebook ────────────────────────────────

    private UIElement BuildNotebookTab()
    {
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(290) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(16) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        // Left: Saved Journal Cards
        var leftGrid = new Grid();
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        leftGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var addCardBtn = CreatePillButton("+ 拍下当前指板存入收集本", isPrimary: true);
        addCardBtn.HorizontalAlignment = HorizontalAlignment.Stretch;
        addCardBtn.Padding = new Thickness(12, 7, 12, 7);
        addCardBtn.Margin = new Thickness(0, 0, 0, 8);
        addCardBtn.Click += (_, _) => CreateTheoryNoteFromCurrentFretboard();
        Grid.SetRow(addCardBtn, 0);
        leftGrid.Children.Add(addCardBtn);

        _noteTagFilterWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        string[] tags = ["全部", "CAGED", "音阶", "和弦", "即兴", "调弦"];
        foreach (var tag in tags)
        {
            var t = tag;
            var chip = CreatePillButton(t, isPrimary: false);
            chip.Padding = new Thickness(8, 2, 8, 2);
            chip.FontSize = 11;
            chip.Margin = new Thickness(0, 2, 4, 2);
            chip.Click += (_, _) => { _noteTagFilter = t; RefreshNotesList(); };
            _noteTagFilterWrap.Children.Add(chip);
        }
        Grid.SetRow(_noteTagFilterWrap, 1);
        leftGrid.Children.Add(_noteTagFilterWrap);

        _noteListPanel = new StackPanel();
        var noteScroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            Content = _noteListPanel
        };
        var listBorder = new Border
        {
            Background = SoftSurface,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(8),
            Child = noteScroll
        };
        Grid.SetRow(listBorder, 2);
        leftGrid.Children.Add(listBorder);

        Grid.SetColumn(leftGrid, 0);
        grid.Children.Add(leftGrid);

        // Right: Warm Auto-Saving Journal Editor
        var editorCard = new Border
        {
            Background = WarmPaperBg,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(18, 14, 18, 14)
        };
        var edGrid = new Grid();
        edGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        edGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        edGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        edGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var titleRow = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        _noteTagBox = new ComboBox { Width = 88, Height = 28, Margin = new Thickness(8, 0, 0, 0) };
        foreach (var t in new[] { "CAGED", "音阶", "和弦", "即兴", "调弦", "笔记" })
            _noteTagBox.Items.Add(t);
        _noteTagBox.SelectedIndex = 0;
        _noteTagBox.SelectionChanged += (_, _) => ScheduleNoteAutoSave();
        DockPanel.SetDock(_noteTagBox, Dock.Right);
        titleRow.Children.Add(_noteTagBox);

        _noteTitleBox = new TextBox
        {
            FontSize = 15,
            FontWeight = FontWeights.Bold,
            Padding = new Thickness(10, 5, 10, 5),
            Background = Brushes.White
        };
        _noteTitleBox.TextChanged += (_, _) => ScheduleNoteAutoSave();
        titleRow.Children.Add(_noteTitleBox);
        Grid.SetRow(titleRow, 0);
        edGrid.Children.Add(titleRow);

        var snapBanner = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 6, 10, 6),
            Margin = new Thickness(0, 0, 0, 10)
        };
        var snapDock = new DockPanel();
        _noteApplySnapshotBtn = CreatePillButton("还原到上方指板", isPrimary: true, icon: Wpf.Ui.Controls.SymbolRegular.Target24);
        _noteApplySnapshotBtn.Click += (_, _) =>
        {
            if (_selectedNote is not null) ApplyNoteSnapshotToFretboard(_selectedNote);
        };
        DockPanel.SetDock(_noteApplySnapshotBtn, Dock.Right);
        snapDock.Children.Add(_noteApplySnapshotBtn);

        _noteSnapshotBadge = new TextBlock
        {
            Text = "选中任意乐理卡片即可一键还原完整指板快照",
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 10, 0)
        };
        snapDock.Children.Add(_noteSnapshotBadge);
        snapBanner.Child = snapDock;
        Grid.SetRow(snapBanner, 1);
        edGrid.Children.Add(snapBanner);

        var contentGrid = new Grid();
        contentGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        contentGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var insertChips = new WrapPanel { Margin = new Thickness(0, 0, 0, 6), VerticalAlignment = VerticalAlignment.Center };
        insertChips.Children.Add(new TextBlock { Text = "快速插入：", FontSize = 11, Foreground = AppDialogs.MutedBrush, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(2, 0, 5, 0) });

        var insScaleBtn = CreatePillButton("+ 当前音阶音名", isPrimary: false);
        insScaleBtn.FontSize = 10.5;
        insScaleBtn.Padding = new Thickness(7, 2, 7, 2);
        insScaleBtn.Margin = new Thickness(0, 0, 5, 0);
        insScaleBtn.Click += (_, _) =>
        {
            var pf = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
            var notes = _fretboard.Scale.Intervals.Select(iv => MusicTheoryCatalog.NoteName((_fretboard.TonicPitch + iv) % 12, pf));
            AppendNoteSnippet($"【{MusicTheoryCatalog.NoteName(_fretboard.TonicPitch, pf)} {_fretboard.Scale.Name}】{string.Join(" - ", notes)}");
        };

        var insChordBtn = CreatePillButton("+ 当前和弦指法", isPrimary: false);
        insChordBtn.FontSize = 10.5;
        insChordBtn.Padding = new Thickness(7, 2, 7, 2);
        insChordBtn.Margin = new Thickness(0, 0, 5, 0);
        insChordBtn.Click += (_, _) =>
        {
            var sh = _fretboard.HighlightedChord ?? (_chordVoicings.Count > 0 ? _chordVoicings[Math.Clamp(_chordCandidateIdx, 0, _chordVoicings.Count - 1)].Shape : null);
            if (sh is null) return;
            var tab = string.Join("", sh.Frets.Select(f => f.HasValue ? (f.Value >= 10 ? $"({f.Value})" : f.Value.ToString()) : "x"));
            AppendNoteSnippet($"【{sh.Name} · {sh.Label}】6→1弦指法：{tab}");
        };

        var insProgBtn = CreatePillButton("+ 当前和弦进行", isPrimary: false);
        insProgBtn.FontSize = 10.5;
        insProgBtn.Padding = new Thickness(7, 2, 7, 2);
        insProgBtn.Click += (_, _) =>
        {
            if (_progressionSteps.Count == 0) return;
            var line = string.Join(" → ", _progressionSteps.Select(s => $"{s.ChordName}({s.Roman})"));
            AppendNoteSnippet($"【和弦进行】{line}");
        };

        insertChips.Children.Add(insScaleBtn);
        insertChips.Children.Add(insChordBtn);
        insertChips.Children.Add(insProgBtn);
        Grid.SetRow(insertChips, 0);
        contentGrid.Children.Add(insertChips);

        _noteContentBox = new TextBox
        {
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalContentAlignment = VerticalAlignment.Top,
            Padding = new Thickness(12, 10, 12, 10),
            FontSize = 13,
            Background = Brushes.White
        };
        _noteContentBox.TextChanged += (_, _) => ScheduleNoteAutoSave();
        Grid.SetRow(_noteContentBox, 1);
        contentGrid.Children.Add(_noteContentBox);

        Grid.SetRow(contentGrid, 2);
        edGrid.Children.Add(contentGrid);

        var footerDock = new DockPanel { Margin = new Thickness(0, 10, 0, 0) };
        var footerRight = new StackPanel { Orientation = Orientation.Horizontal };
        _noteUpdateSnapBtn = CreatePillButton("↻ 覆盖为当前指板状态", isPrimary: false);
        _noteUpdateSnapBtn.Margin = new Thickness(0, 0, 8, 0);
        _noteUpdateSnapBtn.Click += (_, _) =>
        {
            if (_selectedNote is null) return;
            CaptureFretboardIntoNote(_selectedNote);
            SaveSelectedNote(silent: false);
        };

        _noteDeleteBtn = CreatePillButton("删除", isPrimary: false);
        _noteDeleteBtn.Foreground = AppDialogs.DangerBrush;
        _noteDeleteBtn.Background = new SolidColorBrush(Color.FromRgb(254, 242, 242));
        _noteDeleteBtn.BorderBrush = new SolidColorBrush(Color.FromRgb(254, 202, 202));
        _noteDeleteBtn.Click += (_, _) => DeleteSelectedNote();

        footerRight.Children.Add(_noteUpdateSnapBtn);
        footerRight.Children.Add(_noteDeleteBtn);
        DockPanel.SetDock(footerRight, Dock.Right);
        footerDock.Children.Add(footerRight);

        _noteSaveStateText = new TextBlock
        {
            Text = "内容自动保存至本地曲库",
            FontSize = 11,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        footerDock.Children.Add(_noteSaveStateText);
        Grid.SetRow(footerDock, 3);
        edGrid.Children.Add(footerDock);

        editorCard.Child = edGrid;
        Grid.SetColumn(editorCard, 2);
        grid.Children.Add(editorCard);

        return grid;
    }

    // ─── Animated Audio-Visual Helpers ────────────────────────────────────────────────

    private void PlayAnimatedFretboardSequence()
    {
        var spots = _fretboard.GetActiveCagedOrScaleSpots();
        if (spots.Count == 0) return;
        const int stepMs = 195;
        _audio.PlayScaleSequence(spots.Select(x => x.Midi).ToList(), stepMs);
        _fretboard.AnimateSpotSequence(spots.Select(x => (x.StringIdx, x.Fret)).ToList(), stepMs);
    }

    private void PlayAnimatedFretboardTriad()
    {
        var spots = _fretboard.GetEmbeddedCagedTriadSpots();
        if (spots.Count > 0)
        {
            _audio.PlayChord(spots.Select(x => x.Midi).ToList(), arpeggio: false);
            _fretboard.AnimateSpotSequence(spots.Select(x => (x.StringIdx, x.Fret)).ToList(), 34);
        }
        else
        {
            _audio.PlayChord(_fretboard.GetEmbeddedCagedTriadMidi(), arpeggio: false);
        }
    }

    // ─── State & Tab Synchronization ──────────────────────────────────────────────────

    private static bool TabBelongsToWorkbench(int tabIdx, StudioWorkbench workbench) =>
        workbench == StudioWorkbench.DailyGym
            ? tabIdx is TabDrills or TabEarTrainer
            : tabIdx is TabRealSongDeck or TabChordAnatomy or TabProgression or TabLessons or TabNotebook;

    private void RebuildWorkbenchTabStrip()
    {
        if (_tabBarPanel is null) return;
        _tabBarPanel.Children.Clear();
        int[] order = _workbench == StudioWorkbench.DailyGym
            ? [TabDrills, TabEarTrainer]
            : [TabLessons, TabProgression, TabChordAnatomy, TabRealSongDeck, TabNotebook];
        foreach (var idx in order)
            _tabBarPanel.Children.Add(_tabWrappers[idx]);
    }

    public void RefreshDailyGymSummary()
    {
        if (_dailyGymSummaryText is null) return;
        var lib = _getLibrary?.Invoke();
        if (lib is null)
        {
            _dailyGymSummaryText.Text = "今日练功：挑一套指板日课或 5 分钟练耳热身开始今天的练习";
            return;
        }

        var todayKey = DateTime.Now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var todayLog = lib.WorkoutLogs.FirstOrDefault(x => x.DateKey == todayKey);
        var todayMins = todayLog?.Minutes ?? 0;

        var streak = 0;
        var logDates = new HashSet<string>(lib.WorkoutLogs.Where(x => x.Minutes > 0 || x.CompletedDrills > 0).Select(x => x.DateKey));
        var cursor = DateTime.Today;
        if (!logDates.Contains(cursor.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)))
            cursor = cursor.AddDays(-1);
        while (logDates.Contains(cursor.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)))
        {
            streak++;
            cursor = cursor.AddDays(-1);
        }

        var earAcc = lib.EarTotalAttempts > 0
            ? (int)Math.Round(100.0 * lib.EarTotalCorrect / lib.EarTotalAttempts)
            : 0;
        var earPart = lib.EarTotalAttempts > 0
            ? $"练耳 {lib.EarTotalCorrect}/{lib.EarTotalAttempts} ({earAcc}%)"
            : "练耳待开启";
        var streakPart = streak > 0 ? $" · 连签 {streak} 天" : "";
        _dailyGymSummaryText.Text = $"今日 {todayMins} 分钟{streakPart} · {earPart}";
    }

    private void SwitchTab(int idx, bool allowWorkbenchSync = true)
    {
        _activeTab = Math.Clamp(idx, 0, _tabPages.Length - 1);

        var ownerWorkbench = TabBelongsToWorkbench(_activeTab, StudioWorkbench.DailyGym)
            ? StudioWorkbench.DailyGym
            : StudioWorkbench.TranscribeAndTheory;
        if (allowWorkbenchSync && ownerWorkbench != _workbench)
        {
            _workbench = ownerWorkbench;
            SyncNavRightActionsVisibility();
            RebuildWorkbenchTabStrip();
            _onWorkbenchRequested?.Invoke(_workbench);
        }

        if (_workbench == StudioWorkbench.DailyGym)
            _lastDailyGymTab = _activeTab;
        else
            _lastTranscribeTab = _activeTab;

        if (_activeTab != TabProgression)
        {
            StopProgressionPlayback();
            StopGroovePreviewPlayback();
        }
        if (_activeTab != TabDrills)
            _drillStage?.StopPlayback();
        if (_activeTab != TabEarTrainer)
            _earStage?.StopPlayback();
        if (_activeTab != TabRealSongDeck)
            _realSongDeckStage?.StopPlayback();

        _fretboard.ReversePickMode = _activeTab == TabChordAnatomy && _reverseFinderMode;

        for (var i = 0; i < _tabPages.Length; i++)
        {
            var sel = i == _activeTab;
            _tabPages[i].Visibility = sel ? Visibility.Visible : Visibility.Collapsed;
            _tabIndicators[i].Visibility = sel ? Visibility.Visible : Visibility.Hidden;
            _tabButtons[i].Foreground = sel ? AppDialogs.TitleBrush : AppDialogs.MutedBrush;
            _tabButtons[i].FontWeight = sel ? FontWeights.SemiBold : FontWeights.Normal;
        }

        if (_activeTab != TabLessons)
        {
            _fretboard.ClearTeachingOverlay();
            _fretboard.Refresh();
        }

        if (_activeTab == TabLessons)
            LoadLesson(_activeLessonIndex, _activeStepIndex, applyToFretboard: true);
        else if (_activeTab == TabChordAnatomy)
        {
            if (_reverseFinderMode)
                RefreshReverseChordFinder(autoAudition: false);
            else
            {
                if (_chordAnatomyDirty)
                {
                    _chordAnatomyDirty = false;
                    _chordVoicings = MusicTheoryCatalog.GetVoicingsByLens(_activeChordSymbol, _fretboard.Tuning, _fretboard.Capo, _activeVoicingLens);
                    _chordCandidateIdx = Math.Clamp(_chordCandidateIdx, 0, Math.Max(0, _chordVoicings.Count - 1));
                }
                RefreshChordAnatomyDisplay(syncToFretboard: true);
            }
        }
        else if (_activeTab == TabProgression)
            RebuildProgressionQuickAddBar();
        else if (_activeTab == TabDrills)
            _drillStage?.OnTabActivated();
        else if (_activeTab == TabEarTrainer)
            _earStage?.OnTabActivated();
        else if (_activeTab == TabNotebook)
            RefreshNotesList();
        else if (_activeTab == TabRealSongDeck)
            _realSongDeckStage?.OnTabActivated();

        if (_workbench == StudioWorkbench.DailyGym)
            RefreshDailyGymSummary();
    }

    private bool _chordAnatomyDirty;
    private readonly List<List<Border>> _progStepLeds = [];
    private static readonly Brush LedPassedBrush = FreezeBrush(Color.FromRgb(148, 191, 164));
    private static readonly Brush LedIdleBrush = FreezeBrush(Color.FromRgb(218, 224, 228));

    private static Brush FreezeBrush(Color c)
    {
        var b = new SolidColorBrush(c);
        b.Freeze();
        return b;
    }

    private void NotifyFretboardManualChange()
    {
        UpdateSummaryAndLegend();
        RebuildLessonPracticePanels();
        UpdateLessonApplyDemoButton();
        RebuildChordRootButtons();
        if (_activeTab == 1)
        {
            if (_reverseFinderMode)
                RefreshReverseChordFinder(autoAudition: false);
            else
            {
                _chordAnatomyDirty = false;
                _chordVoicings = MusicTheoryCatalog.GetVoicingsByLens(_activeChordSymbol, _fretboard.Tuning, _fretboard.Capo, _activeVoicingLens);
                _chordCandidateIdx = Math.Clamp(_chordCandidateIdx, 0, Math.Max(0, _chordVoicings.Count - 1));
                RefreshChordAnatomyDisplay(syncToFretboard: true);
            }
        }
        else
        {
            _chordAnatomyDirty = true;
        }
        RebuildProgressionQuickAddBar();
        if (_activeTab == 3)
            _drillStage?.OnFretboardParametersChanged();
        _fretboard.Refresh();
    }

    private void SyncTopControlsFromFretboard()
    {
        _syncingControls = true;
        try
        {
            _tonicBox.SelectedIndex = Math.Clamp(_fretboard.TonicPitch, 0, 11);

            for (var i = 0; i < _scaleBox.Items.Count; i++)
            {
                if (_scaleBox.Items[i] is ComboBoxItem { Tag: string id } && id == _fretboard.Scale.Id)
                {
                    _scaleBox.SelectedIndex = i;
                    break;
                }
            }

            for (var i = 0; i < _tuningBox.Items.Count; i++)
            {
                if (_tuningBox.Items[i] is ComboBoxItem { Tag: string id } && id == _fretboard.Tuning.Id)
                {
                    _tuningBox.SelectedIndex = i;
                    break;
                }
            }

            _capoBox.SelectedIndex = Math.Clamp(_fretboard.Capo, 0, 11);
            UpdateLabelSegStyles();
            UpdateCagedChipStyles();
            UpdateWoodSegStyles();
            StyleTogglePill(_capsulePillBtn, _fretboard.ShowCapsules);
            UpdateSummaryAndLegend();
            RebuildLessonPracticePanels();
            if (_activeTab == 3)
            {
                _drillStage?.SyncPositionModeFromFretboard();
                _drillStage?.OnFretboardParametersChanged();
            }
        }
        finally
        {
            _syncingControls = false;
        }
    }

    private void UpdateLabelSegStyles()
    {
        foreach (var (mode, btn) in _labelModeBtns)
            StyleSegButton(btn, mode == _fretboard.LabelMode);
    }

    private void UpdateWoodSegStyles()
    {
        StyleSegButton(_mapleWoodBtn, !_fretboard.DarkRosewood);
        StyleSegButton(_roseWoodBtn, _fretboard.DarkRosewood);
    }

    private void UpdateCagedChipStyles()
    {
        var is3Nps = _fretboard.ShowThreeNpsBoxes;
        StyleSegButton(_coordCagedBtn, !is3Nps);
        StyleSegButton(_coord3NpsBtn, is3Nps);
        _cagedTrackBorder.Visibility = is3Nps ? Visibility.Collapsed : Visibility.Visible;
        _threeNpsTrackBorder.Visibility = is3Nps ? Visibility.Visible : Visibility.Collapsed;
        _capsulePillBtn.Visibility = is3Nps ? Visibility.Collapsed : Visibility.Visible;

        foreach (var (posNum, nb) in _threeNpsBtns)
            StyleSegButton(nb, is3Nps && _fretboard.ActiveThreeNpsPosition == posNum);

        var activeCode = !_fretboard.ShowCagedBoxes
            ? "OFF"
            : (string.IsNullOrWhiteSpace(_fretboard.ActiveCagedFilter) ? "ALL" : _fretboard.ActiveCagedFilter);

        foreach (var (code, btn) in _cagedFilterBtns)
        {
            var isActive = string.Equals(code, activeCode, StringComparison.OrdinalIgnoreCase);
            if (isActive && CagedColorMap.TryGetValue(code, out var hex))
            {
                btn.Background = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
                btn.Foreground = Brushes.White;
                btn.FontWeight = FontWeights.Bold;
            }
            else if (isActive)
            {
                btn.Background = code == "OFF" ? new SolidColorBrush(Color.FromRgb(100, 116, 139)) : AppDialogs.AccentBrush;
                btn.Foreground = Brushes.White;
                btn.FontWeight = FontWeights.Bold;
            }
            else
            {
                btn.Background = Brushes.Transparent;
                btn.Foreground = CagedColorMap.TryGetValue(code, out var tint)
                    ? new SolidColorBrush((Color)ColorConverter.ConvertFromString(tint))
                    : AppDialogs.MutedBrush;
                btn.FontWeight = CagedColorMap.ContainsKey(code) ? FontWeights.Bold : FontWeights.Normal;
            }
        }
    }

    private void UpdateSummaryAndLegend()
    {
        var tonicName = MusicTheoryCatalog.NoteName(_fretboard.TonicPitch, MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch));
        _summaryKeyText.Text = $"{tonicName} · {_fretboard.Scale.Name}";

        var subParts = new List<string>();
        if (_fretboard.Capo > 0) subParts.Add($"Capo {_fretboard.Capo}");
        if (_fretboard.ReversePickMode)
            subParts.Add("点弦识和弦（点击弦品或左侧弦标）");
        else if (_fretboard.ShowThreeNpsBoxes)
            subParts.Add(_fretboard.ActiveThreeNpsPosition == 0 ? "3NPS 每弦三音全 7 把位" : $"3NPS 第 {_fretboard.ActiveThreeNpsPosition} 把位");
        else if (_fretboard.ShowCagedBoxes)
            subParts.Add(_fretboard.ActiveCagedFilter == "ALL" ? "CAGED 全指板（点顶标可聚焦）" : $"聚焦 {_fretboard.ActiveCagedFilter} 形");
        if (_fretboard.HighlightedChord is not null)
            subParts.Add($"和弦 {_fretboard.HighlightedChord.Name}");
        _summarySubText.Text = string.Join(" · ", subParts);

        _legendPanel.Children.Clear();
        if (_fretboard.JamTargetColorMode && !string.IsNullOrWhiteSpace(_fretboard.JamActiveChordName))
        {
            AddLegendDot("#DC2626", "根音");
            AddLegendDot("#D97706", "和弦音");
            AddLegendDot("#2563EB", "色彩音");
            AddLegendDot("#A1A1AA", "经过音");
        }
        else
        {
            AddLegendDot("#E26224", "根音 1");
            AddLegendDot("#7C4DE0", "三音 3");
            AddLegendDot("#267E55", "五音 5");
            AddLegendDot("#FFFFFF", "音阶音", borderHex: "#71717A");
        }
    }

    private void AddLegendDot(string fillHex, string label, string? borderHex = null)
    {
        var dot = new Border
        {
            Width = 9,
            Height = 9,
            CornerRadius = new CornerRadius(5),
            Background = new SolidColorBrush((Color)ColorConverter.ConvertFromString(fillHex)),
            BorderBrush = borderHex is not null ? new SolidColorBrush((Color)ColorConverter.ConvertFromString(borderHex)) : null,
            BorderThickness = borderHex is not null ? new Thickness(1.1) : new Thickness(0),
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 4, 0)
        };
        var txt = new TextBlock
        {
            Text = label,
            FontSize = 11,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 10, 0)
        };
        _legendPanel.Children.Add(dot);
        _legendPanel.Children.Add(txt);
    }

    // ─── Lessons Logic (Syllabus, AB Ear Bench, Fretboard Quiz & Portals) ──────────────

    private HashSet<string> GetCompletedLessonSet()
    {
        var list = _getLibrary?.Invoke()?.CompletedTheoryLessons;
        return list is null
            ? new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(list, StringComparer.OrdinalIgnoreCase);
    }

    private void MarkLessonCompleted(string lessonId, bool completed)
    {
        var lib = _getLibrary?.Invoke();
        if (lib is null) return;
        lib.CompletedTheoryLessons ??= [];
        var existingIdx = lib.CompletedTheoryLessons.FindIndex(x => string.Equals(x, lessonId, StringComparison.OrdinalIgnoreCase));
        if (completed && existingIdx < 0)
        {
            lib.CompletedTheoryLessons.Add(lessonId);
            _onLibraryMutated?.Invoke();
        }
        else if (!completed && existingIdx >= 0)
        {
            lib.CompletedTheoryLessons.RemoveAt(existingIdx);
            _onLibraryMutated?.Invoke();
        }
        RebuildLessonList();
        UpdateLessonMasteredButton();
    }

    private void ToggleCurrentLessonMastered()
    {
        var lesson = MusicTheoryCatalog.Lessons[_activeLessonIndex];
        var done = GetCompletedLessonSet().Contains(lesson.Id);
        MarkLessonCompleted(lesson.Id, !done);
        _setStatus?.Invoke(!done
            ? $"已标记《{lesson.CodeBadge} {lesson.Title}》为已掌握！"
            : $"已取消《{lesson.CodeBadge} {lesson.Title}》的已掌握标记。");
    }

    private void UpdateLessonMasteredButton()
    {
        if (_lessonMasteredBtn is null) return;
        var lesson = MusicTheoryCatalog.Lessons[Math.Clamp(_activeLessonIndex, 0, MusicTheoryCatalog.Lessons.Count - 1)];
        var isDone = GetCompletedLessonSet().Contains(lesson.Id);
        _lessonMasteredBtn.Content = AppIcons.IconLabel(AppIcons.Check, isDone ? "已掌握" : "标记已掌握", iconSize: 12.5, gap: 5);
        StyleTogglePill(_lessonMasteredBtn, isDone);
    }

    private void RebuildLessonTierFilterPills()
    {
        if (_lessonTierSegGrid is null) return;
        _lessonTierSegGrid.Children.Clear();

        (TheoryLessonTier Tier, string Label)[] tiers =
        [
            (TheoryLessonTier.Beginner, "初级"),
            (TheoryLessonTier.Intermediate, "中级"),
            (TheoryLessonTier.Advanced, "进阶"),
            (TheoryLessonTier.Master, "高级")
        ];

        foreach (var (tier, label) in tiers)
        {
            var targetTier = tier;
            var isSel = _lessonTierFilter == targetTier;
            var btn = new Button
            {
                Content = label,
                Background = isSel ? Brushes.White : Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Foreground = isSel ? AppDialogs.TitleBrush : AppDialogs.MutedBrush,
                FontWeight = isSel ? FontWeights.SemiBold : FontWeights.Normal,
                FontSize = 11.5,
                Padding = new Thickness(4, 4.5, 4, 4.5),
                Cursor = Cursors.Hand,
                ToolTip = MusicTheoryCatalog.GetLessonTierLabel(targetTier)
            };
            if (isSel)
            {
                btn.Effect = new DropShadowEffect
                {
                    BlurRadius = 4,
                    ShadowDepth = 1,
                    Opacity = 0.08,
                    Color = Color.FromRgb(24, 24, 27)
                };
            }
            btn.Click += (_, _) =>
            {
                _lessonTierFilter = targetTier;
                RebuildLessonTierFilterPills();
                if (MusicTheoryCatalog.Lessons[_activeLessonIndex].Tier != targetTier)
                {
                    for (var i = 0; i < MusicTheoryCatalog.Lessons.Count; i++)
                    {
                        if (MusicTheoryCatalog.Lessons[i].Tier == targetTier)
                        {
                            LoadLesson(i, 0, applyToFretboard: true);
                            return;
                        }
                    }
                }
                RebuildLessonList();
            };
            _lessonTierSegGrid.Children.Add(btn);
        }

        if (_lessonShowAllLink is not null)
        {
            var showingAll = _lessonTierFilter is null;
            _lessonShowAllLink.Text = showingAll ? "按阶筛选" : $"全部 {MusicTheoryCatalog.Lessons.Count} 课";
            _lessonShowAllLink.Foreground = showingAll ? AppDialogs.AccentBrush : AppDialogs.MutedBrush;
            _lessonShowAllLink.FontWeight = showingAll ? FontWeights.SemiBold : FontWeights.Normal;
        }
    }

    private void RebuildLessonList()
    {
        if (_lessonListPanel is null) return;
        _lessonListPanel.Children.Clear();

        var completedSet = GetCompletedLessonSet();
        var totalCount = MusicTheoryCatalog.Lessons.Count;
        var doneCount = MusicTheoryCatalog.Lessons.Count(l => completedSet.Contains(l.Id));
        if (_lessonProgressText is not null)
        {
            if (_lessonTierFilter is { } tier)
            {
                var tierLessons = MusicTheoryCatalog.Lessons.Where(l => l.Tier == tier).ToList();
                var tierDone = tierLessons.Count(l => completedSet.Contains(l.Id));
                var tierShort = StripLeadingEmoji(MusicTheoryCatalog.GetLessonTierShortLabel(tier));
                _lessonProgressText.Text = $"{tierShort} · {tierDone} / {tierLessons.Count} 课";
            }
            else
            {
                _lessonProgressText.Text = $"全套进度 · {doneCount} / {totalCount} 课";
            }
        }
        if (_lessonProgressBar is not null)
        {
            _lessonProgressBar.Maximum = Math.Max(1, totalCount);
            _lessonProgressBar.Value = doneCount;
        }

        string? lastUnit = null;
        for (var i = 0; i < MusicTheoryCatalog.Lessons.Count; i++)
        {
            var lesson = MusicTheoryCatalog.Lessons[i];
            if (_lessonTierFilter is { } filterTier && lesson.Tier != filterTier)
                continue;

            if (lesson.UnitName != lastUnit)
            {
                lastUnit = lesson.UnitName;
                _lessonListPanel.Children.Add(new TextBlock
                {
                    Text = StripLeadingEmoji(lesson.UnitName),
                    FontSize = 10.5,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = AppDialogs.FaintBrush,
                    Margin = new Thickness(10, _lessonListPanel.Children.Count == 0 ? 4 : 14, 8, 5)
                });
            }

            var idx = i;
            var isSel = idx == _activeLessonIndex;
            var isDone = completedSet.Contains(lesson.Id);

            // Borderless sidebar item with 2.5px Pine active left indicator bar
            var itemBorder = new Border
            {
                Background = isSel ? AppDialogs.AccentLightBrush : Brushes.Transparent,
                CornerRadius = new CornerRadius(7),
                Margin = new Thickness(0, 1, 0, 1),
                Cursor = Cursors.Hand,
                ToolTip = $"{lesson.CodeBadge} · {lesson.Title}\n{lesson.Summary}"
            };

            var itemGrid = new Grid();
            itemGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(3) });
            itemGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            if (isSel)
            {
                var activeBar = new Border
                {
                    Width = 2.5,
                    Background = AppDialogs.AccentBrush,
                    CornerRadius = new CornerRadius(1.5),
                    Margin = new Thickness(0, 6, 0, 6),
                    HorizontalAlignment = HorizontalAlignment.Left
                };
                Grid.SetColumn(activeBar, 0);
                itemGrid.Children.Add(activeBar);
            }

            var dock = new DockPanel { Margin = new Thickness(8, 7, 10, 7) };
            var rightBadge = new TextBlock
            {
                Text = isDone ? "✓" : $"{lesson.Steps.Count}步",
                FontSize = isDone ? 11.5 : 10,
                FontWeight = isDone ? FontWeights.Bold : FontWeights.Normal,
                Foreground = isDone ? AppDialogs.AccentBrush : AppDialogs.FaintBrush,
                VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(6, 2, 0, 0)
            };
            DockPanel.SetDock(rightBadge, Dock.Right);
            dock.Children.Add(rightBadge);

            var codeText = new TextBlock
            {
                Text = lesson.CodeBadge,
                FontSize = 10.8,
                FontFamily = new FontFamily("Consolas, Segoe UI"),
                FontWeight = isSel ? FontWeights.Bold : FontWeights.SemiBold,
                Foreground = isSel ? AppDialogs.AccentBrush : (isDone ? AppDialogs.AccentBrush : AppDialogs.FaintBrush),
                Width = 22,
                VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(0, 1.5, 4, 0)
            };
            DockPanel.SetDock(codeText, Dock.Left);
            dock.Children.Add(codeText);

            dock.Children.Add(new TextBlock
            {
                Text = lesson.Title,
                FontSize = 12.2,
                FontWeight = isSel ? FontWeights.SemiBold : FontWeights.Normal,
                Foreground = isSel ? AppDialogs.TitleBrush : AppDialogs.BodyBrush,
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 17.5
            });

            Grid.SetColumn(dock, 1);
            itemGrid.Children.Add(dock);
            itemBorder.Child = itemGrid;

            if (!isSel)
            {
                itemBorder.MouseEnter += (_, _) => itemBorder.Background = SegTrackBg;
                itemBorder.MouseLeave += (_, _) => itemBorder.Background = Brushes.Transparent;
            }
            itemBorder.MouseLeftButtonDown += (_, _) => LoadLesson(idx, 0, applyToFretboard: true);
            _lessonListPanel.Children.Add(itemBorder);
        }
    }

    private void UpdateLessonApplyDemoButton()
    {
        if (_lessonApplyDemoBtn is null) return;
        if (_activeLessonIndex < 0 || _activeLessonIndex >= MusicTheoryCatalog.Lessons.Count) return;
        var lesson = MusicTheoryCatalog.Lessons[_activeLessonIndex];
        var step = lesson.Steps[Math.Clamp(_activeStepIndex, 0, lesson.Steps.Count - 1)];
        var differs = _fretboard.TonicPitch != step.TonicPitch ||
                      _fretboard.Capo != step.Capo ||
                      !string.Equals(_fretboard.Tuning.Id, step.TuningId, StringComparison.OrdinalIgnoreCase);
        if (!differs)
        {
            _lessonApplyDemoBtn.Visibility = Visibility.Collapsed;
            return;
        }
        var keyName = MusicTheoryCatalog.NoteName(step.TonicPitch, MusicTheoryCatalog.PreferFlatsForTonic(step.TonicPitch));
        var capoTag = step.Capo > 0 ? $" · Capo {step.Capo}" : "";
        _lessonApplyDemoBtn.Content = AppIcons.IconLabel(AppIcons.Target, $"载入示范调 ({keyName}{capoTag})", iconSize: 12.5, gap: 5);
        StyleTogglePill(_lessonApplyDemoBtn, true);
        _lessonApplyDemoBtn.Visibility = Visibility.Visible;
    }

    private void LoadLesson(int lessonIdx, int stepIdx, bool applyToFretboard, bool applyLessonKeyAndCapo = false)
    {
        _activeLessonIndex = Math.Clamp(lessonIdx, 0, MusicTheoryCatalog.Lessons.Count - 1);
        var lesson = MusicTheoryCatalog.Lessons[_activeLessonIndex];
        _activeStepIndex = Math.Clamp(stepIdx, 0, lesson.Steps.Count - 1);
        var step = lesson.Steps[_activeStepIndex];

        _activeCompareIdx = -1;
        _quizSolvedInCurrentStep = false;

        if (_lessonTierFilter.HasValue && _lessonTierFilter.Value != lesson.Tier)
        {
            _lessonTierFilter = lesson.Tier;
            RebuildLessonTierFilterPills();
        }

        _lessonUnitBadge.Text = $"{StripLeadingEmoji(lesson.UnitName)}  /  第 {lesson.CodeBadge} 课";
        _lessonStepCounter.Text = $"{_activeStepIndex + 1} / {lesson.Steps.Count}";
        _lessonTitleText.Text = $"{lesson.CodeBadge}. {lesson.Title}";
        _lessonSummaryText.Text = lesson.Summary;
        _lessonStepHeadingText.Text = $"{_activeStepIndex + 1}. {step.StepTitle}";
        SetFormattedLessonBody(_lessonBodyText, step.Body);

        if (!string.IsNullOrWhiteSpace(step.KeyFormula))
        {
            _lessonFormulaCard.Visibility = Visibility.Visible;
            _lessonFormulaText.Text = step.KeyFormula;
        }
        else
        {
            _lessonFormulaCard.Visibility = Visibility.Collapsed;
        }

        RebuildLessonGlossaryCard(lesson);
        RebuildLessonCompareBench(step);
        RebuildLessonQuizCard(step);
        RebuildLessonPortals(lesson);
        UpdateLessonMasteredButton();

        // Build Minimal Horizontal Underline Stepper Tabs
        _lessonStepTabsPanel.Children.Clear();
        for (var i = 0; i < lesson.Steps.Count; i++)
        {
            var si = i;
            var isCurrent = i == _activeStepIndex;
            var isPast = i < _activeStepIndex;
            var st = lesson.Steps[i];
            var shortTitle = ExtractConciseStepLabel(st.StepTitle);
            var hasQuiz = st.Quiz is not null;

            var tabBorder = new Border
            {
                Background = Brushes.Transparent,
                BorderBrush = isCurrent ? AppDialogs.AccentBrush : Brushes.Transparent,
                BorderThickness = new Thickness(0, 0, 0, 2),
                Padding = new Thickness(0, 2, 0, 10),
                Margin = new Thickness(0, 0, 24, 0),
                Cursor = Cursors.Hand,
                ToolTip = $"步骤 {i + 1}：{st.StepTitle}"
            };

            var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            row.Children.Add(new TextBlock
            {
                Text = isPast ? "✓" : $"{i + 1:00}",
                FontSize = 11,
                FontFamily = new FontFamily("Consolas, Segoe UI"),
                FontWeight = FontWeights.Bold,
                Foreground = isCurrent || isPast ? AppDialogs.AccentBrush : AppDialogs.FaintBrush,
                Margin = new Thickness(0, 0, 6, 0),
                VerticalAlignment = VerticalAlignment.Center
            });
            row.Children.Add(new TextBlock
            {
                Text = shortTitle,
                FontSize = 12.5,
                FontWeight = isCurrent ? FontWeights.SemiBold : FontWeights.Normal,
                Foreground = isCurrent ? AppDialogs.TitleBrush : (isPast ? AppDialogs.BodyBrush : AppDialogs.MutedBrush),
                VerticalAlignment = VerticalAlignment.Center
            });

            if (hasQuiz)
            {
                row.Children.Add(new Border
                {
                    Width = 6,
                    Height = 6,
                    CornerRadius = new CornerRadius(3),
                    Background = new SolidColorBrush(Color.FromRgb(217, 119, 6)),
                    Margin = new Thickness(6, 0, 0, 0),
                    VerticalAlignment = VerticalAlignment.Center,
                    ToolTip = "本步含随堂指板点按闯关"
                });
            }

            tabBorder.Child = row;
            if (!isCurrent)
            {
                tabBorder.MouseEnter += (_, _) => tabBorder.BorderBrush = CardBorder;
                tabBorder.MouseLeave += (_, _) => tabBorder.BorderBrush = Brushes.Transparent;
            }
            tabBorder.MouseLeftButtonDown += (_, _) => LoadLesson(_activeLessonIndex, si, applyToFretboard: true);
            _lessonStepTabsPanel.Children.Add(tabBorder);
        }

        _lessonPrevBtn.IsEnabled = _activeLessonIndex > 0 || _activeStepIndex > 0;
        var isLastStep = _activeStepIndex == lesson.Steps.Count - 1;
        _lessonNextBtn.Content = isLastStep
            ? (_activeLessonIndex < MusicTheoryCatalog.Lessons.Count - 1 ? "学完进入下一课 →" : "完成全套课程 ✓")
            : "下一步 →";
        _lessonNextBtn.IsEnabled = true;

        RebuildLessonList();

        if (applyToFretboard)
        {
            // Keep user's current Key/Capo/Tuning steady when browsing lessons on the left rail;
            // only snap Key/Capo/Tuning when user explicitly clicks "载入示范调".
            if (applyLessonKeyAndCapo)
            {
                _fretboard.TonicPitch = step.TonicPitch;
                _fretboard.Tuning = MusicTheoryCatalog.GetTuning(step.TuningId);
                _fretboard.Capo = step.Capo;
            }
            _fretboard.Scale = MusicTheoryCatalog.GetScale(step.ScaleId);
            if (step.PreferredLabelMode is { } prefLabel)
                _fretboard.LabelMode = prefLabel;
            _fretboard.ShowThreeNpsBoxes = step.ShowThreeNps;
            _fretboard.ActiveThreeNpsPosition = step.ThreeNpsPos;
            _fretboard.ShowCagedBoxes = !step.ShowThreeNps && step.ShowCaged;
            _fretboard.ActiveCagedFilter = string.IsNullOrEmpty(step.CagedFilter) ? "ALL" : step.CagedFilter;
            _fretboard.ShowCapsules = !step.ShowThreeNps && step.ShowCapsules;
            _fretboard.JamTargetColorMode = false;
            _fretboard.HighlightedChord = string.IsNullOrWhiteSpace(step.HighlightChord)
                ? null
                : ChordCatalog.ByName(step.HighlightChord);
            _fretboard.TeachingOverlay = step.Overlay;
            _fretboard.TeachingOverlayDemoTonic = step.TonicPitch;
            _fretboard.TeachingOverlayDemoCapo = step.Capo;
            _fretboard.TeachingOverlayDemoTuningId = step.TuningId;
            SyncTopControlsFromFretboard();
            _fretboard.Refresh();
        }

        UpdateLessonApplyDemoButton();
        RebuildLessonPracticePanels();
    }

    private static void SetFormattedLessonBody(TextBlock tb, string text)
    {
        tb.Inlines.Clear();
        if (string.IsNullOrEmpty(text)) return;

        var i = 0;
        var plainStart = 0;
        while (i < text.Length)
        {
            if (i + 1 < text.Length && text[i] == '*' && text[i + 1] == '*')
            {
                var close = text.IndexOf("**", i + 2, StringComparison.Ordinal);
                if (close > i + 2)
                {
                    if (i > plainStart)
                        tb.Inlines.Add(new Run(text[plainStart..i]));
                    var inner = text[(i + 2)..close].Replace("`", "");
                    tb.Inlines.Add(new Run(inner)
                    {
                        FontWeight = FontWeights.Bold,
                        Foreground = AppDialogs.TitleBrush
                    });
                    i = close + 2;
                    plainStart = i;
                    continue;
                }
            }
            else if (text[i] == '`')
            {
                var close = text.IndexOf('`', i + 1);
                if (close > i + 1)
                {
                    if (i > plainStart)
                        tb.Inlines.Add(new Run(text[plainStart..i]));
                    tb.Inlines.Add(new Run(text[(i + 1)..close])
                    {
                        FontWeight = FontWeights.SemiBold,
                        Foreground = AppDialogs.AccentHoverBrush
                    });
                    i = close + 1;
                    plainStart = i;
                    continue;
                }
            }
            i++;
        }

        if (plainStart < text.Length)
            tb.Inlines.Add(new Run(text[plainStart..]));
    }

    private static string ExtractConciseStepLabel(string fullTitle)
    {
        if (string.IsNullOrWhiteSpace(fullTitle)) return "";
        var trimmed = fullTitle.Trim();
        // Cut at colon / em-dash for compact stepper display (full text stays in tooltip & STEP heading)
        var cutIdx = trimmed.IndexOfAny(['：', '—']);
        if (cutIdx >= 5 && cutIdx <= 18)
            return trimmed[..cutIdx].Trim();
        var qIdx = trimmed.IndexOf('？');
        if (qIdx >= 5 && qIdx <= 16)
            return trimmed[..(qIdx + 1)].Trim();
        return trimmed;
    }

    private static string StripLeadingEmoji(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return "";
        var trimmed = text.TrimStart();
        var i = 0;
        while (i < trimmed.Length)
        {
            if (char.IsSurrogatePair(trimmed, i))
            {
                i += 2;
                while (i < trimmed.Length && trimmed[i] is '\uFE0F' or '\u200D' or ' ')
                    i++;
                continue;
            }
            var ch = trimmed[i];
            // Strip BMP symbol/dingbat glyphs often used as icons (⚡, 🎓, ✂, ⏱, etc.)
            if (ch is >= '\u2300' and <= '\u27BF' or '\uFE0F')
            {
                i++;
                while (i < trimmed.Length && trimmed[i] is '\uFE0F' or ' ')
                    i++;
                continue;
            }
            break;
        }
        return trimmed[i..].TrimStart();
    }

    private void RebuildLessonGlossaryCard(TheoryLesson lesson)
    {
        if (_lessonGlossaryCard is null || _lessonGlossaryList is null) return;
        _lessonGlossaryList.Children.Clear();
        if (lesson.Glossary is not { Count: > 0 } terms)
        {
            _lessonGlossaryCard.Visibility = Visibility.Collapsed;
            return;
        }

        _lessonGlossaryCard.Visibility = Visibility.Visible;
        for (var i = 0; i < terms.Count; i++)
        {
            var term = terms[i];
            var rowBorder = new Border
            {
                BorderBrush = WarmPaperBorder,
                BorderThickness = new Thickness(0, i == 0 ? 0 : 1, 0, 0),
                Padding = new Thickness(0, i == 0 ? 4 : 11, 0, i == terms.Count - 1 ? 2 : 11)
            };
            var stack = new StackPanel();
            var topRow = new WrapPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 0, 4) };
            topRow.Children.Add(new TextBlock
            {
                Text = term.TermCn,
                FontSize = 12.8,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.TitleBrush,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 7, 0)
            });
            topRow.Children.Add(new TextBlock
            {
                Text = term.TermEn,
                FontSize = 11,
                FontFamily = new FontFamily("Consolas, Segoe UI"),
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.AccentBrush,
                VerticalAlignment = VerticalAlignment.Center
            });
            stack.Children.Add(topRow);
            stack.Children.Add(new TextBlock
            {
                Text = term.PlainMeaning,
                FontSize = 11.8,
                Foreground = AppDialogs.MutedBrush,
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 19
            });
            rowBorder.Child = stack;
            _lessonGlossaryList.Children.Add(rowBorder);
        }
    }

    private void RebuildLessonCompareBench(TheoryLessonStep step)
    {
        if (_lessonCompareCard is null) return;
        _lessonCompareWrap.Children.Clear();
        if (step.CompareItems is not { Count: > 0 } items)
        {
            _lessonCompareCard.Visibility = Visibility.Collapsed;
            return;
        }

        _lessonCompareCard.Visibility = Visibility.Visible;
        _lessonCompareHintText.Visibility = Visibility.Collapsed;

        for (var i = 0; i < items.Count; i++)
        {
            var idx = i;
            var opt = items[i];
            var isSel = idx == _activeCompareIdx;
            var btn = CreatePillButton("", isPrimary: isSel);
            btn.Content = AppIcons.IconLabel(AppIcons.VolumeOn, opt.Label, iconSize: 12, gap: 5);
            btn.FontSize = 11.5;
            btn.Padding = new Thickness(10, 4, 10, 4);
            btn.Margin = new Thickness(0, 2, 7, 4);
            btn.Click += (_, _) =>
            {
                _activeCompareIdx = idx;
                _lessonCompareHintText.Text = $"听感解析：{opt.Hint}";
                _lessonCompareHintText.Visibility = Visibility.Visible;

                if (opt.TonicPitch.HasValue)
                    _fretboard.TonicPitch = opt.TonicPitch.Value;
                if (!string.IsNullOrWhiteSpace(opt.ScaleId))
                    _fretboard.Scale = MusicTheoryCatalog.GetScale(opt.ScaleId);

                if (!string.IsNullOrWhiteSpace(opt.ChordSymbol))
                {
                    var shape = ChordCatalog.ByName(opt.ChordSymbol);
                    _fretboard.HighlightedChord = shape;
                    SyncTopControlsFromFretboard();
                    _fretboard.Refresh();
                    if (shape is not null)
                    {
                        var midiNotes = MusicTheoryCatalog.GetChordMidiNotes(shape, _fretboard.Tuning, _fretboard.Capo);
                        _audio.PlayChord(midiNotes, arpeggio: false);
                        _fretboard.FlashChordShape(shape, arpeggio: false);
                    }
                }
                else
                {
                    _fretboard.HighlightedChord = null;
                    SyncTopControlsFromFretboard();
                    _fretboard.Refresh();
                    PlayAnimatedFretboardSequence();
                }

                // Refresh button highlight states while keeping hint visible
                var savedHint = _lessonCompareHintText.Text;
                RebuildLessonCompareBench(step);
                _lessonCompareHintText.Text = savedHint;
                _lessonCompareHintText.Visibility = Visibility.Visible;
            };
            _lessonCompareWrap.Children.Add(btn);
        }
    }

    private void RebuildLessonQuizCard(TheoryLessonStep step)
    {
        if (_lessonQuizCard is null) return;
        if (step.Quiz is not { } quiz)
        {
            _lessonQuizCard.Visibility = Visibility.Collapsed;
            return;
        }

        _lessonQuizCard.Visibility = Visibility.Visible;
        _lessonQuizPromptText.Text = quiz.Prompt;
        SetQuizVisualState(solved: false, feedback: "请直接在上方全景指板中点击对应品格验证答案…", isError: false);
    }

    private void SetQuizVisualState(bool solved, string feedback, bool isError)
    {
        if (_lessonQuizCard is null) return;
        if (solved)
        {
            _lessonQuizCard.Background = new SolidColorBrush(Color.FromRgb(236, 253, 245));
            _lessonQuizCard.BorderBrush = AppDialogs.AccentBrush;
            _lessonQuizFeedbackBorder.Background = new SolidColorBrush(Color.FromRgb(209, 250, 229));
            _lessonQuizFeedbackText.Foreground = AppDialogs.AccentHoverBrush;
            _lessonQuizFeedbackText.FontWeight = FontWeights.SemiBold;
        }
        else if (isError)
        {
            _lessonQuizCard.Background = new SolidColorBrush(Color.FromRgb(255, 251, 235));
            _lessonQuizCard.BorderBrush = new SolidColorBrush(Color.FromRgb(217, 119, 6));
            _lessonQuizFeedbackBorder.Background = new SolidColorBrush(Color.FromRgb(254, 243, 199));
            _lessonQuizFeedbackText.Foreground = new SolidColorBrush(Color.FromRgb(180, 83, 9));
            _lessonQuizFeedbackText.FontWeight = FontWeights.Normal;
        }
        else
        {
            _lessonQuizCard.Background = new SolidColorBrush(Color.FromRgb(255, 251, 235));
            _lessonQuizCard.BorderBrush = new SolidColorBrush(Color.FromRgb(245, 158, 11));
            _lessonQuizFeedbackBorder.Background = new SolidColorBrush(Color.FromRgb(254, 243, 199));
            _lessonQuizFeedbackText.Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14));
            _lessonQuizFeedbackText.FontWeight = FontWeights.Normal;
        }
        _lessonQuizFeedbackText.Text = feedback;
    }

    private void FlashCurrentLessonQuizHint()
    {
        var lesson = MusicTheoryCatalog.Lessons[_activeLessonIndex];
        var step = lesson.Steps[_activeStepIndex];
        if (step.Quiz is not { } quiz) return;
        _fretboard.FlashPitchClass(quiz.TargetPitchClass, 750);
        var targetName = MusicTheoryCatalog.NoteName(quiz.TargetPitchClass, MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch));
        _setStatus?.Invoke($"已闪烁提示目标音「{targetName}」在指板上的位置，快点一下完成闯关吧！");
    }

    private void HandleLessonQuizFretClick(int stringIdx, int fret, int midi)
    {
        var lesson = MusicTheoryCatalog.Lessons[_activeLessonIndex];
        var step = lesson.Steps[_activeStepIndex];
        if (step.Quiz is not { } quiz) return;

        var clickedPc = ((midi % 12) + 12) % 12;
        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        var clickedNote = MusicTheoryCatalog.NoteName(clickedPc, preferFlats);
        var humanString = 6 - stringIdx;

        if (quiz.RequiredStringIdx is { } reqS && reqS != stringIdx)
        {
            var reqHuman = 6 - reqS;
            if (!_quizSolvedInCurrentStep)
                SetQuizVisualState(false, $"↺ 你点到了 {humanString} 弦 {fret} 品（{clickedNote}）—— 本题限定在「{reqHuman} 弦」上找哦，再试一下！", isError: true);
            return;
        }

        if ((quiz.MinFret is { } minF && fret < minF) || (quiz.MaxFret is { } maxF && fret > maxF))
        {
            if (!_quizSolvedInCurrentStep)
                SetQuizVisualState(false, $"↺ 你点到了 {humanString} 弦 {fret} 品（{clickedNote}）—— 请在题目指定的把位品格范围内寻找！", isError: true);
            return;
        }

        if (clickedPc != ((quiz.TargetPitchClass % 12) + 12) % 12)
        {
            if (!_quizSolvedInCurrentStep)
                SetQuizVisualState(false, $"刚才点到的是 {humanString} 弦 {fret} 品「{clickedNote}」，还差一点点。可点右上角「闪烁提示」观察音位。", isError: true);
            return;
        }

        _quizSolvedInCurrentStep = true;
        _fretboard.FlashPitchClass(clickedPc, 650);
        MarkLessonCompleted(lesson.Id, completed: true);
        SetQuizVisualState(true, $"✓ {quiz.SuccessMessage}（命中 {humanString} 弦 {fret} 品 {clickedNote} · 本课已自动点亮「已掌握」）", isError: false);
    }

    private void RebuildLessonPortals(TheoryLesson lesson)
    {
        if (_lessonPortalWrap is null) return;
        _lessonPortalWrap.Children.Clear();

        if (!string.IsNullOrWhiteSpace(lesson.PracticeDrillId))
        {
            var drillId = lesson.PracticeDrillId;
            var btn = CreateGhostActionButton("去练功房实操 →", toolTip: "跳转到「指板练功房」直接跟练本课配套机能/把位科目");
            btn.Margin = new Thickness(0, 2, 4, 2);
            btn.Click += (_, _) =>
            {
                SwitchTab(3);
                _drillStage.SelectPresetById(drillId);
            };
            _lessonPortalWrap.Children.Add(btn);
        }

        if (!string.IsNullOrWhiteSpace(lesson.PracticeChordSymbol))
        {
            var sym = lesson.PracticeChordSymbol;
            var btn = CreateGhostActionButton($"解剖 {sym} →", toolTip: $"在「和弦解剖库」查看 {sym} 的六弦组成音与 CAGED 全把位按法");
            btn.Margin = new Thickness(0, 2, 4, 2);
            btn.Click += (_, _) =>
            {
                SelectChordBySymbol(sym, syncToFretboard: true, autoAudition: true);
                SwitchTab(1);
            };
            _lessonPortalWrap.Children.Add(btn);
        }

        if (!string.IsNullOrWhiteSpace(lesson.CustomProgressionChords))
        {
            var csv = lesson.CustomProgressionChords;
            var btn = CreateGhostActionButton("送入进行台试听 →", toolTip: "将本课示范和弦进行载入「和弦进行 & 靶向音」开启四色靶向跟弹");
            btn.Margin = new Thickness(0, 2, 4, 2);
            btn.Click += (_, _) => OpenCustomProgressionFromLesson(csv, lesson.Steps[0].TonicPitch);
            _lessonPortalWrap.Children.Add(btn);
        }
        else if (!string.IsNullOrWhiteSpace(lesson.PracticeProgressionId))
        {
            var pid = lesson.PracticeProgressionId;
            var preset = MusicTheoryCatalog.ProgressionPresets.FirstOrDefault(p => string.Equals(p.Id, pid, StringComparison.OrdinalIgnoreCase));
            if (preset is not null)
            {
                var btn = CreateGhostActionButton("送入进行台试听 →", toolTip: $"载入「{preset.Name}」体验靶向音染色跟弹");
                btn.Margin = new Thickness(0, 2, 4, 2);
                btn.Click += (_, _) =>
                {
                    LoadProgressionPreset(preset);
                    SwitchTab(2);
                    ActivateProgressionStep(0, playSound: true);
                };
                _lessonPortalWrap.Children.Add(btn);
            }
        }

        if (lesson.OpenTunerPortal)
        {
            var btn = CreateGhostActionButton("打开调音器 →", toolTip: "打开内置实时麦克风调音器，核对 6 根空弦音准");
            btn.Margin = new Thickness(0, 2, 4, 2);
            btn.Click += (_, _) => _onOpenTuner?.Invoke(_fretboard.Tuning.Id);
            _lessonPortalWrap.Children.Add(btn);
        }

        if (!string.IsNullOrWhiteSpace(lesson.PracticeGrooveId))
        {
            var gid = lesson.PracticeGrooveId;
            var btn = CreateGhostActionButton("去 16 套律动工坊 →", toolTip: "打开「右手伴奏律动工坊」，一键试听分解、切分扫弦、打板与闷音并生成六线谱");
            btn.Margin = new Thickness(0, 2, 4, 2);
            btn.Click += (_, _) =>
            {
                _grooveCategoryFilter = null;
                _selectedGrooveId = gid;
                SwitchTab(TabProgression);
                ShowGrooveWorkshop();
            };
            _lessonPortalWrap.Children.Add(btn);
        }

        if (lesson.OpenRealSongDeckPortal)
        {
            var btn = CreateGhostActionButton("去真歌定调台 →", toolTip: "导入本地原曲音频，开启贝斯滤镜与 A-B 循环实战扒谱定调");
            btn.Margin = new Thickness(0, 2, 4, 2);
            btn.Click += (_, _) => SwitchTab(TabRealSongDeck);
            _lessonPortalWrap.Children.Add(btn);
        }

        if (lesson.OpenEarTrainerPortal)
        {
            var btn = CreateGhostActionButton("去五阶练耳 →", toolTip: "进入「每日练功 · 五阶练耳训练」进行听音定调与级数盲听训练");
            btn.Margin = new Thickness(0, 2, 4, 2);
            btn.Click += (_, _) => SwitchTab(TabEarTrainer);
            _lessonPortalWrap.Children.Add(btn);
        }
    }

    private void OpenCustomProgressionFromLesson(string csvChords, int tonicPitch)
    {
        var chords = csvChords.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (chords.Length == 0) return;

        StopProgressionPlayback();
        _activePresetId = "";
        var keyName = MusicTheoryCatalog.NoteName(tonicPitch, MusicTheoryCatalog.PreferFlatsForTonic(tonicPitch));
        _progressionSteps = chords.Select(c => new ProgressionStep(c, ChordTranspose.ToDegree(c, keyName), 4)).ToList();
        _fretboard.TonicPitch = tonicPitch;
        _fretboard.Scale = MusicTheoryCatalog.GetScale("major");
        SyncTopControlsFromFretboard();
        RebuildProgressionPresetPills();
        RebuildProgressionTimeline();
        SwitchTab(2);
        ActivateProgressionStep(0, playSound: true);
        _setStatus?.Invoke($"已载入本课示范进行：{string.Join(" → ", chords)}（点击「▶ 循环播放」可观察四色靶向内音流动）。");
    }

    private void RebuildLessonPracticePanels()
    {
        if (_lessonScalePillsWrap is null || _lessonCagedCardsWrap is null) return;

        // 1. Scale formula interactive pills
        _lessonScalePillsWrap.Children.Clear();
        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        var triadSet = new HashSet<int>(_fretboard.Scale.TriadIntervals);

        foreach (var iv in _fretboard.Scale.Intervals)
        {
            var pc = (_fretboard.TonicPitch + iv) % 12;
            var deg = MusicTheoryCatalog.GetDegreeLabel(pc, _fretboard.TonicPitch);
            var noteName = MusicTheoryCatalog.NoteName(pc, preferFlats);
            var isRoot = iv == 0;
            var isThird = triadSet.Contains(iv) && iv is 3 or 4;
            var isFifth = triadSet.Contains(iv) && iv is 6 or 7 or 8;

            var bg = isRoot ? "#E26224" : isThird ? "#7C4DE0" : isFifth ? "#267E55" : "#FAFAFA";
            var fg = (isRoot || isThird || isFifth) ? Brushes.White : AppDialogs.TitleBrush;

            var pill = new Border
            {
                Background = new SolidColorBrush((Color)ColorConverter.ConvertFromString(bg)),
                BorderBrush = (isRoot || isThird || isFifth) ? null : CardBorder,
                BorderThickness = (isRoot || isThird || isFifth) ? new Thickness(0) : new Thickness(1),
                CornerRadius = new CornerRadius(14),
                Padding = new Thickness(10, 4, 10, 4),
                Margin = new Thickness(0, 2, 6, 4),
                Cursor = Cursors.Hand,
                ToolTip = $"点击全指板闪烁所有「{noteName} ({deg}级)」并发声"
            };
            var row = new StackPanel { Orientation = Orientation.Horizontal };
            row.Children.Add(new TextBlock { Text = deg, FontSize = 11.5, FontWeight = FontWeights.Bold, Foreground = fg, Margin = new Thickness(0, 0, 4, 0) });
            row.Children.Add(new TextBlock { Text = noteName, FontSize = 11, Foreground = fg, Opacity = 0.92 });
            pill.Child = row;
            pill.MouseLeftButtonDown += (_, _) =>
            {
                _audio.PlayNote(48 + pc);
                _fretboard.FlashPitchClass(pc, 600);
                _setStatus?.Invoke($"全指板高亮音级：{deg}（{noteName}）");
            };
            _lessonScalePillsWrap.Children.Add(pill);
        }

        // 2. CAGED 5-box fret-range quick-jump cards (hidden on Beginner/Intermediate lessons & 3NPS mode to avoid visual overload)
        _lessonCagedCardsWrap.Children.Clear();
        var activeLesson = MusicTheoryCatalog.Lessons[Math.Clamp(_activeLessonIndex, 0, MusicTheoryCatalog.Lessons.Count - 1)];
        if (_fretboard.ShowThreeNpsBoxes || activeLesson.Tier is TheoryLessonTier.Beginner or TheoryLessonTier.Intermediate)
        {
            _lessonCagedSection.Visibility = Visibility.Collapsed;
            return;
        }

        var boxes = MusicTheoryCatalog.ComputeCagedBoxes(_fretboard.TonicPitch, _fretboard.Scale.IsMinorFamily, _fretboard.Tuning, FretboardCanvas.TotalFrets);
        if (boxes.Count == 0)
        {
            _lessonCagedSection.Visibility = Visibility.Collapsed;
            return;
        }
        _lessonCagedSection.Visibility = Visibility.Visible;

        var seenLetters = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var box in boxes)
        {
            if (box.MaxFret < _fretboard.Capo || !seenLetters.Add(box.ShapeLetter))
                continue;

            var letter = box.ShapeLetter;
            var (_, _, spanMin, spanMax) = MusicTheoryCatalog.ComputeScaleAwareCagedSpan(
                box, _fretboard.TonicPitch, _fretboard.Scale, _fretboard.Tuning, _fretboard.Capo, FretboardCanvas.TotalFrets);
            var color = (Color)ColorConverter.ConvertFromString(box.ColorHex);
            var isFocused = _fretboard.ShowCagedBoxes &&
                            string.Equals(_fretboard.ActiveCagedFilter, letter, StringComparison.OrdinalIgnoreCase);

            var card = new Border
            {
                Background = isFocused ? new SolidColorBrush(Color.FromArgb(26, color.R, color.G, color.B)) : Brushes.White,
                BorderBrush = isFocused ? new SolidColorBrush(color) : CardBorder,
                BorderThickness = new Thickness(isFocused ? 1.8 : 1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(10, 6, 10, 6),
                Margin = new Thickness(0, 2, 7, 4),
                MinWidth = 88,
                Cursor = Cursors.Hand,
                ToolTip = $"点击聚焦 {letter} 形把位（{spanMin}–{spanMax}品）并试听"
            };
            var st = new StackPanel();
            var top = new StackPanel { Orientation = Orientation.Horizontal };
            top.Children.Add(new Border
            {
                Width = 8,
                Height = 8,
                CornerRadius = new CornerRadius(4),
                Background = new SolidColorBrush(color),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 5, 0)
            });
            top.Children.Add(new TextBlock
            {
                Text = $"{letter} 形把位",
                FontSize = 11.5,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(color)
            });
            st.Children.Add(top);
            st.Children.Add(new TextBlock
            {
                Text = $"{spanMin}–{spanMax} 品",
                FontSize = 10.5,
                Foreground = AppDialogs.MutedBrush,
                Margin = new Thickness(13, 2, 0, 0)
            });
            card.Child = st;
            card.MouseLeftButtonDown += (_, _) =>
            {
                var already = _fretboard.ShowCagedBoxes &&
                              string.Equals(_fretboard.ActiveCagedFilter, letter, StringComparison.OrdinalIgnoreCase);
                _fretboard.ShowCagedBoxes = true;
                _fretboard.ActiveCagedFilter = already ? "ALL" : letter;
                _fretboard.HighlightedChord = null;
                SyncTopControlsFromFretboard();
                _fretboard.Refresh();
                RebuildLessonPracticePanels();
                if (!already) PlayAnimatedFretboardTriad();
            };
            _lessonCagedCardsWrap.Children.Add(card);
        }
    }

    private void StepLesson(int delta)
    {
        var lesson = MusicTheoryCatalog.Lessons[_activeLessonIndex];
        var nextStep = _activeStepIndex + delta;
        if (nextStep >= 0 && nextStep < lesson.Steps.Count)
        {
            LoadLesson(_activeLessonIndex, nextStep, applyToFretboard: true);
            return;
        }
        if (delta > 0)
        {
            // Finishing the final step marks the current lesson mastered and advances if possible
            MarkLessonCompleted(lesson.Id, completed: true);
            if (_activeLessonIndex + 1 < MusicTheoryCatalog.Lessons.Count)
                LoadLesson(_activeLessonIndex + 1, 0, applyToFretboard: true);
            else
                _setStatus?.Invoke($"恭喜！你已完成全部四阶 {MusicTheoryCatalog.Lessons.Count} 节实用乐理实战课程！");
        }
        else if (delta < 0 && _activeLessonIndex > 0)
        {
            var prevLesson = MusicTheoryCatalog.Lessons[_activeLessonIndex - 1];
            LoadLesson(_activeLessonIndex - 1, prevLesson.Steps.Count - 1, applyToFretboard: true);
        }
    }

    // ─── Chord Anatomy Logic ──────────────────────────────────────────────────────────

    private void RebuildChordRootButtons()
    {
        _chordRootWrap.Children.Clear();
        StyleSegButton(_chordDiatonicBtn, _chordDiatonicMode);
        StyleSegButton(_chordFreeBtn, !_chordDiatonicMode);

        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        if (_chordDiatonicMode)
        {
            var diatonics = MusicTheoryCatalog.GetDiatonicChords(_fretboard.TonicPitch, _fretboard.Scale.IsMinorFamily, preferFlats);
            foreach (var d in diatonics)
            {
                var item = d;
                var isSel = _selectedChordRootPitch == item.RootPitch;
                var card = new Border
                {
                    Background = isSel ? AppDialogs.AccentLightBrush : Brushes.White,
                    BorderBrush = isSel ? AppDialogs.AccentBrush : CardBorder,
                    BorderThickness = new Thickness(isSel ? 1.6 : 1),
                    CornerRadius = new CornerRadius(9),
                    Padding = new Thickness(10, 5, 10, 5),
                    Margin = new Thickness(0, 2, 6, 4),
                    MinWidth = 54,
                    Cursor = Cursors.Hand
                };
                var st = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
                st.Children.Add(new TextBlock
                {
                    Text = item.TriadSymbol,
                    FontSize = 13.5,
                    FontWeight = FontWeights.Bold,
                    Foreground = isSel ? AppDialogs.AccentHoverBrush : AppDialogs.TitleBrush,
                    HorizontalAlignment = HorizontalAlignment.Center
                });
                st.Children.Add(new TextBlock
                {
                    Text = $"{item.RomanNumeral}",
                    FontSize = 10,
                    Foreground = AppDialogs.MutedBrush,
                    HorizontalAlignment = HorizontalAlignment.Center
                });
                card.Child = st;
                card.MouseLeftButtonDown += (_, _) =>
                {
                    _selectedChordRootPitch = item.RootPitch;
                    SelectChordBySymbol(item.TriadSymbol, syncToFretboard: true, autoAudition: true);
                    RebuildChordRootButtons();
                    RebuildChordQualityButtons();
                };
                _chordRootWrap.Children.Add(card);
            }
        }
        else
        {
            for (var pc = 0; pc < 12; pc++)
            {
                var pitch = pc;
                var name = MusicTheoryCatalog.TonicLabels[pc];
                var btn = CreatePillButton(name, isPrimary: _selectedChordRootPitch == pitch);
                btn.MinWidth = 40;
                btn.Margin = new Thickness(0, 2, 5, 4);
                btn.Click += (_, _) =>
                {
                    _selectedChordRootPitch = pitch;
                    SelectChordBySymbol(name + _selectedChordQuality, syncToFretboard: true, autoAudition: true);
                    RebuildChordRootButtons();
                };
                _chordRootWrap.Children.Add(btn);
            }
        }
    }

    private void RebuildChordQualityButtons()
    {
        _chordQualityWrap.Children.Clear();
        StyleSegButton(_chordBasicBtn, !_chordExploreMode);
        StyleSegButton(_chordExploreBtn, _chordExploreMode);

        (string Label, string Suffix)[] qualities = _chordExploreMode
            ? [("大三", ""), ("小三", "m"), ("属7", "7"), ("大7", "maj7"), ("小7", "m7"), ("sus2", "sus2"), ("sus4", "sus4"), ("add9", "add9"), ("9", "9"), ("m9", "m9"), ("6", "6"), ("m7-5", "m7-5"), ("dim7", "dim7"), ("aug", "aug"), ("7sus4", "7sus4"), ("强力5", "5")]
            : [("大三", ""), ("小三", "m"), ("属7", "7"), ("大7", "maj7"), ("小7", "m7"), ("add9", "add9"), ("sus4", "sus4")];

        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        foreach (var (label, suffix) in qualities)
        {
            var q = suffix;
            var btn = CreatePillButton(label, isPrimary: string.Equals(_selectedChordQuality, q, StringComparison.OrdinalIgnoreCase));
            btn.Margin = new Thickness(0, 2, 5, 4);
            btn.Click += (_, _) =>
            {
                _selectedChordQuality = q;
                var rootName = MusicTheoryCatalog.NoteName(_selectedChordRootPitch, preferFlats);
                SelectChordBySymbol(rootName + q, syncToFretboard: true, autoAudition: true);
                RebuildChordQualityButtons();
            };
            _chordQualityWrap.Children.Add(btn);
        }
    }

    private void SetReverseFinderMode(bool reverse)
    {
        _reverseFinderMode = reverse;
        StyleSegButton(_chordForwardModeBtn, !_reverseFinderMode);
        StyleSegButton(_chordReverseModeBtn, _reverseFinderMode);
        _chordForwardPanel.Visibility = _reverseFinderMode ? Visibility.Collapsed : Visibility.Visible;
        _chordReversePanel.Visibility = _reverseFinderMode ? Visibility.Visible : Visibility.Collapsed;
        _chordGallerySection.Visibility = _reverseFinderMode ? Visibility.Collapsed : Visibility.Visible;
        _chordPagerBox.Visibility = _reverseFinderMode ? Visibility.Collapsed : Visibility.Visible;

        _fretboard.ReversePickMode = _activeTab == 1 && _reverseFinderMode;
        if (_reverseFinderMode)
        {
            _fretboard.HighlightedChord = null;
            _fretboard.JamTargetColorMode = false;
            RefreshReverseChordFinder(autoAudition: false);
            _setStatus?.Invoke("已开启「点弦识和弦」：在上方指板直接点击各弦品位（或左侧弦标切换空弦/哑音），下方实时推算所有可能和弦名！");
        }
        else
        {
            _chordVoicings = MusicTheoryCatalog.GetVoicingsByLens(_activeChordSymbol, _fretboard.Tuning, _fretboard.Capo, _activeVoicingLens);
            _chordCandidateIdx = Math.Clamp(_chordCandidateIdx, 0, Math.Max(0, _chordVoicings.Count - 1));
            RefreshChordAnatomyDisplay(syncToFretboard: true);
        }
        _fretboard.Refresh();
    }

    private void RebuildVoicingLensBar()
    {
        if (_voicingLensWrap is null) return;
        _voicingLensWrap.Children.Clear();
        _voicingLensWrap.Children.Add(new TextBlock
        {
            Text = "把位透镜：",
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(2, 0, 6, 0)
        });

        (VoicingLensKind Lens, string Label, string Tip)[] items =
        [
            (VoicingLensKind.AllPositions, "全部把位 (CAGED/调弦)", "展示全弦 CAGED 五手型或当前特殊调弦（Drop D / DADGAD 等）实时推导把位"),
            (VoicingLensKind.Triads123, "1-2-3弦三和弦", "高音三弦组紧排三和弦（原位 / 第一转位 / 第二转位）—— 主音加花与 Funk 伴奏利器"),
            (VoicingLensKind.Triads234, "2-3-4弦三和弦", "中音三弦组紧排三和弦（原位 / 第一转位 / 第二转位）—— 流行/摇滚最饱满的核心律动区"),
            (VoicingLensKind.Triads345, "3-4-5弦三和弦", "中低音三弦组紧排三和弦（原位 / 第一转位 / 第二转位）—— 温暖厚实的铺底声部"),
            (VoicingLensKind.ShellVoicings, "R-3-7 壳和弦", "省略五音、仅保留根音+三音+七音的 Neo-Soul / 爵士 / 现代流行极简透明把位")
        ];

        foreach (var (lens, label, tip) in items)
        {
            var targetLens = lens;
            var isSel = _activeVoicingLens == targetLens;
            var btn = CreatePillButton(label, isPrimary: false, toolTip: tip);
            btn.FontSize = 11;
            btn.Padding = new Thickness(8, 2.5, 8, 2.5);
            btn.Margin = new Thickness(0, 2, 5, 2);
            StyleTogglePill(btn, isSel);
            btn.Click += (_, _) =>
            {
                _activeVoicingLens = targetLens;
                RebuildVoicingLensBar();
                _chordVoicings = MusicTheoryCatalog.GetVoicingsByLens(_activeChordSymbol, _fretboard.Tuning, _fretboard.Capo, _activeVoicingLens);
                _chordCandidateIdx = 0;
                RefreshChordAnatomyDisplay(syncToFretboard: true);
                PlayActiveChord(arpeggio: false);
            };
            _voicingLensWrap.Children.Add(btn);
        }
    }

    private void RefreshReverseChordFinder(bool autoAudition)
    {
        if (_reverseStringStripWrap is null || _reverseCandidatesPanel is null) return;

        // 1. Rebuild 6-string quick status strip
        _reverseStringStripWrap.Children.Clear();
        string[] strNames = ["6弦", "5弦", "4弦", "3弦", "2弦", "1弦"];
        for (var s = 0; s < 6; s++)
        {
            var idx = s;
            var rel = _fretboard.ReversePickedRelFrets[s];
            var valText = rel is null ? "× 哑" : (rel.Value == 0 ? "○ 空" : $"{rel.Value}品");
            var chip = new Border
            {
                Background = rel is null
                    ? new SolidColorBrush(Color.FromRgb(254, 242, 242))
                    : AppDialogs.AccentLightBrush,
                BorderBrush = rel is null
                    ? new SolidColorBrush(Color.FromRgb(252, 165, 165))
                    : new SolidColorBrush(Color.FromRgb(148, 191, 164)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(7),
                Padding = new Thickness(7, 3, 7, 3),
                Margin = new Thickness(0, 2, 4, 2),
                Cursor = Cursors.Hand,
                ToolTip = "点击切换此弦「空弦 ○ / 哑音 ×」"
            };
            var st = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
            st.Children.Add(new TextBlock { Text = strNames[s], FontSize = 9.5, Foreground = AppDialogs.MutedBrush, HorizontalAlignment = HorizontalAlignment.Center });
            st.Children.Add(new TextBlock
            {
                Text = valText,
                FontSize = 11,
                FontWeight = FontWeights.Bold,
                Foreground = rel is null ? AppDialogs.DangerBrush : AppDialogs.AccentHoverBrush,
                HorizontalAlignment = HorizontalAlignment.Center
            });
            chip.Child = st;
            chip.MouseLeftButtonDown += (_, _) =>
            {
                _fretboard.ReversePickedRelFrets[idx] = _fretboard.ReversePickedRelFrets[idx] is null ? 0 : null;
                if (_fretboard.ReversePickedRelFrets[idx] == 0)
                    _audio.PlayNote(_fretboard.Tuning.OpenMidi[idx] + _fretboard.Capo);
                _fretboard.Refresh();
                RefreshReverseChordFinder(autoAudition: false);
            };
            _reverseStringStripWrap.Children.Add(chip);
        }

        // 2. Identify chord candidates
        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        _reverseMatches = ChordVoicingEngine.IdentifyChordFromFrets(
            _fretboard.ReversePickedRelFrets,
            _fretboard.Tuning,
            _fretboard.Capo,
            preferFlats,
            maxResults: 6);
        _selectedReverseMatchIdx = Math.Clamp(_selectedReverseMatchIdx, 0, Math.Max(0, _reverseMatches.Count - 1));

        _reverseCandidatesPanel.Children.Clear();
        if (_reverseMatches.Count == 0)
        {
            _reverseCandidatesPanel.Children.Add(new Border
            {
                Background = SoftSurface,
                BorderBrush = CardBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(10, 10, 10, 10),
                Child = new TextBlock
                {
                    Text = "请至少点亮 2 个不同音名的琴弦，即可实时解算和弦名称与转位结构。",
                    FontSize = 11.5,
                    Foreground = AppDialogs.MutedBrush,
                    TextWrapping = TextWrapping.Wrap
                }
            });
            _chordAnatomyTitle.Text = "待点弦";
            _chordAnatomySub.Text = "至少点选 2 个不同音";
            _chordDiagramView.Shape = null;
            _chordDecodeGrid.Children.Clear();
            return;
        }

        for (var i = 0; i < _reverseMatches.Count; i++)
        {
            var mIdx = i;
            var match = _reverseMatches[i];
            var isSel = mIdx == _selectedReverseMatchIdx;
            var card = new Border
            {
                Background = isSel ? AppDialogs.AccentLightBrush : Brushes.White,
                BorderBrush = isSel ? AppDialogs.AccentBrush : CardBorder,
                BorderThickness = new Thickness(isSel ? 1.6 : 1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(10, 7, 10, 7),
                Margin = new Thickness(0, 0, 0, 6),
                Cursor = Cursors.Hand
            };
            var dock = new DockPanel();
            var rightTag = new Border
            {
                Background = mIdx == 0 ? AppDialogs.AccentBrush : SoftSurface,
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(6, 1.5, 6, 1.5),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock
                {
                    Text = mIdx == 0 ? "最佳匹配" : (match.FormulaLabel.Contains("省略") ? "省音壳" : "同音异解"),
                    FontSize = 10,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = mIdx == 0 ? Brushes.White : AppDialogs.MutedBrush
                }
            };
            DockPanel.SetDock(rightTag, Dock.Right);
            dock.Children.Add(rightTag);

            var info = new StackPanel { Margin = new Thickness(0, 0, 8, 0) };
            var titleRow = new StackPanel { Orientation = Orientation.Horizontal };
            titleRow.Children.Add(new TextBlock
            {
                Text = match.Symbol,
                FontSize = 14.5,
                FontWeight = FontWeights.Bold,
                Foreground = isSel ? AppDialogs.AccentHoverBrush : AppDialogs.TitleBrush
            });
            titleRow.Children.Add(new TextBlock
            {
                Text = $"  ·  {match.FormulaLabel}",
                FontSize = 11,
                Foreground = AppDialogs.BodyBrush,
                VerticalAlignment = VerticalAlignment.Center
            });
            info.Children.Add(titleRow);
            info.Children.Add(new TextBlock
            {
                Text = match.Explanation,
                FontSize = 10.5,
                Foreground = AppDialogs.MutedBrush,
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 2, 0, 0)
            });
            dock.Children.Add(info);
            card.Child = dock;

            card.MouseLeftButtonDown += (_, _) =>
            {
                _selectedReverseMatchIdx = mIdx;
                RefreshReverseChordFinder(autoAudition: true);
            };
            _reverseCandidatesPanel.Children.Add(card);
        }

        var activeMatch = _reverseMatches[_selectedReverseMatchIdx];
        _activeChordSymbol = activeMatch.Symbol;
        _chordAnatomyTitle.Text = activeMatch.Symbol;
        _chordAnatomySub.Text = $"{activeMatch.FormulaLabel} · 逆向点弦识别";
        _chordDiagramView.Shape = PrepareDiagramShape(activeMatch.BuiltShape);
        BuildChordDecodeTable(activeMatch.BuiltShape);
        RebuildChordFunctionAndVariations();
        UpdateSummaryAndLegend();

        if (autoAudition)
            PlayActiveChord(arpeggio: false);
    }

    private ChordShape? GetCurrentActiveChordShape()
    {
        if (_reverseFinderMode && _reverseMatches.Count > 0)
            return _reverseMatches[Math.Clamp(_selectedReverseMatchIdx, 0, _reverseMatches.Count - 1)].BuiltShape;

        return _chordVoicings.Count > 0
            ? _chordVoicings[Math.Clamp(_chordCandidateIdx, 0, _chordVoicings.Count - 1)].Shape
            : ChordCatalog.ByName(_activeChordSymbol);
    }

    private void SelectChordBySymbol(string chordSymbol, bool syncToFretboard, bool autoAudition)
    {
        var normalized = ChordCatalog.NormalizeChordName(chordSymbol);
        if (string.IsNullOrWhiteSpace(normalized)) return;

        if (_reverseFinderMode)
            SetReverseFinderMode(false);

        _activeChordSymbol = normalized;
        _chordCustomSearchBox.Text = normalized;
        if (ChordVoicingEngine.TryParseChord(normalized, out var parsed))
        {
            _selectedChordRootPitch = parsed.RootPitch;
            _selectedChordQuality = parsed.CanonicalQuality;
        }

        _chordVoicings = MusicTheoryCatalog.GetVoicingsByLens(normalized, _fretboard.Tuning, _fretboard.Capo, _activeVoicingLens);
        if (_chordVoicings.Count == 0 && _activeVoicingLens != VoicingLensKind.AllPositions)
        {
            _activeVoicingLens = VoicingLensKind.AllPositions;
            RebuildVoicingLensBar();
            _chordVoicings = MusicTheoryCatalog.GetVoicingsByLens(normalized, _fretboard.Tuning, _fretboard.Capo, _activeVoicingLens);
        }
        _chordCandidateIdx = 0;
        RefreshChordAnatomyDisplay(syncToFretboard);
        if (autoAudition)
            PlayActiveChord(arpeggio: false);
    }

    private void CycleChordCandidate(int delta)
    {
        if (_chordVoicings.Count <= 1) return;
        _chordCandidateIdx = (_chordCandidateIdx + delta + _chordVoicings.Count) % _chordVoicings.Count;
        RefreshChordAnatomyDisplay(syncToFretboard: true);
        PlayActiveChord(arpeggio: false);
    }

    private void RefreshChordAnatomyDisplay(bool syncToFretboard = true)
    {
        var activeVoicing = _chordVoicings.Count > 0
            ? _chordVoicings[Math.Clamp(_chordCandidateIdx, 0, _chordVoicings.Count - 1)]
            : null;
        var shape = activeVoicing?.Shape ?? ChordCatalog.ByName(_activeChordSymbol);
        _chordAnatomyTitle.Text = shape is not null ? shape.Name : _activeChordSymbol;
        _chordAnatomySub.Text = shape is not null ? shape.Label : "";
        _chordVoicingCounter.Text = _chordVoicings.Count > 0
            ? $"{_chordCandidateIdx + 1} / {_chordVoicings.Count}"
            : "0 / 0";

        RebuildChordVoicingGallery();
        RebuildChordFunctionAndVariations();

        if (shape is null)
        {
            _chordDiagramView.Shape = null;
            _chordDecodeGrid.Children.Clear();
            return;
        }

        _chordDiagramView.Shape = PrepareDiagramShape(shape);
        BuildChordDecodeTable(shape);

        if (syncToFretboard && _activeTab == 1)
        {
            _fretboard.JamTargetColorMode = false;
            _fretboard.HighlightedChord = shape;

            // If clicking a CAGED voicing of the current key's tonic triad/7th, also focus its matching CAGED box!
            if (activeVoicing?.CagedLetter is { } letter &&
                ChordVoicingEngine.TryParseChord(shape.Name, out var parsed) &&
                parsed.RootPitch == _fretboard.TonicPitch &&
                ((parsed.CanonicalQuality is "m" or "m7") == _fretboard.Scale.IsMinorFamily))
            {
                _fretboard.ShowCagedBoxes = true;
                _fretboard.ActiveCagedFilter = letter;
                SyncTopControlsFromFretboard();
            }
            else
            {
                UpdateSummaryAndLegend();
            }
            _fretboard.Refresh();
        }
    }

    private ChordShape PrepareDiagramShape(ChordShape shape) =>
        _showChordFingers
            ? shape
            : new ChordShape
            {
                Id = shape.Id,
                Name = shape.Name,
                Type = shape.Type,
                Frets = shape.Frets,
                Fingers = new int[6],
                BaseFret = shape.BaseFret,
                Barre = shape.Barre,
                Label = shape.Label
            };

    private void RebuildChordVoicingGallery()
    {
        if (_chordGalleryWrap is null) return;
        _chordGalleryWrap.Children.Clear();

        var hasCaged = _chordVoicings.Any(v => v.CagedLetter is not null);
        _chordGalleryHeader.Text = _activeVoicingLens switch
        {
            VoicingLensKind.Triads123 => $"「{_activeChordSymbol}」1-2-3 高音三弦组紧排三和弦（原位 / 第一转位 / 第二转位 · 共 {_chordVoicings.Count} 个把位）",
            VoicingLensKind.Triads234 => $"「{_activeChordSymbol}」2-3-4 中音三弦组紧排三和弦（原位 / 第一转位 / 第二转位 · 共 {_chordVoicings.Count} 个把位）",
            VoicingLensKind.Triads345 => $"「{_activeChordSymbol}」3-4-5 中低三弦组紧排三和弦（原位 / 第一转位 / 第二转位 · 共 {_chordVoicings.Count} 个把位）",
            VoicingLensKind.ShellVoicings => $"「{_activeChordSymbol}」R-3-7 壳和弦极简透明把位（省去五音突显声部走向 · 共 {_chordVoicings.Count} 个把位）",
            _ => hasCaged
                ? $"「{_activeChordSymbol}」CAGED 全指板把位手型（共 {_chordVoicings.Count} 个把位 · 点哪张手型卡，上方指板亮哪块）"
                : $"「{_activeChordSymbol}」{_fretboard.Tuning.Name} 可用指法把位一览（共 {_chordVoicings.Count} 个把位 · 点击切换并在指板高亮）"
        };

        for (var i = 0; i < _chordVoicings.Count; i++)
        {
            var idx = i;
            var v = _chordVoicings[i];
            var isSel = idx == _chordCandidateIdx;
            var accentColor = (Color)ColorConverter.ConvertFromString(v.ColorHex);
            var accentBrush = new SolidColorBrush(accentColor);

            var card = new Border
            {
                Width = 104,
                Background = isSel ? new SolidColorBrush(Color.FromArgb(20, accentColor.R, accentColor.G, accentColor.B)) : Brushes.White,
                BorderBrush = isSel ? accentBrush : CardBorder,
                BorderThickness = new Thickness(isSel ? 2.0 : 1.0),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(6, 6, 6, 6),
                Margin = new Thickness(0, 0, 8, 8),
                Cursor = Cursors.Hand,
                ToolTip = $"点击切换到 {v.Shape.Label} 并在上方指板高亮试听"
            };

            card.MouseEnter += (_, _) =>
            {
                if (idx != _chordCandidateIdx)
                    card.BorderBrush = new SolidColorBrush(Color.FromArgb(140, accentColor.R, accentColor.G, accentColor.B));
            };
            card.MouseLeave += (_, _) =>
            {
                if (idx != _chordCandidateIdx)
                    card.BorderBrush = CardBorder;
            };

            var stack = new StackPanel();

            // Top row: CAGED colored pill + fret position hint
            var topDock = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
            var posTxt = new TextBlock
            {
                Text = v.PositionHint,
                FontSize = 10,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Center
            };
            DockPanel.SetDock(posTxt, Dock.Right);
            topDock.Children.Add(posTxt);

            var badge = new Border
            {
                Background = v.CagedLetter is not null ? accentBrush : (isSel ? accentBrush : SoftSurface),
                CornerRadius = new CornerRadius(7),
                Padding = new Thickness(6, 1.5, 6, 1.5),
                HorizontalAlignment = HorizontalAlignment.Left,
                Child = new TextBlock
                {
                    Text = v.BadgeText,
                    FontSize = 10,
                    FontWeight = FontWeights.Bold,
                    Foreground = (v.CagedLetter is not null || isSel) ? Brushes.White : AppDialogs.BodyBrush
                }
            };
            topDock.Children.Add(badge);
            stack.Children.Add(topDock);

            // Mini live ChordDiagramView
            var miniDiagram = new ChordDiagramView
            {
                Width = 84,
                Height = 96,
                HorizontalAlignment = HorizontalAlignment.Center,
                Shape = PrepareDiagramShape(v.Shape),
                IsHitTestVisible = false
            };
            stack.Children.Add(miniDiagram);

            card.Child = stack;
            card.MouseLeftButtonDown += (_, _) =>
            {
                _chordCandidateIdx = idx;
                RefreshChordAnatomyDisplay(syncToFretboard: true);
                PlayActiveChord(arpeggio: false);
            };

            _chordGalleryWrap.Children.Add(card);
        }
    }

    private void RebuildChordFunctionAndVariations()
    {
        if (_chordFunctionText is null || _chordVariationsWrap is null) return;
        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        _chordFunctionText.Text = MusicTheoryCatalog.DescribeDiatonicFunction(
            _activeChordSymbol,
            _fretboard.TonicPitch,
            _fretboard.Scale.IsMinorFamily);

        _chordVariationsWrap.Children.Clear();
        var variations = MusicTheoryCatalog.GetChordColorVariations(_activeChordSymbol, preferFlats);
        foreach (var (label, sym) in variations)
        {
            var s = sym;
            var chip = CreatePillButton($"{sym} · {label}", isPrimary: false, toolTip: $"点击立即切换到 {sym} 试听对比");
            chip.FontSize = 11;
            chip.Padding = new Thickness(8, 3, 8, 3);
            chip.Margin = new Thickness(0, 2, 5, 4);
            chip.Click += (_, _) =>
            {
                SelectChordBySymbol(s, syncToFretboard: true, autoAudition: true);
                RebuildChordRootButtons();
                RebuildChordQualityButtons();
            };
            _chordVariationsWrap.Children.Add(chip);
        }
    }

    private void PinActiveChordToLibraryCustomChords()
    {
        if (_fretboard.Capo > 0 || !string.Equals(_fretboard.Tuning.Id, "standard", StringComparison.OrdinalIgnoreCase))
        {
            _setStatus?.Invoke("提示：曲谱全局自定义和弦仅适用于「标准调弦 + 无变调夹 (Capo 0)」，请先切回标准调弦与 0 品变调夹后再收录。");
            return;
        }

        var lib = _getLibrary?.Invoke();
        var shape = GetCurrentActiveChordShape();
        if (lib is null || shape is null) return;

        var tonicName = MusicTheoryCatalog.NoteName(_fretboard.TonicPitch, MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch));
        var keyBucket = ChordCatalog.NormalizeKeyBucket(_fretboard.Scale.IsMinorFamily ? tonicName + "m" : tonicName);

        if (!lib.CustomChordsByKey.TryGetValue(keyBucket, out var list))
        {
            list = [];
            lib.CustomChordsByKey[keyBucket] = list;
        }
        if (!list.Contains(shape.Name, StringComparer.OrdinalIgnoreCase))
            list.Add(shape.Name);

        lib.CustomChordShapes.RemoveAll(c => string.Equals(c.Name, shape.Name, StringComparison.OrdinalIgnoreCase));
        lib.CustomChordShapes.Add(new CustomChordDefinition
        {
            Name = shape.Name,
            BaseFret = shape.BaseFret,
            Frets = shape.Frets.ToArray(),
            Fingers = shape.Fingers.ToArray(),
            Label = shape.Label
        });

        ChordCatalog.LoadCustomData(lib.CustomChordsByKey, lib.CustomChordShapes);
        _onLibraryMutated?.Invoke();
        _setStatus?.Invoke($"已将「{shape.Name}（{shape.Label}）」收录至 {keyBucket} 调常用和弦栏，切回「编辑制谱」即可一键点用！");
    }

    private void BuildChordDecodeTable(ChordShape shape)
    {
        _chordDecodeGrid.Children.Clear();
        _chordDecodeGrid.RowDefinitions.Clear();
        _chordDecodeGrid.ColumnDefinitions.Clear();

        _chordDecodeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(66) });
        for (var s = 0; s < 6; s++)
            _chordDecodeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        for (var r = 0; r < 4; r++)
            _chordDecodeGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        // Subtle zebra row stripes
        for (var r = 1; r < 4; r += 2)
        {
            var stripe = new Border { Background = SoftSurface, CornerRadius = new CornerRadius(5) };
            Grid.SetRow(stripe, r);
            Grid.SetColumnSpan(stripe, 7);
            _chordDecodeGrid.Children.Add(stripe);
        }

        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        var decoded = MusicTheoryCatalog.DecodeChordStrings(shape, _fretboard.TonicPitch, _fretboard.Tuning, _fretboard.Capo, preferFlats);

        string[] rowHeaders = ["弦位", "和弦音程", "调内音级", "实际音名"];
        for (var r = 0; r < 4; r++)
        {
            var hdr = new TextBlock
            {
                Text = rowHeaders[r],
                FontSize = 11,
                FontWeight = r == 0 ? FontWeights.SemiBold : FontWeights.Normal,
                Foreground = AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(4, 5, 6, 5)
            };
            Grid.SetRow(hdr, r);
            Grid.SetColumn(hdr, 0);
            _chordDecodeGrid.Children.Add(hdr);
        }

        string[] stringNames = ["6E", "5A", "4D", "3G", "2B", "1e"];
        for (var s = 0; s < 6; s++)
        {
            var strIdx = s;
            var d = decoded[s];

            // Interactive column click target overlay
            var colHit = new Border
            {
                Background = Brushes.Transparent,
                CornerRadius = new CornerRadius(6),
                Cursor = d.Fret.HasValue ? Cursors.Hand : Cursors.Arrow,
                ToolTip = d.Fret.HasValue ? $"点击单弦拨响 {stringNames[s]} ({d.NoteWithOctave})" : "哑音弦 (×)"
            };
            if (d.Fret is { } relFret)
            {
                colHit.MouseEnter += (_, _) => colHit.Background = new SolidColorBrush(Color.FromArgb(26, 47, 107, 72));
                colHit.MouseLeave += (_, _) => colHit.Background = Brushes.Transparent;
                colHit.MouseLeftButtonDown += (_, _) =>
                {
                    var absFret = _fretboard.Capo + relFret;
                    var midi = _fretboard.Tuning.OpenMidi[strIdx] + absFret;
                    _audio.PlayNote(midi);
                    if (absFret <= FretboardCanvas.TotalFrets)
                        _fretboard.FlashNote(strIdx, absFret, 420);
                };
            }
            Grid.SetRow(colHit, 0);
            Grid.SetRowSpan(colHit, 4);
            Grid.SetColumn(colHit, s + 1);
            _chordDecodeGrid.Children.Add(colHit);

            // Row 0: String header
            var sh = new TextBlock { Text = stringNames[s], FontSize = 10.5, FontWeight = FontWeights.Bold, Foreground = AppDialogs.MutedBrush, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 4, 0, 4), IsHitTestVisible = false };
            Grid.SetRow(sh, 0);
            Grid.SetColumn(sh, s + 1);
            _chordDecodeGrid.Children.Add(sh);

            // Row 1: Interval pill
            UIElement ivCell;
            if (d.IntervalRole == "mute")
            {
                ivCell = new TextBlock { Text = "—", FontSize = 11.5, Foreground = AppDialogs.MutedBrush, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false };
            }
            else
            {
                var bgHex = d.IntervalRole switch
                {
                    "root" => "#E26224",
                    "third" => "#7C4DE0",
                    "fifth" => "#267E55",
                    _ => "#2563EB"
                };
                ivCell = new Border
                {
                    Background = new SolidColorBrush((Color)ColorConverter.ConvertFromString(bgHex)),
                    CornerRadius = new CornerRadius(10),
                    MinWidth = 24,
                    Height = 20,
                    Padding = new Thickness(6, 0, 6, 0),
                    HorizontalAlignment = HorizontalAlignment.Center,
                    Margin = new Thickness(0, 3, 0, 3),
                    IsHitTestVisible = false,
                    Child = new TextBlock { Text = d.IntervalLabel, FontSize = 10.5, FontWeight = FontWeights.Bold, Foreground = Brushes.White, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
                };
            }
            Grid.SetRow(ivCell, 1);
            Grid.SetColumn(ivCell, s + 1);
            _chordDecodeGrid.Children.Add(ivCell);

            // Row 2: Scale Degree
            var degCell = new TextBlock
            {
                Text = d.ScaleDegreeLabel,
                FontSize = 12,
                FontWeight = FontWeights.Bold,
                Foreground = d.Fret.HasValue ? AppDialogs.TitleBrush : AppDialogs.MutedBrush,
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 4, 0, 4),
                IsHitTestVisible = false
            };
            Grid.SetRow(degCell, 2);
            Grid.SetColumn(degCell, s + 1);
            _chordDecodeGrid.Children.Add(degCell);

            // Row 3: Note + Octave
            var noteCell = new TextBlock
            {
                Text = d.NoteWithOctave,
                FontSize = 11.5,
                Foreground = d.Fret.HasValue ? AppDialogs.BodyBrush : AppDialogs.MutedBrush,
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 4, 0, 4),
                IsHitTestVisible = false
            };
            Grid.SetRow(noteCell, 3);
            Grid.SetColumn(noteCell, s + 1);
            _chordDecodeGrid.Children.Add(noteCell);
        }
    }

    private void PlayActiveChord(bool arpeggio)
    {
        var shape = GetCurrentActiveChordShape();
        if (shape is null) return;
        var notes = MusicTheoryCatalog.GetChordMidiNotes(shape, _fretboard.Tuning, _fretboard.Capo);
        _audio.PlayChord(notes, arpeggio);
        if (!_reverseFinderMode)
            _fretboard.FlashChordShape(shape, arpeggio);
    }

    // ─── Progression & Beat LED Logic ─────────────────────────────────────────────────

    private void UpdateProgModeSeg()
    {
        StyleSegButton(_progStrumBtn, !_progArpeggio);
        StyleSegButton(_progArpBtn, _progArpeggio);
    }

    private void AdjustProgBpm(int delta)
    {
        _progBpm = Math.Clamp(_progBpm + delta, 45, 190);
        _progBpmText.Text = $"{_progBpm} BPM";
        if (_progPlaying)
            _progBeatTimer.Interval = TimeSpan.FromMilliseconds(Math.Max(180, (int)Math.Round(60000.0 / _progBpm)));
    }

    private void RebuildProgressionQuickAddBar()
    {
        if (_progQuickAddWrap is null) return;
        _progQuickAddWrap.Children.Clear();

        _progQuickAddWrap.Children.Add(new TextBlock
        {
            Text = "快拼本调和弦：",
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(2, 0, 6, 0)
        });

        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        var diatonics = MusicTheoryCatalog.GetDiatonicChords(_fretboard.TonicPitch, _fretboard.Scale.IsMinorFamily, preferFlats);
        foreach (var d in diatonics)
        {
            var item = d;
            var chip = CreatePillButton($"+ {item.RomanNumeral} {item.TriadSymbol}", isPrimary: false);
            chip.FontSize = 11;
            chip.Padding = new Thickness(8, 2, 8, 2);
            chip.Margin = new Thickness(0, 2, 5, 2);
            chip.Click += (_, _) =>
            {
                _progressionSteps.Add(new ProgressionStep(item.TriadSymbol, item.RomanNumeral, 4));
                RebuildProgressionTimeline();
                ActivateProgressionStep(_progressionSteps.Count - 1, playSound: true);
            };
            _progQuickAddWrap.Children.Add(chip);
        }
    }

    private void ImportProgressionFromCurrentSong()
    {
        var song = _getCurrentSong?.Invoke();
        var extracted = MusicTheoryCatalog.ExtractSongProgression(song);
        if (extracted.Count == 0)
        {
            _setStatus?.Invoke("当前曲谱还没有标记和弦，可先在「编辑制谱」填入和弦，或点下方快拼按钮自由组合。");
            return;
        }
        StopProgressionPlayback();
        _progressionSteps = extracted;
        if (song is { Bpm: >= 45 and <= 190 })
        {
            _progBpm = song.Bpm;
            _progBpmText.Text = $"{_progBpm} BPM";
        }
        SyncWithCurrentSong(silent: true);
        RebuildProgressionTimeline();
        UpdateProgressionLivePanel(_progressionSteps.FirstOrDefault());
        _progSuggestionCard.Visibility = Visibility.Collapsed;
        _setStatus?.Invoke($"已从《{song!.Title}》导入 {extracted.Count} 个和弦进行。");
    }

    private void RebuildProgressionPresetPills()
    {
        if (_progPresetPillsWrap is null) return;
        _progPresetPillsWrap.Children.Clear();
        _progPresetPillsWrap.Children.Add(new TextBlock
        {
            Text = "经典套路：",
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(2, 0, 6, 0)
        });

        foreach (var preset in MusicTheoryCatalog.ProgressionPresets)
        {
            var p = preset;
            var shortTitle = p.Name.Contains('·') ? p.Name.Split('·')[1].Trim() : p.Name;
            var isSel = string.Equals(p.Id, _activePresetId, StringComparison.OrdinalIgnoreCase);
            var chip = CreatePillButton(shortTitle, isPrimary: false, toolTip: p.Name);
            chip.FontSize = 11;
            chip.Padding = new Thickness(9, 2.5, 9, 2.5);
            chip.Margin = new Thickness(0, 2, 5, 2);
            StyleTogglePill(chip, isSel);
            chip.Click += (_, _) => LoadProgressionPreset(p);
            _progPresetPillsWrap.Children.Add(chip);
        }
    }

    private void LoadProgressionPreset(ProgressionPreset preset)
    {
        StopProgressionPlayback();
        _activePresetId = preset.Id;
        _progressionSteps = preset.Steps.Select(s => s with { }).ToList();
        _progBpm = Math.Clamp(preset.Bpm, 45, 190);
        _progBpmText.Text = $"{_progBpm} BPM";
        if (ChordTranspose.ReadKey(preset.KeyName) is { } pk)
        {
            _fretboard.TonicPitch = pk.Pitch;
            _fretboard.Scale = MusicTheoryCatalog.GetScale(pk.Minor ? "natural_minor" : "major");
            SyncTopControlsFromFretboard();
            RebuildProgressionQuickAddBar();
            _fretboard.Refresh();
        }
        _progSuggestionCard.Visibility = Visibility.Collapsed;
        RebuildProgressionPresetPills();
        RebuildProgressionTimeline();
        UpdateProgressionLivePanel(_progressionSteps.FirstOrDefault());
    }

    private void RebuildProgressionTimeline()
    {
        _progTimelineWrap.Children.Clear();
        _progStepLeds.Clear();
        if (_progressionSteps.Count == 0)
        {
            _progTimelineWrap.Children.Add(new TextBlock
            {
                Text = "进行为空 — 点击上方「快拼本调和弦」或选择一个经典进行预设即可开始。",
                FontSize = 12,
                Foreground = AppDialogs.MutedBrush,
                Margin = new Thickness(4, 10, 4, 10)
            });
            return;
        }

        for (var i = 0; i < _progressionSteps.Count; i++)
        {
            var idx = i;
            var step = _progressionSteps[i];
            var isCurrent = idx == _progPlayIndex;

            var card = new Border
            {
                Background = isCurrent ? AppDialogs.AccentLightBrush : Brushes.White,
                BorderBrush = isCurrent ? AppDialogs.AccentBrush : CardBorder,
                BorderThickness = new Thickness(isCurrent ? 2.0 : 1),
                CornerRadius = new CornerRadius(11),
                Padding = new Thickness(12, 8, 12, 8),
                Margin = new Thickness(0, 2, 10, 8),
                MinWidth = 104,
                Cursor = Cursors.Hand
            };

            var st = new StackPanel();

            // Header row: Roman numeral + delete button
            var topRow = new DockPanel();
            var delBtn = new Button
            {
                Content = "×",
                Padding = new Thickness(3, 0, 3, 0),
                FontSize = 11,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Foreground = AppDialogs.MutedBrush,
                ToolTip = "移除此小节"
            };
            delBtn.Click += (_, e) =>
            {
                e.Handled = true;
                _progressionSteps.RemoveAt(idx);
                if (_progPlayIndex >= _progressionSteps.Count) _progPlayIndex = -1;
                RebuildProgressionTimeline();
            };
            DockPanel.SetDock(delBtn, Dock.Right);
            topRow.Children.Add(delBtn);

            var isSecondary = step.Roman.Contains('/');
            if (isSecondary)
            {
                topRow.Children.Add(new Border
                {
                    Background = AppDialogs.AccentLightBrush,
                    CornerRadius = new CornerRadius(4),
                    Padding = new Thickness(5, 1, 5, 1),
                    HorizontalAlignment = HorizontalAlignment.Left,
                    Child = new TextBlock
                    {
                        Text = step.Roman,
                        FontSize = 10,
                        FontWeight = FontWeights.SemiBold,
                        Foreground = AppDialogs.AccentBrush
                    }
                });
            }
            else
            {
                topRow.Children.Add(new TextBlock
                {
                    Text = step.Roman,
                    FontSize = 11,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = isCurrent ? AppDialogs.AccentHoverBrush : AppDialogs.MutedBrush
                });
            }
            st.Children.Add(topRow);

            // Big Chord Symbol
            st.Children.Add(new TextBlock
            {
                Text = step.ChordName,
                FontSize = 18,
                FontWeight = FontWeights.Bold,
                Foreground = isCurrent ? AppDialogs.AccentHoverBrush : AppDialogs.TitleBrush,
                Margin = new Thickness(0, 2, 0, 6)
            });

            // Bottom row: Animated Beat LEDs + clickable 2/4 beats toggle
            var botDock = new DockPanel();
            var beatToggle = new Button
            {
                Content = $"{step.Beats}拍",
                FontSize = 10,
                Padding = new Thickness(5, 1, 5, 1),
                Background = SoftSurface,
                BorderBrush = CardBorder,
                BorderThickness = new Thickness(1),
                Foreground = AppDialogs.MutedBrush,
                ToolTip = "点击切换 2 拍 / 4 拍"
            };
            beatToggle.Click += (_, e) =>
            {
                e.Handled = true;
                _progressionSteps[idx] = step with { Beats = step.Beats == 4 ? 2 : 4 };
                RebuildProgressionTimeline();
            };
            DockPanel.SetDock(beatToggle, Dock.Right);
            botDock.Children.Add(beatToggle);

            var leds = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            var stepLedList = new List<Border>(step.Beats);
            for (var b = 0; b < step.Beats; b++)
            {
                var lit = isCurrent && _progPlaying && b == _progCurrentBeat;
                var passed = isCurrent && _progPlaying && b < _progCurrentBeat;
                var led = new Border
                {
                    Width = lit ? 8 : 6,
                    Height = lit ? 8 : 6,
                    CornerRadius = new CornerRadius(4),
                    Background = lit ? AppDialogs.AccentBrush : (passed ? LedPassedBrush : LedIdleBrush),
                    Margin = new Thickness(0, 0, 4, 0),
                    VerticalAlignment = VerticalAlignment.Center
                };
                stepLedList.Add(led);
                leds.Children.Add(led);
            }
            _progStepLeds.Add(stepLedList);
            botDock.Children.Add(leds);
            st.Children.Add(botDock);

            card.Child = st;
            var ctxMenu = new ContextMenu();
            var reharmMenuItem = new MenuItem { Header = $"对此和弦做离调编配（{step.ChordName} · 临时首调 / 2–5–1）" };
            reharmMenuItem.Click += (_, _) => ShowReharmonizationCoach(explicitTargetIndex: idx);
            ctxMenu.Items.Add(reharmMenuItem);
            card.ContextMenu = ctxMenu;
            card.MouseLeftButtonDown += (_, _) =>
            {
                _progCurrentBeat = 0;
                ActivateProgressionStep(idx, playSound: true);
                if (_reharmPanelActive && _progSuggestionCard.Visibility == Visibility.Visible)
                    ShowReharmonizationCoach(explicitTargetIndex: idx);
            };
            _progTimelineWrap.Children.Add(card);
        }
    }

    private ChordShape? ResolveProgressionStepShape(int index, string chordName)
    {
        var isStandardZeroCapo = _fretboard.Capo == 0
            && string.Equals(_fretboard.Tuning.Id, "standard", StringComparison.OrdinalIgnoreCase);

        if (!isStandardZeroCapo)
        {
            return ChordVoicingEngine.DeriveCandidatesForTuning(chordName, _fretboard.Tuning, _fretboard.Capo, 1).FirstOrDefault()
                ?? ChordCatalog.ByName(chordName);
        }

        if (_progressionSteps.Count >= 2 && index >= 0 && index < _progressionSteps.Count)
        {
            var optimized = ChordVoicingOptimizer.OptimizeChordSequence(_progressionSteps.Select(s => s.ChordName).ToList());
            if (index < optimized.Count && optimized[index] is { } optShape)
                return optShape;
        }

        return ChordCatalog.ByName(chordName);
    }

    private void ActivateProgressionStep(int index, bool playSound)
    {
        if (index < 0 || index >= _progressionSteps.Count) return;
        _progPlayIndex = index;
        var step = _progressionSteps[index];
        var shape = ResolveProgressionStepShape(index, step.ChordName);

        _progActiveBanner.Text = $"正在高亮：{step.Roman}  {step.ChordName}  ·  红=根音（拍头稳）  金=和弦音（停住稳）  蓝=色彩音（加味道）";
        _fretboard.JamActiveChordName = step.ChordName;
        UpdateJamTargetVisual();
        _fretboard.HighlightedChord = _progJamColors ? null : shape;
        UpdateSummaryAndLegend();
        _fretboard.Refresh();
        RebuildProgressionTimeline();
        UpdateProgressionLivePanel(step, index);

        if (playSound && shape is not null)
        {
            var activePattern = GetSelectedProgGroovePattern();
            if (_progPlaying && activePattern is not null)
            {
                _audio.PlayGrooveBar(activePattern, step.ChordName, step.Beats, _fretboard.Tuning, _fretboard.Capo, _progBpm);
                _grooveTabSurface?.SetPlayhead(new TabPlayheadState(index, 0));
            }
            else
            {
                var notes = MusicTheoryCatalog.GetChordMidiNotes(shape, _fretboard.Tuning, _fretboard.Capo);
                _audio.PlayChord(notes, arpeggio: _progArpeggio);
            }
            if (!_progJamColors)
                _fretboard.FlashChordShape(shape, _progArpeggio);
        }
    }

    private void PopulateProgPatternBox()
    {
        if (_progPatternBox is null) return;
        _syncingProgPattern = true;
        try
        {
            _progPatternBox.Items.Clear();
            var list = _progArpeggio
                ? GroovePatternCatalog.Presets.Where(p => p.Category == GrooveCategory.Fingerstyle).ToList()
                : GroovePatternCatalog.Presets.Where(p => p.Category != GrooveCategory.Fingerstyle).ToList();

            foreach (var p in list)
                _progPatternBox.Items.Add(new ComboBoxItem { Content = p.Name, Tag = p.Id });

            _progPatternBox.Items.Add(new ComboBoxItem
            {
                Content = _progArpeggio ? "单次分解（长音）" : "单次扫弦（长音）",
                Tag = "__single__"
            });

            var targetId = _progArpeggio ? _lastFingerPatternId : _lastStrumPatternId;
            var matchedIdx = 0;
            for (var i = 0; i < _progPatternBox.Items.Count; i++)
            {
                if (_progPatternBox.Items[i] is ComboBoxItem { Tag: string id } &&
                    string.Equals(id, targetId, StringComparison.OrdinalIgnoreCase))
                {
                    matchedIdx = i;
                    break;
                }
            }
            _progPatternBox.SelectedIndex = matchedIdx;

            if (_progPatternBox.SelectedItem is ComboBoxItem { Tag: string selId } && selId != "__single__")
            {
                _selectedGrooveId = selId;
                if (_progSuggestionCard is { Visibility: Visibility.Visible } && _grooveTabSurface is not null)
                    ShowGrooveWorkshop();
            }
        }
        finally
        {
            _syncingProgPattern = false;
        }
    }

    private GroovePatternPreset? GetSelectedProgGroovePattern()
    {
        var id = _progArpeggio ? _lastFingerPatternId : _lastStrumPatternId;
        if (string.IsNullOrWhiteSpace(id) || id == "__single__")
            return null;
        return GroovePatternCatalog.GetById(id);
    }

    private void UpdateProgressionLivePanel(ProgressionStep? step, int stepIndex = -1)
    {
        if (_progLiveDiagram is null || _progLiveTargetPanel is null) return;
        _progLiveTargetPanel.Children.Clear();

        if (step is null)
        {
            _progLiveDiagram.Shape = null;
            _progLiveChordTitle.Text = "—";
            _progLiveChordTones.Text = "点选上方任意和弦小节查看实时指法与靶向音";
            return;
        }

        var shape = ResolveProgressionStepShape(stepIndex, step.ChordName);
        _progLiveDiagram.Shape = shape;
        _progLiveChordTitle.Text = $"{step.ChordName}  ({step.Roman})";

        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        var (roots, chordTones, colorTones) = MusicTheoryCatalog.GetJamTargetPitchClasses(
            step.ChordName,
            _fretboard.TonicPitch,
            _fretboard.Scale);

        var allTones = roots.Concat(chordTones).Select(pc => MusicTheoryCatalog.NoteName(pc, preferFlats)).Distinct();
        _progLiveChordTones.Text = $"和弦组成音：{string.Join(" · ", allTones)}";

        void AddTargetRow(string title, string hex, List<int> pcs)
        {
            if (pcs.Count == 0) return;
            var col = (Color)ColorConverter.ConvertFromString(hex);
            var row = new WrapPanel { Margin = new Thickness(0, 0, 0, 6), VerticalAlignment = VerticalAlignment.Center };
            var labelRow = new StackPanel { Orientation = Orientation.Horizontal, Width = 108, VerticalAlignment = VerticalAlignment.Center };
            labelRow.Children.Add(new Border
            {
                Width = 9,
                Height = 9,
                CornerRadius = new CornerRadius(5),
                Background = new SolidColorBrush(col),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 6, 0)
            });
            labelRow.Children.Add(new TextBlock
            {
                Text = title,
                FontSize = 11,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.BodyBrush,
                VerticalAlignment = VerticalAlignment.Center
            });
            row.Children.Add(labelRow);
            foreach (var pc in pcs)
            {
                var pitch = pc;
                var name = MusicTheoryCatalog.NoteName(pitch, preferFlats);
                var deg = MusicTheoryCatalog.GetDegreeLabel(pitch, _fretboard.TonicPitch);
                var pill = new Border
                {
                    Background = new SolidColorBrush(col),
                    CornerRadius = new CornerRadius(11),
                    Padding = new Thickness(9, 2.5, 9, 2.5),
                    Margin = new Thickness(0, 1, 6, 1),
                    Cursor = Cursors.Hand,
                    ToolTip = $"点击全指板闪烁所有 {name} 并发声",
                    Child = new TextBlock { Text = $"{name} ({deg}级)", FontSize = 11, FontWeight = FontWeights.Bold, Foreground = Brushes.White }
                };
                pill.MouseLeftButtonDown += (_, _) =>
                {
                    _audio.PlayNote(48 + pitch);
                    _fretboard.FlashPitchClass(pitch, 600);
                };
                row.Children.Add(pill);
            }
            _progLiveTargetPanel.Children.Add(row);
        }

        AddTargetRow("拍头最稳根音", "#DC2626", roots);
        AddTargetRow("停住好听和弦音", "#D97706", chordTones);
        AddTargetRow("高级感色彩音", "#2563EB", colorTones);
    }

    private void UpdateJamTargetVisual()
    {
        _fretboard.JamTargetColorMode = _progJamColors && !string.IsNullOrWhiteSpace(_fretboard.JamActiveChordName);
        _fretboard.Refresh();
    }

    private void UpdateProgressionBeatLedsInPlace()
    {
        if (_progStepLeds.Count != _progressionSteps.Count)
        {
            RebuildProgressionTimeline();
            return;
        }
        for (var i = 0; i < _progStepLeds.Count; i++)
        {
            var isCurrent = i == _progPlayIndex;
            var leds = _progStepLeds[i];
            for (var b = 0; b < leds.Count; b++)
            {
                var lit = isCurrent && _progPlaying && b == _progCurrentBeat;
                var passed = isCurrent && _progPlaying && b < _progCurrentBeat;
                leds[b].Width = lit ? 8 : 6;
                leds[b].Height = lit ? 8 : 6;
                leds[b].Background = lit ? AppDialogs.AccentBrush : (passed ? LedPassedBrush : LedIdleBrush);
            }
        }
    }

    private void ToggleProgressionPlayback()
    {
        if (_progPlaying)
        {
            StopProgressionPlayback();
            return;
        }
        if (_progressionSteps.Count == 0) return;

        StopGroovePreviewPlayback();
        StopReharmPreviewPlayback();
        _progPlaying = true;
        _progPlayIndex = 0;
        _progCurrentBeat = 0;
        _progPlayBtn.Content = "■ 停止播放";
        ActivateProgressionStep(0, playSound: true);
        _progBeatTimer.Interval = TimeSpan.FromMilliseconds(Math.Max(180, (int)Math.Round(60000.0 / _progBpm)));
        _progBeatTimer.Start();
    }

    private void OnProgressionBeatTick(object? sender, EventArgs e)
    {
        if (!_progPlaying || _progressionSteps.Count == 0)
        {
            StopProgressionPlayback();
            return;
        }

        _progCurrentBeat++;
        var currentStep = _progressionSteps[Math.Clamp(_progPlayIndex, 0, _progressionSteps.Count - 1)];
        if (_progCurrentBeat < currentStep.Beats)
        {
            UpdateProgressionBeatLedsInPlace();
            if (_grooveTabSurface is not null && GetSelectedProgGroovePattern() is { } pat)
            {
                var colsPerBeat = pat.ColumnsPerBar >= 16 ? 4 : 2;
                _grooveTabSurface.SetPlayhead(new TabPlayheadState(_progPlayIndex, Math.Min(pat.ColumnsPerBar - 1, _progCurrentBeat * colsPerBeat)));
            }
            return;
        }

        _progCurrentBeat = 0;
        var nextIdx = _progPlayIndex + 1;
        if (nextIdx >= _progressionSteps.Count)
        {
            if (_progLoop)
                nextIdx = 0;
            else
            {
                StopProgressionPlayback();
                return;
            }
        }
        ActivateProgressionStep(nextIdx, playSound: true);
    }

    private void StopProgressionPlayback()
    {
        _progPlaying = false;
        _progCurrentBeat = 0;
        _progBeatTimer.Stop();
        if (_progPlayBtn is not null) _progPlayBtn.Content = "▶ 播放进行";
        _fretboard.JamTargetColorMode = false;
        _fretboard.JamActiveChordName = null;
        UpdateSummaryAndLegend();
        _fretboard.Refresh();
        if (_progTimelineWrap is not null && _progressionSteps.Count > 0)
            RebuildProgressionTimeline();
    }

    private void ShowProgressionSuggestions(bool isRicher)
    {
        _reharmPanelActive = false;
        StopReharmPreviewPlayback();
        var rawChords = _progressionSteps.Select(s => s.ChordName).ToList();
        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        var suggestions = isRicher
            ? MusicTheoryCatalog.SuggestRicherProgressions(rawChords, _fretboard.TonicPitch, _fretboard.Scale.IsMinorFamily)
            : MusicTheoryCatalog.SuggestSmootherProgressions(rawChords, preferFlats);

        _progSuggestionList.Children.Clear();
        var hdr = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var closeBtn = CreatePillButton("收起", isPrimary: false);
        closeBtn.Padding = new Thickness(8, 2, 8, 2);
        closeBtn.Click += (_, _) => _progSuggestionCard.Visibility = Visibility.Collapsed;
        DockPanel.SetDock(closeBtn, Dock.Right);
        hdr.Children.Add(closeBtn);
        hdr.Children.Add(new TextBlock
        {
            Text = isRicher ? "编曲教练 · 色彩升级方案" : "编曲教练 · 转位低音顺滑连接方案",
            FontSize = 13,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.AccentHoverBrush,
            VerticalAlignment = VerticalAlignment.Center
        });
        _progSuggestionList.Children.Add(hdr);

        foreach (var sug in suggestions)
        {
            var item = sug;
            var row = new Border
            {
                Background = Brushes.White,
                BorderBrush = CardBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(12, 8, 12, 8),
                Margin = new Thickness(0, 0, 0, 6)
            };
            var dock = new DockPanel();
            var btns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            var applyBtn = CreatePillButton("✓ 应用并试听", isPrimary: true);
            applyBtn.Click += (_, _) =>
            {
                var keyStr = MusicTheoryCatalog.NoteName(_fretboard.TonicPitch, preferFlats) + (_fretboard.Scale.IsMinorFamily ? "m" : "");
                _progressionSteps = item.Chords.Select(c => new ProgressionStep(c, ChordTranspose.ToDegree(c, keyStr), 4)).ToList();
                RebuildProgressionTimeline();
                _progSuggestionCard.Visibility = Visibility.Collapsed;
                ActivateProgressionStep(0, playSound: true);
                _setStatus?.Invoke($"已应用「{item.Label}」：{string.Join(" → ", item.Chords)}");
            };
            btns.Children.Add(applyBtn);
            DockPanel.SetDock(btns, Dock.Right);
            dock.Children.Add(btns);

            var info = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };
            info.Children.Add(new TextBlock { Text = $"{item.Label}   {string.Join("  →  ", item.Chords)}", FontSize = 13, FontWeight = FontWeights.Bold, Foreground = AppDialogs.TitleBrush });
            info.Children.Add(new TextBlock { Text = item.Reason, FontSize = 11.5, Foreground = AppDialogs.MutedBrush, Margin = new Thickness(0, 3, 0, 0), TextWrapping = TextWrapping.Wrap });
            dock.Children.Add(info);

            row.Child = dock;
            _progSuggestionList.Children.Add(row);
        }

        _progSuggestionCard.Visibility = Visibility.Visible;
    }

    private void ShowReharmonizationCoach(
        int? explicitTargetIndex = null,
        int? overrideTempTonic = null,
        bool? overrideTempMinor = null)
    {
        if (_progressionSteps.Count == 0)
        {
            _setStatus?.Invoke("请先在上方拼入或选择一个和弦进行，再打开「离调编配」。");
            return;
        }

        StopReharmPreviewPlayback();
        _reharmPanelActive = true;

        var targetIdx = explicitTargetIndex ?? (_progPlayIndex >= 0 && _progPlayIndex < _progressionSteps.Count ? _progPlayIndex : 0);
        targetIdx = Math.Clamp(targetIdx, 0, _progressionSteps.Count - 1);
        _reharmTargetIndex = targetIdx;

        int tempTonic;
        bool tempMinor;
        if (overrideTempTonic.HasValue && overrideTempMinor.HasValue)
        {
            tempTonic = ((overrideTempTonic.Value % 12) + 12) % 12;
            tempMinor = overrideTempMinor.Value;
        }
        else
        {
            var resolved = MusicTheoryCatalog.ResolveDefaultTemporaryKey(
                _progressionSteps, targetIdx, _fretboard.TonicPitch, _fretboard.Scale.IsMinorFamily);
            tempTonic = resolved.TempTonicPitch;
            tempMinor = resolved.TempIsMinor;
        }
        _reharmTempTonicPitch = tempTonic;
        _reharmTempIsMinor = tempMinor;

        var curStep = _progressionSteps[targetIdx];
        var nextIdx = _progressionSteps.Count >= 2 ? (targetIdx + 1) % _progressionSteps.Count : -1;
        var nextChordLabel = nextIdx >= 0 ? _progressionSteps[nextIdx].ChordName : "";

        _progSuggestionList.Children.Clear();

        // ── Header Row ──
        var hdr = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
        var hdrRight = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        if (_progReharmBackup is { Count: > 0 })
        {
            var restoreBtn = CreatePillButton("↩ 还原原走向", isPrimary: false, toolTip: "一键恢复离调编配之前的原始和弦走向");
            restoreBtn.Padding = new Thickness(9, 2.5, 9, 2.5);
            restoreBtn.FontSize = 11.2;
            restoreBtn.Margin = new Thickness(0, 0, 6, 0);
            restoreBtn.Click += (_, _) =>
            {
                StopReharmPreviewPlayback();
                _progressionSteps = _progReharmBackup.Select(s => s with { }).ToList();
                _progReharmBackup = null;
                RebuildProgressionTimeline();
                ActivateProgressionStep(Math.Clamp(_reharmTargetIndex, 0, _progressionSteps.Count - 1), playSound: true);
                ShowReharmonizationCoach(explicitTargetIndex: Math.Clamp(_reharmTargetIndex, 0, _progressionSteps.Count - 1));
                _setStatus?.Invoke("已还原为编配前的原始和弦走向。");
            };
            hdrRight.Children.Add(restoreBtn);
        }
        var closeBtn = CreatePillButton("收起", isPrimary: false);
        closeBtn.Padding = new Thickness(8, 2.5, 8, 2.5);
        closeBtn.FontSize = 11.2;
        closeBtn.Click += (_, _) =>
        {
            StopReharmPreviewPlayback();
            _reharmPanelActive = false;
            _progSuggestionCard.Visibility = Visibility.Collapsed;
        };
        hdrRight.Children.Add(closeBtn);
        DockPanel.SetDock(hdrRight, Dock.Right);
        hdr.Children.Add(hdrRight);

        var titleStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        titleStack.Children.Add(new TextBlock
        {
            Text = "离调编配教练 · 临时首调重配方案（不破坏原走向，可先试听对比）",
            FontSize = 13,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush
        });
        titleStack.Children.Add(new TextBlock
        {
            Text = "选择要重配的小节与临时首调，自动生成离调 2–5–1、副属七、三全音代理、经过减七与后门进行；点击「试听衔接」可连同后继目标和弦一起听效果。",
            FontSize = 11.2,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 2, 0, 0)
        });
        hdr.Children.Add(titleStack);
        _progSuggestionList.Children.Add(hdr);

        // ── Target Chord + Temporary Key Control Strip ──
        var ctrlBar = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 7, 10, 7),
            Margin = new Thickness(0, 0, 0, 10)
        };
        var ctrlWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };

        ctrlWrap.Children.Add(MakeDockLabel("目标位置"));
        var targetBox = new ComboBox { Width = 176, Height = 26, Margin = new Thickness(0, 2, 12, 2) };
        for (var i = 0; i < _progressionSteps.Count; i++)
        {
            var st = _progressionSteps[i];
            var nxt = _progressionSteps.Count >= 2 ? $" → {_progressionSteps[(i + 1) % _progressionSteps.Count].ChordName}" : "";
            targetBox.Items.Add(new ComboBoxItem { Content = $"第 {i + 1} 节 {st.ChordName} ({st.Beats}拍){nxt}", Tag = i });
        }
        targetBox.SelectedIndex = targetIdx;
        targetBox.SelectionChanged += (_, _) =>
        {
            if (targetBox.SelectedItem is ComboBoxItem { Tag: int newIdx } && newIdx != _reharmTargetIndex)
            {
                ActivateProgressionStep(newIdx, playSound: false);
                ShowReharmonizationCoach(explicitTargetIndex: newIdx);
            }
        };
        ctrlWrap.Children.Add(targetBox);

        ctrlWrap.Children.Add(MakeDockLabel("临时首调"));
        var tempKeyBox = new ComboBox { Width = 62, Height = 26, Margin = new Thickness(0, 2, 6, 2) };
        for (var pc = 0; pc < 12; pc++)
            tempKeyBox.Items.Add(new ComboBoxItem { Content = MusicTheoryCatalog.TonicLabels[pc], Tag = pc });
        tempKeyBox.SelectedIndex = tempTonic;
        tempKeyBox.SelectionChanged += (_, _) =>
        {
            if (tempKeyBox.SelectedItem is ComboBoxItem { Tag: int newPc } && newPc != _reharmTempTonicPitch)
                ShowReharmonizationCoach(_reharmTargetIndex, newPc, _reharmTempIsMinor);
        };
        ctrlWrap.Children.Add(tempKeyBox);

        var modeSeg = CreateSegmentedContainer();
        modeSeg.Margin = new Thickness(0, 2, 10, 2);
        var modeStack = (StackPanel)modeSeg.Child;
        var majBtn = CreateSegButton("大调");
        var minBtn = CreateSegButton("小调");
        StyleSegButton(majBtn, !tempMinor);
        StyleSegButton(minBtn, tempMinor);
        majBtn.Click += (_, _) => ShowReharmonizationCoach(_reharmTargetIndex, _reharmTempTonicPitch, false);
        minBtn.Click += (_, _) => ShowReharmonizationCoach(_reharmTargetIndex, _reharmTempTonicPitch, true);
        modeStack.Children.Add(majBtn);
        modeStack.Children.Add(minBtn);
        ctrlWrap.Children.Add(modeSeg);

        if (!string.IsNullOrEmpty(nextChordLabel))
        {
            var autoBtn = CreatePillButton($"锁定后继 {nextChordLabel}", isPrimary: false, toolTip: "自动以紧跟在后面的目标和弦作为临时首调");
            autoBtn.FontSize = 11;
            autoBtn.Padding = new Thickness(9, 3, 9, 3);
            autoBtn.Margin = new Thickness(0, 2, 0, 2);
            autoBtn.Click += (_, _) => ShowReharmonizationCoach(explicitTargetIndex: _reharmTargetIndex);
            ctrlWrap.Children.Add(autoBtn);
        }

        ctrlBar.Child = ctrlWrap;
        _progSuggestionList.Children.Add(ctrlBar);

        // ── Generate & Render Reharmonization Option Cards ──
        var options = MusicTheoryCatalog.SuggestChordReharmonizations(
            _progressionSteps,
            targetIdx,
            _fretboard.TonicPitch,
            _fretboard.Scale.IsMinorFamily,
            tempTonic,
            tempMinor);

        foreach (var opt in options)
        {
            _progSuggestionList.Children.Add(BuildReharmOptionCard(opt, nextIdx));
        }

        // ── Bottom Custom Manual Reharm Bar ──
        var customCard = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(0, 4, 0, 0)
        };
        var customDock = new DockPanel();
        var customRight = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

        var customBox = new TextBox
        {
            Width = 220,
            Height = 28,
            FontSize = 12,
            Padding = new Thickness(8, 4, 8, 4),
            VerticalContentAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 8, 0),
            ToolTip = "输入 1~4 个和弦（用逗号或空格分隔，例如 Gm7, C7 或 Gm9, Gb7），自动平分当前小节拍数"
        };

        var customPreviewBtn = CreatePillButton("▶ 试听衔接", isPrimary: false);
        customPreviewBtn.FontSize = 11.2;
        customPreviewBtn.Margin = new Thickness(0, 0, 6, 0);
        customPreviewBtn.Click += (_, _) =>
        {
            var custom = MusicTheoryCatalog.BuildCustomChordReharm(
                _progressionSteps, _reharmTargetIndex, customBox.Text,
                _fretboard.TonicPitch, _fretboard.Scale.IsMinorFamily, _reharmTempTonicPitch, _reharmTempIsMinor);
            if (custom is null)
            {
                _setStatus?.Invoke("请输入有效的和弦名（如 Gm7, C7 或 Dm7b5, G7）。");
                return;
            }
            StartReharmPreview(custom, nextIdx);
        };

        var customApplyBtn = CreatePillButton("✓ 应用自定义", isPrimary: true);
        customApplyBtn.FontSize = 11.2;
        customApplyBtn.Click += (_, _) =>
        {
            var custom = MusicTheoryCatalog.BuildCustomChordReharm(
                _progressionSteps, _reharmTargetIndex, customBox.Text,
                _fretboard.TonicPitch, _fretboard.Scale.IsMinorFamily, _reharmTempTonicPitch, _reharmTempIsMinor);
            if (custom is null)
            {
                _setStatus?.Invoke("请输入有效的和弦名（如 Gm7, C7 或 Dm7b5, G7）。");
                return;
            }
            ApplyReharmOption(custom);
        };

        customRight.Children.Add(customBox);
        customRight.Children.Add(customPreviewBtn);
        customRight.Children.Add(customApplyBtn);
        DockPanel.SetDock(customRight, Dock.Right);
        customDock.Children.Add(customRight);

        var customLabelStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 12, 0) };
        customLabelStack.Children.Add(new TextBlock
        {
            Text = $"自定义替换第 {targetIdx + 1} 节 [{curStep.ChordName}]",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush
        });
        customLabelStack.Children.Add(new TextBlock
        {
            Text = "手写拆拍走向，例如输入 Gm7, C7 或 Gm7, Gb7（支持空格/逗号分隔）",
            FontSize = 11,
            Foreground = AppDialogs.MutedBrush
        });
        customDock.Children.Add(customLabelStack);
        customCard.Child = customDock;
        _progSuggestionList.Children.Add(customCard);

        _progSuggestionCard.Visibility = Visibility.Visible;
    }

    private Border BuildReharmOptionCard(ChordReharmSuggestion opt, int nextIdx)
    {
        var item = opt;
        var row = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(12, 9, 12, 9),
            Margin = new Thickness(0, 0, 0, 6)
        };
        var dock = new DockPanel();

        var btns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        var previewBtn = CreatePillButton("▶ 试听衔接", isPrimary: false, toolTip: "不修改原走向，直接试听此离调重配与后继目标和弦的衔接效果");
        previewBtn.FontSize = 11.2;
        previewBtn.Margin = new Thickness(0, 0, 6, 0);
        previewBtn.Click += (_, _) => StartReharmPreview(item, nextIdx);

        var applyBtn = CreatePillButton("✓ 应用到走向", isPrimary: true, toolTip: "应用到上方和弦走向（自动保存原走向快照，随时可点「还原原走向」）");
        applyBtn.FontSize = 11.2;
        applyBtn.Click += (_, _) => ApplyReharmOption(item);

        btns.Children.Add(previewBtn);
        btns.Children.Add(applyBtn);
        DockPanel.SetDock(btns, Dock.Right);
        dock.Children.Add(btns);

        var info = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };

        // Row 1: Title + Formula Pill
        var titleWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 0, 5) };
        titleWrap.Children.Add(new TextBlock
        {
            Text = item.Label,
            FontSize = 12.5,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 8, 0)
        });
        titleWrap.Children.Add(new Border
        {
            Background = AppDialogs.AccentLightBrush,
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(6, 1.5, 6, 1.5),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock
            {
                Text = item.FormulaBadge,
                FontSize = 10.5,
                FontFamily = new FontFamily("Consolas, Segoe UI"),
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.AccentBrush
            }
        });
        info.Children.Add(titleWrap);

        // Row 2: Full progression preview with the replaced chords highlighted in Pine!
        var chainWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 0, 4) };
        var repStart = item.TargetIndex;
        var repEnd = item.TargetIndex + item.ReplacementSteps.Count - 1;
        for (var i = 0; i < item.FullSteps.Count; i++)
        {
            if (i > 0)
            {
                chainWrap.Children.Add(new TextBlock
                {
                    Text = "→",
                    FontSize = 11,
                    Foreground = AppDialogs.FaintBrush,
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(4, 0, 4, 0)
                });
            }
            var st = item.FullSteps[i];
            var isNew = i >= repStart && i <= repEnd;
            if (isNew)
            {
                chainWrap.Children.Add(new Border
                {
                    Background = AppDialogs.AccentLightBrush,
                    BorderBrush = AppDialogs.AccentBrush,
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(5),
                    Padding = new Thickness(6, 1.5, 6, 1.5),
                    Child = new TextBlock
                    {
                        Text = $"{st.ChordName} ({st.Beats}拍)",
                        FontSize = 11.5,
                        FontWeight = FontWeights.Bold,
                        Foreground = AppDialogs.AccentHoverBrush
                    }
                });
            }
            else
            {
                chainWrap.Children.Add(new TextBlock
                {
                    Text = st.ChordName,
                    FontSize = 11.8,
                    FontWeight = i == repEnd + 1 ? FontWeights.SemiBold : FontWeights.Normal,
                    Foreground = i == repEnd + 1 ? AppDialogs.TitleBrush : AppDialogs.MutedBrush,
                    VerticalAlignment = VerticalAlignment.Center
                });
            }
        }
        info.Children.Add(chainWrap);

        // Row 3: Music-theory explanation
        info.Children.Add(new TextBlock
        {
            Text = item.Reason,
            FontSize = 11.2,
            Foreground = AppDialogs.MutedBrush,
            TextWrapping = TextWrapping.Wrap
        });

        dock.Children.Add(info);
        row.Child = dock;
        return row;
    }

    private void StartReharmPreview(ChordReharmSuggestion item, int nextIdx)
    {
        StopProgressionPlayback();
        StopGroovePreviewPlayback();
        StopReharmPreviewPlayback();

        // Build short audition chain: [Replacement chords] + [Following resolution chord]
        var seq = new List<ProgressionStep>(item.ReplacementSteps);
        if (nextIdx >= 0 && nextIdx < _progressionSteps.Count)
        {
            var resChord = _progressionSteps[nextIdx];
            seq.Add(resChord with { Beats = Math.Min(4, Math.Max(2, resChord.Beats)) });
        }
        if (seq.Count == 0) return;

        _reharmPreviewQueue = seq;
        _reharmPreviewIdx = 0;
        _setStatus?.Invoke($"试听离调衔接：{string.Join(" → ", seq.Select(s => $"{s.ChordName}({s.Beats}拍)"))}（未改动上方原走向）");
        TriggerNextReharmPreviewStep();
    }

    private void TriggerNextReharmPreviewStep()
    {
        if (_reharmPreviewIdx >= _reharmPreviewQueue.Count)
        {
            StopReharmPreviewPlayback();
            return;
        }

        var step = _reharmPreviewQueue[_reharmPreviewIdx++];
        var shape = ChordCatalog.ByName(step.ChordName)
            ?? ChordVoicingEngine.DeriveCandidatesForTuning(step.ChordName, _fretboard.Tuning, capo: 0, maxResults: 1).FirstOrDefault();

        _fretboard.JamActiveChordName = step.ChordName;
        UpdateJamTargetVisual();
        if (shape is not null)
        {
            if (!_progJamColors) _fretboard.HighlightedChord = shape;
            var activePattern = GetSelectedProgGroovePattern();
            if (activePattern is not null)
                _audio.PlayGrooveBar(activePattern, step.ChordName, step.Beats, _fretboard.Tuning, _fretboard.Capo, _progBpm);
            else
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(shape, _fretboard.Tuning, _fretboard.Capo), arpeggio: _progArpeggio);
        }
        _fretboard.Refresh();

        var stepMs = Math.Clamp((int)Math.Round(step.Beats * (60000.0 / Math.Clamp(_progBpm, 50, 190))), 380, 4200);
        _reharmPreviewTimer.Interval = TimeSpan.FromMilliseconds(stepMs);
        _reharmPreviewTimer.Start();
    }

    private void OnReharmPreviewTick(object? sender, EventArgs e)
    {
        _reharmPreviewTimer.Stop();
        TriggerNextReharmPreviewStep();
    }

    private void StopReharmPreviewPlayback()
    {
        _reharmPreviewTimer.Stop();
        _reharmPreviewQueue.Clear();
        _reharmPreviewIdx = 0;
    }

    private void ApplyReharmOption(ChordReharmSuggestion item)
    {
        StopReharmPreviewPlayback();
        _progReharmBackup ??= _progressionSteps.Select(s => s with { }).ToList();
        _progressionSteps = item.FullSteps.Select(s => s with { }).ToList();
        RebuildProgressionTimeline();
        ActivateProgressionStep(Math.Clamp(item.TargetIndex, 0, _progressionSteps.Count - 1), playSound: true);
        ShowReharmonizationCoach(explicitTargetIndex: Math.Clamp(item.TargetIndex, 0, _progressionSteps.Count - 1));
        _setStatus?.Invoke($"已应用「{item.Label}」：{string.Join(" → ", item.ReplacementSteps.Select(s => $"{s.ChordName}({s.Beats}拍)"))}（随时可点「还原原走向」恢复）");
    }

    private void ShowVoiceLeadingCoach()
    {
        _reharmPanelActive = false;
        StopReharmPreviewPlayback();
        var rawChords = _progressionSteps.Select(s => s.ChordName).ToList();
        _progSuggestionList.Children.Clear();

        var hdr = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var closeBtn = CreatePillButton("收起", isPrimary: false);
        closeBtn.Padding = new Thickness(8, 2, 8, 2);
        closeBtn.Click += (_, _) => _progSuggestionCard.Visibility = Visibility.Collapsed;
        DockPanel.SetDock(closeBtn, Dock.Right);
        hdr.Children.Add(closeBtn);
        hdr.Children.Add(new TextBlock
        {
            Text = "同把位最小位移连接（Voice Leading）· 告别全指板大跳换和弦",
            FontSize = 13,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.AccentHoverBrush,
            VerticalAlignment = VerticalAlignment.Center
        });
        _progSuggestionList.Children.Add(hdr);

        if (rawChords.Count == 0)
        {
            _progSuggestionList.Children.Add(new TextBlock
            {
                Text = "当前进行为空，请先选择预设或添加几个和弦小节。",
                FontSize = 12,
                Foreground = AppDialogs.MutedBrush
            });
            _progSuggestionCard.Visibility = Visibility.Visible;
            return;
        }

        var steps = MusicTheoryCatalog.ComputeVoiceLedProgression(
            rawChords,
            _fretboard.Tuning,
            _fretboard.Capo,
            _voiceLeadAnchorFret,
            _voiceLeadLens);

        // Lens & Anchor Zone selector strip + Play Sequence button
        var ctrlWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8), VerticalAlignment = VerticalAlignment.Center };
        (VoicingLensKind Lens, string Label)[] lenses =
        [
            (VoicingLensKind.Triads234, "2-3-4弦三和弦"),
            (VoicingLensKind.Triads123, "1-2-3弦三和弦"),
            (VoicingLensKind.Triads345, "3-4-5弦三和弦"),
            (VoicingLensKind.ShellVoicings, "R-3-7 壳和弦")
        ];
        foreach (var (ln, lb) in lenses)
        {
            var targetLn = ln;
            var pill = CreatePillButton(lb, isPrimary: false);
            pill.FontSize = 11;
            pill.Padding = new Thickness(8, 2, 8, 2);
            pill.Margin = new Thickness(0, 2, 5, 2);
            StyleTogglePill(pill, _voiceLeadLens == targetLn);
            pill.Click += (_, _) =>
            {
                _voiceLeadLens = targetLn;
                ShowVoiceLeadingCoach();
            };
            ctrlWrap.Children.Add(pill);
        }

        (int Fret, string ZoneLabel)[] zones = [(2, "低把位 ~2品"), (5, "黄金区 ~5品"), (8, "高把位 ~8品")];
        foreach (var (fr, zlb) in zones)
        {
            var targetFr = fr;
            var zPill = CreatePillButton(zlb, isPrimary: false);
            zPill.FontSize = 11;
            zPill.Padding = new Thickness(8, 2, 8, 2);
            zPill.Margin = new Thickness(4, 2, 2, 2);
            StyleTogglePill(zPill, _voiceLeadAnchorFret == targetFr);
            zPill.Click += (_, _) =>
            {
                _voiceLeadAnchorFret = targetFr;
                ShowVoiceLeadingCoach();
            };
            ctrlWrap.Children.Add(zPill);
        }

        if (steps.Count > 0)
        {
            var playFirstBtn = CreatePillButton("▶ 试听首把位", isPrimary: true);
            playFirstBtn.FontSize = 11;
            playFirstBtn.Padding = new Thickness(9, 2.5, 9, 2.5);
            playFirstBtn.Margin = new Thickness(8, 2, 0, 2);
            playFirstBtn.Click += (_, _) =>
            {
                var first = steps[0].Voicing.Shape;
                _fretboard.JamTargetColorMode = false;
                _fretboard.HighlightedChord = first;
                UpdateSummaryAndLegend();
                _fretboard.Refresh();
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(first, _fretboard.Tuning, _fretboard.Capo), _progArpeggio);
                _fretboard.FlashChordShape(first, _progArpeggio);
            };
            ctrlWrap.Children.Add(playFirstBtn);
        }

        _progSuggestionList.Children.Add(ctrlWrap);

        var cardsWrap = new WrapPanel();
        for (var i = 0; i < steps.Count; i++)
        {
            var step = steps[i];
            var card = new Border
            {
                Width = 114,
                Background = Brushes.White,
                BorderBrush = CardBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(6, 6, 6, 6),
                Margin = new Thickness(0, 0, 8, 6),
                Cursor = Cursors.Hand,
                ToolTip = $"点击在指板高亮并试听 {step.ChordName}（{step.Voicing.Shape.Label}）"
            };
            var st = new StackPanel();
            var topDock = new DockPanel { Margin = new Thickness(0, 0, 0, 3) };
            var shiftTxt = new TextBlock
            {
                Text = i == 0 ? step.Voicing.PositionHint : $"Δ{step.FretShiftFromPrev:0.#}品",
                FontSize = 9.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = step.FretShiftFromPrev <= 1.5 ? AppDialogs.AccentHoverBrush : AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Center
            };
            DockPanel.SetDock(shiftTxt, Dock.Right);
            topDock.Children.Add(shiftTxt);
            topDock.Children.Add(new TextBlock
            {
                Text = step.ChordName,
                FontSize = 13,
                FontWeight = FontWeights.Bold,
                Foreground = AppDialogs.TitleBrush
            });
            st.Children.Add(topDock);

            st.Children.Add(new TextBlock
            {
                Text = step.Voicing.BadgeText,
                FontSize = 10,
                Foreground = AppDialogs.AccentHoverBrush,
                Margin = new Thickness(0, 0, 0, 2)
            });

            var mini = new ChordDiagramView
            {
                Width = 86,
                Height = 96,
                HorizontalAlignment = HorizontalAlignment.Center,
                Shape = step.Voicing.Shape,
                IsHitTestVisible = false
            };
            st.Children.Add(mini);
            card.Child = st;

            card.MouseLeftButtonDown += (_, _) =>
            {
                var sh = step.Voicing.Shape;
                _fretboard.JamTargetColorMode = false;
                _fretboard.HighlightedChord = sh;
                UpdateSummaryAndLegend();
                _fretboard.Refresh();
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(sh, _fretboard.Tuning, _fretboard.Capo), _progArpeggio);
                _fretboard.FlashChordShape(sh, _progArpeggio);
                _setStatus?.Invoke($"同把位声部连接：{step.ChordName} · {sh.Label}");
            };
            cardsWrap.Children.Add(card);
        }
        _progSuggestionList.Children.Add(cardsWrap);
        _progSuggestionCard.Visibility = Visibility.Visible;
    }

    private void ShowGrooveWorkshop()
    {
        _reharmPanelActive = false;
        StopProgressionPlayback();
        StopGroovePreviewPlayback();
        StopReharmPreviewPlayback();
        _progSuggestionList.Children.Clear();

        var hdr = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var closeBtn = CreatePillButton("收起", isPrimary: false);
        closeBtn.Padding = new Thickness(8, 2, 8, 2);
        closeBtn.Click += (_, _) =>
        {
            StopGroovePreviewPlayback();
            _progSuggestionCard.Visibility = Visibility.Collapsed;
        };
        DockPanel.SetDock(closeBtn, Dock.Right);
        hdr.Children.Add(closeBtn);
        hdr.Children.Add(new TextBlock
        {
            Text = "右手伴奏律动工坊 · 将当前和弦走向自动编配为指弹分解 / 扫弦打板六线谱",
            FontSize = 13,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.AccentHoverBrush,
            VerticalAlignment = VerticalAlignment.Center
        });
        _progSuggestionList.Children.Add(hdr);

        // Category Filter Row
        var catWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 6), VerticalAlignment = VerticalAlignment.Center };
        (GrooveCategory? Cat, string Label)[] cats =
        [
            (null, "全部 16 套织体"),
            (GrooveCategory.Fingerstyle, "分解指弹 (6)"),
            (GrooveCategory.Strumming, "扫弦与打板 (6)"),
            (GrooveCategory.GrooveAndBossa, "R&B / Bossa 切分 (4)")
        ];
        foreach (var (cat, lb) in cats)
        {
            var targetCat = cat;
            var btn = CreatePillButton(lb, isPrimary: false);
            btn.FontSize = 11;
            btn.Padding = new Thickness(9, 2.5, 9, 2.5);
            btn.Margin = new Thickness(0, 2, 5, 2);
            StyleTogglePill(btn, _grooveCategoryFilter == targetCat);
            btn.Click += (_, _) =>
            {
                _grooveCategoryFilter = targetCat;
                ShowGrooveWorkshop();
            };
            catWrap.Children.Add(btn);
        }
        _progSuggestionList.Children.Add(catWrap);

        // Preset Pills Row
        var presetsWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        var filtered = GroovePatternCatalog.Presets
            .Where(p => _grooveCategoryFilter is null || p.Category == _grooveCategoryFilter)
            .ToList();
        if (!filtered.Any(p => p.Id == _selectedGrooveId) && filtered.Count > 0)
            _selectedGrooveId = filtered[0].Id;

        foreach (var preset in filtered)
        {
            var p = preset;
            var chip = CreatePillButton(p.Name, isPrimary: false, toolTip: $"{p.FormulaBadge}\n{p.CoachingTip}");
            chip.FontSize = 11;
            chip.Padding = new Thickness(9, 3, 9, 3);
            chip.Margin = new Thickness(0, 2, 5, 4);
            StyleTogglePill(chip, string.Equals(p.Id, _selectedGrooveId, StringComparison.OrdinalIgnoreCase));
            chip.Click += (_, _) =>
            {
                _selectedGrooveId = p.Id;
                _progArpeggio = p.Category == GrooveCategory.Fingerstyle;
                if (_progArpeggio) _lastFingerPatternId = p.Id;
                else _lastStrumPatternId = p.Id;
                UpdateProgModeSeg();
                PopulateProgPatternBox();
                ShowGrooveWorkshop();
            };
            presetsWrap.Children.Add(chip);
        }
        _progSuggestionList.Children.Add(presetsWrap);

        var activePreset = GroovePatternCatalog.GetById(_selectedGrooveId);
        var generatedSec = GroovePatternCatalog.GenerateTabSection(
            activePreset,
            _progressionSteps,
            _fretboard.Tuning,
            _fretboard.Capo,
            TabSectionKind.Intro);

        // Formula + Audition + 1-Click Insert Bar
        var actionBar = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
        var rightBtns = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };

        _groovePlayBtn = CreatePillButton("▶ 试听律动伴奏", isPrimary: true);
        _groovePlayBtn.Margin = new Thickness(0, 2, 6, 2);
        _groovePlayBtn.Click += (_, _) => ToggleGroovePreviewPlayback(generatedSec, activePreset);
        rightBtns.Children.Add(_groovePlayBtn);

        (TabSectionKind Kind, string BtnLabel)[] targets =
        [
            (TabSectionKind.Intro, "插入曲谱：前奏"),
            (TabSectionKind.Interlude, "插入：间奏"),
            (TabSectionKind.Outro, "插入：尾奏")
        ];
        foreach (var (k, blb) in targets)
        {
            var targetKind = k;
            var insBtn = CreatePillButton(blb, isPrimary: false, toolTip: "一键将当前编配好的伴奏六线谱插入正在编辑的主曲谱（支持随时在六线谱编辑器微调或打印导出）", icon: Wpf.Ui.Controls.SymbolRegular.ArrowDownload24);
            insBtn.FontSize = 11;
            insBtn.Margin = new Thickness(0, 2, 5, 2);
            insBtn.Click += (_, _) => InsertGrooveIntoCurrentSong(activePreset, targetKind);
            rightBtns.Children.Add(insBtn);
        }
        DockPanel.SetDock(rightBtns, Dock.Right);
        actionBar.Children.Add(rightBtns);

        var metaStack = new StackPanel { Margin = new Thickness(0, 0, 12, 0), VerticalAlignment = VerticalAlignment.Center };
        metaStack.Children.Add(new TextBlock
        {
            Text = $"律动口诀：{activePreset.FormulaBadge}   （拍号 {activePreset.TimeSignature} · 建议 {activePreset.SuggestedBpm} BPM）",
            FontSize = 12,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush
        });
        metaStack.Children.Add(new TextBlock
        {
            Text = activePreset.CoachingTip,
            FontSize = 11,
            Foreground = AppDialogs.MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 2, 0, 0)
        });
        actionBar.Children.Add(metaStack);
        _progSuggestionList.Children.Add(actionBar);

        // Live Vector TAB Preview Surface
        _grooveTabSurface = new ScaleDrillStageView.DrillTabSurface();
        _grooveTabSurface.SetSection(generatedSec, new TabPlayheadState());
        var tabBox = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(9),
            Padding = new Thickness(8, 6, 8, 6),
            MaxHeight = 250,
            Child = new ScrollViewer
            {
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                Content = _grooveTabSurface
            }
        };
        _progSuggestionList.Children.Add(tabBox);
        _progSuggestionCard.Visibility = Visibility.Visible;
    }

    private void ToggleGroovePreviewPlayback(TabSection section, GroovePatternPreset preset)
    {
        if (_groovePlaying)
        {
            StopGroovePreviewPlayback();
            return;
        }

        StopProgressionPlayback();
        _groovePlaySteps = TabPainter.BuildPlaybackSteps(section, _fretboard.Tuning, _fretboard.Capo);
        if (_groovePlaySteps.Count == 0) return;

        _groovePlaying = true;
        _groovePlayIdx = 0;
        if (_groovePlayBtn is not null) _groovePlayBtn.Content = "■ 停止试听";
        TriggerCurrentGrooveStep(preset);
    }

    private void TriggerCurrentGrooveStep(GroovePatternPreset preset)
    {
        if (!_groovePlaying || _groovePlaySteps.Count == 0)
        {
            StopGroovePreviewPlayback();
            return;
        }

        if (_groovePlayIdx >= _groovePlaySteps.Count)
        {
            if (_progLoop)
                _groovePlayIdx = 0;
            else
            {
                StopGroovePreviewPlayback();
                return;
            }
        }

        var step = _groovePlaySteps[_groovePlayIdx++];
        _grooveTabSurface?.SetPlayhead(new TabPlayheadState(step.BarIndex, step.Column));

        var bpm = Math.Clamp(_progBpm, 45, 190);
        var colsPerBeat = preset.ColumnsPerBar >= 16 ? 4.0 : 2.0;
        var colMs = 60000.0 / bpm / colsPerBeat;
        var stepMs = Math.Clamp((int)Math.Round(step.StepColumns * colMs), 95, 2200);

        _audio.PlayTabStep(step, Math.Min(stepMs + 160, 1400));
        _groovePlayTimer.Interval = TimeSpan.FromMilliseconds(stepMs);
        _groovePlayTimer.Start();
    }

    private void OnGroovePlayTick(object? sender, EventArgs e)
    {
        _groovePlayTimer.Stop();
        TriggerCurrentGrooveStep(GroovePatternCatalog.GetById(_selectedGrooveId));
    }

    private void StopGroovePreviewPlayback()
    {
        _groovePlaying = false;
        _groovePlayTimer.Stop();
        if (_groovePlayBtn is not null) _groovePlayBtn.Content = "▶ 试听律动伴奏";
        _grooveTabSurface?.SetPlayhead(new TabPlayheadState());
    }

    private void InsertGrooveIntoCurrentSong(GroovePatternPreset preset, TabSectionKind kind)
    {
        var song = _getCurrentSong?.Invoke();
        if (song is null)
        {
            _setStatus?.Invoke("当前未打开曲谱，请先在左侧选择或新建一首曲谱。");
            return;
        }

        var sec = GroovePatternCatalog.GenerateTabSection(preset, _progressionSteps, _fretboard.Tuning, _fretboard.Capo, kind);
        sec.InsertAfterLineIndex = kind switch
        {
            TabSectionKind.Intro => -1,
            TabSectionKind.Outro => Math.Max(-1, song.Lines.Count - 1),
            _ => song.Lines.Count > 0 ? Math.Min(3, song.Lines.Count - 1) : -1
        };

        song.TabSections.Add(sec);
        song.ShowTabSections = true;
        song.UpdatedAt = DateTime.Now;
        _onSongMutated?.Invoke();
        _onLibraryMutated?.Invoke();
        _setStatus?.Invoke($"✓ 已将伴奏六线谱「{sec.Title}」（共 {sec.Bars.Count} 小节）插入《{song.Title}》，切回「编辑制谱」即可查看、微调或打印！");
    }

    // ─── Personal Theory Notebook Logic (Auto-Save + Starter Templates) ───────────────

    private void CreateTheoryNoteFromCurrentFretboard()
    {
        var lib = _getLibrary?.Invoke();
        if (lib is null) return;

        var tonicName = MusicTheoryCatalog.NoteName(_fretboard.TonicPitch, MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch));
        var shapeSuffix = _fretboard.ShowThreeNpsBoxes
            ? (_fretboard.ActiveThreeNpsPosition == 0 ? "3NPS 全指板" : $"3NPS 第{_fretboard.ActiveThreeNpsPosition}把位")
            : (_fretboard.ShowCagedBoxes
                ? (_fretboard.ActiveCagedFilter == "ALL" ? "CAGED 全指板" : $"CAGED {_fretboard.ActiveCagedFilter}形")
                : _fretboard.Scale.Name);

        var item = new TheoryNoteItem
        {
            Title = $"{tonicName} 调 · {shapeSuffix}",
            Tag = (_fretboard.ShowCagedBoxes || _fretboard.ShowThreeNpsBoxes) ? "CAGED" : "音阶",
            Content = $"记录于 {DateTime.Now:yyyy-MM-dd HH:mm}\n• 记忆要点：\n• 常用乐句 / 和弦连接："
        };
        CaptureFretboardIntoNote(item);

        lib.TheoryNotes.Insert(0, item);
        _selectedNote = item;
        _onLibraryMutated?.Invoke();
        RefreshNotesList();
        _noteTitleBox.Focus();
        _noteTitleBox.SelectAll();
        _setStatus?.Invoke($"已将当前指板拍成快照存入收集本：「{item.Title}」。");
    }

    private void SeedStarterTheoryNotes()
    {
        var lib = _getLibrary?.Invoke();
        if (lib is null) return;

        var n1 = new TheoryNoteItem
        {
            Title = "C 调 CAGED 五把位全景速查",
            Tag = "CAGED",
            TonicPitch = 0,
            ScaleId = "major",
            TuningId = "standard",
            Capo = 0,
            ShowCaged = true,
            ActiveCagedFilter = "ALL",
            ShowCapsules = true,
            Content = "【核心口诀】C → A → G → E → D 首尾相连铺满 12 品！\n• 练法：先看每根弦上的“双音胶囊”，记住五声音阶的 2 音框架，再补上 4、7 两个半音过渡音。\n• 小调秒换算：Am 关系小调和 C 大调共用完全相同的 5 个指型，只需把主音落点换成 6（A）。"
        };
        var n2 = new TheoryNoteItem
        {
            Title = "G 调 E 指型（3品）即兴黄金把位",
            Tag = "即兴",
            TonicPitch = 7,
            ScaleId = "major_pent",
            TuningId = "standard",
            Capo = 0,
            ShowCaged = true,
            ActiveCagedFilter = "E",
            ShowCapsules = true,
            HighlightChord = "",
            Content = "民谣弹唱最常用的 G 调高把位 Solo 入口：\n• 食指立在 6 弦 3 品（G 根音），就是 E 指型大横按框架。\n• 1–3 弦上的 3 品和 5 品推弦/滑音最出味道，顺手就能向右滑进 5–7 品的 D 指型！"
        };

        lib.TheoryNotes.Insert(0, n2);
        lib.TheoryNotes.Insert(0, n1);
        _selectedNote = n1;
        _onLibraryMutated?.Invoke();
        RefreshNotesList();
        ApplyNoteSnapshotToFretboard(n1);
    }

    private void CaptureFretboardIntoNote(TheoryNoteItem item)
    {
        item.TonicPitch = _fretboard.TonicPitch;
        item.ScaleId = _fretboard.Scale.Id;
        item.TuningId = _fretboard.Tuning.Id;
        item.Capo = _fretboard.Capo;
        item.ShowThreeNps = _fretboard.ShowThreeNpsBoxes;
        item.ActiveThreeNpsPosition = _fretboard.ActiveThreeNpsPosition;
        item.ShowCaged = _fretboard.ShowCagedBoxes;
        item.ActiveCagedFilter = _fretboard.ActiveCagedFilter;
        item.ShowCapsules = _fretboard.ShowCapsules;
        item.HighlightChord = _fretboard.HighlightedChord?.Name ?? "";
        item.UpdatedAt = DateTime.Now;
    }

    private void ApplyNoteSnapshotToFretboard(TheoryNoteItem item)
    {
        _fretboard.TonicPitch = Math.Clamp(item.TonicPitch, 0, 11);
        _fretboard.Scale = MusicTheoryCatalog.GetScale(item.ScaleId);
        _fretboard.Tuning = MusicTheoryCatalog.GetTuning(item.TuningId);
        _fretboard.Capo = Math.Clamp(item.Capo, 0, 11);
        _fretboard.ShowThreeNpsBoxes = item.ShowThreeNps;
        _fretboard.ActiveThreeNpsPosition = Math.Clamp(item.ActiveThreeNpsPosition, 0, 7);
        _fretboard.ShowCagedBoxes = !item.ShowThreeNps && item.ShowCaged;
        _fretboard.ActiveCagedFilter = string.IsNullOrWhiteSpace(item.ActiveCagedFilter) ? "ALL" : item.ActiveCagedFilter;
        _fretboard.ShowCapsules = !item.ShowThreeNps && item.ShowCapsules;
        _fretboard.JamTargetColorMode = false;
        _fretboard.HighlightedChord = string.IsNullOrWhiteSpace(item.HighlightChord) ? null : ChordCatalog.ByName(item.HighlightChord);
        SyncTopControlsFromFretboard();
        _fretboard.Refresh();
        _setStatus?.Invoke($"已将「{item.Title}」的指板状态完整还原到上方。");
    }

    private void RefreshNotesList()
    {
        if (_noteListPanel is null) return;
        _noteListPanel.Children.Clear();

        foreach (var child in _noteTagFilterWrap.Children)
        {
            if (child is Button b)
                StyleTogglePill(b, string.Equals(b.Content?.ToString(), _noteTagFilter, StringComparison.Ordinal));
        }

        var lib = _getLibrary?.Invoke();
        var notes = lib?.TheoryNotes ?? [];
        var filtered = _noteTagFilter == "全部"
            ? notes
            : notes.Where(n => string.Equals(n.Tag, _noteTagFilter, StringComparison.OrdinalIgnoreCase)).ToList();

        if (filtered.Count == 0)
        {
            var emptyBox = new StackPanel { Margin = new Thickness(8, 14, 8, 8) };
            emptyBox.Children.Add(new TextBlock
            {
                Text = notes.Count == 0
                    ? "还没有收藏乐理卡片。\n调好上方指板后点「+ 拍下当前指板」，就能把你的 CAGED 口诀、音阶指型和即兴心得做成活笔记。"
                    : $"「{_noteTagFilter}」分类下暂时还没有卡片。",
                FontSize = 11.5,
                Foreground = AppDialogs.MutedBrush,
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 20
            });
            if (notes.Count == 0)
            {
                var seedBtn = CreatePillButton("载入 2 张 CAGED 精选范例", isPrimary: false, icon: Wpf.Ui.Controls.SymbolRegular.Sparkle24);
                seedBtn.Margin = new Thickness(0, 10, 0, 0);
                seedBtn.HorizontalAlignment = HorizontalAlignment.Left;
                seedBtn.Click += (_, _) => SeedStarterTheoryNotes();
                emptyBox.Children.Add(seedBtn);
            }
            _noteListPanel.Children.Add(emptyBox);
            _selectedNote = null;
            PopulateNoteEditor(null);
            return;
        }

        if (_selectedNote is null || !filtered.Contains(_selectedNote))
            _selectedNote = filtered[0];

        foreach (var note in filtered)
        {
            var n = note;
            var isSel = ReferenceEquals(n, _selectedNote);
            var (tagBg, tagFg) = NoteTagColors.TryGetValue(n.Tag, out var tc) ? tc : ("#F4F4F5", "#52525B");

            var card = new Border
            {
                Background = isSel ? Brushes.White : new SolidColorBrush(Color.FromArgb(180, 255, 255, 255)),
                BorderBrush = isSel ? AppDialogs.AccentBrush : CardBorder,
                BorderThickness = new Thickness(isSel ? 1.6 : 1),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(10, 8, 10, 8),
                Margin = new Thickness(0, 0, 0, 6),
                Cursor = Cursors.Hand
            };
            var st = new StackPanel();
            var row1 = new DockPanel();
            var tagBadge = new Border
            {
                Background = new SolidColorBrush((Color)ColorConverter.ConvertFromString(tagBg)),
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(6, 1.5, 6, 1.5),
                Margin = new Thickness(6, 0, 0, 0),
                Child = new TextBlock { Text = n.Tag, FontSize = 10, Foreground = new SolidColorBrush((Color)ColorConverter.ConvertFromString(tagFg)), FontWeight = FontWeights.SemiBold }
            };
            DockPanel.SetDock(tagBadge, Dock.Right);
            row1.Children.Add(tagBadge);
            row1.Children.Add(new TextBlock { Text = n.Title, FontSize = 12.5, FontWeight = FontWeights.Bold, Foreground = AppDialogs.TitleBrush, TextTrimming = TextTrimming.CharacterEllipsis });
            st.Children.Add(row1);
            st.Children.Add(new TextBlock
            {
                Text = FormatNoteSnapshotSummary(n),
                FontSize = 10.5,
                Foreground = AppDialogs.MutedBrush,
                Margin = new Thickness(0, 4, 0, 0),
                TextTrimming = TextTrimming.CharacterEllipsis
            });
            card.Child = st;
            card.MouseLeftButtonDown += (_, _) =>
            {
                FlushPendingNoteSave();
                _selectedNote = n;
                RefreshNotesList();
                ApplyNoteSnapshotToFretboard(n);
            };
            _noteListPanel.Children.Add(card);
        }

        PopulateNoteEditor(_selectedNote);
    }

    private void PopulateNoteEditor(TheoryNoteItem? note)
    {
        _populatingNoteEditor = true;
        try
        {
            var enabled = note is not null;
            _noteTitleBox.IsEnabled = enabled;
            _noteTagBox.IsEnabled = enabled;
            _noteContentBox.IsEnabled = enabled;
            _noteApplySnapshotBtn.IsEnabled = enabled;
            _noteUpdateSnapBtn.IsEnabled = enabled;
            _noteDeleteBtn.IsEnabled = enabled;

            if (note is null)
            {
                _noteTitleBox.Text = "";
                _noteContentBox.Text = "";
                _noteSnapshotBadge.Text = "点左侧「+ 拍下当前指板」或「载入精选范例」开始你的个人乐理手账";
                _noteSaveStateText.Text = "";
                return;
            }

            _noteTitleBox.Text = note.Title;
            _noteTagBox.SelectedItem = note.Tag;
            if (_noteTagBox.SelectedIndex < 0) _noteTagBox.SelectedIndex = 0;
            _noteContentBox.Text = note.Content;
            _noteSnapshotBadge.Text = $"绑定指板：{FormatNoteSnapshotSummary(note)}";
            _noteSaveStateText.Text = $"上次更新：{note.UpdatedAt:MM-dd HH:mm} · 自动保存";
        }
        finally
        {
            _populatingNoteEditor = false;
        }
    }

    private void ScheduleNoteAutoSave()
    {
        if (_populatingNoteEditor || _selectedNote is null) return;
        _noteSaveStateText.Text = "编辑中…";
        _noteAutoSaveTimer.Stop();
        _noteAutoSaveTimer.Start();
    }

    private void FlushPendingNoteSave()
    {
        if (_noteAutoSaveTimer.IsEnabled)
        {
            _noteAutoSaveTimer.Stop();
            SaveSelectedNote(silent: true);
        }
    }

    private void SaveSelectedNote(bool silent)
    {
        if (_selectedNote is null) return;
        _selectedNote.Title = string.IsNullOrWhiteSpace(_noteTitleBox.Text) ? "未命名乐理卡片" : _noteTitleBox.Text.Trim();
        _selectedNote.Tag = _noteTagBox.SelectedItem as string ?? "笔记";
        _selectedNote.Content = _noteContentBox.Text ?? "";
        _selectedNote.UpdatedAt = DateTime.Now;
        _onLibraryMutated?.Invoke();
        _noteSnapshotBadge.Text = $"绑定指板：{FormatNoteSnapshotSummary(_selectedNote)}";
        _noteSaveStateText.Text = $"已自动保存 · {_selectedNote.UpdatedAt:HH:mm:ss}";
        if (!silent)
        {
            RefreshNotesList();
            _setStatus?.Invoke($"已更新乐理卡片「{_selectedNote.Title}」的指板快照。");
        }
    }

    private void DeleteSelectedNote()
    {
        var lib = _getLibrary?.Invoke();
        if (lib is null || _selectedNote is null) return;
        _noteAutoSaveTimer.Stop();
        var title = _selectedNote.Title;
        lib.TheoryNotes.Remove(_selectedNote);
        _selectedNote = null;
        _onLibraryMutated?.Invoke();
        RefreshNotesList();
        _setStatus?.Invoke($"已删除乐理卡片「{title}」。");
    }

    private void AppendNoteSnippet(string snippet)
    {
        if (_selectedNote is null)
            CreateTheoryNoteFromCurrentFretboard();
        if (_selectedNote is null) return;

        var existing = _noteContentBox.Text ?? "";
        var sep = string.IsNullOrEmpty(existing) || existing.EndsWith('\n') ? "" : "\n";
        _noteContentBox.Text = existing + sep + snippet + "\n";
        _noteContentBox.CaretIndex = _noteContentBox.Text.Length;
        _noteContentBox.Focus();
    }

    private static string FormatNoteSnapshotSummary(TheoryNoteItem n)
    {
        var tonic = MusicTheoryCatalog.NoteName(n.TonicPitch, MusicTheoryCatalog.PreferFlatsForTonic(n.TonicPitch));
        var scale = MusicTheoryCatalog.GetScale(n.ScaleId).Name;
        var parts = new List<string> { $"{tonic} 调", scale };
        if (n.ShowThreeNps) parts.Add(n.ActiveThreeNpsPosition == 0 ? "3NPS 全指板" : $"3NPS 第{n.ActiveThreeNpsPosition}把位");
        else if (n.ShowCaged) parts.Add(n.ActiveCagedFilter == "ALL" ? "CAGED 全指板" : $"CAGED {n.ActiveCagedFilter}形");
        if (n.Capo > 0) parts.Add($"Capo {n.Capo}");
        if (!string.IsNullOrWhiteSpace(n.HighlightChord)) parts.Add($"和弦 {n.HighlightChord}");
        return string.Join(" · ", parts);
    }

    // ─── Modern Design System Factories ───────────────────────────────────────────────

    private static Border CreateElevatedCard(Thickness padding) => new()
    {
        Background = Brushes.White,
        BorderBrush = CardBorder,
        BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(14),
        Padding = padding,
        Effect = new DropShadowEffect
        {
            BlurRadius = 18,
            ShadowDepth = 2,
            Opacity = 0.055,
            Color = Color.FromRgb(15, 23, 42)
        }
    };

    private static Border CreateSegmentedContainer() => new()
    {
        Background = SegTrackBg,
        CornerRadius = new CornerRadius(8),
        Padding = new Thickness(2),
        VerticalAlignment = VerticalAlignment.Center,
        Child = new StackPanel { Orientation = Orientation.Horizontal }
    };

    private static Button CreateSegButton(string text, double minWidth = 0)
    {
        var btn = new Button
        {
            Content = text,
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
            Foreground = AppDialogs.MutedBrush,
            Padding = new Thickness(8, 3, 8, 3),
            FontSize = 11.5,
            Cursor = Cursors.Hand
        };
        if (minWidth > 0) btn.MinWidth = minWidth;
        return btn;
    }

    private static void StyleSegButton(Button btn, bool active)
    {
        btn.Background = active ? Brushes.White : Brushes.Transparent;
        btn.Foreground = active ? AppDialogs.TitleBrush : AppDialogs.MutedBrush;
        btn.FontWeight = active ? FontWeights.Bold : FontWeights.Normal;
    }

    private static Button CreatePillButton(string text, bool isPrimary, string? toolTip = null, Wpf.Ui.Controls.SymbolRegular? icon = null)
    {
        var btn = new Button
        {
            Content = icon.HasValue ? AppDialogs.CreateIconLabel(icon.Value, text, iconSize: 13) : text,
            Padding = new Thickness(11, 4, 11, 4),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = toolTip
        };
        if (isPrimary && Application.Current?.TryFindResource("PrimaryButton") is Style prim)
            btn.Style = prim;
        return btn;
    }

    private static void StyleTogglePill(Button btn, bool active, string? customHex = null)
    {
        if (active)
        {
            var col = customHex is not null
                ? (Color)ColorConverter.ConvertFromString(customHex)
                : Color.FromRgb(35, 107, 70);
            btn.Background = new SolidColorBrush(Color.FromArgb(26, col.R, col.G, col.B));
            btn.BorderBrush = new SolidColorBrush(col);
            btn.Foreground = new SolidColorBrush(col);
            btn.FontWeight = FontWeights.SemiBold;
        }
        else
        {
            btn.ClearValue(BackgroundProperty);
            btn.ClearValue(BorderBrushProperty);
            btn.ClearValue(ForegroundProperty);
            btn.FontWeight = FontWeights.Normal;
        }
    }

    private static TextBlock MakeDockLabel(string text) => new()
    {
        Text = text,
        FontSize = 11,
        FontWeight = FontWeights.SemiBold,
        Foreground = AppDialogs.MutedBrush,
        VerticalAlignment = VerticalAlignment.Center,
        Margin = new Thickness(0, 2, 5, 2)
    };

    private static T Freeze<T>(T freezable) where T : Freezable
    {
        freezable.Freeze();
        return freezable;
    }

    public void OnLibraryReplaced()
    {
        _noteAutoSaveTimer.Stop();
        _progBeatTimer.Stop();
        _groovePlayTimer.Stop();
        _reharmPreviewTimer.Stop();
        _earStage?.OnLibraryReplaced();
        _realSongDeckStage?.OnLibraryReplaced();
        RefreshNotesList();
        RefreshDailyGymSummary();
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        FlushPendingNoteSave();
        _progBeatTimer.Stop();
        _groovePlayTimer.Stop();
        _reharmPreviewTimer.Stop();
        _noteAutoSaveTimer.Stop();
        _drillStage?.Dispose();
        _earStage?.Dispose();
        _realSongDeckStage?.Dispose();
        _fretboard.StopAnimations();
        _audio.Dispose();
    }
}
