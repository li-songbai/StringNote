using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Threading;
using CommunityToolkit.Mvvm.Input;

namespace Xianpu.Desktop;

internal static class AppDialogs
{
    internal static readonly Color AccentColor = Color.FromRgb(35, 107, 70);        // #236B46 (Modern Forest Pine)
    internal static readonly Color AccentHoverColor = Color.FromRgb(27, 84, 55);    // #1B5437
    internal static readonly Color AccentLightColor = Color.FromRgb(238, 246, 241); // #EEF6F1
    internal static readonly Color DangerColor = Color.FromRgb(220, 38, 38);        // #DC2626
    internal static readonly Color DangerHoverColor = Color.FromRgb(185, 28, 28);   // #B91C1C
    internal static readonly Color ErrorBadgeColor = Color.FromRgb(185, 28, 28);    // #B91C1C

    internal static readonly SolidColorBrush AccentBrush = Freeze(new SolidColorBrush(AccentColor));
    internal static readonly SolidColorBrush AccentHoverBrush = Freeze(new SolidColorBrush(AccentHoverColor));
    internal static readonly SolidColorBrush AccentLightBrush = Freeze(new SolidColorBrush(AccentLightColor));
    internal static readonly SolidColorBrush AccentTintBorderBrush = Freeze(new SolidColorBrush(Color.FromRgb(197, 224, 207))); // #C5E0CF
    internal static readonly SolidColorBrush WarningBrush = Freeze(new SolidColorBrush(Color.FromRgb(217, 119, 6)));            // #D97706
    internal static readonly SolidColorBrush DangerBrush = Freeze(new SolidColorBrush(DangerColor));
    internal static readonly SolidColorBrush DangerHoverBrush = Freeze(new SolidColorBrush(DangerHoverColor));
    internal static readonly SolidColorBrush CardBackgroundBrush = Freeze(new SolidColorBrush(Colors.White));
    internal static readonly SolidColorBrush CardBorderBrush = Freeze(new SolidColorBrush(Color.FromRgb(228, 228, 231)));     // #E4E4E7 (Zinc 200)
    internal static readonly SolidColorBrush DividerBrush = Freeze(new SolidColorBrush(Color.FromRgb(239, 239, 241)));        // #EFEFF1
    internal static readonly SolidColorBrush SubtleSurfaceBrush = Freeze(new SolidColorBrush(Color.FromRgb(250, 250, 250)));  // #FAFAFA (Zinc 50)
    internal static readonly SolidColorBrush SubtleBorderBrush = Freeze(new SolidColorBrush(Color.FromRgb(228, 228, 231)));   // #E4E4E7
    internal static readonly SolidColorBrush InputBorderBrush = Freeze(new SolidColorBrush(Color.FromRgb(212, 212, 216)));    // #D4D4D8 (Zinc 300)
    internal static readonly SolidColorBrush TitleBrush = Freeze(new SolidColorBrush(Color.FromRgb(24, 24, 27)));             // #18181B (Charcoal Ink)
    internal static readonly SolidColorBrush BodyBrush = Freeze(new SolidColorBrush(Color.FromRgb(63, 63, 70)));              // #3F3F46 (Zinc 700)
    internal static readonly SolidColorBrush MutedBrush = Freeze(new SolidColorBrush(Color.FromRgb(113, 113, 122)));          // #71717A (Zinc 500)
    internal static readonly SolidColorBrush FaintBrush = Freeze(new SolidColorBrush(Color.FromRgb(161, 161, 170)));          // #A1A1AA (Zinc 400)
    internal static readonly SolidColorBrush InkBrush = Freeze(new SolidColorBrush(Color.FromRgb(24, 24, 27)));               // #18181B (Primary Charcoal CTA)
    internal static readonly SolidColorBrush InkHoverBrush = Freeze(new SolidColorBrush(Color.FromRgb(39, 39, 42)));          // #27272A

    private static T Freeze<T>(T freezable) where T : Freezable
    {
        if (freezable.CanFreeze)
            freezable.Freeze();
        return freezable;
    }

    public static Window CreateCardWindow(
        Window? owner,
        string title,
        string? subtitle,
        double width,
        double? height,
        bool resizable,
        out Grid bodyHost,
        string badgeText = "笺",
        Color? badgeColor = null,
        Wpf.Ui.Controls.SymbolRegular? badgeIcon = null)
    {
        var workArea = SystemParameters.WorkArea;
        var clampedWidth = Math.Min(width, Math.Max(340, workArea.Width - 24));
        var window = new Wpf.Ui.Controls.FluentWindow
        {
            Title = title,
            Width = clampedWidth,
            MaxWidth = Math.Max(340, workArea.Width - 16),
            MaxHeight = Math.Max(260, workArea.Height - 16),
            ExtendsContentIntoTitleBar = true,
            WindowBackdropType = Wpf.Ui.Controls.WindowBackdropType.None,
            WindowCornerPreference = Wpf.Ui.Controls.WindowCornerPreference.Round,
            Background = CardBackgroundBrush,
            ResizeMode = resizable ? ResizeMode.CanResize : ResizeMode.NoResize,
            ShowInTaskbar = false,
            FontFamily = owner?.FontFamily ?? new FontFamily("Microsoft YaHei UI"),
            Foreground = TitleBrush
        };

        if (owner is { IsVisible: true })
        {
            window.Owner = owner;
            window.WindowStartupLocation = WindowStartupLocation.CenterOwner;
        }
        else
        {
            window.WindowStartupLocation = WindowStartupLocation.CenterScreen;
        }

        if (height.HasValue)
        {
            var clampedHeight = Math.Min(height.Value, Math.Max(260, workArea.Height - 24));
            window.Height = clampedHeight;
            if (resizable)
            {
                window.MinWidth = Math.Min(clampedWidth, 420);
                window.MinHeight = Math.Min(clampedHeight, 280);
            }
        }
        else
        {
            window.SizeToContent = SizeToContent.Height;
        }

        var card = new Border
        {
            Background = CardBackgroundBrush,
            BorderBrush = CardBorderBrush,
            BorderThickness = new Thickness(1)
        };

        var cardLayout = new Grid();
        cardLayout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        cardLayout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        cardLayout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

        var headerGrid = new Grid
        {
            Margin = new Thickness(12, 0, 8, 0)
        };
        headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var resolvedBadgeColor = badgeColor ?? AccentColor;
        var isDangerBadge = resolvedBadgeColor == DangerColor || resolvedBadgeColor == ErrorBadgeColor;
        var badgeBgBrush = isDangerBadge
            ? Freeze(new SolidColorBrush(Color.FromRgb(254, 242, 242))) // #FEF2F2
            : AccentLightBrush;                                         // #EEF6F1
        var badgeBorderBrush = isDangerBadge
            ? Freeze(new SolidColorBrush(Color.FromRgb(254, 202, 202))) // #FECACA
            : Freeze(new SolidColorBrush(Color.FromRgb(197, 224, 207))); // #C5E0CF
        var badgeFgBrush = isDangerBadge ? DangerBrush : AccentBrush;

        UIElement badgeChild = badgeIcon.HasValue
            ? new Wpf.Ui.Controls.SymbolIcon(badgeIcon.Value)
            {
                FontSize = 14.5,
                Foreground = badgeFgBrush,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            }
            : new TextBlock
            {
                Text = badgeText,
                Foreground = badgeFgBrush,
                FontSize = 12.5,
                FontWeight = FontWeights.Bold,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center
            };

        var badge = new Border
        {
            Width = 28,
            Height = 28,
            CornerRadius = new CornerRadius(7),
            Background = badgeBgBrush,
            BorderBrush = badgeBorderBrush,
            BorderThickness = new Thickness(1),
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 10, 0),
            Child = badgeChild
        };
        Grid.SetColumn(badge, 0);
        headerGrid.Children.Add(badge);

        var titleStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        titleStack.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 14.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = TitleBrush,
            TextTrimming = TextTrimming.CharacterEllipsis
        });

        if (!string.IsNullOrWhiteSpace(subtitle))
        {
            titleStack.Children.Add(new TextBlock
            {
                Text = subtitle,
                FontSize = 11.5,
                Foreground = MutedBrush,
                Margin = new Thickness(0, 2, 0, 0),
                TextTrimming = TextTrimming.CharacterEllipsis
            });
        }

        Grid.SetColumn(titleStack, 1);
        headerGrid.Children.Add(titleStack);

        var titleBar = new Wpf.Ui.Controls.TitleBar
        {
            Header = headerGrid,
            Height = string.IsNullOrWhiteSpace(subtitle) ? 48 : 56,
            ShowMinimize = false,
            ShowMaximize = false,
            ShowHelp = false,
            ShowClose = true,
            ForceShutdown = false,
            ButtonsForeground = MutedBrush
        };
        cardLayout.Children.Add(titleBar);

        var separator = new Border
        {
            Height = 1,
            Background = DividerBrush
        };
        Grid.SetRow(separator, 1);
        cardLayout.Children.Add(separator);

        bodyHost = new Grid
        {
            Margin = new Thickness(18, 14, 18, 16)
        };
        Grid.SetRow(bodyHost, 2);
        cardLayout.Children.Add(bodyHost);

        card.Child = cardLayout;
        window.Content = card;

        return window;
    }

    internal static async Task<T> RunWorkAsync<T>(Window owner, string title, Func<CancellationToken, T> work)
    {
        var window = CreateCardWindow(owner, title, null, 420, null, false, out var body,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.Document24);
        var running = new DockPanel();
        var progress = new Wpf.Ui.Controls.ProgressRing
        {
            Width = 24,
            Height = 24,
            IsIndeterminate = true,
            Foreground = AccentBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 12, 0)
        };
        DockPanel.SetDock(progress, Dock.Left);
        running.Children.Add(progress);
        var cancel = CreateSecondaryButton(window, "取消");
        DockPanel.SetDock(cancel, Dock.Right);
        running.Children.Add(cancel);
        var status = new TextBlock { VerticalAlignment = VerticalAlignment.Center, Foreground = BodyBrush };
        running.Children.Add(status);
        body.Children.Add(running);

        Task? execution = null;
        var result = default(T);
        var canClose = false;
        var command = new AsyncRelayCommand(async token =>
        {
            try
            {
                result = await Task.Run(() => work(token), token);
            }
            finally
            {
                canClose = true;
                if (window.IsVisible)
                    window.Close();
            }
        });
        cancel.Command = command.CreateCancelCommand();
        window.InputBindings.Add(new KeyBinding(cancel.Command, Key.Escape, ModifierKeys.None));

        var textStyle = new Style(typeof(TextBlock));
        textStyle.Setters.Add(new Setter(TextBlock.TextProperty, "正在处理…"));
        var canceling = new DataTrigger
        {
            Binding = new Binding(nameof(IAsyncRelayCommand.IsCancellationRequested)) { Source = command },
            Value = true
        };
        canceling.Setters.Add(new Setter(TextBlock.TextProperty, "正在取消…"));
        textStyle.Triggers.Add(canceling);
        status.Style = textStyle;

        _ = window.Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
        {
            if (window.IsVisible)
                execution = command.ExecuteAsync(null);
        }));
        window.Closing += (_, e) =>
        {
            if (canClose || !command.IsRunning)
                return;
            e.Cancel = true;
            command.Cancel();
        };
        window.ShowDialog();
        if (execution is null)
            throw new OperationCanceledException();
        await execution;
        return result!;
    }

    public static void ShowInfo(Window? owner, string title, string message, string? actionLabel = null, Action? actionCallback = null)
    {
        var window = CreateCardWindow(
            owner,
            title,
            null,
            420,
            null,
            false,
            out var bodyHost,
            badgeText: "✓",
            badgeColor: AccentColor,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.CheckmarkCircle24);

        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var messageText = new TextBlock
        {
            Text = message,
            FontSize = 13,
            Foreground = BodyBrush,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 20
        };
        Grid.SetRow(messageText, 0);
        bodyHost.Children.Add(messageText);

        var footer = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 18, 0, 0)
        };

        if (!string.IsNullOrWhiteSpace(actionLabel) && actionCallback is not null)
        {
            var actionBtn = CreateAccentOutlineButton(owner, actionLabel);
            actionBtn.Margin = new Thickness(0, 0, 8, 0);
            actionBtn.Click += (_, _) =>
            {
                try
                {
                    actionCallback();
                }
                catch
                {
                    // Ignore shell launch errors from action callback.
                }
            };
            footer.Children.Add(actionBtn);
        }

        var okBtn = CreatePrimaryButton(owner, "确定", minWidth: 84);
        okBtn.IsDefault = true;
        okBtn.IsCancel = true;
        okBtn.Click += (_, _) => CloseWithResult(window, true);
        footer.Children.Add(okBtn);

        Grid.SetRow(footer, 1);
        bodyHost.Children.Add(footer);

        window.ShowDialog();
    }

    public static void ShowError(Window? owner, string title, string message)
    {
        var window = CreateCardWindow(
            owner,
            title,
            null,
            420,
            null,
            false,
            out var bodyHost,
            badgeText: "!",
            badgeColor: ErrorBadgeColor,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.ErrorCircle24);

        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var msgContainer = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = Freeze(new SolidColorBrush(Color.FromRgb(254, 242, 242))),
            BorderBrush = Freeze(new SolidColorBrush(Color.FromRgb(254, 202, 202))),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(12, 10, 12, 10),
            Child = new TextBlock
            {
                Text = message,
                FontSize = 13,
                Foreground = Freeze(new SolidColorBrush(Color.FromRgb(127, 29, 29))),
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 20
            }
        };
        Grid.SetRow(msgContainer, 0);
        bodyHost.Children.Add(msgContainer);

        var footer = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 16, 0, 0)
        };
        var okBtn = CreateDangerButton(owner, "知道了", minWidth: 86);
        okBtn.IsDefault = true;
        okBtn.IsCancel = true;
        okBtn.Click += (_, _) => CloseWithResult(window, true);
        footer.Children.Add(okBtn);

        Grid.SetRow(footer, 1);
        bodyHost.Children.Add(footer);

        window.ShowDialog();
    }

    public static bool Confirm(Window? owner, string title, string message, string confirmText = "确定", bool isDanger = false)
    {
        var window = CreateCardWindow(
            owner,
            title,
            null,
            410,
            null,
            false,
            out var bodyHost,
            badgeText: isDanger ? "!" : "?",
            badgeColor: isDanger ? DangerColor : AccentColor,
            badgeIcon: isDanger
                ? Wpf.Ui.Controls.SymbolRegular.ErrorCircle24
                : Wpf.Ui.Controls.SymbolRegular.QuestionCircle24);

        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var messageText = new TextBlock
        {
            Text = message,
            FontSize = 13,
            Foreground = BodyBrush,
            TextWrapping = TextWrapping.Wrap,
            LineHeight = 20
        };
        Grid.SetRow(messageText, 0);
        bodyHost.Children.Add(messageText);

        var footer = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 18, 0, 0)
        };

        var cancelBtn = CreateSecondaryButton(owner, "取消", minWidth: 74);
        cancelBtn.IsCancel = true;
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);
        cancelBtn.Click += (_, _) => CloseWithResult(window, false);

        var confirmBtn = isDanger
            ? CreateDangerButton(owner, confirmText, minWidth: 88)
            : CreatePrimaryButton(owner, confirmText, minWidth: 88);
        confirmBtn.IsDefault = true;
        confirmBtn.Click += (_, _) => CloseWithResult(window, true);

        footer.Children.Add(cancelBtn);
        footer.Children.Add(confirmBtn);

        Grid.SetRow(footer, 1);
        bodyHost.Children.Add(footer);

        return window.ShowDialog() == true;
    }

    public static string? PromptSingleLine(Window? owner, string title, string label, string initial = "")
    {
        var window = CreateCardWindow(
            owner,
            title,
            null,
            400,
            null,
            false,
            out var bodyHost,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.Edit24);

        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var caption = new TextBlock
        {
            Text = label,
            FontSize = 12.5,
            Foreground = MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 8)
        };
        Grid.SetRow(caption, 0);
        bodyHost.Children.Add(caption);

        var input = new TextBox
        {
            Text = initial,
            FontSize = 13.5,
            Padding = new Thickness(10, 7, 10, 7),
            BorderBrush = InputBorderBrush,
            BorderThickness = new Thickness(1)
        };
        Grid.SetRow(input, 1);
        bodyHost.Children.Add(input);

        var footer = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 16, 0, 0)
        };

        var cancelBtn = CreateSecondaryButton(owner, "取消", minWidth: 74);
        cancelBtn.IsCancel = true;
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);
        cancelBtn.Click += (_, _) => CloseWithResult(window, false);

        var okBtn = CreatePrimaryButton(owner, "确定", minWidth: 82);
        okBtn.IsDefault = true;
        okBtn.Click += (_, _) => CloseWithResult(window, true);

        footer.Children.Add(cancelBtn);
        footer.Children.Add(okBtn);
        Grid.SetRow(footer, 2);
        bodyHost.Children.Add(footer);

        window.Loaded += (_, _) =>
        {
            input.Focus();
            input.SelectAll();
        };

        return window.ShowDialog() == true ? input.Text : null;
    }

    public static string? PromptLyrics(Window? owner, string title, string label, string initial = "", double height = 400)
    {
        var window = CreateCardWindow(
            owner,
            title,
            null,
            580,
            height,
            true,
            out var bodyHost,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.Document24);

        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        bodyHost.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        bodyHost.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var caption = new TextBlock
        {
            Text = label,
            FontSize = 12.5,
            Foreground = MutedBrush,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, 0, 0, 8)
        };
        Grid.SetRow(caption, 0);
        bodyHost.Children.Add(caption);

        var inputContainer = new Border
        {
            CornerRadius = new CornerRadius(8),
            BorderBrush = InputBorderBrush,
            BorderThickness = new Thickness(1),
            Background = Brushes.White,
            Padding = new Thickness(2)
        };

        var input = new TextBox
        {
            Text = initial,
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            VerticalContentAlignment = VerticalAlignment.Top,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            FontSize = 14,
            Padding = new Thickness(10, 8, 10, 8),
            BorderThickness = new Thickness(0),
            Background = Brushes.Transparent
        };
        inputContainer.Child = input;
        Grid.SetRow(inputContainer, 1);
        bodyHost.Children.Add(inputContainer);

        var footer = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 14, 0, 0)
        };

        var cancelBtn = CreateSecondaryButton(owner, "取消", minWidth: 76);
        cancelBtn.IsCancel = true;
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);
        cancelBtn.Click += (_, _) => CloseWithResult(window, false);

        var okBtn = CreatePrimaryButton(owner, "确定", minWidth: 86);
        okBtn.IsDefault = false;
        okBtn.Click += (_, _) => CloseWithResult(window, true);

        footer.Children.Add(cancelBtn);
        footer.Children.Add(okBtn);
        Grid.SetRow(footer, 2);
        bodyHost.Children.Add(footer);

        window.Loaded += (_, _) =>
        {
            input.Focus();
            input.CaretIndex = input.Text.Length;
        };

        return window.ShowDialog() == true ? input.Text : null;
    }

    internal static Button CreatePrimaryButton(Window? owner, string content, double minWidth = 82)
    {
        var btn = new Button
        {
            Content = content,
            MinWidth = minWidth,
            Padding = new Thickness(12, 6, 12, 6),
            FontSize = 12.5,
            FontWeight = FontWeights.SemiBold,
            Cursor = Cursors.Hand
        };
        if (owner?.TryFindResource("PrimaryButton") is Style primaryStyle)
        {
            btn.Style = primaryStyle;
        }
        else
        {
            btn.Background = AccentBrush;
            btn.Foreground = Brushes.White;
            btn.BorderBrush = AccentBrush;
            btn.BorderThickness = new Thickness(1);
            btn.Template = BuildRoundedButtonTemplate(AccentHoverBrush, cornerRadius: 7);
        }
        return btn;
    }

    internal static Button CreateSecondaryButton(Window? owner, string content, double minWidth = 74)
    {
        var btn = new Button
        {
            Content = content,
            MinWidth = minWidth,
            Padding = new Thickness(12, 6, 12, 6),
            FontSize = 12.5,
            Cursor = Cursors.Hand
        };
        if (owner?.TryFindResource(typeof(Button)) is Style baseStyle)
        {
            btn.Style = baseStyle;
        }
        else
        {
            btn.Background = Brushes.White;
            btn.Foreground = TitleBrush;
            btn.BorderBrush = InputBorderBrush;
            btn.BorderThickness = new Thickness(1);
            btn.Template = BuildRoundedButtonTemplate(Freeze(new SolidColorBrush(Color.FromRgb(244, 246, 248))), cornerRadius: 7);
        }
        return btn;
    }

    internal static Button CreateAccentOutlineButton(Window? owner, string content, double minWidth = 96)
    {
        var btn = new Button
        {
            Content = content,
            MinWidth = minWidth,
            Padding = new Thickness(12, 6, 12, 6),
            FontSize = 12.5,
            FontWeight = FontWeights.SemiBold,
            Cursor = Cursors.Hand
        };
        if (owner?.TryFindResource("AccentOutlineButton") is Style outlineStyle)
        {
            btn.Style = outlineStyle;
        }
        else
        {
            btn.Background = AccentLightBrush;
            btn.Foreground = AccentHoverBrush;
            btn.BorderBrush = Freeze(new SolidColorBrush(Color.FromRgb(148, 191, 164)));
            btn.BorderThickness = new Thickness(1);
            btn.Template = BuildRoundedButtonTemplate(Freeze(new SolidColorBrush(Color.FromRgb(220, 236, 225))), cornerRadius: 7);
        }
        return btn;
    }

    internal static Button CreateDangerButton(Window? owner, string content, double minWidth = 84)
    {
        var btn = new Button
        {
            Content = content,
            MinWidth = minWidth,
            Padding = new Thickness(12, 6, 12, 6),
            FontSize = 12.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = Brushes.White,
            Background = DangerBrush,
            BorderBrush = DangerBrush,
            BorderThickness = new Thickness(1),
            Cursor = Cursors.Hand,
            Template = BuildRoundedButtonTemplate(DangerHoverBrush)
        };
        return btn;
    }

    internal static TextBlock CreateSectionHeader(string text, double topMargin = 12) => new()
    {
        Text = text,
        FontSize = 12,
        FontWeight = FontWeights.SemiBold,
        Foreground = MutedBrush,
        Margin = new Thickness(2, topMargin, 0, 6)
    };

    internal static Wpf.Ui.Controls.SymbolIcon CreateFluentIcon(
        Wpf.Ui.Controls.SymbolRegular symbol,
        double fontSize = 18,
        Brush? foreground = null) => new(symbol)
        {
            FontSize = fontSize,
            Foreground = foreground ?? BodyBrush,
            VerticalAlignment = VerticalAlignment.Center
        };

    internal static StackPanel CreateIconLabel(
        Wpf.Ui.Controls.SymbolRegular symbol,
        string text,
        double iconSize = 13.5,
        double gap = 5)
    {
        var panel = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            VerticalAlignment = VerticalAlignment.Center
        };
        panel.Children.Add(new Wpf.Ui.Controls.SymbolIcon(symbol)
        {
            FontSize = iconSize,
            VerticalAlignment = VerticalAlignment.Center
        });
        panel.Children.Add(new TextBlock
        {
            Text = text,
            Margin = new Thickness(gap, 0, 0, 0),
            VerticalAlignment = VerticalAlignment.Center
        });
        return panel;
    }

    internal static StackPanel CreateCardHeader(string title, string? subtitle = null)
    {
        var stack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        stack.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 13,
            FontWeight = FontWeights.SemiBold,
            Foreground = TitleBrush,
            TextWrapping = TextWrapping.Wrap
        });
        if (!string.IsNullOrWhiteSpace(subtitle))
        {
            stack.Children.Add(new TextBlock
            {
                Text = subtitle,
                FontSize = 11.5,
                Foreground = MutedBrush,
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 2, 0, 0)
            });
        }
        return stack;
    }

    internal static void CloseWithResult(Window window, bool result)
    {
        try
        {
            window.DialogResult = result;
        }
        catch (InvalidOperationException)
        {
            window.Close();
        }
    }

    private static ControlTemplate BuildRoundedButtonTemplate(Brush hoverBackground, double cornerRadius = 6)
    {
        var template = new ControlTemplate(typeof(Button));
        var chrome = new FrameworkElementFactory(typeof(Border), "Chrome");
        chrome.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
        chrome.SetValue(Border.BorderBrushProperty, new TemplateBindingExtension(Control.BorderBrushProperty));
        chrome.SetValue(Border.BorderThicknessProperty, new TemplateBindingExtension(Control.BorderThicknessProperty));
        chrome.SetValue(Border.CornerRadiusProperty, new CornerRadius(cornerRadius));
        chrome.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Control.PaddingProperty));

        var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
        presenter.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
        presenter.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
        chrome.AppendChild(presenter);

        template.VisualTree = chrome;

        var hoverTrigger = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
        hoverTrigger.Setters.Add(new Setter(Border.BackgroundProperty, hoverBackground, "Chrome"));
        template.Triggers.Add(hoverTrigger);

        var pressedTrigger = new Trigger { Property = System.Windows.Controls.Primitives.ButtonBase.IsPressedProperty, Value = true };
        pressedTrigger.Setters.Add(new Setter(UIElement.OpacityProperty, 0.82, "Chrome"));
        template.Triggers.Add(pressedTrigger);

        var disabledTrigger = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
        disabledTrigger.Setters.Add(new Setter(UIElement.OpacityProperty, 0.42, "Chrome"));
        template.Triggers.Add(disabledTrigger);

        return template;
    }
}
