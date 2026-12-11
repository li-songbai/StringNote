# 弦笺 Rust / Tauri 迁移交接

截至 2026-12-11，功能预览位于 `codex/tauri-spike`，源码基线为 `22e5bba`。当前优先推进功能迁移，界面仍是预览布局。

## 换机启动

在已安装 Node.js、Rust Windows MSVC 工具链、Visual Studio C++ 构建工具和 WebView2 的 Windows 电脑上，从仓库根目录运行：

```powershell
git fetch origin
git switch --track origin/codex/tauri-spike
Set-Location app/Xianpu.Tauri
npm.cmd ci
npm.cmd run tauri dev
```

如果本地已有同名分支，使用 `git switch codex/tauri-spike` 后执行 `git pull --ff-only`。需要带走测试曲谱和伴奏时，可单独用应用内的整库 ZIP 导出和恢复。

## 已接通

- SQLite 曲库、关键词和分类筛选、收藏、持久化撤销与重做、旧版 SQLite 备份导入和新格式整库 ZIP 备份与恢复。
- LRC / TXT 导入、叠行歌词、段落换序、和弦编辑及移调、六线谱编辑、曲谱 JSON 和练琴包导入导出、PNG 与 A4 PDF 导出。
- 伴奏变速、跳转、A–B 循环及练琴参数保存。六线谱试听支持反复和一二房，可选钢弦、尼龙与电吉他清音。

## 已验证与待迁移

- Windows MSVC 下 `cargo test --locked --workspace` 通过 42 项测试，`npm.cmd run build` 通过。
- Windows 原生保存与恢复弹窗、设备音色、Android 和 iOS 实机验收仍待补做。
- 待迁移的主要功能包括长音频流式处理、硬件时钟同步、六线谱演奏效果、节拍器、调音器、Guitar Pro 导入、AI 识谱及乐理练习工作区。旧版工作台的布局与交互仍待对齐。
