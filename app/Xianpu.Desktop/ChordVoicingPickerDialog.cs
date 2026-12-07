using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace Xianpu.Desktop;

public sealed record ChordVoicingPickResult(ChordShape SelectedShape, bool ApplyToAllOccurrences);

public static class ChordVoicingPickerDialog
{
    private static readonly SolidColorBrush SelectedCardBg = FreezeBrush(Color.FromRgb(242, 248, 244));
    private static readonly SolidColorBrush UnselectedBorder = FreezeBrush(Color.FromRgb(220, 228, 236));
    private static readonly SolidColorBrush ZeroBarreFg = FreezeBrush(Color.FromRgb(15, 118, 110));
    private static readonly SolidColorBrush ZeroBarreBg = FreezeBrush(Color.FromRgb(230, 247, 245));
    private static readonly SolidColorBrush NeutralPillBg = FreezeBrush(Color.FromRgb(238, 242, 246));

    private static SolidColorBrush FreezeBrush(Color c)
    {
        var b = new SolidColorBrush(c);
        b.Freeze();
        return b;
    }

    public static ChordVoicingPickResult? Show(
        Window owner,
        string chordName,
        string? currentShapeId,
        ChordShape? prevNeighbor,
        ChordShape? nextNeighbor,
        Action<ChordShape>? onAudition = null,
        int occurrenceCount = 1,
        bool defaultApplyToAll = false)
    {
        var normalized = ChordCatalog.NormalizeChordName(chordName);
        var candidates = ChordCatalog.GetCandidates(normalized, maxResults: 6);
        if (candidates.Count == 0)
            return null;

        var selectedIdx = 0;
        if (!string.IsNullOrWhiteSpace(currentShapeId))
        {
            for (var i = 0; i < candidates.Count; i++)
            {
                if (string.Equals(candidates[i].Id, currentShapeId, StringComparison.OrdinalIgnoreCase))
                {
                    selectedIdx = i;
                    break;
                }
            }
        }

        var bestContextIdx = -1;
        var bestContextScore = double.PositiveInfinity;
        if (prevNeighbor is not null || nextNeighbor is not null)
        {
            for (var i = 0; i < candidates.Count; i++)
            {
                var c = candidates[i];
                var score = ChordVoicingOptimizer.PlayabilityCost(c, i);
                if (prevNeighbor is not null)
                    score += ChordVoicingOptimizer.TransitionCost(prevNeighbor, c, sameLine: true);
                if (nextNeighbor is not null)
                    score += ChordVoicingOptimizer.TransitionCost(c, nextNeighbor, sameLine: true);

                if (score < bestContextScore)
                {
                    bestContextScore = score;
                    bestContextIdx = i;
                }
            }
        }

        var toneHint = BuildToneSummary(normalized);
        var subtitle = string.IsNullOrWhiteSpace(toneHint)
            ? "点击任意把位卡片可立即试听，双击卡片快速确认应用。"
            : $"{toneHint} · 点击卡片试听，双击快速应用";

        var dialog = AppDialogs.CreateCardWindow(
            owner,
            $"选择「{normalized}」把位指法",
            subtitle,
            width: 740,
            height: 460,
            resizable: false,
            out var bodyHost,
            badgeText: "弦",
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.MusicNote224);

        bodyHost.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var cardsWrap = new WrapPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Left
        };

        var cardBorders = new List<Border>(candidates.Count);
        ChordVoicingPickResult? result = null;
        var applyAllCheck = new CheckBox
        {
            Content = occurrenceCount > 1
                ? $"同步替换全曲全部 {occurrenceCount} 处「{normalized}」"
                : $"同步替换全曲所有「{normalized}」",
            IsChecked = defaultApplyToAll,
            VerticalAlignment = VerticalAlignment.Center,
            FontSize = 12.5,
            Foreground = AppDialogs.BodyBrush
        };

        void UpdateCardSelectionVisuals()
        {
            for (var i = 0; i < cardBorders.Count; i++)
            {
                var isSelected = i == selectedIdx;
                cardBorders[i].BorderBrush = isSelected ? AppDialogs.AccentBrush : UnselectedBorder;
                cardBorders[i].BorderThickness = new Thickness(isSelected ? 2.0 : 1.0);
                cardBorders[i].Background = isSelected ? SelectedCardBg : Brushes.White;
            }
        }

        for (var i = 0; i < candidates.Count; i++)
        {
            var idx = i;
            var shape = candidates[i];
            var isCurrent = string.Equals(shape.Id, currentShapeId, StringComparison.OrdinalIgnoreCase);
            var isBestContext = idx == bestContextIdx;
            var isZeroBarre = shape.Barre is null;

            var cardBody = new StackPanel { Orientation = Orientation.Vertical };

            var badgeRow = new WrapPanel { Margin = new Thickness(0, 0, 0, 4) };
            if (isBestContext)
                badgeRow.Children.Add(MakePill("衔接推荐", AppDialogs.AccentBrush, AppDialogs.AccentLightBrush));
            if (isZeroBarre)
                badgeRow.Children.Add(MakePill("零横按", ZeroBarreFg, ZeroBarreBg));
            if (isCurrent)
                badgeRow.Children.Add(MakePill("当前", AppDialogs.BodyBrush, NeutralPillBg));
            if (badgeRow.Children.Count == 0)
                badgeRow.Children.Add(MakePill($"{shape.BaseFret}品区", AppDialogs.MutedBrush, NeutralPillBg));
            cardBody.Children.Add(badgeRow);

            var diagram = new ChordDiagramView
            {
                Shape = shape,
                Width = 104,
                Height = 114,
                HorizontalAlignment = HorizontalAlignment.Center
            };
            cardBody.Children.Add(diagram);

            var fretText = string.Join(" ", shape.Frets.Select(f => f.HasValue ? f.Value.ToString() : "x"));
            cardBody.Children.Add(new TextBlock
            {
                Text = fretText,
                FontFamily = new FontFamily("Consolas"),
                FontSize = 11.5,
                Foreground = AppDialogs.BodyBrush,
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 2, 0, 2)
            });

            var shiftHint = BuildNeighborShiftHint(shape, prevNeighbor, nextNeighbor);
            if (!string.IsNullOrWhiteSpace(shiftHint))
            {
                cardBody.Children.Add(new TextBlock
                {
                    Text = shiftHint,
                    FontSize = 10.5,
                    Foreground = isBestContext ? AppDialogs.AccentBrush : AppDialogs.MutedBrush,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    TextTrimming = TextTrimming.CharacterEllipsis
                });
            }

            var border = new Border
            {
                Width = 158,
                Margin = new Thickness(0, 0, 10, 10),
                Padding = new Thickness(10, 8, 10, 8),
                CornerRadius = new CornerRadius(10),
                Cursor = Cursors.Hand,
                Child = cardBody
            };

            border.MouseLeftButtonDown += (_, e) =>
            {
                selectedIdx = idx;
                UpdateCardSelectionVisuals();
                onAudition?.Invoke(shape);
                if (e.ClickCount >= 2)
                {
                    result = new ChordVoicingPickResult(candidates[selectedIdx], applyAllCheck.IsChecked == true);
                    dialog.DialogResult = true;
                }
            };

            cardBorders.Add(border);
            cardsWrap.Children.Add(border);
        }

        UpdateCardSelectionVisuals();

        var scroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Padding = new Thickness(18, 12, 8, 6),
            Content = cardsWrap
        };
        Grid.SetRow(scroll, 0);
        bodyHost.Children.Add(scroll);

        var footerGrid = new Grid { Margin = new Thickness(18, 10, 18, 14) };
        footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        footerGrid.Children.Add(applyAllCheck);

        var buttonsPanel = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right
        };

        var auditionBtn = AppDialogs.CreateSecondaryButton(owner, "▶ 试听", minWidth: 74);
        auditionBtn.Margin = new Thickness(0, 0, 8, 0);
        auditionBtn.Click += (_, _) => onAudition?.Invoke(candidates[selectedIdx]);

        var cancelBtn = AppDialogs.CreateSecondaryButton(owner, "取消", minWidth: 70);
        cancelBtn.IsCancel = true;
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);

        var okBtn = AppDialogs.CreatePrimaryButton(owner, "应用此把位", minWidth: 96);
        okBtn.IsDefault = true;
        okBtn.Click += (_, _) =>
        {
            result = new ChordVoicingPickResult(candidates[selectedIdx], applyAllCheck.IsChecked == true);
            dialog.DialogResult = true;
        };

        buttonsPanel.Children.Add(auditionBtn);
        buttonsPanel.Children.Add(cancelBtn);
        buttonsPanel.Children.Add(okBtn);
        Grid.SetColumn(buttonsPanel, 1);
        footerGrid.Children.Add(buttonsPanel);

        var footerWrap = new Border
        {
            BorderThickness = new Thickness(0, 1, 0, 0),
            BorderBrush = AppDialogs.SubtleBorderBrush,
            Background = AppDialogs.SubtleSurfaceBrush,
            CornerRadius = new CornerRadius(0, 0, 12, 12),
            Child = footerGrid
        };
        Grid.SetRow(footerWrap, 1);
        bodyHost.Children.Add(footerWrap);

        return dialog.ShowDialog() == true ? result : null;
    }

    private static Border MakePill(string text, Brush fg, Brush bg) =>
        new()
        {
            Background = bg,
            CornerRadius = new CornerRadius(4),
            Padding = new Thickness(5, 1.5, 5, 1.5),
            Margin = new Thickness(0, 0, 4, 2),
            Child = new TextBlock
            {
                Text = text,
                FontSize = 10,
                FontWeight = FontWeights.SemiBold,
                Foreground = fg
            }
        };

    private static string BuildToneSummary(string chordName)
    {
        if (!ChordVoicingEngine.TryParseChord(chordName, out var parsed))
            return "";
        var preferFlats = chordName.Contains('b');
        var tones = parsed.AllPitches
            .OrderBy(p => ((p - parsed.RootPitch) % 12 + 12) % 12)
            .Select(p => $"{MusicTheoryCatalog.NoteName(p, preferFlats)}({MusicTheoryCatalog.GetIntervalLabel(p, parsed.RootPitch)})");
        return "构成音：" + string.Join(" · ", tones);
    }

    private static string BuildNeighborShiftHint(ChordShape candidate, ChordShape? prev, ChordShape? next)
    {
        if (prev is null && next is null)
            return candidate.Label;

        var anchor = ChordVoicingOptimizer.GetAnchorFret(candidate);
        var parts = new List<string>(2);
        if (prev is not null)
        {
            var diff = Math.Abs(anchor - ChordVoicingOptimizer.GetAnchorFret(prev));
            parts.Add($"←{prev.Name}:{diff:0.#}品");
        }
        if (next is not null)
        {
            var diff = Math.Abs(ChordVoicingOptimizer.GetAnchorFret(next) - anchor);
            parts.Add($"→{next.Name}:{diff:0.#}品");
        }
        return string.Join("  ", parts);
    }
}
