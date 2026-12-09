using System.Windows;
using System.Windows.Input;

namespace Xianpu.Desktop;

public sealed partial class ScoreSurface
{
    private string? _practiceLoopSectionId;
    private readonly List<(int BarIndex, Rect Bounds)> _practiceBarBounds = [];
    private (int First, int Last)? _practiceLoopSelection;
    private int? _practiceDragOrigin;
    private int _practiceDragEnd;

    internal event Action<int, int>? PracticeLoopRequested;
    internal event Action? PracticeLoopClearRequested;

    internal void SetPracticeLoopSelection(string? sectionId, (int First, int Last)? selection)
    {
        if (_practiceLoopSectionId == sectionId && _practiceLoopSelection == selection)
            return;

        if (_practiceLoopSectionId != sectionId)
        {
            CancelPracticeLoopDrag();
            _practiceBarBounds.Clear();
        }
        _practiceLoopSectionId = sectionId;
        _practiceLoopSelection = selection;
        InvalidateVisual();
    }

    private (int First, int Last)? DisplayedPracticeLoop =>
        _practiceDragOrigin is int origin
            ? (Math.Min(origin, _practiceDragEnd), Math.Max(origin, _practiceDragEnd))
            : _practiceLoopSelection;

    private int? FindPracticeBar(Point point)
    {
        foreach (var (index, bounds) in _practiceBarBounds)
            if (bounds.Contains(point))
                return index;
        return null;
    }

    private bool BeginPracticeLoopDrag(Point point)
    {
        if (FindPracticeBar(point) is not int bar || !CaptureMouse())
            return false;
        _practiceDragOrigin = bar;
        _practiceDragEnd = bar;
        Cursor = Cursors.Cross;
        InvalidateVisual();
        return true;
    }

    private void MovePracticeLoopDrag(Point point)
    {
        if (FindPracticeBar(point) is int bar && bar != _practiceDragEnd)
        {
            _practiceDragEnd = bar;
            InvalidateVisual();
        }
    }

    private void CancelPracticeLoopDrag()
    {
        if (_practiceDragOrigin is null)
            return;
        _practiceDragOrigin = null;
        if (IsMouseCaptured)
            ReleaseMouseCapture();
        InvalidateVisual();
    }

    protected override void OnLostMouseCapture(MouseEventArgs e)
    {
        base.OnLostMouseCapture(e);
        CancelPracticeLoopDrag();
    }
}
