namespace Xianpu.Desktop;

internal static class AppEntryPoint
{
    [STAThread]
    private static void Main()
    {
        Velopack.VelopackApp.Build().SetAutoApplyOnStartup(false).Run();
        var application = new App();
        application.InitializeComponent();
        application.Run();
    }
}
