# 弦笺 2.x 发布手册

本页区分测试构建、正式签名安装包和 GitHub 正式发布。Windows 与 Android 安装包出自同一个已合并、已验证的源码版本。

## 一、合并前

1. 在功能或发布分支同步 `app/Xianpu.Tauri/src-tauri/Cargo.toml`、`tauri.conf.json` 和根目录 `Cargo.lock` 中的应用版本。Android 覆盖升级要求签名一致，且发布用 `bundle.android.versionCode` 单调递增。若曾发过同版本候选包，检查正式包的构建号不比候选包低。
2. PR 执行前端测试与生产构建、Rust 测试与 Clippy；触及移动端时运行 [Android ARM64 verification](../.github/workflows/android-core.yml)。分别记录源码、CI、实际产包和真机验收结果。
3. 合并后确认发布标签的最终提交与待发安装包一致，避免快捷推送所有本地标签。正式发行的标签和资产不要事后替换；若未公开草稿需要重打标签，先确认旧草稿、旧流水线与旧资产不会混入。

## 二、Windows x64

[Release StringNote](../.github/workflows/release.yml) 可由 `v*` 标签触发，也可在 GitHub Actions 手动选已确认的版本标签运行。版本号含预发布后缀时应标成预发布，不应成为稳定版更新入口。

- Windows NSIS 主资产：`StringNote-Setup-<版本>-x64.exe`；便携版：`StringNote-Portable-win-x64-<版本>.zip`。
- Tauri 更新用安装包、对应 `.sig` 和 `latest.json`。核对 manifest 中的版本、Windows x64 下载链接和签名。更新签名不是 Windows Authenticode 签名，不应混称。
- 2.0.x 过渡发布可按工作流生成旧 .NET Velopack 桥接资产。稳定版使用 `releases.win.json`，桥接安装程序为 `StringNote-Install-<版本>.exe`（生成时）。不要把它与新安装使用的 NSIS EXE 混为一谈。
- Windows 本机打包：`npm --prefix app/Xianpu.Tauri run tauri -- build --bundles nsis`。没有正式更新签名时，仅做隔离验收，不将其作为对外更新包。

## 三、Android ARM64

Android 工程已在仓库中。使用合适的 JDK、SDK/NDK 与 Rust `aarch64-linux-android` target；以 [Gradle 配置](../app/Xianpu.Tauri/src-tauri/gen/android/app/build.gradle.kts)与 [Android CI](../.github/workflows/android-core.yml) 为准。目前最低 API 26，编译及目标 API 37，CI 的 NDK 为 r27c。

```powershell
# 仓库根目录，工具链就绪后：
npm --prefix app/Xianpu.Tauri ci
rustup target add aarch64-linux-android
npm --prefix app/Xianpu.Tauri run tauri -- android build --apk --target aarch64 --ci
```

- 查构建日志确认实际 APK 输出路径。未配置签名的 release 包不能直接发布。使用维护者保管的正式 Android 签名，先做 ZIP 对齐，再签名；证书私钥、密码及临时签名材料不得写进源码、日志、GitHub 资产或聊天。
- 生成 `StringNote-Android-<版本>-arm64.apk`，附同名 `.sha256`。用 `apksigner verify --verbose --print-certs` 对证书指纹，用 `zipalign -c -P 16 4` 检查 APK，并用 NDK `llvm-readelf -lW` 检查本机库各 LOAD 段的 16 KiB 对齐。
- 干净构建时确认同一次 Tauri 工具链生成了 `TauriActivity.kt` **以及** `app/proguard-tauri.pro`。若复用 Cargo 缓存后目录缺件，重新生成完整桥接并复核。仅有 Kotlin 源文件但缺 R8 保留规则，会让 release 包编译、安装都成功，却在启动时找不到 JNI 需要的 `getPluginManager()`。
- 用最终签名包在真机验证冷启动、关于页版本、同签名覆盖升级、口令/文件导入；要宣称后台续播、音频焦点与具体设备兼容已通过，须分别测试。Android ARM64 CI 是原生编译链接与 16 KiB 检查，不生成正式签名 APK。
- 调试签名与正式签名不能互相覆盖。提示持有测试版的用户先导出整库 ZIP 到应用外并确认可读，再卸载安装正式版。

## 四、一起发布与复核

2.0.0 的 Windows 工作流先生成 GitHub 草稿，Android 由维护者签名后手动附到同一份草稿。当前工作流对后续版本不一定自动留草稿：双端同发前先确认草稿模式，勿任由 Windows 工件提前开公。发布前核对：

- 草稿标签、Windows 下载与更新资产、安卓 APK 与 SHA-256、两端适用范围、测试版迁移提醒都正确。
- 公开后匿名访问 [最新正式版](https://github.com/li-songbai/StringNote/releases/latest)，检查两个真实安装包和 Windows 更新文件可见，再核对官网按钮。仅有公开的 Git 标签或源码压缩包不等于已发布，旧版检查更新不会发现草稿。
- Windows 更新入口核对资产可用以内测或隔离安装验证，不在维护者日常安装上直接运行覆盖升级。

## 本地构建空间

先用 `cargo metadata --offline --format-version 1 --no-deps` 查看实际 `target_directory`。可以把 Windows 与 Android 的 `CARGO_TARGET_DIR` 分开，放在有余量的磁盘。只有确认目标目录、没有活动构建并已保留所需安装包后，清理可重建的旧 debug 或历史打包目录。不要把 SDK、NDK、Cargo 下载缓存、曲库或签名当作临时编译文件清掉。

## macOS 候选包（尚未公开发布）

- macOS 独立配置以 macOS 13 为候选最低版本；在 macOS 主机从应用目录运行 `npm ci` 和 `npm run tauri -- build --target aarch64-apple-darwin --bundles app,dmg -- --locked`。Intel 环境对应 `x86_64-apple-darwin`。不复用 Windows 更新清单和托盘；访达只关联专用的 .xianpu / .xianpupack，旧复合后缀仍可从应用内导入，不接管系统 JSON/ZIP。
- [macOS CI](../.github/workflows/macos-ci.yml) 在两种架构上运行 Rust 及前端检查、检查包内麦克风说明与 Mach-O 架构，并用临时曲库验证候选程序启动。Actions 里的 QA DMG **不是公开安装包**，不替代签名、Apple 公证或实际 Mac 验收。
- 官网外部分发前按 [Tauri macOS 签名与公证](https://v2.tauri.app/distribute/sign/macos/) 使用 Developer ID Application 证书和 Apple 公证。签名材料使用受控密钥，不进 Git、不发到聊天。检查最终安装包的签名、Gatekeeper 评估和公证票据；以下载到干净 Mac 的原样 DMG 做双击安装，不要求用户关闭 Gatekeeper。
- 实机逐项确认：首次启动、关闭后重开、Dock 唤回最小化窗口、访达打开展示确认、⌘O 选谱或练琴包、练琴全屏与退出、谱面保存和恢复、Finder 打开曲库、吉他示范与伴奏循环、首次授权和拒绝麦克风后的调音器行为。桌面应用包能启动不代表麦克风和播放通过；完成前不把 macOS 状态改成正式发布。

正式候选包可在 Mac 上运行 `bash scripts/verify-macos-release.sh /path/StringNote.dmg arm64`（Intel 改为 `x86_64`）。它验原样 DMG、公证票据、包内架构、Developer ID、Hardened Runtime 和录音权限，不代替真实调音或快进、变速、循环的体验验收。
