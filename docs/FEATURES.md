# 弦笺 2.x 功能与平台一览

面向当前公开版本：Windows 2.0.3、Android 2.0.4、macOS 2.0.3 Beta。各平台安装入口以[官网下载页](https://li-songbai.github.io/StringNote/download.html)为准。

| 功能 | Windows x64 | Android ARM64 |
| --- | --- | --- |
| 写谱与读谱 | 本地曲库、歌词和弦、六线谱、段落编排、移调、指法与排版 | 共用曲谱格式和核心谱面能力；窄屏用底部导航、折叠写谱工具与曲谱信息，入口不要求和 Windows 一样 |
| AI 辅助 | 识谱/编排提示词、粘贴 JSON 导入；AI 服务由使用者自行选择 | 同一曲谱格式；也可直接接收电脑整理好的曲谱 |
| 文件和口令 | 文件选择、支持的文件拖入、剪贴板、名片卡 | 系统文件选择、应用在前台时读剪贴板、名片卡；可从系统分享接收练琴包 |
| 上琴练曲 | 伴奏变速、联动谱面、节拍器、吉他示范、按小节 A–B、练习片段与速度目标 | 触屏选小节；伴奏可选后台续播，后台不使用麦克风 |
| 练功与指板 | 跟练、练耳、调音器、CAGED / 3NPS、乐理课与律动 | 手机/平板共用 APK，谱面和指板按窗口适配；需要识音时允许麦克风 |
| 备份与换机 | 整库 ZIP、本地快照、设置可选曲库目录、旧 .NET 只读迁移 | 整库 ZIP，应用私有目录；卸载前将 ZIP 导出到应用外 |
| 平台专属 | Windows 文件关联、托盘、应用内更新；桌面写谱导出 PNG、A4 PDF 和 MIDI | Android 系统选择器、练琴包分享、可选前台媒体服务；2.0.4 起可手动检查更新；安装仍由系统确认 |

- **局域网互传**：Windows 与 Android 可在同一可互访的 IPv4 网络前台互传曲谱或带伴奏的练琴包，传输须确认；不开云服务，不会自动同步曲库。跨频段、访客网隔离和 VPN 取决于网络是否允许设备互访。
- **macOS 2.0.3 Beta**：提供 Apple 芯片与 Intel 两个 DMG，桌面写谱、练琴与局部操作可试用；不把 Windows 托盘、旧 .NET 迁移或全量真机验收视为 Mac 已交付。未获 Apple 公证，当前从官网下载更新。
- **Android**：官方 APK 最低 Android 8.0（API 26），仅 ARM64。暂无 iOS/iPadOS 客户端或在线曲库。表格不意味着各端的入口、键位及设备表现完全一致。

操作步骤见[使用指南](USER_GUIDE.md)与[Android 专页](ANDROID-PRACTICE-MVP.md)。1.x 的完整 WPF 功能表可在 [dotnet 分支](https://github.com/li-songbai/StringNote/blob/dotnet/docs/FEATURES.md) 查阅。
