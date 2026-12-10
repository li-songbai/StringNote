using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;

namespace Xianpu.Desktop;

public sealed record TabEditorResult(bool Saved, bool Deleted, TabSection? Section);

internal static class TabEditorWindow
{
    private static readonly string[] StringNames = ["1弦 (e)", "2弦 (B)", "3弦 (G)", "4弦 (D)", "5弦 (A)", "6弦 (E)"];
    private static readonly string[] TimeSignatures = ["4/4", "3/4", "6/8", "2/4", "5/4", "7/8", "12/8"];
    private static readonly int[] ColumnOptions = [4, 6, 8, 12, 16, 24, 32, 48, 64];
    private static readonly int[] RepeatCountOptions = [2, 3, 4, 6];

    public static TabEditorResult Show(
        Window? owner,
        TabSection? existing,
        IReadOnlyList<LyricLine> lyricLines,
        TabSectionKind defaultKind = TabSectionKind.Intro,
        int defaultInsertAfterLine = -1,
        int initialBpm = 92,
        int capoFret = 0)
    {
        var isNew = existing is null;
        var working = existing is not null
            ? existing.Clone()
            : CreateDefaultSection(defaultKind, defaultInsertAfterLine, lyricLines.Count);

        if (working.Bars.Count == 0)
            working.Bars.Add(new TabBar { ColumnCount = working.ColumnsPerBar });

        var workArea = SystemParameters.WorkArea;
        var winWidth = Math.Max(640, Math.Min(980, workArea.Width * 0.92));
        var winHeight = Math.Max(460, Math.Min(690, workArea.Height * 0.90));

        var window = AppDialogs.CreateCardWindow(
            owner,
            isNew ? "添加六线谱段落（前奏 / 间奏）" : $"编辑六线谱 · {working.Title}",
            "可选拓展组件 · 仅用于前奏、间奏等演奏片段记谱，全谱升降调与移调不会修改此处内容",
            winWidth,
            winHeight,
            resizable: true,
            out var root,
            badgeText: "六",
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.MusicNote224);

        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Meta bar
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Bar & preset toolbar
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Cell + keypad + chord mark
        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star), MinHeight = 190 }); // Interactive canvas
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Footer

        var syncing = false;
        var deleted = false;

        // ─── Row 0: Section Metadata ──────────────────────────────────────────────────
        var metaPanel = new WrapPanel { Margin = new Thickness(0, 0, 0, 8), VerticalAlignment = VerticalAlignment.Center };

        metaPanel.Children.Add(MakeCaption("类型"));
        var kindBox = new ComboBox { Width = 122, Margin = new Thickness(0, 2, 10, 2), FontSize = 12 };
        kindBox.Items.Add(new ComboBoxItem { Content = "前奏（开头）", Tag = TabSectionKind.Intro });
        kindBox.Items.Add(new ComboBoxItem { Content = "间奏（句间）", Tag = TabSectionKind.Interlude });
        kindBox.Items.Add(new ComboBoxItem { Content = "尾奏（结尾）", Tag = TabSectionKind.Outro });
        kindBox.SelectedIndex = working.Kind switch
        {
            TabSectionKind.Intro => 0,
            TabSectionKind.Outro => 2,
            _ => 1
        };
        metaPanel.Children.Add(kindBox);

        metaPanel.Children.Add(MakeCaption("标题"));
        var titleBox = new TextBox
        {
            Width = 168,
            Text = working.Title,
            FontSize = 12.5,
            Padding = new Thickness(7, 4, 7, 4),
            Margin = new Thickness(0, 2, 10, 2)
        };
        metaPanel.Children.Add(titleBox);

        var insertCaption = MakeCaption("插入位置");
        var insertAfterBox = new ComboBox
        {
            Width = 186,
            Margin = new Thickness(0, 2, 10, 2),
            FontSize = 12,
            ToolTip = "选择间奏插入在哪一句歌词之后"
        };
        PopulateInsertPositions(insertAfterBox, lyricLines, working.InsertAfterLineIndex);
        metaPanel.Children.Add(insertCaption);
        metaPanel.Children.Add(insertAfterBox);

        metaPanel.Children.Add(MakeCaption("拍号"));
        var timeSigBox = new ComboBox { Width = 72, IsEditable = false, Margin = new Thickness(0, 2, 10, 2), FontSize = 12 };
        foreach (var ts in TimeSignatures) timeSigBox.Items.Add(ts);
        var initialTs = TabPainter.TryParseTimeSignature(working.TimeSignature, out var tTop, out var tBot) ? $"{tTop}/{tBot}" : "4/4";
        if (!TimeSignatures.Contains(initialTs, StringComparer.Ordinal))
            timeSigBox.Items.Add(initialTs);
        timeSigBox.SelectedItem = initialTs;
        working.TimeSignature = initialTs;
        metaPanel.Children.Add(timeSigBox);

        metaPanel.Children.Add(MakeCaption("每小节格数"));
        var colsBox = new ComboBox { Width = 68, Margin = new Thickness(0, 2, 10, 2), FontSize = 12 };
        foreach (var c in ColumnOptions) colsBox.Items.Add(c);
        colsBox.SelectedItem = ColumnOptions.Contains(working.ColumnsPerBar) ? working.ColumnsPerBar : 8;
        metaPanel.Children.Add(colsBox);

        var immuneBadge = new Border
        {
            CornerRadius = new CornerRadius(6),
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = new SolidColorBrush(Color.FromRgb(148, 191, 164)),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(8, 3, 8, 3),
            Margin = new Thickness(0, 2, 0, 2),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock
            {
                Text = "不受变调影响",
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.AccentHoverBrush
            }
        };
        metaPanel.Children.Add(immuneBadge);

        Grid.SetRow(metaPanel, 0);
        root.Children.Add(metaPanel);

        // ─── Row 1: Bar & Preset Toolbar ──────────────────────────────────────────────
        var barToolbar = new WrapPanel { Margin = new Thickness(0, 0, 0, 8), VerticalAlignment = VerticalAlignment.Center };

        var playBpm = Math.Clamp(initialBpm > 0 ? initialBpm : 92, 40, 200);
        var playTabBtn = new Button
        {
            Content = "▶ 试听六线谱",
            Padding = new Thickness(10, 4, 10, 4),
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Background = AppDialogs.AccentBrush,
            Foreground = Brushes.White,
            BorderBrush = AppDialogs.AccentBrush,
            Cursor = Cursors.Hand,
            ToolTip = "实时合成原声吉他试听当前六线谱（自动展开反复记号 ||: :|| 与一房/二房跳房子，快捷键 F5）"
        };
        if (owner?.TryFindResource(typeof(Button)) is Style playBaseStyle)
            playTabBtn.Style = playBaseStyle;

        var bpmDownBtn = MakeSmallBtn(owner, "-");
        bpmDownBtn.Padding = new Thickness(6, 3, 6, 3);
        bpmDownBtn.Margin = new Thickness(0, 2, 2, 2);
        bpmDownBtn.ToolTip = "减慢试听速度 (-5 BPM)";
        var bpmLabel = new TextBlock
        {
            Text = $"{playBpm} BPM",
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center,
            MinWidth = 48,
            TextAlignment = TextAlignment.Center,
            Margin = new Thickness(2, 2, 2, 2)
        };
        var bpmUpBtn = MakeSmallBtn(owner, "+");
        bpmUpBtn.Padding = new Thickness(6, 3, 6, 3);
        bpmUpBtn.Margin = new Thickness(0, 2, 5, 2);
        bpmUpBtn.ToolTip = "加快试听速度 (+5 BPM)";

        var playSpeedRatio = 1.0;
        var speedBox = new ComboBox
        {
            Width = 78,
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            ToolTip = "慢速练 Solo 倍速（50% / 70% / 85% / 100%）"
        };
        speedBox.Items.Add(new ComboBoxItem { Content = "50%", Tag = 0.50 });
        speedBox.Items.Add(new ComboBoxItem { Content = "70%", Tag = 0.70 });
        speedBox.Items.Add(new ComboBoxItem { Content = "85%", Tag = 0.85 });
        speedBox.Items.Add(new ComboBoxItem { Content = "100%", Tag = 1.00 });
        speedBox.SelectedIndex = 3;

        var isLikelyElectricSolo = (working.Title ?? "").Contains("Solo", StringComparison.OrdinalIgnoreCase) ||
                                   (working.Title ?? "").Contains("电吉他", StringComparison.Ordinal);
        var activeTone = isLikelyElectricSolo ? GuitarToneKind.ElectricOverdrive : GuitarAudioService.DefaultTone;
        var toneBox = new ComboBox
        {
            Width = 112,
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            ToolTip = "试听音色：木吉他 / 古典吉他（尼龙弦）/ 电吉他清音 / 电吉他过载"
        };
        foreach (var (kind, label) in GuitarAudioService.AllTones)
            toneBox.Items.Add(new ComboBoxItem { Content = label, Tag = kind });
        toneBox.SelectedIndex = Array.FindIndex(GuitarAudioService.AllTones, t => t.Kind == activeTone) is >= 0 and var ti ? ti : 0;

        var countInToggle = new ToggleButton
        {
            Content = "预备拍",
            Padding = new Thickness(7, 3, 7, 3),
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = "试听前先敲 4 拍木鱼预备拍 (1-2-3-4)，方便双手准备就位"
        };

        var loopStartBar = -1;
        var loopEndBar = -1;
        var loopBtn = MakeSmallBtn(owner, "↻ A–B循环");
        loopBtn.Margin = new Thickness(0, 2, 5, 2);
        loopBtn.ToolTip = "以当前光标小节圈选 A–B 循环区间：第 1 次设起点 A（单小节循环），第 2 次设终点 B，第 3 次清除";

        var addBarBtn = MakeSmallBtn(owner, "+ 添加小节");
        var removeBarBtn = MakeSmallBtn(owner, "- 删除末小节");
        var clearBarBtn = MakeSmallBtn(owner, "清空当前小节");
        var insertSlotBtn = MakeSmallBtn(owner, "插拍 →");
        var deleteSlotBtn = MakeSmallBtn(owner, "删拍 ←");
        var undoBtn = MakeSmallBtn(owner, "撤销");
        undoBtn.IsEnabled = false;
        var copyBarBtn = MakeSmallBtn(owner, "复制小节");
        var pasteBarBtn = MakeSmallBtn(owner, "粘贴小节");
        pasteBarBtn.IsEnabled = false;
        var dupBarBtn = MakeSmallBtn(owner, "复制并追加");

        var repeatStartToggle = new ToggleButton
        {
            Content = "||: 起",
            Padding = new Thickness(7, 3, 7, 3),
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = "在当前小节左侧添加反复记号起点 ||:"
        };
        var repeatEndToggle = new ToggleButton
        {
            Content = ":|| 止",
            Padding = new Thickness(7, 3, 7, 3),
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = "在当前小节右侧添加反复记号终点 :||"
        };
        var repeatCountBox = new ComboBox
        {
            Width = 54,
            Margin = new Thickness(0, 2, 6, 2),
            FontSize = 11.5,
            IsEnabled = false,
            ToolTip = "当开启 :|| 反复终点时，设置总反复遍数（×2 默认不额外标字，×3 及以上在谱面显示 ×N）"
        };
        foreach (var rc in RepeatCountOptions)
            repeatCountBox.Items.Add(new ComboBoxItem { Content = $"×{rc}", Tag = rc });
        repeatCountBox.SelectedIndex = 0;

        var voltaBox = new ComboBox
        {
            Width = 76,
            Margin = new Thickness(0, 2, 6, 2),
            FontSize = 11.5,
            ToolTip = "跳房子结尾括号（1. 一房 / 2. 二房，配合 :|| 反复记号使用）"
        };
        voltaBox.Items.Add(new ComboBoxItem { Content = "无跳房", Tag = 0 });
        voltaBox.Items.Add(new ComboBoxItem { Content = "1. 一房", Tag = 1 });
        voltaBox.Items.Add(new ComboBoxItem { Content = "2. 二房", Tag = 2 });
        voltaBox.SelectedIndex = 0;

        var barColsBox = new ComboBox
        {
            Width = 68,
            Margin = new Thickness(0, 2, 6, 2),
            FontSize = 11.5,
            ToolTip = "仅修改当前小节的网格列数，最高 64 列"
        };
        foreach (var c in ColumnOptions)
            barColsBox.Items.Add(new ComboBoxItem { Content = $"{c}格", Tag = c });
        barColsBox.SelectedIndex = 2;

        var showRhythmCheck = new CheckBox
        {
            Content = "时值符干",
            IsChecked = working.ShowRhythmStems,
            FontSize = 12,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(2, 2, 8, 2),
            ToolTip = "在六线谱下方绘制节奏时值符干与连音横杠（弦上休止符始终正常显示）"
        };

        var pattern44Btn = MakeSmallBtn(owner, "模板 53231323");
        var pattern34Btn = MakeSmallBtn(owner, "模板 532123");
        var strumPatternBtn = MakeSmallBtn(owner, "模板 扫弦 ↓↑");
        var importAsciiBtn = MakeSmallBtn(owner, "导入文本谱...");
        var importTabBtn = MakeSmallBtn(owner, "导入片段...");
        var exportTabBtn = MakeSmallBtn(owner, "导出片段...");
        var exportMidiBtn = MakeSmallBtn(owner, "导出 MIDI...");

        insertSlotBtn.ToolTip = "在当前拍位插入 1 个空拍，当前拍及后续所有音符跨小节自动后移 (Insert)";
        deleteSlotBtn.ToolTip = "删除当前拍位，后续所有音符跨小节自动前移 1 格 (Shift+Delete / Ctrl+Backspace)";
        var redoBtn = MakeSmallBtn(owner, "↪ 重做");
        redoBtn.IsEnabled = false;
        redoBtn.ToolTip = "重做刚才撤销的六线谱编辑 (Ctrl+Y / Ctrl+Shift+Z)";
        undoBtn.ToolTip = "撤销上一步六线谱编辑 (Ctrl+Z)";
        copyBarBtn.ToolTip = "复制当前小节全部音符、时值、扫弦与和弦标注 (Ctrl+C)";
        pasteBarBtn.ToolTip = "将已复制的小节内容粘贴覆盖到当前小节 (Ctrl+V)";
        dupBarBtn.ToolTip = "复制当前小节并直接追加到下一小节 (Ctrl+D)";
        pattern44Btn.ToolTip = "向当前小节填入常用 4/4 分解拨弦示意（可在各格修改品数）";
        pattern34Btn.ToolTip = "向当前小节填入常用 3/4 分解拨弦示意";
        strumPatternBtn.ToolTip = "向当前小节填入常用 4/4 扫弦节奏型（↓ ↓↑ ↑↓↑）";
        importAsciiBtn.ToolTip = "粘贴标准 6 行 ASCII 文本六线谱（如 e|---0---|），自动解析为小节";
        importTabBtn.ToolTip = "导入好友分享的 .xianputab.json 六线谱片段";
        exportTabBtn.ToolTip = "将当前六线谱导出为 .xianputab.json 文件，发给好友可直接导入编辑";
        exportMidiBtn.ToolTip = "将当前六线谱（含反复记号与推弦弯音曲线）导出为标准 .mid MIDI 文件，可直接拖入 DAW";

        barToolbar.Children.Add(playTabBtn);
        barToolbar.Children.Add(bpmDownBtn);
        barToolbar.Children.Add(bpmLabel);
        barToolbar.Children.Add(bpmUpBtn);
        barToolbar.Children.Add(speedBox);
        barToolbar.Children.Add(toneBox);
        barToolbar.Children.Add(countInToggle);
        barToolbar.Children.Add(loopBtn);
        barToolbar.Children.Add(new Border { Width = 1, Height = 18, Background = AppDialogs.SubtleBorderBrush, Margin = new Thickness(2, 2, 7, 2) });
        barToolbar.Children.Add(addBarBtn);
        barToolbar.Children.Add(removeBarBtn);
        barToolbar.Children.Add(clearBarBtn);
        barToolbar.Children.Add(new Border { Width = 1, Height = 18, Background = AppDialogs.SubtleBorderBrush, Margin = new Thickness(3, 2, 7, 2) });
        barToolbar.Children.Add(insertSlotBtn);
        barToolbar.Children.Add(deleteSlotBtn);
        barToolbar.Children.Add(undoBtn);
        barToolbar.Children.Add(redoBtn);
        barToolbar.Children.Add(new Border { Width = 1, Height = 18, Background = AppDialogs.SubtleBorderBrush, Margin = new Thickness(3, 2, 7, 2) });
        barToolbar.Children.Add(copyBarBtn);
        barToolbar.Children.Add(pasteBarBtn);
        barToolbar.Children.Add(dupBarBtn);
        barToolbar.Children.Add(new Border { Width = 1, Height = 18, Background = AppDialogs.SubtleBorderBrush, Margin = new Thickness(3, 2, 7, 2) });
        barToolbar.Children.Add(repeatStartToggle);
        barToolbar.Children.Add(repeatEndToggle);
        barToolbar.Children.Add(repeatCountBox);
        barToolbar.Children.Add(voltaBox);
        barToolbar.Children.Add(barColsBox);
        barToolbar.Children.Add(showRhythmCheck);
        var barMeterButton = MakeSmallBtn(owner, "小节拍号 ▾");
        barMeterButton.ToolTip = "为当前小节设置拍号，或沿用段落拍号";
        barToolbar.Children.Add(barMeterButton);

        var templatesMenuBtn = MakeSmallBtn(owner, "模板 ▾");
        templatesMenuBtn.Margin = new Thickness(10, 2, 4, 2);
        templatesMenuBtn.ToolTip = "向当前小节快速填入常用 4/4、3/4 分解或扫弦节奏型模板";
        templatesMenuBtn.Click += (_, _) =>
        {
            var menu = new ContextMenu();
            var m44 = new MenuItem { Header = "4/4 分解模板 (53231323)" };
            m44.Click += (_, _) => pattern44Btn.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
            var m34 = new MenuItem { Header = "3/4 分解模板 (532123)" };
            m34.Click += (_, _) => pattern34Btn.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
            var mStrum = new MenuItem { Header = "4/4 扫弦模板 (↓ ↓↑ ↑↓↑)" };
            mStrum.Click += (_, _) => strumPatternBtn.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
            menu.Items.Add(m44);
            menu.Items.Add(m34);
            menu.Items.Add(mStrum);
            menu.PlacementTarget = templatesMenuBtn;
            menu.Placement = PlacementMode.Bottom;
            menu.IsOpen = true;
        };

        var ioMenuBtn = MakeSmallBtn(owner, "导入 / 导出 ▾");
        ioMenuBtn.Margin = new Thickness(0, 2, 0, 2);
        ioMenuBtn.ToolTip = "导入 ASCII 文本谱、.xianputab.json 片段，或导出片段与标准 MIDI (.mid)";
        ioMenuBtn.Click += (_, _) =>
        {
            var menu = new ContextMenu();
            var mAscii = new MenuItem { Header = "导入 ASCII 文本谱..." };
            mAscii.Click += (_, _) => importAsciiBtn.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
            var mImp = new MenuItem { Header = "导入片段 (.xianputab.json)..." };
            mImp.Click += (_, _) => importTabBtn.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
            var mExp = new MenuItem { Header = "导出片段 (.xianputab.json)..." };
            mExp.Click += (_, _) => exportTabBtn.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
            var mMidi = new MenuItem { Header = "导出标准 MIDI (.mid)..." };
            mMidi.Click += (_, _) => exportMidiBtn.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
            menu.Items.Add(mAscii);
            menu.Items.Add(mImp);
            menu.Items.Add(new Separator());
            menu.Items.Add(mExp);
            menu.Items.Add(mMidi);
            menu.PlacementTarget = ioMenuBtn;
            menu.Placement = PlacementMode.Bottom;
            menu.IsOpen = true;
        };

        metaPanel.Children.Add(templatesMenuBtn);
        metaPanel.Children.Add(ioMenuBtn);

        Grid.SetRow(barToolbar, 1);
        root.Children.Add(barToolbar);

        // ─── Row 2: Active Cell Info + Chord Mark + Quick Keypad + Rhythm/Technique ──
        var cellBar = new Border
        {
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10, 7, 10, 7),
            Margin = new Thickness(0, 0, 0, 8)
        };
        var cellStack = new StackPanel();
        var cellWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 0, 5) };

        var activeCellLabel = new TextBlock
        {
            Text = "第 1 小节 · 第 1 格 · 1弦 (e)",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.AccentHoverBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 2, 12, 2)
        };
        cellWrap.Children.Add(activeCellLabel);

        cellWrap.Children.Add(MakeCaption("当前拍位和弦标注"));
        var chordMarkBox = new TextBox
        {
            Width = 78,
            FontSize = 12.5,
            FontWeight = FontWeights.Bold,
            Padding = new Thickness(6, 3, 6, 3),
            Margin = new Thickness(0, 2, 12, 2),
            ToolTip = "在当前小节的当前拍位上方标注和弦（如 C、Am7、G/B，不受全谱变调影响）"
        };
        cellWrap.Children.Add(chordMarkBox);

        var keypadLabel = MakeCaption("快捷填入");
        cellWrap.Children.Add(keypadLabel);

        var keypadTokens = new[] { "0", "1", "2", "3", "4", "5", "7", "9", "12", "x", "s", "h", "p", "b", "~", "t", "NH" };
        var keypadButtons = new List<Button>();
        foreach (var tok in keypadTokens)
        {
            var btn = new Button
            {
                Content = tok,
                Tag = tok,
                Padding = new Thickness(7, 2, 7, 2),
                Margin = new Thickness(0, 2, 3, 2),
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                MinWidth = 26,
                Cursor = Cursors.Hand
            };
            if (owner?.TryFindResource(typeof(Button)) is Style baseStyle)
                btn.Style = baseStyle;
            cellWrap.Children.Add(btn);
            keypadButtons.Add(btn);
        }

        var clearCellBtn = MakeSmallBtn(owner, "擦除");
        clearCellBtn.Margin = new Thickness(3, 2, 0, 2);
        cellWrap.Children.Add(clearCellBtn);

        var exprWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        exprWrap.Children.Add(MakeCaption("时值"));
        var durationBox = new ComboBox { Width = 80, Margin = new Thickness(0, 2, 6, 2), FontSize = 11.5, ToolTip = "设置当前拍位时值（默认按前后空隙自动推导）" };
        durationBox.Items.Add(new ComboBoxItem { Content = "自动", Tag = TabDuration.Auto });
        durationBox.Items.Add(new ComboBoxItem { Content = "全音符", Tag = TabDuration.Whole });
        durationBox.Items.Add(new ComboBoxItem { Content = "二分", Tag = TabDuration.Half });
        durationBox.Items.Add(new ComboBoxItem { Content = "四分", Tag = TabDuration.Quarter });
        durationBox.Items.Add(new ComboBoxItem { Content = "八分", Tag = TabDuration.Eighth });
        durationBox.Items.Add(new ComboBoxItem { Content = "十六分", Tag = TabDuration.Sixteenth });
        durationBox.Items.Add(new ComboBoxItem { Content = "三十二分", Tag = TabDuration.ThirtySecond });
        durationBox.Items.Add(new ComboBoxItem { Content = "六十四分", Tag = TabDuration.SixtyFourth });
        exprWrap.Children.Add(durationBox);

        var dottedToggle = new ToggleButton
        {
            Content = "附点 .",
            Padding = new Thickness(6, 2, 6, 2),
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = "为当前拍位添加附点 (快捷键 .)"
        };
        exprWrap.Children.Add(dottedToggle);

        var tupletBox = new ComboBox
        {
            Width = 72,
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            ToolTip = "将当前拍位标记为连音（连续多拍自动连接 └─ 3/5/6/7 ─┘ 括号并按连音比例回放）"
        };
        tupletBox.Items.Add(new ComboBoxItem { Content = "无连音", Tag = 0 });
        tupletBox.Items.Add(new ComboBoxItem { Content = "3连音", Tag = 3 });
        tupletBox.Items.Add(new ComboBoxItem { Content = "5连音", Tag = 5 });
        tupletBox.Items.Add(new ComboBoxItem { Content = "6连音", Tag = 6 });
        tupletBox.Items.Add(new ComboBoxItem { Content = "7连音", Tag = 7 });
        tupletBox.SelectedIndex = 0;
        exprWrap.Children.Add(tupletBox);

        var restToggle = new ToggleButton
        {
            Content = "休止",
            Padding = new Thickness(6, 2, 6, 2),
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = "在六线谱弦间绘制标准休止符（全休止挂3弦下、二分休止坐4弦上、四分/八分/十六分居中，快捷键 r）"
        };
        exprWrap.Children.Add(restToggle);

        var accentToggle = new ToggleButton
        {
            Content = "> 重音",
            Padding = new Thickness(6, 2, 6, 2),
            Margin = new Thickness(0, 2, 10, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = "在谱面上方标记重音记号 >，试听时增强拨弦力度 (快捷键 >)"
        };
        exprWrap.Children.Add(accentToggle);

        exprWrap.Children.Add(MakeCaption("扫弦/琶音"));
        var strumBox = new ComboBox { Width = 104, Margin = new Thickness(0, 2, 8, 2), FontSize = 11.5, ToolTip = "设置当前拍位的整列扫弦箭头、切音、拍弦打板或琶音符号（与品数同列时自动错开不遮挡）" };
        strumBox.Items.Add(new ComboBoxItem { Content = "无", Tag = TabStrumKind.None });
        strumBox.Items.Add(new ComboBoxItem { Content = "下扫 (6→1)", Tag = TabStrumKind.Down });
        strumBox.Items.Add(new ComboBoxItem { Content = "上扫 (1→6)", Tag = TabStrumKind.Up });
        strumBox.Items.Add(new ComboBoxItem { Content = "切音 ×", Tag = TabStrumKind.Mute });
        strumBox.Items.Add(new ComboBoxItem { Content = "拍弦打板 ✕", Tag = TabStrumKind.Slap });
        strumBox.Items.Add(new ComboBoxItem { Content = "琶音 ⌇", Tag = TabStrumKind.Arpeggio });
        exprWrap.Children.Add(strumBox);

        var palmMuteToggle = new ToggleButton
        {
            Content = "P.M.",
            Padding = new Thickness(6, 2, 6, 2),
            Margin = new Thickness(0, 2, 4, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = "标记当前拍位为右手闷音 (快捷键 m)，连续多拍自动画 P.M. 虚线"
        };
        exprWrap.Children.Add(palmMuteToggle);

        var letRingToggle = new ToggleButton
        {
            Content = "let ring",
            Padding = new Thickness(6, 2, 6, 2),
            Margin = new Thickness(0, 2, 10, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand,
            ToolTip = "标记当前拍位持续延音 let ring - - - (快捷键 l)"
        };
        exprWrap.Children.Add(letRingToggle);

        exprWrap.Children.Add(MakeCaption("连音(→下音)"));
        var linkBox = new ComboBox { Width = 92, Margin = new Thickness(0, 2, 10, 2), FontSize = 11.5, ToolTip = "连接当前格音符与同弦下一个音符（支持跨小节延音线 ⌒ 与跨小节滑音 S）" };
        linkBox.Items.Add(new ComboBoxItem { Content = "无", Tag = TabLinkKind.None });
        linkBox.Items.Add(new ComboBoxItem { Content = "击弦 H", Tag = TabLinkKind.HammerOn });
        linkBox.Items.Add(new ComboBoxItem { Content = "勾弦 P", Tag = TabLinkKind.PullOff });
        linkBox.Items.Add(new ComboBoxItem { Content = "滑音 S", Tag = TabLinkKind.Slide });
        linkBox.Items.Add(new ComboBoxItem { Content = "延音线 ⌒", Tag = TabLinkKind.Tie });
        exprWrap.Children.Add(linkBox);

        exprWrap.Children.Add(MakeCaption("倚音(不占拍)"));
        var graceFretBox = new TextBox
        {
            Width = 38,
            FontSize = 12,
            FontWeight = FontWeights.Bold,
            Padding = new Thickness(5, 2, 5, 2),
            Margin = new Thickness(0, 2, 4, 2),
            ToolTip = "不占拍子的前置装饰音品位（例：主音填 7、倚音填 5 即为 5s7 滑音，5 不占时值；也可在格内直接连按 5 s 7）"
        };
        exprWrap.Children.Add(graceFretBox);

        var graceLinkBox = new ComboBox
        {
            Width = 80,
            Margin = new Thickness(0, 2, 10, 2),
            FontSize = 11.5,
            ToolTip = "倚音连到主音的技巧符号"
        };
        graceLinkBox.Items.Add(new ComboBoxItem { Content = "滑入 S", Tag = TabLinkKind.Slide });
        graceLinkBox.Items.Add(new ComboBoxItem { Content = "击入 H", Tag = TabLinkKind.HammerOn });
        graceLinkBox.Items.Add(new ComboBoxItem { Content = "勾入 P", Tag = TabLinkKind.PullOff });
        graceLinkBox.Items.Add(new ComboBoxItem { Content = "连线 ⌒", Tag = TabLinkKind.Tie });
        exprWrap.Children.Add(graceLinkBox);

        exprWrap.Children.Add(MakeCaption("单音技巧"));
        var techniqueBox = new ComboBox
        {
            Width = 146,
            Margin = new Thickness(0, 2, 0, 2),
            FontSize = 11.5,
            ToolTip = "为当前选中音符添加推弦、泛音、揉弦、点弦、轻音或单向滑音技巧"
        };
        techniqueBox.Items.Add(new ComboBoxItem { Content = "无", Tag = TabNoteTechnique.None });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "全音推弦 (Full)", Tag = TabNoteTechnique.BendFull });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "推弦+揉弦 (Full ~)", Tag = TabNoteTechnique.BendFullVibrato });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "半音推弦 (½)", Tag = TabNoteTechnique.BendHalf });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "全音推弦回放 (Full ↑↓)", Tag = TabNoteTechnique.BendRelease });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "半音推弦回放 (½ ↑↓)", Tag = TabNoteTechnique.BendHalfRelease });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "预推弦 (Pre-Bend)", Tag = TabNoteTechnique.PreBend });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "预推回放 (PB ↓)", Tag = TabNoteTechnique.PreBendRelease });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "揉弦 (~~~)", Tag = TabNoteTechnique.Vibrato });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "大幅宽揉弦 (W.Vib)", Tag = TabNoteTechnique.WideVibrato });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "点弦 (T)", Tag = TabNoteTechnique.Tap });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "自然泛音 (N.H.)", Tag = TabNoteTechnique.NaturalHarmonic });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "人工泛音 (A.H.)", Tag = TabNoteTechnique.ArtificialHarmonic });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "人工捏泛音 (P.H.)", Tag = TabNoteTechnique.PinchHarmonic });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "轻音括号 ((n))", Tag = TabNoteTechnique.GhostNote });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "无起点滑入 (/n)", Tag = TabNoteTechnique.SlideIn });
        techniqueBox.Items.Add(new ComboBoxItem { Content = "无终点滑出 (n\\)", Tag = TabNoteTechnique.SlideOut });
        techniqueBox.Margin = new Thickness(0, 2, 10, 2);
        exprWrap.Children.Add(techniqueBox);

        exprWrap.Children.Add(MakeCaption("同音移把位"));
        var shiftUpStrBtn = MakeSmallBtn(owner, "↑ 换高弦");
        shiftUpStrBtn.Padding = new Thickness(7, 2, 7, 2);
        shiftUpStrBtn.Margin = new Thickness(0, 2, 4, 2);
        shiftUpStrBtn.IsEnabled = false;
        shiftUpStrBtn.ToolTip = "保持当前音符实际音高不变，移向更细的高音弦（快捷键 Alt+↑）";
        var shiftDownStrBtn = MakeSmallBtn(owner, "↓ 换低弦");
        shiftDownStrBtn.Padding = new Thickness(7, 2, 7, 2);
        shiftDownStrBtn.Margin = new Thickness(0, 2, 0, 2);
        shiftDownStrBtn.IsEnabled = false;
        shiftDownStrBtn.ToolTip = "保持当前音符实际音高不变，移向更粗的低音弦（快捷键 Alt+↓）";
        exprWrap.Children.Add(shiftUpStrBtn);
        exprWrap.Children.Add(shiftDownStrBtn);

        cellStack.Children.Add(cellWrap);
        cellStack.Children.Add(exprWrap);
        cellBar.Child = cellStack;
        Grid.SetRow(cellBar, 2);
        root.Children.Add(cellBar);

        // ─── Row 3: Interactive Visual TAB Canvas ─────────────────────────────────────
        var canvas = new TabEditorCanvas(working);
        var canvasScroller = new ScrollViewer
        {
            HorizontalScrollBarVisibility = ScrollBarVisibility.Auto,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            Background = Brushes.White,
            Padding = new Thickness(12),
            Content = canvas
        };
        var canvasBorder = new Border
        {
            BorderBrush = AppDialogs.InputBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Background = Brushes.White,
            ClipToBounds = true,
            Child = canvasScroller
        };
        Grid.SetRow(canvasBorder, 3);
        root.Children.Add(canvasBorder);

        // ─── Row 4: Footer ────────────────────────────────────────────────────────────
        var footer = new DockPanel { Margin = new Thickness(0, 12, 0, 0), LastChildFill = true };
        var helpText = new TextBlock
        {
            Text = "提示：0-9/x 填谱，Alt+↑/↓ 同音换弦移把位，5 s 7 倚音，b 推弦，t 点弦，~/v 揉弦，F5 试听，Ctrl+Z/Y 撤销重做。",
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis
        };

        var rightBtns = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(12, 0, 0, 0) };
        DockPanel.SetDock(rightBtns, Dock.Right);

        var tabAudio = new GuitarAudioService { Tone = activeTone };
        var playTimer = new DispatcherTimer(DispatcherPriority.Render);
        List<TabPlaybackStep> playSteps = [];
        TabRenderedPlayback? renderedPlayback = null;
        Task<TabRenderedPlayback>? pendingRenderTask = null;
        System.Diagnostics.Stopwatch? playClock = null;
        var renderedBpm = 0.0;
        var renderedTone = activeTone;
        var playLastTimelineIdx = -1;
        var playRenderToken = 0;
        var countInRemaining = 0;
        var countInTotal = 4;
        var countInDenominator = 4;
        var isPlaying = false;

        void RefreshLoopButtonVisual()
        {
            var maxBar = Math.Max(0, working.Bars.Count - 1);
            if (loopStartBar > maxBar)
            {
                loopStartBar = -1;
                loopEndBar = -1;
            }
            else if (loopEndBar > maxBar)
            {
                loopEndBar = maxBar;
            }

            if (loopStartBar < 0)
            {
                loopBtn.Content = "↻ A–B循环";
                loopBtn.Foreground = AppDialogs.BodyBrush;
                loopBtn.Background = Brushes.White;
                loopBtn.BorderBrush = AppDialogs.InputBorderBrush;
            }
            else
            {
                var effEnd = Math.Max(loopStartBar, loopEndBar);
                loopBtn.Content = effEnd == loopStartBar
                    ? $"↻ 第{loopStartBar + 1}小节"
                    : $"↻ {loopStartBar + 1}–{effEnd + 1}小节";
                loopBtn.Foreground = AppDialogs.AccentHoverBrush;
                loopBtn.Background = AppDialogs.AccentLightBrush;
                loopBtn.BorderBrush = new SolidColorBrush(Color.FromRgb(148, 191, 164));
            }
            canvas.SetLoopBarRange(loopStartBar, loopEndBar);
        }

        void StopTabPreview()
        {
            playRenderToken++;
            if (!isPlaying && !playTimer.IsEnabled && renderedPlayback is null) return;
            isPlaying = false;
            countInRemaining = 0;
            playTimer.Stop();
            playClock?.Stop();
            playClock = null;
            renderedPlayback = null;
            pendingRenderTask = null;
            playLastTimelineIdx = -1;
            tabAudio.Stop();
            playTabBtn.Content = "▶ 试听六线谱";
            playTabBtn.Background = AppDialogs.AccentBrush;
            playTabBtn.BorderBrush = AppDialogs.AccentBrush;
            canvas.SetPlaybackHighlight(null);
        }

        async void StartRenderedAudioPlayback(int token)
        {
            if (!isPlaying || token != playRenderToken)
                return;

            var effectiveBpm = Math.Clamp(playBpm * playSpeedRatio, 24.0, 220.0);
            if (renderedPlayback is null || Math.Abs(renderedBpm - effectiveBpm) > 0.25 || renderedTone != activeTone)
            {
                var task = pendingRenderTask;
                pendingRenderTask = null;
                if (task is null || Math.Abs(renderedBpm - effectiveBpm) > 0.25 || renderedTone != activeTone)
                {
                    var snapshot = working.Clone();
                    var stepsCopy = playSteps.ToList();
                    renderedBpm = effectiveBpm;
                    renderedTone = activeTone;
                    var vol = tabAudio.Volume;
                    task = Task.Run(() => GuitarAudioService.SynthesizeTabSectionPlayback(snapshot, stepsCopy, effectiveBpm, vol, renderedTone));
                }

                try
                {
                    renderedPlayback = await task;
                }
                catch (InvalidDataException ex)
                {
                    if (token == playRenderToken)
                    {
                        StopTabPreview();
                        AppDialogs.ShowInfo(window, "无法一次试听整段", ex.Message);
                    }
                    return;
                }
                catch
                {
                    if (token == playRenderToken)
                        StopTabPreview();
                    return;
                }
            }

            if (!isPlaying || token != playRenderToken)
                return;

            if (renderedPlayback is null || renderedPlayback.WavBytes.Length <= 44 || renderedPlayback.PlayheadTimeline.Count == 0)
            {
                StopTabPreview();
                return;
            }

            playTabBtn.Content = loopStartBar >= 0 ? "■ 停止循环" : "■ 停止试听";
            playLastTimelineIdx = -1;
            tabAudio.PlayPreRenderedWav(renderedPlayback.WavBytes);
            playClock = System.Diagnostics.Stopwatch.StartNew();
            playTimer.Interval = TimeSpan.FromMilliseconds(16);
            UpdateRenderedPlayhead();
            playTimer.Start();
        }

        void UpdateRenderedPlayhead()
        {
            if (!isPlaying || renderedPlayback is null || playClock is null)
            {
                StopTabPreview();
                return;
            }

            var wallElapsedMs = playClock.Elapsed.TotalMilliseconds;
            var elapsedMs = tabAudio.TryGetPlaybackPositionMs(out var audioMs) ? audioMs : wallElapsedMs;
            var timeline = renderedPlayback.PlayheadTimeline;
            if (elapsedMs >= renderedPlayback.TotalDurationMs || wallElapsedMs >= renderedPlayback.TotalDurationMs + 1000)
            {
                if (loopStartBar >= 0 && playSteps.Count > 0)
                {
                    playTimer.Stop();
                    StartRenderedAudioPlayback(playRenderToken);
                    return;
                }
                if (elapsedMs >= renderedPlayback.TotalDurationMs + 180 || wallElapsedMs >= renderedPlayback.TotalDurationMs + 1200)
                {
                    StopTabPreview();
                    return;
                }
            }

            var prevIdx = playLastTimelineIdx;
            var ph = TabPainter.EvaluatePlayheadAt(timeline, elapsedMs, ref playLastTimelineIdx);
            if (ph is not null)
            {
                var stepChanged = playLastTimelineIdx != prevIdx;
                canvas.SetPlaybackHighlight((ph.ActiveBarIndex, ph.ActiveColumn), ph.StepProgress, ph.NextSameBarColumn);

                if (stepChanged)
                {
                    // Auto-scroll active row into view when section spans multiple rows
                    var activeRow = ph.ActiveBarIndex / 2;
                    var rowTopY = 16 + activeRow * (58 + 100 + 48);
                    if (rowTopY < canvasScroller.VerticalOffset || rowTopY + 150 > canvasScroller.VerticalOffset + canvasScroller.ViewportHeight)
                        canvasScroller.ScrollToVerticalOffset(Math.Max(0, rowTopY - 24));
                }
            }
        }

        void AdvanceTabPreviewStep()
        {
            if (!isPlaying)
            {
                StopTabPreview();
                return;
            }

            if (countInRemaining > 0)
            {
                var effectiveBpm = Math.Clamp(playBpm * playSpeedRatio, 24.0, 220.0);
                var beatNo = countInTotal - countInRemaining + 1;
                countInRemaining--;
                playTabBtn.Content = $"■ 预备拍 {beatNo}/{countInTotal}";
                tabAudio.PlayCountInClick(isDownbeat: beatNo == 1);
                playTimer.Interval = TimeSpan.FromMilliseconds(60000.0 / effectiveBpm * 4 / countInDenominator);
                playTimer.Start();
                return;
            }

            if (playClock is null)
            {
                StartRenderedAudioPlayback(playRenderToken);
                return;
            }

            UpdateRenderedPlayhead();
        }

        playTimer.Tick += (_, _) =>
        {
            if (countInRemaining > 0 || playClock is null)
            {
                playTimer.Stop();
                AdvanceTabPreviewStep();
            }
            else
            {
                UpdateRenderedPlayhead();
            }
        };

        void ToggleTabPreview()
        {
            if (isPlaying)
            {
                StopTabPreview();
                return;
            }

            working.TimeSignature = string.IsNullOrWhiteSpace(timeSigBox.Text) ? "4/4" : timeSigBox.Text.Trim();
            var allSteps = TabPainter.BuildPlaybackSteps(working, MusicTheoryCatalog.Tunings[0], Math.Clamp(capoFret, 0, 12));
            if (loopStartBar >= 0)
            {
                var effEnd = Math.Clamp(Math.Max(loopStartBar, loopEndBar), 0, Math.Max(0, working.Bars.Count - 1));
                playSteps = allSteps.Where(s => s.BarIndex >= loopStartBar && s.BarIndex <= effEnd).ToList();
                if (playSteps.Count == 0)
                    playSteps = allSteps;
            }
            else
            {
                playSteps = allSteps;
            }
            if (playSteps.Count == 0) return;

            isPlaying = true;
            var token = ++playRenderToken;
            renderedPlayback = null;
            playClock = null;
            playLastTimelineIdx = -1;

            var effectiveBpm = Math.Clamp(playBpm * playSpeedRatio, 24.0, 220.0);
            renderedBpm = effectiveBpm;
            renderedTone = activeTone;
            var snapshot = working.Clone();
            var stepsCopy = playSteps.ToList();
            var vol = tabAudio.Volume;
            // Pre-render seamlessly in background (runs during count-in so beat 1 fires with zero latency!)
            pendingRenderTask = Task.Run(() => GuitarAudioService.SynthesizeTabSectionPlayback(snapshot, stepsCopy, effectiveBpm, vol, renderedTone));

            countInTotal = 4;
            countInDenominator = 4;
            if (TabPainter.TryParseTimeSignature(TabPainter.GetBarTimeSignature(working, playSteps[0].BarIndex), out var tsTopS, out var tsBotS))
            {
                countInTotal = int.Parse(tsTopS, CultureInfo.InvariantCulture);
                countInDenominator = int.Parse(tsBotS, CultureInfo.InvariantCulture);
            }
            countInRemaining = countInToggle.IsChecked == true ? countInTotal : 0;

            var stopRed = new SolidColorBrush(Color.FromRgb(185, 28, 28));
            playTabBtn.Content = countInRemaining > 0 ? $"■ 预备拍 1/{countInTotal}" : (loopStartBar >= 0 ? "■ 停止循环" : "■ 停止试听");
            playTabBtn.Background = stopRed;
            playTabBtn.BorderBrush = stopRed;
            AdvanceTabPreviewStep();
        }

        window.Closed += (_, _) =>
        {
            StopTabPreview();
            tabAudio.Dispose();
        };

        if (!isNew)
        {
            var deleteBtn = AppDialogs.CreateSecondaryButton(owner, "删除此六线谱", minWidth: 96);
            deleteBtn.Foreground = AppDialogs.DangerHoverBrush;
            deleteBtn.BorderBrush = new SolidColorBrush(Color.FromRgb(254, 202, 202));
            deleteBtn.Background = new SolidColorBrush(Color.FromRgb(254, 242, 242));
            deleteBtn.Margin = new Thickness(0, 0, 14, 0);
            deleteBtn.Click += (_, _) =>
            {
                StopTabPreview();
                if (AppDialogs.Confirm(window, "删除六线谱", $"确定删除六线谱段落「{working.Title}」吗？", "确定删除", isDanger: true))
                {
                    deleted = true;
                    AppDialogs.CloseWithResult(window, false);
                }
            };
            rightBtns.Children.Add(deleteBtn);
        }

        var cancelBtn = AppDialogs.CreateSecondaryButton(owner, "取消", minWidth: 74);
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);

        var saveBtn = AppDialogs.CreatePrimaryButton(owner, "保存并应用", minWidth: 102);
        saveBtn.Click += (_, _) =>
        {
            StopTabPreview();
            working.Title = string.IsNullOrWhiteSpace(titleBox.Text)
                ? working.Kind switch
                {
                    TabSectionKind.Intro => "前奏",
                    TabSectionKind.Outro => "尾奏",
                    _ => "间奏"
                }
                : titleBox.Text.Trim();
            working.TimeSignature = timeSigBox.SelectedItem as string ?? "4/4";
            AppDialogs.CloseWithResult(window, true);
        };

        rightBtns.Children.Add(cancelBtn);
        rightBtns.Children.Add(saveBtn);
        footer.Children.Add(rightBtns);
        footer.Children.Add(helpText);
        Grid.SetRow(footer, 4);
        root.Children.Add(footer);

        // ─── Wiring ───────────────────────────────────────────────────────────────────
        void SyncInsertVisibility()
        {
            var isInterlude = working.Kind == TabSectionKind.Interlude && lyricLines.Count > 0;
            insertCaption.Visibility = isInterlude ? Visibility.Visible : Visibility.Collapsed;
            insertAfterBox.Visibility = isInterlude ? Visibility.Visible : Visibility.Collapsed;
        }

        TabBar? copiedBar = null;
        var undoHistory = new List<TabSection>();
        var redoHistory = new List<TabSection>();
        var hasDirtyEdits = false;

        void PushUndo()
        {
            StopTabPreview();
            if (undoHistory.Count >= 50)
                undoHistory.RemoveAt(0);
            undoHistory.Add(working.Clone());
            redoHistory.Clear();
            hasDirtyEdits = true;
            undoBtn.IsEnabled = true;
            redoBtn.IsEnabled = false;
        }

        void RestoreWorkingFromSnapshot(TabSection snapshot)
        {
            working.TimeSignature = snapshot.TimeSignature;
            working.OpenStringMidi = snapshot.OpenStringMidi?.ToArray();
            working.ColumnsPerBar = snapshot.ColumnsPerBar;
            working.ShowRhythmStems = snapshot.ShowRhythmStems;
            working.Bars.Clear();
            working.Bars.AddRange(snapshot.Bars.Select(b => b.Clone()));
            if (working.Bars.Count == 0)
                working.Bars.Add(new TabBar { ColumnCount = working.ColumnsPerBar });
            syncing = true;
            try
            {
                if (timeSigBox.Items.Contains(working.TimeSignature))
                    timeSigBox.SelectedItem = working.TimeSignature;
                if (ColumnOptions.Contains(working.ColumnsPerBar))
                    colsBox.SelectedItem = working.ColumnsPerBar;
                showRhythmCheck.IsChecked = working.ShowRhythmStems;
            }
            finally
            {
                syncing = false;
            }
            canvas.ClampCursor();
            canvas.RebuildLayout();
            SyncCellHeader();
        }

        void PerformUndo()
        {
            if (undoHistory.Count == 0) return;
            StopTabPreview();
            redoHistory.Add(working.Clone());
            var snapshot = undoHistory[^1];
            undoHistory.RemoveAt(undoHistory.Count - 1);
            RestoreWorkingFromSnapshot(snapshot);
            undoBtn.IsEnabled = undoHistory.Count > 0;
            redoBtn.IsEnabled = redoHistory.Count > 0;
        }

        void PerformRedo()
        {
            if (redoHistory.Count == 0) return;
            StopTabPreview();
            undoHistory.Add(working.Clone());
            var snapshot = redoHistory[^1];
            redoHistory.RemoveAt(redoHistory.Count - 1);
            RestoreWorkingFromSnapshot(snapshot);
            undoBtn.IsEnabled = undoHistory.Count > 0;
            redoBtn.IsEnabled = redoHistory.Count > 0;
        }

        void TryCancelEditor()
        {
            StopTabPreview();
            if (hasDirtyEdits &&
                !AppDialogs.Confirm(window, "放弃六线谱修改", "当前六线谱有尚未保存的编辑，确定放弃并关闭编辑器吗？", "放弃并关闭", isDanger: true))
            {
                canvas.Focus();
                return;
            }
            AppDialogs.CloseWithResult(window, false);
        }

        cancelBtn.Click += (_, _) => TryCancelEditor();
        redoBtn.Click += (_, _) => { PerformRedo(); canvas.Focus(); };
        window.PreviewKeyDown += (_, e) =>
        {
            if (e.Key == Key.Escape &&
                Keyboard.FocusedElement is not TextBoxBase &&
                Keyboard.FocusedElement is not ComboBox)
            {
                e.Handled = true;
                TryCancelEditor();
            }
        };

        void InsertSlotRipple()
        {
            var (bIdx, cIdx, _) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            PushUndo();
            RippleInsertSlot(working, bIdx, cIdx);
            canvas.ClampCursor();
            canvas.RebuildLayout();
            SyncCellHeader();
        }

        void DeleteSlotRipple()
        {
            var (bIdx, cIdx, _) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            PushUndo();
            RippleDeleteSlot(working, bIdx, cIdx);
            canvas.InvalidateVisual();
            SyncCellHeader();
        }

        void SyncCellHeader()
        {
            syncing = true;
            try
            {
                var (bIdx, cIdx, sIdx) = canvas.ActiveCell;
                activeCellLabel.Text = $"第 {bIdx + 1} 小节 · 第 {cIdx + 1} 格 · {StringNames[sIdx]}";
                chordMarkBox.Text = canvas.GetChordMark(bIdx, cIdx) ?? "";
                removeBarBtn.IsEnabled = working.Bars.Count > 1;

                if (bIdx >= 0 && bIdx < working.Bars.Count)
                {
                    var curBar = working.Bars[bIdx];
                    repeatStartToggle.IsChecked = curBar.RepeatStart;
                    repeatEndToggle.IsChecked = curBar.RepeatEnd;
                    repeatCountBox.IsEnabled = curBar.RepeatEnd;
                    SelectComboByTag(repeatCountBox, Math.Clamp(curBar.RepeatCount <= 1 ? 2 : curBar.RepeatCount, 2, 16));
                    SelectComboByTag(voltaBox, Math.Clamp(curBar.AlternateEnding, 0, 2));
                    if (!barColsBox.Items.OfType<ComboBoxItem>().Any(it => Equals(it.Tag, curBar.ColumnCount)))
                        barColsBox.Items.Add(new ComboBoxItem { Content = $"{curBar.ColumnCount}格", Tag = curBar.ColumnCount });
                    SelectComboByTag(barColsBox, curBar.ColumnCount);
                }

                var colMeta = canvas.GetColumnMeta(bIdx, cIdx);
                SelectComboByTag(durationBox, colMeta?.Duration ?? TabDuration.Auto);
                dottedToggle.IsChecked = colMeta?.Dotted == true;
                var tupletVal = colMeta?.TupletGroup is >= 2 and <= 7 ? colMeta.TupletGroup : 0;
                if (tupletVal > 0 && !tupletBox.Items.OfType<ComboBoxItem>().Any(it => Equals(it.Tag, tupletVal)))
                    tupletBox.Items.Add(new ComboBoxItem { Content = $"{tupletVal}连音", Tag = tupletVal });
                SelectComboByTag(tupletBox, tupletVal);
                restToggle.IsChecked = colMeta?.IsRest == true;
                accentToggle.IsChecked = colMeta?.Accent == true;
                SelectComboByTag(strumBox, colMeta?.Strum ?? TabStrumKind.None);
                palmMuteToggle.IsChecked = colMeta?.PalmMute == true;
                letRingToggle.IsChecked = colMeta?.LetRing == true;

                var activeNote = canvas.GetActiveNote();
                linkBox.IsEnabled = activeNote is not null;
                SelectComboByTag(linkBox, activeNote?.LinkToNext ?? TabLinkKind.None);

                graceFretBox.IsEnabled = activeNote is not null;
                graceFretBox.Text = activeNote?.GraceFret ?? "";
                graceLinkBox.IsEnabled = activeNote is not null && !string.IsNullOrWhiteSpace(activeNote.GraceFret);
                SelectComboByTag(
                    graceLinkBox,
                    activeNote is { GraceLink: not TabLinkKind.None } ? activeNote.GraceLink : TabLinkKind.Slide);

                techniqueBox.IsEnabled = activeNote is not null;
                SelectComboByTag(techniqueBox, activeNote?.Technique ?? TabNoteTechnique.None);

                var isNumericNote = activeNote is not null &&
                                    int.TryParse((activeNote.Fret ?? "").Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out _);
                shiftUpStrBtn.IsEnabled = isNumericNote && activeNote!.StringIndex > 0;
                shiftDownStrBtn.IsEnabled = isNumericNote && activeNote!.StringIndex < 5;
            }
            finally
            {
                syncing = false;
            }
        }

        void ShiftActiveNoteSameMidi(int deltaString)
        {
            var (bIdx, cIdx, _) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            var bar = working.Bars[bIdx];
            var note = canvas.GetActiveNote();
            if (note is null) return;

            var oldStr = note.StringIndex + 1;
            var oldFret = note.Fret;
            var preShiftSnap = working.Clone();
            if (!TabPainter.TryShiftNoteSameMidiString(bar, note, deltaString, TabPainter.GetSectionTuning(working)))
            {
                helpText.Text = deltaString < 0
                    ? "无法再移向更高弦：品位超出 0–24 品范围或该弦同拍已有音符。"
                    : "无法再移向更低弦：品位超出 0–24 品范围或该弦同拍已有音符。";
                return;
            }

            StopTabPreview();
            if (undoHistory.Count >= 50)
                undoHistory.RemoveAt(0);
            undoHistory.Add(preShiftSnap);
            redoHistory.Clear();
            hasDirtyEdits = true;
            undoBtn.IsEnabled = true;
            redoBtn.IsEnabled = false;

            canvas.SelectCell(bIdx, cIdx, note.StringIndex);
            canvas.InvalidateVisual();
            SyncCellHeader();
            if (int.TryParse(note.Fret, NumberStyles.Integer, CultureInfo.InvariantCulture, out var nf))
            {
                var midi = TabPainter.GetSectionTuning(working).OpenMidi[5 - note.StringIndex] + Math.Clamp(capoFret, 0, 12) + nf;
                tabAudio.PlayTabStep(new TabPlaybackStep(bIdx, cIdx, [midi], false, false, false, false, 1.0, note.Technique), 420, activeTone);
            }
            helpText.Text = $"已同音移把位：{oldStr}弦{oldFret}品 → {note.StringIndex + 1}弦{note.Fret}品（音高不变，Alt+↑/↓ 切换）。";
        }

        void CopyCurrentBar()
        {
            var (bIdx, _, _) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            copiedBar = working.Bars[bIdx].Clone();
            pasteBarBtn.IsEnabled = true;
            pasteBarBtn.ToolTip = $"将已复制的第 {bIdx + 1} 小节内容粘贴覆盖到当前小节 (Ctrl+V)";
        }

        void PasteToCurrentBar()
        {
            if (copiedBar is null) return;
            var (bIdx, _, sIdx) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            PushUndo();
            var target = working.Bars[bIdx];
            ApplyCopiedBarToTarget(copiedBar, target);
            canvas.SelectCell(bIdx, 0, sIdx);
            canvas.InvalidateVisual();
            SyncCellHeader();
        }

        void DuplicateCurrentBar()
        {
            var (bIdx, _, sIdx) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            PushUndo();
            var clone = working.Bars[bIdx].Clone();
            working.Bars.Insert(bIdx + 1, clone);
            canvas.SelectCell(bIdx + 1, 0, sIdx);
            canvas.RebuildLayout();
            SyncCellHeader();
        }

        SyncInsertVisibility();
        SyncCellHeader();

        canvas.SelectionChanged += SyncCellHeader;
        canvas.BeforeEdit += PushUndo;
        canvas.CopyBarRequested += CopyCurrentBar;
        canvas.PasteBarRequested += PasteToCurrentBar;
        canvas.DuplicateBarRequested += DuplicateCurrentBar;
        canvas.InsertSlotRequested += InsertSlotRipple;
        canvas.DeleteSlotRequested += DeleteSlotRipple;
        canvas.UndoRequested += PerformUndo;
        canvas.RedoRequested += PerformRedo;
        canvas.TogglePlaybackRequested += ToggleTabPreview;
        canvas.ShiftNoteStringRequested += delta => { ShiftActiveNoteSameMidi(delta); canvas.Focus(); };

        shiftUpStrBtn.Click += (_, _) => { ShiftActiveNoteSameMidi(-1); canvas.Focus(); };
        shiftDownStrBtn.Click += (_, _) => { ShiftActiveNoteSameMidi(+1); canvas.Focus(); };

        speedBox.SelectionChanged += (_, _) =>
        {
            if (speedBox.SelectedItem is ComboBoxItem { Tag: double r })
                playSpeedRatio = r;
            canvas.Focus();
        };
        toneBox.SelectionChanged += (_, _) =>
        {
            if (toneBox.SelectedItem is ComboBoxItem { Tag: GuitarToneKind tk })
            {
                activeTone = tk;
                tabAudio.Tone = tk;
                Services.SoundFontGuitarEngine.PrewarmToneAsync(tk);
            }
            canvas.Focus();
        };
        countInToggle.Click += (_, _) => canvas.Focus();

        loopBtn.Click += (_, _) =>
        {
            var (bIdx, _, _) = canvas.ActiveCell;
            if (loopStartBar < 0)
            {
                loopStartBar = bIdx;
                loopEndBar = bIdx;
                helpText.Text = $"已设 A–B 循环起点：第 {loopStartBar + 1} 小节（移动到另一小节再点「↻」可设终点 B）。";
            }
            else if (loopEndBar == loopStartBar && bIdx != loopStartBar)
            {
                var a = Math.Min(loopStartBar, bIdx);
                var b = Math.Max(loopStartBar, bIdx);
                loopStartBar = a;
                loopEndBar = b;
                helpText.Text = $"已圈选 A–B 循环：第 {loopStartBar + 1}–{loopEndBar + 1} 小节（按 F5 循环试听）。";
            }
            else
            {
                loopStartBar = -1;
                loopEndBar = -1;
                helpText.Text = "已清除 A–B 小节循环。";
            }
            RefreshLoopButtonVisual();
            canvas.Focus();
        };

        playTabBtn.Click += (_, _) => { ToggleTabPreview(); canvas.Focus(); };
        bpmDownBtn.Click += (_, _) =>
        {
            playBpm = Math.Clamp(playBpm - 5, 40, 200);
            bpmLabel.Text = $"{playBpm} BPM";
            canvas.Focus();
        };
        bpmUpBtn.Click += (_, _) =>
        {
            playBpm = Math.Clamp(playBpm + 5, 40, 200);
            bpmLabel.Text = $"{playBpm} BPM";
            canvas.Focus();
        };

        timeSigBox.SelectionChanged += (_, _) =>
        {
            if (syncing) return;
            if (timeSigBox.SelectedItem is string ts && !string.IsNullOrWhiteSpace(ts))
            {
                PushUndo();
                working.TimeSignature = ts.Trim();
                canvas.InvalidateVisual();
                canvas.Focus();
            }
        };

        kindBox.SelectionChanged += (_, _) =>
        {
            if (kindBox.SelectedItem is not ComboBoxItem { Tag: TabSectionKind kind }) return;
            var prevDefault = working.Kind switch
            {
                TabSectionKind.Intro => "前奏",
                TabSectionKind.Outro => "尾奏",
                _ => "间奏"
            };
            working.Kind = kind;
            if (string.IsNullOrWhiteSpace(titleBox.Text) || titleBox.Text.Trim() == prevDefault)
            {
                titleBox.Text = kind switch
                {
                    TabSectionKind.Intro => "前奏",
                    TabSectionKind.Outro => "尾奏",
                    _ => "间奏"
                };
            }
            working.InsertAfterLineIndex = kind switch
            {
                TabSectionKind.Intro => -1,
                TabSectionKind.Outro => lyricLines.Count > 0 ? lyricLines.Count - 1 : -1,
                _ => lyricLines.Count > 0
                    ? (insertAfterBox.SelectedValue is int idx ? idx : 0)
                    : -1
            };
            SyncInsertVisibility();
            canvas.Focus();
        };

        insertAfterBox.SelectionChanged += (_, _) =>
        {
            if (working.Kind == TabSectionKind.Interlude && insertAfterBox.SelectedValue is int idx)
                working.InsertAfterLineIndex = idx;
            canvas.Focus();
        };

        colsBox.SelectionChanged += (_, _) =>
        {
            if (syncing || colsBox.SelectedItem is not int count) return;
            PushUndo();
            working.ColumnsPerBar = count;
            foreach (var bar in working.Bars)
            {
                bar.ColumnCount = count;
                bar.Notes.RemoveAll(n => n.Column >= count);
                bar.ChordMarks.RemoveAll(m => m.Column >= count);
                bar.ColumnMetas.RemoveAll(m => m.Column >= count);
            }
            canvas.ClampCursor();
            canvas.RebuildLayout();
            SyncCellHeader();
            canvas.Focus();
        };

        chordMarkBox.TextChanged += (_, _) =>
        {
            if (syncing) return;
            var (bIdx, cIdx, _) = canvas.ActiveCell;
            canvas.SetChordMark(bIdx, cIdx, chordMarkBox.Text.Trim());
        };

        chordMarkBox.PreviewKeyDown += (_, e) =>
        {
            if (e.Key is Key.Enter or Key.Escape)
            {
                canvas.Focus();
                e.Handled = true;
            }
        };

        foreach (var btn in keypadButtons)
        {
            btn.Click += (_, _) =>
            {
                if (btn.Tag is string tok)
                {
                    canvas.ApplyToken(tok);
                    canvas.Focus();
                }
            };
        }

        clearCellBtn.Click += (_, _) =>
        {
            canvas.ClearCurrentCell();
            canvas.Focus();
        };

        addBarBtn.Click += (_, _) =>
        {
            PushUndo();
            working.Bars.Add(new TabBar { ColumnCount = working.ColumnsPerBar });
            canvas.SelectCell(working.Bars.Count - 1, 0, canvas.ActiveCell.StringIndex);
            canvas.RebuildLayout();
            SyncCellHeader();
            canvas.Focus();
        };

        removeBarBtn.Click += (_, _) =>
        {
            if (working.Bars.Count <= 1) return;
            PushUndo();
            working.Bars.RemoveAt(working.Bars.Count - 1);
            canvas.ClampCursor();
            canvas.RebuildLayout();
            SyncCellHeader();
            canvas.Focus();
        };

        clearBarBtn.Click += (_, _) =>
        {
            var (bIdx, _, _) = canvas.ActiveCell;
            if (bIdx >= 0 && bIdx < working.Bars.Count)
            {
                PushUndo();
                working.Bars[bIdx].Notes.Clear();
                working.Bars[bIdx].ChordMarks.Clear();
                working.Bars[bIdx].ColumnMetas.Clear();
                working.Bars[bIdx].RepeatStart = false;
                working.Bars[bIdx].RepeatEnd = false;
                working.Bars[bIdx].RepeatCount = 2;
                working.Bars[bIdx].AlternateEnding = 0;
                canvas.InvalidateVisual();
                SyncCellHeader();
            }
            canvas.Focus();
        };

        insertSlotBtn.Click += (_, _) => { InsertSlotRipple(); canvas.Focus(); };
        deleteSlotBtn.Click += (_, _) => { DeleteSlotRipple(); canvas.Focus(); };
        undoBtn.Click += (_, _) => { PerformUndo(); canvas.Focus(); };
        copyBarBtn.Click += (_, _) => { CopyCurrentBar(); canvas.Focus(); };
        pasteBarBtn.Click += (_, _) => { PasteToCurrentBar(); canvas.Focus(); };
        dupBarBtn.Click += (_, _) => { DuplicateCurrentBar(); canvas.Focus(); };
        barMeterButton.Click += (_, _) =>
        {
            var (index, _, _) = canvas.ActiveCell;
            if (index < 0 || index >= working.Bars.Count)
                return;
            var bar = working.Bars[index];
            var menu = new ContextMenu { PlacementTarget = barMeterButton, Placement = PlacementMode.Bottom };
            foreach (var signature in new string?[] { null }.Concat(TimeSignatures).Append(bar.TimeSignature).Distinct())
            {
                var item = new MenuItem
                {
                    Header = signature ?? "沿用段落拍号",
                    IsCheckable = true,
                    IsChecked = bar.TimeSignature == signature
                };
                item.Click += (_, _) =>
                {
                    if (bar.TimeSignature != signature)
                    {
                        StopTabPreview();
                        PushUndo();
                        bar.TimeSignature = signature;
                        canvas.InvalidateVisual();
                    }
                    canvas.Focus();
                };
                menu.Items.Add(item);
            }
            menu.IsOpen = true;
        };

        void UpdateCurrentBarRepeat()
        {
            if (syncing) return;
            var (bIdx, _, _) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            PushUndo();
            var curBar = working.Bars[bIdx];
            curBar.RepeatStart = repeatStartToggle.IsChecked == true;
            curBar.RepeatEnd = repeatEndToggle.IsChecked == true;
            repeatCountBox.IsEnabled = curBar.RepeatEnd;
            canvas.InvalidateVisual();
            canvas.Focus();
        }
        repeatStartToggle.Checked += (_, _) => UpdateCurrentBarRepeat();
        repeatStartToggle.Unchecked += (_, _) => UpdateCurrentBarRepeat();
        repeatEndToggle.Checked += (_, _) => UpdateCurrentBarRepeat();
        repeatEndToggle.Unchecked += (_, _) => UpdateCurrentBarRepeat();

        repeatCountBox.SelectionChanged += (_, _) =>
        {
            if (syncing || repeatCountBox.SelectedItem is not ComboBoxItem { Tag: int rc }) return;
            var (bIdx, _, _) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            PushUndo();
            working.Bars[bIdx].RepeatCount = Math.Clamp(rc, 2, 16);
            canvas.InvalidateVisual();
            canvas.Focus();
        };

        voltaBox.SelectionChanged += (_, _) =>
        {
            if (syncing || voltaBox.SelectedItem is not ComboBoxItem { Tag: int ending }) return;
            var (bIdx, _, _) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            PushUndo();
            working.Bars[bIdx].AlternateEnding = Math.Clamp(ending, 0, 2);
            canvas.InvalidateVisual();
            canvas.Focus();
        };

        barColsBox.SelectionChanged += (_, _) =>
        {
            if (syncing || barColsBox.SelectedItem is not ComboBoxItem { Tag: int count }) return;
            var (bIdx, _, _) = canvas.ActiveCell;
            if (bIdx < 0 || bIdx >= working.Bars.Count) return;
            var curBar = working.Bars[bIdx];
            if (curBar.ColumnCount == count) return;
            PushUndo();
            curBar.ColumnCount = Math.Clamp(count, 1, TabSection.MaxColumnsPerBar);
            curBar.Notes.RemoveAll(n => n.Column >= curBar.ColumnCount);
            curBar.ChordMarks.RemoveAll(m => m.Column >= curBar.ColumnCount);
            curBar.ColumnMetas.RemoveAll(m => m.Column >= curBar.ColumnCount);
            canvas.ClampCursor();
            canvas.RebuildLayout();
            SyncCellHeader();
            canvas.Focus();
        };

        showRhythmCheck.Checked += (_, _) => { if (!syncing) { working.ShowRhythmStems = true; canvas.InvalidateVisual(); canvas.Focus(); } };
        showRhythmCheck.Unchecked += (_, _) => { if (!syncing) { working.ShowRhythmStems = false; canvas.InvalidateVisual(); canvas.Focus(); } };

        durationBox.SelectionChanged += (_, _) =>
        {
            if (syncing || durationBox.SelectedItem is not ComboBoxItem { Tag: TabDuration dur }) return;
            var (bIdx, cIdx, _) = canvas.ActiveCell;
            canvas.UpdateColumnMeta(bIdx, cIdx, m => m.Duration = dur);
            canvas.Focus();
        };
        dottedToggle.Checked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.UpdateColumnMeta(b, c, m => m.Dotted = true); canvas.Focus(); } };
        dottedToggle.Unchecked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.UpdateColumnMeta(b, c, m => m.Dotted = false); canvas.Focus(); } };
        tupletBox.SelectionChanged += (_, _) =>
        {
            if (syncing || tupletBox.SelectedItem is not ComboBoxItem { Tag: int tVal }) return;
            var (b, c, _) = canvas.ActiveCell;
            canvas.UpdateColumnMeta(b, c, m => m.TupletGroup = tVal);
            canvas.Focus();
        };
        restToggle.Checked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.SetColumnRest(b, c, true); SyncCellHeader(); canvas.Focus(); } };
        restToggle.Unchecked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.SetColumnRest(b, c, false); SyncCellHeader(); canvas.Focus(); } };
        accentToggle.Checked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.UpdateColumnMeta(b, c, m => m.Accent = true); canvas.Focus(); } };
        accentToggle.Unchecked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.UpdateColumnMeta(b, c, m => m.Accent = false); canvas.Focus(); } };
        strumBox.SelectionChanged += (_, _) =>
        {
            if (syncing || strumBox.SelectedItem is not ComboBoxItem { Tag: TabStrumKind strum }) return;
            var (bIdx, cIdx, _) = canvas.ActiveCell;
            canvas.UpdateColumnMeta(bIdx, cIdx, m => m.Strum = strum);
            canvas.Focus();
        };
        palmMuteToggle.Checked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.UpdateColumnMeta(b, c, m => m.PalmMute = true); canvas.Focus(); } };
        palmMuteToggle.Unchecked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.UpdateColumnMeta(b, c, m => m.PalmMute = false); canvas.Focus(); } };
        letRingToggle.Checked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.UpdateColumnMeta(b, c, m => m.LetRing = true); canvas.Focus(); } };
        letRingToggle.Unchecked += (_, _) => { if (!syncing) { var (b, c, _) = canvas.ActiveCell; canvas.UpdateColumnMeta(b, c, m => m.LetRing = false); canvas.Focus(); } };
        linkBox.SelectionChanged += (_, _) =>
        {
            if (syncing || linkBox.SelectedItem is not ComboBoxItem { Tag: TabLinkKind link }) return;
            canvas.SetActiveNoteLink(link);
            canvas.Focus();
        };

        graceFretBox.TextChanged += (_, _) =>
        {
            if (syncing) return;
            var text = graceFretBox.Text.Trim();
            TabLinkKind? desiredLink = !string.IsNullOrEmpty(text) && graceLinkBox.SelectedItem is ComboBoxItem { Tag: TabLinkKind l }
                ? l
                : null;
            canvas.SetActiveNoteGrace(text, desiredLink);
            graceLinkBox.IsEnabled = canvas.GetActiveNote() is not null && !string.IsNullOrEmpty(text);
        };
        graceFretBox.PreviewKeyDown += (_, e) =>
        {
            if (e.Key is Key.Enter or Key.Escape)
            {
                canvas.Focus();
                e.Handled = true;
            }
        };
        graceLinkBox.SelectionChanged += (_, _) =>
        {
            if (syncing || graceLinkBox.SelectedItem is not ComboBoxItem { Tag: TabLinkKind link }) return;
            var activeNote = canvas.GetActiveNote();
            if (activeNote is null || string.IsNullOrWhiteSpace(activeNote.GraceFret)) return;
            canvas.SetActiveNoteGrace(activeNote.GraceFret, link);
            canvas.Focus();
        };
        techniqueBox.SelectionChanged += (_, _) =>
        {
            if (syncing || techniqueBox.SelectedItem is not ComboBoxItem { Tag: TabNoteTechnique tech }) return;
            canvas.SetActiveNoteTechnique(tech);
            canvas.Focus();
        };

        pattern44Btn.Click += (_, _) =>
        {
            var (bIdx, _, _) = canvas.ActiveCell;
            PushUndo();
            ApplyArpeggioPattern(working.Bars[bIdx], [5, 3, 2, 3, 1, 3, 2, 3]);
            canvas.InvalidateVisual();
            SyncCellHeader();
            canvas.Focus();
        };

        pattern34Btn.Click += (_, _) =>
        {
            var (bIdx, _, _) = canvas.ActiveCell;
            PushUndo();
            ApplyArpeggioPattern(working.Bars[bIdx], [5, 3, 2, 1, 2, 3]);
            canvas.InvalidateVisual();
            SyncCellHeader();
            canvas.Focus();
        };

        strumPatternBtn.Click += (_, _) =>
        {
            var (bIdx, _, _) = canvas.ActiveCell;
            PushUndo();
            ApplyStrumPattern(working.Bars[bIdx]);
            canvas.InvalidateVisual();
            SyncCellHeader();
            canvas.Focus();
        };

        importAsciiBtn.Click += (_, _) =>
        {
            var sample = "e|---0-------0-----|\nB|-----1-------1---|\nG|-------0-------0-|\nD|-----------------|\nA|-3---------------|\nE|-----------------|";
            var text = AppDialogs.PromptLyrics(
                window,
                "从文本六线谱导入",
                "粘贴 6 行吉他六线谱（从上到下依次为 1弦 e 到 6弦 E，用 | 分隔小节）：",
                sample,
                height: 300);
            if (string.IsNullOrWhiteSpace(text)) return;

            var parsedBars = ParseAsciiTab(text, working.ColumnsPerBar);
            if (parsedBars.Count == 0)
            {
                AppDialogs.ShowInfo(window, "未识别到文本六线谱", "请确认输入包含 6 行以 | 分隔的弦谱内容。");
                return;
            }
            PushUndo();
            working.Bars.Clear();
            working.Bars.AddRange(parsedBars);
            canvas.SelectCell(0, 0, 0);
            canvas.RebuildLayout();
            SyncCellHeader();
            canvas.Focus();
        };

        importTabBtn.Click += (_, _) =>
        {
            var dialog = new OpenFileDialog
            {
                Filter = "弦谱六线谱片段 (*.xianputab.json;*.json)|*.xianputab.json;*.json|所有文件 (*.*)|*.*",
                Title = "导入六线谱片段"
            };
            if (dialog.ShowDialog(window) != true) return;
            try
            {
                var imported = LibraryStore.LoadTabSection(dialog.FileName);
                PushUndo();
                working.TimeSignature = imported.TimeSignature;
                working.OpenStringMidi = imported.OpenStringMidi?.ToArray();
                working.ColumnsPerBar = imported.ColumnsPerBar;
                working.ShowRhythmStems = imported.ShowRhythmStems;
                working.Bars.Clear();
                working.Bars.AddRange(imported.Bars);
                if (working.Bars.Count == 0)
                    working.Bars.Add(new TabBar { ColumnCount = working.ColumnsPerBar });

                syncing = true;
                try
                {
                    timeSigBox.Text = working.TimeSignature;
                    if (ColumnOptions.Contains(working.ColumnsPerBar))
                        colsBox.SelectedItem = working.ColumnsPerBar;
                    showRhythmCheck.IsChecked = working.ShowRhythmStems;
                }
                finally
                {
                    syncing = false;
                }

                canvas.SelectCell(0, 0, 0);
                canvas.RebuildLayout();
                SyncCellHeader();
                canvas.Focus();
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
            {
                AppDialogs.ShowError(window, "导入片段失败", ex.Message);
            }
        };

        exportTabBtn.Click += (_, _) =>
        {
            var baseName = string.IsNullOrWhiteSpace(titleBox.Text) ? (working.Title ?? "六线谱片段") : titleBox.Text.Trim();
            foreach (var invalid in Path.GetInvalidFileNameChars())
                baseName = baseName.Replace(invalid, '_');
            if (string.IsNullOrWhiteSpace(baseName)) baseName = "六线谱片段";

            var dialog = new SaveFileDialog
            {
                Filter = "弦谱六线谱片段 (*.xianputab.json)|*.xianputab.json|JSON 文件 (*.json)|*.json",
                FileName = baseName + ".xianputab.json",
                DefaultExt = ".json",
                AddExtension = false,
                Title = "导出六线谱片段"
            };
            if (dialog.ShowDialog(window) != true) return;
            var targetPath = dialog.FileName.EndsWith(".json", StringComparison.OrdinalIgnoreCase)
                ? dialog.FileName
                : dialog.FileName + ".xianputab.json";

            try
            {
                var snapshot = working.Clone();
                snapshot.Title = string.IsNullOrWhiteSpace(titleBox.Text) ? (working.Title ?? "六线谱片段") : titleBox.Text.Trim();
                snapshot.TimeSignature = string.IsNullOrWhiteSpace(timeSigBox.Text) ? "4/4" : timeSigBox.Text.Trim();
                LibraryStore.SaveTabSection(snapshot, targetPath);
                AppDialogs.ShowInfo(
                    window,
                    "导出完成",
                    $"六线谱片段已导出：\n{targetPath}\n\n发送给使用同款软件的好友，对方在六线谱编辑器中点「导入片段...」即可载入编辑。",
                    "打开所在文件夹",
                    () => Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{targetPath}\"") { UseShellExecute = true }));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                AppDialogs.ShowError(window, "导出失败", ex.Message);
            }
        };

        exportMidiBtn.Click += (_, _) =>
        {
            var baseName = string.IsNullOrWhiteSpace(titleBox.Text) ? (working.Title ?? "六线谱") : titleBox.Text.Trim();
            foreach (var invalid in Path.GetInvalidFileNameChars())
                baseName = baseName.Replace(invalid, '_');
            if (string.IsNullOrWhiteSpace(baseName)) baseName = "六线谱";

            var dialog = new SaveFileDialog
            {
                Filter = "标准 MIDI 文件 (*.mid)|*.mid",
                FileName = baseName + ".mid",
                DefaultExt = ".mid",
                Title = "导出六线谱为标准 MIDI"
            };
            if (dialog.ShowDialog(window) != true) return;

            try
            {
                var snapshot = working.Clone();
                snapshot.Title = string.IsNullOrWhiteSpace(titleBox.Text) ? (working.Title ?? "六线谱") : titleBox.Text.Trim();
                snapshot.TimeSignature = string.IsNullOrWhiteSpace(timeSigBox.Text) ? "4/4" : timeSigBox.Text.Trim();
                var midiBytes = Services.MidiExporter.ExportTabSection(snapshot, playBpm, Math.Clamp(capoFret, 0, 12), activeTone);
                File.WriteAllBytes(dialog.FileName, midiBytes);
                helpText.Text = $"已导出标准 MIDI：{Path.GetFileName(dialog.FileName)}（可直接拖入 DAW）。";
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                AppDialogs.ShowError(window, "导出 MIDI 失败", ex.Message);
            }
        };

        window.Loaded += (_, _) => canvas.Focus();

        var ok = window.ShowDialog() == true;
        if (deleted)
            return new TabEditorResult(Saved: false, Deleted: true, Section: null);
        if (!ok)
            return new TabEditorResult(Saved: false, Deleted: false, Section: null);

        LibraryStore.NormalizeSong(new SongModel { TabSections = [working] });
        return new TabEditorResult(Saved: true, Deleted: false, Section: working);
    }

    private static TabSection CreateDefaultSection(TabSectionKind kind, int insertAfterLine, int lineCount) => new()
    {
        Kind = kind,
        Title = kind switch
        {
            TabSectionKind.Intro => "前奏",
            TabSectionKind.Outro => "尾奏",
            _ => "间奏"
        },
        InsertAfterLineIndex = kind switch
        {
            TabSectionKind.Intro => -1,
            TabSectionKind.Outro => lineCount > 0 ? lineCount - 1 : -1,
            _ => lineCount > 0 ? Math.Clamp(insertAfterLine < 0 ? 0 : insertAfterLine, 0, lineCount - 1) : -1
        },
        TimeSignature = "4/4",
        ColumnsPerBar = 8,
        Bars =
        [
            new TabBar { ColumnCount = 8 },
            new TabBar { ColumnCount = 8 }
        ]
    };

    private static void PopulateInsertPositions(ComboBox box, IReadOnlyList<LyricLine> lines, int currentInsertAfter)
    {
        box.Items.Clear();
        box.DisplayMemberPath = "Label";
        box.SelectedValuePath = "Index";

        if (lines.Count == 0)
        {
            box.Items.Add(new InsertOption(-1, "暂无歌词（将置于谱面顶部）"));
            box.SelectedIndex = 0;
            return;
        }

        for (var i = 0; i < lines.Count; i++)
        {
            var text = lines[i].Text.Trim();
            var preview = text.Length > 14 ? text[..14] + "…" : text;
            box.Items.Add(new InsertOption(i, $"第 {i + 1} 句后 · {preview}"));
        }

        var clamped = Math.Clamp(currentInsertAfter < 0 ? 0 : currentInsertAfter, 0, lines.Count - 1);
        box.SelectedValue = clamped;
    }

    private static TextBlock MakeCaption(string text) => new()
    {
        Text = text,
        FontSize = 12,
        Foreground = AppDialogs.MutedBrush,
        VerticalAlignment = VerticalAlignment.Center,
        Margin = new Thickness(0, 2, 6, 2)
    };

    private static Button MakeSmallBtn(Window? owner, string content)
    {
        var btn = new Button
        {
            Content = content,
            Padding = new Thickness(8, 4, 8, 4),
            Margin = new Thickness(0, 2, 5, 2),
            FontSize = 11.5,
            Cursor = Cursors.Hand
        };
        if (owner?.TryFindResource(typeof(Button)) is Style baseStyle)
            btn.Style = baseStyle;
        return btn;
    }

    private static void SelectComboByTag<T>(ComboBox box, T value)
    {
        for (var i = 0; i < box.Items.Count; i++)
        {
            if (box.Items[i] is ComboBoxItem { Tag: T tag } && EqualityComparer<T>.Default.Equals(tag, value))
            {
                box.SelectedIndex = i;
                return;
            }
        }
        if (box.Items.Count > 0)
            box.SelectedIndex = 0;
    }

    private static void ApplyCopiedBarToTarget(TabBar source, TabBar target)
    {
        target.TimeSignature = source.TimeSignature;
        target.PickupTicks = source.PickupTicks;
        target.Marker = source.Marker;
        var srcCols = Math.Max(1, source.ColumnCount);
        var tgtCols = Math.Max(1, target.ColumnCount);
        int MapCol(int c) => srcCols == tgtCols
            ? c
            : Math.Clamp((int)Math.Round(c * (double)tgtCols / srcCols), 0, tgtCols - 1);

        target.RepeatStart = source.RepeatStart;
        target.RepeatEnd = source.RepeatEnd;
        target.RepeatCount = source.RepeatCount;
        target.AlternateEnding = source.AlternateEnding;

        target.Notes = source.Notes
            .Select(n => new TabNote
            {
                Column = MapCol(n.Column),
                StringIndex = n.StringIndex,
                Fret = n.Fret,
                LinkToNext = n.LinkToNext,
                GraceFret = n.GraceFret,
                GraceLink = n.GraceLink,
                Technique = n.Technique,
                BendCurve = n.BendCurve?.ToArray()
            })
            .GroupBy(n => (n.Column, n.StringIndex))
            .Select(g => g.Last())
            .ToList();

        target.ChordMarks = source.ChordMarks
            .Select(m => new TabChordMark { Column = MapCol(m.Column), Text = m.Text })
            .GroupBy(m => m.Column)
            .Select(g => g.Last())
            .ToList();

        target.ColumnMetas = source.ColumnMetas
            .Select(m => new TabColumnMeta
            {
                Column = MapCol(m.Column),
                Duration = m.Duration,
                Dotted = m.Dotted,
                IsRest = m.IsRest,
                Strum = m.Strum,
                PalmMute = m.PalmMute,
                LetRing = m.LetRing,
                Accent = m.Accent,
                TupletGroup = m.TupletGroup
            })
            .GroupBy(m => m.Column)
            .Select(g => g.Last())
            .ToList();
    }

    private static void ApplyStrumPattern(TabBar bar)
    {
        bar.Notes.Clear();
        bar.ColumnMetas.Clear();
        var colCount = Math.Max(4, bar.ColumnCount);
        (int Step8, TabStrumKind Strum)[] template =
        [
            (0, TabStrumKind.Down),
            (2, TabStrumKind.Down),
            (3, TabStrumKind.Up),
            (5, TabStrumKind.Up),
            (6, TabStrumKind.Down),
            (7, TabStrumKind.Up)
        ];
        foreach (var (step8, strum) in template)
        {
            var col = Math.Clamp((int)Math.Floor(step8 * (colCount / 8.0)), 0, colCount - 1);
            bar.ColumnMetas.RemoveAll(m => m.Column == col);
            bar.ColumnMetas.Add(new TabColumnMeta { Column = col, Strum = strum });
        }
    }

    private static void ApplyArpeggioPattern(TabBar bar, int[] stringOrder1To6)
    {
        bar.Notes.Clear();
        bar.ColumnMetas.Clear();
        var count = Math.Min(bar.ColumnCount, stringOrder1To6.Length);
        for (var c = 0; c < count; c++)
        {
            var stringIndex = Math.Clamp(stringOrder1To6[c] - 1, 0, 5);
            bar.Notes.Add(new TabNote
            {
                Column = c,
                StringIndex = stringIndex,
                Fret = "0"
            });
        }
    }

    private static List<TabBar> ParseAsciiTab(string raw, int defaultColumnsPerBar)
    {
        var lines = raw.Replace("\r\n", "\n", StringComparison.Ordinal)
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(l => l.Trim())
            .Where(l => l.Contains('|') || l.Contains('-'))
            .ToList();

        if (lines.Count < 6) return [];

        // Take the first 6 staff lines
        var staffLines = lines.Take(6).Select(StripPrefix).ToArray();
        var barSegmentsPerString = staffLines
            .Select(l => l.Split('|', StringSplitOptions.RemoveEmptyEntries).Select(s => s.TrimEnd()).ToArray())
            .ToArray();

        var barCount = barSegmentsPerString.Min(s => s.Length);
        if (barCount <= 0) return [];

        var bars = new List<TabBar>(barCount);
        for (var b = 0; b < barCount; b++)
        {
            var segs = new string[6];
            var maxLen = 0;
            for (var s = 0; s < 6; s++)
            {
                segs[s] = barSegmentsPerString[s][b];
                maxLen = Math.Max(maxLen, segs[s].Length);
            }
            if (maxLen == 0) continue;

            var colCount = Math.Clamp(defaultColumnsPerBar, 4, TabSection.MaxColumnsPerBar);
            var bar = new TabBar { ColumnCount = colCount };

            for (var s = 0; s < 6; s++)
            {
                foreach (Match match in Regex.Matches(segs[s], @"(\(\d{1,2}\)|<\d{1,2}>|/\d{1,2}|\d{1,2}[hp/\\~b]?\d{0,2}|[xX])"))
                {
                    var ratio = (match.Index + match.Length * 0.5) / Math.Max(1, maxLen);
                    var col = Math.Clamp((int)Math.Floor(ratio * colCount), 0, colCount - 1);
                    bar.Notes.RemoveAll(n => n.Column == col && n.StringIndex == s);

                    var rawTok = match.Value;
                    var tech = TabNoteTechnique.None;
                    var fret = rawTok.ToLowerInvariant();
                    if (rawTok.StartsWith('(') && rawTok.EndsWith(')') && rawTok.Length >= 3)
                    {
                        fret = rawTok[1..^1];
                        tech = TabNoteTechnique.GhostNote;
                    }
                    else if (rawTok.StartsWith('<') && rawTok.EndsWith('>') && rawTok.Length >= 3)
                    {
                        fret = rawTok[1..^1];
                        tech = TabNoteTechnique.NaturalHarmonic;
                    }
                    else if (rawTok.StartsWith('/') && rawTok.Length >= 2)
                    {
                        fret = rawTok[1..];
                        tech = TabNoteTechnique.SlideIn;
                    }
                    else if (rawTok.EndsWith('\\') && rawTok.Length >= 2 && char.IsDigit(rawTok[0]))
                    {
                        fret = rawTok[..^1];
                        tech = TabNoteTechnique.SlideOut;
                    }
                    else if ((rawTok.EndsWith('b') || rawTok.EndsWith('B')) && rawTok.Length >= 2 && char.IsDigit(rawTok[0]))
                    {
                        fret = rawTok[..^1];
                        tech = TabNoteTechnique.BendFull;
                    }
                    else if (rawTok.EndsWith('~') && rawTok.Length >= 2 && char.IsDigit(rawTok[0]))
                    {
                        fret = rawTok[..^1];
                        tech = TabNoteTechnique.Vibrato;
                    }

                    bar.Notes.Add(new TabNote
                    {
                        Column = col,
                        StringIndex = s,
                        Fret = fret,
                        Technique = tech
                    });
                }
            }
            bars.Add(bar);
        }
        return bars;
    }

    private static string StripPrefix(string line)
    {
        var pipeIdx = line.IndexOf('|');
        return pipeIdx >= 0 && pipeIdx <= 4 ? line[(pipeIdx + 1)..] : line;
    }

    private sealed record BeatSlot(List<TabNote> Notes, List<TabChordMark> Chords, TabColumnMeta? Meta);

    private static List<BeatSlot> FlattenSlots(TabSection working, int barIdx, int colIdx, out int flatIndex)
    {
        var slots = new List<BeatSlot>();
        flatIndex = 0;
        for (var b = 0; b < working.Bars.Count; b++)
        {
            var bar = working.Bars[b];
            var colCount = Math.Max(1, bar.ColumnCount);
            if (b < barIdx)
                flatIndex += colCount;
            else if (b == barIdx)
                flatIndex += Math.Clamp(colIdx, 0, colCount - 1);

            for (var c = 0; c < colCount; c++)
            {
                var notes = bar.Notes.Where(n => n.Column == c).ToList();
                var chords = bar.ChordMarks.Where(m => m.Column == c).ToList();
                var meta = bar.ColumnMetas.FirstOrDefault(m => m.Column == c);
                slots.Add(new BeatSlot(notes, chords, meta));
            }
        }
        return slots;
    }

    private static void WriteSlotsToBars(TabSection working, List<BeatSlot> slots)
    {
        var cursor = 0;
        foreach (var bar in working.Bars)
        {
            var colCount = Math.Max(1, bar.ColumnCount);
            bar.Notes.Clear();
            bar.ChordMarks.Clear();
            bar.ColumnMetas.Clear();
            for (var c = 0; c < colCount && cursor < slots.Count; c++)
            {
                var slot = slots[cursor++];
                foreach (var n in slot.Notes)
                {
                    n.Column = c;
                    bar.Notes.Add(n);
                }
                foreach (var cm in slot.Chords)
                {
                    cm.Column = c;
                    bar.ChordMarks.Add(cm);
                }
                if (slot.Meta is { } meta)
                {
                    meta.Column = c;
                    bar.ColumnMetas.Add(meta);
                }
            }
        }
    }

    private static void RippleInsertSlot(TabSection working, int barIdx, int colIdx)
    {
        var slots = FlattenSlots(working, barIdx, colIdx, out var flatIdx);
        if (slots.Count == 0) return;

        var last = slots[^1];
        if (last.Notes.Count > 0 || last.Chords.Count > 0 || last.Meta is not null)
        {
            var newBar = new TabBar { ColumnCount = Math.Max(1, working.ColumnsPerBar) };
            working.Bars.Add(newBar);
            for (var k = 0; k < newBar.ColumnCount; k++)
                slots.Add(new BeatSlot([], [], null));
        }

        slots.Insert(flatIdx, new BeatSlot([], [], null));
        slots.RemoveAt(slots.Count - 1);
        WriteSlotsToBars(working, slots);
    }

    private static void RippleDeleteSlot(TabSection working, int barIdx, int colIdx)
    {
        var slots = FlattenSlots(working, barIdx, colIdx, out var flatIdx);
        if (slots.Count == 0) return;

        slots.RemoveAt(flatIdx);
        slots.Add(new BeatSlot([], [], null));
        WriteSlotsToBars(working, slots);
    }

    private sealed record InsertOption(int Index, string Label);

    private sealed class TabEditorCanvas : FrameworkElement
    {
        private const double TuningWidth = 58;
        private const double ChordAreaHeight = 58;
        private const double StringSpacing = 20;
        private const double StaffHeight = StringSpacing * 5; // 100
        private const double RowGap = 64;
        private const double BarWidth = 420;
        private const int BarsPerRow = 2;

        private static readonly string[] ShortTunings = ["e", "B", "G", "D", "A", "E"];
        private static readonly Typeface FretFont = new(new FontFamily("Consolas, Microsoft YaHei"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
        private static readonly Typeface LabelFont = new(new FontFamily("Microsoft YaHei"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);
        private static readonly Typeface SmallFont = new(new FontFamily("Microsoft YaHei"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal);

        private static readonly Brush InkBrush = Freeze(new SolidColorBrush(Color.FromRgb(30, 41, 59)));
        private static readonly Brush GreenBrush = Freeze(new SolidColorBrush(Color.FromRgb(47, 107, 72)));
        private static readonly Brush MutedBrush = Freeze(new SolidColorBrush(Color.FromRgb(100, 116, 139)));
        private static readonly Brush ActiveCellFill = Freeze(new SolidColorBrush(Color.FromArgb(46, 47, 107, 72)));
        private static readonly Brush ActiveCellBorder = Freeze(new SolidColorBrush(Color.FromRgb(47, 107, 72)));
        private static readonly Brush HoverCellFill = Freeze(new SolidColorBrush(Color.FromArgb(24, 100, 116, 139)));
        private static readonly Brush PlayheadFill = Freeze(new SolidColorBrush(Color.FromArgb(44, 47, 107, 72)));
        private static readonly Brush PlayheadAccentFill = Freeze(new SolidColorBrush(Color.FromArgb(58, 226, 98, 36)));
        private static readonly Brush LoopBarFill = Freeze(new SolidColorBrush(Color.FromArgb(18, 37, 99, 235)));
        private static readonly Brush LoopLabelBrush = Freeze(new SolidColorBrush(Color.FromRgb(37, 99, 235)));
        private static readonly Pen LoopBarPen = FreezePen(new Pen(Freeze(new SolidColorBrush(Color.FromArgb(135, 37, 99, 235))), 1.35) { DashStyle = DashStyles.Dash });
        private static readonly Pen LinePen = FreezePen(new Pen(Freeze(new SolidColorBrush(Color.FromRgb(203, 213, 225))), 1.1));
        private static readonly Pen BarPen = FreezePen(new Pen(Freeze(new SolidColorBrush(Color.FromRgb(100, 116, 139))), 1.4));
        private static readonly Pen CursorPen = FreezePen(new Pen(ActiveCellBorder, 1.6));

        private readonly TabSection _section;
        private (int Bar, int Column, int StringIndex) _cursor = (0, 0, 0);
        private (int Bar, int Column, int StringIndex)? _hover;
        private (int Bar, int Column)? _playbackHighlight;
        private double _playbackStepProgress = -1.0;
        private int _playbackNextSameBarCol = -1;
        private int _loopStartBar = -1;
        private int _loopEndBar = -1;
        private DateTime _lastDigitTime = DateTime.MinValue;
        private double _pixelsPerDip = 1;

        public (int Bar, int Column, int StringIndex) ActiveCell => _cursor;
        public event Action? SelectionChanged;
        public event Action? BeforeEdit;
        public event Action? CopyBarRequested;
        public event Action? PasteBarRequested;
        public event Action? DuplicateBarRequested;
        public event Action? InsertSlotRequested;
        public event Action? DeleteSlotRequested;
        public event Action? UndoRequested;
        public event Action? RedoRequested;
        public event Action? TogglePlaybackRequested;
        public event Action<int>? ShiftNoteStringRequested;

        public TabEditorCanvas(TabSection section)
        {
            _section = section;
            Focusable = true;
            SnapsToDevicePixels = true;
            Loaded += (_, _) =>
            {
                _pixelsPerDip = VisualTreeHelper.GetDpi(this).PixelsPerDip;
                RebuildLayout();
            };
        }

        private static Brush Freeze(SolidColorBrush b) { b.Freeze(); return b; }
        private static Pen FreezePen(Pen p) { p.Freeze(); return p; }

        public void SetPlaybackHighlight((int Bar, int Column)? highlight, double stepProgress = -1.0, int nextSameBarCol = -1)
        {
            if (_playbackHighlight == highlight &&
                Math.Abs(_playbackStepProgress - stepProgress) < 0.002 &&
                _playbackNextSameBarCol == nextSameBarCol)
                return;
            _playbackHighlight = highlight;
            _playbackStepProgress = stepProgress;
            _playbackNextSameBarCol = nextSameBarCol;
            InvalidateVisual();
        }

        public void SetLoopBarRange(int startBar, int endBar)
        {
            if (_loopStartBar == startBar && _loopEndBar == endBar) return;
            _loopStartBar = startBar;
            _loopEndBar = endBar;
            InvalidateVisual();
        }

        private static double GetBarWidth(TabBar bar) => Math.Max(BarWidth, Math.Max(1, bar.ColumnCount) * 22.0);

        public void RebuildLayout()
        {
            var barCount = Math.Max(1, _section.Bars.Count);
            var rows = (int)Math.Ceiling(barCount / (double)BarsPerRow);
            var maxRowWidth = BarWidth;
            for (var r = 0; r < rows; r++)
            {
                var rowStart = r * BarsPerRow;
                var countInRow = Math.Min(BarsPerRow, _section.Bars.Count - rowStart);
                var rowWidth = 0.0;
                for (var i = 0; i < countInRow; i++)
                    rowWidth += GetBarWidth(_section.Bars[rowStart + i]);
                if (rowWidth > maxRowWidth)
                    maxRowWidth = rowWidth;
            }
            Width = TuningWidth + maxRowWidth + 24;
            Height = 20 + rows * (ChordAreaHeight + StaffHeight + RowGap);
            InvalidateVisual();
        }

        public void ClampCursor()
        {
            var barIdx = Math.Clamp(_cursor.Bar, 0, Math.Max(0, _section.Bars.Count - 1));
            var colCount = _section.Bars.Count > 0 ? Math.Max(1, _section.Bars[barIdx].ColumnCount) : 8;
            var colIdx = Math.Clamp(_cursor.Column, 0, colCount - 1);
            var strIdx = Math.Clamp(_cursor.StringIndex, 0, 5);
            _cursor = (barIdx, colIdx, strIdx);
        }

        public void SelectCell(int bar, int col, int str)
        {
            _cursor = (bar, col, str);
            ClampCursor();
            InvalidateVisual();
            SelectionChanged?.Invoke();
        }

        public string? GetChordMark(int barIndex, int colIndex)
        {
            if (barIndex < 0 || barIndex >= _section.Bars.Count) return null;
            return _section.Bars[barIndex].ChordMarks.FirstOrDefault(m => m.Column == colIndex)?.Text;
        }

        public void SetChordMark(int barIndex, int colIndex, string text)
        {
            if (barIndex < 0 || barIndex >= _section.Bars.Count) return;
            BeforeEdit?.Invoke();
            var bar = _section.Bars[barIndex];
            bar.ChordMarks.RemoveAll(m => m.Column == colIndex);
            if (!string.IsNullOrWhiteSpace(text))
                bar.ChordMarks.Add(new TabChordMark { Column = colIndex, Text = text.Trim() });
            InvalidateVisual();
        }

        public TabColumnMeta? GetColumnMeta(int barIndex, int colIndex)
        {
            if (barIndex < 0 || barIndex >= _section.Bars.Count) return null;
            return _section.Bars[barIndex].ColumnMetas.FirstOrDefault(m => m.Column == colIndex);
        }

        public void UpdateColumnMeta(int barIndex, int colIndex, Action<TabColumnMeta> mutate)
        {
            if (barIndex < 0 || barIndex >= _section.Bars.Count) return;
            var bar = _section.Bars[barIndex];
            if (colIndex < 0 || colIndex >= bar.ColumnCount) return;
            BeforeEdit?.Invoke();
            var meta = bar.ColumnMetas.FirstOrDefault(m => m.Column == colIndex);
            if (meta is null)
            {
                meta = new TabColumnMeta { Column = colIndex };
                bar.ColumnMetas.Add(meta);
            }
            mutate(meta);
            CleanupMetaIfEmpty(bar, meta);
            InvalidateVisual();
        }

        public void SetColumnRest(int barIndex, int colIndex, bool isRest)
        {
            if (barIndex < 0 || barIndex >= _section.Bars.Count) return;
            var bar = _section.Bars[barIndex];
            if (colIndex < 0 || colIndex >= bar.ColumnCount) return;
            BeforeEdit?.Invoke();
            var meta = bar.ColumnMetas.FirstOrDefault(m => m.Column == colIndex);
            if (meta is null)
            {
                meta = new TabColumnMeta { Column = colIndex };
                bar.ColumnMetas.Add(meta);
            }
            meta.IsRest = isRest;
            if (isRest)
                bar.Notes.RemoveAll(n => n.Column == colIndex);
            CleanupMetaIfEmpty(bar, meta);
            InvalidateVisual();
        }

        private static void CleanupMetaIfEmpty(TabBar bar, TabColumnMeta meta)
        {
            if (meta.Duration == TabDuration.Auto &&
                !meta.Dotted &&
                !meta.IsRest &&
                meta.Strum == TabStrumKind.None &&
                !meta.PalmMute &&
                !meta.LetRing &&
                !meta.Accent &&
                meta.TupletGroup <= 0)
            {
                bar.ColumnMetas.Remove(meta);
            }
        }

        public TabNote? GetActiveNote()
        {
            var (b, c, s) = _cursor;
            if (b < 0 || b >= _section.Bars.Count) return null;
            return _section.Bars[b].Notes.FirstOrDefault(n => n.Column == c && n.StringIndex == s && !string.IsNullOrWhiteSpace(n.Fret));
        }

        public void SetActiveNoteLink(TabLinkKind link)
        {
            var note = GetActiveNote();
            if (note is null || note.LinkToNext == link) return;
            BeforeEdit?.Invoke();
            note.LinkToNext = link;
            InvalidateVisual();
        }

        public void SetActiveNoteGrace(string graceFret, TabLinkKind? graceLink = null)
        {
            var note = GetActiveNote();
            if (note is null) return;
            BeforeEdit?.Invoke();
            var cleaned = (graceFret ?? "").Trim();
            note.GraceFret = cleaned;
            if (string.IsNullOrEmpty(cleaned))
                note.GraceLink = TabLinkKind.None;
            else if (graceLink is { } link)
                note.GraceLink = link;
            else if (note.GraceLink == TabLinkKind.None)
                note.GraceLink = TabLinkKind.Slide;
            InvalidateVisual();
        }

        public void SetActiveNoteTechnique(TabNoteTechnique technique)
        {
            var note = GetActiveNote();
            if (note is null || note.Technique == technique) return;
            BeforeEdit?.Invoke();
            note.Technique = technique;
            note.BendCurve = null;
            InvalidateVisual();
        }

        public void ToggleColumnPalmMute()
        {
            var (b, c, _) = _cursor;
            var current = GetColumnMeta(b, c)?.PalmMute == true;
            UpdateColumnMeta(b, c, m => m.PalmMute = !current);
        }

        public void ToggleColumnLetRing()
        {
            var (b, c, _) = _cursor;
            var current = GetColumnMeta(b, c)?.LetRing == true;
            UpdateColumnMeta(b, c, m => m.LetRing = !current);
        }

        public void ToggleColumnAccent()
        {
            var (b, c, _) = _cursor;
            var current = GetColumnMeta(b, c)?.Accent == true;
            UpdateColumnMeta(b, c, m => m.Accent = !current);
        }

        public void ToggleColumnDotted()
        {
            var (b, c, _) = _cursor;
            var current = GetColumnMeta(b, c)?.Dotted == true;
            UpdateColumnMeta(b, c, m => m.Dotted = !current);
        }

        public void ClearCurrentCell()
        {
            var (b, c, s) = _cursor;
            if (b < 0 || b >= _section.Bars.Count) return;
            if (!_section.Bars[b].Notes.Any(n => n.Column == c && n.StringIndex == s)) return;
            BeforeEdit?.Invoke();
            _section.Bars[b].Notes.RemoveAll(n => n.Column == c && n.StringIndex == s);
            InvalidateVisual();
            SelectionChanged?.Invoke();
        }

        public void ApplyToken(string token)
        {
            var (b, c, s) = _cursor;
            if (b < 0 || b >= _section.Bars.Count) return;
            var bar = _section.Bars[b];
            var existing = bar.Notes.FirstOrDefault(n => n.Column == c && n.StringIndex == s);
            var hasExistingFret = existing is not null && !string.IsNullOrWhiteSpace(existing.Fret) && existing.Fret != "/";

            if (token is "b" or "~" or "v" or "t" or "NH" or "n" or "g" or "\\")
            {
                if (!hasExistingFret || existing is null) return;
                BeforeEdit?.Invoke();
                existing.Technique = token switch
                {
                    "b" => existing.Technique switch
                    {
                        TabNoteTechnique.None => TabNoteTechnique.BendFull,
                        TabNoteTechnique.BendFull => TabNoteTechnique.BendFullVibrato,
                        TabNoteTechnique.BendFullVibrato => TabNoteTechnique.BendHalf,
                        TabNoteTechnique.BendHalf => TabNoteTechnique.BendRelease,
                        TabNoteTechnique.BendRelease => TabNoteTechnique.BendHalfRelease,
                        TabNoteTechnique.BendHalfRelease => TabNoteTechnique.PreBend,
                        TabNoteTechnique.PreBend => TabNoteTechnique.PreBendRelease,
                        _ => TabNoteTechnique.None
                    },
                    "~" or "v" => existing.Technique switch
                    {
                        TabNoteTechnique.None => TabNoteTechnique.Vibrato,
                        TabNoteTechnique.Vibrato => TabNoteTechnique.WideVibrato,
                        _ => TabNoteTechnique.None
                    },
                    "t" => existing.Technique == TabNoteTechnique.Tap ? TabNoteTechnique.None : TabNoteTechnique.Tap,
                    "NH" or "n" => existing.Technique switch
                    {
                        TabNoteTechnique.NaturalHarmonic => TabNoteTechnique.ArtificialHarmonic,
                        TabNoteTechnique.ArtificialHarmonic => TabNoteTechnique.PinchHarmonic,
                        TabNoteTechnique.PinchHarmonic => TabNoteTechnique.None,
                        _ => TabNoteTechnique.NaturalHarmonic
                    },
                    "g" => existing.Technique == TabNoteTechnique.GhostNote ? TabNoteTechnique.None : TabNoteTechnique.GhostNote,
                    _ => existing.Technique == TabNoteTechnique.SlideOut ? TabNoteTechnique.None : TabNoteTechnique.SlideOut
                };
                existing.BendCurve = null;
                InvalidateVisual();
                SelectionChanged?.Invoke();
                return;
            }

            void ClearColumnRestIfAny()
            {
                var meta = bar.ColumnMetas.FirstOrDefault(m => m.Column == c);
                if (meta is { IsRest: true })
                {
                    meta.IsRest = false;
                    CleanupMetaIfEmpty(bar, meta);
                }
            }

            if (token == "/")
            {
                if (!hasExistingFret)
                {
                    if (existing is null)
                    {
                        BeforeEdit?.Invoke();
                        ClearColumnRestIfAny();
                        bar.Notes.Add(new TabNote { Column = c, StringIndex = s, Fret = "/" });
                        InvalidateVisual();
                        SelectionChanged?.Invoke();
                    }
                    return;
                }
                if (!existing!.Fret.EndsWith("/", StringComparison.Ordinal))
                {
                    BeforeEdit?.Invoke();
                    existing.Fret += "/";
                    InvalidateVisual();
                    SelectionChanged?.Invoke();
                }
                return;
            }

            if (token is "s" or "h" or "p" && existing is { Fret: "/" })
                return;

            BeforeEdit?.Invoke();
            ClearColumnRestIfAny();

            string next;
            if (token is "s" or "h" or "p")
            {
                var baseVal = existing?.Fret ?? "0";
                next = baseVal.EndsWith(token, StringComparison.Ordinal) ? baseVal : baseVal + token;
            }
            else if (int.TryParse(token, NumberStyles.Integer, CultureInfo.InvariantCulture, out _) &&
                     existing is { Fret: "/" })
            {
                existing.Technique = TabNoteTechnique.SlideIn;
                next = token;
            }
            else if (token.Length == 1 && char.IsDigit(token[0]) &&
                     existing is not null &&
                     existing.Fret.Length >= 2 &&
                     existing.Fret[^1] is 's' or '/' or '\\' or 'h' or 'p')
            {
                var op = existing.Fret[^1];
                var prefix = existing.Fret[..^1].Trim();
                if (!string.IsNullOrEmpty(prefix))
                {
                    existing.GraceFret = prefix;
                    existing.GraceLink = op switch
                    {
                        'h' => TabLinkKind.HammerOn,
                        'p' => TabLinkKind.PullOff,
                        _ => TabLinkKind.Slide
                    };
                    next = token;
                }
                else
                {
                    next = token;
                }
            }
            else if (token.Length == 1 && char.IsDigit(token[0]) &&
                     existing is not null &&
                     existing.Fret.Length > 0 &&
                     (DateTime.UtcNow - _lastDigitTime).TotalMilliseconds < 900)
            {
                if (int.TryParse(existing.Fret, out var prevNum) && prevNum is >= 1 and <= 2)
                {
                    var combined = prevNum * 10 + (token[0] - '0');
                    next = combined <= 24 ? combined.ToString(CultureInfo.InvariantCulture) : token;
                }
                else
                {
                    next = token;
                }
            }
            else
            {
                next = token;
            }

            _lastDigitTime = token.Length == 1 && char.IsDigit(token[0]) ? DateTime.UtcNow : DateTime.MinValue;

            if (existing is not null)
                existing.Fret = next;
            else
                bar.Notes.Add(new TabNote { Column = c, StringIndex = s, Fret = next });

            InvalidateVisual();
            SelectionChanged?.Invoke();
        }

        protected override void OnRender(DrawingContext dc)
        {
            base.OnRender(dc);
            _pixelsPerDip = VisualTreeHelper.GetDpi(this).PixelsPerDip;
            dc.DrawRectangle(Brushes.White, null, new Rect(0, 0, Math.Max(ActualWidth, Width), Math.Max(ActualHeight, Height)));

            var bars = _section.Bars;
            var totalRows = (int)Math.Ceiling(Math.Max(1, bars.Count) / (double)BarsPerRow);
            var hasTimeSig = TabPainter.TryParseTimeSignature(TabPainter.GetBarTimeSignature(_section, 0), out var tsTop, out var tsBot);
            var stringLabels = _section.OpenStringMidi is { } tuning
                ? tuning.Reverse().Select(note => MusicTheoryCatalog.NoteName(note % 12)).ToArray()
                : ShortTunings;

            for (var r = 0; r < totalRows; r++)
            {
                var rowStart = r * BarsPerRow;
                var countInRow = Math.Min(BarsPerRow, bars.Count - rowStart);
                var rowTop = 18 + r * (ChordAreaHeight + StaffHeight + RowGap);
                var staffTop = rowTop + ChordAreaHeight;
                var staffBottom = staffTop + StaffHeight;
                var rowTotalBarsW = 0.0;
                for (var i = 0; i < countInRow; i++)
                    rowTotalBarsW += GetBarWidth(bars[rowStart + i]);
                var rowEndX = TuningWidth + rowTotalBarsW;

                // String tuning labels + horizontal lines
                for (var s = 0; s < 6; s++)
                {
                    var sy = staffTop + s * StringSpacing;
                    var label = CreateText(stringLabels[s], 11.5, LabelFont, MutedBrush, _pixelsPerDip);
                    dc.DrawText(label, new Point(10, sy - label.Height / 2));
                    dc.DrawLine(LinePen, new Point(24, sy), new Point(rowEndX, sy));
                }

                if (r == 0 && hasTimeSig)
                {
                    TabPainter.DrawTimeSignature(dc, tsTop, tsBot, 28, staffTop, StringSpacing, Brushes.White, _pixelsPerDip, scale: 1.32);
                }

                dc.DrawLine(BarPen, new Point(TuningWidth, staffTop), new Point(TuningWidth, staffBottom));

                var curBarLeft = TuningWidth;
                for (var i = 0; i < countInRow; i++)
                {
                    var bIdx = rowStart + i;
                    var bar = bars[bIdx];
                    var curBarWidth = GetBarWidth(bar);
                    var barLeft = curBarLeft;
                    var barRight = barLeft + curBarWidth;
                    curBarLeft = barRight;
                    var colCount = Math.Max(1, bar.ColumnCount);
                    var colWidth = curBarWidth / colCount;

                    // Bar number
                    var meter = TabPainter.HasMeterChange(_section, bIdx) ? $" · {TabPainter.GetBarTimeSignature(_section, bIdx)}" : "";
                    var marker = string.IsNullOrWhiteSpace(bar.Marker) ? "" : $" · {bar.Marker}";
                    var loopStartsHere = bIdx == _loopStartBar;
                    var pickup = bar.PickupTicks.HasValue ? " · 弱起" : "";
                    var barTag = CreateText($"小节 {bIdx + 1}{meter}{pickup}{marker}", 10, SmallFont, MutedBrush, _pixelsPerDip);
                    barTag.MaxTextWidth = Math.Max(1, curBarWidth - (loopStartsHere ? 42 : 4));
                    barTag.Trimming = TextTrimming.CharacterEllipsis;
                    dc.DrawText(barTag, new Point(barLeft + 2, rowTop - 14));

                    // A-B Loop bar highlight
                    if (_loopStartBar >= 0 && bIdx >= _loopStartBar && bIdx <= Math.Max(_loopStartBar, _loopEndBar))
                    {
                        var loopRect = new Rect(barLeft + 1, staffTop - 10, curBarWidth - 2, StaffHeight + 20);
                        dc.DrawRoundedRectangle(LoopBarFill, LoopBarPen, loopRect, 6, 6);
                        if (bIdx == _loopStartBar)
                        {
                            var loopTag = CreateText("LOOP", 9.5, LabelFont, LoopLabelBrush, _pixelsPerDip);
                            dc.DrawText(loopTag, new Point(barLeft + barTag.Width + 10, rowTop - 14));
                        }
                    }

                    // Live audio preview playhead highlight
                    if (_playbackHighlight is { } ph && ph.Bar == bIdx && ph.Column >= 0 && ph.Column < colCount)
                    {
                        var isAccented = bar.ColumnMetas.Any(m => m.Column == ph.Column && m.Accent);
                        var phRect = new Rect(barLeft + ph.Column * colWidth + 1, staffTop - 8, Math.Max(8, colWidth - 2), StaffHeight + 16);
                        dc.DrawRoundedRectangle(isAccented ? PlayheadAccentFill : PlayheadFill, null, phRect, 5, 5);
                    }

                    // Subtle vertical column guides when rhythm stems are hidden
                    if (!_section.ShowRhythmStems)
                    {
                        for (var c = 0; c < colCount; c++)
                        {
                            var cx = barLeft + (c + 0.5) * colWidth;
                            dc.DrawLine(LinePen, new Point(cx, staffBottom + 3), new Point(cx, staffBottom + 7));
                        }
                    }

                    // Hover cell highlight
                    if (_hover is { } hv && hv.Bar == bIdx && hv.Column < colCount)
                    {
                        var rect = GetCellRect(barLeft, staffTop, colWidth, hv.Column, hv.StringIndex);
                        dc.DrawRoundedRectangle(HoverCellFill, null, rect, 4, 4);
                    }

                    // Active cursor highlight
                    if (_cursor.Bar == bIdx && _cursor.Column < colCount)
                    {
                        var rect = GetCellRect(barLeft, staffTop, colWidth, _cursor.Column, _cursor.StringIndex);
                        dc.DrawRoundedRectangle(ActiveCellFill, CursorPen, rect, 4, 4);
                    }

                    // Chord marks above bar (Lane 0: cleanly above Volta / Accent / Bend / Vibrato lanes)
                    var chordMarkY = rowTop - 2;
                    var prevMarkRight = double.NegativeInfinity;
                    foreach (var mark in bar.ChordMarks.OrderBy(m => m.Column))
                    {
                        if (mark.Column < 0 || mark.Column >= colCount || string.IsNullOrWhiteSpace(mark.Text))
                            continue;
                        var cx = barLeft + (mark.Column + 0.5) * colWidth;
                        var ft = CreateText(mark.Text, 12, LabelFont, GreenBrush, _pixelsPerDip);
                        var mx = Math.Clamp(mark.Column == 0 ? barLeft + 4 : cx - ft.Width * 0.35, barLeft + 2, Math.Max(barLeft + 2, barRight - ft.Width - 2));
                        if (mx < prevMarkRight + 6)
                            mx = Math.Min(Math.Max(barLeft + 2, barRight - ft.Width - 2), prevMarkRight + 6);
                        dc.DrawText(ft, new Point(mx, chordMarkY));
                        prevMarkRight = mx + ft.Width;
                    }

                    // Strum arrows, percussive slap, and arpeggio waves
                    TabPainter.DrawBarPreNotes(dc, bar, barLeft, barRight, staffTop, StringSpacing, scale: 1.45);

                    var prevBar = bIdx > 0 ? bars[bIdx - 1] : null;
                    var nextBar = bIdx + 1 < bars.Count ? bars[bIdx + 1] : null;

                    // Fret notes (and grace notes) on non-rest columns
                    var restCols = bar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
                    var tiedTargetCells = TabPainter.ComputeTiedTargetCells(bar, prevBar);
                    foreach (var note in bar.Notes)
                    {
                        if (restCols.Contains(note.Column))
                            continue;
                        if (note.StringIndex is < 0 or > 5 || note.Column < 0 || note.Column >= colCount || string.IsNullOrWhiteSpace(note.Fret))
                            continue;
                        var cx = barLeft + (note.Column + 0.5) * colWidth;
                        var sy = staffTop + note.StringIndex * StringSpacing;
                        var isTiedTarget = tiedTargetCells.Contains((note.Column, note.StringIndex));
                        TabPainter.DrawNoteCell(dc, note, cx, sy, 12.5, FretFont, InkBrush, Brushes.White, _pixelsPerDip, scale: 1.35, isTiedTarget: isTiedTarget);
                    }

                    var nextBarLayout = nextBar is not null && i + 1 < countInRow
                        ? TabPainter.TabBarColumnLayout.CreateUniform(barRight, barRight + GetBarWidth(nextBar), Math.Max(1, nextBar.ColumnCount))
                        : null;

                    // On-staff rests, cross-bar links, Volta brackets, repeat counts, accents, tuplets, and stems
                    TabPainter.DrawBarPostNotes(
                        dc,
                        bar,
                        barLeft,
                        barRight,
                        staffTop,
                        staffBottom,
                        StringSpacing,
                        _section.ShowRhythmStems,
                        Brushes.White,
                        _pixelsPerDip,
                        scale: 1.45,
                        prevBar: prevBar,
                        nextBar: nextBar,
                        prevBarSameRow: i > 0,
                        nextBarSameRow: i + 1 < countInRow,
                        timeSignature: TabPainter.GetBarTimeSignature(_section, bIdx),
                        nextBarLayoutOverride: nextBarLayout);

                    if (!bar.RepeatEnd)
                        dc.DrawLine(BarPen, new Point(barRight, staffTop), new Point(barRight, staffBottom));

                    // Crisp sweeping vertical rhythm cursor needle on top of notes & stems
                    if (_playbackHighlight is { } phNeedle && phNeedle.Bar == bIdx && phNeedle.Column >= 0 && phNeedle.Column < colCount)
                    {
                        var isAccentedCol = bar.ColumnMetas.Any(m => m.Column == phNeedle.Column && m.Accent);
                        var startX = barLeft + (phNeedle.Column + 0.5) * colWidth;
                        double cursorX;
                        if (_playbackStepProgress >= 0.0)
                        {
                            var endX = _playbackNextSameBarCol > phNeedle.Column && _playbackNextSameBarCol < colCount
                                ? barLeft + (_playbackNextSameBarCol + 0.5) * colWidth
                                : Math.Max(startX, barRight - 2.0);
                            cursorX = startX + (endX - startX) * Math.Clamp(_playbackStepProgress, 0.0, 1.0);
                        }
                        else
                        {
                            cursorX = startX;
                        }
                        TabPainter.DrawPlayheadCursorNeedle(
                            dc,
                            cursorX,
                            staffTop - 12.0,
                            staffBottom + (_section.ShowRhythmStems ? 28.0 : 10.0),
                            isAccentedCol,
                            scale: 1.25);
                    }
                }
            }
        }

        private static Rect GetCellRect(double barLeft, double staffTop, double colWidth, int col, int str)
        {
            var cx = barLeft + (col + 0.5) * colWidth;
            var sy = staffTop + str * StringSpacing;
            var w = Math.Max(10, Math.Min(32, colWidth - 4));
            return new Rect(cx - w / 2, sy - 9, w, 18);
        }

        private (int Bar, int Column, int StringIndex)? HitTestCell(Point pt)
        {
            var bars = _section.Bars;
            var totalRows = (int)Math.Ceiling(Math.Max(1, bars.Count) / (double)BarsPerRow);
            for (var r = 0; r < totalRows; r++)
            {
                var rowStart = r * BarsPerRow;
                var countInRow = Math.Min(BarsPerRow, bars.Count - rowStart);
                var rowTop = 18 + r * (ChordAreaHeight + StaffHeight + RowGap);
                var staffTop = rowTop + ChordAreaHeight;
                var staffBottom = staffTop + StaffHeight;

                if (pt.Y < rowTop || pt.Y > staffBottom + 12)
                    continue;

                var curBarLeft = TuningWidth;
                for (var i = 0; i < countInRow; i++)
                {
                    var bIdx = rowStart + i;
                    var curBarWidth = GetBarWidth(bars[bIdx]);
                    var barLeft = curBarLeft;
                    var barRight = barLeft + curBarWidth;
                    curBarLeft = barRight;
                    if (pt.X < barLeft || pt.X > barRight)
                        continue;

                    var colCount = Math.Max(1, bars[bIdx].ColumnCount);
                    var colWidth = curBarWidth / colCount;
                    var col = Math.Clamp((int)Math.Floor((pt.X - barLeft) / colWidth), 0, colCount - 1);
                    var str = Math.Clamp((int)Math.Round((pt.Y - staffTop) / StringSpacing), 0, 5);
                    return (bIdx, col, str);
                }
            }
            return null;
        }

        protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e)
        {
            base.OnMouseLeftButtonDown(e);
            Focus();
            if (HitTestCell(e.GetPosition(this)) is { } hit)
            {
                _lastDigitTime = DateTime.MinValue;
                SelectCell(hit.Bar, hit.Column, hit.StringIndex);
                e.Handled = true;
            }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            var hit = HitTestCell(e.GetPosition(this));
            Cursor = hit is not null ? Cursors.Hand : Cursors.Arrow;
            if (hit != _hover)
            {
                _hover = hit;
                InvalidateVisual();
            }
        }

        protected override void OnMouseLeave(MouseEventArgs e)
        {
            base.OnMouseLeave(e);
            Cursor = Cursors.Arrow;
            if (_hover is not null)
            {
                _hover = null;
                InvalidateVisual();
            }
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (_section.Bars.Count == 0) return;

            var actualKey = e.Key == Key.System ? e.SystemKey : e.Key;

            if (actualKey == Key.F5 && (Keyboard.Modifiers & (ModifierKeys.Control | ModifierKeys.Alt)) == ModifierKeys.None)
            {
                TogglePlaybackRequested?.Invoke();
                e.Handled = true;
                return;
            }

            if ((Keyboard.Modifiers & ModifierKeys.Alt) == ModifierKeys.Alt &&
                (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.None)
            {
                if (actualKey == Key.Up)
                {
                    ShiftNoteStringRequested?.Invoke(-1);
                    e.Handled = true;
                    return;
                }
                if (actualKey == Key.Down)
                {
                    ShiftNoteStringRequested?.Invoke(+1);
                    e.Handled = true;
                    return;
                }
            }

            if (actualKey == Key.Up)
            {
                SelectCell(_cursor.Bar, _cursor.Column, Math.Max(0, _cursor.StringIndex - 1));
                e.Handled = true;
                return;
            }
            if (actualKey == Key.Down)
            {
                SelectCell(_cursor.Bar, _cursor.Column, Math.Min(5, _cursor.StringIndex + 1));
                e.Handled = true;
                return;
            }
            if (e.Key == Key.Left)
            {
                MoveHorizontal(-1);
                e.Handled = true;
                return;
            }
            if (e.Key is Key.Right or Key.Tab or Key.Space)
            {
                var step = (e.Key == Key.Tab && (Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift) ? -1 : 1;
                MoveHorizontal(step);
                e.Handled = true;
                return;
            }
            if (e.Key == Key.Insert && (Keyboard.Modifiers & (ModifierKeys.Control | ModifierKeys.Alt)) == ModifierKeys.None)
            {
                InsertSlotRequested?.Invoke();
                e.Handled = true;
                return;
            }
            if ((e.Key == Key.Delete && (Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift) ||
                (e.Key == Key.Back && (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control))
            {
                DeleteSlotRequested?.Invoke();
                e.Handled = true;
                return;
            }
            if (e.Key is Key.Delete or Key.Back)
            {
                ClearCurrentCell();
                e.Handled = true;
                return;
            }

            if ((Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control &&
                (Keyboard.Modifiers & ModifierKeys.Alt) == ModifierKeys.None)
            {
                if (e.Key == Key.Z)
                {
                    if ((Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift)
                        RedoRequested?.Invoke();
                    else
                        UndoRequested?.Invoke();
                    e.Handled = true;
                    return;
                }
                if (e.Key == Key.Y) { RedoRequested?.Invoke(); e.Handled = true; return; }
                if (e.Key == Key.C) { CopyBarRequested?.Invoke(); e.Handled = true; return; }
                if (e.Key == Key.V) { PasteBarRequested?.Invoke(); e.Handled = true; return; }
                if (e.Key == Key.D) { DuplicateBarRequested?.Invoke(); e.Handled = true; return; }
            }

            if ((Keyboard.Modifiers & (ModifierKeys.Control | ModifierKeys.Alt)) != ModifierKeys.None)
                return;

            if (e.Key == Key.OemPeriod)
            {
                if ((Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift)
                    ToggleColumnAccent();
                else
                    ToggleColumnDotted();
                SelectionChanged?.Invoke();
                e.Handled = true;
                return;
            }

            if (e.Key is >= Key.D0 and <= Key.D9)
            {
                ApplyToken(((char)('0' + (e.Key - Key.D0))).ToString());
                e.Handled = true;
                return;
            }
            if (e.Key is >= Key.NumPad0 and <= Key.NumPad9)
            {
                ApplyToken(((char)('0' + (e.Key - Key.NumPad0))).ToString());
                e.Handled = true;
                return;
            }
            if (e.Key == Key.X) { ApplyToken("x"); e.Handled = true; return; }
            if (e.Key == Key.S) { ApplyToken("s"); e.Handled = true; return; }
            if (e.Key == Key.H) { ApplyToken("h"); e.Handled = true; return; }
            if (e.Key == Key.P) { ApplyToken("p"); e.Handled = true; return; }
            if (e.Key == Key.B) { ApplyToken("b"); e.Handled = true; return; }
            if (e.Key == Key.T) { ApplyToken("t"); e.Handled = true; return; }
            if (e.Key == Key.N) { ApplyToken("n"); e.Handled = true; return; }
            if (e.Key == Key.V) { ApplyToken("~"); e.Handled = true; return; }
            if (e.Key == Key.G) { ApplyToken("g"); e.Handled = true; return; }
            if (e.Key == Key.M) { ToggleColumnPalmMute(); SelectionChanged?.Invoke(); e.Handled = true; return; }
            if (e.Key == Key.L) { ToggleColumnLetRing(); SelectionChanged?.Invoke(); e.Handled = true; return; }
            if (e.Key == Key.R)
            {
                var curRest = GetColumnMeta(_cursor.Bar, _cursor.Column)?.IsRest == true;
                SetColumnRest(_cursor.Bar, _cursor.Column, !curRest);
                SelectionChanged?.Invoke();
                e.Handled = true;
                return;
            }
            if (e.Key == Key.OemQuestion) { ApplyToken("/"); e.Handled = true; return; }
            if (e.Key == Key.OemPipe) { ApplyToken("\\"); e.Handled = true; return; }
            if (e.Key == Key.Oem3) { ApplyToken("~"); e.Handled = true; return; }
        }

        private void MoveHorizontal(int delta)
        {
            _lastDigitTime = DateTime.MinValue;
            var b = _cursor.Bar;
            var c = _cursor.Column + delta;
            if (c < 0)
            {
                if (b > 0)
                {
                    b--;
                    c = Math.Max(0, _section.Bars[b].ColumnCount - 1);
                }
                else
                {
                    c = 0;
                }
            }
            else if (c >= _section.Bars[b].ColumnCount)
            {
                if (b < _section.Bars.Count - 1)
                {
                    b++;
                    c = 0;
                }
                else
                {
                    c = _section.Bars[b].ColumnCount - 1;
                }
            }
            SelectCell(b, c, _cursor.StringIndex);
        }

        private static FormattedText CreateText(string text, double size, Typeface typeface, Brush brush, double pixelsPerDip) =>
            new(text ?? string.Empty, CultureInfo.GetCultureInfo("zh-CN"), FlowDirection.LeftToRight, typeface, size, brush, pixelsPerDip);
    }
}
