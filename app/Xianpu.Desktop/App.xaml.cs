using System.IO;
using System.Threading;
using System.Windows;
using System.Windows.Threading;

namespace Xianpu.Desktop;

/// <summary>
/// Interaction logic for App.xaml
/// </summary>
public partial class App : Application
{
    public static string? StartupFilePath { get; private set; }
    private Mutex? _singleInstanceMutex;

    protected override void OnStartup(StartupEventArgs e)
    {
        DispatcherUnhandledException += OnDispatcherUnhandledException;
        AppDomain.CurrentDomain.UnhandledException += OnDomainUnhandledException;
        TaskScheduler.UnobservedTaskException += OnUnobservedTaskException;

        // Guard against concurrent instances overwriting each other's SQLite library on exit
        var dataDirKey = Path.GetFullPath(
            Environment.GetEnvironmentVariable("XIANPU_DATA_DIR") is { Length: > 0 } envDir
                ? envDir
                : LibraryStore.DefaultDataDirectory)
            .ToLowerInvariant()
            .Replace('\\', '_')
            .Replace(':', '_');
        var mutexName = $"Local\\Xianpu.StringNote.{dataDirKey.GetHashCode():X8}";
        _singleInstanceMutex = new Mutex(initiallyOwned: true, name: mutexName, out var createdNew);
        if (!createdNew)
        {
            MessageBox.Show(
                "弦笺已在运行中，请切换回已打开的窗口（为保护本地曲库不被双开覆写，已阻止重复启动）。",
                "弦笺 · StringNote",
                MessageBoxButton.OK,
                MessageBoxImage.Information);
            _singleInstanceMutex.Dispose();
            _singleInstanceMutex = null;
            Shutdown();
            return;
        }

        if (e.Args.Length > 0 && !string.IsNullOrWhiteSpace(e.Args[0]) && File.Exists(e.Args[0]))
        {
            StartupFilePath = e.Args[0];
        }

        try
        {
            Wpf.Ui.Appearance.ApplicationThemeManager.Apply(Wpf.Ui.Appearance.ApplicationTheme.Light);
            Wpf.Ui.Appearance.ApplicationAccentColorManager.Apply(
                System.Windows.Media.Color.FromRgb(0x23, 0x6B, 0x46),
                Wpf.Ui.Appearance.ApplicationTheme.Light);
        }
        catch
        {
            // Never block app startup if system theme APIs are unavailable.
        }

        base.OnStartup(e);
    }

    protected override void OnExit(ExitEventArgs e)
    {
        try { _singleInstanceMutex?.ReleaseMutex(); } catch { }
        _singleInstanceMutex?.Dispose();
        _singleInstanceMutex = null;
        base.OnExit(e);
    }

    private static void OnDispatcherUnhandledException(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        LibraryStore.AppendCrashLog("DispatcherUnhandledException", e.Exception);
        MessageBox.Show(
            $"弦笺遇到未处理的异常：\n{e.Exception.Message}\n\n详细日志已记录到：\n{LibraryStore.CrashLogPath}",
            "弦笺运行错误",
            MessageBoxButton.OK,
            MessageBoxImage.Error);
        e.Handled = true;
    }

    private static void OnDomainUnhandledException(object sender, UnhandledExceptionEventArgs e)
    {
        if (e.ExceptionObject is Exception ex)
            LibraryStore.AppendCrashLog("AppDomain.UnhandledException", ex);
    }

    private static void OnUnobservedTaskException(object? sender, UnobservedTaskExceptionEventArgs e)
    {
        LibraryStore.AppendCrashLog("TaskScheduler.UnobservedTaskException", e.Exception);
        e.SetObserved();
    }
}
