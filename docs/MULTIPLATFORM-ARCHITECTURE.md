# 弦笺当前多端架构

本页描述主线代码，不承诺某端已公开的安装包含有主线全部功能。各端公开版本见[功能与平台一览](FEATURES.md)，发布门槛见[发布手册](RELEASING.md)。

| 层 | 主线位置 | 职责 |
| --- | --- | --- |
| 曲谱领域 | [crates/score](../crates/score/) | 曲谱、音符与六线谱、和弦与乐理、格式编解码；不依赖具体平台 UI |
| 曲库与事务 | [crates/library](../crates/library/) | SQLite、编辑事务、乐谱及音频数据的访问与一致性 |
| 音频核心 | [crates/audio](../crates/audio/) | 播放、合成和计时；不把界面定时器当音频时钟 |
| Tauri 原生边界 | [src-tauri/src](../app/Xianpu.Tauri/src-tauri/src/) | IPC、文件、播放会话、曲库位置、更新与局域网；平台代码在 `platform/`，入口在 `lib.rs` |
| React 界面 | [src](../app/Xianpu.Tauri/src/) | 写谱、练琴、练功、指板和相关弹窗；前端能力入口为 [platform.tsx](../app/Xianpu.Tauri/src/platform.tsx) |
| 安装与发布 | [.github/workflows](../.github/workflows/) | Windows、Android、macOS 分流测试与构建，官网和应用更新的验收另行完成 |

## 平台边界

- **Windows x64**：托盘、文件打开、稳定更新与旧 .NET 只读迁移走原生桌面逻辑。安装和便携包分别测试；自动更新与官网下载不是同一通道。删除或操作其他曲目不得改变当前伴奏的归属。
- **Android ARM64**：正式 APK 最低 Android 8.0。通过系统选择器处理内容 URI；应用私有曲库不走桌面实例锁和目录迁移。小窗、横竖屏按可用空间与输入方式适配。后台伴奏服务与音频焦点由 Android 壳管理；相机、麦克风、前台局域网操作各自按需申请权限。
- **macOS 双架构 Beta**：共用核心与桌面界面，原生文件打开、⌘ 键、调音授权和对应 Apple/Intel 包须分别验收。主线有按架构读取的 Beta 更新模块，不表示已公开的 2.0.3 Beta 已内置这个入口。未签名或未公证的 QA 包不等于正式发行。
- **iOS / iPadOS**：没有公开客户端。不能把 Android 目录、权限、键盘、WebView 或后台音频行为当作 Apple 移动端既定方案。

Core 的数据格式、时轴、跨层接口及同 PR 验收要求见[核心设计与变更指南](CORE-DESIGN.md)。

## 共享约束

1. 乐谱和音频使用共享原生时间轴；加载回调要校验播放代次与曲谱归属。导入、切换、取消、后台和退出都不能让旧请求恢复播放或写错曲。
2. 正常保存和恢复以受控事务为边界。统一验证版本、路径、大小和伴奏完整性；备份与练琴包不是自动同步。桌面验收用 `XIANPU_TAURI_DATA_DIR` 隔离，不写日常曲库。
3. 局域网发现不是认证。连接码或双边确认绑定到加密连接，接收方同意后才收文件；曲库不自动合并。实现与设备验收见[局域网清单](STRINGNOTE-LAN-PRE-CI-CHECKLIST.md)。
4. 新能力优先通过能力开关暴露；只有具体平台确实需要的路径才分层。规范、测试与发布按[工程规范](ENGINEERING-STANDARDS.md)、[发布手册](RELEASING.md)执行。
