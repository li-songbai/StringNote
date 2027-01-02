# 弦笺 · StringNote

弦笺是一款本地吉他记谱与练琴工具。把歌词、和弦和六线谱排在同一张谱上，也能配上伴奏，圈住几小节慢慢练。

**当前公开版本：Windows 2.2.0 正式版 · Android 2.2.0 正式版 · macOS 2.2.0 Beta。**

[官网下载](https://li-songbai.github.io/StringNote/download.html) · [快速上手](https://li-songbai.github.io/StringNote/start.html) · [曲谱资源](https://li-songbai.github.io/StringNote/resources.html) · [GitHub 发行](https://github.com/li-songbai/StringNote/releases) · [Gitee 镜像](https://gitee.com/li-songbai/stringnote)

**2.2.0（Windows / Android / macOS Beta）**：全新上线「音色中心与实时调音台」及新一代纯 Rust 吉他演奏与双阶段零分配 DSP 引擎；内置 10 套场景化精品音色与 4 套原版预设，支持当前谱段小节循环实时调音与等响 A/B 对比，支持导入管理外挂 `.sf2` 音源、`.wav` 箱体/琴体 IR、`.nam` 神经网络音箱模型以及 `.xianpu-tone.json`/`.xianpu-tone.zip` 音色包分享，并打通全端音色联动与旧槽只读无损迁移。[查看新版发布说明](https://github.com/li-songbai/StringNote/releases/tag/v2.2.0)。

## 安装与升级

| 平台 | 支持范围 | 选哪个包 |
| --- | --- | --- |
| Windows | Windows 10 / 11，x64 | 日常安装用 `StringNote-Setup-<版本>-x64.exe`；免安装用便携 ZIP，完整解压后运行 `StringNote.exe` |
| Android | Android 8.0（API 26）及以上，ARM64 | `StringNote-Android-<版本>-arm64.apk`，手机、平板共用一个包，支持横竖屏 |
| macOS Beta | Apple 芯片（ARM64）或 Intel（x64） | 按芯片选 DMG；预览版，未获 Apple 公证 |

- **Windows 从 1.6.x 升级**：先备份曲库。已有旧版安装可先用应用内「检查更新」；需要手动沿用旧版安装通道时，使用发布页的 `StringNote-Install-<版本>.exe`（如该版提供）。首次打开 2.x，可在迁移提示中选择旧曲库，或在设置中手动选目录。迁移只读旧库，不覆盖旧目录。
- **Android 从早期测试 APK 升级**：调试签名与正式签名不同，不能覆盖安装。先在「设置 → 备份 → 导出整库备份」，确认 ZIP 已保存在应用外且能读取，再卸载测试版，安装正式版并恢复。后续同签名的正式 APK 可覆盖升级。
- **应用内更新**：Windows 正式版支持检查更新；Android 2.0.4 起在「设置 → 关于与更新」手动检查，2.0.3 或更早须先从官网覆盖安装；macOS 2.0.8 Beta 起可在「设置 → 关于与更新」手动检查并经浏览器下载，2.0.3 Beta 请先从官网手动覆盖。
- 设备各用本地曲库，**不会自动同步**。Windows 与 Android 可在同一可互访的局域网内互传曲谱或带伴奏的练琴包。没有 iOS/iPadOS 客户端。

[Windows 2.2.0 安装器](https://li-songbai.github.io/StringNote/download.html#windows)、[Android 2.2.0 APK](https://li-songbai.github.io/StringNote/download.html#android) 当前从 GitHub 下载（Gitee 镜像核验同步后再补回优先链接）；[macOS 2.2.0 Beta](https://li-songbai.github.io/StringNote/download.html#macos)（Apple 芯片 / Intel）与 Windows 便携 ZIP 从 GitHub 下载。

## 能做什么

- **写谱**：导入歌词、Guitar Pro、弦笺曲谱或分享口令；在谱面上标和弦、选把位、编辑六线谱、编排段落并整谱转调。和弦可以按名称、指法图、首现指法图或级数显示。
- **AI 辅助**：弦笺提供识谱与编排提示词。将提示词发给你选择的 AI，再把返回的 JSON 粘回弦笺，得到可编辑的曲谱。弦笺本身不替你调用模型。
- **练琴**：绑定伴奏、变速、同步谱面、按小节设 A–B 循环；可保存练习片段与速度目标。用 `.xianpu.zip` 练琴包把曲谱和伴奏一起带到另一台设备。
- **练功和乐理**：调音器、CAGED / 3NPS 指板、练功跟练、练耳、乐理课程和律动工坊。
- **分享和备份**：可编辑的单曲文件、隐形口令、曲谱名片卡，以及含伴奏的练琴包。写谱导出及两端差异见[功能与平台一览](docs/FEATURES.md)。

## 文档从这里找

完整导航见[项目文档索引](docs/README.md)。实测边界和未覆盖场景见[跨端功能验收](docs/FUNCTIONAL-ACCEPTANCE.md)。

| 我想了解 | 文档 |
| --- | --- |
| 安装、编辑曲谱、练琴、换机 | [使用文档（网页）](https://li-songbai.github.io/StringNote/manual.html) · [Markdown 原文](docs/USER_GUIDE.md) |
| Android 的触屏操作、权限和后台播放 | [Android 使用和验收](docs/FUNCTIONAL-ACCEPTANCE.md#android-使用与验收) |
| 源码目录、贡献约定、日常验证 | [AGENTS.md](AGENTS.md) · [工程规范](docs/ENGINEERING-STANDARDS.md) |
| 三端构建、签名和发布 | [发布手册](docs/RELEASING.md) |
| 官网流程和设备验收 | [官网验收清单](docs/WEBSITE.md#官网验收清单) |
| 尚未交付的多端计划 | [多端路线图](docs/ROADMAP.md#多端与跨设备) |
| 查阅 1.x 旧版资料 | [历史源码与文档](https://github.com/li-songbai/StringNote/tree/dotnet) |

## 开发快速开始

主线是 Rust + Tauri v2 + React。Windows 开发需要 Rust stable/MSVC、C++ 构建工具、Node.js 22、WebView2。Android 另需 JDK、SDK/NDK，详见[发布手册](docs/RELEASING.md)。

```powershell
# 仓库根目录：前端依赖、静态和单元检查
npm --prefix app/Xianpu.Tauri ci
npm --prefix app/Xianpu.Tauri test
npm --prefix app/Xianpu.Tauri run build
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace

# Windows 开发模式（使用独立测试曲库）
$env:XIANPU_TAURI_DATA_DIR = Join-Path $env:TEMP 'StringNote-Dev-Library'
npm --prefix app/Xianpu.Tauri run tauri -- dev
```

[许可证](LICENSE)：个人学习、练琴及非营利分享免费；商业使用须经作者书面授权。
