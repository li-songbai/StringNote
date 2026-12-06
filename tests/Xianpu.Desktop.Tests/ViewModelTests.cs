using Xianpu.Desktop;
using Xianpu.Desktop.Services;
using Xianpu.Desktop.ViewModels;
using Xunit;

namespace Xianpu.Desktop.Tests;

public sealed class ViewModelTests
{
    [Fact]
    public void SongUndoManager_UndoRedoAndMaxCap_WorkDeterministically()
    {
        var undo = new SongUndoManager(maxSteps: 3);
        var song = new SongModel { Title = "V0", Bpm = 80 };
        undo.Reset(song);

        Assert.False(undo.CanUndo);
        Assert.False(undo.CanRedo);

        // Recording identical state (only UpdatedAt changed) should not push an undo step
        song.UpdatedAt = DateTime.Now.AddMinutes(1);
        Assert.False(undo.RecordIfChanged(song));
        Assert.False(undo.CanUndo);

        for (var i = 1; i <= 4; i++)
        {
            song.Title = $"V{i}";
            Assert.True(undo.RecordIfChanged(song));
        }

        // Max cap is 3
        Assert.Equal(3, undo.UndoCount);
        Assert.True(undo.TryPopUndo(out var snap3));
        Assert.Equal("V3", LibraryStore.DeserializeSongSnapshot(snap3!)?.Title);
        Assert.True(undo.CanRedo);

        Assert.True(undo.TryPopRedo(out var snap4));
        Assert.Equal("V4", LibraryStore.DeserializeSongSnapshot(snap4!)?.Title);
        Assert.False(undo.CanRedo);
    }

    [Fact]
    public void MainViewModel_FilteringAndDuplicateAndCommands_WorkWithoutWindow()
    {
        var vm = new MainViewModel();
        var s1 = new SongModel
        {
            Title = "晴天",
            Artist = "周杰伦",
            SelectedKey = "G",
            Category = "流行",
            Favorite = true,
            Bpm = 74,
            Lines = [new LyricLine { Text = "故事的小黄花" }]
        };
        var s2 = new SongModel
        {
            Title = "成都",
            Artist = "赵雷",
            SelectedKey = "C",
            Category = "民谣",
            Favorite = false,
            Bpm = 68,
            Lines = [new LyricLine { Text = "让我掉下眼泪的" }]
        };
        vm.Library.Songs.Add(s1);
        vm.Library.Songs.Add(s2);

        vm.SearchQuery = "赵雷";
        var byArtist = vm.ComputeFilteredSongs();
        Assert.Single(byArtist);
        Assert.Equal("成都", byArtist[0].Title);

        vm.SearchQuery = "小黄花";
        var byLyric = vm.ComputeFilteredSongs();
        Assert.Single(byLyric);
        Assert.Equal("晴天", byLyric[0].Title);

        vm.SearchQuery = "";
        vm.FavoritesOnly = true;
        var byFav = vm.ComputeFilteredSongs();
        Assert.Single(byFav);
        Assert.Equal("晴天", byFav[0].Title);

        var dup = MainViewModel.CreateDuplicateSong(s1);
        Assert.NotEqual(s1.Id, dup.Id);
        Assert.Equal("周杰伦", dup.Artist);
        Assert.Equal(74, dup.Bpm);
        Assert.Equal("晴天 (副本)", dup.Title);

        Assert.False(vm.IsPracticeMode);
        Assert.False(vm.IsTheoryMode);
        vm.TogglePracticeModeCommand.Execute(null);
        Assert.True(vm.IsPracticeMode);
        Assert.False(vm.IsTheoryMode);
        vm.EnterTheoryModeCommand.Execute(null);
        Assert.True(vm.IsTheoryMode);
        Assert.False(vm.IsPracticeMode);
        vm.ToggleTheoryModeCommand.Execute(null);
        Assert.False(vm.IsTheoryMode);
        Assert.False(vm.IsPracticeMode);
        vm.EnterTheoryModeCommand.Execute(null);
        vm.EnterEditModeCommand.Execute(null);
        Assert.False(vm.IsPracticeMode);
        Assert.False(vm.IsTheoryMode);

        // UndoCommand / RedoCommand CanExecute reactivity
        vm.UndoManager.Reset(s1);
        vm.RefreshUndoState();
        Assert.False(vm.UndoCommand.CanExecute(null));

        s1.Bpm = 80;
        vm.UndoManager.RecordIfChanged(s1);
        vm.RefreshUndoState();
        Assert.True(vm.UndoCommand.CanExecute(null));

        var undoInvoked = false;
        vm.UndoRequested += () => undoInvoked = true;
        vm.UndoCommand.Execute(null);
        Assert.True(undoInvoked);
    }

    [Fact]
    public void PracticeViewModel_CyclesMetersAndUpdatesBeatState()
    {
        var practice = new PracticeViewModel();
        Assert.Equal("4/4", practice.MetronomeMeterLabel);
        Assert.Equal(4, practice.CurrentBeatsPerBar);

        var next = practice.CycleMeter();
        Assert.Equal(("3/4", 3), next);
        Assert.Equal("3/4", practice.MetronomeMeterLabel);

        practice.SetMetronomeRunning(96);
        Assert.True(practice.IsMetronomeActive);
        Assert.Equal("■ 96", practice.MetronomeButtonText);

        practice.UpdateBeat(1, 3, 96);
        Assert.Equal("● 1/3", practice.MetronomeBeatText);
        Assert.True(practice.IsAccentBeat);

        practice.SetMetronomeStopped();
        Assert.False(practice.IsMetronomeActive);
        Assert.Equal("♩ 节拍器", practice.MetronomeButtonText);
        Assert.Equal("", practice.MetronomeBeatText);
    }

    [Fact]
    public void MainViewModel_DialogCommandsAndBpmBinding_WorkWithoutWindow()
    {
        var fakeDialogs = new FakeDialogService
        {
            NextPromptResult = "演出必弹",
            NextConfirmResult = true
        };
        var vm = new MainViewModel();
        vm.AttachDialogService(fakeDialogs);

        var song = new SongModel { Title = "旧歌名", Category = "民谣", Bpm = 72 };
        vm.Library.Songs.Add(song);
        vm.SelectedSong = song;
        vm.SyncBpmTextFromSelectedSong();
        Assert.Equal("72", vm.BpmText);

        // Two-way BpmText updates SelectedSong.Bpm and clamps on commit
        vm.BpmText = "128";
        Assert.Equal(128, song.Bpm);
        vm.BpmText = "999";
        vm.CommitBpmText();
        Assert.Equal(240, song.Bpm);
        Assert.Equal("240", vm.BpmText);

        var filterEvents = 0;
        vm.FilterStateChanged += () => filterEvents++;

        // AddCategoryCommand via IDialogService
        vm.AddCategoryCommand.Execute(null);
        Assert.Contains("演出必弹", vm.Library.Categories);
        Assert.Equal("演出必弹", song.Category);
        Assert.Equal(1, filterEvents);

        // RenameSelectedSongCommand via IDialogService
        fakeDialogs.NextPromptResult = "新歌名";
        vm.RenameSelectedSongCommand.Execute(null);
        Assert.Equal("新歌名", song.Title);
        Assert.Equal("· 新歌名", vm.CaptionSongTitle);
        Assert.Equal(2, filterEvents);

        // ToggleFavoriteCommand
        vm.ToggleFavoriteCommand.Execute(null);
        Assert.True(song.Favorite);
        Assert.Equal(3, filterEvents);

        // DeleteSelectedSongCommand removes song and creates replacement when library becomes empty
        SongModel? selectedNext = null;
        vm.SelectSongRequested += s => selectedNext = s;
        vm.DeleteSelectedSongCommand.Execute(null);
        Assert.NotNull(selectedNext);
        Assert.DoesNotContain(song, vm.Library.Songs);
        Assert.Single(vm.Library.Songs);
        Assert.Equal(4, filterEvents);
    }

    [Fact]
    public void MainViewModel_FourWorkbenches_StaySynchronizedAcrossCommandsAndLegacyFlags()
    {
        var vm = new MainViewModel();
        var history = new List<WorkspaceMode>();
        vm.WorkspaceModeChanged += m => history.Add(m);

        Assert.Equal(WorkspaceMode.Edit, vm.ActiveWorkspace);
        Assert.False(vm.IsPracticeMode);
        Assert.False(vm.IsTheoryMode);

        // Ctrl+2 / Practice
        vm.EnterPracticeModeCommand.Execute(null);
        Assert.Equal(WorkspaceMode.Practice, vm.ActiveWorkspace);
        Assert.True(vm.IsPracticeMode);
        Assert.False(vm.IsTheoryMode);

        // Ctrl+3 / DailyGym
        vm.EnterDailyGymModeCommand.Execute(null);
        Assert.Equal(WorkspaceMode.DailyGym, vm.ActiveWorkspace);
        Assert.False(vm.IsPracticeMode);
        Assert.True(vm.IsTheoryMode);

        // Ctrl+4 / Transcribe & Fretboard
        vm.EnterTranscribeModeCommand.Execute(null);
        Assert.Equal(WorkspaceMode.Transcribe, vm.ActiveWorkspace);
        Assert.False(vm.IsPracticeMode);
        Assert.True(vm.IsTheoryMode);

        // F6 toggle returns to Edit
        vm.ToggleTheoryModeCommand.Execute(null);
        Assert.Equal(WorkspaceMode.Edit, vm.ActiveWorkspace);
        Assert.False(vm.IsPracticeMode);
        Assert.False(vm.IsTheoryMode);

        // F7 toggle enters DailyGym then returns to Edit
        vm.ToggleDailyGymModeCommand.Execute(null);
        Assert.Equal(WorkspaceMode.DailyGym, vm.ActiveWorkspace);
        vm.ToggleDailyGymModeCommand.Execute(null);
        Assert.Equal(WorkspaceMode.Edit, vm.ActiveWorkspace);

        Assert.Equal(
            [WorkspaceMode.Practice, WorkspaceMode.DailyGym, WorkspaceMode.Transcribe, WorkspaceMode.Edit, WorkspaceMode.DailyGym, WorkspaceMode.Edit],
            history);
    }

    private sealed class FakeDialogService : IDialogService
    {
        public string? NextPromptResult { get; set; }
        public bool NextConfirmResult { get; set; } = true;

        public void ShowInfo(string title, string message, string? actionLabel = null, Action? actionCallback = null) { }
        public void ShowError(string title, string message) { }
        public bool Confirm(string title, string message, string confirmText = "确定", bool isDanger = false) => NextConfirmResult;
        public string? PromptSingleLine(string title, string label, string initial = "") => NextPromptResult;
        public string? PromptLyrics(string title, string label, string initial = "", double height = 360) => NextPromptResult;
        public string? PickOpenFile(string title, string filter) => null;
        public string? PickSaveFile(string title, string filter, string defaultFileName) => null;
    }
}
