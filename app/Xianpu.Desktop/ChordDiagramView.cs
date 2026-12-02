using System.Collections.Concurrent;
using System.Globalization;
using System.Windows;
using System.Windows.Media;

namespace Xianpu.Desktop;

public sealed class ChordDiagramView : FrameworkElement
{
    public static readonly DependencyProperty ShapeProperty = DependencyProperty.Register(
        nameof(Shape), typeof(ChordShape), typeof(ChordDiagramView),
        new FrameworkPropertyMetadata(null, FrameworkPropertyMetadataOptions.AffectsRender));

    public ChordShape? Shape
    {
        get => (ChordShape?)GetValue(ShapeProperty);
        set => SetValue(ShapeProperty, value);
    }

    protected override void OnRender(DrawingContext drawingContext)
    {
        base.OnRender(drawingContext);
        if (Shape is null) return;
        var scale = Math.Min(1, Math.Min(ActualWidth / 96, ActualHeight / 120));
        ChordDiagramPainter.Draw(
            drawingContext,
            Shape,
            new Point((ActualWidth - 96 * scale) / 2, 0),
            scale,
            showCaption: true,
            pixelsPerDip: VisualTreeHelper.GetDpi(this).PixelsPerDip);
    }
}

public static class ChordDiagramPainter
{
    private static readonly Brush Ink = Freeze(new SolidColorBrush(Color.FromRgb(52, 63, 53)));
    private static readonly Brush Muted = Freeze(new SolidColorBrush(Color.FromRgb(108, 117, 106)));
    private static readonly Brush Grid = Freeze(new SolidColorBrush(Color.FromRgb(179, 186, 176)));
    private static readonly Brush Green = Freeze(new SolidColorBrush(Color.FromRgb(63, 99, 68)));
    private static readonly Brush White = Brushes.White;
    private static readonly Typeface Sans = new(new FontFamily("Microsoft YaHei"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal);
    private static readonly Typeface Bold = new(new FontFamily("Microsoft YaHei"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    private static readonly ConcurrentDictionary<int, (Pen Hairline, Pen Nut)> PenCache = new();

    private static (Pen Hairline, Pen Nut) GetCachedPens(double scale)
    {
        var key = (int)Math.Round(scale * 100);
        return PenCache.GetOrAdd(key, static k =>
        {
            var s = k / 100.0;
            var hairline = new Pen(Grid, Math.Max(0.85, 1.0 * s));
            hairline.Freeze();
            var nut = new Pen(Ink, 2.2 * s);
            nut.Freeze();
            return (hairline, nut);
        });
    }

    private static Brush Freeze(SolidColorBrush brush)
    {
        brush.Freeze();
        return brush;
    }

    public static void Draw(DrawingContext dc, ChordShape shape, Point origin, double scale, bool showCaption, double pixelsPerDip)
    {
        var dx = 11.8 * scale;
        var dy = 12.6 * scale;
        var x0 = origin.X + 28.0 * scale;
        var y0 = origin.Y + 31.0 * scale;
        var gridCenterX = x0 + 2.5 * dx;

        var nameSize = Math.Max(10.8, 13.2 * scale);
        var markSize = Math.Max(8.4, 9.8 * scale);
        var fingerSize = Math.Max(6.8, 7.6 * scale);
        var dotRadius = 4.45 * scale;

        DrawText(dc, shape.Name, gridCenterX, origin.Y, nameSize, Bold, Ink, pixelsPerDip, TextAlignment.Center);

        for (var i = 0; i < 6; i++)
        {
            var mark = shape.Frets[i] switch { null => "×", 0 => "○", _ => "" };
            if (mark.Length > 0)
                DrawText(dc, mark, new Point(x0 + i * dx, y0 - 6.2 * scale), markSize, Sans, Muted, pixelsPerDip);
        }

        var (hairline, nutPen) = GetCachedPens(scale);
        for (var i = 0; i < 6; i++) dc.DrawLine(hairline, new Point(x0 + i * dx, y0), new Point(x0 + i * dx, y0 + dy * 4));
        for (var i = 0; i <= 4; i++)
        {
            var isNut = i == 0 && shape.BaseFret == 1;
            dc.DrawLine(isNut ? nutPen : hairline, new Point(x0, y0 + i * dy), new Point(x0 + 5 * dx, y0 + i * dy));
        }

        var showFingers = shape.Fingers.Any(f => f > 0);
        if (shape.Barre is { } barre && barre.Fret >= shape.BaseFret && barre.Fret <= shape.BaseFret + 3)
        {
            var y = y0 + (barre.Fret - shape.BaseFret + .5) * dy;
            var rect = new Rect(x0 + barre.FromString * dx - dotRadius, y - dotRadius,
                (barre.EndString - barre.FromString) * dx + dotRadius * 2, dotRadius * 2);
            dc.DrawRoundedRectangle(Green, null, rect, dotRadius, dotRadius);
            if (showFingers)
                DrawText(dc, "1", new Point(rect.Left + dotRadius, y), fingerSize, Bold, White, pixelsPerDip);
        }

        for (var i = 0; i < 6; i++)
        {
            var fret = shape.Frets[i];
            if (fret is null or 0) continue;
            if (shape.Barre is { } b && i >= b.FromString && i <= b.EndString && fret.Value == b.Fret) continue;
            var relRow = fret.Value - shape.BaseFret;
            if (relRow < 0 || relRow > 3) continue;
            var center = new Point(x0 + i * dx, y0 + (relRow + .5) * dy);
            dc.DrawEllipse(Green, null, center, dotRadius, dotRadius);
            if (shape.Fingers[i] > 0)
                DrawText(dc, shape.Fingers[i].ToString(CultureInfo.InvariantCulture), center, fingerSize, Bold, White, pixelsPerDip);
        }

        if (shape.BaseFret > 1)
        {
            var fretLabelSize = Math.Max(10.5, 12.2 * scale);
            var fretText = CreateText($"{shape.BaseFret}品", fretLabelSize, Bold, Ink, pixelsPerDip);
            var rightEdge = x0 - (dotRadius + 2.6 * scale);
            var centerY = y0 + 0.5 * dy;
            dc.DrawText(fretText, new Point(rightEdge - fretText.Width, centerY - fretText.Height / 2));
        }
        if (showCaption && !string.IsNullOrWhiteSpace(shape.Label))
            DrawText(dc, shape.Label, gridCenterX, origin.Y + 95 * scale, Math.Max(8.5, 9.0 * scale), Sans, Muted, pixelsPerDip, TextAlignment.Center);
    }

    public static FormattedText CreateText(string text, double size, Typeface typeface, Brush brush, double pixelsPerDip) =>
        new(text ?? string.Empty, CultureInfo.GetCultureInfo("zh-CN"), FlowDirection.LeftToRight, typeface, size, brush, pixelsPerDip);

    private static void DrawText(DrawingContext dc, string text, double x, double y, double size, Typeface typeface, Brush brush, double pixelsPerDip, TextAlignment alignment = TextAlignment.Left)
    {
        var formatted = CreateText(text, size, typeface, brush, pixelsPerDip);
        formatted.TextAlignment = alignment;
        if (alignment == TextAlignment.Center) x -= formatted.Width / 2;
        dc.DrawText(formatted, new Point(x, y));
    }

    private static void DrawText(DrawingContext dc, string text, Point center, double size, Typeface typeface, Brush brush, double pixelsPerDip)
    {
        var formatted = CreateText(text, size, typeface, brush, pixelsPerDip);
        dc.DrawText(formatted, new Point(center.X - formatted.Width / 2, center.Y - formatted.Height / 2));
    }
}
