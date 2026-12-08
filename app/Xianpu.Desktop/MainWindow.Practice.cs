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
    private bool _practiceSliderDragging;
    private static readonly double[] PracticeSpeedSteps = [1.0, 0.85, 0.70, 0.55];

    private void BpmBox_LostFocus(object sender, RoutedEventArgs e)
    {
        if (_initializing || _selectedSong is null) return;
        var prevBpm = _selectedSong.Bpm;
        _vm.CommitBpmText();
        _headerSaveDebounceTimer.Stop();
        SaveLibraryQuietly();
        if (_playingTabSection is { } activeTab && _selectedSong.Bpm != prevBpm)
        {
            StopMainScoreTabPreview();
            ToggleMainScoreTabPreview(activeTab);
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

        var compactLyricsItem = new MenuItem { Header = "清理歌词冗余空格（紧凑排版）" };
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
            LoadPracticeBackingForCurrentSong();
            SetStatus("已进入「上琴练曲」（F5 / Ctrl+1 切回写谱，Space 启停滚屏，底部可绑定本曲原曲/伴奏 A–B 循环）。");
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
        SetStatus($"已切换全应用试听音色：{GuitarAudioService.GetToneDisplayName(tone)}。");
    }

    private void ApplySharedGuitarToneFromStudio(GuitarToneKind tone)
    {
        _scoreAudio.Tone = tone;
        GuitarAudioService.DefaultTone = tone;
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

    private void UpdatePracticeDockScrollVisual(bool active)
    {
        if (DockScrollIcon is not null)
        {
            DockScrollIcon.Symbol = active ? Wpf.Ui.Controls.SymbolRegular.Pause24 : Wpf.Ui.Controls.SymbolRegular.Play24;
            DockScrollIcon.Filled = active;
        }
        if (DockScrollText is not null)
            DockScrollText.Text = active ? "暂停滚屏 (Space)" : "滚屏 (Space)";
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

    private void MetronomeToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (MetronomeToggle is null) return;
        var active = MetronomeToggle.IsChecked == true;
        if (active)
        {
            _vm.CommitBpmText();
            var bpm = _selectedSong is { Bpm: >= 30 and <= 240 } ? _selectedSong.Bpm : 80;
            var isSyncedToTab = _playingTabSection is not null && _tabPreviewRendered is not null;
            var beats = isSyncedToTab ? _tabPreviewBeatsPerBar : _vm.Practice.CurrentBeatsPerBar;
            var effBpm = isSyncedToTab ? _tabPreviewBpm : bpm;
            var label = isSyncedToTab ? $"{_tabPreviewBeatsPerBar}/{_tabPreviewBeatDen}" : _vm.Practice.MetronomeMeterLabel;
            if (isSyncedToTab)
            {
                var elapsedMs = _scoreAudio.TryGetPlaybackPositionMs(out var audioMs)
                    ? audioMs
                    : (_tabPreviewClock?.Elapsed.TotalMilliseconds ?? 0.0);
                var beatMs = (60000.0 / Math.Max(24, _tabPreviewBpm)) * (4.0 / Math.Max(1, _tabPreviewBeatDen));
                _tabPreviewLastMetronomeBeat = (int)Math.Floor((elapsedMs + 8.0) / Math.Max(50.0, beatMs));
            }
            _metronome.Start(effBpm, beats, externalSync: isSyncedToTab);
            _vm.Practice.SetMetronomeRunning(effBpm);
            UpdatePracticeDockMetronomeVisual(active: true, beat: 1, beatsPerBar: beats, bpm: effBpm);
            SetStatus(isSyncedToTab
                ? $"节拍器已开启并与六线谱声卡锁拍同步：{effBpm} BPM（{label} 拍）。"
                : $"节拍器已开启：{effBpm} BPM（{label} 拍）。");
        }
        else
        {
            _metronome.Stop();
            _vm.Practice.SetMetronomeStopped();
            UpdatePracticeDockMetronomeVisual(active: false);
            SetStatus("节拍器已停止。");
        }
    }

    private void MetronomeMeter_Click(object sender, RoutedEventArgs e)
    {
        var (label, beats) = _vm.Practice.CycleMeter();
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
        _practiceDeck = new WinAudioDeckBackend();
        _practiceDeck.MediaReady += duration =>
        {
            Dispatcher.Invoke(() =>
            {
                if (PracticeAudioSlider is not null)
                    PracticeAudioSlider.Maximum = Math.Max(1.0, duration);
                RefreshPracticeAudioReadout();
            });
        };
        _practiceDeck.MediaEnded += () =>
        {
            Dispatcher.Invoke(() =>
            {
                if (_practiceLoopA.HasValue && _practiceLoopB.HasValue && _practiceLoopB.Value > _practiceLoopA.Value + 0.4)
                {
                    _practiceDeck.Seek(_practiceLoopA.Value);
                    _practiceDeck.Play();
                }
                else
                {
                    RefreshPracticeAudioReadout();
                }
            });
        };
        _practiceDeck.MediaError += err =>
        {
            Dispatcher.Invoke(() =>
            {
                RefreshPracticeAudioReadout();
                SetStatus($"伴奏播放异常：{err}");
            });
        };

        _practiceDeckTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(200) };
        _practiceDeckTimer.Tick += (_, _) => OnPracticeDeckTick();
    }

    private void LoadPracticeBackingForCurrentSong()
    {
        StopPracticeBackingAudio(closeMedia: true);
        _practiceTrack = null;
        _practiceLoopA = null;
        _practiceLoopB = null;
        _practiceSpeed = 1.0;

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
                    _practiceDeck!.Open(absPath, initialSpeed: _practiceSpeed, initialSeekSec: _practiceLoopA, autoPlay: false);
                }
            }
        }
        catch (Exception ex)
        {
            LibraryStore.AppendCrashLog("LoadPracticeBackingForCurrentSong", ex);
        }

        SyncPracticeBackingUi();
    }

    private void StopPracticeBackingAudio(bool closeMedia)
    {
        _practiceDeckTimer?.Stop();
        if (_practiceDeck is not null)
        {
            if (closeMedia)
                _practiceDeck.Close();
            else
                _practiceDeck.Pause();
        }
        RefreshPracticeAudioReadout();
    }

    private void DisposePracticeBackingAudio()
    {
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
        if (PracticeBackingBar is not null)
            PracticeBackingBar.Visibility = hasTrack ? Visibility.Visible : Visibility.Collapsed;
        if (PracticeAudioBindText is not null)
            PracticeAudioBindText.Text = hasTrack ? "更换伴奏" : "绑定伴奏";
        if (PracticeAudioTitleText is not null)
            PracticeAudioTitleText.Text = hasTrack ? _practiceTrack!.Title : "未绑定音频";
        if (PracticeAudioSpeedBtn is not null)
            PracticeAudioSpeedBtn.Content = $"{_practiceSpeed:0.00}x";

        var hasLoop = _practiceLoopA.HasValue || _practiceLoopB.HasValue;
        if (PracticeAudioSetABtn is not null)
            PracticeAudioSetABtn.Content = _practiceLoopA.HasValue ? $"A {FormatTimeShort(_practiceLoopA.Value)}" : "设A";
        if (PracticeAudioSetBBtn is not null)
            PracticeAudioSetBBtn.Content = _practiceLoopB.HasValue ? $"B {FormatTimeShort(_practiceLoopB.Value)}" : "设B";
        if (PracticeAudioClearABBtn is not null)
            PracticeAudioClearABBtn.Visibility = hasLoop ? Visibility.Visible : Visibility.Collapsed;

        RefreshPracticeAudioReadout();
    }

    private void RefreshPracticeAudioReadout()
    {
        if (PracticeAudioPlayBtn is not null)
        {
            var playing = _practiceDeck?.IsPlayingOrPending == true;
            PracticeAudioPlayBtn.Content = playing ? "⏸ 暂停" : "▶ 伴奏";
        }

        if (_practiceDeck is null || !_practiceDeck.HasMedia)
            return;

        var pos = _practiceDeck.PositionSeconds;
        var dur = _practiceDeck.DurationSeconds;
        if (PracticeAudioTimeText is not null)
            PracticeAudioTimeText.Text = $"{FormatTimeShort(pos)} / {FormatTimeShort(dur)}";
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

        _practiceDeck.PollTick();
        if (_practiceDeck.IsPlaying &&
            _practiceLoopA.HasValue && _practiceLoopB.HasValue &&
            _practiceLoopB.Value > _practiceLoopA.Value + 0.4)
        {
            if (_practiceDeck.PositionSeconds >= _practiceLoopB.Value)
                _practiceDeck.Seek(_practiceLoopA.Value);
        }

        RefreshPracticeAudioReadout();
    }

    private void PracticeAudioBind_Click(object sender, RoutedEventArgs e)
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
                SizeBytes: asset.SizeBytes);

            SqliteLibraryRepository.UpsertAudioDeckTrack(_store.LibraryPath, record);
            EnsurePracticeDeckInitialized();
            _practiceTrack = record;
            _practiceLoopA = null;
            _practiceLoopB = null;
            _practiceSpeed = 1.0;
            _practiceDeck!.Open(absPath, initialSpeed: 1.0, initialSeekSec: 0, autoPlay: true);
            _practiceDeckTimer?.Start();
            SyncPracticeBackingUi();
            var dedupHint = deduplicated ? "（已复用去重托管音频）" : "（已安全托管至本地音频库）";
            SetStatus($"已为《{_selectedSong.Title}》绑定跟练音频「{record.Title}」{dedupHint}。");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            AppDialogs.ShowError(this, "绑定伴奏音频失败", ex.Message);
        }
    }

    private void PracticeAudioPlayPause_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        if (_practiceDeck.IsPlayingOrPending)
        {
            _practiceDeck.Pause();
            _practiceDeckTimer?.Stop();
        }
        else
        {
            if (_practiceLoopA.HasValue && _practiceLoopB.HasValue &&
                _practiceLoopB.Value > _practiceLoopA.Value + 0.4 &&
                (_practiceDeck.PositionSeconds < _practiceLoopA.Value || _practiceDeck.PositionSeconds >= _practiceLoopB.Value))
            {
                _practiceDeck.Seek(_practiceLoopA.Value);
            }
            _practiceDeck.Play();
            _practiceDeckTimer?.Start();
        }
        RefreshPracticeAudioReadout();
    }

    private void PracticeAudioSpeed_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        var idx = Array.FindIndex(PracticeSpeedSteps, s => Math.Abs(s - _practiceSpeed) < 0.03);
        _practiceSpeed = PracticeSpeedSteps[(idx + 1) % PracticeSpeedSteps.Length];
        _practiceDeck.SpeedRatio = _practiceSpeed;
        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        SetStatus($"本曲跟练音频速度已切换为 {_practiceSpeed:0.00}x。");
    }

    private void PracticeAudioSetA_Click(object sender, RoutedEventArgs e)
    {
        if (_practiceDeck is null || !_practiceDeck.HasMedia) return;
        _practiceLoopA = Math.Max(0, _practiceDeck.PositionSeconds);
        if (_practiceLoopB.HasValue && _practiceLoopB.Value <= _practiceLoopA.Value + 0.4)
            _practiceLoopB = null;
        PersistPracticeBackingState();
        SyncPracticeBackingUi();
        SetStatus($"已设本曲跟练 A–B 循环起点 A = {FormatTimeShort(_practiceLoopA.Value)}。");
    }

    private void PracticeAudioSetB_Click(object sender, RoutedEventArgs e)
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
        _practiceDeck.Seek(_practiceLoopA.Value);
        if (!_practiceDeck.IsPlayingOrPending)
        {
            _practiceDeck.Play();
            _practiceDeckTimer?.Start();
        }
        SetStatus($"已开启本曲跟练 A–B 循环：{FormatTimeShort(_practiceLoopA.Value)} → {FormatTimeShort(_practiceLoopB.Value)}。");
    }

    private void PracticeAudioClearAB_Click(object sender, RoutedEventArgs e)
    {
        _practiceLoopA = null;
        _practiceLoopB = null;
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
            _practiceDeck.Seek(PracticeAudioSlider.Value);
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
