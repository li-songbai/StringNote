using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Media;
using System.Windows.Shapes;

namespace Xianpu.Desktop;

/// <summary>
/// Unified 1.5px monochrome vector icon library (Lucide / SF-Symbols aesthetic) for StringNote's
/// Modern Light Acoustic Studio design system. Replaces flat Windows clipart emojis with crisp
/// resolution-independent vector paths that inherit parent Foreground color automatically.
/// </summary>
public static class AppIcons
{
    public const string EditPen = "M 11.5,2.5 L 13.5,4.5 L 5.2,12.8 L 2.5,13.5 L 3.2,10.8 Z M 9.8,4.2 L 11.8,6.2";
    public const string MusicNote = "M 6,12.5 A 2,2 0 1 1 6,8.5 A 2,2 0 1 1 6,12.5 Z M 8,10.5 L 8,3.2 L 13.5,2.2 L 13.5,9.5 M 11.5,11.5 A 2,2 0 1 1 11.5,7.5 A 2,2 0 1 1 11.5,11.5 Z";
    public const string Bolt = "M 9,1.8 L 3.5,8.8 L 7.8,8.8 L 7,14.2 L 12.5,7.2 L 8.2,7.2 Z";
    public const string Compass = "M 8,1.8 A 6.2,6.2 0 1 1 7.99,1.8 Z M 10.6,5.4 L 9.2,9.2 L 5.4,10.6 L 6.8,6.8 Z";
    public const string BookOpen = "M 2,3.5 C 4,3.5 6.5,4 8,5.2 C 9.5,4 12,3.5 14,3.5 L 14,12.5 C 12,12.5 9.5,13 8,14 C 6.5,13 4,12.5 2,12.5 Z M 8,5.2 L 8,14";
    public const string GridChord = "M 3,2.5 L 13,2.5 M 3,6 L 13,6 M 3,9.5 L 13,9.5 M 3,13 L 13,13 M 4.5,2.5 L 4.5,13 M 8,2.5 L 8,13 M 11.5,2.5 L 11.5,13";
    public const string Headphones = "M 2.5,10 L 2.5,8.5 A 5.5,5.5 0 0 1 13.5,8.5 L 13.5,10 M 2.5,9.5 L 4.5,9.5 L 4.5,13.2 L 2.5,13.2 Z M 11.5,9.5 L 13.5,9.5 L 13.5,13.2 L 11.5,13.2 Z";
    public const string Bookmark = "M 4,2.2 L 12,2.2 L 12,13.8 L 8,11 L 4,13.8 Z";
    public const string Sliders = "M 2.5,4.5 L 13.5,4.5 M 2.5,8 L 13.5,8 M 2.5,11.5 L 13.5,11.5 M 6,3 L 6,6 M 10.5,6.5 L 10.5,9.5 M 5,10 L 5,13";
    public const string PlayTriangle = "M 4.5,3 L 13,8 L 4.5,13 Z";
    public const string SyncLink = "M 3.2,8 A 4.8,4.8 0 0 1 11.5,4.8 M 11.5,2.5 L 11.5,5 L 9,5 M 12.8,8 A 4.8,4.8 0 0 1 4.5,11.2 M 4.5,13.5 L 4.5,11 L 7,11";
    public const string ChevronUp = "M 3.5,10 L 8,5.5 L 12.5,10";
    public const string ChevronDown = "M 3.5,6 L 8,10.5 L 12.5,6";
    public const string VolumeOn = "M 2.5,6.2 L 5.5,6.2 L 9,3.2 L 9,12.8 L 5.5,9.8 L 2.5,9.8 Z M 11.3,5.5 A 3.5,3.5 0 0 1 11.3,10.5 M 13,3.8 A 5.8,5.8 0 0 1 13,12.2";
    public const string VolumeOff = "M 2.5,6.2 L 5.5,6.2 L 9,3.2 L 9,12.8 L 5.5,9.8 L 2.5,9.8 Z M 11.2,6.2 L 14.2,9.8 M 14.2,6.2 L 11.2,9.8";
    public const string Sparkle = "M 8,1.8 L 9.4,6.6 L 14.2,8 L 9.4,9.4 L 8,14.2 L 6.6,9.4 L 1.8,8 L 6.6,6.6 Z";
    public const string Target = "M 8,2 A 6,6 0 1 1 7.99,2 Z M 8,5 A 3,3 0 1 1 7.99,5 Z M 8,7.4 A 0.6,0.6 0 1 1 7.99,7.4 Z";
    public const string Check = "M 3.2,8.5 L 6.5,11.8 L 13,4.8";
    public const string RhythmBars = "M 3,11.5 L 3,7.5 M 6.3,11.5 L 6.3,3.5 M 9.7,11.5 L 9.7,5.8 M 13,11.5 L 13,2.5";
    public const string EarWave = "M 3,8.5 C 3,5 5.2,2.8 8.2,2.8 C 11,2.8 12.8,4.6 12.8,7.2 C 12.8,9.2 11.4,10.2 10.2,11.4 C 9.4,12.2 9,13.2 7.4,13.2 C 5.8,13.2 5,12.1 5,11 M 6.2,8 C 6.2,6.3 7.2,5.4 8.4,5.4 C 9.5,5.4 10.2,6.2 10.2,7.3 C 10.2,8.3 9.4,8.9 8.6,9.5";
    public const string Flame = "M 8.2,2 C 10.8,4.8 12.5,7.2 12.5,9.6 A 4.5,4.5 0 1 1 3.5,9.6 C 3.5,7.7 4.4,6 5.6,4.8 C 5.6,6.4 6.6,7.1 7.2,6.6 C 6.8,5 7.4,3.4 8.2,2 Z";
    public const string Clock = "M 8,2 A 6,6 0 1 1 7.99,2 Z M 8,4.5 L 8,8 L 10.6,9.5";
    public const string SettingsGear = "M 8,5.8 A 2.2,2.2 0 1 1 7.99,5.8 Z M 8,2 L 8,3.6 M 8,12.4 L 8,14 M 2,8 L 3.6,8 M 12.4,8 L 14,8 M 3.8,3.8 L 4.9,4.9 M 11.1,11.1 L 12.2,12.2 M 12.2,3.8 L 11.1,4.9 M 4.9,11.1 L 3.8,12.2";
    public const string Refresh = "M 13,8 A 5,5 0 1 1 11.5,4.4 M 12,2.2 L 12,5 L 9.2,5";

    public static Path Icon(string pathData, double size = 13.5, double strokeThickness = 1.45, bool filled = false, Brush? brush = null)
    {
        var path = new Path
        {
            Data = Geometry.Parse(pathData),
            Width = size,
            Height = size,
            Stretch = Stretch.Uniform,
            StrokeThickness = filled ? 0 : strokeThickness,
            StrokeStartLineCap = PenLineCap.Round,
            StrokeEndLineCap = PenLineCap.Round,
            StrokeLineJoin = PenLineJoin.Round,
            SnapsToDevicePixels = false,
            VerticalAlignment = VerticalAlignment.Center
        };
        if (brush is not null)
        {
            if (filled) path.Fill = brush;
            else path.Stroke = brush;
        }
        else
        {
            var binding = new Binding("Foreground")
            {
                RelativeSource = new RelativeSource(RelativeSourceMode.FindAncestor, typeof(Control), 1)
            };
            path.SetBinding(filled ? Shape.FillProperty : Shape.StrokeProperty, binding);
        }
        return path;
    }

    public static StackPanel IconLabel(string pathData, string text, double iconSize = 13, bool filled = false, double gap = 6, Brush? iconBrush = null)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        var ic = Icon(pathData, iconSize, filled: filled, brush: iconBrush);
        ic.Margin = new Thickness(0, 0, gap, 0);
        sp.Children.Add(ic);
        sp.Children.Add(new TextBlock { Text = text, VerticalAlignment = VerticalAlignment.Center });
        return sp;
    }
}
