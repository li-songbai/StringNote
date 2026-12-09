using System.Globalization;
using System.Windows;
using System.Windows.Controls.Primitives;
using System.Windows.Input;

namespace Xianpu.Desktop;

public partial class MainWindow
{
    protected override void OnPreviewKeyDown(KeyEventArgs e)
    {
        base.OnPreviewKeyDown(e);

        if (e.Key == Key.F2 && Keyboard.Modifiers == ModifierKeys.None && _selectedSong is not null && !_vm.IsPracticeMode && !_vm.IsTheoryMode)
        {
            if (!IsInlineLyricEditorOpen)
            {
                var focused = Keyboard.FocusedElement as DependencyObject;
                var inChordPopover = ChordPopover.IsOpen && ReferenceEquals(focused, InlineChordBox);
                if (focused is not TextBoxBase || inChordPopover)
                {
                    if (TriggerInlineLyricEditForCurrentSelection())
                    {
                        e.Handled = true;
                        return;
                    }
                }
            }
        }

        if (Keyboard.Modifiers == ModifierKeys.Control && Keyboard.FocusedElement is not TextBoxBase)
        {
            if (e.Key == Key.D1)
            {
                _vm.EnterEditModeCommand.Execute(null);
                e.Handled = true;
                return;
            }
            if (e.Key == Key.D2)
            {
                _vm.EnterPracticeModeCommand.Execute(null);
                e.Handled = true;
                return;
            }
            if (e.Key == Key.D3)
            {
                _vm.EnterDailyGymModeCommand.Execute(null);
                e.Handled = true;
                return;
            }
            if (e.Key == Key.D4)
            {
                _vm.EnterTranscribeModeCommand.Execute(null);
                e.Handled = true;
                return;
            }
            if (e.Key == Key.V && !IsInlineLyricEditorOpen && !ChordPopover.IsOpen)
            {
                if (TryHandleGlobalPasteImport())
                {
                    e.Handled = true;
                    return;
                }
            }
        }

        if (e.Key == Key.F5 && Keyboard.Modifiers == ModifierKeys.None && Keyboard.FocusedElement is not TextBoxBase)
        {
            _vm.TogglePracticeModeCommand.Execute(null);
            e.Handled = true;
            return;
        }

        if (e.Key == Key.F6 && Keyboard.Modifiers == ModifierKeys.None && Keyboard.FocusedElement is not TextBoxBase)
        {
            _vm.ToggleTheoryModeCommand.Execute(null);
            e.Handled = true;
            return;
        }

        if (e.Key == Key.F7 && Keyboard.Modifiers == ModifierKeys.None && Keyboard.FocusedElement is not TextBoxBase)
        {
            _vm.ToggleDailyGymModeCommand.Execute(null);
            e.Handled = true;
            return;
        }

        var isComboDropDownOpen = Keyboard.FocusedElement is DependencyObject foc &&
                                  IsInsideOpenComboBox(foc);

        if (e.Key == Key.Escape &&
            Keyboard.Modifiers == ModifierKeys.None &&
            !isComboDropDownOpen &&
            !IsInlineLyricEditorOpen &&
            !ChordPopover.IsOpen &&
            Keyboard.FocusedElement is not TextBoxBase)
        {
            var clearedMode = false;
            if (ContinuousPaintToggle?.IsChecked == true)
            {
                ContinuousPaintToggle.IsChecked = false;
                clearedMode = true;
            }
            if (LyricEditModeToggle?.IsChecked == true)
            {
                LyricEditModeToggle.IsChecked = false;
                clearedMode = true;
            }
            if (clearedMode)
            {
                ScoreSurface?.Focus();
                e.Handled = true;
                return;
            }
        }

        if (e.Key == Key.Space &&
            Keyboard.Modifiers == ModifierKeys.None &&
            !isComboDropDownOpen &&
            Keyboard.FocusedElement is not TextBoxBase)
        {
            if (_vm.IsTheoryMode)
            {
                if (TheoryStudio?.HandleSpaceKey() == true)
                {
                    e.Handled = true;
                    return;
                }
            }
            else if (_vm.IsPracticeMode && !ChordPopover.IsOpen)
            {
                if (HandlePracticeSpaceKey())
                {
                    e.Handled = true;
                    return;
                }
            }
            else if (_autoScrollEngaged &&
                !ChordPopover.IsOpen &&
                AutoScrollToggle is not null)
            {
                AutoScrollToggle.IsChecked = !(AutoScrollToggle.IsChecked == true);
                e.Handled = true;
                return;
            }
        }

        if ((e.Key == Key.R || e.Key == Key.Home) &&
            Keyboard.Modifiers == ModifierKeys.None &&
            !isComboDropDownOpen &&
            _vm.IsPracticeMode &&
            !ChordPopover.IsOpen &&
            Keyboard.FocusedElement is not TextBoxBase)
        {
            if (HandlePracticeJumpToLoopStart())
            {
                e.Handled = true;
                return;
            }
        }

        if (e.Key == Key.Enter &&
            Keyboard.Modifiers == ModifierKeys.None &&
            !isComboDropDownOpen &&
            _vm.IsTheoryMode &&
            Keyboard.FocusedElement is not TextBoxBase &&
            Keyboard.FocusedElement is not ButtonBase)
        {
            if (TheoryStudio?.HandleEnterKey() == true)
            {
                e.Handled = true;
                return;
            }
        }

        if (!_vm.IsTheoryMode &&
            (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control &&
            (Keyboard.Modifiers & ModifierKeys.Alt) == ModifierKeys.None)
        {
            // Keep native text undo/redo inside text inputs (TitleBox, search box, inline chord input, etc.)
            if (Keyboard.FocusedElement is TextBoxBase)
                return;

            if (e.Key == Key.Z)
            {
                if ((Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift)
                    PerformRedo();
                else
                    PerformUndo();
                e.Handled = true;
                return;
            }

            if (e.Key == Key.Y)
            {
                PerformRedo();
                e.Handled = true;
                return;
            }
        }
    }

    private void ResetUndoHistory(SongModel? song)
    {
        _vm.UndoManager.Reset(song);
        _vm.RefreshUndoState();
    }

    private void RecordUndoSnapshotIfChanged()
    {
        if (_initializing || _restoringUndo || _selectedSong is null)
            return;

        _vm.UndoManager.RecordIfChanged(_selectedSong);
        _vm.RefreshUndoState();
    }

    private void UpdateUndoRedoButtons()
    {
        _vm.RefreshUndoState();
    }

    private static bool IsInsideOpenComboBox(DependencyObject? source)
    {
        while (source is not null)
        {
            if (source is System.Windows.Controls.ComboBox { IsDropDownOpen: true })
                return true;
            source = GetVisualOrLogicalParent(source);
        }
        return false;
    }

    private void Undo_Click(object sender, RoutedEventArgs e) => PerformUndo();

    private void Redo_Click(object sender, RoutedEventArgs e) => PerformRedo();

    private void PerformUndo()
    {
        if (_selectedSong is null)
            return;
        if (_headerSaveDebounceTimer.IsEnabled)
        {
            _headerSaveDebounceTimer.Stop();
            RecordUndoSnapshotIfChanged();
        }
        if (!_vm.UndoManager.TryPopUndo(out var targetJson) || targetJson is null)
            return;

        ApplySongSnapshot(targetJson, "已撤销上一步谱面编辑。");
    }

    private void PerformRedo()
    {
        if (_selectedSong is null || !_vm.UndoManager.TryPopRedo(out var targetJson) || targetJson is null)
            return;

        ApplySongSnapshot(targetJson, "已重做上一步谱面编辑。");
    }

    private void ApplySongSnapshot(string snapshotJson, string statusMessage)
    {
        if (_selectedSong is null)
            return;

        var restored = LibraryStore.DeserializeSongSnapshot(snapshotJson);
        if (restored is null)
            return;

        _headerSaveDebounceTimer.Stop();
        StopMainScoreTabPreview();
        StopLineProgressionAudition();
        ChordPopover.IsOpen = false;
        HideInlineLyricOverlay();
        _restoringUndo = true;
        _initializing = true;
        try
        {
            _selectedSong.Title = restored.Title;
            _selectedSong.Artist = restored.Artist;
            _selectedSong.OriginalKey = restored.OriginalKey;
            _selectedSong.SelectedKey = restored.SelectedKey;
            _selectedSong.Capo = restored.Capo;
            _selectedSong.Bpm = restored.Bpm;
            _selectedSong.Category = restored.Category;
            _selectedSong.Favorite = restored.Favorite;
            _selectedSong.ChordDisplayMode = restored.ChordDisplayMode;
            _selectedSong.ColumnMode = restored.ColumnMode;
            _selectedSong.ShowChordGuide = restored.ShowChordGuide;
            _selectedSong.ShowTabSections = restored.ShowTabSections;

            _selectedSong.Lines.Clear();
            foreach (var line in restored.Lines)
                _selectedSong.Lines.Add(line);

            _selectedSong.TabSections.Clear();
            foreach (var section in restored.TabSections)
                _selectedSong.TabSections.Add(section);

            _vm.SyncBpmTextFromSelectedSong();
            ColumnModeBox.SelectedValue = _selectedSong.ColumnMode.ToString(CultureInfo.InvariantCulture);
            ChordDisplayBox.SelectedValue = string.IsNullOrWhiteSpace(_selectedSong.ChordDisplayMode) ? "name" : _selectedSong.ChordDisplayMode;
            SyncKeyAndCapoBoxesFromSong(_selectedSong);
            if (ChordGuideToggle is not null)
                ChordGuideToggle.IsChecked = _selectedSong.ShowChordGuide;
        }
        finally
        {
            _initializing = false;
            _restoringUndo = false;
        }

        UpdateFavoriteToggleVisual();
        UpdateCaptionTitle();
        ScoreSurface.SetSong(_selectedSong);
        UpdatePartArrangeButtonCue();
        RefreshQuickChordBar();
        RefreshCategoryOptions();
        RefreshLibraryList();
        UpdateActionStates();
        UpdateViewportScale();

        try
        {
            _selectedSong.UpdatedAt = DateTime.Now;
            _store.Save(_library);
        }
        catch
        {
            // Ignore transient background save errors
        }

        SetStatus(statusMessage);
    }

    private void Settings_Click(object sender, RoutedEventArgs e)
    {
        SettingsDialog.Show(this, _store, () => _library, ApplyReplacedLibrary, ApplyAudioVolumesFromSettings, SyncTrayAndPreferenceUi);
    }

    private void ApplyReplacedLibrary(LibraryData newLibrary, string statusMessage)
    {
        ChordPopover.IsOpen = false;
        _startupLoadFailed = false;
        _library = newLibrary;
        _library.Categories ??= [];
        _library.Songs ??= [];
        _library.CustomChordsByKey ??= new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
        _library.CustomChordShapes ??= [];
        _library.TheoryNotes ??= [];
        _library.CompletedTheoryLessons ??= [];
        _library.DrillBestBpms ??= new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        _library.DrillBpmHistory ??= new Dictionary<string, List<DrillBpmHistoryEntry>>(StringComparer.OrdinalIgnoreCase);
        _library.WorkoutLogs ??= [];
        _library.EarStatsByMode ??= new Dictionary<string, EarModeStat>(StringComparer.OrdinalIgnoreCase);
        ChordCatalog.LoadCustomData(_library.CustomChordsByKey, _library.CustomChordShapes);

        if (_library.Songs.Count == 0)
            _library.Songs.Add(CreateDemoSong());

        RefreshCategoryOptions();
        UpdateLibraryFilterButtons();
        var nextSong = _library.Songs.OrderByDescending(x => x.UpdatedAt).First();
        SelectSong(nextSong);
        TheoryStudio?.OnLibraryReplaced();
        SetStatus(statusMessage);
    }
}
