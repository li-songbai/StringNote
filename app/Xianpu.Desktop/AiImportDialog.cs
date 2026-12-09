using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Ui = Wpf.Ui.Controls;

namespace Xianpu.Desktop;

internal sealed record AiImportDialogResult(bool Accepted, bool AppendToCurrent, AiImportResult? Parsed, bool CompactVocalPhrases = false);

internal static class AiImportDialog
{
    public static AiImportDialogResult Show(
        Window? owner,
        bool hasCurrentSong,
        AiImportMode initialMode = AiImportMode.Vocal,
        ElectricSoloFretboardContext? fretboardContext = null,
        CurrentSongSoloSource? currentSongSource = null)
    {
        var workArea = SystemParameters.WorkArea;
        var winWidth = Math.Max(720, Math.Min(940, workArea.Width * 0.88));
        var winHeight = Math.Max(580, Math.Min(760, workArea.Height * 0.90));

        var window = AppDialogs.CreateCardWindow(
            owner,
            "AI 识谱与电吉他编排",
            "识谱导入严格照图转录为结构化曲谱；AI 编排先检索分析歌曲并追问敲定方向，再按电吉他标准结构出谱",
            winWidth,
            winHeight,
            resizable: true,
            out var root,
            badgeText: "AI",
            badgeIcon: Ui.SymbolRegular.Sparkle24);

        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Row 0: Two-Step Studio Surface
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Row 1: Status & Footer

        AiImportResult? parsedResult = null;
        var appendChosen = false;

        var surfaceGrid = new Grid { Margin = new Thickness(12, 10, 12, 10) };
        surfaceGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Step 1 Card
        surfaceGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Step 2 Card

        var surfaceFrame = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(244, 244, 245)), // #F4F4F5 Studio Canvas
            BorderBrush = AppDialogs.DividerBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Margin = new Thickness(0, 0, 0, 10),
            Child = surfaceGrid
        };
        Grid.SetRow(surfaceFrame, 0);
        root.Children.Add(surfaceFrame);

        // ─── Step 1 Card: Two-Category Mode Selector + Arrange Options + Prompt Preview ───────
        var step1Stack = new StackPanel();
        var step1Bar = new DockPanel { Margin = new Thickness(0, 0, 0, 8), LastChildFill = true };

        var copyPromptIcon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Copy24, 14, AppDialogs.AccentHoverBrush);
        var copyPromptLabel = new TextBlock { Text = "复制 Prompt", Margin = new Thickness(6, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
        var copyPromptContent = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        copyPromptContent.Children.Add(copyPromptIcon);
        copyPromptContent.Children.Add(copyPromptLabel);

        var copyPromptBtn = AppDialogs.CreateAccentOutlineButton(owner, "复制 Prompt", minWidth: 118);
        copyPromptBtn.Content = copyPromptContent;
        copyPromptBtn.Padding = new Thickness(12, 4, 12, 4);
        copyPromptBtn.Margin = new Thickness(8, 0, 0, 0);
        copyPromptBtn.VerticalAlignment = VerticalAlignment.Center;
        DockPanel.SetDock(copyPromptBtn, Dock.Right);
        step1Bar.Children.Add(copyPromptBtn);

        var activeMode = initialMode;
        var modeButtons = new Dictionary<AiImportMode, Button>();

        Button CreateModeChip(AiImportMode mode, string label, string tip)
        {
            var btn = new Button
            {
                Content = label,
                FontSize = 12,
                Padding = new Thickness(10, 4, 10, 4),
                Margin = new Thickness(0, 2, 4, 2),
                Cursor = Cursors.Hand,
                ToolTip = tip
            };
            modeButtons[mode] = btn;
            return btn;
        }

        static Border CreateGroupBadge(string text, bool isArrange) => new()
        {
            Background = isArrange ? AppDialogs.AccentLightBrush : new SolidColorBrush(Color.FromRgb(244, 244, 245)),
            BorderBrush = isArrange ? new SolidColorBrush(Color.FromRgb(197, 224, 207)) : AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(7, 2, 7, 2),
            Margin = new Thickness(0, 2, 6, 2),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock
            {
                Text = text,
                FontSize = 10.8,
                FontWeight = FontWeights.SemiBold,
                Foreground = isArrange ? AppDialogs.AccentHoverBrush : AppDialogs.MutedBrush
            }
        };

        var modeWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        modeWrap.Children.Add(new Border
        {
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = new SolidColorBrush(Color.FromRgb(197, 224, 207)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(7, 2, 7, 2),
            Margin = new Thickness(0, 2, 8, 2),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock
            {
                Text = "第一步",
                FontSize = 11,
                FontWeight = FontWeights.Bold,
                Foreground = AppDialogs.AccentHoverBrush
            }
        });

        // Category 1: Pure OCR Transcription (Image -> Structured Data)
        modeWrap.Children.Add(CreateGroupBadge("识谱导入", isArrange: false));
        modeWrap.Children.Add(CreateModeChip(AiImportMode.Vocal, "弹唱谱", "看图转录歌词 + 内联和弦（严格照图抄录，不增删和弦）"));
        modeWrap.Children.Add(CreateModeChip(AiImportMode.Fingerstyle, "指弹谱", "看图转录木吉他指弹六线谱（保留打板、泛音、延音与反复记号）"));
        modeWrap.Children.Add(CreateModeChip(AiImportMode.ElectricTab, "电吉他谱", "看图忠实抄录现成电吉他六线谱 / Guitar Pro 截图（推弦、揉弦、闷音、点弦，零自由改编）"));

        modeWrap.Children.Add(new Border
        {
            Width = 1,
            Height = 16,
            Background = AppDialogs.CardBorderBrush,
            Margin = new Thickness(6, 2, 10, 2),
            VerticalAlignment = VerticalAlignment.Center
        });

        // Category 2: AI Arrangement (Non-electric material / song -> Electric Guitar Structure)
        modeWrap.Children.Add(CreateGroupBadge("AI 编排", isArrange: true));
        modeWrap.Children.Add(CreateModeChip(AiImportMode.ElectricSolo, "电吉他编排", "输入弹唱谱/简谱/钢琴谱或歌名，AI 先检索原曲并追问确认情感与编配方向，再按电吉他标准结构出谱"));

        step1Bar.Children.Add(modeWrap);
        step1Stack.Children.Add(step1Bar);

        // ─── Electric Arrangement Reference Strip (Collapsed for pure OCR modes) ──────
        var arrangeOptionsBorder = new Border
        {
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderThickness = new Thickness(0),
            CornerRadius = new CornerRadius(7),
            Padding = new Thickness(10, 8, 10, 8),
            Margin = new Thickness(0, 0, 0, 8),
            Visibility = initialMode == AiImportMode.ElectricSolo ? Visibility.Visible : Visibility.Collapsed
        };

        var arrangeStack = new StackPanel();

        // Row 1: Optional Guitarist Reference Chips + Custom Input
        var guitaristGrid = new Grid();
        guitaristGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(68) });
        guitaristGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var guitaristLbl = new TextBlock
        {
            Text = "参考乐手",
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Top,
            Margin = new Thickness(0, 5, 8, 2)
        };
        Grid.SetColumn(guitaristLbl, 0);
        guitaristGrid.Children.Add(guitaristLbl);

        var guitaristRow = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };

        string? selectedPresetId = null; // null = AI 结合原曲推荐
        var presetChipBtns = new List<(string? Id, Button Btn)>();

        Button AddGuitaristChip(string? id, string label, string tip)
        {
            var b = new Button
            {
                Content = label,
                FontSize = 11.2,
                Padding = new Thickness(8, 2.5, 8, 2.5),
                Margin = new Thickness(0, 2, 5, 2),
                Cursor = Cursors.Hand,
                ToolTip = tip
            };
            presetChipBtns.Add((id, b));
            guitaristRow.Children.Add(b);
            return b;
        }

        AddGuitaristChip(null, "不限（AI 推荐）", "不预设乐手，让 AI 先检索原曲情绪后再为你推荐最贴切的演奏语汇");
        foreach (var preset in AiScoreImporter.GuitaristReferencePresets)
            AddGuitaristChip(preset.Id, preset.Name, preset.Cue);

        var customGuitaristGrid = new Grid { Width = 128, Height = 25, Margin = new Thickness(4, 2, 0, 2), VerticalAlignment = VerticalAlignment.Center };
        var customGuitaristBox = new TextBox
        {
            FontSize = 11.2,
            Padding = new Thickness(7, 2, 7, 2),
            VerticalContentAlignment = VerticalAlignment.Center,
            Background = Brushes.White,
            BorderBrush = AppDialogs.InputBorderBrush,
            BorderThickness = new Thickness(1),
            ToolTip = "也可直接手填其他乐手名（如 Eric Clapton、Tom Misch、押尾等），填了将覆盖左侧选项"
        };
        var customPlaceholder = new TextBlock
        {
            Text = "或手填其他乐手…",
            FontSize = 11,
            Foreground = AppDialogs.FaintBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(8, 0, 4, 0),
            IsHitTestVisible = false
        };
        customGuitaristGrid.Children.Add(customGuitaristBox);
        customGuitaristGrid.Children.Add(customPlaceholder);
        guitaristRow.Children.Add(customGuitaristGrid);
        Grid.SetColumn(guitaristRow, 1);
        guitaristGrid.Children.Add(guitaristRow);
        arrangeStack.Children.Add(guitaristGrid);

        // Row 2: Optional Song & Fretboard Soft Context Checkboxes (Left-aligned in Column 1)
        CheckBox? useCurrentSongCheck = null;
        CheckBox? useFretboardCheck = null;
        if (currentSongSource is not null || fretboardContext is not null)
        {
            var ctxGrid = new Grid { Margin = new Thickness(0, 6, 0, 0) };
            ctxGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(68) });
            ctxGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            var ctxLbl = new TextBlock
            {
                Text = "参考上下文",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(0, 3, 8, 2)
            };
            Grid.SetColumn(ctxLbl, 0);
            ctxGrid.Children.Add(ctxLbl);

            var ctxChecks = new StackPanel();
            if (currentSongSource is not null)
            {
                useCurrentSongCheck = new CheckBox
                {
                    Content = $"带入当前曲谱（《{currentSongSource.Title}》 · {currentSongSource.ConcertKey}调和弦，免传图亦可）",
                    IsChecked = false,
                    FontSize = 11.5,
                    Foreground = AppDialogs.BodyBrush,
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(0, 1, 0, 3),
                    Cursor = Cursors.Hand,
                    ToolTip = $"将当前曲谱的实际音高和弦进行（{string.Join(" → ", currentSongSource.ConcertChordProgression.Take(6))}）附带给 AI 作为和声参考"
                };
                ctxChecks.Children.Add(useCurrentSongCheck);
            }

            if (fretboardContext is not null)
            {
                useFretboardCheck = new CheckBox
                {
                    Content = $"带入指板参考（{fretboardContext.KeyLabel} · {fretboardContext.ScaleName} · {fretboardContext.PositionLabel}）",
                    IsChecked = true,
                    FontSize = 11.5,
                    Foreground = AppDialogs.BodyBrush,
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(0, 1, 0, 1),
                    Cursor = Cursors.Hand,
                    ToolTip = "将当前乐理指板的调性与关注把位作为软参考附带给 AI（不强迫限制发挥）"
                };
                ctxChecks.Children.Add(useFretboardCheck);
            }

            Grid.SetColumn(ctxChecks, 1);
            ctxGrid.Children.Add(ctxChecks);
            arrangeStack.Children.Add(ctxGrid);
        }

        arrangeOptionsBorder.Child = arrangeStack;
        step1Stack.Children.Add(arrangeOptionsBorder);

        var promptBox = new TextBox
        {
            MinHeight = 76,
            MaxHeight = 104,
            IsReadOnly = true,
            TextWrapping = TextWrapping.Wrap,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            FontSize = 11.5,
            Foreground = AppDialogs.BodyBrush,
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            Padding = new Thickness(9, 7, 9, 7)
        };
        step1Stack.Children.Add(promptBox);

        var step1Card = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 10, 12, 10),
            Margin = new Thickness(0, 0, 0, 8),
            Child = step1Stack
        };
        Grid.SetRow(step1Card, 0);
        surfaceGrid.Children.Add(step1Card);

        // ─── Step 2 Card: Paste Header + JSON Input Box ───────────────────────────────
        var step2Grid = new Grid();
        step2Grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        step2Grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var step2Bar = new DockPanel { Margin = new Thickness(0, 0, 0, 8), LastChildFill = true };
        var pasteActions = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(8, 0, 0, 0) };

        var pasteContent = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        pasteContent.Children.Add(AppDialogs.CreateFluentIcon(Ui.SymbolRegular.ClipboardPaste24, 13, AppDialogs.BodyBrush));
        pasteContent.Children.Add(new TextBlock { Text = "粘贴剪贴板", Margin = new Thickness(5, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center });

        var pasteBtn = AppDialogs.CreateSecondaryButton(owner, "粘贴剪贴板", minWidth: 94);
        pasteBtn.Content = pasteContent;
        pasteBtn.Padding = new Thickness(9, 3, 9, 3);
        pasteBtn.FontSize = 11.5;
        pasteBtn.Margin = new Thickness(0, 0, 6, 0);

        var clearBtn = AppDialogs.CreateSecondaryButton(owner, "清空", minWidth: 56);
        clearBtn.Padding = new Thickness(9, 3, 9, 3);
        clearBtn.FontSize = 11.5;
        pasteActions.Children.Add(pasteBtn);
        pasteActions.Children.Add(clearBtn);
        DockPanel.SetDock(pasteActions, Dock.Right);
        step2Bar.Children.Add(pasteActions);

        var step2TitlePanel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        step2TitlePanel.Children.Add(new Border
        {
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = new SolidColorBrush(Color.FromRgb(197, 224, 207)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(5),
            Padding = new Thickness(7, 2, 7, 2),
            Margin = new Thickness(0, 0, 8, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock
            {
                Text = "第二步",
                FontSize = 11,
                FontWeight = FontWeights.Bold,
                Foreground = AppDialogs.AccentHoverBrush
            }
        });
        step2TitlePanel.Children.Add(new TextBlock
        {
            Text = "粘贴 AI 最终输出的 JSON（支持整段粘贴，自动提取代码块，也兼容 .xianpu.json）",
            FontSize = 12.2,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis
        });
        step2Bar.Children.Add(step2TitlePanel);
        Grid.SetRow(step2Bar, 0);
        step2Grid.Children.Add(step2Bar);

        var inputBox = new TextBox
        {
            MinHeight = 110,
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"),
            FontSize = 12,
            Foreground = AppDialogs.TitleBrush,
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.InputBorderBrush,
            BorderThickness = new Thickness(1),
            Padding = new Thickness(9, 7, 9, 7),
            ToolTip = "直接粘贴 AI 输出（带不带 ```json ``` 代码块或前后说明文字都可以）"
        };
        Grid.SetRow(inputBox, 1);
        step2Grid.Children.Add(inputBox);

        var step2Card = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 10, 12, 10),
            Child = step2Grid
        };
        Grid.SetRow(step2Card, 1);
        surfaceGrid.Children.Add(step2Card);

        // ─── Row 1: Status Bar + Footer Buttons ───────────────────────────────────────
        var bottomStack = new StackPanel();
        var compactVocalPhrases = new Ui.ToggleSwitch
        {
            Content = "紧凑排版",
            IsChecked = true,
            Margin = new Thickness(0, 0, 0, 8),
            ToolTip = "合并同段中排得下一行的歌词短句。关闭可保留 JSON 原分行。"
        };
        bottomStack.Children.Add(compactVocalPhrases);
        var statusText = new TextBlock
        {
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(2, 0, 2, 10)
        };
        bottomStack.Children.Add(statusText);

        var footer = new DockPanel { LastChildFill = false };
        var rightBtns = new StackPanel { Orientation = Orientation.Horizontal };
        DockPanel.SetDock(rightBtns, Dock.Right);

        var cancelBtn = AppDialogs.CreateSecondaryButton(owner, "取消", minWidth: 74);
        cancelBtn.IsCancel = true;
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);
        cancelBtn.Click += (_, _) => AppDialogs.CloseWithResult(window, false);

        var appendBtn = AppDialogs.CreateSecondaryButton(owner, "追加到当前曲谱", minWidth: 118);
        appendBtn.IsEnabled = hasCurrentSong;
        appendBtn.Margin = new Thickness(0, 0, 8, 0);
        appendBtn.ToolTip = "保留当前打开的曲谱，将本次导入的歌词段落、指弹或电吉他小节接在末尾";

        var importNewBtn = AppDialogs.CreatePrimaryButton(owner, "导入为新曲谱", minWidth: 118);

        rightBtns.Children.Add(cancelBtn);
        rightBtns.Children.Add(appendBtn);
        rightBtns.Children.Add(importNewBtn);
        footer.Children.Add(rightBtns);
        bottomStack.Children.Add(footer);

        Grid.SetRow(bottomStack, 1);
        root.Children.Add(bottomStack);

        // ─── Wiring ───────────────────────────────────────────────────────────────────
        static void StyleChipButton(Button btn, bool active)
        {
            if (active)
            {
                btn.Background = AppDialogs.AccentLightBrush;
                btn.BorderBrush = AppDialogs.AccentBrush;
                btn.Foreground = AppDialogs.AccentHoverBrush;
                btn.FontWeight = FontWeights.SemiBold;
            }
            else
            {
                btn.Background = Brushes.White;
                btn.BorderBrush = AppDialogs.CardBorderBrush;
                btn.Foreground = AppDialogs.BodyBrush;
                btn.FontWeight = FontWeights.Normal;
            }
        }

        ElectricSoloPromptOptions ReadArrangeOptions()
        {
            var customRef = customGuitaristBox.Text.Trim();
            var guitaristRef = !string.IsNullOrEmpty(customRef) ? customRef : selectedPresetId;
            var useSong = useCurrentSongCheck?.IsChecked == true;
            var useFb = useFretboardCheck?.IsChecked == true;
            return new ElectricSoloPromptOptions(
                GuitaristReference: guitaristRef,
                FretboardContext: useFb ? fretboardContext : null,
                CurrentSongSource: useSong ? currentSongSource : null);
        }

        void RefreshChipStyles()
        {
            var hasCustom = !string.IsNullOrWhiteSpace(customGuitaristBox.Text);
            foreach (var (id, btn) in presetChipBtns)
            {
                var isSelected = !hasCustom && string.Equals(id, selectedPresetId, StringComparison.OrdinalIgnoreCase);
                StyleChipButton(btn, isSelected);
            }
        }

        void SyncModePrompt(bool updateHint = true)
        {
            var isArrange = activeMode == AiImportMode.ElectricSolo;
            arrangeOptionsBorder.Visibility = isArrange ? Visibility.Visible : Visibility.Collapsed;

            foreach (var (m, btn) in modeButtons)
                StyleChipButton(btn, m == activeMode);

            RefreshChipStyles();

            compactVocalPhrases.Visibility = activeMode == AiImportMode.Vocal ? Visibility.Visible : Visibility.Collapsed;
            promptBox.Text = activeMode switch
            {
                AiImportMode.Fingerstyle => AiScoreImporter.FingerstylePrompt,
                AiImportMode.ElectricTab => AiScoreImporter.ElectricTabPrompt,
                AiImportMode.ElectricSolo => AiScoreImporter.BuildElectricSoloPrompt(ReadArrangeOptions()),
                _ => AiScoreImporter.VocalPrompt
            };

            if (updateHint)
            {
                statusText.Foreground = AppDialogs.MutedBrush;
                statusText.Text = activeMode switch
                {
                    AiImportMode.ElectricTab => "提示：【电吉他谱识谱】专用于现成的电吉他六线谱 / Guitar Pro 截图，AI 将严格逐音逐技巧忠实转录，不擅自改编。",
                    AiImportMode.ElectricSolo => "提示：【电吉他编排】发给 AI 后，AI 会先检索原曲情感并追问敲定编配方向；等聊定后把最终 JSON 贴回下方即可导入（小节上方自动附带原曲和弦）。",
                    AiImportMode.Fingerstyle => "提示：【指弹谱识谱】上传清晰木吉他指弹图；多页长谱可逐页粘贴后点「追加到当前曲谱」无缝拼接。",
                    _ => hasCurrentSong
                        ? "提示：【弹唱谱识谱】上传清晰弹唱谱图；多页长谱可先导入第 1 页为新曲谱，再逐页点「追加到当前曲谱」拼接。"
                        : "提示：【弹唱谱识谱】复制 Prompt 连同曲谱图片发给任意 AI，再把返回的 JSON 粘贴到下方点击「导入为新曲谱」。"
                };
            }
        }

        foreach (var (m, btn) in modeButtons)
        {
            var mode = m;
            btn.Click += (_, _) =>
            {
                activeMode = mode;
                SyncModePrompt();
            };
        }

        foreach (var (id, btn) in presetChipBtns)
        {
            var presetId = id;
            btn.Click += (_, _) =>
            {
                selectedPresetId = presetId;
                if (!string.IsNullOrEmpty(customGuitaristBox.Text))
                    customGuitaristBox.Clear();
                SyncModePrompt(updateHint: false);
            };
        }

        customGuitaristBox.TextChanged += (_, _) =>
        {
            customPlaceholder.Visibility = string.IsNullOrEmpty(customGuitaristBox.Text) ? Visibility.Visible : Visibility.Collapsed;
            if (activeMode == AiImportMode.ElectricSolo)
                SyncModePrompt(updateHint: false);
        };

        if (useCurrentSongCheck is not null)
        {
            useCurrentSongCheck.Checked += (_, _) =>
            {
                if (activeMode == AiImportMode.ElectricSolo) SyncModePrompt(updateHint: false);
                statusText.Foreground = AppDialogs.AccentHoverBrush;
                statusText.Text = $"已附带当前曲谱《{currentSongSource!.Title}》（{currentSongSource.ConcertKey} 调和弦进行），无需传图也可直接发给 AI 聊编配方向。";
            };
            useCurrentSongCheck.Unchecked += (_, _) =>
            {
                if (activeMode == AiImportMode.ElectricSolo) SyncModePrompt();
            };
        }

        if (useFretboardCheck is not null)
        {
            useFretboardCheck.Checked += (_, _) => { if (activeMode == AiImportMode.ElectricSolo) SyncModePrompt(updateHint: false); };
            useFretboardCheck.Unchecked += (_, _) => { if (activeMode == AiImportMode.ElectricSolo) SyncModePrompt(updateHint: false); };
        }

        SyncModePrompt();

        var copyResetTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1.8) };
        copyResetTimer.Tick += (_, _) =>
        {
            copyResetTimer.Stop();
            copyPromptIcon.Symbol = Ui.SymbolRegular.Copy24;
            copyPromptLabel.Text = "复制 Prompt";
        };
        window.Closed += (_, _) => copyResetTimer.Stop();

        copyPromptBtn.Click += (_, _) =>
        {
            try
            {
                Clipboard.SetText(promptBox.Text);
                copyPromptIcon.Symbol = Ui.SymbolRegular.Checkmark24;
                copyPromptLabel.Text = "已复制到剪贴板";
                copyResetTimer.Stop();
                copyResetTimer.Start();
                var modeName = activeMode switch
                {
                    AiImportMode.Fingerstyle => "识谱 · 指弹谱",
                    AiImportMode.ElectricTab => "识谱 · 电吉他谱",
                    AiImportMode.ElectricSolo => "AI 编排 · 电吉他编排",
                    _ => "识谱 · 弹唱谱"
                };
                statusText.Foreground = AppDialogs.AccentHoverBrush;
                statusText.Text = activeMode == AiImportMode.ElectricSolo
                    ? $"已复制【{modeName}】Prompt！发给 AI（可附原谱图片或直接写歌名），先聊定方向再把最终 JSON 贴回下方。"
                    : $"已复制【{modeName}】专属 Prompt，请连同乐谱图片发给任意 AI，再把返回的 JSON 粘贴到下方。";
            }
            catch (System.Runtime.InteropServices.ExternalException)
            {
                statusText.Foreground = AppDialogs.DangerBrush;
                statusText.Text = "剪贴板当前被其他程序占用，请稍后重试或手动选中上方 Prompt 按 Ctrl+C 复制。";
            }
        };

        pasteBtn.Click += (_, _) =>
        {
            try
            {
                if (Clipboard.ContainsText())
                {
                    inputBox.Text = Clipboard.GetText();
                    inputBox.CaretIndex = inputBox.Text.Length;
                    statusText.Foreground = AppDialogs.MutedBrush;
                    statusText.Text = "已从剪贴板填入内容，点击下方按钮即可解析导入。";
                }
                else
                {
                    statusText.Foreground = AppDialogs.DangerBrush;
                    statusText.Text = "剪贴板中没有文本内容。";
                }
            }
            catch (System.Runtime.InteropServices.ExternalException)
            {
                statusText.Foreground = AppDialogs.DangerBrush;
                statusText.Text = "剪贴板当前被其他程序占用，请直接在下方输入框按 Ctrl+V 粘贴。";
            }
            inputBox.Focus();
        };

        clearBtn.Click += (_, _) =>
        {
            inputBox.Clear();
            statusText.Foreground = AppDialogs.MutedBrush;
            statusText.Text = "已清空输入框。";
            inputBox.Focus();
        };

        void TryImport(bool append)
        {
            try
            {
                parsedResult = AiScoreImporter.Parse(inputBox.Text);
                appendChosen = append;
                AppDialogs.CloseWithResult(window, true);
            }
            catch (InvalidDataException ex)
            {
                statusText.Foreground = AppDialogs.DangerBrush;
                statusText.Text = ex.Message;
                inputBox.Focus();
            }
        }

        appendBtn.Click += (_, _) => TryImport(append: true);
        importNewBtn.Click += (_, _) => TryImport(append: false);

        window.Loaded += (_, _) => copyPromptBtn.Focus();

        var ok = window.ShowDialog() == true;
        return ok && parsedResult is not null
            ? new AiImportDialogResult(true, appendChosen, parsedResult,
                activeMode == AiImportMode.Vocal && compactVocalPhrases.IsChecked == true)
            : new AiImportDialogResult(false, false, null);
    }
}
