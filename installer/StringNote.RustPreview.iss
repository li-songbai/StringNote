#ifndef PreviewVersion
  #error "Supply /DPreviewVersion=0.1.0"
#endif
#ifndef PreviewExe
  #error "Supply /DPreviewExe=absolute path to the standalone native preview"
#endif

[Setup]
AppId={{BA0F27C5-4252-4F62-AF53-7224E8BC5561}
AppName=弦笺 Rust 预览版
AppVersion={#PreviewVersion}
DefaultDirName={localappdata}\Programs\StringNote Rust Preview
DefaultGroupName=弦笺 Rust 预览版
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=StringNote-Rust-Preview-{#PreviewVersion}-Setup
SetupIconFile=..\app\Xianpu.Desktop\Assets\StringNote.ico
Compression=lzma
SolidCompression=yes
CloseApplicationsFilter=StringNote.RustPreview.exe
RestartApplications=no
ChangesAssociations=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "previewassociations"; Description: "注册预览版专用曲谱 (.xianpu) 和练琴包 (.xianpupack)"; Flags: unchecked

[Files]
Source: "{#PreviewExe}"; DestDir: "{app}"; DestName: "StringNote.RustPreview.exe"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\弦笺 Rust 预览版"; Filename: "{app}\StringNote.RustPreview.exe"

[Registry]
Root: HKCU; Subkey: "Software\Classes\.xianpu\OpenWithProgids"; ValueType: string; ValueName: "StringNote.RustPreview.Score"; ValueData: ""; Flags: uninsdeletevalue; Tasks: previewassociations
Root: HKCU; Subkey: "Software\Classes\.xianpupack\OpenWithProgids"; ValueType: string; ValueName: "StringNote.RustPreview.PracticePack"; ValueData: ""; Flags: uninsdeletevalue; Tasks: previewassociations
Root: HKCU; Subkey: "Software\Classes\StringNote.RustPreview.Score"; ValueType: string; ValueName: ""; ValueData: "弦笺预览曲谱"; Flags: uninsdeletekey; Tasks: previewassociations
Root: HKCU; Subkey: "Software\Classes\StringNote.RustPreview.PracticePack"; ValueType: string; ValueName: ""; ValueData: "弦笺预览练琴包"; Flags: uninsdeletekey; Tasks: previewassociations
Root: HKCU; Subkey: "Software\Classes\StringNote.RustPreview.Score\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\StringNote.RustPreview.exe,0"; Tasks: previewassociations
Root: HKCU; Subkey: "Software\Classes\StringNote.RustPreview.PracticePack\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\StringNote.RustPreview.exe,0"; Tasks: previewassociations
Root: HKCU; Subkey: "Software\Classes\StringNote.RustPreview.Score\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\StringNote.RustPreview.exe"" ""%1"""; Tasks: previewassociations
Root: HKCU; Subkey: "Software\Classes\StringNote.RustPreview.PracticePack\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\StringNote.RustPreview.exe"" ""%1"""; Tasks: previewassociations
