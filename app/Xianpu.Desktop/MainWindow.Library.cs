using Microsoft.Win32;
using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace Xianpu.Desktop;

public partial class MainWindow
{
    private const string SongDragFormat = "StringNote.SongModel";
    private const string UncategorizedLabel = "未分类";

    private SongModel? _contextMenuTargetSong;
    private SongModel? _dragCandidateSong;
    private Point _dragStartPoint;
    private bool _isDraggingSong;

    private static readonly SolidColorBrush ChipIdleBg = new(Color.FromRgb(255, 255, 255));
    private static readonly SolidColorBrush ChipIdleBorder = new(Color.FromRgb(228, 228, 231));
    private static readonly SolidColorBrush ChipIdleFg = new(Color.FromRgb(63, 63, 70));
    private static readonly SolidColorBrush ChipActiveBg = new(Color.FromRgb(238, 246, 241));
    private static readonly SolidColorBrush ChipActiveBorder = new(Color.FromRgb(35, 107, 70));
    private static readonly SolidColorBrush ChipActiveFg = new(Color.FromRgb(27, 84, 55));
    private static readonly SolidColorBrush ChipDropBg = new(Color.FromRgb(215, 239, 226));
    private static readonly SolidColorBrush ChipFavActiveBg = new(Color.FromRgb(254, 243, 199));
    private static readonly SolidColorBrush ChipFavActiveBorder = new(Color.FromRgb(217, 119, 6));
    private static readonly SolidColorBrush ChipFavActiveFg = new(Color.FromRgb(180, 83, 9));
    private static readonly SolidColorBrush ChipCountMutedFg = new(Color.FromRgb(161, 161, 170));

    private void LibraryToggle_Changed(object sender, RoutedEventArgs e)
    {
        if (LibraryDrawer is null || LibraryColumn is null || LibraryToggle is null) return;
        var open = LibraryToggle.IsChecked == true;
        if (!open && LibraryColumn.ActualWidth > 100)
            _savedLibraryWidth = Math.Clamp(LibraryColumn.ActualWidth, 180, 420);

        LibraryDrawer.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
        LibraryColumn.MinWidth = open ? 170 : 0;
        LibraryColumn.Width = open ? new GridLength(_savedLibraryWidth) : new GridLength(0);
        if (SplitterColumn is not null)
            SplitterColumn.Width = open ? new GridLength(5) : new GridLength(0);
        if (WorkspaceSplitter is not null)
            WorkspaceSplitter.Visibility = open ? Visibility.Visible : Visibility.Collapsed;

        UpdateViewportScale();
        Dispatcher.BeginInvoke(DispatcherPriority.Loaded, UpdateViewportScale);
    }

    private void RefreshCategoryOptions()
    {
        if (LibraryCategoryChipsPanel is null) return;

        LibraryData.EnsureDefaultCategories(_library.Categories);

        foreach (var song in _library.Songs)
        {
            var cat = song.Category?.Trim();
            if (!string.IsNullOrWhiteSpace(cat) && cat != UncategorizedLabel &&
                !_library.Categories.Any(c => string.Equals(c, cat, StringComparison.OrdinalIgnoreCase)))
            {
                _library.Categories.Add(cat);
            }
        }

        // Validate current filter still exists
        var activeCat = _vm.SelectedCategoryFilter;
        var hasUncategorized = _library.Songs.Any(s =>
            string.IsNullOrWhiteSpace(s.Category) ||
            string.Equals(s.Category.Trim(), UncategorizedLabel, StringComparison.Ordinal));
        if (!string.Equals(activeCat, AllCategoriesLabel, StringComparison.Ordinal) &&
            !(string.Equals(activeCat, UncategorizedLabel, StringComparison.Ordinal) && hasUncategorized) &&
            !_library.Categories.Any(c => string.Equals(c, activeCat, StringComparison.OrdinalIgnoreCase)))
        {
            _vm.SelectedCategoryFilter = AllCategoriesLabel;
            activeCat = AllCategoriesLabel;
        }

        LibraryCategoryChipsPanel.Children.Clear();

        // 1. "全部" chip
        var isAllSelected = !_favoritesOnly && string.Equals(activeCat, AllCategoriesLabel, StringComparison.Ordinal);
        LibraryCategoryChipsPanel.Children.Add(CreateCategoryChip(
            label: "全部",
            count: _library.Songs.Count,
            isSelected: isAllSelected,
            isFavoriteChip: false,
            dropCategory: null,
            isFavoriteDrop: false,
            toolTip: "显示全部曲谱",
            onClick: () =>
            {
                _favoritesOnly = false;
                _vm.SelectedCategoryFilter = AllCategoriesLabel;
                RefreshCategoryOptions();
                RefreshLibraryList();
            }));

        // 2. "★ 收藏" chip (also accepts drag-and-drop to favorite a song!)
        var favCount = _library.Songs.Count(s => s.Favorite);
        LibraryCategoryChipsPanel.Children.Add(CreateCategoryChip(
            label: "★ 收藏",
            count: favCount,
            isSelected: _favoritesOnly,
            isFavoriteChip: true,
            dropCategory: null,
            isFavoriteDrop: true,
            toolTip: "点击筛选收藏曲谱；也可把曲谱拖到这里加入收藏",
            onClick: () =>
            {
                _favoritesOnly = !_favoritesOnly;
                if (_favoritesOnly)
                    _vm.SelectedCategoryFilter = AllCategoriesLabel;
                RefreshCategoryOptions();
                RefreshLibraryList();
            }));

        // 3. All categories (default 3 protected + user custom categories deletable/renamable)
        foreach (var cat in _library.Categories)
        {
            var capturedCat = cat;
            var isProtected = LibraryData.IsDefaultCategory(capturedCat);
            var count = _library.Songs.Count(s => string.Equals((s.Category ?? "").Trim(), capturedCat, StringComparison.OrdinalIgnoreCase));
            var selected = !_favoritesOnly && string.Equals(activeCat, capturedCat, StringComparison.OrdinalIgnoreCase);

            LibraryCategoryChipsPanel.Children.Add(CreateCategoryChip(
                label: capturedCat,
                count: count,
                isSelected: selected,
                isFavoriteChip: false,
                dropCategory: capturedCat,
                isFavoriteDrop: false,
                toolTip: isProtected
                    ? $"点击筛选「{capturedCat}」；也可把下方曲谱拖到这里归入该分类（默认分类不可删除）"
                    : $"点击筛选「{capturedCat}」；拖入曲谱可归类，点 × 或右键可重命名/删除",
                onClick: () =>
                {
                    _favoritesOnly = false;
                    _vm.SelectedCategoryFilter = selected ? AllCategoriesLabel : capturedCat;
                    RefreshCategoryOptions();
                    RefreshLibraryList();
                },
                canManage: !isProtected && !_vm.IsPracticeMode,
                onDelete: () => DeleteCustomCategory(capturedCat),
                onRename: () => RenameCustomCategory(capturedCat)));
        }

        // 4. "未分类" chip (only shown when there are uncategorized songs)
        if (hasUncategorized)
        {
            var uncatCount = _library.Songs.Count(s =>
                string.IsNullOrWhiteSpace(s.Category) ||
                string.Equals(s.Category.Trim(), UncategorizedLabel, StringComparison.Ordinal));
            var selected = !_favoritesOnly && string.Equals(activeCat, UncategorizedLabel, StringComparison.Ordinal);

            LibraryCategoryChipsPanel.Children.Add(CreateCategoryChip(
                label: UncategorizedLabel,
                count: uncatCount,
                isSelected: selected,
                isFavoriteChip: false,
                dropCategory: UncategorizedLabel,
                isFavoriteDrop: false,
                toolTip: "点击筛选未分类曲谱；把曲谱拖到这里可移出分类",
                onClick: () =>
                {
                    _favoritesOnly = false;
                    _vm.SelectedCategoryFilter = selected ? AllCategoriesLabel : UncategorizedLabel;
                    RefreshCategoryOptions();
                    RefreshLibraryList();
                }));
        }

        // 5. "+ 新建分类" chip (hidden in Practice Mode)
        if (!_vm.IsPracticeMode)
        {
            var addChip = new Border
            {
                Background = Brushes.Transparent,
                BorderBrush = ChipIdleBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(11),
                Padding = new Thickness(7, 2.5, 7, 2.5),
                Margin = new Thickness(0, 0, 4, 4),
                Cursor = Cursors.Hand,
                ToolTip = "新建自定义分类（不会修改当前曲谱分类）",
                Child = new TextBlock
                {
                    Text = "+ 分类",
                    FontSize = 11,
                    Foreground = AppDialogs.MutedBrush,
                    VerticalAlignment = VerticalAlignment.Center
                }
            };
            addChip.MouseEnter += (_, _) =>
            {
                addChip.Background = ChipIdleBg;
                addChip.BorderBrush = ChipActiveBorder;
            };
            addChip.MouseLeave += (_, _) =>
            {
                addChip.Background = Brushes.Transparent;
                addChip.BorderBrush = ChipIdleBorder;
            };
            addChip.MouseLeftButtonUp += (_, e) =>
            {
                e.Handled = true;
                AddEmptyCategoryOnly();
            };
            LibraryCategoryChipsPanel.Children.Add(addChip);
        }
    }

    private Border CreateCategoryChip(
        string label,
        int count,
        bool isSelected,
        bool isFavoriteChip,
        string? dropCategory,
        bool isFavoriteDrop,
        string toolTip,
        Action onClick,
        bool canManage = false,
        Action? onDelete = null,
        Action? onRename = null)
    {
        var normalBg = isSelected
            ? (isFavoriteChip ? ChipFavActiveBg : ChipActiveBg)
            : ChipIdleBg;
        var normalBorder = isSelected
            ? (isFavoriteChip ? ChipFavActiveBorder : ChipActiveBorder)
            : ChipIdleBorder;
        var normalFg = isSelected
            ? (isFavoriteChip ? ChipFavActiveFg : ChipActiveFg)
            : ChipIdleFg;

        var labelText = new TextBlock
        {
            Text = label,
            FontSize = 11,
            FontWeight = isSelected ? FontWeights.SemiBold : FontWeights.Normal,
            Foreground = normalFg,
            VerticalAlignment = VerticalAlignment.Center
        };

        var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        row.Children.Add(labelText);

        if (count > 0)
        {
            row.Children.Add(new TextBlock
            {
                Text = count.ToString(CultureInfo.InvariantCulture),
                FontSize = 10,
                FontWeight = FontWeights.SemiBold,
                Foreground = isSelected ? normalFg : ChipCountMutedFg,
                Margin = new Thickness(4, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            });
        }

        Border? deleteBadge = null;
        TextBlock? deleteText = null;
        if (canManage && onDelete is not null)
        {
            deleteText = new TextBlock
            {
                Text = "×",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = ChipCountMutedFg,
                VerticalAlignment = VerticalAlignment.Center,
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, -1, 0, 0)
            };
            deleteBadge = new Border
            {
                Width = 14,
                Height = 14,
                CornerRadius = new CornerRadius(7),
                Background = Brushes.Transparent,
                Margin = new Thickness(3, 0, -3, 0),
                Cursor = Cursors.Hand,
                Opacity = 0.60,
                ToolTip = $"删除自定义分类「{label}」",
                Child = deleteText
            };
            deleteBadge.MouseEnter += (_, _) =>
            {
                deleteBadge.Opacity = 1.0;
                deleteBadge.Background = new SolidColorBrush(Color.FromRgb(254, 226, 226));
                deleteText.Foreground = AppDialogs.DangerBrush;
            };
            deleteBadge.MouseLeave += (_, _) =>
            {
                deleteBadge.Opacity = 0.60;
                deleteBadge.Background = Brushes.Transparent;
                deleteText.Foreground = ChipCountMutedFg;
            };
            deleteBadge.MouseLeftButtonUp += (_, e) =>
            {
                e.Handled = true;
                onDelete();
            };
            row.Children.Add(deleteBadge);
        }

        var chip = new Border
        {
            Background = normalBg,
            BorderBrush = normalBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(11),
            Padding = new Thickness(8, 3, 8, 3),
            Margin = new Thickness(0, 0, 4, 4),
            Cursor = Cursors.Hand,
            ToolTip = toolTip,
            AllowDrop = dropCategory is not null || isFavoriteDrop,
            Child = row
        };

        if (canManage && (onRename is not null || onDelete is not null))
        {
            var ctxMenu = new ContextMenu();
            if (onRename is not null)
            {
                var renameItem = new MenuItem { Header = "重命名分类…" };
                renameItem.Click += (_, _) => onRename();
                ctxMenu.Items.Add(renameItem);
            }
            if (onDelete is not null)
            {
                var delItem = new MenuItem { Header = $"删除分类「{label}」", Foreground = AppDialogs.DangerBrush };
                delItem.Click += (_, _) => onDelete();
                ctxMenu.Items.Add(delItem);
            }
            chip.ContextMenu = ctxMenu;
        }

        void RestoreVisual()
        {
            chip.Background = normalBg;
            chip.BorderBrush = normalBorder;
            chip.BorderThickness = new Thickness(1);
            labelText.Foreground = normalFg;
            if (deleteBadge is not null)
                deleteBadge.Opacity = 0.60;
        }

        chip.MouseEnter += (_, _) =>
        {
            if (!isSelected)
                chip.BorderBrush = isFavoriteChip ? ChipFavActiveBorder : ChipActiveBorder;
            if (deleteBadge is not null)
                deleteBadge.Opacity = 0.92;
        };
        chip.MouseLeave += (_, _) => RestoreVisual();
        chip.MouseLeftButtonUp += (_, e) =>
        {
            e.Handled = true;
            onClick();
        };

        if (chip.AllowDrop)
        {
            chip.DragEnter += (_, e) =>
            {
                if (e.Data.GetDataPresent(SongDragFormat))
                {
                    e.Effects = DragDropEffects.Move;
                    chip.Background = isFavoriteDrop ? ChipFavActiveBg : ChipDropBg;
                    chip.BorderBrush = isFavoriteDrop ? ChipFavActiveBorder : ChipActiveBorder;
                    chip.BorderThickness = new Thickness(1.5);
                    labelText.Foreground = isFavoriteDrop ? ChipFavActiveFg : ChipActiveFg;
                }
                else
                {
                    e.Effects = DragDropEffects.None;
                }
                e.Handled = true;
            };
            chip.DragOver += (_, e) =>
            {
                e.Effects = e.Data.GetDataPresent(SongDragFormat) ? DragDropEffects.Move : DragDropEffects.None;
                e.Handled = true;
            };
            chip.DragLeave += (_, _) => RestoreVisual();
            chip.Drop += (_, e) =>
            {
                RestoreVisual();
                if (!e.Data.GetDataPresent(SongDragFormat) || e.Data.GetData(SongDragFormat) is not SongModel droppedSong)
                    return;

                e.Handled = true;
                if (isFavoriteDrop)
                {
                    if (!droppedSong.Favorite)
                    {
                        droppedSong.Favorite = true;
                        droppedSong.UpdatedAt = DateTime.Now;
                        SaveLibraryQuietly();
                        UpdateFavoriteToggleVisual();
                        RefreshCategoryOptions();
                        RefreshLibraryList();
                    }
                    SetStatus($"已将《{droppedSong.Title}》加入收藏。");
                }
                else if (dropCategory is not null)
                {
                    MoveSongToCategory(droppedSong, dropCategory);
                }
            };
        }

        return chip;
    }

    private void RefreshLibraryList()
    {
        if (LibrarySongList is null) return;

        var query = LibrarySearchBox?.Text?.Trim() ?? "";
        if (LibrarySearchPlaceholder is not null)
            LibrarySearchPlaceholder.Visibility = string.IsNullOrEmpty(query) ? Visibility.Visible : Visibility.Collapsed;

        _vm.ComputeFilteredSongs();
        SyncLibraryListSelection();
    }

    private void SyncLibraryListSelection()
    {
        if (LibrarySongList is null) return;
        var prevInit = _initializing;
        _initializing = true;
        LibrarySongList.SelectedItem = _selectedSong is not null && _vm.FilteredSongs.Contains(_selectedSong) ? _selectedSong : null;
        _initializing = prevInit;
    }

    private void LibrarySongList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_initializing) return;
        if (LibrarySongList.SelectedItem is SongModel song && !ReferenceEquals(song, _selectedSong))
        {
            SelectSong(song);
            SetStatus($"已切换到曲谱《{song.Title}》。");
        }
    }

    private void LibrarySongList_PreviewMouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        _dragStartPoint = e.GetPosition(LibrarySongList);
        _dragCandidateSong = FindSongFromVisualSource(e.OriginalSource as DependencyObject);
    }

    private void LibrarySongList_PreviewMouseMove(object sender, MouseEventArgs e)
    {
        if (_isDraggingSong || _dragCandidateSong is null || e.LeftButton != MouseButtonState.Pressed)
            return;

        var pos = e.GetPosition(LibrarySongList);
        if (Math.Abs(pos.X - _dragStartPoint.X) < SystemParameters.MinimumHorizontalDragDistance &&
            Math.Abs(pos.Y - _dragStartPoint.Y) < SystemParameters.MinimumVerticalDragDistance)
        {
            return;
        }

        var song = _dragCandidateSong;
        _dragCandidateSong = null;
        _isDraggingSong = true;
        try
        {
            SetStatus($"正在拖动《{song.Title}》：松开到上方任意分类标签即可移动归类…");
            var data = new DataObject(SongDragFormat, song);
            DragDrop.DoDragDrop(LibrarySongList, data, DragDropEffects.Move);
        }
        finally
        {
            _isDraggingSong = false;
        }
    }

    private void LibrarySongList_PreviewMouseRightButtonDown(object sender, MouseButtonEventArgs e)
    {
        _contextMenuTargetSong = FindSongFromVisualSource(e.OriginalSource as DependencyObject);
        if (_contextMenuTargetSong is not null && !ReferenceEquals(_contextMenuTargetSong, _selectedSong))
            LibrarySongList.SelectedItem = _contextMenuTargetSong;
    }

    private SongModel? FindSongFromVisualSource(DependencyObject? source)
    {
        var current = source;
        while (current is not null && !ReferenceEquals(current, LibrarySongList))
        {
            if (current is ListBoxItem item && item.DataContext is SongModel song)
                return song;
            current = GetVisualOrLogicalParent(current);
        }
        return null;
    }

    private void LibrarySongList_ContextMenuOpening(object sender, ContextMenuEventArgs e)
    {
        var menu = LibrarySongList?.ContextMenu;
        if (menu is null)
            return;

        // Keyboard context menu (CursorLeft < 0) acts on current selection; mouse right-click requires hitting a song row
        var targetSong = _contextMenuTargetSong ?? (e.CursorLeft < 0 && e.CursorTop < 0 ? _selectedSong : null);
        _contextMenuTargetSong = null;

        if (targetSong is null)
        {
            e.Handled = true;
            return;
        }

        if (!ReferenceEquals(targetSong, _selectedSong))
            SelectSong(targetSong);

        menu.Items.Clear();

        var renameItem = CreateSongContextMenuItem("重命名…", Wpf.Ui.Controls.SymbolRegular.Edit24);
        renameItem.Click += RenameSong_Click;
        menu.Items.Add(renameItem);

        var moveItem = CreateSongContextMenuItem("移动到分类…", Wpf.Ui.Controls.SymbolRegular.Folder24);
        moveItem.Click += (_, _) => ShowMoveSongCategoryDialog(targetSong);
        menu.Items.Add(moveItem);

        var favItem = CreateSongContextMenuItem(
            targetSong.Favorite ? "取消收藏" : "收藏曲谱",
            Wpf.Ui.Controls.SymbolRegular.Star24,
            iconBrush: targetSong.Favorite ? ChipFavActiveBorder : null);
        favItem.Click += ToggleSelectedFavorite_Click;
        menu.Items.Add(favItem);

        var shareTokenItem = CreateSongContextMenuItem("复制隐形口令分享（2 行无乱码）", Wpf.Ui.Controls.SymbolRegular.Share24);
        shareTokenItem.Click += (_, _) =>
        {
            if (ReferenceEquals(targetSong, _selectedSong))
                CommitFields();
            CopyShareTokenForSong(targetSong);
        };
        menu.Items.Add(shareTokenItem);

        var shareCardItem = CreateSongContextMenuItem("生成曲谱名片卡（二维码）…", Wpf.Ui.Controls.SymbolRegular.Image24);
        shareCardItem.Click += (_, _) =>
        {
            if (ReferenceEquals(targetSong, _selectedSong))
                CommitFields();
            ShowShareCardDialogForSong(targetSong);
        };
        menu.Items.Add(shareCardItem);

        var dupItem = CreateSongContextMenuItem("复制副本", Wpf.Ui.Controls.SymbolRegular.Copy24);
        dupItem.Click += DuplicateSong_Click;
        menu.Items.Add(dupItem);

        menu.Items.Add(new Separator());

        var lyricsItem = CreateSongContextMenuItem("批量编辑歌词…", Wpf.Ui.Controls.SymbolRegular.Document24);
        lyricsItem.Click += EditAllLyrics_Click;
        menu.Items.Add(lyricsItem);

        var compactItem = CreateSongContextMenuItem("一键紧凑排版（去空格 + 智能合句）", Wpf.Ui.Controls.SymbolRegular.Sparkle24);
        compactItem.Click += CompactSongLyrics_Click;
        menu.Items.Add(compactItem);

        var exportItem = CreateSongContextMenuItem("导出可编辑谱子 (.xianpu.json)…", Wpf.Ui.Controls.SymbolRegular.ArrowDownload24);
        exportItem.Click += SaveProject_Click;
        menu.Items.Add(exportItem);

        if (Services.PracticePackService.TryResolveBoundBacking(_store, targetSong.Id) is { } boundBacking)
        {
            var packSize = Services.PracticePackService.FormatSizeLabel(boundBacking.SizeBytes);
            var packItem = CreateSongContextMenuItem($"导出伴奏练琴包 (.xianpu.zip · 约 {packSize})…", Wpf.Ui.Controls.SymbolRegular.Headphones24);
            packItem.Click += (_, _) => _ = ExportPracticePackForSongAsync(targetSong);
            menu.Items.Add(packItem);
        }

        menu.Items.Add(new Separator());

        var deleteItem = CreateSongContextMenuItem("删除曲谱", Wpf.Ui.Controls.SymbolRegular.Delete24, iconBrush: AppDialogs.DangerBrush);
        deleteItem.Foreground = AppDialogs.DangerBrush;
        deleteItem.Click += DeleteSong_Click;
        menu.Items.Add(deleteItem);
    }

    private void ShowMoveSongCategoryDialog(SongModel targetSong)
    {
        LibraryData.EnsureDefaultCategories(_library.Categories);
        var currentCat = string.IsNullOrWhiteSpace(targetSong.Category) ? UncategorizedLabel : targetSong.Category.Trim();

        var dialog = AppDialogs.CreateCardWindow(
            this,
            "移动到分类",
            $"点击下方分类，立即将《{targetSong.Title}》移入对应分组",
            390,
            null,
            false,
            out var root);

        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        // 1. Clickable category list (1-click move!)
        var listScroll = new ScrollViewer
        {
            MaxHeight = 290,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Margin = new Thickness(0, 0, 0, 12)
        };
        var listPanel = new StackPanel();
        listScroll.Content = listPanel;

        var allTargets = new List<string>(_library.Categories);
        if (!allTargets.Any(c => string.Equals(c, UncategorizedLabel, StringComparison.Ordinal)))
            allTargets.Add(UncategorizedLabel);

        string? chosenCategory = null;
        foreach (var cat in allTargets)
        {
            var captured = cat;
            var isCurrent = string.Equals(currentCat, captured, StringComparison.OrdinalIgnoreCase);
            var songCount = string.Equals(captured, UncategorizedLabel, StringComparison.Ordinal)
                ? _library.Songs.Count(s => string.IsNullOrWhiteSpace(s.Category) || string.Equals(s.Category.Trim(), UncategorizedLabel, StringComparison.Ordinal))
                : _library.Songs.Count(s => string.Equals((s.Category ?? "").Trim(), captured, StringComparison.OrdinalIgnoreCase));

            var rowGrid = new Grid();
            rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var icon = new Wpf.Ui.Controls.SymbolIcon
            {
                Symbol = isCurrent ? Wpf.Ui.Controls.SymbolRegular.CheckmarkCircle24 : Wpf.Ui.Controls.SymbolRegular.Folder24,
                FontSize = 15,
                Foreground = isCurrent ? ChipActiveBorder : AppDialogs.MutedBrush,
                Margin = new Thickness(0, 0, 9, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(icon, 0);
            rowGrid.Children.Add(icon);

            var nameText = new TextBlock
            {
                Text = captured,
                FontSize = 13,
                FontWeight = isCurrent ? FontWeights.SemiBold : FontWeights.Normal,
                Foreground = isCurrent ? ChipActiveFg : AppDialogs.TitleBrush,
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(nameText, 1);
            rowGrid.Children.Add(nameText);

            var rightStack = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            if (isCurrent)
            {
                rightStack.Children.Add(new Border
                {
                    Background = ChipActiveBg,
                    BorderBrush = new SolidColorBrush(Color.FromRgb(197, 224, 207)),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(8),
                    Padding = new Thickness(6, 1, 6, 1),
                    Margin = new Thickness(0, 0, 6, 0),
                    Child = new TextBlock { Text = "当前", FontSize = 10.5, FontWeight = FontWeights.SemiBold, Foreground = ChipActiveFg }
                });
            }
            rightStack.Children.Add(new TextBlock
            {
                Text = $"{songCount} 首",
                FontSize = 11.5,
                Foreground = AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Center
            });
            Grid.SetColumn(rightStack, 2);
            rowGrid.Children.Add(rightStack);

            var card = new Border
            {
                Background = isCurrent ? ChipActiveBg : ChipIdleBg,
                BorderBrush = isCurrent ? ChipActiveBorder : ChipIdleBorder,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(12, 9, 12, 9),
                Margin = new Thickness(0, 0, 0, 6),
                Cursor = Cursors.Hand,
                Child = rowGrid
            };
            card.MouseEnter += (_, _) =>
            {
                card.Background = ChipActiveBg;
                card.BorderBrush = ChipActiveBorder;
            };
            card.MouseLeave += (_, _) =>
            {
                card.Background = isCurrent ? ChipActiveBg : ChipIdleBg;
                card.BorderBrush = isCurrent ? ChipActiveBorder : ChipIdleBorder;
            };
            card.MouseLeftButtonUp += (_, ev) =>
            {
                ev.Handled = true;
                chosenCategory = captured;
                AppDialogs.CloseWithResult(dialog, true);
            };

            listPanel.Children.Add(card);
        }

        Grid.SetRow(listScroll, 0);
        root.Children.Add(listScroll);

        // 2. Inline "create new category & move here" row
        var newRowBorder = new Border
        {
            BorderBrush = new SolidColorBrush(Color.FromRgb(236, 236, 239)),
            BorderThickness = new Thickness(0, 1, 0, 0),
            Padding = new Thickness(0, 12, 0, 14)
        };
        var newRow = new Grid();
        newRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        newRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var newCatBox = new TextBox
        {
            FontSize = 12.5,
            Padding = new Thickness(9, 6, 9, 6),
            Margin = new Thickness(0, 0, 8, 0),
            ToolTip = "输入新分类名称后回车或点右侧按钮直接新建并移入"
        };
        var placeholder = new TextBlock
        {
            Text = "或输入新分类名（如：演出、摇滚）…",
            FontSize = 12,
            Foreground = ChipCountMutedFg,
            Margin = new Thickness(10, 0, 8, 0),
            VerticalAlignment = VerticalAlignment.Center,
            IsHitTestVisible = false
        };
        newCatBox.TextChanged += (_, _) =>
            placeholder.Visibility = string.IsNullOrEmpty(newCatBox.Text) ? Visibility.Visible : Visibility.Collapsed;

        var inputWrap = new Grid();
        inputWrap.Children.Add(newCatBox);
        inputWrap.Children.Add(placeholder);
        Grid.SetColumn(inputWrap, 0);
        newRow.Children.Add(inputWrap);

        void ConfirmNewCategory()
        {
            var trimmed = (newCatBox.Text ?? "").Trim();
            if (string.IsNullOrWhiteSpace(trimmed)) return;
            chosenCategory = trimmed;
            AppDialogs.CloseWithResult(dialog, true);
        }

        newCatBox.KeyDown += (_, ke) =>
        {
            if (ke.Key == Key.Enter)
            {
                ke.Handled = true;
                ConfirmNewCategory();
            }
        };

        var createAndMoveBtn = AppDialogs.CreatePrimaryButton(this, "新建并移入", minWidth: 94);
        createAndMoveBtn.Click += (_, _) => ConfirmNewCategory();
        Grid.SetColumn(createAndMoveBtn, 1);
        newRow.Children.Add(createAndMoveBtn);

        newRowBorder.Child = newRow;
        Grid.SetRow(newRowBorder, 1);
        root.Children.Add(newRowBorder);

        // 3. Footer cancel button
        var footer = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        var cancelBtn = AppDialogs.CreateSecondaryButton(this, "取消", minWidth: 74);
        cancelBtn.IsCancel = true;
        cancelBtn.Click += (_, _) => AppDialogs.CloseWithResult(dialog, false);
        footer.Children.Add(cancelBtn);
        Grid.SetRow(footer, 2);
        root.Children.Add(footer);

        if (dialog.ShowDialog() == true && !string.IsNullOrWhiteSpace(chosenCategory))
            MoveSongToCategory(targetSong, chosenCategory);
    }

    private void MoveSongToCategory(SongModel song, string rawCategory)
    {
        var cat = string.IsNullOrWhiteSpace(rawCategory) ? UncategorizedLabel : rawCategory.Trim();
        var prev = string.IsNullOrWhiteSpace(song.Category) ? UncategorizedLabel : song.Category.Trim();

        if (cat != UncategorizedLabel &&
            !_library.Categories.Any(c => string.Equals(c, cat, StringComparison.OrdinalIgnoreCase)))
        {
            _library.Categories.Add(cat);
        }

        if (string.Equals(prev, cat, StringComparison.Ordinal))
        {
            SetStatus($"《{song.Title}》已在「{cat}」分类中。");
            return;
        }

        song.Category = cat;
        song.UpdatedAt = DateTime.Now;
        SaveLibraryQuietly();
        RefreshCategoryOptions();
        RefreshLibraryList();
        SetStatus(cat == UncategorizedLabel
            ? $"已将《{song.Title}》设为未分类。"
            : $"已将《{song.Title}》移动到「{cat}」分类。");
    }

    private static MenuItem CreateSongContextMenuItem(
        string header,
        Wpf.Ui.Controls.SymbolRegular symbol,
        Brush? iconBrush = null)
    {
        return new MenuItem
        {
            Header = header,
            Icon = new Wpf.Ui.Controls.SymbolIcon
            {
                Symbol = symbol,
                FontSize = 14,
                Foreground = iconBrush ?? AppDialogs.BodyBrush
            }
        };
    }

    private void UpdateLibraryFilterButtons()
    {
        RefreshCategoryOptions();
    }

    private void SaveToLibrary_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        CommitFields();
        if (!_library.Songs.Contains(_selectedSong))
            _library.Songs.Add(_selectedSong);
        SaveLibraryQuietly();
        RefreshCategoryOptions();
        RefreshLibraryList();
        var title = string.IsNullOrWhiteSpace(_selectedSong.Title) ? "未命名歌曲" : _selectedSong.Title;
        SetStatus("已保存到本地曲库。");
        ShowToast("已保存曲谱", $"《{title}》已同步写入本地曲库。");
    }

    private void DuplicateSong_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        CommitFields();

        var clone = ViewModels.MainViewModel.CreateDuplicateSong(_selectedSong);

        _library.Songs.Add(clone);
        SelectSong(clone);
        SaveLibraryQuietly();
        RefreshCategoryOptions();
        RefreshLibraryList();
        SetStatus($"已创建副本《{clone.Title}》。");
    }

    private void DeleteSong_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        var title = string.IsNullOrWhiteSpace(_selectedSong.Title) ? "未命名歌曲" : _selectedSong.Title;
        if (!AppDialogs.Confirm(this, "删除曲谱", $"确定从本地曲库删除《{title}》吗？", "确定删除", isDanger: true))
            return;

        var toRemove = _selectedSong;
        _library.Songs.Remove(toRemove);

        var next = _library.Songs.OrderByDescending(x => x.UpdatedAt).FirstOrDefault();
        if (next is null)
        {
            next = new SongModel
            {
                Title = "未命名歌曲",
                OriginalKey = "C",
                SelectedKey = "C",
                Capo = "",
                Category = LibraryData.CategoryVocal,
                ColumnMode = 0
            };
            _library.Songs.Add(next);
        }

        SelectSong(next);
        SaveLibraryQuietly();
        RefreshCategoryOptions();
        RefreshLibraryList();
        SetStatus($"已从本地曲库删除《{title}》。");
    }

    private void AddEmptyCategoryOnly()
    {
        var name = PromptSingleLine("新增曲库分类", "请输入分类名称（例如：演出、摇滚、练耳）：");
        if (string.IsNullOrWhiteSpace(name)) return;
        var trimmed = name.Trim();
        if (trimmed != UncategorizedLabel &&
            !_library.Categories.Any(c => string.Equals(c, trimmed, StringComparison.OrdinalIgnoreCase)))
        {
            _library.Categories.Add(trimmed);
        }

        SaveLibraryQuietly();
        RefreshCategoryOptions();
        SetStatus($"已添加分类「{trimmed}」，把任意曲谱拖到该标签上或右键「移动到分类…」即可归入。");
    }

    private void DeleteCustomCategory(string category)
    {
        if (string.IsNullOrWhiteSpace(category) || LibraryData.IsDefaultCategory(category))
            return;

        var affected = _library.Songs
            .Where(s => string.Equals((s.Category ?? "").Trim(), category, StringComparison.OrdinalIgnoreCase))
            .ToList();

        if (affected.Count > 0)
        {
            var confirmed = AppDialogs.Confirm(
                this,
                "删除自定义分类",
                $"分类「{category}」下当前有 {affected.Count} 首曲谱。\n\n删除分类不会删除曲谱，这些曲谱将自动移入「{LibraryData.CategoryVocal}」分类，确定删除吗？",
                "删除分类",
                isDanger: true);
            if (!confirmed)
                return;

            foreach (var song in affected)
            {
                song.Category = LibraryData.CategoryVocal;
                song.UpdatedAt = DateTime.Now;
            }
        }

        for (var i = _library.Categories.Count - 1; i >= 0; i--)
        {
            if (string.Equals(_library.Categories[i]?.Trim(), category, StringComparison.OrdinalIgnoreCase))
                _library.Categories.RemoveAt(i);
        }

        if (string.Equals(_vm.SelectedCategoryFilter, category, StringComparison.OrdinalIgnoreCase))
            _vm.SelectedCategoryFilter = AllCategoriesLabel;

        SaveLibraryQuietly();
        RefreshCategoryOptions();
        RefreshLibraryList();
        SetStatus(affected.Count > 0
            ? $"已删除分类「{category}」，原分类下的 {affected.Count} 首曲谱已移入「{LibraryData.CategoryVocal}」。"
            : $"已删除分类「{category}」。");
    }

    private void RenameCustomCategory(string oldCategory)
    {
        if (string.IsNullOrWhiteSpace(oldCategory) || LibraryData.IsDefaultCategory(oldCategory))
            return;

        var input = PromptSingleLine("重命名分类", $"请输入分类「{oldCategory}」的新名称：", oldCategory);
        if (string.IsNullOrWhiteSpace(input))
            return;

        var newName = input.Trim();
        if (string.Equals(newName, oldCategory, StringComparison.Ordinal))
            return;

        if (string.Equals(newName, UncategorizedLabel, StringComparison.Ordinal) ||
            string.Equals(newName, AllCategoriesLabel, StringComparison.Ordinal))
        {
            AppDialogs.ShowInfo(this, "无法使用该名称", $"「{newName}」为系统保留名称，请换一个分类名称。");
            return;
        }

        if (_library.Categories.Any(c => string.Equals(c?.Trim(), newName, StringComparison.OrdinalIgnoreCase)))
        {
            AppDialogs.ShowInfo(this, "分类已存在", $"分类「{newName}」已存在，请换一个名称。");
            return;
        }

        for (var i = 0; i < _library.Categories.Count; i++)
        {
            if (string.Equals(_library.Categories[i]?.Trim(), oldCategory, StringComparison.OrdinalIgnoreCase))
            {
                _library.Categories[i] = newName;
                break;
            }
        }

        foreach (var song in _library.Songs)
        {
            if (string.Equals((song.Category ?? "").Trim(), oldCategory, StringComparison.OrdinalIgnoreCase))
            {
                song.Category = newName;
                song.UpdatedAt = DateTime.Now;
            }
        }

        if (string.Equals(_vm.SelectedCategoryFilter, oldCategory, StringComparison.OrdinalIgnoreCase))
            _vm.SelectedCategoryFilter = newName;

        SaveLibraryQuietly();
        RefreshCategoryOptions();
        RefreshLibraryList();
        SetStatus($"已将分类「{oldCategory}」重命名为「{newName}」。");
    }

    private void ToggleSelectedFavorite_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        _selectedSong.Favorite = !_selectedSong.Favorite;
        UpdateFavoriteToggleVisual();
        _selectedSong.UpdatedAt = DateTime.Now;
        SaveLibraryQuietly();
        RefreshCategoryOptions();
        RefreshLibraryList();
        SetStatus(_selectedSong.Favorite ? $"已收藏《{_selectedSong.Title}》。" : $"已取消收藏《{_selectedSong.Title}》。");
    }

    private void UpdateFavoriteToggleVisual()
    {
        if (ListFavoriteButton is null) return;
        var fav = _selectedSong?.Favorite == true;
        ListFavoriteButton.Content = fav ? "★ 收藏" : "☆ 收藏";
        if (fav)
        {
            ListFavoriteButton.Background = ChipFavActiveBg;
            ListFavoriteButton.BorderBrush = ChipFavActiveBorder;
            ListFavoriteButton.Foreground = ChipFavActiveFg;
        }
        else
        {
            ListFavoriteButton.ClearValue(Control.BackgroundProperty);
            ListFavoriteButton.ClearValue(Control.BorderBrushProperty);
            ListFavoriteButton.ClearValue(Control.ForegroundProperty);
        }
    }

    private void RenameSong_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        var updated = PromptSingleLine("重命名曲谱", "请输入新的歌曲名称：", _selectedSong.Title);
        if (string.IsNullOrWhiteSpace(updated)) return;
        var trimmed = updated.Trim();
        _initializing = true;
        TitleBox.Text = trimmed;
        _initializing = false;
        _selectedSong.Title = trimmed;
        _selectedSong.UpdatedAt = DateTime.Now;
        SaveLibraryQuietly();
        RefreshLibraryList();
        SetStatus($"已重命名为《{trimmed}》。");
    }
}
