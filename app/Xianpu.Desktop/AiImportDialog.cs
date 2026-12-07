using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Ui = Wpf.Ui.Controls;

namespace Xianpu.Desktop;

internal sealed record AiImportDialogResult(bool Accepted, bool AppendToCurrent, AiImportResult? Parsed);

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
        var winWidth = Math.Max(700, Math.Min(920, workArea.Width * 0.88));
        var winHeight = Math.Max(560, Math.Min(740, workArea.Height * 0.89));

        var window = AppDialogs.CreateCardWindow(
            owner,
            "AI 识谱导入",
            "外挂式 Prompt 协作：复制专属 Prompt 连同乐谱图片发给任意 AI，再把返回的 JSON 粘贴到下方直接导入",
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

        // ─── Step 1 Card: Mode Selection + Solo Options + Prompt Preview ──────────────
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
        DockPanel.SetDock(copyPromptBtn, Dock.Right);
        step1Bar.Children.Add(copyPromptBtn);

        var modePanel = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        modePanel.Children.Add(new Border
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

        var vocalRadio = new RadioButton
        {
            Content = "弹唱谱（歌词 + 和弦）",
            GroupName = "AiImportMode",
            IsChecked = initialMode == AiImportMode.Vocal,
            FontSize = 12.2,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 2, 12, 2),
            Cursor = Cursors.Hand
        };
        var fingerstyleRadio = new RadioButton
        {
            Content = "指弹谱（纯六线谱 / 多页）",
            GroupName = "AiImportMode",
            IsChecked = initialMode == AiImportMode.Fingerstyle,
            FontSize = 12.2,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 2, 12, 2),
            Cursor = Cursors.Hand
        };
        var soloRadio = new RadioButton
        {
            Content = "电吉他 Solo（主旋律加花）",
            GroupName = "AiImportMode",
            IsChecked = initialMode == AiImportMode.ElectricSolo,
            FontSize = 12.2,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 2, 6, 2),
            Cursor = Cursors.Hand
        };
        modePanel.Children.Add(vocalRadio);
        modePanel.Children.Add(fingerstyleRadio);
        modePanel.Children.Add(soloRadio);
        step1Bar.Children.Add(modePanel);
        step1Stack.Children.Add(step1Bar);

        // Type 3 Electric Solo Parameter Strip (Collapsed for Type 1/2)
        var soloOptionsBorder = new Border
        {
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = new SolidColorBrush(Color.FromRgb(197, 224, 207)), // #C5E0CF
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(7),
            Padding = new Thickness(10, 6, 10, 6),
            Margin = new Thickness(0, 0, 0, 8),
            Visibility = initialMode == AiImportMode.ElectricSolo ? Visibility.Visible : Visibility.Collapsed
        };

        var soloWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };

        static TextBlock MakeOptLabel(string text) => new()
        {
            Text = text,
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.AccentHoverBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 2, 5, 2)
        };

        soloWrap.Children.Add(MakeOptLabel("风格"));
        var styleBox = new ComboBox { Width = 104, Height = 25, FontSize = 11.5, Margin = new Thickness(0, 2, 12, 2) };
        foreach (var s in new[] { "流行抒情", "港摇经典", "Blues 蓝调", "日系华丽" })
            styleBox.Items.Add(new ComboBoxItem { Content = s, Tag = s });
        styleBox.SelectedIndex = 0;
        soloWrap.Children.Add(styleBox);

        soloWrap.Children.Add(MakeOptLabel("把位"));
        var posBox = new ComboBox { MinWidth = 148, Height = 25, FontSize = 11.5, Margin = new Thickness(0, 2, 12, 2) };
        if (fretboardContext is not null)
            posBox.Items.Add(new ComboBoxItem { Content = $"当前指板：{fretboardContext.PositionLabel}", Tag = "fretboard" });
        posBox.Items.Add(new ComboBoxItem { Content = "中把位甜区 (5–12品)", Tag = "mid" });
        posBox.Items.Add(new ComboBoxItem { Content = "高把位张力 (10–17品)", Tag = "high" });
        posBox.Items.Add(new ComboBoxItem { Content = "低中把位温暖 (3–9品)", Tag = "lowmid" });
        posBox.SelectedIndex = 0;
        soloWrap.Children.Add(posBox);

        soloWrap.Children.Add(MakeOptLabel("加花密度"));
        var densityBox = new ComboBox { Width = 118, Height = 25, FontSize = 11.5, Margin = new Thickness(0, 2, 10, 2) };
        densityBox.Items.Add(new ComboBoxItem { Content = "原味轻饰（保旋律）", Tag = "light" });
        densityBox.Items.Add(new ComboBoxItem { Content = "标准主奏（级数加花）", Tag = "standard" });
        densityBox.Items.Add(new ComboBoxItem { Content = "华丽炫技（快句双音）", Tag = "rich" });
        densityBox.SelectedIndex = 1;
        soloWrap.Children.Add(densityBox);

        CheckBox? useCurrentSongCheck = null;
        ComboBox? barCountBox = null;
        if (currentSongSource is not null)
        {
            useCurrentSongCheck = new CheckBox
            {
                Content = $"按当前曲谱编间奏（免传图 · {currentSongSource.ConcertKey}调）",
                IsChecked = false,
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.AccentHoverBrush,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 2, 6, 2),
                Cursor = Cursors.Hand,
                ToolTip = $"直接带入《{currentSongSource.Title}》的实际音高和弦进行（{string.Join(" → ", currentSongSource.ConcertChordProgression.Take(6))}），无需上传图片即可让 AI 生成间奏 Solo"
            };
            soloWrap.Children.Add(useCurrentSongCheck);

            barCountBox = new ComboBox
            {
                Width = 68,
                Height = 24,
                FontSize = 11,
                Margin = new Thickness(0, 2, 8, 2),
                Visibility = Visibility.Collapsed,
                ToolTip = "生成的间奏 Solo 小节数"
            };
            barCountBox.Items.Add(new ComboBoxItem { Content = "4 小节", Tag = 4 });
            barCountBox.Items.Add(new ComboBoxItem { Content = "8 小节", Tag = 8 });
            barCountBox.Items.Add(new ComboBoxItem { Content = "12 小节", Tag = 12 });
            barCountBox.SelectedIndex = 1;
            soloWrap.Children.Add(barCountBox);
        }

        if (fretboardContext is not null)
        {
            var fbContent = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            fbContent.Children.Add(AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Target24, 13, AppDialogs.AccentBrush));
            fbContent.Children.Add(new TextBlock
            {
                Text = $"{fretboardContext.KeyLabel} · {fretboardContext.ScaleName}",
                FontSize = 11,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.AccentHoverBrush,
                Margin = new Thickness(4, 0, 0, 0),
                VerticalAlignment = VerticalAlignment.Center
            });

            var fbPill = new Border
            {
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(197, 224, 207)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(8, 2, 8, 2),
                Margin = new Thickness(0, 2, 0, 2),
                VerticalAlignment = VerticalAlignment.Center,
                Child = fbContent
            };
            soloWrap.Children.Add(fbPill);
        }

        soloOptionsBorder.Child = soloWrap;
        step1Stack.Children.Add(soloOptionsBorder);

        var promptBox = new TextBox
        {
            MinHeight = 76,
            MaxHeight = 126,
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
            Text = "粘贴 AI 回复内容（支持整段粘贴，自动提取 JSON，也兼容 .xianpu.json）",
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
        var statusText = new TextBlock
        {
            Text = initialMode == AiImportMode.ElectricSolo
                ? "提示：上传带简谱/主旋律的弹唱谱或指弹谱效果最佳；导入后软件会自动进行跨把跳跃同音优化与调内音体检。"
                : hasCurrentSong
                    ? "提示：多页长谱可先导入第 1 页为新曲谱，再逐页粘贴后点「追加到当前曲谱」拼接。"
                    : "提示：可先测试粘贴 AI 返回的 ```json ... ``` 内容并点击「导入为新曲谱」。",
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
        appendBtn.ToolTip = "保留当前打开的曲谱，将本次导入的歌词段落、指弹或 Solo 小节接在末尾";

        var importNewBtn = AppDialogs.CreatePrimaryButton(owner, "导入为新曲谱", minWidth: 118);

        rightBtns.Children.Add(cancelBtn);
        rightBtns.Children.Add(appendBtn);
        rightBtns.Children.Add(importNewBtn);
        footer.Children.Add(rightBtns);
        bottomStack.Children.Add(footer);

        Grid.SetRow(bottomStack, 1);
        root.Children.Add(bottomStack);

        // ─── Wiring ───────────────────────────────────────────────────────────────────
        ElectricSoloPromptOptions ReadSoloOptions()
        {
            var style = (styleBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "流行抒情";
            var pos = (posBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "mid";
            var density = (densityBox.SelectedItem as ComboBoxItem)?.Tag as string ?? "standard";
            var useSong = useCurrentSongCheck?.IsChecked == true;
            var bars = (barCountBox?.SelectedItem as ComboBoxItem)?.Tag is int b ? b : 8;
            return new ElectricSoloPromptOptions(
                style,
                pos,
                density,
                fretboardContext,
                CurrentSongSource: useSong ? currentSongSource : null,
                TargetBarCount: bars);
        }

        void SyncModePrompt()
        {
            var isFingerstyle = fingerstyleRadio.IsChecked == true;
            var isSolo = soloRadio.IsChecked == true;

            soloOptionsBorder.Visibility = isSolo ? Visibility.Visible : Visibility.Collapsed;
            if (barCountBox is not null)
                barCountBox.Visibility = isSolo && useCurrentSongCheck?.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
            promptBox.Text = isSolo
                ? AiScoreImporter.BuildElectricSoloPrompt(ReadSoloOptions())
                : isFingerstyle
                    ? AiScoreImporter.FingerstylePrompt
                    : AiScoreImporter.VocalPrompt;

            vocalRadio.Foreground = (!isFingerstyle && !isSolo) ? AppDialogs.AccentHoverBrush : AppDialogs.BodyBrush;
            fingerstyleRadio.Foreground = isFingerstyle ? AppDialogs.AccentHoverBrush : AppDialogs.BodyBrush;
            soloRadio.Foreground = isSolo ? AppDialogs.AccentHoverBrush : AppDialogs.BodyBrush;
        }

        vocalRadio.Checked += (_, _) => SyncModePrompt();
        fingerstyleRadio.Checked += (_, _) => SyncModePrompt();
        soloRadio.Checked += (_, _) => SyncModePrompt();
        styleBox.SelectionChanged += (_, _) => { if (soloRadio.IsChecked == true) SyncModePrompt(); };
        posBox.SelectionChanged += (_, _) => { if (soloRadio.IsChecked == true) SyncModePrompt(); };
        densityBox.SelectionChanged += (_, _) => { if (soloRadio.IsChecked == true) SyncModePrompt(); };
        if (useCurrentSongCheck is not null)
        {
            useCurrentSongCheck.Checked += (_, _) =>
            {
                if (soloRadio.IsChecked == true) SyncModePrompt();
                statusText.Foreground = AppDialogs.AccentHoverBrush;
                statusText.Text = $"已切换免传图模式：Prompt 已带入《{currentSongSource!.Title}》原唱实际音高和弦进行，复制发给任意 AI 后点「追加到当前曲谱」即可插入间奏。";
            };
            useCurrentSongCheck.Unchecked += (_, _) => { if (soloRadio.IsChecked == true) SyncModePrompt(); };
        }
        if (barCountBox is not null)
            barCountBox.SelectionChanged += (_, _) => { if (soloRadio.IsChecked == true) SyncModePrompt(); };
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
                var modeName = soloRadio.IsChecked == true
                    ? "电吉他 Solo"
                    : fingerstyleRadio.IsChecked == true
                        ? "指弹谱"
                        : "弹唱谱";
                statusText.Foreground = AppDialogs.AccentHoverBrush;
                statusText.Text = $"已复制【{modeName}】专属 Prompt，请连同乐谱图片发给任意 AI，再把回复粘贴到下方。";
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

        window.Loaded += (_, _) => inputBox.Focus();

        var ok = window.ShowDialog() == true;
        return ok && parsedResult is not null
            ? new AiImportDialogResult(true, appendChosen, parsedResult)
            : new AiImportDialogResult(false, false, null);
    }
}
