# AGENTS.md · 弦笺开发协作指南

本指南针对当前 Rust / Tauri v2 + React 主线。Windows 与 Android 自 2.0.0 起正式发布。旧的 .NET 10/WPF 实现在 [dotnet 分支](https://github.com/li-songbai/StringNote/tree/dotnet)，只作迁移与手感对照，不是当前构建入口。

## 工作边界

- 常驻分支采用 `release`（日常开发集成）+ `main`（正式发布与公开官网基线）：常规小功能与修复直接在 `release` 推进；大功能从 `release` 切出独立特性分支开发，完成后合回 `release`；**不直接提交到 `main`**，仅在发版（或紧急线上官网/渠道修复）时从 `release` 向 `main` 提 PR，检查通过合并后再打正式标签。开始改动前告知涉及范围；没有明确授权不要推送、合并、改标签或公开发布。
- 保持 `docs/` 常青精简：单次代码审查、单版本 QA 日志、单 PR 回归流水账一律写进 PR 描述或 Release 说明，不在 `docs/` 新增一次性 `.md` 文件。
- 不覆盖用户现有本地改动，不把 IDE 配置、曲库、伴奏、日志、生成文件、签名密钥或口令写入 Git。验收一律用隔离曲库或合成数据。
- 新增依赖前说明替代方案、许可证、体积和平台影响，经维护者确认后引入。保持权限按功能最小化，修权限不要直接放宽 CSP 或整个 Tauri capability。
- 说清楚证据边界：源码检查、CI、打包、模拟环境、真机验证是不同层级。不把某一机型或某个入口验收当成全端全功能通过。

## 源码索引

从[文档索引](docs/README.md)按用途进入；用户说明、维护规范、原生验收与路线图分别维护。

| 路径 | 职责 |
| --- | --- |
| `app/Xianpu.Tauri/src/` | React 前端，工作区、谱面渲染、导入导出、练琴与指板 |
| `app/Xianpu.Tauri/src/score.ts`、`tab.ts`、`chord-diagram.ts` | 谱面布局、六线谱及和弦指法图的共享绘制逻辑 |
| `app/Xianpu.Tauri/src/platform.tsx`、`src/platform/`（相对应用目录） | 平台能力、Android 生命周期、窗口尺寸和触控布局 |
| `app/Xianpu.Tauri/src-tauri/src/` | Rust/Tauri 命令、音频桥接、文件、曲库路径与迁移 |
| `app/Xianpu.Tauri/src-tauri/src/platform/` | 原生平台边界，Windows 外壳与 Android 插件分别实现 |
| `app/Xianpu.Tauri/src-tauri/gen/android/` | Gradle / Kotlin Android 外壳；区分受版本控制的模板与 Tauri 生成文件 |
| `crates/score/` · `crates/library/` · `crates/audio/` | 曲谱及乐理、SQLite 曲库和历史事务、合成与伴奏输出 |
| `assets/` · `docs/` · `.github/workflows/` | 共享资源、官网与文档、CI 和发布流程 |

## 设计、数据与平台

- UI 按[工程规范](docs/ENGINEERING-STANDARDS.md#35-谱面布局与乐手交互准则)维护。共用现有设计令牌与组件，保持主界面、二级弹窗、快捷键和乐手工作流一致。
- 谱面、PNG 和 A4 PDF 复用版式逻辑；选区、播放游标和编辑态不进入静态导出。歌词和弦的 `Position` / `BeforeChar`、复杂六线谱技法与旧格式兼容性需要回归。
- 伴奏、跟拍与吉他示范混音以共享音频时间为准；不要另建 UI 定时器代替输出时钟。测试预备拍首音、变速、定位、循环边界与后台音频焦点。
- 演进 SQLite 和 JSON 格式要保留旧库、旧口令及 `.xianpu.json` / `.xianpu.zip` 兼容；写入、修订、撤销及索引继续通过曲库事务。导入旧 .NET 曲库只读原文件。Windows 的测试曲库使用 `XIANPU_TAURI_DATA_DIR`；Android 固定使用应用私有目录，不走桌面实例锁或迁移路由。
- Windows 专属托盘、文件关联、旧库探测及更新保持在 Windows 能力边界；Android 文件选择使用系统提供器和内容流，不假设 `content://` 是路径。不申请整盘访问；麦克风和后台服务按用途申请。手机和平板一个 APK，根据窗口空间布局，不改 Windows 工作流。
- 文档中的资产、导入样本与截图避免含真实用户曲库、付款信息或开发者私密数据。整库恢复、卸载或覆盖数据前明确操作范围及外部备份。

- 涉及 Core 或依赖方契约时，按[核心设计指南](docs/CORE-DESIGN.md)同 PR 同步设计与回归；无行为影响则在 PR 注明依据，不机械改文档。

## 变更验收

- 前端：`npm --prefix app/Xianpu.Tauri test`，`npm --prefix app/Xianpu.Tauri run build`（含类型检查）。
- Rust：`cargo test --locked --workspace`，`cargo clippy --locked --workspace --all-targets -- -D warnings`。
- Windows：在实际应用中走查改动入口、窄窗口、键盘与二级弹窗；迁移/更新类变更用独立存储，不操作日常安装。PR 确认 Windows CI 与 Tauri/Rust CI（如该路径触发）通过。
- Android：涉及平台层时额外运行 [ARM64 CI](.github/workflows/android-core.yml)，核对前台、后台及宽窄窗口；发版另验正式签名 APK，不能用 debug APK 代替。验证最小权限、签名、覆盖升级、16 KiB 对齐及 release 模式冷启动。

## 发布与更新

- 改版本、官网下载或应用更新前先读[发布手册](docs/RELEASING.md)。校验标签、包内版本、签名、官网和当前版本文档；正式包、公开入口与更新通道分别验收，不以 CI 绿灯代替线上检查。
- 官网手动下载优先已核验的同版本 Gitee 附件，保留 GitHub 备用；未通过匿名下载及 SHA-256 校验时只展示 GitHub。镜像不改变应用内更新来源。
- 大功能、用户入口或支持平台变化时，PR 必须列出需要同步的官网页面、手册和截图，或写明不适用；按[发布手册的官网验收清单](docs/RELEASING.md#大功能变更与官网内容验收)更新。未公开版本不得写成已可用。
- 不为提速跳过签名、版本或发布验收；不随意替换已公开标签和安装包。

功能有用户可见变化时，更新 [README](README.md)、[功能与平台一览](docs/FEATURES.md) 或对应使用指南；构建和发布变化同步[发布手册](docs/RELEASING.md)。保留历史资料并标明时间与适用版本，不把旧截图或迁移清单写成现行说明。
