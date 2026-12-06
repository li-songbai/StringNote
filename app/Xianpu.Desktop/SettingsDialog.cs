using Microsoft.Win32;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop;

internal static class SettingsDialog
{
    private enum TargetLibraryConflictChoice
    {
        Cancel,
        LoadExisting,
        OverwriteWithCurrent
    }

    public static void Show(
        Window owner,
        LibraryStore store,
        Func<LibraryData> getCurrentLibrary,
        Action<LibraryData, string> applyLoadedLibrary)
    {
        var workArea = SystemParameters.WorkArea;
        var winWidth = Math.Max(620, Math.Min(740, workArea.Width * 0.86));
        var winHeight = Math.Max(580, Math.Min(760, workArea.Height * 0.90));

        var window = AppDialogs.CreateCardWindow(
            owner,
            "设置与曲库备份",
            "自定义曲库数据存放路径（支持网盘同步目录），管理 SQLite 数据库、托管音频资源与历史快照",
            winWidth,
            winHeight,
            resizable: true,
            out var root,
            badgeText: "设");

        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Row 0: Scrollable Settings Content
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Row 1: Fixed Footer

        var contentStack = new StackPanel { Margin = new Thickness(0, 0, 4, 4) };
        var contentScroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = contentStack,
            Margin = new Thickness(0, 0, 0, 10)
        };
        Grid.SetRow(contentScroll, 0);
        root.Children.Add(contentScroll);

        // ─── Section 1: Data Directory & Storage Engine Status ───────────────────────
        var pathSection = new Border
        {
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 12, 14, 12),
            Margin = new Thickness(0, 0, 0, 12)
        };
        var pathStack = new StackPanel();
        pathStack.Children.Add(new TextBlock
        {
            Text = "曲库数据存放路径与存储引擎",
            FontSize = 13.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            Margin = new Thickness(0, 0, 0, 4)
        });

        var pathHint = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 8)
        };
        pathStack.Children.Add(pathHint);

        var pathBox = new TextBox
        {
            IsReadOnly = true,
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            FontSize = 12,
            Foreground = AppDialogs.BodyBrush,
            Background = Brushes.White,
            BorderBrush = AppDialogs.InputBorderBrush,
            BorderThickness = new Thickness(1),
            Padding = new Thickness(8, 6, 8, 6),
            Margin = new Thickness(0, 0, 0, 10)
        };
        pathStack.Children.Add(pathBox);

        var pathBtnRow = new WrapPanel { Margin = new Thickness(0, 0, 0, 10) };
        var changeDirBtn = AppDialogs.CreateAccentOutlineButton(owner, "更改目录...", minWidth: 102);
        changeDirBtn.Margin = new Thickness(0, 0, 8, 4);
        var resetDirBtn = AppDialogs.CreateSecondaryButton(owner, "恢复默认", minWidth: 88);
        resetDirBtn.Margin = new Thickness(0, 0, 8, 4);
        var openDirBtn = AppDialogs.CreateSecondaryButton(owner, "打开目录", minWidth: 88);
        openDirBtn.Margin = new Thickness(0, 0, 8, 4);
        var cleanupAssetsBtn = AppDialogs.CreateSecondaryButton(owner, "清理未引用音频", minWidth: 112);
        cleanupAssetsBtn.Margin = new Thickness(0, 0, 0, 4);

        pathBtnRow.Children.Add(changeDirBtn);
        pathBtnRow.Children.Add(resetDirBtn);
        pathBtnRow.Children.Add(openDirBtn);
        pathBtnRow.Children.Add(cleanupAssetsBtn);
        pathStack.Children.Add(pathBtnRow);

        // Two side-by-side Storage Engine KPI Cards
        var kpiGrid = new Grid();
        kpiGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        kpiGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) });
        kpiGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var dbKpiTitle = new TextBlock { FontSize = 11.5, FontWeight = FontWeights.SemiBold, Foreground = AppDialogs.AccentHoverBrush, Text = "🗄 SQLite 结构化主库 (WAL + FTS5)" };
        var dbKpiValue = new TextBlock { FontSize = 11.5, Foreground = AppDialogs.BodyBrush, Margin = new Thickness(0, 3, 0, 0), TextWrapping = TextWrapping.Wrap };
        var dbKpiCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 7, 10, 7),
            Child = new StackPanel { Children = { dbKpiTitle, dbKpiValue } }
        };
        Grid.SetColumn(dbKpiCard, 0);
        kpiGrid.Children.Add(dbKpiCard);

        var mediaKpiTitle = new TextBlock { FontSize = 11.5, FontWeight = FontWeights.SemiBold, Foreground = AppDialogs.TitleBrush, Text = "🎧 受控音频资源仓库 (assets/audio)" };
        var mediaKpiValue = new TextBlock { FontSize = 11.5, Foreground = AppDialogs.BodyBrush, Margin = new Thickness(0, 3, 0, 0), TextWrapping = TextWrapping.Wrap };
        var mediaKpiCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 7, 10, 7),
            Child = new StackPanel { Children = { mediaKpiTitle, mediaKpiValue } }
        };
        Grid.SetColumn(mediaKpiCard, 2);
        kpiGrid.Children.Add(mediaKpiCard);
        pathStack.Children.Add(kpiGrid);

        pathSection.Child = pathStack;
        contentStack.Children.Add(pathSection);

        // ─── Section 1.5: Studio Guitar SoundFont (.sf2) 4-Slot Engine ───────────────
        var sfSection = new Border
        {
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 11, 14, 11),
            Margin = new Thickness(0, 0, 0, 12)
        };
        var sfStack = new StackPanel();
        var sfHeader = new DockPanel { Margin = new Thickness(0, 0, 0, 4) };
        var toneShapeCheck = new CheckBox
        {
            Content = "箱体/音箱后级润色（Martin D 桶 · Fender 音箱）",
            IsChecked = store.EnableGuitarToneShaping,
            FontSize = 11.2,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            ToolTip = "开启后为木吉他补充 D 桶箱体共鸣与拨片空气感，为 Fender 电吉他加入弹簧混响与电子管 4×12 箱体模拟"
        };
        toneShapeCheck.Checked += (_, _) => store.SetEnableGuitarToneShaping(true);
        toneShapeCheck.Unchecked += (_, _) => store.SetEnableGuitarToneShaping(false);
        DockPanel.SetDock(toneShapeCheck, Dock.Right);
        sfHeader.Children.Add(toneShapeCheck);

        sfHeader.Children.Add(new TextBlock
        {
            Text = "吉他实录音色引擎（四音色独立 .sf2 槽位）",
            FontSize = 13.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            VerticalAlignment = VerticalAlignment.Center
        });
        sfStack.Children.Add(sfHeader);

        var sfStatusText = new TextBlock
        {
            FontSize = 11.2,
            Foreground = AppDialogs.MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 8)
        };
        sfStack.Children.Add(sfStatusText);

        var previewAudio = new GuitarAudioService();
        window.Closed += (_, _) => previewAudio.Dispose();

        (GuitarToneKind Tone, string Name, int[] PreviewChord, bool Arpeggio)[] toneSlots =
        [
            (GuitarToneKind.Acoustic, "木吉他", [48, 52, 55, 62, 67], false),          // Lush Cadd9 on Martin
            (GuitarToneKind.ClassicalNylon, "古典尼龙", [45, 52, 57, 60, 64], true),  // Warm Am arpeggio
            (GuitarToneKind.ElectricClean, "电吉他清音", [48, 55, 59, 64, 67], false), // Glassy Fender Cmaj7
            (GuitarToneKind.ElectricOverdrive, "电吉他过载", [40, 47, 52, 56], false)  // Punchy E power chord
        ];

        var slotListBorder = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 4, 10, 4)
        };
        var slotListStack = new StackPanel();
        var slotRefreshers = new List<Action>();

        for (var si = 0; si < toneSlots.Length; si++)
        {
            var slot = toneSlots[si];
            var rowBorder = new Border
            {
                BorderBrush = AppDialogs.DividerBrush,
                BorderThickness = new Thickness(0, si == 0 ? 0 : 1, 0, 0),
                Padding = new Thickness(0, 6, 0, 6)
            };
            var rowDock = new DockPanel();

            var actionsPanel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            var listenBtn = AppDialogs.CreateSecondaryButton(owner, "试听", minWidth: 52);
            listenBtn.Padding = new Thickness(8, 3, 8, 3);
            listenBtn.FontSize = 11;
            listenBtn.Margin = new Thickness(0, 0, 6, 0);

            var loadBtn = AppDialogs.CreateAccentOutlineButton(owner, "替换 .sf2", minWidth: 74);
            loadBtn.Padding = new Thickness(9, 3, 9, 3);
            loadBtn.FontSize = 11;
            loadBtn.Margin = new Thickness(0, 0, 6, 0);

            var clearBtn = AppDialogs.CreateSecondaryButton(owner, "恢复默认", minWidth: 66);
            clearBtn.Padding = new Thickness(8, 3, 8, 3);
            clearBtn.FontSize = 11;

            actionsPanel.Children.Add(listenBtn);
            actionsPanel.Children.Add(loadBtn);
            actionsPanel.Children.Add(clearBtn);
            DockPanel.SetDock(actionsPanel, Dock.Right);
            rowDock.Children.Add(actionsPanel);

            var infoStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 10, 0) };
            var titleRow = new StackPanel { Orientation = Orientation.Horizontal };
            titleRow.Children.Add(new TextBlock
            {
                Text = slot.Name,
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.TitleBrush,
                Width = 68,
                VerticalAlignment = VerticalAlignment.Center
            });
            var srcText = new TextBlock
            {
                FontSize = 11.2,
                Foreground = AppDialogs.BodyBrush,
                TextTrimming = TextTrimming.CharacterEllipsis,
                VerticalAlignment = VerticalAlignment.Center
            };
            titleRow.Children.Add(srcText);
            infoStack.Children.Add(titleRow);
            rowDock.Children.Add(infoStack);

            void UpdateSlotRow()
            {
                var customSlotPath = store.GetCustomSoundFontPath(slot.Tone);
                var hasSlotOverride = !string.IsNullOrWhiteSpace(customSlotPath);
                srcText.Text = SoundFontGuitarEngine.GetToneSourceSummary(slot.Tone);
                srcText.Foreground = hasSlotOverride ? AppDialogs.AccentHoverBrush : AppDialogs.MutedBrush;
                srcText.ToolTip = hasSlotOverride ? customSlotPath : srcText.Text;
                clearBtn.IsEnabled = hasSlotOverride || !string.IsNullOrWhiteSpace(store.CustomSoundFontPath);
            }
            slotRefreshers.Add(UpdateSlotRow);

            listenBtn.Click += (_, _) =>
            {
                previewAudio.Tone = slot.Tone;
                previewAudio.PlayChord(slot.PreviewChord, arpeggio: slot.Arpeggio);
            };
            loadBtn.Click += (_, _) =>
            {
                var dlg = new OpenFileDialog
                {
                    Title = $"为「{slot.Name}」选择 SoundFont 2 (.sf2) 音色文件",
                    Filter = "SoundFont 2 音色库 (*.sf2)|*.sf2|所有文件 (*.*)|*.*",
                    CheckFileExists = true
                };
                if (dlg.ShowDialog(window) != true) return;
                store.SetCustomSoundFontPath(slot.Tone, dlg.FileName);
                RefreshSoundFontUi();
                previewAudio.Tone = slot.Tone;
                previewAudio.PlayChord(slot.PreviewChord, arpeggio: slot.Arpeggio);
            };
            clearBtn.Click += (_, _) =>
            {
                store.SetCustomSoundFontPath(slot.Tone, "");
                if (!string.IsNullOrWhiteSpace(store.CustomSoundFontPath))
                    store.SetCustomSoundFontPath("");
                RefreshSoundFontUi();
                previewAudio.Tone = slot.Tone;
                previewAudio.PlayChord(slot.PreviewChord, arpeggio: slot.Arpeggio);
            };

            rowBorder.Child = rowDock;
            slotListStack.Children.Add(rowBorder);
        }
        slotListBorder.Child = slotListStack;
        sfStack.Children.Add(slotListBorder);

        sfSection.Child = sfStack;
        contentStack.Children.Add(sfSection);

        void RefreshSoundFontUi()
        {
            sfStatusText.Text = $"引擎状态：{SoundFontGuitarEngine.GetActiveEngineStatusText()}（可分别为每把琴单独挂载 Martin / Fender 等第三方 .sf2）";
            foreach (var r in slotRefreshers) r();
        }
        RefreshSoundFontUi();

        // ─── Section 2: Full Library Backup & Rolling Snapshots ──────────────────────
        var backupSection = new Border
        {
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 12, 14, 12),
            Margin = new Thickness(0, 0, 0, 12)
        };
        var backupGrid = new Grid();
        backupGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        backupGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        backupGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        backupGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var backupTitle = new TextBlock
        {
            Text = "整库备份与自动历史快照",
            FontSize = 13.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            Margin = new Thickness(0, 0, 0, 4)
        };
        Grid.SetRow(backupTitle, 0);
        backupGrid.Children.Add(backupTitle);

        var backupDesc = new TextBlock
        {
            Text = $"每次保存曲库时自动在 backups 目录保留最近 {store.MaxRollingBackups} 份历史快照，也支持手动导出整库文件（含全部曲谱、分类与自定义和弦）。",
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 10)
        };
        Grid.SetRow(backupDesc, 1);
        backupGrid.Children.Add(backupDesc);

        var backupBtnRow = new WrapPanel { Margin = new Thickness(0, 0, 0, 10) };
        var exportAllBtn = AppDialogs.CreatePrimaryButton(owner, "导出整库备份...", minWidth: 118);
        exportAllBtn.Margin = new Thickness(0, 0, 8, 4);
        var importAllBtn = AppDialogs.CreateAccentOutlineButton(owner, "从文件恢复整库...", minWidth: 126);
        importAllBtn.Margin = new Thickness(0, 0, 8, 4);
        var snapshotNowBtn = AppDialogs.CreateSecondaryButton(owner, "立即创建快照", minWidth: 102);
        snapshotNowBtn.Margin = new Thickness(0, 0, 8, 4);
        var restoreSnapshotBtn = AppDialogs.CreateSecondaryButton(owner, "恢复选中快照", minWidth: 102);
        restoreSnapshotBtn.Margin = new Thickness(0, 0, 0, 4);
        restoreSnapshotBtn.IsEnabled = false;

        backupBtnRow.Children.Add(exportAllBtn);
        backupBtnRow.Children.Add(importAllBtn);
        backupBtnRow.Children.Add(snapshotNowBtn);
        backupBtnRow.Children.Add(restoreSnapshotBtn);
        Grid.SetRow(backupBtnRow, 2);
        backupGrid.Children.Add(backupBtnRow);

        var backupsList = new ListBox
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.InputBorderBrush,
            BorderThickness = new Thickness(1),
            FontSize = 12,
            Padding = new Thickness(4)
        };
        Grid.SetRow(backupsList, 3);
        backupGrid.Children.Add(backupsList);

        backupSection.Child = backupGrid;
        backupSection.MinHeight = 200;
        contentStack.Children.Add(backupSection);

        // ─── Footer ──────────────────────────────────────────────────────────────────
        var footer = new DockPanel { LastChildFill = false };
        var statusText = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxWidth = 420
        };
        DockPanel.SetDock(statusText, Dock.Left);
        footer.Children.Add(statusText);

        var closeBtn = AppDialogs.CreateSecondaryButton(owner, "关闭", minWidth: 82);
        closeBtn.IsCancel = true;
        closeBtn.Click += (_, _) => window.Close();
        DockPanel.SetDock(closeBtn, Dock.Right);
        footer.Children.Add(closeBtn);

        Grid.SetRow(footer, 1);
        root.Children.Add(footer);

        // ─── Helpers ─────────────────────────────────────────────────────────────────
        IReadOnlyList<LibraryBackupInfo> currentBackups = [];

        void RefreshPathUi()
        {
            pathBox.Text = store.DataDirectory;
            if (LibraryStore.IsDataDirOverriddenByEnv)
            {
                pathHint.Text = "当前正由环境变量 XIANPU_DATA_DIR 指定数据目录，界面修改已锁定。";
                changeDirBtn.IsEnabled = false;
                resetDirBtn.IsEnabled = false;
            }
            else if (store.IsUsingCustomDataDirectory)
            {
                pathHint.Text = "当前使用自定义数据目录（配置记录在默认目录的 settings.json 中，升级或重装软件不会丢失）。";
                changeDirBtn.IsEnabled = true;
                resetDirBtn.IsEnabled = true;
            }
            else
            {
                pathHint.Text = "结构化曲库已采用本地 SQLite（stringnote.db · WAL 模式），音频等资源托管在 assets/ 目录，升级重装均不覆盖。";
                changeDirBtn.IsEnabled = true;
                resetDirBtn.IsEnabled = false;
            }

            var dbSizeKb = File.Exists(store.LibraryPath) ? Math.Max(1, (int)Math.Round(new FileInfo(store.LibraryPath).Length / 1024.0)) : 0;
            var songCount = getCurrentLibrary().Songs.Count;
            dbKpiValue.Text = $"stringnote.db · {songCount} 首曲谱 · {dbSizeKb} KB";

            var media = store.MediaAssets.GetStorageSummary();
            var mediaMb = media.TotalBytes / (1024.0 * 1024.0);
            var orphanText = media.OrphanCount > 0
                ? $" · 含 {media.OrphanCount} 项冗余 ({media.OrphanBytes / (1024.0 * 1024.0):0.00} MB)"
                : " · SHA-256 去重无冗余";
            mediaKpiValue.Text = $"{media.AssetCount} 个音频 / {mediaMb:0.00} MB{orphanText}";
            cleanupAssetsBtn.IsEnabled = media.OrphanCount > 0;
        }

        void RefreshBackupsUi()
        {
            currentBackups = store.ListRollingBackups();
            backupsList.Items.Clear();

            if (currentBackups.Count == 0)
            {
                backupsList.Items.Add(new ListBoxItem
                {
                    Content = "暂无自动历史快照（下次修改并保存曲谱后将自动生成）",
                    Foreground = AppDialogs.MutedBrush,
                    IsEnabled = false,
                    Padding = new Thickness(6, 8, 6, 8)
                });
                restoreSnapshotBtn.IsEnabled = false;
                return;
            }

            foreach (var backup in currentBackups)
            {
                var songText = backup.SongCount.HasValue ? $"{backup.SongCount.Value} 首曲谱" : "未知曲数";
                var kb = Math.Max(1, (int)Math.Round(backup.SizeBytes / 1024.0));
                var label = $"{backup.CreatedAt:yyyy-MM-dd HH:mm:ss}   ·   {songText}   ·   {kb} KB   ({backup.FileName})";
                backupsList.Items.Add(new ListBoxItem
                {
                    Content = label,
                    Tag = backup,
                    Foreground = AppDialogs.BodyBrush,
                    Padding = new Thickness(6, 6, 6, 6)
                });
            }
            restoreSnapshotBtn.IsEnabled = false;
        }

        void SwitchDataDirectory(string targetDir)
        {
            var normalizedTarget = Path.GetFullPath(targetDir.Trim())
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            var normalizedCurrent = Path.GetFullPath(store.DataDirectory)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

            if (string.Equals(normalizedTarget, normalizedCurrent, StringComparison.OrdinalIgnoreCase))
            {
                statusText.Text = "所选目录与当前数据目录相同，无需切换。";
                return;
            }

            try
            {
                Directory.CreateDirectory(normalizedTarget);
            }
            catch (Exception ex)
            {
                AppDialogs.ShowError(window, "目录不可用", $"无法访问或创建目标目录：\n{ex.Message}");
                return;
            }

            var previousDataDir = store.DataDirectory;
            var previousDbPath = store.LibraryPath;
            var previousCustomDir = store.IsUsingCustomDataDirectory ? store.DataDirectory : null;

            var (targetLibraryPath, existingCount) = LibraryStore.PeekDirectoryLibrary(normalizedTarget);

            if (existingCount.HasValue && targetLibraryPath is not null)
            {
                var choice = ShowTargetConflictDialog(window, normalizedTarget, existingCount.Value, getCurrentLibrary().Songs.Count);
                if (choice == TargetLibraryConflictChoice.Cancel)
                    return;

                try
                {
                    if (choice == TargetLibraryConflictChoice.LoadExisting)
                    {
                        store.SetCustomDataDirectory(normalizedTarget);
                        var loaded = store.Load();
                        applyLoadedLibrary(loaded, $"已切换数据目录并加载目标曲库（共 {loaded.Songs.Count} 首）。");
                    }
                    else
                    {
                        store.CreateManualSnapshot("before-switch");
                        var currentLib = getCurrentLibrary();
                        store.SetCustomDataDirectory(normalizedTarget);
                        store.CreateManualSnapshot("before-overwrite");
                        store.Save(currentLib);
                        store.MediaAssets.CopyAssetsAndTracksFrom(previousDataDir, previousDbPath);
                        applyLoadedLibrary(currentLib, $"已切换数据目录并保存当前曲库（共 {currentLib.Songs.Count} 首）。");
                    }
                    RefreshPathUi();
                    RefreshBackupsUi();
                    statusText.Text = $"已切换数据目录至：{store.DataDirectory}";
                }
                catch (Exception ex)
                {
                    store.SetCustomDataDirectory(previousCustomDir);
                    AppDialogs.ShowError(window, "切换目录失败", ex.Message);
                }
            }
            else
            {
                var currentCount = getCurrentLibrary().Songs.Count;
                if (!AppDialogs.Confirm(
                        window,
                        "切换数据存放目录",
                        $"将把当前曲库（共 {currentCount} 首）与托管音频资源复制到新目录并立即切换：\n{normalizedTarget}\n\n原目录文件会保留作为兜底备份，不会删除。",
                        "确定切换"))
                {
                    return;
                }

                try
                {
                    var currentLib = getCurrentLibrary();
                    store.SetCustomDataDirectory(normalizedTarget);
                    store.Save(currentLib);
                    var migratedTracks = store.MediaAssets.CopyAssetsAndTracksFrom(previousDataDir, previousDbPath);
                    var mediaNote = migratedTracks > 0 ? $"，同步迁移 {migratedTracks} 首托管真歌" : "";
                    applyLoadedLibrary(currentLib, $"已切换数据目录至 {store.DataDirectory}（共 {currentLib.Songs.Count} 首{mediaNote}）。");
                    RefreshPathUi();
                    RefreshBackupsUi();
                    statusText.Text = $"已切换数据目录至：{store.DataDirectory}";
                }
                catch (Exception ex)
                {
                    store.SetCustomDataDirectory(previousCustomDir);
                    AppDialogs.ShowError(window, "切换目录失败", ex.Message);
                }
            }
        }

        void RestoreFromBackupFile(string filePath, string sourceLabel)
        {
            try
            {
                var backupLib = LibraryStore.LoadLibraryBackup(filePath);
                var currentCount = getCurrentLibrary().Songs.Count;
                if (!AppDialogs.Confirm(
                        window,
                        "恢复整库备份",
                        $"确定从{sourceLabel}恢复完整曲库吗？\n\n备份包含：{backupLib.Songs.Count} 首曲谱、{backupLib.Categories.Count} 个分类\n当前曲库：{currentCount} 首曲谱\n\n恢复前会自动为当前曲库创建一份安全快照。",
                        "确定恢复",
                        isDanger: true))
                {
                    return;
                }

                store.CreateManualSnapshot("before-restore");
                store.Save(backupLib);
                applyLoadedLibrary(backupLib, $"已从备份恢复整库（共 {backupLib.Songs.Count} 首曲谱）。");
                RefreshPathUi();
                RefreshBackupsUi();
                statusText.Text = $"已恢复整库（共 {backupLib.Songs.Count} 首），旧曲库已自动留存快照。";
            }
            catch (Exception ex)
            {
                AppDialogs.ShowError(window, "恢复备份失败", ex.Message);
            }
        }

        // ─── Events ──────────────────────────────────────────────────────────────────
        backupsList.SelectionChanged += (_, _) =>
        {
            restoreSnapshotBtn.IsEnabled = backupsList.SelectedItem is ListBoxItem { Tag: LibraryBackupInfo };
        };

        changeDirBtn.Click += (_, _) =>
        {
            var dialog = new OpenFolderDialog
            {
                Title = "选择曲库数据存放文件夹",
                InitialDirectory = Directory.Exists(store.DataDirectory) ? store.DataDirectory : LibraryStore.DefaultDataDirectory
            };
            if (dialog.ShowDialog(window) == true && !string.IsNullOrWhiteSpace(dialog.FolderName))
            {
                SwitchDataDirectory(dialog.FolderName);
            }
        };

        resetDirBtn.Click += (_, _) =>
        {
            SwitchDataDirectory(LibraryStore.DefaultDataDirectory);
        };

        openDirBtn.Click += (_, _) =>
        {
            try
            {
                Directory.CreateDirectory(store.DataDirectory);
                Process.Start(new ProcessStartInfo
                {
                    FileName = store.DataDirectory,
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                AppDialogs.ShowError(window, "打开目录失败", ex.Message);
            }
        };

        cleanupAssetsBtn.Click += (_, _) =>
        {
            var (removed, freed) = store.MediaAssets.CleanupOrphanedAssets();
            RefreshPathUi();
            statusText.Text = removed > 0
                ? $"已清理 {removed} 个未引用音频资源，释放 {freed / (1024.0 * 1024.0):0.00} MB 空间。"
                : "没有需要清理的冗余音频资源。";
        };

        exportAllBtn.Click += (_, _) =>
        {
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmm", CultureInfo.InvariantCulture);
            var dialog = new SaveFileDialog
            {
                Title = "导出完整曲库备份",
                Filter = "SQLite 数据库快照 (*.db)|*.db|弦笺 JSON 曲库备份 (*.xianpu-library.json)|*.xianpu-library.json|JSON 文件 (*.json)|*.json",
                FileName = $"StringNote-Library-{stamp}.db"
            };
            if (dialog.ShowDialog(window) != true) return;

            try
            {
                var lib = getCurrentLibrary();
                if (string.Equals(Path.GetExtension(dialog.FileName), ".db", StringComparison.OrdinalIgnoreCase))
                    store.ExportSqliteSnapshot(dialog.FileName);
                else
                    LibraryStore.ExportLibraryBackup(lib, dialog.FileName);

                statusText.Text = $"已导出整库备份（共 {lib.Songs.Count} 首）：{Path.GetFileName(dialog.FileName)}";
                AppDialogs.ShowInfo(window, "整库导出成功", $"已导出完整曲库（共 {lib.Songs.Count} 首曲谱、{lib.Categories.Count} 个分类）至：\n{dialog.FileName}");
            }
            catch (Exception ex)
            {
                AppDialogs.ShowError(window, "导出失败", ex.Message);
            }
        };

        importAllBtn.Click += (_, _) =>
        {
            var dialog = new OpenFileDialog
            {
                Title = "选择整库备份文件（支持 SQLite .db 与旧版 JSON）",
                Filter = "弦笺曲库备份 (*.db;*.xianpu-library.json;*.json)|*.db;*.xianpu-library.json;*.json|所有文件 (*.*)|*.*"
            };
            if (dialog.ShowDialog(window) != true) return;
            RestoreFromBackupFile(dialog.FileName, $"文件 {Path.GetFileName(dialog.FileName)}");
        };

        snapshotNowBtn.Click += (_, _) =>
        {
            var created = store.CreateManualSnapshot("manual");
            RefreshBackupsUi();
            statusText.Text = created is not null
                ? $"已创建 SQLite 安全快照：{Path.GetFileName(created)}"
                : "当前尚未生成 stringnote.db，请先保存曲谱后再创建快照。";
        };

        restoreSnapshotBtn.Click += (_, _) =>
        {
            if (backupsList.SelectedItem is ListBoxItem { Tag: LibraryBackupInfo backup })
            {
                RestoreFromBackupFile(backup.FilePath, $"快照 {backup.CreatedAt:yyyy-MM-dd HH:mm:ss}");
            }
        };

        RefreshPathUi();
        RefreshBackupsUi();
        window.ShowDialog();
    }

    private static TargetLibraryConflictChoice ShowTargetConflictDialog(
        Window owner,
        string targetDir,
        int targetSongCount,
        int currentSongCount)
    {
        var choice = TargetLibraryConflictChoice.Cancel;
        var dialog = AppDialogs.CreateCardWindow(
            owner,
            "目标目录已有曲库",
            "请选择如何处理目标目录中已存在的曲库数据（stringnote.db）",
            480,
            null,
            resizable: false,
            out var body,
            badgeText: "库");

        body.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        body.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var message = new TextBlock
        {
            Text = $"目标目录：\n{targetDir}\n\n检测到该目录已存在曲库（共 {targetSongCount} 首曲谱）；当前正在使用的曲库共有 {currentSongCount} 首曲谱。\n\n• 推荐：若这是你之前在其他电脑同步的旧曲库，请选择「加载目标曲库」。\n• 若希望用当前曲库替换它，请选择「用当前曲库覆盖」（覆盖前会自动备份目标旧库）。",
            FontSize = 12.5,
            Foreground = AppDialogs.BodyBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 16)
        };
        Grid.SetRow(message, 0);
        body.Children.Add(message);

        var btnRow = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right
        };

        var cancelBtn = AppDialogs.CreateSecondaryButton(owner, "取消", minWidth: 74);
        cancelBtn.IsCancel = true;
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);
        cancelBtn.Click += (_, _) =>
        {
            choice = TargetLibraryConflictChoice.Cancel;
            dialog.Close();
        };

        var overwriteBtn = AppDialogs.CreateDangerButton(owner, "用当前曲库覆盖", minWidth: 118);
        overwriteBtn.Margin = new Thickness(0, 0, 8, 0);
        overwriteBtn.Click += (_, _) =>
        {
            choice = TargetLibraryConflictChoice.OverwriteWithCurrent;
            dialog.Close();
        };

        var loadBtn = AppDialogs.CreatePrimaryButton(owner, "加载目标曲库", minWidth: 112);
        loadBtn.IsDefault = true;
        loadBtn.Click += (_, _) =>
        {
            choice = TargetLibraryConflictChoice.LoadExisting;
            dialog.Close();
        };

        btnRow.Children.Add(cancelBtn);
        btnRow.Children.Add(overwriteBtn);
        btnRow.Children.Add(loadBtn);
        Grid.SetRow(btnRow, 1);
        body.Children.Add(btnRow);

        dialog.ShowDialog();
        return choice;
    }
}
