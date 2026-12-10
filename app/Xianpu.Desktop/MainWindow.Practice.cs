using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;
using Xianpu.Desktop.Services;
using Xianpu.Desktop.ViewModels;

namespace Xianpu.Desktop;

public partial class MainWindow
{
    private bool _libraryWasOpenBeforeOverlay = true;
    private bool _inOverlayMode;
    private WinAudioDeckBackend? _practiceDeck;
    private DispatcherTimer? _practiceDeckTimer;
    private AudioDeckTrackRecord? _practiceTrack;
    private double? _practiceLoopA;
    private double? _practiceLoopB;
    private double _practiceSpeed = 1.0;
    private int _practiceBaseBpm;
    private bool _syncingPracticeBpmSpeed;
    private bool _practiceSliderDragging;
    private static readonly double[] PracticeSpeedSteps = [1.0, 0.90, 0.80, 0.70, 0.60, 0.50];
    private bool _syncingVolumeUi;
    private double _backingVolume = 0.88;
    private double _lastNonZeroAuditionVolume = 0.78;
    private double _lastNonZeroBackingVolume = 0.88;
    private double _lastNonZeroMetronomeVolume = 0.85;
    private DispatcherTimer? _volumeSaveDebounceTimer;
    private bool _practiceSyncEnabled = true;
    private double _practiceSyncOffsetSec;
    private TabSection? _practiceSyncTabSection;
    private IReadOnlyList<TabScheduledPlayhead> _practiceSyncTimeline = [];
    private PracticeBarVisit[] _practiceBarVisits = [];
    private TabBeatClock? _practiceBeatClock;
    private int _practiceSyncTotalMs;
    private int? _practiceSyncFirstNoteMs;
    private int _practiceSyncBpm = 75;
    private int _practiceSyncBeatsPerBar = 4;
    private int _practiceSyncBeatDen = 4;
    private int _practiceSyncLastTimelineIdx = -1;
    private long _practiceSyncLastMetronomeBeat = -1;
    private double _practiceSyncLastPosSec = -1;
    private bool _metronomeAutoStartedForBacking;
    private float[]? _backingDemoSamples;
    private string _backingDemoCacheKey = "";
    private int _backingDemoRenderToken;
    private int _practiceStartToken;
    private bool _practiceMixEngaged;

    private void BpmBox_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            ScoreSurface?.Focus();
            e.Handled = true;
        }
    }

    private void BpmBox_LostFocus(object sender, RoutedEventArgs e)
    {
        if (_initializing || _syncingPracticeBpmSpeed || _selectedSong is null) return;
        var prevBpm = _selectedSong.Bpm;
        _vm.CommitBpmText();
        _headerSaveDebounceTimer.Stop();

        if (_vm.IsPracticeMode && _practiceSyncEnabled && _practiceTrack is not null && _practiceDeck?.HasMedia == true && _practiceBaseBpm > 0)
        {
            SyncBackingSpeedFromTargetBpm(_selectedSong.Bpm);
            return;
        }

        SaveLibraryQuietly();
        if (_playingTabSection is { } activeTab && _selectedSong.Bpm != prevBpm)
        {
            StopMainScoreTabPreview();
            ToggleMainScoreTabPreview(activeTab);
        }
    }

    internal static (double ClampedSpeed, int EffectiveBpm) ComputeCoupledBackingSpeed(int baseBpm, int targetBpm)
    {
        var safeBase = Math.Clamp(baseBpm <= 0 ? 80 : baseBpm, 24, 240);
        var safeTarget = Math.Clamp(targetBpm <= 0 ? safeBase : targetBpm, 24, 240);
        var clampedSpeed = Math.Clamp(safeTarget / (double)safeBase, 0.50, 1.50);
        var effBpm = Math.Clamp((int)Math.Round(safeBase * clampedSpeed), 24, 240);
        return (Math.Round(clampedSpeed, 3), effBpm);
    }

    private void SetDisplayedSongBpmQuietly(int bpm)
    {
        if (_selectedSong is null) return;
        var clamped = Math.Clamp(bpm, 24, 240);
        _syncingPracticeBpmSpeed = true;
        try
        {
            _selectedSong.Bpm = clamped;
            _vm.BpmText = clamped.ToString(CultureInfo.InvariantCulture);
        }
        finally
        {
            _syncingPracticeBpmSpeed = false;
        }
    }

    private void SyncBackingSpeedFromTargetBpm(int targetBpm)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia || _practiceBaseBpm <= 0)
            return;

        var (newSpeed, effectiveBpm) = ComputeCoupledBackingSpeed(_practiceBaseBpm, targetBpm);
        var wasClamped = effectiveBpm != targetBpm;
        ApplyPracticeBackingSpeed(newSpeed, updateDisplayedBpm: true, showStatus: false);

        if (wasClamped)
        {
            var minBpm = Math.Clamp((int)Math.Round(_practiceBaseBpm * 0.50), 24, 240);
            var maxBpm = Math.Clamp((int)Math.Round(_practiceBaseBpm * 1.50), 24, 240);
            SetStatus($"伴奏变速范围为 0.50x–1.50x（对应 {minBpm}–{maxBpm} BPM），已同步调整为 {effectiveBpm} BPM（{newSpeed:0.00}x）。");
        }
        else
        {
            SetStatus($"已联动伴奏倍率：{effectiveBpm} BPM = 原速 {_practiceBaseBpm} BPM × {newSpeed:0.00}x（四轨已同步变速）。");
        }
    }

    private void PrintPdf_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        CommitFields();

        ChordPopover.IsOpen = false;
        StopAutoScroll(clearSession: false);

        try
        {
            var dialog = new PrintDialog();
            if (dialog.ShowDialog() != true)
                return;

            var pageSize = new Size(dialog.PrintableAreaWidth, dialog.PrintableAreaHeight);
            var paginator = ScoreSurface.CreatePrintPaginator(pageSize);
            try
            {
                var title = string.IsNullOrWhiteSpace(_selectedSong.Title) ? "弦笺曲谱" : _selectedSong.Title.Trim();
                dialog.PrintDocument(paginator, $"弦笺 - {title}");
                SetStatus($"已发送打印 / PDF 任务（共 {paginator.PageCount} 页）：{title}");
            }
            finally
            {
                ScoreSurface.EndPrintSession();
            }
        }
        catch (Exception ex)
        {
            AppDialogs.ShowError(this, "打印 / 导出 PDF 失败", ex.Message);
        }
    }

    private void ImportMenu_Click(object sender, RoutedEventArgs e)
    {
        if (ImportMenuButton is null) return;
        var menu = new ContextMenu { PlacementTarget = ImportMenuButton, Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom };

        var lrcItem = new MenuItem { Header = "导入 LRC / 文本歌词 (.lrc / .txt)..." };
        lrcItem.Click += ImportLrc_Click;
        menu.Items.Add(lrcItem);

        var aiItem = new MenuItem { Header = "AI 识谱导入 / 电吉他编排..." };
        aiItem.Click += AiImport_Click;
        menu.Items.Add(aiItem);

        var guitarProItem = new MenuItem { Header = "导入 Guitar Pro 曲谱..." };
        guitarProItem.Click += ImportGuitarPro_Click;
        menu.Items.Add(guitarProItem);

        var tokenItem = new MenuItem { Header = "粘贴弦笺口令 / 剪贴板二维码图导入..." };
        tokenItem.Click += ImportShareToken_Click;
        menu.Items.Add(tokenItem);

        var projectItem = new MenuItem { Header = "导入曲谱文件 / 名片二维码图 / 弦笺原图..." };
        projectItem.Click += OpenProject_Click;
        menu.Items.Add(projectItem);

        menu.Items.Add(new Separator());

        var newItem = new MenuItem { Header = "+ 新建空白曲谱" };
        newItem.Click += NewSong_Click;
        menu.Items.Add(newItem);

        menu.IsOpen = true;
    }

    private void ArrangeMenu_Click(object sender, RoutedEventArgs e)
    {
        if (PartArrangeButton is null) return;
        var menu = new ContextMenu { PlacementTarget = PartArrangeButton, Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom };

        var editLyricsItem = new MenuItem { Header = "批量编辑整首歌词（保留和弦）..." };
        editLyricsItem.Click += EditAllLyrics_Click;
        menu.Items.Add(editLyricsItem);

        var partItem = new MenuItem { Header = "段落编排 / 多段叠行歌词..." };
        partItem.Click += PartArrange_Click;
        menu.Items.Add(partItem);

        var compactLyricsItem = new MenuItem { Header = "一键紧凑排版（去空格 + 智能合句）" };
        compactLyricsItem.Click += CompactSongLyrics_Click;
        menu.Items.Add(compactLyricsItem);

        menu.Items.Add(new Separator());

        var tabItem = new MenuItem { Header = "+ 添加 / 管理六线谱 (TAB)..." };
        tabItem.Click += TabSectionMenu_Click;
        menu.Items.Add(tabItem);

        var transposeItem = new MenuItem { Header = "按调名批量移调..." };
        transposeItem.Click += TransposeDialog_Click;
        menu.Items.Add(transposeItem);

        menu.IsOpen = true;
    }

    private void ExportMenu_Click(object sender, RoutedEventArgs e)
    {
        if (ExportMenuButton is null) return;
        var menu = new ContextMenu { PlacementTarget = ExportMenuButton, Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom };

        var copyTokenItem = new MenuItem { Header = "复制隐形口令分享（发微信仅 2 行无乱码）" };
        copyTokenItem.Click += CopyShareToken_Click;
        menu.Items.Add(copyTokenItem);

        var shareCardItem = new MenuItem { Header = "生成曲谱名片卡（二维码图 · 发微信免原图）..." };
        shareCardItem.Click += ShowShareCardDialog_Click;
        menu.Items.Add(shareCardItem);

        var visibleTokenItem = new MenuItem { Header = "复制纯文本备用口令 (v2 极简码)" };
        visibleTokenItem.Click += CopyVisibleShareToken_Click;
        menu.Items.Add(visibleTokenItem);

        menu.Items.Add(new Separator());

        var pngItem = new MenuItem { Header = "导出高清图片 (PNG · 支持拖图还原谱子)..." };
        pngItem.Click += ExportPng_Click;
        menu.Items.Add(pngItem);

        var pdfItem = new MenuItem { Header = "打印 / 导出 PDF (A4 分页)..." };
        pdfItem.Click += PrintPdf_Click;
        menu.Items.Add(pdfItem);

        menu.Items.Add(new Separator());

        var shareItem = new MenuItem { Header = "导出可编辑谱子 (.xianpu.json)..." };
        shareItem.Click += SaveProject_Click;
        menu.Items.Add(shareItem);

        if (_selectedSong is { } currentSong &&
            Services.PracticePackService.TryResolveBoundBacking(_store, currentSong.Id) is { } boundBacking)
        {
            var packSize = Services.PracticePackService.FormatSizeLabel(boundBacking.SizeBytes);
            var packItem = new MenuItem { Header = $"导出伴奏练琴包 (.xianpu.zip · 约 {packSize})..." };
            packItem.Click += (_, _) => _ = ExportPracticePackForSongAsync(currentSong);
            menu.Items.Add(packItem);
        }

        var midiItem = new MenuItem { Header = "导出标准 MIDI (.mid)..." };
        midiItem.Click += ExportMidi_Click;
        menu.Items.Add(midiItem);

        menu.IsOpen = true;
    }

    private void ExportMidi_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        CommitFields();
        try
        {
            var bytes = MidiExporter.ExportSong(_selectedSong);
            var safeTitle = SafeFileName(_selectedSong.Title);
            var dialog = new SaveFileDialog
            {
                Title = "导出标准 MIDI (.mid)",
                Filter = "标准 MIDI 文件 (*.mid)|*.mid",
                FileName = safeTitle + ".mid",
                DefaultExt = ".mid"
            };
            if (dialog.ShowDialog(this) != true) return;
            File.WriteAllBytes(dialog.FileName, bytes);
            var fileName = Path.GetFileName(dialog.FileName);
            SetStatus($"已导出标准 MIDI 文件：{fileName}（可直接拖入 Cubase / Reaper / Logic 等 DAW 编曲）。");
            ShowToast("MIDI 导出成功", $"已保存 {fileName}，可直接拖入 DAW 编曲。");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            AppDialogs.ShowError(this, "导出 MIDI 失败", ex.Message);
        }
    }

    private void ChordOpsMenu_Click(object sender, RoutedEventArgs e)
    {
        if (ChordOpsMenuButton is null) return;
        var menu = new ContextMenu { PlacementTarget = ChordOpsMenuButton, Placement = System.Windows.Controls.Primitives.PlacementMode.Bottom };

        var copyItem = new MenuItem { Header = "复制当前句和弦 (Ctrl+C)", IsEnabled = ScoreSurface.SelectedLineHasChords };
        copyItem.Click += CopyLineChords_Click;
        menu.Items.Add(copyItem);

        var canPaste = ScoreSurface.HasCopiedLineChords &&
                       ScoreSurface.ActiveLineIndex is { } lineIdx &&
                       _selectedSong is not null &&
                       lineIdx >= 0 &&
                       lineIdx < _selectedSong.Lines.Count &&
                       !_selectedSong.Lines[lineIdx].IsReferenceLine;
        var pasteItem = new MenuItem { Header = "粘贴句和弦 (Ctrl+V)", IsEnabled = canPaste };
        pasteItem.Click += PasteLineChords_Click;
        menu.Items.Add(pasteItem);

        menu.Items.Add(new Separator());

        var hasAnyChords = _selectedSong?.Lines.Any(l => l.Chords.Count > 0) == true;
        var resetVoicingItem = new MenuItem { Header = "智能顺畅编配全曲把位（易按 + 衔接）", IsEnabled = hasAnyChords };
        resetVoicingItem.Click += ResetChordVoicings_Click;
        menu.Items.Add(resetVoicingItem);

        var removeItem = new MenuItem { Header = "删除选中和弦 (Delete)", IsEnabled = ScoreSurface.HasSelectedChord };
        removeItem.Click += RemoveChord_Click;
        menu.Items.Add(removeItem);

        var clearItem = new MenuItem { Header = "清空整首歌词全部和弦..." };
        clearItem.Click += ClearAllChords_Click;
        menu.Items.Add(clearItem);

        menu.IsOpen = true;
    }

    private void ApplyWorkspaceMode(WorkspaceMode mode)
    {
        CommitInlineLyricEdit(refocusSurface: false);
        ChordPopover.IsOpen = false;

        var isStudio = mode is WorkspaceMode.DailyGym or WorkspaceMode.Transcribe;
        var isPractice = mode == WorkspaceMode.Practice;

        if (isStudio)
        {
            StopAutoScroll(clearSession: false);
            StopMainScoreTabPreview();
            StopLineProgressionAudition();
            StopPracticeBackingAudio(closeMedia: false);
            TheoryStudio?.OnEnteredStudio(mode == WorkspaceMode.DailyGym
                ? StudioWorkbench.DailyGym
                : StudioWorkbench.TranscribeAndTheory);
        }
        else
        {
            TheoryStudio?.OnLeftStudio();
        }

        SyncWorkspaceModeVisuals();

        if (isPractice)
        {
            _manualZoom = null; // Auto-fit width cleanly when entering Practice Mode
            LoadPracticeBackingForCurrentSong();
            UpdateViewportScale();
            SetStatus("已进入「上琴练曲」（已自适应宽度）。按 Space 空格键可直接播放/暂停伴奏或六线谱，点选 TAB 小节可设 A–B 循环。");
        }
        else if (mode == WorkspaceMode.DailyGym)
        {
            SetStatus("已进入「每日练功」（39 套指板练功房 + 五阶练耳热身，Space 控制播放/重听，Ctrl+1 切回写谱）。");
        }
        else if (mode == WorkspaceMode.Transcribe)
        {
            SetStatus("已进入「扒谱与指板」（28 节乐理课 / 进行与律动编配 / 和弦解剖与点弦 / 真歌扒谱定调 / 收集本，Ctrl+1 切回写谱）。");
        }
        else
        {
            StopPracticeBackingAudio(closeMedia: false);
            SetStatus("已切回「写谱编曲」。");
        }
    }

    private void SyncWorkspaceModeVisuals()
    {
        var mode = _vm.ActiveWorkspace;
        var isDailyGym = mode == WorkspaceMode.DailyGym;
        var isTranscribe = mode == WorkspaceMode.Transcribe;
        var isTheory = isDailyGym || isTranscribe;
        var isPractice = mode == WorkspaceMode.Practice;
        var isEdit = mode == WorkspaceMode.Edit;
        ScoreSurface.PracticeMode = isPractice;

        if (!isEdit)
        {
            if (!_inOverlayMode)
            {
                _libraryWasOpenBeforeOverlay = LibraryToggle?.IsChecked == true;
                _inOverlayMode = true;
                if (LibraryToggle is not null && LibraryToggle.IsChecked == true)
                    LibraryToggle.IsChecked = false;
            }
            if (ContinuousPaintToggle is not null && ContinuousPaintToggle.IsChecked == true)
                ContinuousPaintToggle.IsChecked = false;
            if (LyricEditModeToggle is not null && LyricEditModeToggle.IsChecked == true)
                LyricEditModeToggle.IsChecked = false;
        }
        else if (_inOverlayMode)
        {
            _inOverlayMode = false;
            if (LibraryToggle is not null && _libraryWasOpenBeforeOverlay && LibraryToggle.IsChecked != true)
                LibraryToggle.IsChecked = true;
        }

        if (!isPractice)
        {
            StopAutoScroll(clearSession: true);
            StopPracticeBackingAudio(closeMedia: false);
            if (_practiceTrack is not null && _practiceBaseBpm is >= 24 and <= 240 && _selectedSong is not null && _selectedSong.Bpm != _practiceBaseBpm)
                SetDisplayedSongBpmQuietly(_practiceBaseBpm);
            if (MetronomeToggle is not null && MetronomeToggle.IsChecked == true)
                MetronomeToggle.IsChecked = false;
        }

        if (TopEditLeftActions is not null)
            TopEditLeftActions.Visibility = isEdit ? Visibility.Visible : Visibility.Collapsed;
        if (CaptionSongTitle is not null)
            CaptionSongTitle.Visibility = isEdit ? Visibility.Collapsed : Visibility.Visible;
        if (TopEditRightActions is not null)
            TopEditRightActions.Visibility = isEdit ? Visibility.Visible : Visibility.Collapsed;
        if (TopScoreExportActions is not null)
            TopScoreExportActions.Visibility = isTheory ? Visibility.Collapsed : Visibility.Visible;
        if (FloatingChordBar is not null)
            FloatingChordBar.Visibility = isEdit ? Visibility.Visible : Visibility.Collapsed;
        if (InlineTransposeControls is not null)
            InlineTransposeControls.Visibility = isEdit ? Visibility.Visible : Visibility.Collapsed;
        if (ScoreScrollViewer is not null)
            ScoreScrollViewer.Visibility = isTheory ? Visibility.Collapsed : Visibility.Visible;
        if (PracticeFloatingDock is not null)
            PracticeFloatingDock.Visibility = isPractice ? Visibility.Visible : Visibility.Collapsed;
        if (TheoryStudio is not null)
            TheoryStudio.Visibility = isTheory ? Visibility.Visible : Visibility.Collapsed;
        if (BottomPracticeControls is not null)
            BottomPracticeControls.Visibility = isPractice ? Visibility.Visible : Visibility.Collapsed;
        if (BottomZoomControls is not null)
            BottomZoomControls.Visibility = isTheory ? Visibility.Collapsed : Visibility.Visible;

        // Clean Setlist Mode in Practice: hide destructive/metadata edit chrome inside the sidebar
        var showLibraryEditChrome = !isPractice;
        if (LibraryEditActionBar is not null)
            LibraryEditActionBar.Visibility = showLibraryEditChrome ? Visibility.Visible : Visibility.Collapsed;
        RefreshCategoryOptions();

        StyleWorkspaceTabButton(EditModeButton, isEdit, useAccent: false);
        StyleWorkspaceTabButton(PracticeModeButton, isPractice, useAccent: true);
        StyleWorkspaceTabButton(DailyGymModeButton, isDailyGym, useAccent: true);
        StyleWorkspaceTabButton(TheoryModeButton, isTranscribe, useAccent: true);

        if (!isTheory)
            UpdateViewportScale();
    }

    private static void StyleWorkspaceTabButton(Button? btn, bool active, bool useAccent)
    {
        if (btn is null) return;
        btn.Background = active ? Brushes.White : Brushes.Transparent;
        btn.Foreground = active ? AppDialogs.TitleBrush : AppDialogs.MutedBrush;
        btn.FontWeight = active ? FontWeights.SemiBold : FontWeights.Normal;
        btn.Effect = active
            ? new System.Windows.Media.Effects.DropShadowEffect
            {
                BlurRadius = 6,
                ShadowDepth = 1,
                Opacity = 0.08,
                Color = Color.FromRgb(24, 24, 27)
            }
            : null;
    }

    private bool _syncingScoreTone;

    private void ScoreTone_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_initializing || _syncingScoreTone || ScoreToneBox?.SelectedItem is not ComboBoxItem { Tag: string tag })
            return;
        if (!Enum.TryParse<GuitarToneKind>(tag, out var tone))
            return;
        _scoreAudio.Tone = tone;
        GuitarAudioService.DefaultTone = tone;
        SoundFontGuitarEngine.PrewarmToneAsync(tone);
        TheoryStudio?.SetTone(tone, notifyHost: false);
        SyncTrayMenuState();
        InvalidateBackingDemoCache();
        if (_practiceDeck?.IsPlayingOrPending == true && _practiceSyncEnabled)
            _ = EnsureBackingDemoRenderedAsync();
        SetStatus($"已切换全应用试听音色：{GuitarAudioService.GetToneDisplayName(tone)}。");
    }

    private void ApplySharedGuitarToneFromStudio(GuitarToneKind tone)
    {
        _scoreAudio.Tone = tone;
        GuitarAudioService.DefaultTone = tone;
        SyncTrayMenuState();
        InvalidateBackingDemoCache();
        if (_practiceDeck?.IsPlayingOrPending == true && _practiceSyncEnabled)
            _ = EnsureBackingDemoRenderedAsync();
        if (ScoreToneBox is null) return;
        _syncingScoreTone = true;
        try
        {
            var tag = tone.ToString();
            for (var i = 0; i < ScoreToneBox.Items.Count; i++)
            {
                if (ScoreToneBox.Items[i] is ComboBoxItem { Tag: string itemTag } &&
                    string.Equals(itemTag, tag, StringComparison.Ordinal))
                {
                    ScoreToneBox.SelectedIndex = i;
                    break;
                }
            }
        }
        finally
        {
            _syncingScoreTone = false;
        }
    }

    private void OpenTuner_Click(object sender, RoutedEventArgs e)
    {
        OpenTunerDialog(null);
    }

    private void OpenTunerDialog(string? tuningId)
    {
        StopMainScoreTabPreview();
        StopLineProgressionAudition();
        StopPracticeBackingAudio(closeMedia: false);
        TunerDialog.Show(this, tuningId);
    }

    private void DockToggleScroll_Click(object sender, RoutedEventArgs e)
    {
        if (AutoScrollToggle is not null)
            AutoScrollToggle.IsChecked = !(AutoScrollToggle.IsChecked == true);
    }

    private void DockToggleMetronome_Click(object sender, RoutedEventArgs e)
    {
        if (MetronomeToggle is not null)
            MetronomeToggle.IsChecked = !(MetronomeToggle.IsChecked == true);
    }

    private void OpenVolumeMixer_Click(object sender, RoutedEventArgs e)
    {
        OpenVolumeMixerForTarget(sender as UIElement);
    }

    private void OpenVolumeMixerForTarget(UIElement? target)
    {
        if (VolumeMixerPopup is null) return;
        if (VolumeMixerPopup.IsOpen && ReferenceEquals(VolumeMixerPopup.PlacementTarget, target))
        {
            VolumeMixerPopup.IsOpen = false;
            return;
        }
        VolumeMixerPopup.PlacementTarget = target;
        SyncAudioVolumeControls(_scoreAudio.Volume, _backingVolume, _metronome.Volume);
        VolumeMixerPopup.IsOpen = true;
    }

    private void AuditionVolumeSlider_ValueChanged(object sender, RoutedPropertyChangedEventArgs<double> e)
    {
        if (_syncingVolumeUi || _initializing) return;
        ApplyAudioVolumes(e.NewValue / 100.0, _backingVolume, _metronome.Volume, persist: true);
    }

    private void BackingVolumeSlider_ValueChanged(object sender, RoutedPropertyChangedEventArgs<double> e)
    {
        if (_syncingVolumeUi || _initializing) return;
        ApplyAudioVolumes(_scoreAudio.Volume, e.NewValue / 100.0, _metronome.Volume, persist: true);
    }

    private void MetronomeVolumeSlider_ValueChanged(object sender, RoutedPropertyChangedEventArgs<double> e)
    {
        if (_syncingVolumeUi || _initializing) return;
        ApplyAudioVolumes(_scoreAudio.Volume, _backingVolume, e.NewValue / 100.0, persist: true);
    }

    private void ToggleAuditionMute_Click(object sender, RoutedEventArgs e)
    {
        var next = _scoreAudio.Volume > 0.005 ? 0.0 : Math.Clamp(_lastNonZeroAuditionVolume, 0.25, 1.0);
        ApplyAudioVolumes(next, _backingVolume, _metronome.Volume, persist: true);
    }

    private void ToggleBackingMute_Click(object sender, RoutedEventArgs e)
    {
        var next = _backingVolume > 0.005 ? 0.0 : Math.Clamp(_lastNonZeroBackingVolume, 0.25, 1.0);
        ApplyAudioVolumes(_scoreAudio.Volume, next, _metronome.Volume, persist: true);
    }

    private void ToggleMetronomeMute_Click(object sender, RoutedEventArgs e)
    {
        var next = _metronome.Volume > 0.005 ? 0.0 : Math.Clamp(_lastNonZeroMetronomeVolume, 0.25, 1.0);
        ApplyAudioVolumes(_scoreAudio.Volume, _backingVolume, next, persist: true);
    }

    private void MixerAutoMetronome_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingVolumeUi || _initializing || MixerAutoMetronomeCheck is null) return;
        var enabled = MixerAutoMetronomeCheck.IsChecked == true;
        _store.SetAutoMetronomeOnTabPreview(enabled);
        SyncTrayMenuState();
        SetStatus(enabled
            ? "已开启：试听六线谱或联动播放伴奏时自动拉起锁拍节拍器（播完自动停止）。"
            : "已关闭：试听六线谱与播放伴奏时不再自动开启节拍器。");
    }

    private void ResetAudioVolumes_Click(object sender, RoutedEventArgs e)
    {
        ApplyAudioVolumes(0.78, 0.88, 0.85, persist: true);
        SetStatus("已恢复默认音量：吉他试听 78%，伴奏 88%，节拍器 85%。");
    }

    private void ApplyAudioVolumesFromSettings(double auditionVol, double backingVol, double metronomeVol)
    {
        ApplyAudioVolumes(auditionVol, backingVol, metronomeVol, persist: false);
    }

    private void ApplyAudioVolumes(double auditionVol, double backingVol, double metronomeVol, bool persist)
    {
        var clampedAud = Math.Clamp(auditionVol, 0.0, 1.0);
        var clampedBack = Math.Clamp(backingVol, 0.0, 1.0);
        var clampedMet = Math.Clamp(metronomeVol, 0.0, 1.0);

        if (clampedAud > 0.01)
            _lastNonZeroAuditionVolume = clampedAud;
        if (clampedBack > 0.01)
            _lastNonZeroBackingVolume = clampedBack;
        if (clampedMet > 0.01)
            _lastNonZeroMetronomeVolume = clampedMet;

        _backingVolume = clampedBack;
        if (_practiceDeck is not null)
            _practiceDeck.Volume = clampedBack;

        GuitarAudioService.DefaultVolume = clampedAud;
        _scoreAudio.Volume = clampedAud;
        MetronomeService.DefaultVolume = clampedMet;
        _metronome.Volume = clampedMet;
        TheoryStudio?.SetAudioVolumes(clampedAud, clampedMet);
        ApplyPracticeMix();

        SyncAudioVolumeControls(clampedAud, clampedBack, clampedMet);
        SyncTrayMenuState();

        if (_tabPreviewAudio is not null) _tabPreviewAudio.Volume = (float)clampedAud;

        if (persist)
        {
            _volumeSaveDebounceTimer ??= CreateOneShotTimer(240, () =>
            {
                _store.SetAuditionVolume(_scoreAudio.Volume);
                _store.SetBackingVolume(_backingVolume);
                _store.SetMetronomeVolume(_metronome.Volume);
            });
            _volumeSaveDebounceTimer.Stop();
            _volumeSaveDebounceTimer.Start();
        }
    }

    private DispatcherTimer CreateOneShotTimer(int intervalMs, Action callback)
    {
        var t = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(intervalMs) };
        t.Tick += (_, _) =>
        {
            t.Stop();
            callback();
        };
        return t;
    }

    private void SyncAudioVolumeControls(double auditionVol, double backingVol, double metronomeVol)
    {
        var audPct = (int)Math.Round(Math.Clamp(auditionVol, 0.0, 1.0) * 100.0);
        var backPct = (int)Math.Round(Math.Clamp(backingVol, 0.0, 1.0) * 100.0);
        var metPct = (int)Math.Round(Math.Clamp(metronomeVol, 0.0, 1.0) * 100.0);

        _syncingVolumeUi = true;
        try
        {
            if (AuditionVolumeSlider is not null)
                AuditionVolumeSlider.Value = audPct;
            if (BackingVolumeSlider is not null)
                BackingVolumeSlider.Value = backPct;
            if (MetronomeVolumeSlider is not null)
                MetronomeVolumeSlider.Value = metPct;
            if (AuditionVolumeText is not null)
                AuditionVolumeText.Text = $"{audPct}%";
            if (BackingVolumeText is not null)
                BackingVolumeText.Text = $"{backPct}%";
            if (MetronomeVolumeText is not null)
                MetronomeVolumeText.Text = $"{metPct}%";

            if (AuditionMuteIcon is not null)
            {
                AuditionMuteIcon.Symbol = audPct == 0
                    ? Wpf.Ui.Controls.SymbolRegular.SpeakerMute24
                    : audPct < 45
                        ? Wpf.Ui.Controls.SymbolRegular.Speaker124
                        : Wpf.Ui.Controls.SymbolRegular.Speaker224;
                AuditionMuteIcon.Foreground = audPct == 0 ? AppDialogs.DangerBrush : AppDialogs.BodyBrush;
            }

            if (BackingMuteIcon is not null)
            {
                BackingMuteIcon.Symbol = backPct == 0
                    ? Wpf.Ui.Controls.SymbolRegular.SpeakerMute24
                    : Wpf.Ui.Controls.SymbolRegular.Headphones24;
                BackingMuteIcon.Foreground = backPct == 0 ? AppDialogs.DangerBrush : AppDialogs.BodyBrush;
            }

            if (MetronomeMuteIcon is not null)
            {
                MetronomeMuteIcon.Symbol = metPct == 0
                    ? Wpf.Ui.Controls.SymbolRegular.SpeakerMute24
                    : Wpf.Ui.Controls.SymbolRegular.MusicNote224;
                MetronomeMuteIcon.Foreground = metPct == 0 ? AppDialogs.DangerBrush : AppDialogs.AccentBrush;
            }

            var triggerSym = audPct == 0 && backPct == 0 && metPct == 0
                ? Wpf.Ui.Controls.SymbolRegular.SpeakerMute24
                : Wpf.Ui.Controls.SymbolRegular.Speaker224;
            if (DockVolumeIcon is not null)
                DockVolumeIcon.Symbol = triggerSym;
            if (BottomVolumeIcon is not null)
                BottomVolumeIcon.Symbol = triggerSym;
            if (MixerAutoMetronomeCheck is not null)
                MixerAutoMetronomeCheck.IsChecked = _store.AutoMetronomeOnTabPreview;
        }
        finally
        {
            _syncingVolumeUi = false;
        }
    }

    private void AutoScrollToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (AutoScrollToggle is null) return;
        var active = AutoScrollToggle.IsChecked == true;
        if (active)
        {
            if (ScoreScrollViewer is null || ScoreScrollViewer.ScrollableHeight <= 1.0)
            {
                AutoScrollToggle.IsChecked = false;
                SetStatus("当前曲谱已完整显示在视野内，无需滚屏。");
                return;
            }

            if (ScoreScrollViewer.VerticalOffset >= ScoreScrollViewer.ScrollableHeight - 1.0)
                ScoreScrollViewer.ScrollToTop();

            _autoScrollEngaged = true;
            _autoScrollClock.Restart();
            _autoScrollTimer.Start();
            _vm.Practice.SetAutoScrollState(true);
            UpdatePracticeDockScrollVisual(active: true);
            SetStatus("已开启自动滚屏（按 Space 空格键可随时暂停/继续）。");
        }
        else
        {
            _autoScrollTimer.Stop();
            _autoScrollClock.Stop();
            _vm.Practice.SetAutoScrollState(false);
            UpdatePracticeDockScrollVisual(active: false);
            if (_autoScrollEngaged)
                SetStatus("自动滚屏已暂停（按 Space 空格键可继续）。");
        }
    }

    private bool HandlePracticeSpaceKey()
    {
        // 1. Bound backing track -> Space plays / pauses backing + synced guitar/cursor/metronome
        if (_practiceDeck?.HasMedia == true)
        {
            PracticeAudioPlayPause_Click(this, new RoutedEventArgs());
            return true;
        }

        // 2. Active TAB preview -> Space stops it
        if (_playingTabSection is not null)
        {
            StopMainScoreTabPreview();
            SetStatus("已停止六线谱试听。");
            return true;
        }

        // 3. Single-screen TAB score with no backing track -> Space starts TAB preview
        if (_selectedSong is { ShowTabSections: true, TabSections.Count: > 0 } song &&
            (ScoreScrollViewer is null || ScoreScrollViewer.ScrollableHeight <= 1.0))
        {
            ToggleMainScoreTabPreview(song.TabSections[0]);
            return true;
        }

        // 4. Multi-page vocal/chord sheet with no backing track -> Space toggles auto-scroll
        if (AutoScrollToggle is not null)
        {
            AutoScrollToggle.IsChecked = !(AutoScrollToggle.IsChecked == true);
            return true;
        }

        return false;
    }

    private bool HandlePracticeJumpToLoopStart()
    {
        if (_practiceDeck is { HasMedia: true } deck)
        {
            var hasLoopStart = _practiceLoopA.HasValue;
            var targetSec = hasLoopStart
                ? Math.Clamp(_practiceLoopA!.Value, 0.0, Math.Max(0.0, deck.DurationSeconds))
                : (_practiceSyncEnabled ? Math.Clamp(_practiceSyncOffsetSec, 0.0, Math.Max(0.0, deck.DurationSeconds)) : 0.0);

            deck.Seek(targetSec);
            ResetPracticeBackingCursor();
            if (_practiceSyncEnabled)
                UpdatePracticeBackingSyncAtPosition(targetSec, triggerMetronome: false);
            RefreshPracticeAudioReadout();

            var speedDiv = Math.Clamp(_practiceSpeed, 0.5, 1.5);
            var displayTime = FormatTimeShort(targetSec / speedDiv);
            SetStatus(hasLoopStart
                ? $"已跳回 A–B 循环起点（A {displayTime}，快捷键 R / Home）。"
                : $"已跳回起点（{displayTime}，快捷键 R / Home）。");
            return true;
        }

        if (_playingTabSection is { } sec)
        {
            StopMainScoreTabPreview();
            ToggleMainScoreTabPreview(sec);
            SetStatus($"已从头重播六线谱「{sec.Title}」（快捷键 R / Home）。");
            return true;
        }

        return false;
    }

    private void UpdatePracticeDockScrollVisual(bool active)
    {
        if (DockScrollIcon is not null)
        {
            DockScrollIcon.Symbol = active ? Wpf.Ui.Controls.SymbolRegular.Pause24 : Wpf.Ui.Controls.SymbolRegular.Play24;
            DockScrollIcon.Filled = active;
        }
        if (DockScrollText is not null)
        {
            var spaceControlsPlayback = _practiceDeck?.HasMedia == true;
            DockScrollText.Text = spaceControlsPlayback
                ? (active ? "暂停滚屏" : "滚屏")
                : (active ? "暂停滚屏 (Space)" : "滚屏 (Space)");
        }
    }

    private void UpdatePracticeDockMetronomeVisual(bool active, int beat = 0, int beatsPerBar = 4, int bpm = 0)
    {
        if (DockMetronomeBtn is null) return;
        if (active)
        {
            DockMetronomeBtn.Background = AppDialogs.AccentBrush;
            DockMetronomeBtn.BorderBrush = AppDialogs.AccentTintBorderBrush;
            DockMetronomeBtn.Foreground = Brushes.White;
            DockMetronomeBtn.FontWeight = FontWeights.SemiBold;
            if (DockMetronomeIcon is not null)
            {
                DockMetronomeIcon.Symbol = Wpf.Ui.Controls.SymbolRegular.Speaker224;
                DockMetronomeIcon.Filled = true;
                DockMetronomeIcon.Foreground = Brushes.White;
            }
            if (DockMetronomeBeatDot is not null)
            {
                DockMetronomeBeatDot.Visibility = Visibility.Visible;
                DockMetronomeBeatDot.Fill = beat == 1
                    ? AppDialogs.WarningBrush
                    : AppDialogs.AccentTintBorderBrush;
            }
            if (DockMetronomeText is not null)
            {
                var effBpm = bpm > 0 ? bpm : _metronome.Bpm;
                DockMetronomeText.Text = beat > 0
                    ? $"节拍器 · {effBpm} BPM · {beat}/{beatsPerBar}"
                    : $"节拍器 · {effBpm} BPM";
            }
        }
        else
        {
            DockMetronomeBtn.Background = AppDialogs.InkHoverBrush;
            DockMetronomeBtn.BorderBrush = AppDialogs.BodyBrush;
            DockMetronomeBtn.Foreground = AppDialogs.SubtleSurfaceBrush;
            DockMetronomeBtn.FontWeight = FontWeights.Normal;
            if (DockMetronomeIcon is not null)
            {
                DockMetronomeIcon.Symbol = Wpf.Ui.Controls.SymbolRegular.MusicNote224;
                DockMetronomeIcon.Filled = false;
                DockMetronomeIcon.Foreground = AppDialogs.FaintBrush;
            }
            if (DockMetronomeBeatDot is not null)
                DockMetronomeBeatDot.Visibility = Visibility.Collapsed;
            if (DockMetronomeText is not null)
                DockMetronomeText.Text = "节拍器";
        }
    }

    private void StopAutoScroll(bool clearSession)
    {
        _autoScrollTimer.Stop();
        _autoScrollClock.Stop();
        if (clearSession)
            _autoScrollEngaged = false;
        if (AutoScrollToggle is not null && AutoScrollToggle.IsChecked == true)
            AutoScrollToggle.IsChecked = false;
    }

    private void OnAutoScrollTick(object? sender, EventArgs e)
    {
        if (ScoreScrollViewer is null || AutoScrollToggle?.IsChecked != true)
        {
            _autoScrollTimer.Stop();
            return;
        }

        var dt = _autoScrollClock.Elapsed.TotalSeconds;
        _autoScrollClock.Restart();
        if (dt <= 0 || dt > 0.5)
            return;

        var speedPxPerSec = 38.0;
        if (AutoScrollSpeedBox?.SelectedValue is string speedTag &&
            double.TryParse(speedTag, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsedSpeed))
        {
            speedPxPerSec = parsedSpeed;
        }

        var nextOffset = ScoreScrollViewer.VerticalOffset + speedPxPerSec * dt;
        if (nextOffset >= ScoreScrollViewer.ScrollableHeight)
        {
            ScoreScrollViewer.ScrollToVerticalOffset(ScoreScrollViewer.ScrollableHeight);
            StopAutoScroll(clearSession: true);
            SetStatus("已滚动至曲谱末尾，自动滚屏已停止。");
            return;
        }

        ScoreScrollViewer.ScrollToVerticalOffset(nextOffset);
    }

    private void SetMetronomeToggleCheckedQuietly(bool isChecked)
    {
        if (MetronomeToggle is null) return;
        _syncingMetronomeToggle = true;
        try
        {
            MetronomeToggle.IsChecked = isChecked;
        }
        finally
        {
            _syncingMetronomeToggle = false;
        }
    }

    private void MetronomeToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingMetronomeToggle || MetronomeToggle is null) return;
        _metronomeAutoStartedForTab = false;
        _metronomeAutoStartedForBacking = false;
        var active = MetronomeToggle.IsChecked == true;
        if (active)
        {
            _vm.CommitBpmText();
            var bpm = _selectedSong is { Bpm: >= 30 and <= 240 } ? _selectedSong.Bpm : _trayPreferredBpm;
            var isSyncedToTab = _playingTabSection is not null && _tabPreviewAudio is not null;
            var isSyncedToBacking = !isSyncedToTab && _practiceSyncEnabled && _practiceDeck?.IsPlaying == true;
            var beats = isSyncedToTab
                ? _tabPreviewBeatsPerBar
                : isSyncedToBacking
                    ? _practiceSyncBeatsPerBar
                    : _vm.Practice.CurrentBeatsPerBar;
            var effBpm = isSyncedToTab
                ? _tabPreviewBpm
                : isSyncedToBacking
                    ? Math.Clamp((int)Math.Round(_practiceSyncBpm * _practiceSpeed), 30, 240)
                    : bpm;
            var label = isSyncedToTab
                ? $"{_tabPreviewBeatsPerBar}/{_tabPreviewBeatDen}"
                : isSyncedToBacking
                    ? $"{_practiceSyncBeatsPerBar}/{_practiceSyncBeatDen}"
                    : _vm.Practice.MetronomeMeterLabel;
            if (isSyncedToTab)
            {
                var elapsedMs = _tabPreviewAudio?.PositionMs ?? 0;
                var beatMs = (60000.0 / Math.Max(24, _tabPreviewBpm)) * (4.0 / Math.Max(1, _tabPreviewBeatDen));
                _tabPreviewLastMetronomeBeat = _tabPreviewBeatClock?.At(elapsedMs + 8).Index
                    ?? (long)Math.Floor((elapsedMs + 8.0) / Math.Max(50.0, beatMs));
            }
            else if (isSyncedToBacking && _practiceDeck is not null)
            {
                var syncMs = (_practiceDeck.PositionSeconds - _practiceSyncOffsetSec) * 1000.0;
                var beatMs = (60000.0 / Math.Max(24, _practiceSyncBpm)) * (4.0 / Math.Max(1, _practiceSyncBeatDen));
                _practiceSyncLastMetronomeBeat = syncMs >= 0
                    ? _practiceBeatClock?.At(syncMs).Index ?? (long)Math.Floor(syncMs / Math.Max(50.0, beatMs))
                    : -1;
            }
            _metronome.Start(effBpm, beats, externalSync: isSyncedToTab || isSyncedToBacking);
            _trayPreferredBpm = effBpm;
            _vm.Practice.SetMetronomeRunning(effBpm);
            UpdatePracticeDockMetronomeVisual(active: true, beat: 1, beatsPerBar: beats, bpm: effBpm);
            SyncTrayMenuState();
            SetStatus(isSyncedToTab
                ? $"节拍器已开启并与六线谱声卡锁拍同步：{effBpm} BPM（{label} 拍）。"
                : isSyncedToBacking
                    ? $"节拍器已开启并锁定伴奏时间轴：{effBpm} BPM（{label} 拍 · {_practiceSpeed:0.00}x）。"
                    : $"节拍器已开启：{effBpm} BPM（{label} 拍）。");
        }
        else
        {
            _metronome.Stop();
            _vm.Practice.SetMetronomeStopped();
            UpdatePracticeDockMetronomeVisual(active: false);
            SyncTrayMenuState();
            SetStatus("节拍器已停止。");
        }
        ApplyPracticeMix();
    }

    private void MetronomeMeter_Click(object sender, RoutedEventArgs e)
    {
        var (label, beats) = _vm.Practice.CycleMeter();
        if (_practiceMixEngaged)
        {
            RebuildPracticeBackingSyncTimeline();
            _practiceSyncLastMetronomeBeat = -1;
            ApplyPracticeMix();
            beats = _practiceSyncBeatsPerBar;
            label = $"{beats}/{_practiceSyncBeatDen}";
        }
        _metronome.BeatsPerBar = beats;
        if (_metronome.IsRunning)
            UpdatePracticeDockMetronomeVisual(active: true, beat: 1, beatsPerBar: beats, bpm: _metronome.Bpm);
        SetStatus($"节拍器拍号已切换为 {label}。");
    }

    private void OnMetronomeBeatTick(int beat, int beatsPerBar)
    {
        _vm.Practice.UpdateBeat(beat, beatsPerBar, _metronome.Bpm);
        if (MetronomeBeatText is not null)
            MetronomeBeatText.Foreground = beat == 1 ? AppDialogs.AccentBrush : AppDialogs.MutedBrush;
        if (_metronome.IsRunning)
            UpdatePracticeDockMetronomeVisual(active: true, beat: beat, beatsPerBar: beatsPerBar, bpm: _metronome.Bpm);
    }

    // ─── Per-Song Backing Track / Original Audio Practice Strip (F5 Focus Mode) ───────

    private void EnsurePracticeDeckInitialized()
    {
        if (_practiceDeck is not null) return;
        _practiceDeck = new WinAudioDeckBackend { Volume = _backingVolume, MixPracticeOverlays = true };
        _practiceDeck.MediaReady += duration =>
        {
            Dispatcher.Invoke(() =>
            {
                if (PracticeAudioSlider is not null)
                    PracticeAudioSlider.Maximum = Math.Max(1.0, duration);
                SyncPracticeBackingUi();
            });
        };
        _practiceDeck.MediaEnded += () =>
        {
            Dispatcher.Invoke(() =>
            {
                _practiceDeckTimer?.Stop();
                ReleaseBackingMasterClockSync(clearPlayhead: true);
                RefreshPracticeAudioReadout();
            });
        };
        _practiceDeck.MediaError += err =>
        {
            Dispatcher.Invoke(() =>
            {
                _practiceDeckTimer?.Stop();
                ReleaseBackingMasterClockSync(clearPlayhead: true);
                RefreshPracticeAudioReadout();
                SetStatus($"伴奏播放异常：{err}");
            });
        };

        // The UI polls the output position for the playhead and the visible beat indicator.
        _practiceDeckTimer = new DispatcherTimer(DispatcherPriority.Render) { Interval = TimeSpan.FromMilliseconds(20) };
        _practiceDeckTimer.Tick += (_, _) => OnPracticeDeckTick();
    }

    private void RebuildPracticeBackingSyncTimeline()
    {
        _practiceSyncTabSection = null;
        _practiceSyncTimeline = [];
        _practiceBarVisits = [];
        _practiceBeatClock = null;
        _practiceSyncTotalMs = 0;
        _practiceSyncFirstNoteMs = null;
        // Audio-track-native timeline MUST use the backing track's 1.00x BaseBpm so speed ratios stay 100% phase-locked!
        _practiceSyncBpm = _practiceBaseBpm is >= 24 and <= 240
            ? _practiceBaseBpm
            : (_selectedSong is { Bpm: >= 24 and <= 240 } ? _selectedSong.Bpm : 80);
        _practiceSyncBeatsPerBar = _vm.Practice.CurrentBeatsPerBar;
        _practiceSyncBeatDen = 4;

        if (_selectedSong is null || !_selectedSong.ShowTabSections || _selectedSong.TabSections.Count == 0)
            return;

        var capo = GuitarAudioService.ParseCapoFret(_selectedSong.Capo);
        foreach (var sec in _selectedSong.TabSections)
        {
            var barStartSteps = new List<int>();
            var steps = TabPainter.BuildPlaybackSteps(sec, MusicTheoryCatalog.Tunings[0], capo, barStartSteps);
            if (steps.Count == 0) continue;
            var (timeline, totalMs, beatsPerBar, beatDen) = GuitarAudioService.BuildTabPlayheadTimeline(sec, steps, _practiceSyncBpm);
            if (timeline.Count == 0) continue;
            _practiceSyncTabSection = sec;
            _practiceSyncTimeline = timeline;
            _practiceBarVisits = PracticeBarLoop.BuildVisits(barStartSteps, timeline, totalMs);
            if (_practiceBarVisits.Length > 0)
                _practiceBeatClock = new TabBeatClock(sec, _practiceBarVisits);
            _practiceSyncTotalMs = totalMs;
            _practiceSyncFirstNoteMs = FindFirstSoundingNoteOffsetMs(steps, timeline);
            _practiceSyncBeatsPerBar = beatsPerBar;
            _practiceSyncBeatDen = beatDen;
            break;
        }
    }

    private void EngageBackingMasterClockSync()
    {
        RebuildPracticeBackingSyncTimeline();
        _practiceSyncLastTimelineIdx = -1;
        _practiceSyncLastMetronomeBeat = -1;
        _practiceSyncLastPosSec = -1;

        _practiceMixEngaged = _practiceSyncEnabled;
        if (!_practiceMixEngaged)
            return;

        var effBpm = Math.Clamp((int)Math.Round(_practiceSyncBpm * _practiceSpeed), 30, 240);
        if (_metronome.IsRunning)
        {
            _metronomeAutoStartedForBacking = false;
            _metronome.Bpm = effBpm;
            _metronome.SetExternalSyncMode(true);
            _vm.Practice.SetMetronomeRunning(effBpm);
            UpdatePracticeDockMetronomeVisual(active: true, beat: 1, beatsPerBar: _practiceSyncBeatsPerBar, bpm: effBpm);
            SyncTrayMenuState();
        }
        else if (_store.AutoMetronomeOnTabPreview)
        {
            _metronomeAutoStartedForBacking = true;
            _metronome.Start(effBpm, _practiceSyncBeatsPerBar, externalSync: true);
            _vm.Practice.SetMetronomeRunning(effBpm);
            SetMetronomeToggleCheckedQuietly(true);
            UpdatePracticeDockMetronomeVisual(active: true, beat: 1, beatsPerBar: _practiceSyncBeatsPerBar, bpm: effBpm);
            SyncTrayMenuState();
        }
        ApplyPracticeMix();
    }

    private string BuildBackingDemoCacheKey()
    {
        if (_practiceSyncTabSection is null || _selectedSong is null)
            return "";
        return $"{_selectedSong.Id}|{_practiceSyncTabSection.Id}|{_selectedSong.Capo}|{_practiceSyncBpm}|{_scoreAudio.Tone}|{_practiceSyncTimeline.Count}";
    }

    private void InvalidateBackingDemoCache()
    {
        _backingDemoRenderToken++;
        _backingDemoSamples = null;
        _backingDemoCacheKey = "";
        ApplyPracticeMix();
    }

    private async Task<bool> EnsureBackingDemoRenderedAsync()
    {
        RebuildPracticeBackingSyncTimeline();
        if (_practiceSyncTabSection is not { } sec || _selectedSong is null || _practiceDeck?.PracticeMixFormat is not { } format)
            return false;

        var key = BuildBackingDemoCacheKey();
        if (_backingDemoSamples is { Length: > 0 } && string.Equals(_backingDemoCacheKey, key, StringComparison.Ordinal))
            return true;

        var token = ++_backingDemoRenderToken;
        var capo = GuitarAudioService.ParseCapoFret(_selectedSong.Capo);
        var sectionSnapshot = sec.Clone();
        var steps = TabPainter.BuildPlaybackSteps(sectionSnapshot, MusicTheoryCatalog.Tunings[0], capo);
        if (steps.Count == 0)
            return false;

        var bpm = _practiceSyncBpm;
        var tone = _scoreAudio.Tone;
        float[] samples;
        try
        {
            samples = await Task.Run(() =>
            {
                var rendered = GuitarAudioService.SynthesizeTabSectionPlayback(sectionSnapshot, steps, bpm, masterVolume: 1.0, tone);
                return rendered.WavBytes.Length > 44 ? PracticeAudioMixer.ReadClip(rendered.WavBytes, format) : [];
            });
        }
        catch (Exception ex)
        {
            LibraryStore.AppendCrashLog("RenderPracticeGuitar", ex);
            return false;
        }

        if (token != _backingDemoRenderToken || samples.Length == 0)
            return false;

        _backingDemoSamples = samples;
        _backingDemoCacheKey = key;
        ApplyPracticeMix();
        return true;
    }

    private void ApplyPracticeMix()
    {
        if (_practiceDeck is null)
            return;
        var beatSeconds = 60.0 / Math.Max(24, _practiceSyncBpm) * (4.0 / Math.Max(1, _practiceSyncBeatDen));
        _practiceDeck.SetPracticeOverlays(_practiceMixEngaged ? _backingDemoSamples : null,
            _practiceSyncOffsetSec, beatSeconds, _practiceSyncBeatsPerBar, _practiceBeatClock);
        _practiceDeck.SetPracticeVolumes(_scoreAudio.Volume,
            _practiceMixEngaged && _metronome.IsRunning ? _metronome.Volume : 0);
    }

    private void ReleaseBackingMasterClockSync(bool clearPlayhead)
    {
        _practiceMixEngaged = false;
        ApplyPracticeMix();

        if (_metronomeAutoStartedForBacking)
        {
            _metronomeAutoStartedForBacking = false;
            _metronome.Stop();
            _vm.Practice.SetMetronomeStopped();
            SetMetronomeToggleCheckedQuietly(false);
            UpdatePracticeDockMetronomeVisual(active: false);
            SyncTrayMenuState();
        }
        else if (_playingTabSection is null)
        {
            _metronome.SetExternalSyncMode(false);
        }

        if (clearPlayhead && _playingTabSection is null)
        {
            ScoreSurface?.SetTabSectionPlayhead(null, null);
            ResetTabPlayheadAutoScroll();
        }
    }

    private (string SectionId, int RowIndex)? _lastFollowedTabRow;
    private long _lastManualScrollTickMs;
    private DispatcherTimer? _playheadScrollTimer;
    private double _playheadScrollStartOffset;
    private double _playheadScrollTargetOffset;
    private long _playheadScrollStartTickMs;
    private const double PlayheadScrollDurationMs = 220.0;

    internal static double? ComputeTabPlayheadFollowScrollTarget(
        double rowTopInViewer,
        double rowHeightInViewer,
        double currentOffset,
        double viewportHeight,
        double scrollableHeight,
        bool recentlyManuallyScrolled)
    {
        if (scrollableHeight <= 1.0 || viewportHeight <= 1.0 || rowHeightInViewer <= 0.0)
            return null;

        var rowBottomInViewer = rowTopInViewer + rowHeightInViewer;
        if (recentlyManuallyScrolled && rowTopInViewer >= 0.0 && rowBottomInViewer <= viewportHeight)
            return null;

        // Place active row cleanly in the 1st–2nd row sight-reading zone (~16% from top, capped to ~1 row height)
        var anchorY = Math.Clamp(viewportHeight * 0.16, 24.0, Math.Max(24.0, rowHeightInViewer * 0.95));
        var rowAbsTop = currentOffset + rowTopInViewer;
        var target = Math.Clamp(rowAbsTop - anchorY, 0.0, scrollableHeight);
        if (Math.Abs(target - currentOffset) < 12.0)
            return null;

        return target;
    }

    private void FollowTabPlayheadInViewport(string sectionId, TabPlayheadState playhead, bool forceFollow = false)
    {
        if (ScoreScrollViewer is null || ScoreSurface is null || !ScoreScrollViewer.IsVisible || !ScoreSurface.IsVisible)
            return;
        if (playhead.ActiveBarIndex < 0)
            return;
        if (!ScoreSurface.TryGetTabPlayheadRowBand(sectionId, playhead.ActiveBarIndex, out var rowIndex, out var rowTopInSurface, out var rowHeightInSurface))
            return;

        if (!forceFollow && _lastFollowedTabRow == (sectionId, rowIndex))
            return;

        _lastFollowedTabRow = (sectionId, rowIndex);

        try
        {
            var transform = ScoreSurface.TransformToAncestor(ScoreScrollViewer);
            var rowTopInViewer = transform.Transform(new Point(0, rowTopInSurface)).Y;
            var rowBottomInViewer = transform.Transform(new Point(0, rowTopInSurface + rowHeightInSurface)).Y;
            var rowHeightInViewer = Math.Max(1.0, rowBottomInViewer - rowTopInViewer);
            var recentlyManuallyScrolled = !forceFollow && (Environment.TickCount64 - _lastManualScrollTickMs) < 3000;

            var target = ComputeTabPlayheadFollowScrollTarget(
                rowTopInViewer,
                rowHeightInViewer,
                ScoreScrollViewer.VerticalOffset,
                ScoreScrollViewer.ViewportHeight,
                ScoreScrollViewer.ScrollableHeight,
                recentlyManuallyScrolled);

            if (target is { } targetOffset)
                AnimateScoreScrollToVerticalOffset(targetOffset);
        }
        catch
        {
            // Ignore visual tree detach race during mode/song switches.
        }
    }

    private void AnimateScoreScrollToVerticalOffset(double targetOffset)
    {
        if (ScoreScrollViewer is null)
            return;

        _playheadScrollStartOffset = ScoreScrollViewer.VerticalOffset;
        _playheadScrollTargetOffset = Math.Clamp(targetOffset, 0.0, ScoreScrollViewer.ScrollableHeight);
        if (Math.Abs(_playheadScrollTargetOffset - _playheadScrollStartOffset) < 2.0)
        {
            ScoreScrollViewer.ScrollToVerticalOffset(_playheadScrollTargetOffset);
            return;
        }

        _playheadScrollStartTickMs = Environment.TickCount64;
        if (_playheadScrollTimer is null)
        {
            _playheadScrollTimer = new DispatcherTimer(DispatcherPriority.Render)
            {
                Interval = TimeSpan.FromMilliseconds(16)
            };
            _playheadScrollTimer.Tick += (_, _) =>
            {
                if (ScoreScrollViewer is null)
                {
                    _playheadScrollTimer?.Stop();
                    return;
                }
                var elapsed = Environment.TickCount64 - _playheadScrollStartTickMs;
                var t = Math.Clamp(elapsed / PlayheadScrollDurationMs, 0.0, 1.0);
                var ease = 1.0 - Math.Pow(1.0 - t, 3.0);
                var next = _playheadScrollStartOffset + (_playheadScrollTargetOffset - _playheadScrollStartOffset) * ease;
                ScoreScrollViewer.ScrollToVerticalOffset(next);
                if (t >= 1.0)
                    _playheadScrollTimer?.Stop();
            };
        }

        if (!_playheadScrollTimer.IsEnabled)
            _playheadScrollTimer.Start();
    }

    private void ResetTabPlayheadAutoScroll()
    {
        _lastFollowedTabRow = null;
        _playheadScrollTimer?.Stop();
    }

    private void NotifyUserManualScoreScroll()
    {
        _lastManualScrollTickMs = Environment.TickCount64;
        _playheadScrollTimer?.Stop();
    }

    private void UpdatePracticeBackingSyncAtPosition(double posSec, bool triggerMetronome)
    {
        if (!_practiceSyncEnabled)
            return;

        var jumpedBack = posSec < _practiceSyncLastPosSec - 0.05;
        if (jumpedBack)
        {
            _practiceSyncLastTimelineIdx = -1;
            _practiceSyncLastMetronomeBeat = -1;
            _lastFollowedTabRow = null;
        }
        _practiceSyncLastPosSec = posSec;

        var syncElapsedMs = (posSec - _practiceSyncOffsetSec) * 1000.0;

        // 1. Drive green sweeping playhead cursor on ScoreSurface
        if (_practiceSyncTabSection is { } sec && _practiceSyncTimeline.Count > 0)
        {
            if (syncElapsedMs >= -15.0 && syncElapsedMs <= _practiceSyncTotalMs + 160.0)
            {
                var clampedMs = Math.Max(0.0, syncElapsedMs);
                var playhead = TabPainter.EvaluatePlayheadAt(_practiceSyncTimeline, clampedMs, ref _practiceSyncLastTimelineIdx);
                if (playhead is not null)
                {
                    ScoreSurface?.SetTabSectionPlayhead(sec.Id, playhead);
                    FollowTabPlayheadInViewport(sec.Id, playhead, forceFollow: jumpedBack);
                }
            }
            else if (_playingTabSection is null)
            {
                ScoreSurface?.SetTabSectionPlayhead(null, null);
                ResetTabPlayheadAutoScroll();
            }
        }

        // The mixer plays the click. This updates the beat indicator from the audible position.
        if (triggerMetronome && _metronome.IsRunning && syncElapsedMs >= 0)
        {
            var beatMs = (60000.0 / Math.Max(24, _practiceSyncBpm)) * (4.0 / Math.Max(1, _practiceSyncBeatDen));
            var beat = _practiceBeatClock?.At(syncElapsedMs);
            var totalBeat = beat?.Index ?? (long)Math.Floor(syncElapsedMs / beatMs);
            if (totalBeat >= 0 && totalBeat != _practiceSyncLastMetronomeBeat)
            {
                _practiceSyncLastMetronomeBeat = totalBeat;
                var beatsPerBar = beat?.BeatsPerBar ?? Math.Max(1, _practiceSyncBeatsPerBar);
                var effBpm = Math.Clamp((int)Math.Round(_practiceSyncBpm * _practiceSpeed), 30, 240);
                _metronome.TriggerSyncedBeat(beat?.Beat ?? (int)(totalBeat % beatsPerBar) + 1, beatsPerBar, effBpm, playClick: false);
            }
        }
    }

    private void LoadPracticeBackingForCurrentSong()
    {
        StopPracticeBackingAudio(closeMedia: true);
        _practiceTrack = null;
        _practiceLoopA = null;
        _practiceLoopB = null;
        _practiceSpeed = 1.0;
        _practiceBaseBpm = 0;
        _practiceSyncOffsetSec = 0.0;

        if (_selectedSong is null || string.IsNullOrWhiteSpace(_selectedSong.Id))
        {
            SyncPracticeBackingUi();
            return;
        }

        try
        {
            var tracks = SqliteLibraryRepository.ListAudioDeckTracks(_store.LibraryPath);
            var matched = tracks.FirstOrDefault(t =>
                string.Equals(t.SongId, _selectedSong.Id, StringComparison.OrdinalIgnoreCase));

            if (matched is not null)
            {
                var absPath = _store.MediaAssets.ResolveAssetPath(matched.RelativePath);
                if (!string.IsNullOrWhiteSpace(absPath) && File.Exists(absPath))
                {
                    EnsurePracticeDeckInitialized();
                    _practiceTrack = matched;
                    _practiceLoopA = matched.LoopASec;
                    _practiceLoopB = matched.LoopBSec;
                    _practiceSpeed = Math.Clamp(matched.SpeedRatio <= 0 ? 1.0 : matched.SpeedRatio, 0.5, 1.5);
                    _practiceBaseBpm = matched.BaseBpm is >= 24 and <= 240
                        ? matched.BaseBpm
                        : (_selectedSong.Bpm is >= 24 and <= 240 ? _selectedSong.Bpm : 80);
                    _practiceSyncOffsetSec = double.IsFinite(matched.SyncOffsetSec)
                        ? Math.Clamp(Math.Round(matched.SyncOffsetSec, 2), -600.0, 36000.0)
                        : 0.0;
                    _practiceDeck!.Volume = _backingVolume;
                    _practiceDeck.Open(absPath, initialSpeed: _practiceSpeed, initialSeekSec: _practiceLoopA, autoPlay: false);
                    _practiceDeck.SetPracticeLoop(_practiceLoopA, _practiceLoopB);
                    if (_practiceSyncEnabled && _practiceDeck.HasMedia)
                    {
                        var effBpm = Math.Clamp((int)Math.Round(_practiceBaseBpm * _practiceSpeed), 24, 240);
                        SetDisplayedSongBpmQuietly(effBpm);
                    }
                }
            }
        }
        catch (Exception ex)
        {
            LibraryStore.AppendCrashLog("LoadPracticeBackingForCurrentSong", ex);
        }

        RebuildPracticeBackingSyncTimeline();
        InvalidateBackingDemoCache();
        if (_practiceTrack is not null && _practiceSyncTabSection is not null)
            _ = EnsureBackingDemoRenderedAsync();
        SyncPracticeBackingUi();
    }

    private void StopPracticeBackingAudio(bool closeMedia)
    {
        _practiceStartToken++;
        _practiceDeckTimer?.Stop();
        if (_practiceDeck is not null)
        {
            if (closeMedia)
                _practiceDeck.Close();
            else
                _practiceDeck.Pause();
        }
        ReleaseBackingMasterClockSync(clearPlayhead: closeMedia);
        RefreshPracticeAudioReadout();
    }

    private void DisposePracticeBackingAudio()
    {
        _practiceStartToken++;
        _backingDemoRenderToken++;
        _practiceDeckTimer?.Stop();
        _practiceDeckTimer = null;
        _practiceDeck?.Dispose();
        _practiceDeck = null;
    }

    private void PersistPracticeBackingState()
    {
        if (_practiceTrack is null || _selectedSong is null) return;
        try
        {
            var updated = _practiceTrack with
            {
                SongId = _selectedSong.Id,
                LoopASec = _practiceLoopA,
                LoopBSec = _practiceLoopB,
                SpeedRatio = _practiceSpeed,
                SyncOffsetSec = Math.Max(0.0, _practiceSyncOffsetSec),
                BaseBpm = _practiceBaseBpm is >= 24 and <= 240 ? _practiceBaseBpm : 0,
                LastPlayedAt = DateTime.Now
            };
            _practiceTrack = updated;
            SqliteLibraryRepository.UpsertAudioDeckTrack(_store.LibraryPath, updated);
        }
        catch (Exception ex)
        {
            LibraryStore.AppendCrashLog("PersistPracticeBackingState", ex);
        }
    }

    private void SyncPracticeBackingUi()
    {
        var hasTrack = _practiceTrack is not null && _practiceDeck?.HasMedia == true;
        if (BackingVolumeRow is not null)
            BackingVolumeRow.Visibility = hasTrack ? Visibility.Visible : Visibility.Collapsed;
        var selectableSection = hasTrack && _practiceSyncEnabled ? _practiceSyncTabSection?.Id : null;
        var selectedBars = selectableSection is not null && _practiceLoopA is double a && _practiceLoopB is double b
            ? PracticeBarLoop.Restore(_practiceBarVisits, _practiceSyncOffsetSec, a, b)
            : null;
        ScoreSurface?.SetPracticeLoopSelection(selectableSection, selectedBars);
        if (PracticeBackingBar is not null)
            PracticeBackingBar.Visibility = hasTrack ? Visibility.Visible : Visibility.Collapsed;
        if (PracticeAudioBindText is not null)
            PracticeAudioBindText.Text = hasTrack ? "更换伴奏" : "绑定伴奏";
        if (PracticeAudioTitleText is not null)
            PracticeAudioTitleText.Text = hasTrack ? _practiceTrack!.Title : "未绑定音频";
        if (PracticeAudioSpeedBtn is not null)
            PracticeAudioSpeedBtn.Content = $"{_practiceSpeed:0.00}x";

        var hasLoop = _practiceLoopA.HasValue || _practiceLoopB.HasValue;
        var speedDiv = Math.Clamp(_practiceSpeed, 0.5, 1.5);
        if (PracticeAudioSetABtn is not null)
            PracticeAudioSetABtn.Content = _practiceLoopA.HasValue ? $"A {FormatTimeShort(_practiceLoopA.Value / speedDiv)}" : "设A";
        if (PracticeAudioSetBBtn is not null)
            PracticeAudioSetBBtn.Content = _practiceLoopB.HasValue ? $"B {FormatTimeShort(_practiceLoopB.Value / speedDiv)}" : "设B";
        if (PracticeAudioClearABBtn is not null)
            PracticeAudioClearABBtn.Visibility = hasLoop ? Visibility.Visible : Visibility.Collapsed;
        UpdatePracticeLoopIndicator();

        if (PracticeAudioSyncBtn is not null)
        {
            PracticeAudioSyncBtn.Content = _practiceSyncEnabled ? "联动谱面" : "独立伴奏";
            PracticeAudioSyncBtn.Background = _practiceSyncEnabled ? AppDialogs.AccentBrush : AppDialogs.BodyBrush;
            PracticeAudioSyncBtn.BorderBrush = _practiceSyncEnabled ? AppDialogs.AccentTintBorderBrush : new SolidColorBrush(Color.FromRgb(82, 82, 91));
            PracticeAudioSyncBtn.Foreground = _practiceSyncEnabled ? Brushes.White : AppDialogs.SubtleSurfaceBrush;
            PracticeAudioSyncBtn.FontWeight = _practiceSyncEnabled ? FontWeights.SemiBold : FontWeights.Normal;
        }
        if (PracticeAudioOffsetBtn is not null)
        {
            PracticeAudioOffsetBtn.Visibility = _practiceSyncEnabled ? Visibility.Visible : Visibility.Collapsed;
            PracticeAudioOffsetBtn.Content = FormatPracticeSyncOffsetLabel(_practiceSyncOffsetSec);
        }

        RefreshPracticeAudioReadout();
    }

    private void UpdatePracticeLoopIndicator()
    {
        if (PracticeLoopIndicator is null)
            return;
        if (_practiceDeck is not { HasMedia: true, DurationSeconds: > 0 } deck ||
            _practiceLoopA is not double a || _practiceLoopB is not double b || b <= a)
        {
            PracticeLoopIndicator.Visibility = Visibility.Collapsed;
            return;
        }

        var start = Math.Clamp(a / deck.DurationSeconds, 0, 1);
        var end = Math.Clamp(b / deck.DurationSeconds, start, 1);
        var trackWidth = Math.Max(0, PracticeLoopTrack.ActualWidth);
        Canvas.SetLeft(PracticeLoopIndicator, start * trackWidth);
        PracticeLoopIndicator.Width = (end - start) * trackWidth;
        PracticeLoopIndicator.Background = AppDialogs.AccentTintBorderBrush;
        PracticeLoopIndicator.Visibility = Visibility.Visible;
    }

    private void PracticeLoopTrack_SizeChanged(object sender, SizeChangedEventArgs e) => UpdatePracticeLoopIndicator();

    private void RefreshPracticeAudioReadout()
    {
        if (PracticeAudioPlayBtn is not null)
        {
            var playing = _practiceDeck?.IsPlayingOrPending == true;
            PracticeAudioPlayBtn.Content = playing ? "⏸ 暂停 (Space)" : "▶ 伴奏 (Space)";
        }
        UpdatePracticeDockScrollVisual(AutoScrollToggle?.IsChecked == true);

        if (_practiceDeck is null || !_practiceDeck.HasMedia)
            return;

        var pos = _practiceDeck.PositionSeconds;
        var dur = _practiceDeck.DurationSeconds;
        var effPos = _practiceDeck.EffectivePositionSeconds;
        var effDur = _practiceDeck.EffectiveDurationSeconds;
        if (PracticeAudioTimeText is not null)
            PracticeAudioTimeText.Text = $"{FormatTimeShort(effPos)} / {FormatTimeShort(effDur)}";
        if (PracticeAudioSlider is not null && !_practiceSliderDragging)
        {
            if (dur > 0 && Math.Abs(PracticeAudioSlider.Maximum - dur) > 0.5)
                PracticeAudioSlider.Maximum = dur;
            PracticeAudioSlider.Value = Math.Clamp(pos, 0, Math.Max(1.0, PracticeAudioSlider.Maximum));
        }
    }

    private void OnPracticeDeckTick()
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia)
        {
            _practiceDeckTimer?.Stop();
            return;
        }

        var posSec = _practiceDeck.PositionSeconds;

        if (_practiceDeck.IsPlaying)
            UpdatePracticeBackingSyncAtPosition(posSec, triggerMetronome: true);

        RefreshPracticeAudioReadout();
    }

    private async void PracticeAudioBind_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        var dialog = new OpenFileDialog
        {
            Title = $"为《{_selectedSong.Title}》绑定原曲或伴奏音频",
            Filter = "音频文件 (*.mp3;*.wav;*.m4a;*.flac;*.wma;*.ogg)|*.mp3;*.wav;*.m4a;*.flac;*.wma;*.ogg|所有文件 (*.*)|*.*"
        };
        if (dialog.ShowDialog(this) != true) return;

        try
        {
            // Ensure current song exists in SQLite before binding SongId
            SaveSelectedSongQuietly();
            var (asset, absPath, deduplicated) = _store.MediaAssets.ImportAudioFile(dialog.FileName);
            var trackTitle = Path.GetFileNameWithoutExtension(dialog.FileName);
            var existingId = _practiceTrack?.Id ?? Guid.NewGuid().ToString("N");
            var baseBpm = _selectedSong.Bpm is >= 24 and <= 240 ? _selectedSong.Bpm : 80;
            var record = new AudioDeckTrackRecord(
                Id: existingId,
                AssetId: asset.Id,
                SongId: _selectedSong.Id,
                Title: string.IsNullOrWhiteSpace(trackTitle) ? asset.OriginalName : trackTitle,
                LoopASec: null,
                LoopBSec: null,
                SpeedRatio: 1.0,
                DetectedKey: "",
                UserKey: _selectedSong.OriginalKey ?? "",
                IsMinor: (_selectedSong.OriginalKey ?? "").EndsWith("m", StringComparison.OrdinalIgnoreCase),
                LastPlayedAt: DateTime.Now,
                RelativePath: asset.RelativePath,
                SizeBytes: asset.SizeBytes,
                SyncOffsetSec: 0.0,
                BaseBpm: baseBpm);

            SqliteLibraryRepository.UpsertAudioDeckTrack(_store.LibraryPath, record);
            EnsurePracticeDeckInitialized();
            _practiceTrack = record;
            _practiceLoopA = null;
            _practiceLoopB = null;
            _practiceSpeed = 1.0;
            _practiceBaseBpm = baseBpm;
            _practiceSyncOffsetSec = 0.0;
            StopMainScoreTabPreview();
            InvalidateBackingDemoCache();
            _practiceDeck!.Volume = _backingVolume;
            _practiceDeck.Open(absPath);
            SyncPracticeBackingUi();
            if (!await StartPracticeBackingAsync())
                return;
            var dedupHint = deduplicated ? "（已复用去重托管音频）" : "（已安全托管至本地音频库）";
            SetStatus($"已为《{_selectedSong?.Title}》绑定跟练音频「{record.Title}」{dedupHint}，并开始播放。");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            AppDialogs.ShowError(this, "绑定伴奏音频失败", ex.Message);
        }
    }

    private async void PracticeAudioPlayPause_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        try
        {
            if (_practiceDeck.IsPlayingOrPending)
            {
                _practiceDeck.Pause();
                _practiceDeckTimer?.Stop();
                ReleaseBackingMasterClockSync(clearPlayhead: false);
                RefreshPracticeAudioReadout();
                return;
            }

            StopMainScoreTabPreview();
            if (_practiceLoopA.HasValue && _practiceLoopB.HasValue &&
                _practiceLoopB.Value > _practiceLoopA.Value + 0.05 &&
                (_practiceDeck.PositionSeconds < _practiceLoopA.Value || _practiceDeck.PositionSeconds >= _practiceLoopB.Value))
            {
                _practiceDeck.Seek(_practiceLoopA.Value);
            }

            await StartPracticeBackingAsync();
        }
        catch (Exception ex)
        {
            LibraryStore.AppendCrashLog("PracticeAudioPlayPause_Click", ex);
            SetStatus($"伴奏播放控制异常：{ex.Message}");
        }
    }

    private async Task<bool> StartPracticeBackingAsync()
    {
        if (_practiceDeck?.HasMedia != true)
            return false;
        var token = ++_practiceStartToken;
        // Prepare the guitar clip before the first mixed buffer.
        if (_practiceSyncEnabled)
            await EnsureBackingDemoRenderedAsync();

        if (token != _practiceStartToken || !_practiceDeck.HasMedia || _playingTabSection is not null)
            return false;

        _practiceDeck.Volume = _backingVolume;
        EngageBackingMasterClockSync();
        _practiceDeck.Play();
        if (!_practiceDeck.IsPlaying)
            return false;
        _practiceDeckTimer?.Start();
        SyncPracticeBackingUi();
        return true;
    }

    private void PracticeAudioSyncToggle_Click(object sender, RoutedEventArgs e)
    {
        _practiceSyncEnabled = !_practiceSyncEnabled;
        if (_practiceSyncEnabled)
        {
            if (_practiceDeck?.IsPlayingOrPending == true)
            {
                EngageBackingMasterClockSync();
                _ = EnsureBackingDemoRenderedAsync();
            }
            else
            {
                RebuildPracticeBackingSyncTimeline();
                _ = EnsureBackingDemoRenderedAsync();
            }
            SetStatus($"已开启「联动谱面」（对齐起点 {_practiceSyncOffsetSec:0.0}s）：播放伴奏时同步驱动模拟吉他、绿色光标与节拍器。");
        }
        else
        {
            ReleaseBackingMasterClockSync(clearPlayhead: true);
            SetStatus("已切为「独立伴奏」：伴奏播放不再联动模拟吉他、六线谱光标与节拍器。");
        }
        SyncPracticeBackingUi();
    }

    internal static int? FindFirstSoundingNoteOffsetMs(
        IReadOnlyList<TabPlaybackStep> steps,
        IReadOnlyList<TabScheduledPlayhead> timeline)
    {
        var count = Math.Min(steps.Count, timeline.Count);
        for (var i = 0; i < count; i++)
        {
            if (!steps[i].IsRest && (steps[i].MidiNotes.Count > 0 || steps[i].IsSlap))
                return timeline[i].OffsetMs;
        }
        return null;
    }

    internal static string FormatPracticeSyncOffsetLabel(double offsetSec)
    {
        if (Math.Abs(offsetSec) < 0.005)
            return "对齐 0.00s";
        return offsetSec > 0 ? $"对齐 +{offsetSec:0.00}s" : $"对齐 {offsetSec:0.00}s";
    }

    private void PracticeAudioSetOffset_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        ApplyPracticeSyncOffset(_practiceDeck.PositionSeconds);
    }

    private void PracticeAudioOffset_PreviewMouseWheel(object sender, MouseWheelEventArgs e)
    {
        if (!_practiceSyncEnabled) return;
        e.Handled = true;
        var step = (Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift ? 0.10 : 0.02;
        var delta = e.Delta > 0 ? step : -step;
        ApplyPracticeSyncOffset(_practiceSyncOffsetSec + delta);
    }

    private void PracticeAudioOffset_RightClick(object sender, MouseButtonEventArgs e)
    {
        e.Handled = true;
        if (PracticeAudioOffsetBtn is null) return;
        var menu = new ContextMenu { PlacementTarget = PracticeAudioOffsetBtn, Placement = System.Windows.Controls.Primitives.PlacementMode.Top };

        var curPos = _practiceDeck?.PositionSeconds ?? 0.0;
        if (_practiceSyncFirstNoteMs is { } firstNoteMs)
        {
            var autoOffset = Math.Round(curPos - firstNoteMs / 1000.0, 2);
            var sign = autoOffset > 0 ? "+" : "";
            var alignFirstNote = new MenuItem
            {
                Header = $"将当前位置 ({curPos:0.00}s) 对齐到谱面第 1 个音符（自动设为 {sign}{autoOffset:0.00}s）"
            };
            alignFirstNote.Click += (_, _) => ApplyPracticeSyncOffset(autoOffset);
            menu.Items.Add(alignFirstNote);
        }

        var setNow = new MenuItem { Header = $"将当前位置 ({curPos:0.00}s) 设为第 1 小节起点" };
        setNow.Click += (_, _) => ApplyPracticeSyncOffset(curPos);
        menu.Items.Add(setNow);

        if (_practiceLoopA.HasValue)
        {
            var setA = new MenuItem { Header = $"对齐到 A 点 ({_practiceLoopA.Value:0.00}s)" };
            setA.Click += (_, _) => ApplyPracticeSyncOffset(_practiceLoopA.Value);
            menu.Items.Add(setA);
        }

        var manualItem = new MenuItem { Header = "手动输入精确偏移秒数（支持负数，如 -1.86）..." };
        manualItem.Click += (_, _) =>
        {
            var initial = _practiceSyncOffsetSec.ToString("0.00", CultureInfo.InvariantCulture);
            var input = AppDialogs.PromptSingleLine(
                this,
                "设置伴奏与谱面对齐偏移",
                "请输入偏移秒数（正数 = 伴奏前奏更长；负数 = 伴奏空拍比谱子短，直接跳过谱面开头多余休止符）：",
                initial);
            if (string.IsNullOrWhiteSpace(input)) return;
            var cleaned = input.Trim().TrimEnd('s', 'S');
            if (double.TryParse(cleaned, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) && double.IsFinite(parsed))
            {
                ApplyPracticeSyncOffset(parsed);
            }
            else
            {
                SetStatus("偏移秒数格式无效，请输入如 -1.86 或 0.34 的数字。");
            }
        };
        menu.Items.Add(manualItem);

        menu.Items.Add(new Separator());

        var minusFine = new MenuItem { Header = "细调：光标提前 0.02 秒（−20ms）" };
        minusFine.Click += (_, _) => ApplyPracticeSyncOffset(_practiceSyncOffsetSec - 0.02);
        menu.Items.Add(minusFine);

        var plusFine = new MenuItem { Header = "细调：光标延后 0.02 秒（+20ms）" };
        plusFine.Click += (_, _) => ApplyPracticeSyncOffset(_practiceSyncOffsetSec + 0.02);
        menu.Items.Add(plusFine);

        var minusCoarse = new MenuItem { Header = "粗调：光标提前 0.10 秒（−100ms）" };
        minusCoarse.Click += (_, _) => ApplyPracticeSyncOffset(_practiceSyncOffsetSec - 0.10);
        menu.Items.Add(minusCoarse);

        var plusCoarse = new MenuItem { Header = "粗调：光标延后 0.10 秒（+100ms）" };
        plusCoarse.Click += (_, _) => ApplyPracticeSyncOffset(_practiceSyncOffsetSec + 0.10);
        menu.Items.Add(plusCoarse);

        menu.Items.Add(new Separator());

        var resetItem = new MenuItem { Header = "重置起点为 0.00s（默认开头对齐）" };
        resetItem.Click += (_, _) => ApplyPracticeSyncOffset(0.0);
        menu.Items.Add(resetItem);

        menu.IsOpen = true;
    }

    private void ApplyPracticeSyncOffset(double newOffsetSec)
    {
        var minOffset = -Math.Max(60.0, _practiceSyncTotalMs / 1000.0);
        var maxOffset = Math.Max(36000.0, _practiceDeck?.DurationSeconds ?? 0.0);
        var rounded = Math.Round(Math.Clamp(newOffsetSec, minOffset, maxOffset), 2);
        if (Math.Abs(rounded) < 0.005)
            rounded = 0.0;
        _practiceSyncOffsetSec = rounded;
        _practiceSyncLastTimelineIdx = -1;
        _practiceSyncLastMetronomeBeat = -1;
        _practiceSyncLastPosSec = -1;
        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        if (_practiceDeck is not null && _practiceDeck.HasMedia && _practiceSyncEnabled)
        {
            UpdatePracticeBackingSyncAtPosition(_practiceDeck.PositionSeconds, triggerMetronome: false);
        }
        ApplyPracticeMix();
        var sign = _practiceSyncOffsetSec > 0 ? "+" : "";
        SetStatus($"已将伴奏与六线谱对齐偏移设为 {sign}{_practiceSyncOffsetSec:0.00}s（已自动保存）。");
    }

    private void PracticeAudioSpeed_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        // Cycle cleanly from current speed to next preset step (1.00x -> 0.90x -> 0.80x -> 0.70x -> 0.60x -> 0.50x)
        var nextSpeed = PracticeSpeedSteps[0];
        for (var i = 0; i < PracticeSpeedSteps.Length; i++)
        {
            if (PracticeSpeedSteps[i] < _practiceSpeed - 0.025)
            {
                nextSpeed = PracticeSpeedSteps[i];
                break;
            }
        }
        ApplyPracticeBackingSpeed(nextSpeed, updateDisplayedBpm: true, showStatus: true);
    }

    private void PracticeAudioSpeed_RightClick(object sender, MouseButtonEventArgs e)
    {
        e.Handled = true;
        if (PracticeAudioSpeedBtn is null || _practiceDeck is null || !_practiceDeck.HasMedia) return;
        var menu = new ContextMenu { PlacementTarget = PracticeAudioSpeedBtn, Placement = System.Windows.Controls.Primitives.PlacementMode.Top };
        var safeBase = _practiceBaseBpm is >= 24 and <= 240 ? _practiceBaseBpm : (_selectedSong?.Bpm ?? 80);

        double[] presets = [1.00, 0.90, 0.85, 0.80, 0.75, 0.70, 0.60, 0.50];
        foreach (var ratio in presets)
        {
            var r = ratio;
            var bpmVal = Math.Clamp((int)Math.Round(safeBase * r), 24, 240);
            var item = new MenuItem
            {
                Header = Math.Abs(r - 1.0) < 0.005
                    ? $"1.00x · 原速 ({safeBase} BPM)"
                    : $"{r:0.00}x · 约 {bpmVal} BPM",
                IsChecked = Math.Abs(_practiceSpeed - r) < 0.015
            };
            item.Click += (_, _) => ApplyPracticeBackingSpeed(r, updateDisplayedBpm: true, showStatus: true);
            menu.Items.Add(item);
        }

        menu.Items.Add(new Separator());

        var slower = new MenuItem { Header = "微调放慢 −0.05x" };
        slower.Click += (_, _) => ApplyPracticeBackingSpeed(Math.Max(0.50, Math.Round(_practiceSpeed - 0.05, 2)), updateDisplayedBpm: true, showStatus: true);
        menu.Items.Add(slower);

        var faster = new MenuItem { Header = "微调加快 +0.05x" };
        faster.Click += (_, _) => ApplyPracticeBackingSpeed(Math.Min(1.50, Math.Round(_practiceSpeed + 0.05, 2)), updateDisplayedBpm: true, showStatus: true);
        menu.Items.Add(faster);

        menu.Items.Add(new Separator());

        var curDisplayBpm = _selectedSong is { Bpm: >= 24 and <= 240 } ? _selectedSong.Bpm : safeBase;
        var calibrate = new MenuItem { Header = $"将当前 {curDisplayBpm} BPM 标定为伴奏 1.00x 原速" };
        calibrate.Click += (_, _) => CalibratePracticeBaseBpm(curDisplayBpm);
        menu.Items.Add(calibrate);

        menu.IsOpen = true;
    }

    private void ApplyPracticeBackingSpeed(double newSpeed, bool updateDisplayedBpm, bool showStatus)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        _practiceSpeed = Math.Clamp(Math.Round(newSpeed, 3), 0.50, 1.50);
        _practiceDeck.SpeedRatio = _practiceSpeed;

        var effBpm = _practiceBaseBpm is >= 24 and <= 240
            ? Math.Clamp((int)Math.Round(_practiceBaseBpm * _practiceSpeed), 24, 240)
            : (_selectedSong is { Bpm: >= 24 and <= 240 } ? _selectedSong.Bpm : 80);

        if (updateDisplayedBpm && _practiceSyncEnabled && _practiceBaseBpm is >= 24 and <= 240)
            SetDisplayedSongBpmQuietly(effBpm);

        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        if (_practiceSyncEnabled && _metronome.IsRunning)
        {
            _metronome.Bpm = effBpm;
            _vm.Practice.SetMetronomeRunning(effBpm);
            UpdatePracticeDockMetronomeVisual(active: true, beat: 0, beatsPerBar: _practiceSyncBeatsPerBar, bpm: effBpm);
            SyncTrayMenuState();
        }
        if (showStatus)
        {
            SetStatus(_practiceSyncEnabled && _practiceBaseBpm > 0
                ? $"伴奏倍速已切为 {_practiceSpeed:0.00}x（联动 BPM = {effBpm}，原速 {_practiceBaseBpm} BPM）。"
                : $"本曲伴奏速度已切换为 {_practiceSpeed:0.00}x。");
        }
    }

    private void CalibratePracticeBaseBpm(int newBaseBpm)
    {
        var clamped = Math.Clamp(newBaseBpm, 24, 240);
        _practiceBaseBpm = clamped;
        _practiceSpeed = 1.0;
        RebuildPracticeBackingSyncTimeline();
        InvalidateBackingDemoCache();
        if (_practiceDeck is not null && _practiceDeck.HasMedia)
            _practiceDeck.SpeedRatio = 1.0;
        SetDisplayedSongBpmQuietly(clamped);
        SaveSelectedSongQuietly();
        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        if (_metronome.IsRunning)
        {
            _metronome.Bpm = clamped;
            _vm.Practice.SetMetronomeRunning(clamped);
            UpdatePracticeDockMetronomeVisual(active: true, beat: 0, beatsPerBar: _practiceSyncBeatsPerBar, bpm: clamped);
            SyncTrayMenuState();
        }
        if (_practiceSyncEnabled && _practiceDeck?.IsPlayingOrPending == true)
            _ = EnsureBackingDemoRenderedAsync();
        SetStatus($"已将 {clamped} BPM 标定为本伴奏的 1.00x 原速基准，后续调节 BPM 与倍率将自动双向换算。");
    }

    private void PracticeAudioSetA_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        _practiceLoopA = Math.Max(0, _practiceDeck.PositionSeconds);
        if (_practiceLoopB.HasValue && _practiceLoopB.Value <= _practiceLoopA.Value + 0.4)
            _practiceLoopB = null;
        _practiceDeck.SetPracticeLoop(_practiceLoopA, _practiceLoopB);
        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        SetStatus($"已设本曲跟练 A–B 循环起点 A = {FormatTimeShort(_practiceLoopA.Value)}。");
    }

    private async void PracticeAudioSetB_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        var pos = Math.Max(0.5, _practiceDeck.PositionSeconds);
        if (!_practiceLoopA.HasValue || pos <= _practiceLoopA.Value + 0.4)
        {
            _practiceLoopA = Math.Max(0, pos - 8.0);
        }
        _practiceLoopB = pos;
        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        _practiceDeck.SetPracticeLoop(_practiceLoopA, _practiceLoopB, jumpToStart: true);
        ResetPracticeBackingCursor();
        if (!_practiceDeck.IsPlayingOrPending)
        {
            StopMainScoreTabPreview();
            if (!await StartPracticeBackingAsync())
                return;
        }
        SetStatus($"已开启本曲跟练 A–B 循环：{FormatTimeShort(_practiceLoopA.Value)} → {FormatTimeShort(_practiceLoopB.Value)}。");
    }

    private void SetPracticeLoopFromBars(int first, int last)
    {
        if (!_practiceSyncEnabled || _practiceDeck is not { HasMedia: true } deck)
            return;

        var range = PracticeBarLoop.Find(_practiceBarVisits, first, last, _practiceSyncOffsetSec,
            deck.PositionSeconds, deck.DurationSeconds);
        if (range is not { } loop)
        {
            SetStatus("所选小节无法对应到一段完整伴奏。请检查对齐起点，或缩小反复段中的选区。");
            return;
        }

        _practiceLoopA = loop.StartSeconds;
        _practiceLoopB = loop.EndSeconds;
        ResetPracticeBackingCursor();
        deck.SetPracticeLoop(_practiceLoopA, _practiceLoopB, jumpToStart: true);
        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        UpdatePracticeBackingSyncAtPosition(deck.PositionSeconds, triggerMetronome: false);
        var bars = first == last ? $"第 {first + 1} 小节" : $"第 {first + 1}–{last + 1} 小节";
        var repeat = loop.PassCount > 1 ? $"（第 {loop.Pass} 遍）" : "";
        var times = $"{FormatTimeShort(loop.StartSeconds / _practiceSpeed)}–{FormatTimeShort(loop.EndSeconds / _practiceSpeed)}";
        SetStatus($"循环{bars}{repeat} · {times}");
    }

    private void ResetPracticeBackingCursor()
    {
        _practiceSyncLastTimelineIdx = -1;
        _practiceSyncLastMetronomeBeat = -1;
        _practiceSyncLastPosSec = -1;
    }

    private void PracticeAudioClearAB_Click(object sender, RoutedEventArgs e) => ClearPracticeLoop();

    private void ClearPracticeLoop()
    {
        _practiceLoopA = null;
        _practiceLoopB = null;
        _practiceDeck?.SetPracticeLoop(null, null);
        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        SetStatus("已清除本曲跟练音频的 A–B 循环区间。");
    }

    private void PracticeAudioUnbind_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceTrack is null) return;
        var title = _practiceTrack.Title;
        StopPracticeBackingAudio(closeMedia: true);
        try
        {
            SqliteLibraryRepository.DeleteAudioDeckTrack(_store.LibraryPath, _practiceTrack.Id);
        }
        catch (Exception ex)
        {
            LibraryStore.AppendCrashLog("PracticeAudioUnbind_Click", ex);
        }
        _practiceTrack = null;
        _practiceLoopA = null;
        _practiceLoopB = null;
        _practiceSpeed = 1.0;
        if (_practiceBaseBpm is >= 24 and <= 240 && _selectedSong is not null)
            SetDisplayedSongBpmQuietly(_practiceBaseBpm);
        _practiceBaseBpm = 0;
        SyncPracticeBackingUi();
        SetStatus($"已解除本曲与跟练音频「{title}」的绑定。");
    }

    private void PracticeAudioSlider_PreviewMouseDown(object sender, MouseButtonEventArgs e)
    {
        _practiceSliderDragging = true;
    }

    private void PracticeAudioSlider_PreviewMouseUp(object sender, MouseButtonEventArgs e)
    {
        if (!_practiceSliderDragging) return;
        _practiceSliderDragging = false;
        if (_practiceDeck is not null && _practiceDeck.HasMedia && PracticeAudioSlider is not null)
        {
            var seekPos = PracticeAudioSlider.Value;
            _practiceSyncLastTimelineIdx = -1;
            _practiceSyncLastMetronomeBeat = -1;
            _practiceSyncLastPosSec = -1;
            _practiceDeck.Seek(seekPos);
            if (_practiceSyncEnabled)
            {
                UpdatePracticeBackingSyncAtPosition(seekPos, triggerMetronome: false);
            }
            RefreshPracticeAudioReadout();
        }
    }

    private void BindRealSongDeckTrackToCurrentSong(AudioDeckTrackRecord deckTrack, string? resolvedKey)
    {
        if (_selectedSong is null)
        {
            SetStatus("当前尚未选中曲谱，请点击「以此调号+伴奏新建曲谱」。");
            return;
        }

        var normalizedKey = NormalizeDeckKeyToSongKey(resolvedKey);
        if (!string.IsNullOrEmpty(normalizedKey))
        {
            if (string.IsNullOrWhiteSpace(_selectedSong.OriginalKey) ||
                (_selectedSong.Lines.All(l => l.Chords.Count == 0) && string.Equals(_selectedSong.OriginalKey, "C", StringComparison.OrdinalIgnoreCase)))
            {
                _selectedSong.OriginalKey = normalizedKey;
                _selectedSong.SelectedKey = normalizedKey;
            }
        }

        SaveSelectedSongQuietly();

        var existingForSong = _store.MediaAssets.ListDeckTracks()
            .FirstOrDefault(t => string.Equals(t.SongId, _selectedSong.Id, StringComparison.OrdinalIgnoreCase));
        var boundRecord = deckTrack with
        {
            Id = existingForSong?.Id ?? Guid.NewGuid().ToString("N"),
            SongId = _selectedSong.Id,
            LastPlayedAt = DateTime.Now
        };
        SqliteLibraryRepository.UpsertAudioDeckTrack(_store.LibraryPath, boundRecord);

        var loopPart = boundRecord.LoopASec.HasValue && boundRecord.LoopBSec.HasValue
            ? $"（含 A–B 循环 {FormatTimeShort(boundRecord.LoopASec.Value)}→{FormatTimeShort(boundRecord.LoopBSec.Value)}）"
            : "";
        SetStatus($"已将「{boundRecord.Title}」绑定为《{_selectedSong.Title}》的专属伴奏{loopPart}，切去「上琴练曲」即可直接慢速跟练！");
    }

    private void CreateNewSongFromRealSongDeckTrack(AudioDeckTrackRecord deckTrack, string? resolvedKey)
    {
        var key = NormalizeDeckKeyToSongKey(resolvedKey) ?? "C";
        var title = string.IsNullOrWhiteSpace(deckTrack.Title) ? "未命名扒谱歌曲" : deckTrack.Title.Trim();

        var song = new SongModel
        {
            Title = title,
            OriginalKey = key,
            SelectedKey = key,
            Capo = "",
            ColumnMode = 0,
            Category = "扒谱",
            Lines =
            [
                new LyricLine { Text = "（在此双击或导入歌词，按 A–G 标记和弦；也可直接切去「上琴练曲」跟伴奏练）" }
            ]
        };

        _library.Songs.Insert(0, song);
        SaveSongAndRefreshLibrary(song);

        var boundRecord = deckTrack with
        {
            Id = Guid.NewGuid().ToString("N"),
            SongId = song.Id,
            LastPlayedAt = DateTime.Now
        };
        SqliteLibraryRepository.UpsertAudioDeckTrack(_store.LibraryPath, boundRecord);

        SelectSong(song);
        _vm.ActiveWorkspace = WorkspaceMode.Edit;

        var loopPart = boundRecord.LoopASec.HasValue && boundRecord.LoopBSec.HasValue
            ? $"与 A–B 循环（{FormatTimeShort(boundRecord.LoopASec.Value)}→{FormatTimeShort(boundRecord.LoopBSec.Value)}）"
            : "";
        SetStatus($"已按「{key} 调」创建《{song.Title}》并自动绑定原曲伴奏{loopPart}！现在可直接写谱或按 F5 上琴跟练。");
    }

    private void SaveSongAndRefreshLibrary(SongModel song)
    {
        _store.SaveSong(song);
        RefreshCategoryOptions();
        RefreshLibraryList();
    }

    private static string? NormalizeDeckKeyToSongKey(string? rawKey)
    {
        if (string.IsNullOrWhiteSpace(rawKey)) return null;
        var trimmed = rawKey.Trim();
        var isMinor = trimmed.EndsWith("m", StringComparison.OrdinalIgnoreCase) &&
                      !trimmed.EndsWith("dim", StringComparison.OrdinalIgnoreCase);
        var rootPart = isMinor ? trimmed[..^1] : trimmed;
        if (!ChordVoicingEngine.TryParseChord(rootPart, out var parsed))
            return null;
        var pc = parsed.RootPitch;
        // Map minor key to its relative major OR keep standard key name if supported in KeyNames
        var candidate = MusicTheoryCatalog.NoteName(pc, MusicTheoryCatalog.PreferFlatsForTonic(pc)) + (isMinor ? "m" : "");
        if (KeyNames.Contains(candidate, StringComparer.OrdinalIgnoreCase))
            return KeyNames.First(k => string.Equals(k, candidate, StringComparison.OrdinalIgnoreCase));
        var majorPc = isMinor ? (pc + 3) % 12 : pc;
        var majorName = MusicTheoryCatalog.NoteName(majorPc, MusicTheoryCatalog.PreferFlatsForTonic(majorPc));
        return KeyNames.FirstOrDefault(k => string.Equals(k, majorName, StringComparison.OrdinalIgnoreCase)) ?? "C";
    }

    private static string FormatTimeShort(double seconds)
    {
        if (double.IsNaN(seconds) || double.IsInfinity(seconds) || seconds < 0)
            seconds = 0;
        var ts = TimeSpan.FromSeconds(seconds);
        return $"{(int)ts.TotalMinutes:00}:{ts.Seconds:00}";
    }
}
