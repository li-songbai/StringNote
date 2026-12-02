using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace Xianpu.Desktop;

public sealed record HarmonyAssistantResult(
    bool AppliedCapoPlan,
    string? TargetKey,
    string? CapoText,
    string? OpenChordInTheorySymbol);

internal static class HarmonyAssistantDialog
{
    public static HarmonyAssistantResult Show(Window owner, SongModel song)
    {
        var workArea = SystemParameters.WorkArea;
        var winWidth = Math.Max(640, Math.Min(860, workArea.Width * 0.88));
        var winHeight = Math.Max(480, Math.Min(680, workArea.Height * 0.88));

        var window = AppDialogs.CreateCardWindow(
            owner,
            $"智能选调与全曲和声透视 · {(string.IsNullOrWhiteSpace(song.Title) ? "未命名曲谱" : song.Title)}",
            "自动测算「零/少大横按」最佳变调夹方案（保持原唱实际音高不变），并透视全曲顺阶、副属离调与借用和弦",
            winWidth,
            winHeight,
            resizable: true,
            out var root,
            badgeText: "调");

        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var audio = new GuitarAudioService();
        window.Closed += (_, _) => audio.Dispose();

        CapoOptionRecommendation? appliedPlan = null;
        string? jumpToTheoryChord = null;

        var report = SongHarmonyAnalyzer.AnalyzeSong(song, maxRecommendations: 4);

        var scroll = new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            Padding = new Thickness(2, 0, 6, 0)
        };
        var mainStack = new StackPanel();

        // ─── Summary Banner ───────────────────────────────────────────────────────
        var summaryBanner = new Border
        {
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = new SolidColorBrush(Color.FromRgb(148, 191, 164)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 10, 14, 10),
            Margin = new Thickness(0, 0, 0, 14)
        };
        var sumWrap = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
        sumWrap.Children.Add(MakeSummaryPill($"当前谱面选调：{report.EffectiveKey}"));
        sumWrap.Children.Add(MakeSummaryPill($"变调夹：{(report.CurrentCapo == 0 ? "不夹" : $"{report.CurrentCapo} 品")}"));
        sumWrap.Children.Add(MakeSummaryPill($"实际发音调高：{report.ConcertKey}"));
        sumWrap.Children.Add(MakeSummaryPill($"全曲和弦落点：{report.TotalChordPlacements} 处（当前大横按 {report.CurrentBarreOccurrences} 处）"));
        summaryBanner.Child = sumWrap;
        mainStack.Children.Add(summaryBanner);

        if (report.TotalChordPlacements == 0)
        {
            mainStack.Children.Add(new Border
            {
                Background = AppDialogs.SubtleSurfaceBrush,
                BorderBrush = AppDialogs.SubtleBorderBrush,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(18, 22, 18, 22),
                Child = new TextBlock
                {
                    Text = "当前曲谱尚未标记任何左手和弦。\n先在歌词上填入几个和弦（或导入曲谱），即可一键测算最佳变调夹选调并透视和声走向！",
                    FontSize = 13,
                    Foreground = AppDialogs.MutedBrush,
                    TextAlignment = TextAlignment.Center,
                    LineHeight = 22
                }
            });
        }
        else
        {
            // ─── Section 1: Ergonomic Capo & Key Optimizer ────────────────────────
            mainStack.Children.Add(new TextBlock
            {
                Text = "🎸 变调夹省力选调推荐（严格保持原曲实际音高不变）",
                FontSize = 14,
                FontWeight = FontWeights.Bold,
                Foreground = AppDialogs.TitleBrush,
                Margin = new Thickness(2, 0, 0, 8)
            });

            foreach (var rec in report.CapoRecommendations)
            {
                var item = rec;
                var isCurrent = string.Equals(item.TargetKey, report.EffectiveKey, StringComparison.OrdinalIgnoreCase) &&
                                item.CapoFret == report.CurrentCapo;
                var isBest = item == report.CapoRecommendations[0];

                var card = new Border
                {
                    Background = isBest ? new SolidColorBrush(Color.FromRgb(246, 251, 248)) : Brushes.White,
                    BorderBrush = isBest ? AppDialogs.AccentBrush : AppDialogs.SubtleBorderBrush,
                    BorderThickness = new Thickness(isBest ? 1.6 : 1),
                    CornerRadius = new CornerRadius(10),
                    Padding = new Thickness(14, 10, 14, 10),
                    Margin = new Thickness(0, 0, 0, 8)
                };

                var dock = new DockPanel();
                var btnRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

                var auditionBtn = AppDialogs.CreateSecondaryButton(owner, "▶ 试听首句", minWidth: 82);
                auditionBtn.Padding = new Thickness(10, 4, 10, 4);
                auditionBtn.FontSize = 11.5;
                auditionBtn.Margin = new Thickness(0, 0, 6, 0);
                auditionBtn.Click += (_, _) =>
                {
                    var firstChord = item.PreviewChords.FirstOrDefault();
                    if (!string.IsNullOrWhiteSpace(firstChord) && ChordCatalog.ByName(firstChord) is { } sh)
                        audio.PlayChordShape(sh, item.CapoFret, volumeScale: 0.85);
                };
                btnRow.Children.Add(auditionBtn);

                var applyBtn = isCurrent
                    ? AppDialogs.CreateSecondaryButton(owner, "当前正在使用", minWidth: 98)
                    : AppDialogs.CreatePrimaryButton(owner, "✓ 一键应用", minWidth: 98);
                applyBtn.Padding = new Thickness(10, 4, 10, 4);
                applyBtn.FontSize = 11.5;
                applyBtn.IsEnabled = !isCurrent;
                applyBtn.Click += (_, _) =>
                {
                    appliedPlan = item;
                    AppDialogs.CloseWithResult(window, true);
                };
                btnRow.Children.Add(applyBtn);

                DockPanel.SetDock(btnRow, Dock.Right);
                dock.Children.Add(btnRow);

                var infoStack = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };
                var titleRow = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
                titleRow.Children.Add(new TextBlock
                {
                    Text = $"选 {item.TargetKey} 调  ·  变调夹：{item.CapoLabel}",
                    FontSize = 14,
                    FontWeight = FontWeights.Bold,
                    Foreground = AppDialogs.TitleBrush,
                    Margin = new Thickness(0, 0, 8, 0)
                });
                titleRow.Children.Add(new Border
                {
                    Background = isBest ? AppDialogs.AccentBrush : new SolidColorBrush(Color.FromRgb(226, 232, 240)),
                    CornerRadius = new CornerRadius(6),
                    Padding = new Thickness(7, 2, 7, 2),
                    Margin = new Thickness(0, 0, 6, 0),
                    Child = new TextBlock
                    {
                        Text = item.BadgeText,
                        FontSize = 10.5,
                        FontWeight = FontWeights.Bold,
                        Foreground = isBest ? Brushes.White : AppDialogs.BodyBrush
                    }
                });
                if (item.PreviewChords.Count > 0)
                {
                    titleRow.Children.Add(new TextBlock
                    {
                        Text = $"谱面和弦：{string.Join(" → ", item.PreviewChords)}",
                        FontSize = 11.5,
                        FontWeight = FontWeights.SemiBold,
                        Foreground = AppDialogs.AccentHoverBrush,
                        VerticalAlignment = VerticalAlignment.Center
                    });
                }
                infoStack.Children.Add(titleRow);
                infoStack.Children.Add(new TextBlock
                {
                    Text = item.Reason,
                    FontSize = 12,
                    Foreground = AppDialogs.MutedBrush,
                    TextWrapping = TextWrapping.Wrap,
                    Margin = new Thickness(0, 4, 0, 0)
                });
                dock.Children.Add(infoStack);

                card.Child = dock;
                mainStack.Children.Add(card);
            }

            // ─── Section 2: Harmonic X-Ray (Patterns + Chord Roles) ───────────────
            mainStack.Children.Add(new TextBlock
            {
                Text = $"🔬 全曲和声功能透视镜（按当前 {report.EffectiveKey} 调解析）",
                FontSize = 14,
                FontWeight = FontWeights.Bold,
                Foreground = AppDialogs.TitleBrush,
                Margin = new Thickness(2, 12, 0, 8)
            });

            if (report.DetectedPatterns.Count > 0)
            {
                var patWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 8), VerticalAlignment = VerticalAlignment.Center };
                patWrap.Children.Add(new TextBlock
                {
                    Text = "识别到的经典套路：",
                    FontSize = 11.5,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = AppDialogs.MutedBrush,
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(2, 0, 6, 4)
                });
                foreach (var pat in report.DetectedPatterns)
                {
                    patWrap.Children.Add(new Border
                    {
                        Background = new SolidColorBrush(Color.FromRgb(254, 243, 199)),
                        BorderBrush = new SolidColorBrush(Color.FromRgb(251, 191, 36)),
                        BorderThickness = new Thickness(1),
                        CornerRadius = new CornerRadius(12),
                        Padding = new Thickness(10, 3, 10, 3),
                        Margin = new Thickness(0, 0, 6, 4),
                        Child = new TextBlock
                        {
                            Text = pat,
                            FontSize = 11.5,
                            FontWeight = FontWeights.Bold,
                            Foreground = new SolidColorBrush(Color.FromRgb(146, 64, 14))
                        }
                    });
                }
                mainStack.Children.Add(patWrap);
            }

            foreach (var ins in report.ChordInsights)
            {
                var item = ins;
                var (badgeBg, badgeFg, borderTint) = item.RoleKind switch
                {
                    HarmonicRoleKind.SecondaryDominant => ("#FEF3C7", "#B45309", "#FCD34D"),
                    HarmonicRoleKind.ModalInterchange => ("#EDE9FE", "#6D28D9", "#C4B5FD"),
                    HarmonicRoleKind.SlashInversion => ("#E0F2FE", "#0369A1", "#BAE6FD"),
                    HarmonicRoleKind.ChromaticColor => ("#FCE7F3", "#BE185D", "#FBCFE8"),
                    _ => ("#EAF3ED", "#245538", "#DCE5DF")
                };

                var rowCard = new Border
                {
                    Background = Brushes.White,
                    BorderBrush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(borderTint)),
                    BorderThickness = new Thickness(1),
                    CornerRadius = new CornerRadius(9),
                    Padding = new Thickness(12, 8, 12, 8),
                    Margin = new Thickness(0, 0, 0, 6)
                };

                var rowDock = new DockPanel();
                var rightBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

                var hearBtn = new Button
                {
                    Content = "🔊 试听",
                    Padding = new Thickness(8, 3, 8, 3),
                    Margin = new Thickness(0, 0, 6, 0),
                    FontSize = 11,
                    Cursor = Cursors.Hand
                };
                if (owner.TryFindResource(typeof(Button)) is Style bs) hearBtn.Style = bs;
                hearBtn.Click += (_, _) =>
                {
                    if (ChordCatalog.ByName(item.ChordName) is { } sh)
                        audio.PlayChordShape(sh, report.CurrentCapo, volumeScale: 0.85);
                };
                rightBtns.Children.Add(hearBtn);

                var anatomyBtn = new Button
                {
                    Content = "解剖指板 →",
                    Padding = new Thickness(8, 3, 8, 3),
                    FontSize = 11,
                    Cursor = Cursors.Hand,
                    ToolTip = "跳转到「🎼 乐理指板 → 和弦解剖库」查看该和弦的六弦组成音与全部把位"
                };
                if (owner.TryFindResource(typeof(Button)) is Style bs2) anatomyBtn.Style = bs2;
                anatomyBtn.Click += (_, _) =>
                {
                    jumpToTheoryChord = item.ChordName;
                    AppDialogs.CloseWithResult(window, true);
                };
                rightBtns.Children.Add(anatomyBtn);

                DockPanel.SetDock(rightBtns, Dock.Right);
                rowDock.Children.Add(rightBtns);

                var leftCol = new StackPanel { Margin = new Thickness(0, 0, 10, 0) };
                var topLine = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };
                topLine.Children.Add(new TextBlock
                {
                    Text = item.ChordName,
                    FontSize = 15,
                    FontWeight = FontWeights.Bold,
                    Foreground = AppDialogs.TitleBrush,
                    MinWidth = 44,
                    Margin = new Thickness(0, 0, 6, 0)
                });
                topLine.Children.Add(new TextBlock
                {
                    Text = item.RomanLabel,
                    FontSize = 12.5,
                    FontWeight = FontWeights.Bold,
                    Foreground = AppDialogs.AccentHoverBrush,
                    Margin = new Thickness(0, 0, 8, 0),
                    VerticalAlignment = VerticalAlignment.Center
                });
                topLine.Children.Add(new Border
                {
                    Background = new SolidColorBrush((Color)ColorConverter.ConvertFromString(badgeBg)),
                    CornerRadius = new CornerRadius(6),
                    Padding = new Thickness(7, 1.5, 7, 1.5),
                    Margin = new Thickness(0, 0, 8, 0),
                    Child = new TextBlock
                    {
                        Text = item.RoleBadge,
                        FontSize = 10.5,
                        FontWeight = FontWeights.Bold,
                        Foreground = new SolidColorBrush((Color)ColorConverter.ConvertFromString(badgeFg))
                    }
                });
                topLine.Children.Add(new TextBlock
                {
                    Text = $"出现 {item.OccurrenceCount} 次",
                    FontSize = 11,
                    Foreground = AppDialogs.MutedBrush,
                    VerticalAlignment = VerticalAlignment.Center
                });
                leftCol.Children.Add(topLine);
                leftCol.Children.Add(new TextBlock
                {
                    Text = item.Explanation,
                    FontSize = 11.5,
                    Foreground = AppDialogs.BodyBrush,
                    TextWrapping = TextWrapping.Wrap,
                    Margin = new Thickness(0, 3, 0, 0)
                });
                rowDock.Children.Add(leftCol);

                rowCard.Child = rowDock;
                mainStack.Children.Add(rowCard);
            }
        }

        scroll.Content = mainStack;
        Grid.SetRow(scroll, 0);
        root.Children.Add(scroll);

        var footer = new DockPanel { Margin = new Thickness(0, 12, 0, 0), LastChildFill = true };
        var closeBtn = AppDialogs.CreateSecondaryButton(owner, "关闭", minWidth: 82);
        closeBtn.IsCancel = true;
        closeBtn.Margin = new Thickness(12, 0, 0, 0);
        closeBtn.Click += (_, _) => AppDialogs.CloseWithResult(window, false);
        DockPanel.SetDock(closeBtn, Dock.Right);
        footer.Children.Add(closeBtn);

        var hint = new TextBlock
        {
            Text = "提示：黄色标签代表「副属离调（V/x）」，紫色标签代表「同主音借用（如 iv / bVII）」，正是流行歌好听的和声密码。",
            FontSize = 11.5,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            TextTrimming = TextTrimming.CharacterEllipsis
        };
        footer.Children.Add(hint);

        Grid.SetRow(footer, 1);
        root.Children.Add(footer);

        var ok = window.ShowDialog() == true;
        if (!ok)
            return new HarmonyAssistantResult(false, null, null, null);

        if (appliedPlan is not null)
        {
            var capoStr = appliedPlan.CapoFret == 0 ? "" : $"{appliedPlan.CapoFret} 品";
            return new HarmonyAssistantResult(true, appliedPlan.TargetKey, capoStr, null);
        }

        return new HarmonyAssistantResult(false, null, null, jumpToTheoryChord);
    }

    private static UIElement MakeSummaryPill(string text) => new Border
    {
        Background = Brushes.White,
        BorderBrush = new SolidColorBrush(Color.FromRgb(199, 223, 206)),
        BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(12),
        Padding = new Thickness(10, 3, 10, 3),
        Margin = new Thickness(0, 2, 8, 2),
        Child = new TextBlock
        {
            Text = text,
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.TitleBrush
        }
    };
}
