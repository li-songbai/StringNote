using Microsoft.Win32;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Xianpu.Desktop.Services;
using Ui = Wpf.Ui.Controls;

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
        Action<LibraryData, string> applyLoadedLibrary,
        Action<double, double, double>? onAudioVolumesChanged = null,
        Action? onPreferencesChanged = null)
    {
        var workArea = SystemParameters.WorkArea;
        var winWidth = Math.Max(640, Math.Min(760, workArea.Width * 0.86));
        var winHeight = Math.Max(560, Math.Min(760, workArea.Height * 0.90));

        var window = AppDialogs.CreateCardWindow(
            owner,
            "设置与曲库备份",
            "自定义曲库数据存放路径（支持网盘同步目录），管理 SQLite 数据库、托管音频资源、吉他实录音色与历史快照",
            winWidth,
            winHeight,
            resizable: true,
            out var root,
            badgeText: "设",
            badgeIcon: Ui.SymbolRegular.Settings24);

        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Row 0: Scrollable Settings Surface
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Row 1: Fixed Footer

        var contentStack = new StackPanel { Margin = new Thickness(12, 10, 12, 12) };
        var contentScroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = contentStack
        };

        var surfaceFrame = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(244, 244, 245)), // #F4F4F5 Studio Canvas
            BorderBrush = AppDialogs.DividerBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Margin = new Thickness(0, 0, 0, 12),
            Child = contentScroll
        };
        Grid.SetRow(surfaceFrame, 0);
        root.Children.Add(surfaceFrame);

        // ─── Section 1: Data Directory & Storage Engine Status ───────────────────────
        contentStack.Children.Add(AppDialogs.CreateSectionHeader("曲库存储与托管资源", topMargin: 2));

        var pathInfoBar = new Ui.InfoBar
        {
            IsOpen = true,
            IsClosable = false,
            Severity = Ui.InfoBarSeverity.Informational,
            Title = "SQLite 存储引擎",
            Margin = new Thickness(0, 0, 0, 8)
        };
        contentStack.Children.Add(pathInfoBar);

        var pathBox = new TextBox
        {
            IsReadOnly = true,
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            FontSize = 12,
            Foreground = AppDialogs.BodyBrush,
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.InputBorderBrush,
            BorderThickness = new Thickness(1),
            Padding = new Thickness(9, 6, 9, 6),
            Margin = new Thickness(0, 0, 0, 10)
        };

        var pathBtnRow = new WrapPanel();
        var changeDirBtn = AppDialogs.CreateAccentOutlineButton(owner, "更改目录...", minWidth: 98);
        changeDirBtn.Margin = new Thickness(0, 0, 8, 2);
        var openDirBtn = AppDialogs.CreateSecondaryButton(owner, "打开目录", minWidth: 86);
        openDirBtn.Margin = new Thickness(0, 0, 8, 2);
        var resetDirBtn = AppDialogs.CreateSecondaryButton(owner, "恢复默认", minWidth: 86);
        resetDirBtn.Margin = new Thickness(0, 0, 0, 2);

        pathBtnRow.Children.Add(changeDirBtn);
        pathBtnRow.Children.Add(openDirBtn);
        pathBtnRow.Children.Add(resetDirBtn);

        var pathBodyStack = new StackPanel();
        pathBodyStack.Children.Add(pathBox);
        pathBodyStack.Children.Add(pathBtnRow);

        var pathCard = new Ui.CardExpander
        {
            IsExpanded = true,
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            ContentPadding = new Thickness(14, 10, 14, 12),
            Margin = new Thickness(0, 0, 0, 8),
            Icon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Folder24, 18, AppDialogs.AccentBrush),
            Header = AppDialogs.CreateCardHeader("曲库数据存放路径", "支持迁移至 OneDrive / 坚果云等同步文件夹，升级软件不会覆盖"),
            Content = pathBodyStack
        };
        contentStack.Children.Add(pathCard);

        // Two side-by-side Storage Engine KPI Cards (Zero Emoji — Fluent SymbolIcon)
        var kpiGrid = new Grid { Margin = new Thickness(0, 0, 0, 6) };
        kpiGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        kpiGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
        kpiGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var dbHeaderRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        dbHeaderRow.Children.Add(AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Database24, 15, AppDialogs.AccentBrush));
        dbHeaderRow.Children.Add(new TextBlock
        {
            Text = "SQLite 结构化主库 (WAL + FTS5)",
            FontSize = 11.8,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            Margin = new Thickness(6, 0, 0, 0),
            VerticalAlignment = VerticalAlignment.Center
        });
        var dbKpiValue = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 5, 0, 0),
            TextWrapping = TextWrapping.Wrap
        };
        var dbKpiCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 10, 12, 10),
            Child = new StackPanel { Children = { dbHeaderRow, dbKpiValue } }
        };
        Grid.SetColumn(dbKpiCard, 0);
        kpiGrid.Children.Add(dbKpiCard);

        var cleanupAssetsBtn = AppDialogs.CreateSecondaryButton(owner, "清理冗余", minWidth: 72);
        cleanupAssetsBtn.Padding = new Thickness(8, 3, 8, 3);
        cleanupAssetsBtn.FontSize = 11;
        cleanupAssetsBtn.ToolTip = "清理不再被任何曲谱或定调台引用的托管音频文件";

        var mediaTopDock = new DockPanel();
        DockPanel.SetDock(cleanupAssetsBtn, Dock.Right);
        mediaTopDock.Children.Add(cleanupAssetsBtn);

        var mediaHeaderRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        mediaHeaderRow.Children.Add(AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Headphones24, 15, AppDialogs.TitleBrush));
        mediaHeaderRow.Children.Add(new TextBlock
        {
            Text = "托管音频仓库",
            FontSize = 11.8,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            Margin = new Thickness(6, 0, 0, 0),
            VerticalAlignment = VerticalAlignment.Center
        });
        mediaTopDock.Children.Add(mediaHeaderRow);

        var mediaKpiValue = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 5, 0, 0),
            TextWrapping = TextWrapping.Wrap
        };
        var mediaKpiCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 10, 12, 10),
            Child = new StackPanel { Children = { mediaTopDock, mediaKpiValue } }
        };
        Grid.SetColumn(mediaKpiCard, 2);
        kpiGrid.Children.Add(mediaKpiCard);
        contentStack.Children.Add(kpiGrid);

        // ─── Section 2: Studio Guitar SoundFont (.sf2) & Independent Volume Mixer ────
        contentStack.Children.Add(AppDialogs.CreateSectionHeader("独立音量与吉他实录音色（MeltySynth）"));

        var previewAudio = new GuitarAudioService { Volume = store.AuditionVolume };
        window.Closed += (_, _) => previewAudio.Dispose();

        var volGrid = new Grid();
        volGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        volGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(8) });
        volGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        volGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(8) });
        volGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        volGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(88) });
        volGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        volGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(44) });

        var audLbl = new TextBlock
        {
            Text = "吉他试听音量",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        var audSlider = new Slider
        {
            Minimum = 0,
            Maximum = 100,
            Value = Math.Round(store.AuditionVolume * 100.0),
            TickFrequency = 1,
            IsSnapToTickEnabled = true,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(6, 0, 8, 0)
        };
        var audPctText = new TextBlock
        {
            Text = $"{(int)Math.Round(store.AuditionVolume * 100.0)}%",
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextAlignment = TextAlignment.Right
        };
        Grid.SetRow(audLbl, 0); Grid.SetColumn(audLbl, 0);
        Grid.SetRow(audSlider, 0); Grid.SetColumn(audSlider, 1);
        Grid.SetRow(audPctText, 0); Grid.SetColumn(audPctText, 2);

        var backLbl = new TextBlock
        {
            Text = "伴奏音频音量",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        var backSlider = new Slider
        {
            Minimum = 0,
            Maximum = 100,
            Value = Math.Round(store.BackingVolume * 100.0),
            TickFrequency = 1,
            IsSnapToTickEnabled = true,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(6, 0, 8, 0)
        };
        var backPctText = new TextBlock
        {
            Text = $"{(int)Math.Round(store.BackingVolume * 100.0)}%",
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextAlignment = TextAlignment.Right
        };
        Grid.SetRow(backLbl, 2); Grid.SetColumn(backLbl, 0);
        Grid.SetRow(backSlider, 2); Grid.SetColumn(backSlider, 1);
        Grid.SetRow(backPctText, 2); Grid.SetColumn(backPctText, 2);

        var metLbl = new TextBlock
        {
            Text = "节拍器音量",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center
        };
        var metSlider = new Slider
        {
            Minimum = 0,
            Maximum = 100,
            Value = Math.Round(store.MetronomeVolume * 100.0),
            TickFrequency = 1,
            IsSnapToTickEnabled = true,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(6, 0, 8, 0)
        };
        var metPctText = new TextBlock
        {
            Text = $"{(int)Math.Round(store.MetronomeVolume * 100.0)}%",
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextAlignment = TextAlignment.Right
        };
        Grid.SetRow(metLbl, 4); Grid.SetColumn(metLbl, 0);
        Grid.SetRow(metSlider, 4); Grid.SetColumn(metSlider, 1);
        Grid.SetRow(metPctText, 4); Grid.SetColumn(metPctText, 2);

        volGrid.Children.Add(audLbl);
        volGrid.Children.Add(audSlider);
        volGrid.Children.Add(audPctText);
        volGrid.Children.Add(backLbl);
        volGrid.Children.Add(backSlider);
        volGrid.Children.Add(backPctText);
        volGrid.Children.Add(metLbl);
        volGrid.Children.Add(metSlider);
        volGrid.Children.Add(metPctText);

        audSlider.ValueChanged += (_, e) =>
        {
            var v = Math.Clamp(e.NewValue / 100.0, 0.0, 1.0);
            audPctText.Text = $"{(int)Math.Round(v * 100.0)}%";
            previewAudio.Volume = v;
            store.SetAuditionVolume(v);
            onAudioVolumesChanged?.Invoke(v, store.BackingVolume, store.MetronomeVolume);
        };
        backSlider.ValueChanged += (_, e) =>
        {
            var v = Math.Clamp(e.NewValue / 100.0, 0.0, 1.0);
            backPctText.Text = $"{(int)Math.Round(v * 100.0)}%";
            store.SetBackingVolume(v);
            onAudioVolumesChanged?.Invoke(store.AuditionVolume, v, store.MetronomeVolume);
        };
        metSlider.ValueChanged += (_, e) =>
        {
            var v = Math.Clamp(e.NewValue / 100.0, 0.0, 1.0);
            metPctText.Text = $"{(int)Math.Round(v * 100.0)}%";
            store.SetMetronomeVolume(v);
            onAudioVolumesChanged?.Invoke(store.AuditionVolume, store.BackingVolume, v);
        };

        var volCard = new Ui.CardExpander
        {
            IsExpanded = true,
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            ContentPadding = new Thickness(14, 10, 14, 12),
            Margin = new Thickness(0, 0, 0, 8),
            Icon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Speaker224, 18, AppDialogs.AccentBrush),
            Header = AppDialogs.CreateCardHeader(
                "独立音量调节（试听 / 伴奏 / 节拍器）",
                "三轨独立控制吉他试听、原曲伴奏与节拍器木鱼音量，互不干扰"),
            Content = volGrid
        };
        contentStack.Children.Add(volCard);

        var autoMetroToggle = new Ui.ToggleSwitch
        {
            IsChecked = store.AutoMetronomeOnTabPreview,
            OnContent = "已开启",
            OffContent = "已关闭",
            VerticalAlignment = VerticalAlignment.Center,
            ToolTip = "开启后，在曲谱中试听六线谱时自动跟随拍速拉起锁拍节拍器；试听结束自动停止（不影响手动常开节拍器）"
        };
        autoMetroToggle.Checked += (_, _) => { store.SetAutoMetronomeOnTabPreview(true); onPreferencesChanged?.Invoke(); };
        autoMetroToggle.Unchecked += (_, _) => { store.SetAutoMetronomeOnTabPreview(false); onPreferencesChanged?.Invoke(); };

        var autoMetroCard = new Ui.CardControl
        {
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            Padding = new Thickness(14, 10, 14, 10),
            Margin = new Thickness(0, 0, 0, 8),
            Icon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.MusicNote224, 18, AppDialogs.AccentBrush),
            Header = AppDialogs.CreateCardHeader(
                "试听六线谱时自动开启节拍器",
                "点击试听六线谱时自动声卡锁拍打拍，播完或停止试听后自动关闭"),
            Content = autoMetroToggle
        };
        contentStack.Children.Add(autoMetroCard);

        var trayCloseToggle = new Ui.ToggleSwitch
        {
            IsChecked = store.MinimizeToTrayOnClose,
            OnContent = "已开启",
            OffContent = "已关闭",
            VerticalAlignment = VerticalAlignment.Center,
            ToolTip = "开启后，点击主窗口右上角关闭按钮将隐藏到右下角系统托盘常驻（右键托盘图标可随时调音、打拍或彻底退出）"
        };
        trayCloseToggle.Checked += (_, _) => { store.SetMinimizeToTrayOnClose(true); onPreferencesChanged?.Invoke(); };
        trayCloseToggle.Unchecked += (_, _) => { store.SetMinimizeToTrayOnClose(false); onPreferencesChanged?.Invoke(); };

        var trayCloseCard = new Ui.CardControl
        {
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            Padding = new Thickness(14, 10, 14, 10),
            Margin = new Thickness(0, 0, 0, 8),
            Icon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Window24, 18, AppDialogs.TitleBrush),
            Header = AppDialogs.CreateCardHeader(
                "点关闭按钮时隐藏到系统托盘",
                "适合桌面常驻练琴：右键右下角图标可随时打开调音器、后台节拍器或彻底退出"),
            Content = trayCloseToggle
        };
        contentStack.Children.Add(trayCloseCard);

        var toneShapeToggle = new Ui.ToggleSwitch
        {
            IsChecked = store.EnableGuitarToneShaping,
            OnContent = "已开启",
            OffContent = "已关闭",
            VerticalAlignment = VerticalAlignment.Center,
            ToolTip = "开启后为木吉他补充 D 桶箱体共鸣与拨片空气感，为 Fender 电吉他加入弹簧混响与电子管 4×12 箱体模拟"
        };
        toneShapeToggle.Checked += (_, _) => store.SetEnableGuitarToneShaping(true);
        toneShapeToggle.Unchecked += (_, _) => store.SetEnableGuitarToneShaping(false);

        var toneShapeCard = new Ui.CardControl
        {
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            Padding = new Thickness(14, 10, 14, 10),
            Margin = new Thickness(0, 0, 0, 8),
            Icon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Speaker224, 18, AppDialogs.AccentBrush),
            Header = AppDialogs.CreateCardHeader(
                "箱体 / 音箱后级润色",
                "Martin D 桶箱体共鸣 · Fender 弹簧混响与电子管 4×12 箱体模拟"),
            Content = toneShapeToggle
        };
        contentStack.Children.Add(toneShapeCard);

        var sfStatusText = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 2, 0, 0)
        };
        var sfHeaderStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        sfHeaderStack.Children.Add(new TextBlock
        {
            Text = "四音色独立 SoundFont (.sf2) 槽位",
            FontSize = 13,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush
        });
        sfHeaderStack.Children.Add(sfStatusText);

        (GuitarToneKind Tone, string Name, int[] PreviewChord, bool Arpeggio)[] toneSlots =
        [
            (GuitarToneKind.Acoustic, "木吉他", [48, 52, 55, 62, 67], false),          // Lush Cadd9 on Martin
            (GuitarToneKind.ClassicalNylon, "古典尼龙", [45, 52, 57, 60, 64], true),  // Warm Am arpeggio
            (GuitarToneKind.ElectricClean, "电吉他清音", [48, 55, 59, 64, 67], false), // Glassy Fender Cmaj7
            (GuitarToneKind.ElectricOverdrive, "电吉他过载", [40, 47, 52, 56], false)  // Punchy E power chord
        ];

        var slotListStack = new StackPanel();
        var slotRefreshers = new List<Action>();

        for (var si = 0; si < toneSlots.Length; si++)
        {
            var slot = toneSlots[si];
            var rowBorder = new Border
            {
                BorderBrush = AppDialogs.DividerBrush,
                BorderThickness = new Thickness(0, si == 0 ? 0 : 1, 0, 0),
                Padding = new Thickness(0, 7, 0, 7)
            };
            var rowDock = new DockPanel();

            var actionsPanel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            var listenContent = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            listenContent.Children.Add(AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Play24, 12, AppDialogs.BodyBrush));
            listenContent.Children.Add(new TextBlock { Text = "试听", Margin = new Thickness(4, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center });

            var listenBtn = AppDialogs.CreateSecondaryButton(owner, "试听", minWidth: 56);
            listenBtn.Content = listenContent;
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
                Width = 72,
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

        var sfCard = new Ui.CardExpander
        {
            IsExpanded = true,
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            ContentPadding = new Thickness(14, 4, 14, 6),
            Margin = new Thickness(0, 0, 0, 6),
            Icon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.MusicNote224, 18, AppDialogs.AccentBrush),
            Header = sfHeaderStack,
            Content = slotListStack
        };
        contentStack.Children.Add(sfCard);

        void RefreshSoundFontUi()
        {
            sfStatusText.Text = $"引擎状态：{SoundFontGuitarEngine.GetActiveEngineStatusText()}（可分别挂载第三方 .sf2）";
            foreach (var r in slotRefreshers) r();
        }
        RefreshSoundFontUi();

        // ─── Section 3: Full Library Backup & Rolling Snapshots ──────────────────────
        contentStack.Children.Add(AppDialogs.CreateSectionHeader("整库备份与自动历史快照"));

        var manualBackupActions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        var exportAllBtn = AppDialogs.CreatePrimaryButton(owner, "导出整库...", minWidth: 96);
        exportAllBtn.Margin = new Thickness(0, 0, 8, 0);
        var importAllBtn = AppDialogs.CreateAccentOutlineButton(owner, "恢复整库...", minWidth: 96);
        manualBackupActions.Children.Add(exportAllBtn);
        manualBackupActions.Children.Add(importAllBtn);

        var manualBackupCard = new Ui.CardControl
        {
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            Padding = new Thickness(14, 10, 14, 10),
            Margin = new Thickness(0, 0, 0, 8),
            Icon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.ArrowDownload24, 18, AppDialogs.AccentBrush),
            Header = AppDialogs.CreateCardHeader(
                "手动导出与恢复整库备份",
                "支持 SQLite (.db) 与旧版 JSON，含全部曲谱、分类与自定义和弦"),
            Content = manualBackupActions
        };
        contentStack.Children.Add(manualBackupCard);

        var snapshotPanel = new StackPanel();
        var snapshotBtnRow = new WrapPanel { Margin = new Thickness(0, 0, 0, 8) };
        var snapshotNowBtn = AppDialogs.CreateSecondaryButton(owner, "立即创建快照", minWidth: 102);
        snapshotNowBtn.Margin = new Thickness(0, 0, 8, 2);
        var restoreSnapshotBtn = AppDialogs.CreateSecondaryButton(owner, "恢复选中快照", minWidth: 102);
        restoreSnapshotBtn.Margin = new Thickness(0, 0, 0, 2);
        restoreSnapshotBtn.IsEnabled = false;
        snapshotBtnRow.Children.Add(snapshotNowBtn);
        snapshotBtnRow.Children.Add(restoreSnapshotBtn);
        snapshotPanel.Children.Add(snapshotBtnRow);

        var backupsList = new ListBox
        {
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            FontSize = 12,
            Padding = new Thickness(4),
            MinHeight = 126,
            MaxHeight = 200
        };
        snapshotPanel.Children.Add(backupsList);

        var snapshotsCard = new Ui.CardExpander
        {
            IsExpanded = true,
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            ContentPadding = new Thickness(14, 10, 14, 12),
            Margin = new Thickness(0, 0, 0, 4),
            Icon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.History24, 18, AppDialogs.AccentBrush),
            Header = AppDialogs.CreateCardHeader(
                "自动历史快照",
                $"每次保存曲库时自动在 backups 目录保留最近 {store.MaxRollingBackups} 份历史快照"),
            Content = snapshotPanel
        };
        contentStack.Children.Add(snapshotsCard);

        // ─── Footer ──────────────────────────────────────────────────────────────────
        var footer = new DockPanel { LastChildFill = false };
        var statusText = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxWidth = 460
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
                pathInfoBar.Title = "环境变量已接管数据目录";
                pathInfoBar.Message = "当前正由环境变量 XIANPU_DATA_DIR 指定数据目录，界面修改已锁定。";
                pathInfoBar.Severity = Ui.InfoBarSeverity.Warning;
                changeDirBtn.IsEnabled = false;
                resetDirBtn.IsEnabled = false;
            }
            else if (store.IsUsingCustomDataDirectory)
            {
                pathInfoBar.Title = "已启用自定义数据目录";
                pathInfoBar.Message = "配置记录在默认目录的 settings.json 中，升级或重装软件不会丢失。";
                pathInfoBar.Severity = Ui.InfoBarSeverity.Success;
                changeDirBtn.IsEnabled = true;
                resetDirBtn.IsEnabled = true;
            }
            else
            {
                pathInfoBar.Title = "本地 SQLite 曲库就绪";
                pathInfoBar.Message = "结构化曲库采用本地 SQLite（stringnote.db · WAL 模式），音频托管在 assets/ 目录，升级重装均不覆盖。";
                pathInfoBar.Severity = Ui.InfoBarSeverity.Informational;
                changeDirBtn.IsEnabled = true;
                resetDirBtn.IsEnabled = false;
            }

            long dbTotalBytes = 0;
            foreach (var suffix in new[] { "", "-wal", "-shm" })
            {
                var p = store.LibraryPath + suffix;
                if (File.Exists(p))
                    dbTotalBytes += new FileInfo(p).Length;
            }
            var songCount = getCurrentLibrary().Songs.Count;
            var dbSizeLabel = dbTotalBytes > 0
                ? $"{Math.Max(1, (int)Math.Round(dbTotalBytes / 1024.0))} KB"
                : (songCount > 0 ? "内存中" : "尚未落盘");
            dbKpiValue.Text = $"stringnote.db · {songCount} 首曲谱 · {dbSizeLabel}";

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

                var (restoredLib, restoredTracks) = store.RestoreFromBackupFile(filePath, backupLib);
                var trackSuffix = restoredTracks > 0 ? $"、{restoredTracks} 条伴奏绑定" : "";
                applyLoadedLibrary(restoredLib, $"已从备份恢复整库（共 {restoredLib.Songs.Count} 首曲谱{trackSuffix}）。");
                RefreshPathUi();
                RefreshBackupsUi();
                statusText.Text = $"已恢复整库（共 {restoredLib.Songs.Count} 首{trackSuffix}），旧曲库已自动留存快照。";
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
            badgeText: "库",
            badgeIcon: Ui.SymbolRegular.Database24);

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
