using Microsoft.Win32;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Xianpu.Desktop.ViewModels;

namespace Xianpu.Desktop;

public partial class MainWindow : Wpf.Ui.Controls.FluentWindow
{
    private readonly LibraryStore _store = new();
    private readonly MainViewModel _vm = new();
    private DispatcherTimer? _studioToastTimer;
    private LibraryData _library { get => _vm.Library; set => _vm.Library = value; }
    private SongModel? _selectedSong { get => _vm.SelectedSong; set => _vm.SelectedSong = value; }
    private bool _initializing;
    private bool _favoritesOnly { get => _vm.FavoritesOnly; set => _vm.FavoritesOnly = value; }
    private ChordAnchor? _popoverAnchor;
    private string _popoverInitialChord = "";
    private bool _syncingPopoverPosition;
    private TrayService? _trayService;
    private double _savedLibraryWidth = 236;
    private double? _manualZoom;
    private bool _isPanning;
    private Point _panOrigin;
    private double _panStartH;
    private double _panStartV;
    private const string AllCategoriesLabel = MainViewModel.AllCategoriesLabel;
    private bool _restoringUndo;
    private readonly MetronomeService _metronome = new();
    private readonly GuitarAudioService _scoreAudio = new();
    private DispatcherTimer? _tabPreviewTimer;
    private Services.TabPreviewAudio? _tabPreviewAudio;
    private System.Threading.CancellationTokenSource? _tabPreviewCancellation;
    private IReadOnlyList<TabScheduledPlayhead> _tabPreviewTimeline = [];
    private int _tabPreviewDurationMs;
    private int _tabPreviewLastTimelineIdx = -1;
    private int _tabPreviewBpm = 92;
    private int _tabPreviewBeatsPerBar = 4;
    private int _tabPreviewBeatDen = 4;
    private long _tabPreviewLastMetronomeBeat = -1;
    private TabBeatClock? _tabPreviewBeatClock;
    private int _tabPreviewRenderToken;
    private TabSection? _playingTabSection;
    private bool _metronomeAutoStartedForTab;
    private bool _syncingMetronomeToggle;
    private bool _isExplicitExit;
    private int _trayPreferredBpm = 80;
    private string? _lastHandledShareToken;
    private bool _isPromptingShareToken;
    private readonly DispatcherTimer _autoScrollTimer;
    private readonly DispatcherTimer _headerSaveDebounceTimer;
    private readonly Stopwatch _autoScrollClock = new();
    private bool _autoScrollEngaged;
    private string? _startupLoadErrorMessage;
    private string? _startupCorruptedBackupPath;
    private bool _startupLoadFailed;
    private bool _hasUserEdits;

    private static readonly string[] KeyNames =
    [
        "C", "C#", "Db", "D", "Eb", "E", "F", "F#", "Gb", "G", "Ab", "A", "Bb", "B",
        "Am", "Bbm", "Bm", "Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m"
    ];

    private static readonly string[] CapoOptions =
    [
        "不夹", "1 品", "2 品", "3 品", "4 品", "5 品", "6 品", "7 品", "8 品", "9 品", "10 品", "11 品", "12 品"
    ];

    public MainWindow()
    {
        InitializeComponent();
        DataContext = _vm;
        _vm.AttachDialogService(new Services.WpfDialogService(this));
        _vm.UndoRequested += PerformUndo;
        _vm.RedoRequested += PerformRedo;
        _vm.FilterStateChanged += () =>
        {
            if (LibrarySearchPlaceholder is not null)
                LibrarySearchPlaceholder.Visibility = _vm.IsSearchEmpty ? Visibility.Visible : Visibility.Collapsed;
            UpdateLibraryFilterButtons();
            SyncLibraryListSelection();
        };
        _vm.SaveRequested += SaveLibraryQuietly;
        _vm.FavoriteVisualRefreshRequested += UpdateFavoriteToggleVisual;
        _vm.CategoryOptionsRefreshRequested += RefreshCategoryOptions;
        _vm.SelectSongRequested += SelectSong;
        _vm.BpmChangedWhileEditing += bpm =>
        {
            if (_metronome.IsRunning)
            {
                _metronome.Bpm = bpm;
                _vm.Practice.SetMetronomeRunning(bpm);
                UpdatePracticeDockMetronomeVisual(active: true, beat: 0, beatsPerBar: _metronome.BeatsPerBar, bpm: bpm);
            }
        };
        _vm.WorkspaceModeChanged += ApplyWorkspaceMode;
        TheoryStudio.AttachHost(
            () => _selectedSong,
            () => _library,
            () =>
            {
                RefreshQuickChordBar();
                SaveLibraryQuietly();
            },
            SetStatus,
            onSongMutated: () =>
            {
                RecordUndoSnapshotIfChanged();
                ScoreSurface.Rebuild();
                UpdatePartArrangeButtonCue();
                RefreshLibraryList();
                UpdateActionStates();
                UpdateViewportScale();
            },
            store: _store,
            onOpenElectricSoloImport: ctx => OpenAiImportDialog(AiImportMode.ElectricSolo, ctx),
            onOpenTuner: tuningId => OpenTunerDialog(tuningId),
            onWorkbenchRequested: wb =>
            {
                var target = wb == StudioWorkbench.DailyGym ? WorkspaceMode.DailyGym : WorkspaceMode.Transcribe;
                if (_vm.ActiveWorkspace != target)
                    _vm.ActiveWorkspace = target;
            },
            onBindDeckTrackToCurrentSong: BindRealSongDeckTrackToCurrentSong,
            onCreateSongFromDeckTrack: CreateNewSongFromRealSongDeckTrack,
            onToneChanged: ApplySharedGuitarToneFromStudio,
            onOpenVolumeMixer: OpenVolumeMixerForTarget);
        ApplyAdaptiveInitialWindowSize();
        LoadWindowIcon();

        _autoScrollTimer = new DispatcherTimer(DispatcherPriority.Render)
        {
            Interval = TimeSpan.FromMilliseconds(30)
        };
        _autoScrollTimer.Tick += OnAutoScrollTick;
        _headerSaveDebounceTimer = new DispatcherTimer
        {
            Interval = TimeSpan.FromMilliseconds(550)
        };
        _headerSaveDebounceTimer.Tick += (_, _) =>
        {
            _headerSaveDebounceTimer.Stop();
            SaveSelectedSongQuietly();
            RefreshLibraryList();
        };
        _metronome.BeatTick += OnMetronomeBeatTick;
        ApplyAudioVolumes(_store.AuditionVolume, _store.BackingVolume, _store.MetronomeVolume, persist: false);

        SourceInitialized += (_, _) =>
        {
            if (PresentationSource.FromVisual(this) is HwndSource source)
                source.AddHook(WindowProc);
        };
        StateChanged += (_, _) => UpdateMaximizeVisual();

        OriginalKeyBox.ItemsSource = KeyNames;
        SelectedKeyBox.ItemsSource = KeyNames;
        CapoBox.ItemsSource = CapoOptions;

        LoadInitialState();

        _trayService = new TrayService(this, CreateTrayMenuCallbacks(), BuildCurrentTrayState());

        ScoreSurface.Changed += () =>
        {
            SaveSelectedSongQuietly();
            RefreshLibraryList();
            UpdateActionStates();
            UpdateViewportScale();
        };
        ScoreSurface.SelectionChanged += UpdateActionStates;
        ScoreSurface.LineEditRequested += EditLyricLine;
        ScoreSurface.InlineLyricEditRequested += OpenInlineLyricEditor;
        ScoreSurface.CharacterSlotClicked += OnCharacterSlotClicked;
        ScoreSurface.QuickTypeStarted += OnQuickTypeStarted;
        ScoreSurface.TabSectionEditRequested += EditTabSection;
        ScoreSurface.TabSectionDuplicateRequested += DuplicateTabSection;
        ScoreSurface.TabSectionDeleteRequested += DeleteTabSection;
        ScoreSurface.TabSectionInsertRequested += InsertNewTabSection;
        ScoreSurface.TabSectionPreviewRequested += ToggleMainScoreTabPreview;
        ScoreSurface.PracticeLoopRequested += SetPracticeLoopFromBars;
        ScoreSurface.PracticeLoopClearRequested += ClearPracticeLoop;
        ScoreSurface.ChordAuditionRequested += AuditionChordShape;
        ScoreSurface.LineProgressionAuditionRequested += AuditionLineProgression;
        ScoreSurface.VoicingPickerRequested += OpenChordVoicingPicker;
        ScoreSurface.ChordGuideVoicingPickerRequested += OpenChordGuideVoicingPicker;
        ScoreSurface.BatchReplaceChordRequested += BatchReplaceChordInSong;
        ScoreSurface.AddAltLyricRequested += AddAltLyricInline;
        ScoreSurface.MergeLinesRequested += MergeAdjacentLines;
        ScoreSurface.PartArrangeRequested += OpenPartArrangeDialog;
        ScoreSurface.InsertPartAfterRequested += OpenInsertPartDialog;
        ScoreSurface.StatusMessageRequested += SetStatus;
        ScoreSurface.EscapePressed += () =>
        {
            if (ContinuousPaintToggle?.IsChecked == true)
                ContinuousPaintToggle.IsChecked = false;
            if (LyricEditModeToggle?.IsChecked == true)
                LyricEditModeToggle.IsChecked = false;
        };

        Loaded += (_, _) =>
        {
            UpdateMaximizeVisual();
            UpdateViewportScale();
            ScoreSurface.Focus();
            _ = CheckForUpdatesSilentlyAsync();

            if (!string.IsNullOrWhiteSpace(_startupLoadErrorMessage))
            {
                var quarantineHint = string.IsNullOrWhiteSpace(_startupCorruptedBackupPath)
                    ? ""
                    : $"\n\n原文件已隔离保存至：\n{_startupCorruptedBackupPath}";
                AppDialogs.ShowInfo(
                    this,
                    "本地曲库读取异常",
                    $"启动时未能正常读取原曲库文件（可能是网盘同步冲突或异常关机导致）：\n{_startupLoadErrorMessage}{quarantineHint}\n\n为防止数据被覆盖，已暂时载入示例曲谱。你可以点击下方按钮从历史快照中一键恢复。",
                    actionLabel: "打开设置与备份",
                    actionCallback: () => SettingsDialog.Show(this, _store, () => _library, ApplyReplacedLibrary, ApplyAudioVolumesFromSettings, SyncTrayAndPreferenceUi));
                _startupLoadErrorMessage = null;
            }

            Dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle, new Action(() =>
            {
                if (!string.IsNullOrWhiteSpace(App.StartupFilePath) && File.Exists(App.StartupFilePath))
                    LoadFromFilePath(App.StartupFilePath);
                CheckClipboardForShareToken();
            }));
        };
        Activated += (_, _) =>
        {
            Dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle, new Action(CheckClipboardForShareToken));
        };
    }

    private void ApplyAdaptiveInitialWindowSize()
    {
        var workArea = SystemParameters.WorkArea;
        if (workArea.Width <= 0 || workArea.Height <= 0) return;

        var targetWidth = Math.Floor(workArea.Width * 0.90);
        var targetHeight = Math.Floor(workArea.Height * 0.90);
        MinWidth = Math.Min(700, Math.Max(560, Math.Floor(workArea.Width * 0.65)));
        MinHeight = Math.Min(500, Math.Max(420, Math.Floor(workArea.Height * 0.65)));

        Width = Math.Clamp(targetWidth, MinWidth, 1240);
        Height = Math.Clamp(targetHeight, MinHeight, 780);

        if (workArea.Width < 1180 && LibraryColumn is not null)
        {
            _savedLibraryWidth = 210;
            LibraryColumn.Width = new GridLength(_savedLibraryWidth);
        }
    }

    private void LoadInitialState()
    {
        var loadedSuccessfully = true;
        try
        {
            _library = _store.Load();
        }
        catch (Exception ex)
        {
            loadedSuccessfully = false;
            _startupLoadFailed = true;
            LibraryStore.AppendCrashLog("LoadInitialState", ex);
            _startupCorruptedBackupPath = _store.QuarantineCorruptedLibrary();
            _startupLoadErrorMessage = ex.Message;
            _library = new LibraryData();
        }

        if (_library.Songs.Count == 0)
        {
            _library.Songs.Add(CreateDemoSong());
        }

        RefreshCategoryOptions();
        UpdateLibraryFilterButtons();

        var initialSong = _library.Songs.OrderByDescending(x => x.UpdatedAt).First();
        SelectSong(initialSong);
        if (loadedSuccessfully)
        {
            SaveLibraryQuietly();
            if (_store.MigratedFromLegacyJsonOnLastLoad)
                SetStatus($"已自动将旧版 library.json 升级迁移至 SQLite 数据库（共 {_library.Songs.Count} 首曲谱，原文件已备份至 backups 目录）。");
        }
        RefreshLibraryList();
    }

    private static SongModel CreateDemoSong() => new()
    {
        Title = "示例曲谱 · 光落在窗前",
        OriginalKey = "G",
        SelectedKey = "G",
        Capo = "2 品",
        Category = "默认",
        ColumnMode = 0,
        Lines =
        [
            new LyricLine
            {
                Text = "风吹过屋檐，阳光落在肩上",
                Chords =
                [
                    new ChordPlacement { Position = 0, Name = "G", ShapeId = "G" },
                    new ChordPlacement { Position = 6, Name = "C", ShapeId = "C" },
                    new ChordPlacement { Position = 10, Name = "D", ShapeId = "D" }
                ]
            },
            new LyricLine
            {
                Text = "你说今天适合慢慢地走",
                Chords =
                [
                    new ChordPlacement { Position = 0, Name = "Em", ShapeId = "Em" },
                    new ChordPlacement { Position = 4, Name = "C", ShapeId = "C" },
                    new ChordPlacement { Position = 8, Name = "D", ShapeId = "D" }
                ]
            },
            new LyricLine
            {
                Text = "我把这一刻写成一段歌",
                Chords =
                [
                    new ChordPlacement { Position = 0, Name = "G", ShapeId = "G" },
                    new ChordPlacement { Position = 5, Name = "Am7", ShapeId = "Am7" },
                    new ChordPlacement { Position = 8, Name = "D", ShapeId = "D" },
                    new ChordPlacement { Position = 9, Name = "G", ShapeId = "G" }
                ]
            }
        ]
    };

    private void SelectSong(SongModel song)
    {
        CommitInlineLyricEdit(refocusSurface: false);
        FlushPendingHeaderSave();

        if (_selectedSong is not null)
            _selectedSong.PropertyChanged -= SelectedSong_PropertyChanged;

        _selectedSong = song;
        if (!_library.Songs.Contains(song))
            _library.Songs.Add(song);

        StopAutoScroll(clearSession: true);
        StopMainScoreTabPreview();
        StopLineProgressionAudition();

        _initializing = true;
        _vm.SyncBpmTextFromSelectedSong();
        ColumnModeBox.SelectedValue = song.ColumnMode.ToString(CultureInfo.InvariantCulture);
        ChordDisplayBox.SelectedValue = string.IsNullOrWhiteSpace(song.ChordDisplayMode) ? "name" : song.ChordDisplayMode;
        SyncKeyAndCapoBoxesFromSong(song);
        if (ChordGuideToggle is not null)
            ChordGuideToggle.IsChecked = song.ShowChordGuide;
        _initializing = false;

        if (_metronome.IsRunning && song.Bpm > 0)
            _metronome.Bpm = song.Bpm;

        UpdateFavoriteToggleVisual();
        UpdateCaptionTitle();
        ScoreSurface.SetSong(song);
        song.PropertyChanged += SelectedSong_PropertyChanged;
        UpdatePartArrangeButtonCue();
        RefreshQuickChordBar();
        RefreshCategoryOptions();
        RefreshLibraryList();
        ResetUndoHistory(song);
        UpdateActionStates();
        UpdateViewportScale();
        if (_vm.IsTheoryMode)
            TheoryStudio.SyncWithCurrentSong(silent: true);
        if (_vm.IsPracticeMode && !_vm.IsTheoryMode)
            LoadPracticeBackingForCurrentSong();
        else
            StopPracticeBackingAudio(closeMedia: true);
    }

    private void FlushPendingHeaderSave()
    {
        if (_headerSaveDebounceTimer.IsEnabled)
        {
            _headerSaveDebounceTimer.Stop();
            SaveLibraryQuietly();
        }
    }

    private void UpdateCaptionTitle()
    {
        _vm.UpdateCaptionTitle();
    }

    private void SelectedSong_PropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (_initializing || _selectedSong is null) return;
        var affectsScoreBody = e.PropertyName is nameof(SongModel.SelectedKey)
            or nameof(SongModel.ChordDisplayMode)
            or nameof(SongModel.ColumnMode)
            or nameof(SongModel.ShowChordGuide)
            or nameof(SongModel.ShowTabSections);

        var affectsHeaderOnSurface = !ScoreSurface.HideHeaderOnScreen &&
            e.PropertyName is nameof(SongModel.Title)
            or nameof(SongModel.Artist)
            or nameof(SongModel.OriginalKey)
            or nameof(SongModel.Capo)
            or nameof(SongModel.Bpm);

        if (affectsScoreBody || affectsHeaderOnSurface)
        {
            ScoreSurface.Rebuild();
            UpdateViewportScale();
            UpdateActionStates();
        }
        if (e.PropertyName == nameof(SongModel.Title))
        {
            UpdateCaptionTitle();
        }
        if (e.PropertyName == nameof(SongModel.SelectedKey))
        {
            RefreshQuickChordBar();
        }
        _selectedSong.UpdatedAt = DateTime.Now;
        _hasUserEdits = true;

        if (e.PropertyName is nameof(SongModel.Title)
            or nameof(SongModel.Artist)
            or nameof(SongModel.OriginalKey)
            or nameof(SongModel.SelectedKey)
            or nameof(SongModel.Capo)
            or nameof(SongModel.Bpm))
        {
            _headerSaveDebounceTimer.Stop();
            _headerSaveDebounceTimer.Start();
            return;
        }

        SaveLibraryQuietly();

        if (e.PropertyName is nameof(SongModel.Category)
            or nameof(SongModel.Favorite))
        {
            RefreshLibraryList();
        }
    }

    private void ScoreViewport_SizeChanged(object sender, SizeChangedEventArgs e) => UpdateViewportScale();

    private void UpdateViewportScale()
    {
        if (ScoreSurface is null || ScoreScrollViewer is null || ScoreScrollViewer.ActualWidth <= 0) return;
        var paperWidth = ScoreSurface.PaperWidthCurrent > 0 ? ScoreSurface.PaperWidthCurrent : ScoreSurface.Width;
        var available = Math.Max(320, ScoreScrollViewer.ActualWidth - 48);
        var maxFitScale = _vm.IsPracticeMode ? 1.85 : 1.0;
        var fitScale = Math.Clamp(available / paperWidth, 0.50, maxFitScale);
        var scale = _manualZoom ?? fitScale;
        var transform = Math.Abs(scale - 1.0) < 0.01 ? Transform.Identity : new ScaleTransform(scale, scale);

        if (ScorePaperCard is not null)
        {
            ScorePaperCard.Width = paperWidth;
            ScorePaperCard.LayoutTransform = transform;
            ScoreSurface.LayoutTransform = Transform.Identity;
        }
        else
        {
            ScoreSurface.LayoutTransform = transform;
        }

        _vm.Practice.ZoomPercentText = _manualZoom is null ? $"适应 {scale * 100:0}%" : $"{scale * 100:0}%";
    }

    private void ZoomIn_Click(object sender, RoutedEventArgs e)
    {
        AdjustZoom(0.1);
        ScoreSurface?.Focus();
    }

    private void ZoomOut_Click(object sender, RoutedEventArgs e)
    {
        AdjustZoom(-0.1);
        ScoreSurface?.Focus();
    }

    private void ZoomFit_Click(object sender, RoutedEventArgs e)
    {
        _manualZoom = null;
        UpdateViewportScale();
        ScoreSurface?.Focus();
    }

    private void AdjustZoom(double delta)
    {
        if (ScoreSurface is null || ScoreScrollViewer is null) return;
        var paperWidth = ScoreSurface.PaperWidthCurrent > 0 ? ScoreSurface.PaperWidthCurrent : ScoreSurface.Width;
        var available = Math.Max(320, ScoreScrollViewer.ActualWidth - 48);
        var maxFitScale = _vm.IsPracticeMode ? 1.85 : 1.0;
        var current = _manualZoom ?? Math.Clamp(available / paperWidth, 0.50, maxFitScale);
        _manualZoom = Math.Clamp(Math.Round((current + delta) * 20) / 20.0, 0.50, 2.00);
        UpdateViewportScale();
    }

    private void ScoreScrollViewer_PreviewMouseWheel(object sender, MouseWheelEventArgs e)
    {
        if ((Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control)
        {
            AdjustZoom(e.Delta > 0 ? 0.1 : -0.1);
            e.Handled = true;
            return;
        }

        NotifyUserManualScoreScroll();
    }

    private void ScoreScrollViewer_PreviewMouseDown(object sender, MouseButtonEventArgs e)
    {
        if (ScoreScrollViewer is null || ScoreSurface is null) return;
        var origin = e.OriginalSource as DependencyObject;
        if (IsInsideScrollBar(origin)) return;
        if (InlineSheetHeader is not null && IsInsideElement(origin, InlineSheetHeader)) return;
        if (InlineLyricOverlayCanvas is { Visibility: Visibility.Visible } && IsInsideElement(origin, InlineLyricOverlayCanvas)) return;

        var isMiddle = e.ChangedButton == MouseButton.Middle;
        var isBlankLeft = e.ChangedButton == MouseButton.Left &&
                          !IsInsideInteractiveControl(origin) &&
                          !ScoreSurface.IsPointInteractive(e.GetPosition(ScoreSurface));

        if (isMiddle || isBlankLeft)
        {
            _isPanning = true;
            _panOrigin = e.GetPosition(ScoreScrollViewer);
            _panStartH = ScoreScrollViewer.HorizontalOffset;
            _panStartV = ScoreScrollViewer.VerticalOffset;
            ScoreScrollViewer.Cursor = Cursors.SizeAll;
            ScoreScrollViewer.CaptureMouse();
            if (isMiddle) e.Handled = true;
        }
    }

    private void ScoreScrollViewer_PreviewMouseMove(object sender, MouseEventArgs e)
    {
        if (!_isPanning || ScoreScrollViewer is null) return;
        if (e.LeftButton != MouseButtonState.Pressed && e.MiddleButton != MouseButtonState.Pressed)
        {
            EndViewportPan();
            return;
        }
        var cur = e.GetPosition(ScoreScrollViewer);
        var dx = cur.X - _panOrigin.X;
        var dy = cur.Y - _panOrigin.Y;
        ScoreScrollViewer.ScrollToHorizontalOffset(_panStartH - dx);
        ScoreScrollViewer.ScrollToVerticalOffset(_panStartV - dy);
    }

    private void ScoreScrollViewer_PreviewMouseUp(object sender, MouseButtonEventArgs e) => EndViewportPan();

    private void ScoreScrollViewer_LostMouseCapture(object sender, MouseEventArgs e) => EndViewportPan();

    private void EndViewportPan()
    {
        if (!_isPanning || ScoreScrollViewer is null) return;
        _isPanning = false;
        if (ScoreScrollViewer.IsMouseCaptured)
            ScoreScrollViewer.ReleaseMouseCapture();
        ScoreScrollViewer.Cursor = Cursors.Arrow;
    }

    private static bool IsInsideElement(DependencyObject? source, DependencyObject target)
    {
        while (source is not null)
        {
            if (ReferenceEquals(source, target)) return true;
            source = GetVisualOrLogicalParent(source);
        }
        return false;
    }

    private static string ResolveKeyOption(string? rawKey)
    {
        var bucket = ChordCatalog.NormalizeKeyBucket(rawKey);
        if (KeyNames.Contains(bucket, StringComparer.OrdinalIgnoreCase))
            return KeyNames.First(k => string.Equals(k, bucket, StringComparison.OrdinalIgnoreCase));

        return bucket switch
        {
            "D#m" => "Ebm",
            "Gbm" => "F#m",
            "A#m" => "Bbm",
            "Dbm" => "C#m",
            "Abm" => "G#m",
            "A#" => "Bb",
            "D#" => "Eb",
            "G#" => "Ab",
            _ => "C"
        };
    }

    private void SyncKeyAndCapoBoxesFromSong(SongModel song)
    {
        if (OriginalKeyBox is not null)
            OriginalKeyBox.SelectedItem = ResolveKeyOption(song.OriginalKey);
        if (SelectedKeyBox is not null)
            SelectedKeyBox.SelectedItem = ResolveKeyOption(song.SelectedKey);
        SyncCapoBoxFromSong(song);
    }

    private void SyncCapoBoxFromSong(SongModel song)
    {
        if (CapoBox is null) return;
        var fret = GuitarAudioService.ParseCapoFret(song.Capo);
        var label = fret <= 0 ? "不夹" : $"{Math.Clamp(fret, 1, 12)} 品";
        CapoBox.SelectedItem = label;
    }

    private static bool IsInsideScrollBar(DependencyObject? source)
    {
        while (source is not null)
        {
            if (source is ScrollBar) return true;
            source = GetVisualOrLogicalParent(source);
        }
        return false;
    }

    private static bool IsInsideInteractiveControl(DependencyObject? source)
    {
        while (source is not null)
        {
            if (source is ButtonBase or TextBoxBase or ComboBox or Selector)
                return true;
            source = GetVisualOrLogicalParent(source);
        }
        return false;
    }

    private static DependencyObject? GetVisualOrLogicalParent(DependencyObject source) =>
        source is Visual or System.Windows.Media.Media3D.Visual3D
            ? VisualTreeHelper.GetParent(source)
            : LogicalTreeHelper.GetParent(source);

    private string? PromptLyrics(string title, string label, string initial = "", double height = 360) =>
        AppDialogs.PromptLyrics(this, title, label, initial, height);

    private static string SafeFileName(string value)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var safe = new string(value.Select(c => invalid.Contains(c) ? '_' : c).ToArray()).Trim();
        return string.IsNullOrWhiteSpace(safe) ? "未命名歌曲" : safe;
    }

    private void SetStatus(string message)
    {
        _vm.Practice.StatusMessage = message;
    }

    internal void ShowToast(
        string title,
        string message,
        Wpf.Ui.Controls.ControlAppearance appearance = Wpf.Ui.Controls.ControlAppearance.Success,
        Wpf.Ui.Controls.SymbolRegular icon = Wpf.Ui.Controls.SymbolRegular.CheckmarkCircle24,
        int timeoutSeconds = 2)
    {
        if (!IsLoaded || StudioToastHost is null) return;
        try
        {
            StudioToastTitle.Text = title ?? "";
            StudioToastMessage.Text = message ?? "";
            StudioToastMessage.Visibility = string.IsNullOrWhiteSpace(message) ? Visibility.Collapsed : Visibility.Visible;
            StudioToastIcon.Symbol = icon;

            switch (appearance)
            {
                case Wpf.Ui.Controls.ControlAppearance.Danger:
                    StudioToastIconBadge.Background = new SolidColorBrush(Color.FromRgb(254, 242, 242));
                    StudioToastIcon.Foreground = AppDialogs.DangerBrush;
                    StudioToastHost.BorderBrush = new SolidColorBrush(Color.FromRgb(254, 202, 202));
                    break;
                case Wpf.Ui.Controls.ControlAppearance.Caution:
                    StudioToastIconBadge.Background = new SolidColorBrush(Color.FromRgb(255, 251, 235));
                    StudioToastIcon.Foreground = AppDialogs.WarningBrush;
                    StudioToastHost.BorderBrush = new SolidColorBrush(Color.FromRgb(253, 230, 138));
                    break;
                case Wpf.Ui.Controls.ControlAppearance.Info:
                    StudioToastIconBadge.Background = new SolidColorBrush(Color.FromRgb(244, 244, 245));
                    StudioToastIcon.Foreground = AppDialogs.BodyBrush;
                    StudioToastHost.BorderBrush = AppDialogs.CardBorderBrush;
                    break;
                default:
                    StudioToastIconBadge.Background = AppDialogs.AccentLightBrush;
                    StudioToastIcon.Foreground = AppDialogs.AccentBrush;
                    StudioToastHost.BorderBrush = AppDialogs.AccentTintBorderBrush;
                    break;
            }

            StudioToastHost.BeginAnimation(OpacityProperty, null);
            StudioToastTransform.BeginAnimation(TranslateTransform.YProperty, null);
            StudioToastHost.Visibility = Visibility.Visible;

            var ease = new System.Windows.Media.Animation.CubicEase { EasingMode = System.Windows.Media.Animation.EasingMode.EaseOut };
            StudioToastHost.BeginAnimation(OpacityProperty, new System.Windows.Media.Animation.DoubleAnimation(0.0, 1.0, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
            StudioToastTransform.BeginAnimation(TranslateTransform.YProperty, new System.Windows.Media.Animation.DoubleAnimation(-8.0, 0.0, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });

            _studioToastTimer ??= new DispatcherTimer();
            _studioToastTimer.Stop();
            _studioToastTimer.Tick -= OnStudioToastTimerTick;
            _studioToastTimer.Tick += OnStudioToastTimerTick;
            _studioToastTimer.Interval = TimeSpan.FromSeconds(Math.Clamp(timeoutSeconds, 2, 6));
            _studioToastTimer.Start();
        }
        catch
        {
            // Never interrupt editing if toast presenter is unavailable.
        }
    }

    private void OnStudioToastTimerTick(object? sender, EventArgs e)
    {
        _studioToastTimer?.Stop();
        HideStudioToast();
    }

    private void DismissStudioToast_Click(object sender, RoutedEventArgs e)
    {
        _studioToastTimer?.Stop();
        HideStudioToast();
    }

    private void HideStudioToast()
    {
        if (StudioToastHost is null || StudioToastHost.Visibility != Visibility.Visible) return;
        var fadeOut = new System.Windows.Media.Animation.DoubleAnimation(StudioToastHost.Opacity, 0.0, TimeSpan.FromMilliseconds(150));
        fadeOut.Completed += (_, _) =>
        {
            if (StudioToastHost.Opacity <= 0.02)
                StudioToastHost.Visibility = Visibility.Collapsed;
        };
        StudioToastHost.BeginAnimation(OpacityProperty, fadeOut);
    }

    private string? PromptSingleLine(string title, string label, string initial = "") =>
        AppDialogs.PromptSingleLine(this, title, label, initial);

    private void SaveLibraryQuietly()
    {
        try
        {
            _headerSaveDebounceTimer.Stop();
            if (_selectedSong is not null)
                _selectedSong.UpdatedAt = DateTime.Now;
            _hasUserEdits = true;
            RecordUndoSnapshotIfChanged();
            _store.Save(_library);
        }
        catch (Exception ex)
        {
            LibraryStore.AppendCrashLog("SaveLibraryQuietly", ex);
            SetStatus($"警告：本地曲库保存失败（{ex.Message}），请检查数据目录权限或导出备份。");
        }
    }

    private void SaveSelectedSongQuietly()
    {
        if (_selectedSong is null)
        {
            SaveLibraryQuietly();
            return;
        }

        try
        {
            _selectedSong.UpdatedAt = DateTime.Now;
        _hasUserEdits = true;
            RecordUndoSnapshotIfChanged();
            var idx = _library.Songs.IndexOf(_selectedSong);
            _store.SaveSong(_selectedSong, fallbackLibrary: _library, sortOrder: idx);
        }
        catch (Exception ex)
        {
            LibraryStore.AppendCrashLog("SaveSelectedSongQuietly", ex);
            SetStatus($"警告：曲谱增量保存失败（{ex.Message}），请检查数据目录权限或导出备份。");
        }
    }
}
