# 弦笺路线图

> 维护基线为 `release` 工作区。已实现表示代码已落地，公开版本以[官网下载页](https://li-songbai.github.io/StringNote/download.html)和[功能与平台一览](FEATURES.md)为准。优先级表示建议顺序，不承诺发布日期。

**当前优先事项**　[数据恢复与音频专项](#数据恢复与音频专项)中的 R6 至 R10 已完成本地一级验收（含隔离库故障注入、恢复提交与附属刷新拆分、恢复前草稿保护与并发隔离、Android 音频中断全链路贯通及 11 组生产构建 Chrome 浏览器回归）；R9 二级专项（远端 Android ARM64 CI 与真机音频焦点/耳机插拔实测）保留待验。按[三级验收](#每批如何验收)判断完成状态，**日常优化通过适用检查即可关闭，无需等待实机或正式包。**

## 编辑可靠性与架构改进计划

**架构走查 R1 至 R10 一级任务已修复并通过自动化、生产构建浏览器回归与 Rust 工作区复验（R9 二级 Android ARM64 CI / 真机实测待验）。** 下表按开发任务跟踪，涉及原生能力的专项结果和正式发版结果分别记录。修复证据见[架构走查记录](#架构走查记录)。

| 顺序 | 状态 | 工作范围 | 验证重点（按变更范围选取） |
| --- | --- | --- | --- |
| P0-1 | 已修复 R1、R2、R4 | [切曲与会话](#p0-1-切曲与会话) | 界面、曲库修订和原生播放对象一致，恢复失败不误删有效的最近使用记录 |
| P0-2 | 已落地 | [导入、导出与伴奏绑定](#p0-2-导入导出与伴奏绑定) | 各入口采用相同的草稿保护和目标校验，失败可恢复 |
| P0-3 | 已修复 R6、R7（一级闭环） | [曲库与恢复](#p0-3-曲库与恢复) | 损坏数据不替换原库，提交后附属刷新失败不保留旧会话 |
| P1-1 | R9 一级贯通，待 Android CI 与真机专项 | [音频协调](#p1-1-音频协调) | 旧请求不能影响新播放，内存音频和真实输出分别验收 |
| P1-2 | 已修复 R8（一级闭环） | [工作区与并发](#p1-2-工作区与并发) | 未保存草稿受保护，冲突写入可追踪、有反馈 |
| P1-3 | 已补契约与 R5，待跨端复验 | [IPC 契约](#p1-3-ipc-契约) | 新旧数据往返一致，命令参数变化可被测试发现，错误文案变化不影响最近记录 |
| P1-4 | 已有基准，待设备对照 | [性能与资源加载](#p1-4-性能与资源加载) | 先定位瓶颈，再用同一批样本对照性能和输出 |
| P1-5 | 已迁移，待入口回归 | [前端功能域](#p1-5-前端按功能域迁移) | 每个工作区通过公开入口协作，共享能力可单独测试 |
| P1-6 | 已拆分，待资源回归 | [音频内部职责](#p1-6-音频内部职责) | 按 P1-1 的共存规则逐项迁移，资源有明确释放方 |
| P1-7 | 已拆分，待并发复验 | [Rust 命令与曲库](#p1-7-rust-命令与曲库职责) | 复用业务流程，保留事务、权限及平台边界 |
| P2-1 | 已补样本，待往返复验 | [领域模型与格式兼容](#p2-1-领域模型与格式兼容) | 有独立演进需求再拆模型，旧格式往返与恢复验证通过 |
| P2-2 | 已修复 R3、R10（一级闭环） | [自动化架构检查](#p2-2-自动化架构检查与测试体系) | 能识别新增违规，恢复链路出现故障时可定位失败阶段 |

### 已实现与验证边界

| 已实现 | 已有证据 | 后续回归场景（按需选取） |
| --- | --- | --- |
| [编辑队列](../app/Xianpu.Tauri/src/command-queue.ts)按序执行，过载有提示 | 连续七次编辑、队列满、失败后继续的自动化测试 | 慢盘或大谱下连续移动和弦、撤销、切曲，重开核对实际内容 |
| [曲谱会话](../app/Xianpu.Tauri/src/services/score-session.ts)统一更新曲谱、伴奏与撤销标签；[编辑服务](../app/Xianpu.Tauri/src/services/score-edits.ts)独立调度 | [合成会话测试](../app/Xianpu.Tauri/tests/score-session.ts)覆盖 A → B → A、旧回包和过期伴奏设置；React Hook 已接模拟 IPC 走查 | 最新服务改造后重跑 Windows 实际编辑、伴奏保存、分类与删除流程 |
| [切曲激活服务](../app/Xianpu.Tauri/src/services/score-activation.ts)与原生单调 `activation_seq` / `active_playback_score` 统一所有切曲、恢复、删除回退与导入激活入口 | [前端竞态测试](../app/Xianpu.Tauri/tests/score-activation.ts)与 [Rust 原生归属测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)覆盖延迟 A/B 乱序、A → B → A、启动恢复竞态外部打开、草稿失败/取消、已入库未激活、原生切换后核对、删当前曲回退与后台删/改/补绑不抢占 | Windows 可见窗口实测伴奏播放期间收藏/改名/导出 B 与慢盘连续切曲，以及 Android 真机外部导入/切曲 |
| [导入](../app/Xianpu.Tauri/src/services/score-import.ts)、[导出](../app/Xianpu.Tauri/src/services/score-export.ts)、[伴奏绑定](../app/Xianpu.Tauri/src/services/backing-binding.ts)与[错误分类](../app/Xianpu.Tauri/src/services/io-errors.ts)统一预检、确认单飞、冻结目标、三段目标检查与重绑缓存清理 | [P0-2 自动化测试](../app/Xianpu.Tauri/tests/score-io-p02.ts)与 [Rust 重绑/导出归属测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)覆盖重复点击单次写入、保存弹窗期间切曲、五种格式及静态无编辑态校验、三段目标校验、坏音频拒收、重复绑定去重与 6 类错误防重弹 | Windows / Android 真实文件选择器与保存对话框中实测大文件导入、PDF/PNG/MIDI 成品核对及换伴奏后实际播放 |
| BPM 自动联动纳入[历史事务](../crates/library/src/history.rs) | 隔离库覆盖重开、撤销重做、手动校准、重绑、历史分叉和无联动记录的旧库 | 实际播放核对节拍、游标、循环点和手动偏移 |
| [谱面布局](../app/Xianpu.Tauri/src/hooks/use-score-layout.ts)复用歌词前缀宽度，谱头按字段判断变化 | 合成谱在 Chrome Canvas 的 A4、360px、760px 下对照分页、歌词和和弦位置 | Windows 不同 DPI、Android 字体、PNG 和矢量 PDF 对照 |
| [六线谱试听](../app/Xianpu.Tauri/src/hooks/use-compose-preview.ts)按播放编号控制，段落预览只锁当前面板 | Rust 内存音频、Android 生命周期模拟；此前 Windows 隐藏开发窗口验证过部分 IPC 和快捷键弹窗 | 最新构建的可见窗口交互、扬声器与耳机、Android 正式签名包及真机焦点 |

## 应用架构演进

### 目标分层与依赖方向

目前只有曲谱会话、编辑调度和部分 IPC 完成了分层。以下是后续迁移目标，目录名称沿用[工程规范](ENGINEERING-STANDARDS.md)，未建模块按实际需要引入。

| 层次 | 负责什么 | 依赖限制 |
| --- | --- | --- |
| 应用外壳 | 组装工作区、导航、窗口生命周期、注册服务与平台适配器 | 不拼装曲谱回包，不自行实现保存和切曲规则 |
| 功能模块 | 组织页面、交互、局部草稿和可视反馈；Hook 负责订阅与清理 | 通过公开入口协作，不直接写其他模块的内部状态 |
| 应用服务 | 协调打开、编辑、导入、导出、播放等用例，处理顺序、取消和失败 | 依赖明确的输入输出与注入的函数；可脱离 React、DOM 和 Tauri 测试 |
| 前端适配器 | `api/` 封装命令和事件，`platform/` 封装文件选择、窗口和系统能力 | 不反向引用工作区组件，不保存第二份当前曲谱 |
| Rust 命令层 | 校验外部输入、转换请求、调用核心与设备能力、映射用户可读错误 | 不把窗口句柄、系统路径约定或 Tauri 状态传入共享核心 |
| 共享核心 | `score` 管领域规则，`library` 管事务与持久化，`audio` 管合成和输出 | 平台外壳通过明确接口调用核心，核心不依赖桌面或移动端外壳 |

### 状态归属与更新规则

| 状态 | 权威来源 | 还需收口的入口 |
| --- | --- | --- |
| 已保存曲谱、修订、历史、搜索索引 | Rust 曲库事务 | 批量分类、旧库迁移、导入后刷新；修订冲突不得用最新版本号直接重放旧意图 |
| 当前工作曲谱及撤销提示 | 前端曲谱会话；可撤销范围以 Rust 历史为准 | 启动恢复、外部打开、曲单导航、删除回退和导入激活已统一收口至[激活服务](../app/Xianpu.Tauri/src/services/score-activation.ts)。没有可靠操作描述时显示通用提示 |
| 未提交的歌词、编排、伴奏设置 | 对应编辑面板 | 切曲前已统一处理原位歌词保存与段落编排放弃确认；伴奏设置草稿、关窗与更新前保护待在 P0-2 / P1-2 继续核对 |
| 播放位置、暂停、循环与设备归属 | 原生输出时钟和播放会话 | 谱面、编辑器、托盘及后台事件共享同一播放身份；界面插值仅用于显示 |
| 缩放、布局、主题和设备偏好 | 明确区分当前窗口、单曲和全局偏好 | 盘点散落的本地存储键，保留旧值读取与默认值回退，避免修改偏好产生曲谱历史 |

**迁移顺序**：先补入口级回归，再提取用例和适配器，逐个替换调用方。新旧路径对照只比较读取、预览或模拟结果，写库与播放始终只执行一次。全部调用方迁移并验证后再移除旧入口。

### P0-1 切曲与会话

从 [App 启动恢复](../app/Xianpu.Tauri/src/app.tsx)、[曲库操作](../app/Xianpu.Tauri/src/hooks/use-library-admin.ts) 和 [Rust 打开命令](../app/Xianpu.Tauri/src-tauri/src/commands/library.rs) 开始。区分“读取某首曲目的信息”和“将它设为当前曲目”。

- [x] **先补竞态用例。** 已在[前端激活测试](../app/Xianpu.Tauri/tests/score-activation.ts)与 [Rust 播放归属测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)覆盖延迟 A/B 乱序、A → B → A、启动恢复与外部打开竞态、删除当前曲自动回退与后台删 B 不打断 A，断言最终曲目、修订、播放归属和最近使用列表。
- [x] **统一激活顺序。** 切曲前统一检查原位歌词保存与段落编排未应用草稿；前端按单调 `activationSeq` 协调，Rust `BackingState` 通过 `activation_seq`、已删曲目防重激活与 `refresh_if_score` 阻止过期请求或旧伴奏刷新替换当前音轨；仅在激活确认后更新会话、页码、选段、撤销标签和最近使用记录。
- [x] **逐个迁移入口。** 已迁移曲库点选、启动恢复、上下首、排练曲单、命令面板、新建/复制、删除回退、整库/快照恢复、系统文件关联、剪贴板/文件/GP/AI/分享/Android 导入及伴奏刷新，清理了旧的散落 `open_library_score` 与直接写会话入口。
- [x] **分清失败发生在哪一步。** 草稿保存失败或用户取消时保留原曲不发原生请求；已入库但被新切曲抢先时返回 `activated: false`，刷新曲库并提示无需重复导入；原生已切换而前端未接收时调用 `active_playback_score` 重新核对。已修复前端重建后的序列号同步（R1）、核对重开失败归属判定（R2）与启动恢复仅在原生确认缺失时移除最近使用记录（R4），见[架构走查记录](#架构走查记录)；WebView 实际重建与多端实机交互仍待设备复验。

**二级专项（按需）** 在 Windows 可见窗口与 Android 真机中实际验证 A 播放期间收藏、改名、导出 B 不打断播放，以及真正切到 B 后旧播放回包、试听清理和待保存操作不改变 B。

### P0-2 导入、导出与伴奏绑定

- [x] **导入。** 已将[文件导入](../app/Xianpu.Tauri/src/hooks/use-score-io.ts)、[剪贴板与系统打开](../app/Xianpu.Tauri/src/hooks/use-desktop-bridge.ts)、[AI 识谱与追加](../app/Xianpu.Tauri/src/components/ai-import.tsx)、Guitar Pro 选轨、[分享面板](../app/Xianpu.Tauri/src/components/share-panel.tsx)与剪贴板弹窗接入统一[导入管道](../app/Xianpu.Tauri/src/services/score-import.ts)（附近互传保留两步确认、单首流式校验与不切当前曲边界）。预检/取消不写库，单飞锁确保确认只写一次，AI 追加前先落盘原位歌词并核对目标修订。
- [x] **导出。** 已在[导出服务](../app/Xianpu.Tauri/src/services/score-export.ts)中开始即固定目标 ID、修订、静态 `printLayout` 与文件名净化（含 Windows 保留名处理）；保存对话框期间切曲仍按确认版本导出（并支持显式中止策略）。[自动化测试](../app/Xianpu.Tauri/tests/score-io-p02.ts)与 [Rust 测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)覆盖 JSON、练琴包、PNG、A4 PDF、MIDI、后台导出伴奏归属及静态谱面拒绝编辑态/随屏排版。
- [x] **伴奏。** 已将文件绑定/替换、解绑、旧库补绑与真歌转入统一接入[伴奏绑定服务](../app/Xianpu.Tauri/src/services/backing-binding.ts)，在触发选文件前冻结目标，于选择/读取、确认替换后及落库后分阶段校验目标；替换现有伴奏前统一确认；重绑成功才刷新会话、清空前端 cue 位置缓存及原生 `guide_cache`。已验证坏音频拒收、重复绑定内容去重、取消、切曲与重开持久化。
- [x] **错误反馈。** 已落地[统一错误分类与去重](../app/Xianpu.Tauri/src/services/io-errors.ts)，明确区分用户取消、版本冲突、格式不支持、文件不可读、磁盘写入失败、已保存但界面过期及忙碌状态；仅对安全可重做步骤标记可重试，AI/分享等面板内联展示并保留可复制草稿，避免同一错误在全局 toast 与内联提示重复弹出。

**二级专项（按需）** Windows / Android 真实系统文件选择器与保存对话框下实测取消、覆盖、大练琴包导入、成品 PNG/PDF/MIDI 打开抽检及换伴奏后的实际音频播放。

### P0-3 曲库与恢复

此项是可靠性专项验证，全程仅对可丢弃的隔离曲库（`tempfile::tempdir`）注入故障，不触碰真实用户曲库。

- [x] **事务与媒体故障注入。** 已在[隔离故障恢复测试](../crates/library/tests/fault_recovery.rs)中对内容写入、历史快照、FTS5 索引（`songs_fts_data`）、`history_bpm` 联动写入、媒体复制受阻及整库/快照替换加锁失败注入故障；新增 `CreatedAssets` 回滚守卫在事务失败时清理本次新建的孤立音频且不碰共享音频。重开校验修订、历史步、搜索结果与共享音频摘要无半条记录。
- [x] **旧格式与旧库兼容。** 已覆盖旧 SQLite（schema v1/v2 及缺 `history_bpm` 的早期 v3 备份与快照）、旧分享口令 v1/v2、`.xianpu.json`、`.xianpu.zip` 与旧 .NET WPF 目录只读迁移（迁移前后逐文件 SHA-256 校验原目录零改动）。修复了[整库恢复](../crates/library/src/backup.rs)与[快照恢复](../crates/library/src/snapshots.rs)在恢复旧库后当次会话缺 `history_bpm` 表的隐患并自动恢复 WAL；无 BPM 联动记录时撤销仅恢复谱面，绝不推测覆盖手动校准原速。
- [x] **异常场景与恢复后全链路校验。** 已覆盖外置曲库断连退只读（[library_location.rs](../app/Xianpu.Tauri/src-tauri/src/library_location.rs) 与 `open_existing`）、只读库写入拦截与可读导出、超限数据库拒收、损坏备份/快照拒收及缺失伴奏文件仍可打开编辑/解绑并在播放时报可替换提示。在 [Tauri 端到端恢复测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)中验证整库恢复后曲目数量、抽样内容、撤销/重做历史、音频 SHA-256、内存音频解码播放输出及恢复前安全快照回退。
- [x] **恢复前提示与回退路径。** 已在[设置备份页](../app/Xianpu.Tauri/src/components/settings-panel.tsx)、[恢复确认弹窗](../app/Xianpu.Tauri/src/hooks/use-library-admin.ts)与[使用说明](USER_GUIDE.md)明确提示恢复前保留外部 ZIP 备份，区分替换范围（曲谱、编辑历史、分类、伴奏关联）与合并范围（收集本、自定义和弦、练功记录、真歌库），并标明通过自动生成的「恢复前」安全快照回退的路径。

**二级专项（按需）** 真实物理 U 盘/移动硬盘热拔插、真实磁盘写满（`ENOSPC`）以及 Windows / Android 界面内点击恢复弹窗与安全快照回退的实机走查。

### P1-1 音频协调

先确定各播放源的共存规则，再拆分[原生播放状态](../app/Xianpu.Tauri/src-tauri/src/backing/mod.rs)。保持现有共享音频输出时钟。

- [x] **共存矩阵与设备归属。** 已在 [CORE-DESIGN.md](CORE-DESIGN.md#5-音频时轴和会话) 明确伴奏、六线谱试听、独立/托盘节拍器、吉他示范（伴奏内联与独立试听）及调音器的允许混音、拒绝与必须停止规则，覆盖桌面托盘与 Android 音频焦点，并明确由协调层（`BackingState::release_idle_device` / `AudioOutput::release_device`）与调音器独占释放底层设备。修复了 Android 前台持有音频焦点时缺少 `ACTION_AUDIO_BECOMING_NOISY` 耳机拔出监听的问题（[PracticePlugin.kt](../app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlugin.kt)）。
- [x] **拆分协调层与播放源。** 已将原单体 `backing/mod.rs` 拆分为纯协调层[coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs)与伴奏源[backing_track.rs](../app/Xianpu.Tauri/src-tauri/src/backing/backing_track.rs)，并把[tab_preview.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tab_preview.rs)、[metronome.rs](../app/Xianpu.Tauri/src-tauri/src/backing/metronome.rs)、[audition.rs](../app/Xianpu.Tauri/src-tauri/src/backing/audition.rs)和[guide_cache.rs](../app/Xianpu.Tauri/src-tauri/src/backing/guide_cache.rs)接入同一共存提交与取消规则，保留全部既有 Tauri 命令名。
- [x] **播放竞态与暂停定位校验。** 已为 `backing_position`、`backing_duration`、`seek_backing` 增加 `scoreId` 与 `generation` 校验并在[backing.tsx](../app/Xianpu.Tauri/src/components/backing.tsx)拦截过期回包，防止旧回包移动新曲游标。在[crates/audio](../crates/audio/src/lib.rs)与[backing/tests.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)自动化覆盖预备拍首音对齐、暂停中定位保持暂停、0.5–1.5× 变速、A–B 循环、快速换歌、准备中停止、失焦/耳机拔出中断与后台保活恢复。
- [x] **资源占用与释放验证。** 已为 `PendingLazyGuide` 增加 drop 取消标记、在整库恢复时清理 `tab_preview_cache`、在 `crates/audio` 增加活跃解码线程计数并验证连续 8–9 首打开/播放/试听/停止/关闭循环下：`tab_preview_cache <= 3 条且 <= 96 MiB`、`guide_cache <= 2 条且切歌归零`、闲置设备可释放且 `"stringnote-backing"` 后台解码线程归零。

**二级专项（按需）** 真实物理声卡/蓝牙耳机拔出（Android 前台与后台、Windows 设备切换）、真实桌面托盘与长时间多曲切换的 OS 级内存/句柄曲线。

### P1-2 工作区与并发

| 操作 | 拟采用的控制方式 | 验收重点 |
| --- | --- | --- |
| 搜索、指法查询、只读预览 | 局部加载状态，丢弃过期结果 | 快速输入时只展示最后一次结果，不阻塞无关面板 |
| 和弦、歌词、六线谱与撤销 | 按曲目和会话顺序执行，草稿校验原修订 | 不吞操作；队列满或版本冲突时说明原因，失败后可继续 |
| 保存伴奏、替换音轨、切曲 | 同曲写入与播放激活协调 | 不将旧设置写入新伴奏，不因后台曲目操作中断当前播放 |
| 整库恢复、迁移与目录切换 | 保留必要的独占保护和退出检查 | 操作中禁止冲突写入，失败或取消后恢复可操作状态 |

- [x] **并发分层与资源互斥审计。** 已在 [concurrency.ts](../app/Xianpu.Tauri/src/services/concurrency.ts) 引入 `createLatestQuery`（单调序号丢弃过期结果 + 局部加载态）与 `createResourceCoordinator`（`runScoped` 分资源锁 + `runExclusive` 独占屏障，进入独占前排空在途 scoped 写入并在失败/取消时可靠恢复交互）。已将 `search_library`/`library_song_navigation`、[score_chord_voicings](../app/Xianpu.Tauri/src/app.tsx)、和弦/音色试听与目录打开（[settings-panel.tsx](../app/Xianpu.Tauri/src/components/settings-panel.tsx)、[studio-drawer-dialog.tsx](../app/Xianpu.Tauri/src/components/studio-drawer-dialog.tsx)）、`peek_library_score_meta`/口令复制等只读操作迁出全局 `perform`/`busyRef`；非当前曲的收藏、拖拽分类、改名与歌词修改迁至 `runScoped("song-meta:<id>")`，不中断当前曲练琴与播放；整库恢复、快照、目录切换、冗余清理与 Windows 退出（[use-desktop-bridge.ts](../app/Xianpu.Tauri/src/hooks/use-desktop-bridge.ts)）保留 `runExclusive` 独占屏障与退出检查。
- [x] **主工作区解耦与交互状态校验。** 已将工作区导航与侧板/弹窗（[use-workspace-navigation.ts](../app/Xianpu.Tauri/src/hooks/use-workspace-navigation.ts)）、草稿保护与返回练琴小节位置（[use-workspace-drafts.ts](../app/Xianpu.Tauri/src/hooks/use-workspace-drafts.ts)）、全局快捷键与 Esc 优先级/焦点回落（[use-workspace-shortcuts.ts](../app/Xianpu.Tauri/src/hooks/use-workspace-shortcuts.ts)）以及纯可测决策逻辑（[workspace-controller.ts](../app/Xianpu.Tauri/src/services/workspace-controller.ts)）从 `app.tsx` 与 `use-desktop-bridge.ts` 拆出，并在 [workspace-concurrency.ts](../app/Xianpu.Tauri/tests/workspace-concurrency.ts) 自动化覆盖 Esc 优先级链、快捷键作用域、切曲草稿保护及删小节后的返回小节钳位。
- [x] **高频渲染隔离与定量对比。** 移除了根组件 `App()` 对 `usePlaybackClock(state.seconds)` 的直接订阅，拆出局部量化叶子组件 [WorkspaceStatusText](../app/Xianpu.Tauri/src/components/workspace-status-bar.tsx)（按整秒与当前小节更新），并为 [LibrarySidebar](../app/Xianpu.Tauri/src/components/library-sidebar.tsx) 与 [ScorePaperStage](../app/Xianpu.Tauri/src/components/score-paper-stage.tsx) 建立 `React.memo` 边界（游标 [ScorePlayhead](../app/Xianpu.Tauri/src/components/score-playhead.tsx)、节拍灯 `BackingBeat` 局部订阅，调音器 [tuner.tsx](../app/Xianpu.Tauri/src/components/tuner.tsx) 指针经 DOM ref 在 rAF 直接更新）。在 [workspace-concurrency.ts](../app/Xianpu.Tauri/tests/workspace-concurrency.ts) 模拟 60 FPS 伴奏播放 2 秒（120 帧）定量对照：根组件 `App` / 曲库 / `ScorePaperStage` 触发次数由 **120 次 → 0 次**，底栏状态叶子更新由 **120 次 → 2 次（整秒）+ 1 次（换小节）**，仅 `ScorePlayhead` 叶子保持 120 帧流畅刷新。

**二级专项（按需）** Windows / Android 真实窗口下在伴奏 60 FPS 播放期间实测侧栏收藏/改名非当前曲、快速筛选搜索、全屏与多弹窗 Esc 焦点回落以及 React DevTools Profiler 帧耗实测。

### P1-3 IPC 契约

- [ ] **切曲错误码。** 按 [R5](#r5--p1-3--切曲错误码与最近使用记录保护)打通曲库查询、原生命令和前端适配器，只在明确确认目标曲谱缺失时移除最近记录。

- [x] **按四大域分组补齐契约与适配器。** 已基于 [score-types.ts](../app/Xianpu.Tauri/src/api/score-types.ts) 补齐 [ipc-types.ts](../app/Xianpu.Tauri/src/api/ipc-types.ts)、纯二进制帧协议模块 [binary-framing.ts](../app/Xianpu.Tauri/src/api/binary-framing.ts) 与分组适配器 [score-commands.ts](../app/Xianpu.Tauri/src/api/score-commands.ts)，覆盖切曲/曲库、导入导出、伴奏绑定与设置、播放协调（伴奏、六线谱试听、节拍器）四组请求/响应与构造器，并迁移 [use-score-io.ts](../app/Xianpu.Tauri/src/hooks/use-score-io.ts)、[backing.tsx](../app/Xianpu.Tauri/src/components/backing.tsx)、[use-compose-preview.ts](../app/Xianpu.Tauri/src/hooks/use-compose-preview.ts)、[score-playhead.tsx](../app/Xianpu.Tauri/src/components/score-playhead.tsx) 与 [metronome.tsx](../app/Xianpu.Tauri/src/components/metronome.tsx)。审计同时修复了 `edit_lyric.alternate` 前端误标为 `string[] | null`（Rust 实为 `Option<&str>`）的潜在契约漂移，并保留全部 Rust 侧独立校验。
- [x] **方案对比与选型结论。** 以谱头编辑（`edit_score_header`）、撤销重做（`move_score_history`）、伴奏设置（`save_practice_settings`）与二进制导入（`import_score` / `import_lyrics` / `attach_backing` / `bind_deck_track`）做对照后，选定**手工分组契约 + Rust↔TS 双向真实序列化/反序列化夹具测试**，不引入 `specta`/`tauri-specta`/`ts-rs`：零新增依赖（无 MIT/Apache proc-macro 传递依赖、零 Rust 编译耗时和全端包体增长、无 `tauri-specta` v2 RC 与 Android ARM64 交叉编译适配风险），且能覆盖代码生成器无法建模的 `tauri::ipc::Request` 自定义二进制头（`x-activation-seq` / `x-score-id` / `x-score-revision`）、`NUL` 分隔帧、Android `binaryBase64` 通道、`#[serde(flatten)]` 旧未知字段保留与运行期数值范围拒绝。
- [x] **双向序列化样本与边界覆盖。** 共用 [ipc-contract-fixtures.json](../app/Xianpu.Tauri/tests/ipc-contract-fixtures.json) 由 Rust 侧 [ipc_contract_tests.rs](../app/Xianpu.Tauri/src-tauri/src/commands/ipc_contract_tests.rs) 与 TS 侧 [ipc-contract.ts](../app/Xianpu.Tauri/tests/ipc-contract.ts) 双端校验，覆盖缺省、空值（如 `loopRange: null` 清空 vs `speedRatio: null` 保留原倍率、`HeaderScoreState.backing` vs `ScoreState` 省略字段）、枚举与大小写命名（含 `MetronomeStatus.tray_preset` 与 `Summary` snake_case）、数值范围独立拒收、旧版未知字段往返保留与桌面/Android 二进制帧等价，并随 `cargo test` 与 `npm test` 自动执行。
- [x] **无 React / 无 WebView 依赖方向守卫。** 移除 [studio-types.ts](../app/Xianpu.Tauri/src/api/studio-types.ts) 对 `react` 的类型依赖；在 [ipc-contract.ts](../app/Xianpu.Tauri/tests/ipc-contract.ts) 增加自动化导入图与环路检测，强制断言 `src/services/*.ts` 零 `react`/`react-dom`/`@tauri-apps/*`/`components`/`hooks` 导入、`src/api/*.ts` 零向上依赖与零循环依赖。

### P1-4 性能与资源加载

已复用换行时的前缀宽度，谱头编辑也已减少重复解析和序列化。以下优化均按「先测量再决策」完成并留下对照基准与证据边界：

- [x] **增量布局。** 在 [score.ts](../app/Xianpu.Tauri/src/score.ts) 为 `layoutScore` 增加可选 `previous?: ScoreLayout` 与内部行/谱段缓存，并在 [use-score-layout.ts](../app/Xianpu.Tauri/src/hooks/use-score-layout.ts) 复用单一离屏测量画布、向 `printLayout` / `screenLayout` 传递上一次布局结果。未变歌词行按 `(shapeSig, lineJSON)` 复用并重映射 `group: Symbol()`（防相邻相同歌词行错误合并分页组）与 `lineIndex`；未变六线谱段按 `sectionJSON` 复用；谱头、谱首总览、`packedLyrics`、`columnLyrics` 与 `paginate` 始终重算。首现指法图前移、段落/反复变更、音级调号切换、同 ID 指法品位改动、栏数/屏宽/Canvas 上下文与字体比例变更时自动失效重算。6 场景模拟画布对照（60 行 / 1,000 行 + 4×8 小节 TAB，Node 实测）：改单个和弦中位数 `1.48ms → 0.27ms`（1,000 行 `22.25ms → 3.48ms`，`measureText` 减少 `94.9%–99.7%`）；改单句歌词 `1.49ms → 0.28ms`（1,000 行 `21.37ms → 5.10ms`）；插入 TAB 小节 `2.17ms → 0.61ms`（1,000 行 `23.69ms → 4.20ms`）；改 BPM `1.89ms → 0.39ms`（1,000 行 `20.81ms → 5.58ms`，仅测谱头 2 次）；切分栏与重排宽度按规则全量重算；缩放不触发 `layoutScore`（`0ms`）。
- [x] **历史与索引（实测决策：保持整份压缩快照与整曲搜索文本）。** 在 [history.rs](../crates/library/src/history.rs) 扩展 `measure_edit_stages`（`--release` 下测 60 行与 1,000 行合成曲，各 21 次取冷/中位数/最大值）：60 行曲（JSON 19 KiB，zlib < 1 KiB）的 `decode_json` `0.154ms`、`encode_json` `0.029ms`、`snapshot_compress` `0.018ms`、`search_text` `0.003ms`、`sqlite_edit_lyric` `2.109ms`；1,000 行压力曲（JSON 219 KiB，zlib 6 KiB，36× 压缩比）的 `decode_json` `1.099ms`、`encode_json` `0.169ms`、`snapshot_compress` `0.208ms`、`search_text` `0.016ms`、`sqlite_edit_lyric` `4.959ms`、`sqlite_undo_redo` `6.036ms`；且 `Score::clone + PartialEq`（`0.862ms`）反比 `serde_json::to_string`（`0.169ms`）慢 5×。结论：历史压缩与 FTS 文本生成在千行级仍仅占 `< 0.23ms`，引入增量差分快照或按字段局部更新 FTS5 会显著抬高撤销分叉、旧库兼容与异常恢复复杂度而收益极微，因此**明确保留整份 zlib 快照、整曲 `search_text` 与现有 JSON 差异判断**。
- [x] **启动与加载。** 审计生产包 `dist/index.html` 与入口模块：冷启动仅加载 `index-*.js`（4.5 kB）+ 预加载 `vendor-react`（245 kB）+ 随后异步挂载 `app`（673 kB）与 `platform`（5.4 kB）；5 个可选重模块全部按首用懒加载且不进入 `dist/index.html` 预加载——Guitar Pro（`guitar-pro` 9.1 kB + `vendor-alphatab` 1,270 kB）、MIDI（`midi-export` 7.4 kB）、乐理与练功（`theory-studio` 333 kB + `theory-groove` 14.8 kB）、二维码/名片（`share-card` 160 kB + `share-panel` 40.6 kB），并将本次审计发现原随主包加载的打印/PDF/PNG（`print` 4.5 kB）迁出至动态导入。新增无 React/WebView 依赖的 [lazy-module.ts](../app/Xianpu.Tauri/src/services/lazy-module.ts)（`retryDynamicImport` 瞬时自动重试且不缓存失败 Promise）与 [lazy-module-boundary.tsx](../app/Xianpu.Tauri/src/components/lazy-module-boundary.tsx)（`lazyWithRetry` + `<LazyModuleBoundary>` 失败提示与「重试加载」按钮），覆盖全部动态组件与导出/导入入口。离线首用审计确认 `index.html` 与运行态零外部 CDN 字体/脚本依赖（仅保留非阻塞更新检查）。
- [x] **对照方法与证据边界。** 自动化回归 [layout-perf.ts](../app/Xianpu.Tauri/tests/layout-perf.ts) 对首现指法图前移、叠行与代理对、段落反复、同内容相邻两行、TAB 加小节、BPM、分栏、音级切调、同 ID 改品位、重排屏宽及不同字体缩放画布逐项比对增量与完整布局的几何结构、分页、`scoreEditRows`、`hitTestScore`、`scoreOverviewTargets`、`tabPreviewBoxes`、`editableScoreLayout` 与连续/首页/末页 `paintScore` 绘制命令流，并记录冷启动、中位数、最慢耗时与 Node 进程内存（60 行 `rss 238.7 MiB / heap 119.8 MiB`，1,000 行 `rss 481.9 MiB / heap 162.0 MiB`）。**待实机补验**：真实 WebView2 / Android WebView 的 Canvas 2D 真实字形测量耗时、原生窗口冷启动到首个可编辑谱面秒表耗时、真实 DevTools 资源瀑布图与真机峰值 RSS。

在仓库根目录复测。第一条运行 Rust `--release` 合成用例，后续命令在 PowerShell 中开启前端模拟画布计时并恢复原环境变量。模拟画布、真实 Canvas 和原生窗口分别记录。

```powershell
cargo test --locked --release -p stringnote-library measure_ -- --ignored --nocapture
$previousBench = $env:STRINGNOTE_LAYOUT_BENCH
try {
    $env:STRINGNOTE_LAYOUT_BENCH = '1'
    npm.cmd --prefix app/Xianpu.Tauri test
} finally {
    $env:STRINGNOTE_LAYOUT_BENCH = $previousBench
}
```

## 多端与跨设备

### 原生验收缺口

以下为二级专项和三级发版的备选场景。按改动涉及的能力与目标平台选择，普通界面或代码整理无需逐行执行。安装包签名、渠道与覆盖升级归入三级。

| 环境 | 已有证据 | 待补验收 |
| --- | --- | --- |
| Windows | 早期隐藏开发窗口在 900px 宽度下跑通部分命令和模拟快捷键 | 最新构建运行完整写谱、切曲、保存、练琴流程；窄窗、1240×760、宽屏、125% / 150% DPI、深浅主题、物理键盘、二级弹窗和实际音频输出 |
| Android | 已有自动化模拟，原生结果另记 | 二级按需检查 [ARM64 CI](../.github/workflows/android-core.yml)、手机或平板布局、系统文件提供器、后台续播与焦点中断。三级核验正式签名 APK、冷启动、同签名覆盖、16 KiB 对齐、DEX/JNI 及最小权限 |
| macOS | 公开范围按下载页的 Beta 标识核对 | Apple 芯片与 Intel 分开验证启动、签名、公证、Finder 打开、快捷键、音频设备切换和升级 |
| 局域网互传 | 已有[专项用例](FUNCTIONAL-ACCEPTANCE.md#局域网互传专项回归) | 双机实测跨频段、有线与无线、代理或 VPN、打断恢复、拒收和多曲传输，核对双方曲库与音频完整性 |

### 后续产品方向

- **整库增量同步。** 先设计冲突、删除标记、音频去重、失败回滚和备份。保留导入历史，避免只按时间戳覆盖；现有局域网传输不自动合并整库。
- **macOS 正式版与 iOS/iPadOS 可行性。** macOS 先完成双架构和发布验收。iOS/iPadOS 单独评估音频会话、文件选择、签名和分发条件，暂不承诺上线时间。
- **跨公网大文件与排练同步翻谱。** 按需评估配对授权、双方在线、网络中继、权限撤回和断线回退，保留离线分享。共享逻辑不依赖桌面路径与通知。

## 按需拆分代码

### P1-5 前端按功能域迁移

在切曲与导入用例稳定后分批完成迁移，保留现有 `@/hooks/*` 与 `@/components/*` 导出作为过渡门面，各纯服务层均保持无 React / 无 WebView 且由自动化回归 [feature-domains-p15.ts](../app/Xianpu.Tauri/tests/feature-domains-p15.ts) 与 [ipc-contract.ts](../app/Xianpu.Tauri/tests/ipc-contract.ts) 守卫：

| 批次 | 迁移内容 | 状态与落地位置 |
| --- | --- | --- |
| 1 · 曲库与外壳 | 从 [app.tsx](../app/Xianpu.Tauri/src/app.tsx) 和 [曲库管理](../app/Xianpu.Tauri/src/hooks/use-library-admin.ts) 分离查询、分类、导航、维护与弹窗 | **已完成** · 拆分 [use-library-catalog.ts](../app/Xianpu.Tauri/src/features/library/use-library-catalog.ts)、[use-library-maintenance.ts](../app/Xianpu.Tauri/src/features/library/use-library-maintenance.ts)、[use-library-actions.ts](../app/Xianpu.Tauri/src/features/library/use-library-actions.ts) 与 [features/library](../app/Xianpu.Tauri/src/features/library/index.ts)，`use-library-admin.ts` 收敛为过渡组合壳；后台曲目操作不切当前谱，启动/新建/复制/删除/恢复复用 `scoreActivation`。 |
| 2 · 写谱 | 归拢歌词、和弦、六线谱编辑及草稿保护；共享绘制逻辑继续供打印和练琴使用 | **已完成** · 从 `app.tsx` 抽出 [use-compose-voicings.ts](../app/Xianpu.Tauri/src/features/compose/use-compose-voicings.ts) 与 [features/compose](../app/Xianpu.Tauri/src/features/compose/index.ts)，写谱、练琴、PNG、PDF 统一复用 `printLayout` 与 `buildExportTarget`，静态导出拒绝编辑态与随屏重排。 |
| 3 · 练琴与调音 | 分离播放控制、伴奏对齐、曲单导航、调音器设备生命周期 | **已完成** · 新增无 React/WebView 的 [tuner-device.ts](../app/Xianpu.Tauri/src/services/tuner-device.ts) 与 [features/practice](../app/Xianpu.Tauri/src/features/practice/index.ts)，迁移 [tuner.tsx](../app/Xianpu.Tauri/src/components/tuner.tsx)；关闭或中断时释放全部 `MediaStreamTrack`、采集/参考 `AudioContext`、`devicechange` 与 Android 中断订阅，并修复授权/采集中取消导致的迟到流泄漏。 |
| 4 · 乐理与练功 | 将题目生成、判分、练习进度和视图拆开；优先检查 `theory-drill.tsx` 与 `theory-studio.tsx` | **已完成** · 新增无 React/WebView 的 [theory-session.ts](../app/Xianpu.Tauri/src/services/theory-session.ts) 与 [features/theory](../app/Xianpu.Tauri/src/features/theory/index.ts)，抽离练耳出题/判分、练功新旧进度聚合及单调任务门控；迁移 `theory-drill.tsx`、`theory-studio.tsx`、`ear-trainer.tsx`，顺带修复 `theory-drill.tsx` 在 Android 音频焦点拒授时 `player.current`/`AudioContext` 残留卡死的缺陷。 |
| 5 · 分享与设置 | 分离传输会话、分享格式、设备偏好和设置表单 | **已完成** · 新增 [lan-session.ts](../app/Xianpu.Tauri/src/services/lan-session.ts)、[preferences.ts](../app/Xianpu.Tauri/src/services/preferences.ts)、[features/share](../app/Xianpu.Tauri/src/features/share/index.ts) 与 [features/settings](../app/Xianpu.Tauri/src/features/settings/index.ts)，迁移 `lan-share-panel.tsx`、`settings-panel.tsx`、`nearby-context.tsx`、`tuner.tsx`、`theory-drill.tsx` 与 `app.tsx`；修复 `acquireMulticast()` 期间取消接收导致的多播锁泄漏，统一 A4 范围（410–470 Hz）与旧偏好迁移，并提供无能力平台的明确回退提示。 |

### P1-6 音频内部职责

配合 [P1-1](#p1-1-音频协调) 已完成内部职责划分、状态机加固与回归验证：

- [x] **播放协调。** 以 [backing/mod.rs](../app/Xianpu.Tauri/src-tauri/src/backing/mod.rs) 为总览入口，[coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs) 统一承接播放所有权、共存矩阵（`commit_backing` / `commit_tab_preview` / `ensure_metronome_may_start`）、中断/恢复状态机与闲置设备释放；具体播放源分别归口 [backing_track.rs](../app/Xianpu.Tauri/src-tauri/src/backing/backing_track.rs)、[tab_preview.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tab_preview.rs)、[metronome.rs](../app/Xianpu.Tauri/src-tauri/src/backing/metronome.rs)、[audition.rs](../app/Xianpu.Tauri/src-tauri/src/backing/audition.rs) 与 [guide_cache.rs](../app/Xianpu.Tauri/src-tauri/src/backing/guide_cache.rs)。
- [x] **节拍器与示范。** 明确区分独立节拍器（`metro_from_tray = false`，切曲/离页释放）、Windows 托盘节拍器（`metro_from_tray = true`，跨切曲保持、启动伴奏/TAB 试听时互斥让位）与随伴奏/TAB 共时钟混音（`BackingMix` / `TabMix` / `count_in_samples`）；停止任一来源只释放对应播放器，不误伤无关来源。新增样本级单测 `p16_count_in_and_first_note_align_without_duplication_or_loop_drift`（[crates/audio/src/lib.rs](../crates/audio/src/lib.rs)）验证 4/4 预备拍与首音 0 帧漂移衔接且循环仅走一次预备拍，并在 [backing/tests.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs) 补齐 `p16_metronome_tray_and_source_stop_isolation`。
- [x] **焦点与生命周期。** 在 [coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs) 显式建模 `InterruptionKind`（`TransientFocusLoss` / `PermanentFocusLoss` / `DeviceDisconnected` / `BackgroundStop` / `BackgroundKeep`）与 `ResumeCandidate { score_id, owner, generation }`：仅在活跃播放被短时系统中断暂停时才允许按完全匹配的 `(score_id, owner, generation)` 恢复；用户主动暂停/停止、切曲、耳机拔出（`DeviceDisconnected`）、永久失焦或非续播切后台均立即清空恢复候选并禁止自动复播。由 `p16_interruption_and_resume_lifecycle_matrix` 覆盖全部 6 组状态转换。
- [x] **缓存与任务。** 完整盘点四类原生缓存（`Backing::track`、`Backing::guide_cache` 2 条 / 64 MiB、`Backing::tab_preview_cache` 3 条 / 96 MiB、`soundfont::OVERRIDES` + 内置 `OnceLock` 音色槽）的键、失效条件、容量与锁边界（记入 [核心设计指南](CORE-DESIGN.md#5-音频时轴和会话)）。修复两处隐藏缺陷：① [guide_cache.rs](../app/Xianpu.Tauri/src-tauri/src/backing/guide_cache.rs) 偏移前空窗（`req_end <= 0`）不再写入通配 `None` 污染后续可播窗口，并补齐 64 MiB 字节上限淘汰；② [tab_preview.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tab_preview.rs) 增加 `epoch` 代次隔离，防止 `clear()` 期间在途合成完成后回填过期缓存。由 `p16_cache_invalidation_pre_offset_window_epoch_clear_and_nonblocking_lock` 验证解码/合成不阻塞 `BackingState` 锁及失效语义。**待实机补验**：真实物理声卡热插拔、Android 真实来电短时失焦与耳机拔出。

### P1-7 Rust 命令与曲库职责

已完成命令层复用抽离、曲库按职责拆分、并发锁序固化与平台边界核查（保留全部 IPC 名称、参数、中文错误语义与最小权限/CSP）：

- [x] **命令层。** 在 [commands/mod.rs](../app/Xianpu.Tauri/src-tauri/src/commands/mod.rs) 抽出 `with_library`、`edit_score_in_library`、`load_decoded_score`、`load_practice_pack_for_export`、`split_nul_framed_payload` 与 `import_score_file_from_path`，收敛 [score.rs](../app/Xianpu.Tauri/src-tauri/src/commands/score.rs)、[library.rs](../app/Xianpu.Tauri/src-tauri/src/commands/library.rs)、[backing_bind.rs](../app/Xianpu.Tauri/src-tauri/src/commands/backing_bind.rs)、[theory.rs](../app/Xianpu.Tauri/src-tauri/src/commands/theory.rs)、[migration_share.rs](../app/Xianpu.Tauri/src-tauri/src/commands/migration_share.rs) 与 [guide_cache.rs](../app/Xianpu.Tauri/src-tauri/src/backing/guide_cache.rs) 的重复锁获取、JSON 解码与 `NUL` 帧解析；引入结构化 `CommandError` / `CommandErrorKind`（`VersionConflict` / `Cancelled` / `FileError` / `DeviceUnavailable` / `Validation` / `Internal`）并保持原有前端兼容文案，由 [p17_tests.rs](../app/Xianpu.Tauri/src-tauri/src/commands/p17_tests.rs) 回归覆盖。
- [x] **曲库层。** 将原 1,058 行的 [crates/library/src/lib.rs](../crates/library/src/lib.rs) 拆分为核心入口与迁移 [lib.rs](../crates/library/src/lib.rs)、只读查询/检索/导航 [query.rs](../crates/library/src/query.rs)、单事务写入与分类变更 [edits.rs](../crates/library/src/edits.rs) 及内容摘要存储/SHA-256 校验/`CreatedAssets` 回滚 [media.rs](../crates/library/src/media.rs)，直接复用已有 `history`、`backup`、`snapshots`、`media_cleanup`、`directory_copy` 与 `legacy*` 模块；全部对外导出零破坏，并由 `p17_failed_write_transaction_rolls_back_db_and_cleans_only_newly_created_assets` 与 `p17_real_song_audio_ref_verifies_outside_library_and_detects_corruption` 验证单事务提交与整体回滚。
- [x] **并发与资源。** 在 [核心设计指南](CORE-DESIGN.md#数据保存边界) 与 [coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs) 固化锁序与释放规则：`Mutex<Library>` 与 `BackingState.0` 绝不嵌套持有；`BackingState` 内部只允许释放 `.0` 后再取 `.2`（`AuditionSlot`）；全仓库所有 `async fn` 均经 `spawn_blocking` 隔离，**零同步锁跨 `.await`**；修复三处曾持 `Mutex<Library>` 读盘的路径（桌面 `export_practice_pack`、Android `share` 与 `read_real_song_audio`），使全部大文件读写、音频解码与合成都在锁外完成。经多线程压力测试 `p17_concurrent_slow_import_export_open_and_audio_checks_never_deadlock` 验证慢盘导入、导出、切曲取消与音频检查无死锁。结合 P1-4 实测（`--release` SQLite 编辑 2.1–5.0ms，WAL 模式且重 I/O 均在锁外），当前无实测写入争用，暂不引入全局后台写队列以免破坏同步修订反馈。
- [x] **平台边界。** 将原位于共享命令层的 `default_legacy_wpf_dir` 迁入 Windows 适配器 [platform/windows/mod.rs](../app/Xianpu.Tauri/src-tauri/src/platform/windows/mod.rs)（经 [platform/mod.rs](../app/Xianpu.Tauri/src-tauri/src/platform/mod.rs) 暴露，非 Windows 返回 `None`）；复核 Windows（托盘/文件关联/更新）、Android（内容流/权限/音频焦点/共享导出锁外读盘）与 macOS（Finder 打开/窗口事件）均隔离在 `src-tauri/src/platform/`，[tauri.conf.json](../app/Xianpu.Tauri/src-tauri/tauri.conf.json) CSP 与 [capabilities/](../app/Xianpu.Tauri/src-tauri/capabilities/) 最小权限未扩大。**待实机补验**：Android/macOS 真实系统分享与内容流、Windows 真实慢盘/外置盘迁移。

### P2-1 领域模型与格式兼容

已完成格式兼容样本集建设、序列化边界加固、复杂曲谱全生命周期往返回归与旧库升级/未来版本拒绝验证：

1. [x] **格式样本集与语义分级。** 建立脱敏样本集 [format_compat_corpus.json](../crates/score/tests/fixtures/format_compat_corpus.json) 并扩展双端 IPC 夹具 [ipc-contract-fixtures.json](../app/Xianpu.Tauri/tests/ipc-contract-fixtures.json)，覆盖旧 `.xianpu.json`（BOM、camelCase 别名、显式 `null`、数字/中文 `Capo`、字符串 `Bpm`）、`.xianpu.zip` 练琴包、SQLite 内容与 zlib 历史快照以及 IPC 边界；在 [核心设计指南](CORE-DESIGN.md#2-记谱编辑与和弦) 与测试中显式区分**必须保留的未知字段**（全 8 层含 `BackingMetadata.other`）、**允许规范化的值**（BOM 剥离、PascalCase 写回、毫秒/千分位舍入、归档路径归一）与**缺省/空值语义**（显式 `null` 按缺省解码、`Bpm = 0` 表示未设、谱头显式空值 vs 字段缺失区分）。
2. [x] **边界兼容与类型演进决策。** 在 [crates/score/src/lib.rs](../crates/score/src/lib.rs) 与 [tab.rs](../crates/score/src/tab.rs) 补齐 `Score` / `LyricLine` / `ChordPlacement` / `TabColumnMeta` / `BackingMetadata` 的 `null_as_default`、为 `BackingMetadata` 补齐 `#[serde(flatten)] pub other` 避免未知字段丢失，并增强 `Score::capo_fret()` 与 `Score::bpm()` 对数字/字符串旧值的无损只读兼容。经评估，现有 `Score` + `#[serde(flatten)]` 已将兼容读取收敛在边界且不丢字段，`BackingInfo` 与 `ScoreHeaderEdit`/`TabEdit`/`LyricStructureEdit` 已隔离高频传输/命令视图，当前不为整份 `Score` 复制第二套 DTO，仅在未来某子域外部格式与内部编辑规则真正独立演进时局部拆型。
3. [x] **复杂曲谱全链路往返测试。** 新增 [crates/score/tests/format_compat.rs](../crates/score/tests/format_compat.rs) 与 [crates/library/tests/format_compat.rs](../crates/library/tests/format_compat.rs)，以含 UTF-16 代理对与组合字歌词、同偏移 `BeforeChar` 字前/字上与行末和弦、叠行、自定义调弦/段级 Capo/滑音击勾连音/自定义 `BendCurve`/倚音/闷弦泛音、一二房反复与 GP 路线、以及含未知字段的伴奏元数据样本，跑通「导入 → 落库 → 编辑歌词/和弦/TAB/谱头/练习设置 → 撤销 → 重做 → 重开库 → 再导出 JSON/ZIP → 新库再导入」，验证 `TabPlaybackStep` 展开结果、字位与全部 8 层未知字段语义一致。
4. [x] **库结构升级、中断回滚与备份恢复策略。** 在 [crates/library/tests/format_compat.rs](../crates/library/tests/format_compat.rs) 与 [fault_recovery.rs](../crates/library/tests/fault_recovery.rs) 验证 v1 → v3 与 v2 → v3 升级在单 `Immediate` 事务内遇故障时原子回滚且清除故障后可重跑成功、v2 备份 ZIP 恢复后完整保留原有 `song_history` 撤销链、以及未知未来版本（`version = '4'`）在 `open` / `open_existing` / `open_read_only` / `restore_backup` 四条入口均明确拒绝且对原库零字节改写。

### P2-2 自动化架构检查与测试体系

已完成四类零新增依赖的自动化架构守卫、双端业务全链路回归与 CI 接入：

| 检查 | 已落地实现 | 持续集成与边界 |
| --- | --- | --- |
| **依赖方向** | **已完成** · 新增基于仓库已有 `typescript` AST 的 [check-architecture.mjs](../scripts/check-architecture.mjs) 与自测 [check-architecture.test.mjs](../scripts/check-architecture.test.mjs)，严格区分 `import type` 与运行时引用，校验服务层无 React/Tauri/UI、组件不直写曲谱会话、根壳 `app.tsx` 不订阅 `usePlaybackClock`、禁止跨功能深层引用、零运行时循环依赖（基线记录 2 组纯类型循环 `harmony.ts ↔ score.ts` 与 `theory-drill.ts ↔ theory-licks.ts`，拦截新增）以及 Rust workspace crate 依赖方向 | 已接入 `npm test`（`package.json` `check:arch`）与 [ci.yml](../.github/workflows/ci.yml)，全前端 200 文件 0 误报 |
| **契约与兼容** | **已完成** · [ipc-contract.ts](../app/Xianpu.Tauri/tests/ipc-contract.ts)、[ipc_contract_tests.rs](../app/Xianpu.Tauri/src-tauri/src/commands/ipc_contract_tests.rs) 与 [format_compat.rs](../crates/score/tests/format_compat.rs) 覆盖双端共享样本往返；[check-architecture.mjs](../scripts/check-architecture.mjs) 额外通过 AST 提取全前端 `invoke(...)` 与 `ScoreCommands` 键并逐条核对 [src-tauri/src/lib.rs](../app/Xianpu.Tauri/src-tauri/src/lib.rs) `generate_handler![]`（211 处调用 → 169 个 Handler），精确到文件、行号与命令名 | 已接入 `npm test` 与 `cargo test --locked --workspace`；类型生成继续维持 P1-3 结论不引入外部生成器 |
| **业务链路** | **已完成** · 新增前端模拟状态后端全链路测试 [business-flows-p22.ts](../app/Xianpu.Tauri/tests/business-flows-p22.ts) 与 Rust 隔离 SQLite + 真实 `BackingState` 全链路测试 [p22_flow_tests.rs](../app/Xianpu.Tauri/src-tauri/src/commands/p22_flow_tests.rs)，稳定复跑「新建 → 编辑 → 撤销/重做 → 绑定伴奏 → 切曲 → 重开」与「导入 → 冻结目标导出 → 再导入（新 ID 不覆盖旧曲）」 | 已接入 `npm test` 与 `cargo test --locked --workspace`；严格区分模拟 IPC、隔离原生桥、桌面窗口与真实声卡/真机四级证据 |
| **依赖治理** | **已完成** · 新增零依赖治理脚本 [check-dependencies.mjs](../scripts/check-dependencies.mjs) 与自测 [check-dependencies.test.mjs](../scripts/check-dependencies.test.mjs)，校验 npm 锁文件一致、受控镜像来源、递归 SPDX `AND`/`OR` 许可证白名单（289 npm 包）、`Cargo.lock` 与 `Cargo.toml` 来源纯净（537 crate）、离线本机 Cargo SPDX 许可证（`--cargo-licenses`，362 crate）以及构建产物入口体量与懒加载分包（`--bundle`） | 已接入 `npm test` 与 [ci.yml](../.github/workflows/ci.yml)。**外部工具评估结论**：当前 `tsc` AST + `esbuild` + `node --test` + `clippy -D warnings` + 两个零依赖检查脚本已覆盖架构/契约/许可/体量守卫，暂不引入 ESLint / dependency-cruiser / cargo-deny / Vitest；未来仅在需要自动 CVE 漏洞库审计（`cargo-audit`/`cargo-deny`）或复杂 React Hooks 规则时按缺口增补 |

每批架构改造完成时，检查旧路径是否仍有调用方、是否存在两份可写状态、是否能独立测试和回退。涉及新格式或跨端契约时，同步更新[核心设计](CORE-DESIGN.md)和[功能验收](FUNCTIONAL-ACCEPTANCE.md)。

## 每批如何验收

**三级验收按改动范围选用。** 日常开发默认执行一级。只有变更直接涉及平台或设备能力时才追加对应的二级用例。三级用于正式发版。任务优先级 P0、P1、P2 表示处理顺序，与验收级别独立。

| 级别 | 触发范围 | 执行内容与完成条件 |
| --- | --- | --- |
| 一级 · 日常开发 | 常规修复、组件重构、样式与布局、纯业务逻辑 | 按[工程规范](ENGINEERING-STANDARDS.md#42-变更验证门禁)执行受影响的构建和测试。交互改动补浏览器回归，视觉改动对照相同样本、尺寸与主题的截图。用例通过且原问题不再复现即可关闭。纯文档改动检查内容、链接与差异格式即可。 |
| 二级 · 专项验收 | 原生窗口、托盘、系统文件与权限、音频输出、Android 生命周期等实际行为发生变化，或缺陷仅在设备上复现 | 只验证受影响的平台与入口。Windows 外壳改动走原生窗口，音频引擎改动用实际设备试听，Android 平台改动检查 ARM64 CI 和相关真机场景。缺设备时记录“一级通过，相关专项待验”，保留该专项，不阻塞无关日常任务。 |
| 三级 · 正式发版 | 准备对外发布的候选版本 | 按[发布手册](RELEASING.md)核对目标平台的版本、签名、安装与覆盖升级、兼容性、更新通道及下载入口。Android 使用正式签名 APK 验证冷启动及 16 KiB 对齐。发布前核清相关专项及遗留风险，普通开发构建不承担发版验收。 |

**如何判定。** 只调整练琴按钮间距或侧栏折叠逻辑，一级通过即可勾选；若同批还修改了音频焦点处理，单列二级音频专项。浏览器测试能证明按钮发出的命令与状态变化，实际听感由专项验证。未触发的级别记为“不适用”，已触发但尚未执行的项目标为“待验”，不写成通过。

1. 使用合成曲谱或隔离曲库。Windows 通过 `XIANPU_TAURI_DATA_DIR` 指向测试目录，Android 使用隔离测试环境的应用私有目录。
2. 前端按需执行 `npm --prefix app/Xianpu.Tauri test`、`npm --prefix app/Xianpu.Tauri run build`，界面回归在生产构建后运行 `npm --prefix app/Xianpu.Tauri run test:ui-browser`。Rust 改动执行工作区测试和 Clippy，曲库写入用隔离库重开核对，涉及 Core 契约同步[核心设计与回归](CORE-DESIGN.md)。
3. 需要二级时从[原生验收缺口](#原生验收缺口)或 [UI-11](#ui-11-windows-与-android-原生验收)选取相关用例。记录触发原因、设备、已测入口与结果，避免把设备清单当作每批必跑项。
4. 用户可见改动同步[使用指南](USER_GUIDE.md)或[功能与平台一览](FEATURES.md)。涉及主要入口时按[发布手册](RELEASING.md)核对官网、手册与截图，未公开功能保留计划状态。
5. 每批在 PR 或发布说明列出已验证入口、未测范围、回退方法及需要更新的官网页面、手册和截图。一次性计时和设备日志留在 PR 中。路线图仅更新状态、剩余工作和长期验收条件。

## 架构走查记录

2026-12-28 对照 `release` 的 `79fd938` 至 `7d5ea91` 五次提交核查。重点追踪前端会话与原生播放对象如何同步、失败时谁负责恢复，以及自动检查能否发现回归。以下保留可重复的场景和关闭条件，后续修复时直接更新对应条目。

| 证据范围 | 本轮结论 |
| --- | --- |
| 前端自动化 | `npm --prefix app/Xianpu.Tauri test`、架构依赖检查、IPC 静态扫描、依赖治理、Android 生命周期模拟与 67 项脚本自测全部通过。静态扫描未发现运行时循环依赖，命令名称匹配配合双端序列化夹具校验。 |
| 定向复现与修复 | 使用实际切曲服务和模拟原生接口复现并修复 R1、R2、R4、R5，补齐先败后过的回归用例、多候选启动恢复回归、结构化错误码与旧载荷兼容回归及串联链路；Rust 曲库层产出强类型 `ScoreNotFoundError`，`open_library_score` 返回 `{ code, message }` 且保留 `seq <= activation_seq` 严格拒绝规则（`STALE_ACTIVATION`）。R3 已改为从 `dist/index.html` 与 Vite `manifest.json` 追踪当前构建可达图并在含 47 份历史 `app-*.js` 的目录及合成新旧并存夹具下通过。未操作日常曲库。 |
| 构建与 Rust 复验 | 已完成独立前端生产构建（`npm --prefix app/Xianpu.Tauri run build`，`assets/app-nZnyYLu0.js` 662.2 KiB / 29 个可达 JS 分包，`manifest` 校验通过）、`node scripts/check-dependencies.mjs --bundle --cargo-licenses`（362 个本机 Cargo SPDX 许可）、`cargo test --locked --workspace` 与 `cargo clippy --locked --workspace --all-targets -- -D warnings`，全部通过。 |
| 尚未确认 | 本轮仍未核验远端 CI、正式安装包、Windows 可见窗口、真实音频设备、WebView 真实重建路径或手机和平板。其余条目仍需按实机条件继续复验。 |

### 优先修复

#### R1 · P0-1 · 前端重建后切曲序列号落后

- [x] **复现与影响。** 保持原生进程存活，让 A 处于激活状态且序列号为 40，重新创建前端服务后连续打开 B。三次操作分别发出 1/2、3/4、5/6，均返回 `stale`。用户可能反复点选仍无法切曲。WebView 实际重建路径待设备复验。
- **原因。** [激活服务](../app/Xianpu.Tauri/src/services/score-activation.ts#L99)从 0 计数，核对时只使用快照的曲目 ID。[原生协调器](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs#L510)拒绝小于或等于已接受序列号的请求，[打开命令](../app/Xianpu.Tauri/src-tauri/src/commands/library.rs#L116)在读取曲谱前即返回取消错误。
- **修复与验收。** 首次发送激活请求前同步原生序列号，确保等待快照期间的新意图优先，迟到快照不能让计数回退。覆盖原生有曲、已清空但计数非零、启动恢复与人工点选交错、旧请求迟到。无竞争时首次点选 B 即可成功，有竞争时只有最新有效意图能更新会话、播放归属和最近使用列表。
- **修复结果（2026-12-28）。** 在 [score-activation.ts](../app/Xianpu.Tauri/src/services/score-activation.ts) 新增单调下限采纳 `adoptNativeSeqFloor` 与单飞首同步 `ensureNativeSeqSynced`，在各激活/恢复/删除/整库恢复/刷新入口首调及 `reconcileNative` 中同步原生 `activationSeq` 且绝不回退；等待快照前即锁定意图令牌与显式激活标记，使新意图优先于旧意图和启动恢复。已在 [score-activation.ts 测试](../app/Xianpu.Tauri/tests/score-activation.ts)（`testR1FrontendRebuildSyncsNativeSeq`、`testR1R2ChainedLifecycleAfterRebuild`）与 [backing/tests.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)（`r1_native_activation_seq_strictly_rejects_stale_and_exposes_floor_for_rebuilt_frontend`）确认修复前失败、修复后通过，且 Rust 严格拒绝规则保持不变。

#### R2 · P0-1 · 恢复请求自身失败被误判为过期

- [x] **复现与影响。** 前端显示 A，切到 B 后原请求报错，快照确认原生已是 B。让第二次打开 B 也抛错，期间不发起第三次切曲。恢复流程仍返回 `stale`，跳过清理与提示，界面可能继续用 A 的状态控制 B。
- **原因。** [核对流程](../app/Xianpu.Tauri/src/services/score-activation.ts#L177)为重新打开分配了新序列号，[异常分支](../app/Xianpu.Tauri/src/services/score-activation.ts#L201)仍比较最初请求的序列号。流程自己的递增就能触发过期判断。
- **修复与验收。** 以当前执行步骤持有的序列号判定请求归属。分别注入快照读取失败、重新打开抛错、返回 `activated: false` 和恢复期间成功切到 C。无新请求时应同步到可信状态或清空失配会话，普通入口只提示一次，静默入口向调用方返回明确结果。有新请求时保留 C，旧操作不得清空会话、覆盖最近使用或弹出误导提示。
- **修复结果（2026-12-28）。** 在 [score-activation.ts](../app/Xianpu.Tauri/src/services/score-activation.ts) 的 `reconcileNative` 中以当前步骤持有的 `activeSeq` 与进入时的 `baselineIntent` 判定是否被新意图取代（分配 `reconcileSeq` 时同步推进 `activeSeq = reconcileSeq`）。已在 [score-activation.ts 测试](../app/Xianpu.Tauri/tests/score-activation.ts)（`testR2ReconcileFailureOwnershipAndRecovery`）覆盖快照抛错、重开抛错、`activated: false`、独立 `reconcileWithNative` 失败、静默/普通提示次数及核对期间切到 C 保活 C 且不误清/不误弹。

R1、R2 已按要求在[前端激活测试](../app/Xianpu.Tauri/tests/score-activation.ts)保留先败后过的独立回归与串联链路，并用[原生播放归属测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)核对序列号拒绝规则；Rust 对旧请求的拦截未作任何放宽或重置。

#### R3 · P2-2 · 构建检查可能选中历史文件

- [x] **复现与影响。** 本地同一目录存在 47 个 `app-*.js`。检查选中 `theory-studio-6Voc6Rg_.js`，当前应用实际引用 `theory-studio-BWbG0hK5.js`。已确认候选文件不一致，尚未观察到本次入口实际超预算。
- **原因。** [依赖检查脚本](../scripts/check-dependencies.mjs#L275)按目录中首个匹配文件计算入口大小，并用文件存在性判断拆包。旧文件可能掩盖模块被合并的问题，也可能让合规入口被误报。
- **修复与验收。** 从本次构建的 manifest 或 HTML 入口追踪静态与动态引用，确认检查对象属于当前构建。在[脚本自测](../scripts/check-dependencies.test.mjs)并存新旧产物，覆盖旧小新大、旧大新小、仅旧版本有独立模块和入口缺失。干净目录与含残留文件目录应得出相同结论，失败信息列出实际入口与原因。
- **修复结果（2026-12-28）。** 重写 [check-dependencies.mjs](../scripts/check-dependencies.mjs) 的 `checkFrontendBundle`，从 `dist/index.html` 的 `<script type="module" src="...">` 与（存在且入口匹配时的）`dist/.vite/manifest.json` 追踪当前构建可达的静态与动态模块图，并在 [vite.config.ts](../app/Xianpu.Tauri/vite.config.ts) 开启 `build.manifest: true`；同时禁止 `vendor-alphatab` 与 `theory-studio` 进入入口或 `app-*.js` 的静态闭合图。已在 [check-dependencies.test.mjs](../scripts/check-dependencies.test.mjs) 补齐 6 组新旧并存与缺失入口用例（先败后过），并在含 47 份历史文件的旧目录（`html-graph`）与新版生产构建（`manifest`）均准确锁定当前 29 个可达分包。

#### R4 · P0-1 · 启动恢复误删最近使用记录

- [x] **已修复（2026-12-28）。** R1 复验时使用实际切曲服务和模拟原生接口复现。有效曲谱可能从最近使用列表消失，曲库中的曲谱仍然保留。尚未在原生窗口复验。
- **复现步骤。** 原生当前曲为 A，`activationSeq = 40`。重建前端服务，最近使用首项 B 和备用曲 C 均有效。仅让第一次 `getActiveScore()` 抛出临时通信错误，后续快照正常。调用 `restoreStartup(["B", "C"])`，记录打开请求与 `onInvalidCandidate` 回调。
- **实际结果。** 原生依次拒绝 B（序列号 1）和 C（序列号 2）。服务将 B 传给无效候选回调，随后以序列号 41 重新打开 A。即便会话已与原生同步，B 的最近使用记录仍被移除。
- **原因。** [首次序列号同步](../app/Xianpu.Tauri/src/services/score-activation.ts#L130)失败后，启动流程仍用本地计数尝试打开。[候选回退逻辑](../app/Xianpu.Tauri/src/services/score-activation.ts#L343)只要还有下一首，就把打开异常当作当前候选无效。[应用回调](../app/Xianpu.Tauri/src/app.tsx#L927)据此从最近使用列表过滤该 ID。
- **修复边界。** 将“尝试下一首”和“移除最近记录”分开。仅在原生明确确认曲谱不存在或已删除时移除记录。快照失败、过期请求、取消、临时通信错误和未知错误都应保留记录。同步失败时可有限重试，仍失败则安全退出并保留手动打开能力。不得放宽原生序列号校验。
- **修复结果（2026-12-28）。** 在 [crates/library/src/query.rs](../crates/library/src/query.rs) 将 `load_for_playback` 与 `score_meta` 的无记录结果显式映射为「曲谱不存在或已删除。」（与 `STALE_ACTIVATION_ERROR` 及 I/O 错误严格区分）；在 [score-activation.ts](../app/Xianpu.Tauri/src/services/score-activation.ts) 为 `ensureNativeSeqSynced` 增加最多 2 次的有限重试，同步持续失败时安全退出 `restoreStartup` 且不发未同步打开请求、不移除任何记录、保留通信恢复后的手动切曲能力；将候选回退与 `onInvalidCandidate` 彻底解耦，仅在 `isConfirmedMissingScoreError` 命中且未被新意图取代时调用一次 `onInvalidCandidate`，遇到外部序列号推进导致的过期错误时重同步一次优先重试当前候选 B。已在 [tests/score-activation.ts](../app/Xianpu.Tauri/tests/score-activation.ts)（`testR4StartupRestoreNeverPrunesValidRecentOnTransientFailure`）与 [backing/tests.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs) 补齐全部回归并通过。

在[切曲服务测试](../app/Xianpu.Tauri/tests/score-activation.ts)中直接覆盖多候选 `restoreStartup`，同时断言回调、最近列表、会话和原生归属。已有手动点击重试用例无法覆盖启动回退分支。

| 待补回归 | 关闭条件 |
| --- | --- |
| 首次快照失败，随后恢复 | B 不被移除，恢复同步后优先重试 B，成功时不再打开 C |
| 快照持续失败或打开时通信中断 | 不移除任何有效记录，无无限重试，通信恢复后可手动切曲 |
| B 确认不存在，C 有效 | 仅移除 B 一次，成功打开 C，界面和原生均指向 C |
| 同步或重试期间用户主动打开 D | D 保持激活，迟到的启动结果不得覆盖 D 或移除 B、C |

#### R5 · P1-3 · 切曲错误码与最近使用记录保护

- [x] **已修复（2026-12-28）。** R4 已修复临时快照失败导致的误删。本项消除前端对错误文案正则匹配的依赖：由 Rust 曲库与 IPC 明确下发结构化错误码，前端仅凭错误码做业务判定，并兼容旧字符串、未知码与缺字段载荷。
- **复现。** 准备有效曲谱 B、C，快照读取成功。调用 `restoreStartup(["B", "C"])`，让打开 B 的接口拒绝并返回字符串“无法确认曲谱不存在，连接中断”，打开 C 正常。此前错误分类命中子串，触发 `onInvalidCandidate("B")`。预期允许回退到 C，但最近列表保留 B。
- **契约缺口。** [曲库查询](../crates/library/src/query.rs#L131)把目标行缺失转成提示文本，[命令错误转换](../app/Xianpu.Tauri/src-tauri/src/commands/mod.rs#L99)向前端只返回字符串。现有 `CommandErrorKind` 没有专门的曲谱缺失类型。仅给正则加否定词仍会受翻译、上下文和底层数据库文案影响。
- **修复结果（2026-12-28）。**
  1. 在 [crates/library/src/lib.rs](../crates/library/src/lib.rs) 与 [query.rs](../crates/library/src/query.rs) 新增并导出 `ScoreNotFoundError`，仅当查询目标 `songs WHERE id = ?1` 行无结果时返回；伴奏缺失、JSON 损坏、其他查询/表错误与锁冲突均不产出该类型。
  2. 在 [commands/mod.rs](../app/Xianpu.Tauri/src-tauri/src/commands/mod.rs) 与 [commands/library.rs](../app/Xianpu.Tauri/src-tauri/src/commands/library.rs) 新增 `CommandErrorKind::ScoreNotFound`、`IpcErrorCode` 与可序列化载荷 `IpcCommandError { code, message }`，通过 `error.is::<ScoreNotFoundError>()` 保留类型（Rust 侧绝不解析文案推断缺失）；`open_library_score` / `open_score_with_seq` 失败返回 `{ code, message }`（区分 `SCORE_NOT_FOUND`、`STALE_ACTIVATION`、`CANCELLED` 等），成功回包不变。
  3. 在 [ipc-types.ts](../app/Xianpu.Tauri/src/api/ipc-types.ts)、[score-commands.ts](../app/Xianpu.Tauri/src/api/score-commands.ts)、[score-activation.ts](../app/Xianpu.Tauri/src/services/score-activation.ts) 与 [io-errors.ts](../app/Xianpu.Tauri/src/services/io-errors.ts) 落地 `NativeCommandError`、`normalizeIpcError` 与 `formatIpcErrorMessage`，彻底移除 `score-activation.ts` 的文案正则；仅完整载荷且 `code === "SCORE_NOT_FOUND"` 允许移除最近记录，`code === "STALE_ACTIVATION"` 走单次重同步重试，旧字符串、未知码与缺字段载荷均保留记录并输出可读提示（无 `[object Object]`）。
  4. 已在 [ipc-contract-fixtures.json](../app/Xianpu.Tauri/tests/ipc-contract-fixtures.json)、[ipc_contract_tests.rs](../app/Xianpu.Tauri/src-tauri/src/commands/ipc_contract_tests.rs)、[query.rs](../crates/library/src/query.rs)、[backing/tests.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)、[ipc-contract.ts](../app/Xianpu.Tauri/tests/ipc-contract.ts) 与 [score-activation.ts 测试](../app/Xianpu.Tauri/tests/score-activation.ts) 补齐全部四组 R5 专项回归并通过。

**建议实施顺序**

1. 在曲库查询目标曲谱行的分支产生可识别的缺失错误，经[打开命令](../app/Xianpu.Tauri/src-tauri/src/commands/library.rs#L110)保留其类型。仅当请求的曲谱 ID 确认无记录时发出 `SCORE_NOT_FOUND`。关联媒体缺失、其他查询无结果、锁冲突和通信失败均不得映射到此码。避免在 Rust 层再次解析提示文本来推断缺失。
2. 先为 `open_library_score` 定义可序列化的失败载荷，例如 `{ code, message }`。用稳定错误码区分目标缺失、请求过期与用户取消，保留中文提示以及现有成功回包。其他命令可分批迁移。
3. 在[前端命令适配器](../app/Xianpu.Tauri/src/api/score-commands.ts#L55)统一解析结构化错误，兼容旧字符串和未知载荷。仅已识别的目标缺失码允许清理当前候选。旧字符串、未知码和缺字段载荷默认保留记录。检查手动切曲及[伴奏刷新](../app/Xianpu.Tauri/src/hooks/use-score-io.ts#L177)的提示，避免显示 `[object Object]`。

**关闭条件**（在[共享 IPC 样本](../app/Xianpu.Tauri/tests/ipc-contract-fixtures.json)、Rust 命令测试和[切曲回归](../app/Xianpu.Tauri/tests/score-activation.ts)中分别验证）

| 场景 | 预期结果 |
| --- | --- |
| 隔离库中 B 确实不存在，C 有效 | Rust 返回缺失码，前端仅移除 B 一次并激活 C。更换提示语言后结果相同 |
| B 有效，错误包含上述否定句、旧字符串 `Query returned no rows` 或未知码配“曲谱不存在” | 均不触发无效候选回调，B 保留。错误信息仍可读 |
| B 有效，关联媒体缺失或其他数据库查询失败 | 原生端不产生目标曲谱缺失码，最近记录不变 |
| 请求过期、取消或用户抢先打开 D，随后 B 的缺失回包迟到 | 保留 R1 至 R4 的重试上限和请求归属判断，过期流程不得移除 B 或覆盖 D |

### 数据恢复与音频专项

以 v2.0.12 为基线，在 `release` 的 `b0fbea3` 工作区复核。以下记录覆盖之前勾选项尚未验证的路径。R6 使用实际 Rust 曲库与隔离数据库，R7、R8 使用实际前端服务和模拟原生调用，R9 来自源码与 Android 编译警告。未操作日常曲库，未把模拟结果计为设备验收。

| 编号 | 优先级与证据 | 首要验收目标 |
| --- | --- | --- |
| R6 | P0 · 已修复（一级通过） | 目标数据可正常读取后才允许替换当前库 |
| R7 | P0 · 已修复（一级通过） | 区分数据库提交与界面刷新，旧会话及时失效 |
| R8 | P1 · 已补服务层与浏览器回归 | 恢复前保护草稿，恢复期间隔离冲突请求 |
| R9 | P1 · 平台接入已实现，设备行为待验 | 中断原因从平台传到播放协调器，过期事件不触发复播 |
| R10 | P2 · 持续回归 | 将前四项的故障用例纳入已有测试和 CI |

先处理 R6、R7，再基于清晰的恢复阶段推进 R8。R9 可独立实施。每项修复同时提交对应回归用例，R10 负责汇总跨模块场景与 CI 覆盖。

#### R6 恢复前校验曲谱与历史数据

- [x] 拒绝非整数、负值或无法安全递增的修订号，并检查标题、作者、分类和搜索字段可读性。内存 ZIP、文件 ZIP 与本机快照共用检查，失败时保留原库。

**已复现。** 在临时源库创建曲谱，将其 `songs.content_json` 改为无法解析的内容，保持 SQLite 结构完整。导出 ZIP 后恢复到另一个含正常曲谱的隔离库。恢复返回成功，重开后原曲已被替换，导入曲谱也无法打开。再用恢复前自动生成的安全快照回退，原曲重新可读。另一次测试中，含同类损坏数据的手动快照也恢复成功，快照之后新增的正常曲谱随之被替换。未观察到安全快照失效。

- [x] **统一校验入口。** 在[共享暂存库校验](../crates/library/src/validate.rs)统一收口，供[整库备份](../crates/library/src/backup.rs)（导出与恢复）及[本机快照](../crates/library/src/snapshots.rs)共用，在完成必要旧格式迁移后、安装媒体或替换当前库之前执行；保留 SQLite 完整性、外键、大小和媒体摘要检查。
- [x] **逐条验证。** 复用[曲谱读取](../crates/library/src/query.rs)的 `decode_score_row` / `decode_backing_row` / `is_valid_asset_hash` 与[历史事务](../crates/library/src/history.rs)的 `decode_history_snapshot`（单条 16 MiB 有界 zlib 解压），逐行流式验证每首曲谱正文、伴奏元数据与引用、当前 `history_step` 及全部修订快照，合法旧格式与缺省字段继续兼容。
- [x] **失败与提示。** 任一必需记录损坏时中止替换或导出，错误明确指出来源（整库备份 / 本机历史快照 / 源库损坏导出）、失败类别及 `song_id`（及可选 `step`），不记录歌词、音频或完整 JSON；导出失败保留已有备份文件零覆盖。
- [x] **一级关闭条件。** 已在[隔离库故障测试](../crates/library/tests/fault_recovery.rs)补齐 ZIP、桌面路径 ZIP 与本机快照的混合样本（首条正常、次条按正文/伴奏元数据/伴奏引用/损坏 zlib/损坏历史 JSON/无效 `history_step` 逐项损坏）、导出拒绝损坏源库保原备份、失败重开逐项对照及合法旧版 v2 备份恢复后编辑/撤销/重做/重开与安全快照回退回归，全量 `cargo test --locked --workspace` 与 `cargo clippy` 通过。

#### R7 恢复提交与附属数据刷新分开处理

- [x] 待核对期间持续拦截删除、导入、切曲、伴奏绑定、曲库维护和重复恢复。核对失败可再次核对，核对成功后旧回调失效。回归断言删除调用为零、恢复提交仅一次。

**已复现。** 前端会话为 A，模拟原生恢复已提交，随后令 `load_theory_notebook` 失败。[恢复服务](../app/Xianpu.Tauri/src/services/score-activation.ts)的清空回调执行 0 次，会话仍指向 A。[曲库维护入口](../app/Xianpu.Tauri/src/features/library/use-library-maintenance.ts)把原生操作及后续刷新包在同一个等待过程里，后续异常会跳过旧会话清理。

| 阶段 | 发生故障时的处理 | 必须断言 |
| --- | --- | --- |
| 提交前准备、校验或写入明确失败 | 保留当前库与有效会话，解除操作锁，提示原因 | 不触发成功提示，不清空原曲，不启动恢复后的自动选曲 |
| 数据库已提交 | 立即使旧会话及旧请求失效，清理旧播放归属，刷新曲库与快照列表 | 即使新旧库存在相同曲谱 ID，也重新读取内容和修订；旧回包不能写回 |
| 收集本、练功记录或真歌库刷新失败 | 明示“曲库已恢复，部分数据加载失败”，允许单独重试失败项 | 不重复执行恢复，不重复生成安全快照，不把旧缓存写入新库 |
| 原生回包中断，无法判断是否提交 | 暂停依赖旧会话的写入，核对当前库与原生播放对象后再恢复操作 | 不盲目重试覆盖，不凭异常直接判定原库未变 |

- [x] **明确提交结果。** 已统一[Rust 恢复命令](../app/Xianpu.Tauri/src-tauri/src/commands/library.rs)中快照、字节流 ZIP、桌面路径 ZIP 三个入口的返回结构（`LibraryRestoreSnapshotResult` / `LibraryRestoreBackupResult`，含 `committed`、`playbackCleared`、`playbackCleanupWarning`）与提交前错误码 `RESTORE_REJECTED`，同步[共享契约样本](../app/Xianpu.Tauri/tests/ipc-contract-fixtures.json)、双端契约测试及[核心设计](CORE-DESIGN.md)。
- [x] **保留保存顺序。** 已拆分[收集本](../app/Xianpu.Tauri/src/notebook-store.ts)、[练功进度](../app/Xianpu.Tauri/src/drill-progress-store.ts)和[真歌库](../app/Xianpu.Tauri/src/real-song-deck.ts)的提交前刷盘（`prepare*ForRestore`）、提交后立即失效旧缓存（`invalidate*ForRestore`，阻断自动保存与旧写入）及独立重载（`reload*AfterRestore`），并在[设置页备份区](../app/Xianpu.Tauri/src/components/settings-panel.tsx)提供“重试加载失败项”与“核对曲库状态”入口。
- [x] **一级关闭条件。** 已在[切曲与恢复服务测试](../app/Xianpu.Tauri/tests/score-activation.ts)、[真实附属存储隔离测试](../app/Xianpu.Tauri/tests/restore-stores-r7.ts)及[Rust 恢复命令契约测试](../app/Xianpu.Tauri/src-tauri/src/commands/ipc_contract_tests.rs)逐阶段注入提交前失败、提交后播放清理失败、提交后单/多项附属数据刷新失败（含旧缓存 0 写回与仅重试失败项）、同 ID 不同修订重载及回包中断暂停写入与核对恢复，前端与 Rust 全量测试通过（模拟 IPC 与隔离库一级验收；真机/真实窗口仍按需另验）。

#### R8 恢复前的草稿保护与并发控制

**证据边界。** 服务层与前端三个恢复入口（本机快照、桌面 ZIP 路径、Android 内容流 ZIP）已完成锁序改造与草稿保护，并通过服务层单测（`score-activation.ts`、`workspace-concurrency.ts`）及生产构建 Chrome 浏览器回归（设置页实际按钮取消、编辑旧谱、双点单飞、部分刷新失败与重试）；未改动系统文件提供器或原生生命周期，真机系统选择器仍归按需二级专项。

- [x] **核对完整路径。** 已在[曲库维护入口](../app/Xianpu.Tauri/src/features/library/use-library-maintenance.ts)统一三个恢复入口至 `runProtectedRestore`，在进入 `runExclusive` / `trackSwitch` 之前经[工作区草稿](../app/Xianpu.Tauri/src/hooks/use-workspace-drafts.ts)与[工作区控制器](../app/Xianpu.Tauri/src/services/workspace-controller.ts)先检弹窗并刷盘原位歌词草稿，避免编辑队列与恢复锁互锁；恢复场景改用面向整库替换的专用确认与阻断文案。
- [x] **保护用户选择。** 已在[激活服务](../app/Xianpu.Tauri/src/services/score-activation.ts)为 `clearForRestore` 与 `runLibraryRestore` 接入 `beforeSwitch({ current, reason: "restore" })`（在 `trackSwitch` 之前运行），歌词保存失败、拒绝放弃编排或取消最终确认均 0 次调用原生恢复、不丢草稿；通过 `deferArrangementDiscard` 确保未应用的段落编排仅在最终确认通过且获取独占锁后放弃，确认弹窗明确写明替换范围、恢复前安全快照与回退入口。
- [x] **隔离冲突。** 已通过 `restoreInFlightRef` + `scoreActivation.isRestoring()` + 单调 `restoreEpoch` 保证重复确认仅执行一次，恢复期间阻塞/失效排队编辑、导入（含 Android 传入包）、切曲、删除与桌面系统文件打开/剪贴板粘贴（[use-desktop-bridge.ts](../app/Xianpu.Tauri/src/hooks/use-desktop-bridge.ts)、[use-score-io.ts](../app/Xianpu.Tauri/src/hooks/use-score-io.ts)、[use-library-actions.ts](../app/Xianpu.Tauri/src/features/library/use-library-actions.ts)），跨恢复边界的迟到回包由 `restoreEpoch` 丢弃且不覆盖新会话；`createLatestQuery` 无关只读并发保持不变。
- [x] **一级关闭条件。** 已在[切曲与恢复测试](../app/Xianpu.Tauri/tests/score-activation.ts)（`8a`–`8d`）、[工作区并发测试](../app/Xianpu.Tauri/tests/workspace-concurrency.ts)与[生产构建浏览器回归](../scripts/verify-ui-browser.mjs)（Suite 11）覆盖拒绝、失败、锁序无死锁、重复确认单飞、延迟/迟到回包及取消后继续编辑旧谱且无残留忙碌状态。

#### R9 Android 音频中断与恢复策略贯通

**证据边界。** Kotlin 插件、前台服务、Rust Android 桥接、音频协调器与前端生命周期已全链路贯通并移除 `#[allow(dead_code)]` 抑制，在 Windows 主机完成内存音频状态机单测、`cargo clippy --all-targets -- -D warnings` 与 Android 生命周期模拟测试（一级验收）；**尚未运行远端 Android ARM64 CI 与 Android 真机实测**，二级专项保持待验。

- [x] **事件映射。** 已贯通 [PracticePlugin.kt](../app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlugin.kt)、[PracticePlaybackService.kt](../app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlaybackService.kt) → [platform/android/mod.rs](../app/Xianpu.Tauri/src-tauri/src/platform/android/mod.rs) → [coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs) → [platform/android.ts](../app/Xianpu.Tauri/src/platform/android.ts) → [backing.tsx](../app/Xianpu.Tauri/src/components/backing.tsx)，完整区分 `focus-transient`（含 `AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK` 暂停策略，保留焦点请求等待 `AUDIOFOCUS_GAIN`）、`focus-permanent`、`device-disconnected`（前/后台 `ACTION_AUDIO_BECOMING_NOISY`）、`focus-gain`、`background` 与 `background-keep`；由 Rust 协调层单层决策暂停/恢复，前端仅按原生事件同步状态（短时暂停期间保留焦点租约且不重复发令，手动续播时重新向系统申请焦点）。
- [x] **恢复边界。** 按[音频时轴和会话](CORE-DESIGN.md#5-音频时轴和会话)核对 `(score_id, owner, generation)`，仅短时失焦前正在播放且未经历手动暂停、停播、换曲、设备断开或永久失焦的会话可由 `focus-gain` 自动恢复；修复了重复 `TransientFocusLoss` 误清 `ResumeCandidate` 及手动 `pause_backing` 恢复未同步 `backing_playback_generation` 两处边界隐患。
- [x] **一级回归。** 已在[原生播放测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)（`r9_android_interruption_and_focus_gain_end_to_end_matrix`）与[Android 生命周期模拟](../app/Xianpu.Tauri/tests/android-background.mjs)覆盖事件映射、重复短时失焦、乱序/重复 `focus-gain`、用户手动暂停/续播、后台续播开关、伴奏与试听/节拍器并存、位置连续性及前台源停播后闲置设备释放，并移除了 `ResumeCandidate` 上的 `#[allow(dead_code)]` 抑制。
- [ ] **二级专项。** 生产焦点处理变更后运行 Android ARM64 CI，在相关测试设备核对通知中断、耳机拔出、主动暂停和前后台往返。记录实际听感、播放位置及是否意外复播。缺设备时保留专项待验，R6 至 R8 的一级任务可独立关闭。

#### R10 跨模块故障注入与持续回归

| 测试入口 | 最小场景 | 失败时需要定位的结果 |
| --- | --- | --- |
| [隔离库故障测试](../crates/library/tests/fault_recovery.rs) | ZIP 与快照，混合好坏曲谱、损坏历史、错误伴奏元数据、旧库升级 | 找到具体记录和失败阶段，原库重开可用，安全快照可回退 |
| [会话测试](../app/Xianpu.Tauri/tests/score-activation.ts) | 提交前拒绝、提交后刷新失败、回包丢失、相同 ID 不同修订 | 原生调用次数、会话归属、刷新与重试范围 |
| [生产构建浏览器回归](../scripts/verify-ui-browser.mjs) | 从设置页恢复，取消确认、重复确认、单项重载失败后重试 | 对话框状态、可见提示、按钮可用性、旧谱是否仍可编辑 |
| 音频与平台模拟 | 中断、换曲、恢复事件交错，重复焦点通知 | 播放代次、恢复条件、停止次数和资源释放 |

- [x] 全链路回归均基于隔离临时库（`tempfile::tempdir`）与合成样本，通过受控 deferred / 故障回调编排异步顺序、校验失败前后内容/修订/历史/媒体摘要，且零测试故障开关暴露为生产 Tauri 命令（浏览器故障注入仅存在于测试脚手架 [verify-ui-browser.mjs](../scripts/verify-ui-browser.mjs)）。
- [x] 已接入既有 CI 入口（[.github/workflows/ci.yml](../.github/workflows/ci.yml) 的 `npm test`、`npm run build`、`test:ui-browser`（11 组套件）、`cargo clippy --locked --workspace --all-targets -- -D warnings`、`cargo test --locked --workspace` 与依赖/许可检查，以及 [.github/workflows/android-core.yml](../.github/workflows/android-core.yml)），全部本地一级检查通过，远端 CI 与真机专项另按二级证据记录。

### 其余工作逐项复验

下表与 R1 至 R5 合计覆盖总览的十二项。每项通过后同步更新总览，保留尚未验证的平台和入口。

| 项目与已有依据 | 下一步场景 | 通过条件 |
| --- | --- | --- |
| P0-2 · [导入导出与绑定测试](../app/Xianpu.Tauri/tests/score-io-p02.ts) | 重复确认导入，导出 A 期间切 B，绑定文件选择器返回前删除目标或取消授权 | 只入库一次，导出内容属于 A，绑定不写错曲，取消后草稿可继续编辑 |
| P0-3 · [隔离库故障注入](../crates/library/tests/fault_recovery.rs) | 在历史、索引和媒体写入各阶段中断，重开后再从旧备份恢复 | 内容、修订、搜索结果与媒体引用一致，失败后原库可用，恢复成功后可编辑、撤销、再重开 |
| P1-1 · [播放协调器](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs) | 伴奏与示范混音时变速、定位、跨循环，穿插试听及音频焦点丢失 | 同一输出时钟下预备拍首音、游标和循环点一致，旧停止回包不打断新播放 |
| P1-2 · [工作区并发测试](../app/Xianpu.Tauri/tests/workspace-concurrency.ts) | 慢查询乱序返回，同时触发连续编辑、撤销、切曲和写入失败 | 只展示最新查询，冲突写入有反馈，失败后队列可继续，重开内容与最后成功修订一致 |
| P1-3 · [共享 IPC 样本](../app/Xianpu.Tauri/tests/ipc-contract-fixtures.json) | 双端分别读取旧样本，变更必填字段、缺省值、空值和二进制请求头 | 兼容输入往返语义一致，破坏性变化由测试定位到命令和字段 |
| P1-4 · [布局实现](../app/Xianpu.Tauri/src/score.ts) | 同一组合成大谱比较冷启动、局部编辑与全量重排，分别输出屏幕、PNG 和 A4 | 记录同设备耗时和内存差异，换行、和弦锚点与分页符合对应版式，静态导出无编辑态 |
| P1-5 · [功能域测试](../app/Xianpu.Tauri/tests/feature-domains-p15.ts) | 逐个从曲库、写谱、练琴、乐理、分享设置进入并退出，再重复挂载 | 通过公开入口协作，订阅和任务随退出释放，跨页返回无第二份可写会话 |
| P1-6 · [音频模块](../app/Xianpu.Tauri/src-tauri/src/backing/mod.rs) | 反复切歌、取消解码、切换设备、退后台再恢复，分别记录任务、缓存和设备句柄 | 过期任务不能回填缓存，缓存受限，停止后释放所属资源，恢复时不重复创建输出 |
| P1-7 · [曲库命令](../app/Xianpu.Tauri/src-tauri/src/commands/library.rs) | 在隔离库交错运行打开、删除、备份恢复和伴奏刷新，模拟系统文件授权撤销 | 无死锁或部分提交，已删曲不重新激活，权限失败不落库，Android 内容流与 Windows 路径分别验证 |
| P2-1 · [格式兼容样本与边界](#p2-1-领域模型与格式兼容) | 旧口令、JSON、ZIP 与旧库依次导入、编辑、导出、重开，另测未来版本拒绝 | 歌词锚点、复杂 TAB 技法、扩展字段和媒体保真，不支持的版本拒绝写入且源文件不变 |

### 关闭顺序与验收证据

1. **先验证曲库与会话一致性。** 保留 R1 至 R5 回归，按 R6 至 R8 分别验证替换前校验、提交后刷新和草稿保护。R9 独立验证音频中断，R10 汇总各层回归结果。
2. **再复核构建和自动检查。** 修复 R3 后执行 `npm --prefix app/Xianpu.Tauri test`、`npm --prefix app/Xianpu.Tauri run build`、`node --test scripts/check-dependencies.test.mjs`，并运行 `node scripts/check-dependencies.mjs --bundle` 检查本次构建体积。执行 `cargo test --locked --workspace` 与 `cargo clippy --locked --workspace --all-targets -- -D warnings`，分别记录失败项或未运行原因。
3. **按需追加专项。** 仅在变更影响原生行为或设备特有问题时，按[原生验收缺口](#原生验收缺口)核对相应入口。切曲服务和契约的常规回归可在一级关闭，真实输出和平台生命周期另记专项结果。

## 界面走查与优化计划

2026-12-28 在本地生产构建的 Chrome 预览中复现并完成 UI-01 至 UI-07 的前端修复与零依赖生产构建浏览器回归体系建设。全过程保留现有绿色品牌色、暖灰背景、谱面比例、静态导出隔离和桌面快捷键，按[谱面布局与乐手交互准则](ENGINEERING-STANDARDS.md#35-谱面布局与乐手交互准则)调整操作顺序与可用空间。

**证据边界**　已在未改写响应的本地生产构建 Chrome 预览（`1240×760`、`900×620`、`800×600`、托盘 `280×380`，深浅主题）与模拟 Tauri IPC 下完成 UI-01 至 UI-09 自动化回归（`npm --prefix app/Xianpu.Tauri run test:ui-browser`，10 组套件，未知 IPC 单独报错）及前端单元测试、构建、依赖预算、脚本测试、Rust 测试与 Clippy 验收；UI-10 已于 2026-12-28 在 PR #108 远端 GitHub Actions（[CI Build #52324265526](https://github.com/li-songbai/StringNote/actions/runs/52324265526)）实际跑通。尚未在本机执行 Windows WebView2 原生窗口（125%/150% 系统 DPI、真实系统托盘与真实音频输出）及 Android 真机/签名 APK 实测，相关真机项保持待验收状态。

| 编号 | 优先级与状态 | 交付目标 | 建议顺序 |
| --- | --- | --- | --- |
| UI-01 | P0 · 已修复（一级通过） | 主窗口、托盘可交互，加载失败可重试 | 已完成；含真实挂载与浏览器冷启动回归 |
| UI-02 | P1 · 已完成（一级通过） | 统一导航、字号、按钮及焦点样式 | 已完成；通过深浅主题与目标尺寸校验 |
| UI-03 | P1 · 已完成 | 练功首屏能确认当前练习并直接开始 | 已完成；800×600 与 900×620 首屏验证通过 |
| UI-04 | P1 · 已完成 | 写谱、练琴的首要操作随曲库与选曲状态变化 | 已完成；五类状态与独立节拍器验证通过 |
| UI-05 | P1 · 已完成（一级通过） | 窄窗收纳低频操作，保留谱面与播放控制 | 已完成；跨断点收纳与末行可达验证通过 |
| UI-06 | P2 · 已完成（一级通过） | 弹窗、菜单、通知与键盘焦点一致 | 已完成；含关窗首次空格守卫与嵌套单层 Esc |
| UI-07 | P2 · 浏览器回归已建立（一级通过） | 固定样本和尺寸，持续检查遮挡及交互 | 已落地 `scripts/verify-ui-browser.mjs` |
| UI-08 | P1 · 已完成（一级通过） | 窄窗选曲后为谱面腾出空间，尊重手动侧栏偏好 | 已完成；600px/664px 迟滞断点与 800×600 实测通过 |
| UI-09 | P1 · 已完成（一级通过） | 练琴主操作随播放来源变化，减少底栏拥挤 | 已完成；四类播放源与紧凑收纳深浅主题通过 |
| UI-10 | P2 · 已完成（远端 CI 通过） | 在 CI 中运行现有生产构建浏览器回归 | 已在 PR #108 远端 CI（`52324265526`）跑通全部 10 组套件 |
| UI-11 | P2 · 二级专项清单 | 按变更选择 Windows 高 DPI、Android 手机或平板 | 独立跟踪，不作为 UI-01 至 UI-10 日常完成条件 |

### UI-01 主窗口与托盘白屏

- [x] **复现。** 在应用目录执行 `npm run build`，用 `npx vite preview --host 127.0.0.1` 提供构建产物。用全新浏览器上下文分别冷启动 `/` 与 `/?tray=1`，确认修复前 `#root` 均为空白。
- **观察。** 主界面相关资源已成功返回，`#root` 仍为空。仅给懒组件创建位置加计数后，约 2.2 秒累计 12,674 次，约 3.4 秒累计 24,836 次。托盘入口也持续空白。计数反映组件创建次数，不能解释为网络下载次数。临时将引用保留到挂起子树之外后，主界面可见。
- **代码定位。** [入口](../app/Xianpu.Tauri/src/main.tsx)的主窗口与托盘都用 `fallback={null}`。[lazyWithRetry](../app/Xianpu.Tauri/src/components/lazy-module-boundary.tsx)在首次挂载的组件内用 `useMemo` 构造 `React.lazy`。首次渲染挂起后，重试可能重新创建懒组件，重复进入等待。现有[动态导入重试逻辑](../app/Xianpu.Tauri/src/services/lazy-module.ts)只处理加载函数抛错，无法覆盖成功加载后一直未挂载的路径。
- [x] **修复。** 将同一次加载尝试的懒组件引用改为按每个 `LazyModuleBoundary` 实例隔离保存在渲染 fiber 之外的 `WeakMap` 中，普通重渲染与未提交挂起均复用同一引用，仅手动重试替换当前边界实例；保留按需拆包与有限自动重试，补充 [lazy-module-mount.tsx](../app/Xianpu.Tauri/tests/lazy-module-mount.tsx) 单元测试。
- [x] **用户反馈。** 慢加载时在主窗口与托盘分别提供 `LazyLoadingState` 轻量进度状态（托盘按紧凑尺寸展示）；失败后显示模块名称、可读错误文案（避免 `[object Object]`）和键盘可达的自动聚焦重试按钮。
- [x] **一级验收。** 浏览器生产构建冷启动 `/` 与 `/?tray=1`、空闲稳定性、单次失败自动恢复、持续失败手动重试及应用内 7 类懒加载入口开关复开均已由 `scripts/verify-ui-browser.mjs` 验证通过。原生场景另见 UI-11。

### UI-02 导航、字号与操作层级

- [x] **先量测。** 在 1240×760、900×620 与托盘 280×380 下核对[顶部栏与工作区导航](../app/Xianpu.Tauri/src/components/studio-header.tsx)、[曲库侧栏](../app/Xianpu.Tauri/src/components/library-sidebar.tsx)、[托盘菜单](../app/Xianpu.Tauri/src/components/tray-menu.tsx)与[共享按钮](../app/Xianpu.Tauri/src/components/ui/button.tsx)，补齐小于 24×24px 的点击目标（含托盘节拍器与调速按钮、顶栏切歌/清筛按钮及底栏缩放翻页按钮）。
- [x] **统一规则。** 复用设计令牌区分主次操作，统一撤销/重做/导出/调速等禁用原因提示；中宽窗口保留工作区名称展示；为导航与曲库选中项同步提供左侧色条、背景色、边框与字重标识及一致的 `:focus-visible` 焦点环。
- [x] **一级验收。** 深浅主题辨识度、键盘顺序、长中英文曲名截断与提示、无重叠点击区域及不改动谱面/打印字号已通过浏览器生产构建校验。原生场景另见 UI-11。

### UI-03 练功首屏与指板布局

**观察。** 900×620 时指板、调号、音阶、指法、模式和目录占据主要空间，训练控制接近窗口底边。800×600 时首屏只看到练习目录上部，当前练习和开始按钮落在首屏外。重点检查[练功内容](../app/Xianpu.Tauri/src/components/theory-drill.tsx)、[指板工作区](../app/Xianpu.Tauri/src/components/theory-studio.tsx)和[布局样式](../app/Xianpu.Tauri/src/components/theory-studio.css)中的容器宽度与短窗口规则。

- [x] **调整顺序。** 练功首屏直接展示当前练习标题、目标提示、建议/最高 BPM 与「开始跟练」/调速主控制；短窗口下默认折叠低频的「调号/把位」参数条与「谱面参数」条，保留顶部调号/把位摘要与一键展开。
- [x] **分配空间。** 宽窗（≥900×620）保持目录与练习区并排并明确独立滚动归属（`overscroll-behavior-y: contain`）；窄窗（如 800×600）将练习目录收为顶部可搜索的「切换练习」折叠抽屉，选中后自动收起回到当前练习；紧凑指板统一弦高保证 CAGED/3NPS 对齐且工作区无横向溢出。
- [x] **关闭条件。** 已在浏览器生产构建验证 800×600 首屏无需滚过目录即可确认当前练习并点击「开始跟练」，900×620 并排切课、切换指板视图与缩放窗口不重置当前练习且弦线品位对齐、无横向溢出。

### UI-04 写谱与练琴空状态

**观察。** 空曲库时顶部、侧栏与[欢迎页](../app/Xianpu.Tauri/src/components/studio-welcome.tsx)重复提供新建或导入。切到练琴后仍显示写谱引导，同时出现完整[练琴控制栏](../app/Xianpu.Tauri/src/components/practice-dock.tsx)。从[工作区渲染分支](../app/Xianpu.Tauri/src/app.tsx)区分以下状态，优先保留熟悉的菜单和快捷键。

| 状态 | 首要操作 | 验收重点 |
| --- | --- | --- |
| 写谱且曲库为空 | 突出新建或导入，另一项作为次操作 | 侧栏说明曲库用途，避免与中央重复整套引导 |
| 已有曲谱但未选中 | 打开曲库或继续最近曲谱 | 侧栏收起时仍能选曲，最近项失效时按 R4、R5 安全回退 |
| 练琴且无可用曲谱 | 引导导入或选曲，保留可独立使用的节拍器 | 不显示无目标的曲谱播放、定位和循环操作，独立工具仍能停止 |
| 恢复中、加载失败或搜索无匹配 | 分别显示进度、重试或清除筛选 | 不误报空库，不重复导入，不闪现错误的欢迎页 |
| 已选中曲谱 | 显示谱面，练琴时突出播放与暂停 | 切歌、清空选曲、删除最后一首后状态正确，旧回包不恢复失效控制栏 |

- [x] **关闭条件。** 已实现上述五类状态分支：曲库空态去除侧栏重复按钮改为用途说明，无曲谱时隐藏底栏缩放控件，练琴无曲谱时展示练琴专属空状态并在 `PracticeDock` 仅保留可独立启停的节拍器、节拍器音量与调音器；曲库加载中、受控读取失败重试与筛选无匹配状态均已通过浏览器回归验证。

### UI-05 窄窗与控制栏适配

- [x] **工具栏收纳。** [写谱工具栏](../app/Xianpu.Tauri/src/components/compose-toolbar.tsx)通过 `ResizeObserver` 按实际可用宽度在窄容器下自动将「排版与分页」控件收纳进「更多」菜单并精简次级标签，拖动侧栏或跨断点缩放时不出现重复控件或重叠，同时隐藏窄窗和弦条冗余横向滚动条。
- [x] **谱面与底栏。** 校准[练琴样式](../app/Xianpu.Tauri/src/styles/practice-dock.css)与[谱面样式](../app/Xianpu.Tauri/src/styles/score-paper.css)的窄窗防溢出、`scroll-padding-bottom` 末行避让与页头换行；屏幕适配改动严格不进入 PNG 与 A4 导出路径。
- [x] **一级布局验收。** 桌面键盘/鼠标工作流与跨尺寸无横向溢出已通过浏览器生产构建验证。原生场景另见 UI-11。
- [x] **关闭条件。** 1240×760 → 900×620 → 800×600 连续跨断点验证无横向溢出、工具栏无重叠、多页谱末行完整滚入视口且位于底栏之上。

### UI-06 弹窗、菜单和反馈

- [x] **抽查入口。** 核对[通用弹窗](../app/Xianpu.Tauri/src/components/studio-dialog.tsx)、[抽屉](../app/Xianpu.Tauri/src/components/studio-drawer-dialog.tsx)、[选择器](../app/Xianpu.Tauri/src/components/studio-select.tsx)、[调号选择](../app/Xianpu.Tauri/src/components/score-header.tsx)及[通知容器](../app/Xianpu.Tauri/src/components/ui/sonner.tsx)，使矮窗操作区吸底可达，移除下拉关闭动画导致的焦点滞留。
- [x] **键盘与触控。** 补齐 `StudioDialog` 与桌面 `StudioInspector` 焦点进入与回退，修复原生 `dialog.close()` 同步回焦后首次按空格误重触旧触发按钮的问题，修复嵌套下拉与门户菜单单层 `Esc` 关闭，确保输入框内空格不触发播放。
- [x] **一级验收。** 800×600 矮窗确认/取消可达、嵌套单层 `Esc`、关窗后首次空格防重触、输入框空格隔离、连续同错 2.5s 去重、取消操作不报错及练琴态通知避开底栏与顶栏均已通过浏览器回归验证。原生场景另见 UI-11。

### UI-07 持续回归与交付

| 环境 | 固定场景 | 必查结果 |
| --- | --- | --- |
| 浏览器生产构建 | 主窗口与托盘冷启动、模块失败与重试 | 已自动化覆盖（`scripts/verify-ui-browser.mjs`） |
| 桌面 1240×760 与宽屏 | 空库、长曲名、多页写谱、练琴、练功、指板、设置 | 已自动化覆盖并人工核对截图 |
| 桌面 900×620 与 800×600 | 目录收放、侧栏切换、练习启动、二级弹窗 | 已自动化覆盖并人工核对截图 |
| Windows 可见窗口 | 125% 与 150% DPI、物理键盘、托盘、真实音频 | 二级按需验证，见 UI-11 |
| Android 手机与平板 | 横竖屏、分屏、软键盘、返回键、前后台 | 二级按需验证，正式签名 APK 归三级 |

- [x] **自动化。** 已补齐真实 React 挂载单测（`app/Xianpu.Tauri/tests/lazy-module-mount.tsx`）与零依赖 Chrome CDP 生产构建回归脚本（`scripts/verify-ui-browser.mjs`，`npm --prefix app/Xianpu.Tauri run test:ui-browser`），内置固定合成样本、深浅主题、多视口断言、严格未知 IPC 报错与可选截图输出。
- [x] **一级验收通过。** 浏览器生产构建、前端测试、依赖预算、脚本测试与 Rust/Clippy 已通过。浏览器 CI 接入由 UI-10 跟踪，原生专项由 UI-11 跟踪，发布材料按三级核验。

## 界面复验后的改进计划

2026-12-28 复验时，前端测试、生产构建和 8 组浏览器回归均通过。800×600 的练功页已能直接开始练习，900×620 的练琴页末行能滚到底栏上方。下一轮保留这些结果，重点验证谱面是否便于阅读、演奏时能否迅速找到正确操作。以下尺寸均为浏览器视口，样本来自模拟 IPC 和合成曲库。

### UI-08 窄窗写谱与曲库侧栏

**复现与基线。** 用多曲样本在 800×600 写谱页打开含歌词、和弦和六线谱的同一首歌，使用“适应”缩放。保持窗口、曲谱和主题不变，仅切换曲库侧栏。两次测量如下，数字用于同条件对照，不作为所有曲谱的固定阈值。

| 侧栏状态 | 状态栏缩放 | 谱面画布可见宽度 |
| --- | --- | --- |
| 展开 | 52% | 约 437 CSS 像素 |
| 收起 | 81% | 约 680 CSS 像素 |

**改造入口。** 在[工作区导航](../app/Xianpu.Tauri/src/hooks/use-workspace-navigation.ts)协调布局偏好与临时收起，由[应用工作区](../app/Xianpu.Tauri/src/app.tsx)提供选曲结果，复用[侧栏开关](../app/Xianpu.Tauri/src/components/studio-header.tsx)。现有检查器打开时也会临时收起侧栏，需统一处理两种收起原因，避免关闭检查器时意外展开曲库。

- [x] **触发时机。** 在[曲库布局纯状态机](../app/Xianpu.Tauri/src/platform/library-layout.ts)中以编辑区可用宽度为判定基准：标准 840px 谱纸扣除窄窗导航轨（56px）、侧栏默认宽（244px）与舞台边距（60px）后，在 800×600（可用 440px ≈ 52%）与 900×620（可用 540px ≈ 64%）均显著挤压谱面；设定进入挤压阈值 `< 600px`、退出阈值 `>= 664px`（64px 迟滞防抖）。仅在 `applyOpenedUi` 确认曲谱真实激活且当前处于窄窗挤压态时自动临时收起；未选曲、搜索筛选、取消切换、打开失败与过期回包均不触发收起。800×600 自动收起后默认适应缩放由 50% 提升至 80%。
- [x] **用户优先。** 在[工作区导航](../app/Xianpu.Tauri/src/hooks/use-workspace-navigation.ts)将 `userLibraryOpen`、`collapsedByInspector`、`collapsedByNarrowCompose` 与 `manualOverrideInNarrowCompose` 独立建模：关闭检查器只解除检查器原因而不误开窄窗自动收起的侧栏；窄窗下手动展开或拖动分隔条后，连续切歌、编辑与重渲染均保留用户选择；回到宽窗仅恢复自动收起的侧栏，不重开用户主动关闭的侧栏。
- [x] **保护编辑状态。** 收起不卸载搜索词、分类筛选与编辑状态，仅在焦点位于隐藏侧栏内时回退到谱面滚动容器；适应模式随画布宽度重算，手动缩放值保持不变；工具栏「曲库」按钮与快捷键随时可重新展开；Android 单栏导航继续由 `librarySlotForLayout` 隔离不受影响。已补充纯单测（[android-overlay.mjs](../app/Xianpu.Tauri/tests/android-overlay.mjs)）及浏览器回归 `UI-08` 套件验证。

| 待补浏览器用例 | 通过条件 |
| --- | --- |
| 800×600 初次选曲、启动恢复、从曲库切到另一首 | 默认适应模式下谱宽接近同窗口手动收起的对照值，曲名、歌词与和弦可辨；同一激活只调整一次布局 |
| 手动展开后切歌，打开再关闭检查器，拖动分隔条 | 手动选择优先，无闪烁或焦点丢失；侧栏内仍能定位当前曲 |
| 800×600 → 900×620 → 1240×760 → 窄窗 | 宽窗恢复原偏好，手动缩放不被重置，当前小节仍可见，页面无整体横滚 |
| 取消切歌、删除最后一首、搜索无匹配 | 取消时当前谱面和侧栏不变；空库与无匹配提供各自的返回或新建入口 |

### UI-09 练琴底栏的主操作与收纳

**现象。** 900×620 多页谱页面已能完整显示末行，但滚屏、试听、节拍器、声音、伴奏、曲单、全屏、更多、编辑和退出集中在同一行。演奏中应能一眼判断正在控制的对象和停止方式。先核对[练琴控制栏](../app/Xianpu.Tauri/src/components/practice-dock.tsx)、[伴奏控制](../app/Xianpu.Tauri/src/components/backing.tsx)、[底栏样式](../app/Xianpu.Tauri/src/styles/practice-dock.css)与[快捷键处理](../app/Xianpu.Tauri/src/hooks/use-workspace-shortcuts.ts)。

| 当前状态 | 优先显示 | 操作边界 |
| --- | --- | --- |
| 未选曲 | 选曲、导入、独立节拍器 | 保留 UI-04 空状态，正在运行的节拍器始终可停止 |
| 有谱无伴奏 | 开启或暂停滚屏、速度 | 明确无声滚屏与段落试听的区别，不把无声操作标为播放伴奏 |
| 已绑定伴奏 | 播放、暂停或继续、定位与当前进度 | 预备拍、缓冲、播放和暂停有可辨识反馈，不能因重复点击启动两路播放 |
| 六线谱试听或循环练习 | 当前试听对象及停止入口、循环状态 | 音源切换遵循已有共存规则，旧回包不能改写当前按钮状态 |

- [x] **分层收纳。** 在[练琴控制栏](../app/Xianpu.Tauri/src/components/practice-dock.tsx)、[伴奏控制](../app/Xianpu.Tauri/src/components/backing.tsx)与[底栏样式](../app/Xianpu.Tauri/src/styles/practice-dock.css)建立左侧主运控组（`.practice-dock-lead`）与右侧次级工具组（`.practice-dock-secondary`）：无声滚屏明确标为「开始滚屏 / 暂停滚屏」，混合态以「滚屏 | 六线谱」切换主源并区分「试听谱段 / 试听六线谱 / 暂停试听 / 继续试听 + 停止六线谱试听」，伴奏态明确标为「播放伴奏 / 暂停伴奏 / 继续伴奏 + 停止」；通过 `ResizeObserver`（`< 920px` 紧凑态）将重复的「绑定伴奏」与行内「改谱」收纳进「更多（`...`）」菜单并将声音按钮转为带静音圆点的图标按钮。
- [x] **交互一致。** 紧凑切换与视口跨断点调整仅变更可见呈现，不卸载 `<Metronome>` 与 `<Backing>`，不重启音频或丢失循环点与进度，不新增 UI 播放时钟；保留空格快捷键、输入框/菜单/弹窗屏蔽及独立节拍器启停路径。
- [x] **一级验收。** 已在浏览器回归 `UI-09` 套件覆盖 800×600、900×620、1240×760 深浅主题（含无伴奏滚屏、六线谱试听启停与跨缩放零重启断言、伴奏播放/空格暂停/停止与命令次数校验、主按钮中心可点击、更多菜单展开后末行仍可滚至底栏上方），并人工核对浅色紧凑与深色伴奏截图。本次未修改原生音频引擎输出路径，真机试听仍归 UI-11 按需抽检。

### UI-10 将生产构建浏览器回归接入 CI

**现状。** [前端脚本](../app/Xianpu.Tauri/package.json)已提供 `test:ui-browser`，普通 `npm test` 包含懒加载挂载测试，但不会执行这 8 组浏览器用例。复验时 [Windows CI](../.github/workflows/ci.yml) 和 [Tauri CI](../.github/workflows/tauri-ci.yml) 均未调用浏览器回归。

1. **保证干净检出可运行。** 确认[挂载测试](../app/Xianpu.Tauri/tests/lazy-module-mount.tsx)和[浏览器脚本](../scripts/verify-ui-browser.mjs)随代码纳入版本控制。复验时两者仍未跟踪。不要提交日常曲库、临时浏览器配置、日志或截图。
2. **复用已有构建。** 优先在 Windows 前端任务的 `npm run build` 成功后运行，直接使用该次生成的 `dist`。确认前端源码、样式、测试、浏览器脚本和相关工作流单独变化时能触发任务，检查现有范围过滤逻辑，避免两个工作流重复跑同一套检查。
3. **明确运行环境。** 从仓库根执行 `npm --prefix app/Xianpu.Tauri run test:ui-browser -- --screenshots ../../artifacts/ui-browser`。npm 在应用目录执行脚本，截图输出至仓库根目录下的 `artifacts/ui-browser`。记录 Node、Chrome 或 Edge 版本，必要时使用脚本支持的 `CHROME_PATH`。沿用隔离临时配置和模拟 IPC，设置任务超时并在失败后释放浏览器与本地服务。
4. **让失败可诊断。** 浏览器缺失、启动失败、未知 IPC、断言失败或超时均应明确报错并返回非零状态。失败时保留用例名、视口、主题、错误和可用截图作为 CI 附件。截图只能来自合成样本，不能通过跳过测试或忽略退出码让任务通过。

- [x] **关闭条件（远端 CI 已验证通过）。** 已将 [lazy-module-mount.tsx](../app/Xianpu.Tauri/tests/lazy-module-mount.tsx) 与 [verify-ui-browser.mjs](../scripts/verify-ui-browser.mjs) 纳入版本控制；在 [Windows CI](../.github/workflows/ci.yml) 的 `npm run build` 之后复用当次 `dist` 接入 `npm --prefix app/Xianpu.Tauri run test:ui-browser -- --screenshots ../../artifacts/ui-browser`（超时 5 分钟，记录 Node 与 Chrome/Edge 版本，失败时以 `actions/upload-artifact@v4` 上传合成样本截图），并在 [.gitignore](../.gitignore) 忽略 `/artifacts/`、在 [ci-release-scope.test.mjs](../scripts/ci-release-scope.test.mjs) 锁定脚本改动触发范围，避免在旧 `tauri-ci.yml` 重复执行。本地已通过全部 10 组回归与 `--inject-failure blank` / `--inject-failure occluded` 故障注入非零失败演练；2026-12-28 已在 PR #108 远端 GitHub Actions（[CI Build #52324265526](https://github.com/li-songbai/StringNote/actions/runs/52324265526) `Production build browser UI regression`）实际通过。

### UI-11 Windows 与 Android 原生验收

**二级专项清单，按需选取。** UI-11 独立记录设备证据，不作为 UI-01 至 UI-10 日常优化的前置条件。仅调整通用布局、字号或按钮时，完成一级即可关闭。修改系统缩放适配、原生托盘、软键盘或后台音频行为时，选取下表对应行，无需同时跑完所有平台。

**准备。** 复用[原生验收缺口](#原生验收缺口)和[功能验收](FUNCTIONAL-ACCEPTANCE.md)。使用同一组合成样本，包括空库、长标题、多页歌词和弦谱、复杂 TAB、可播放的测试伴奏。Windows 以 `XIANPU_TAURI_DATA_DIR` 指向隔离目录，Android 使用专用测试环境的应用私有目录。不要在日常曲库上执行覆盖升级或恢复。

| 验收环境 | 实际操作 | 通过条件 |
| --- | --- | --- |
| Windows WebView2，125% / 150% 系统缩放 | 分别冷启动，打开托盘菜单、隐藏和唤起，调整窗口宽度，切换深浅主题 | 无白屏、空托盘、图标裁切或点按偏移。记录实际内容区尺寸，不用浏览器缩放代替系统 DPI |
| Windows 物理键盘与音频设备 | 选曲、编辑歌词、打开二级菜单、逐层 Esc、回到谱面按空格；播放时切全屏和收放侧栏 | 焦点返回正确，空格只触发预期动作，草稿保留，播放不重复、不意外中断，游标与声音同步 |
| Android 手机，竖屏与横屏 | 曲库选歌、编辑末行、呼出软键盘、切换弹窗、系统返回、旋转屏幕 | 当前输入与确认按钮可达，底栏避开安全区，返回只关闭最上层，旋转不丢输入或重复提交 |
| Android 平板，横屏与分屏 | 拖动分屏边界，切换目录、指板与练功，播放中切后台再返回 | 单栏与双栏过渡无抖动，练习状态、选曲和定位保留，音频焦点变化符合既有规则 |

- [ ] **分项记录。** 每项标注提交或构建标识、设备与系统、窗口尺寸或 DPI、样本、步骤、结果、未测范围。发现差异时附脱敏画面和复现路径。设备不可用时明确列为待验，Windows、手机、平板分别关闭。
**三级发版另验。** Android ARM64 CI、模拟环境、调试包与正式签名 APK 分别留证。按[发布手册](RELEASING.md)核验签名、冷启动、同签名覆盖升级及 16 KiB 对齐，结果记入发布验收。

**每批收尾。** UI-08、UI-09 按一级补齐各自的浏览器用例和画面对照；UI-10 单独记录远端 CI 结果。按[三级验收](#每批如何验收)更新任务状态，专项只跟踪实际涉及的设备与入口。用户可见流程变化同步核对使用指南、功能说明和官网截图。

## 大型组件与服务拆分计划（A1–A9）

沿用[按需拆分代码](#按需拆分代码)中 P1-5 的功能域与过渡入口。前一轮已建立入口，本轮继续把组件内部的业务规则、副作用和视图分开。以能独立测试、修改一项功能时不用同时理解其他流程为完成依据。A1–A9 代码拆分与一级自动化验证已在 `release` 分支完成（未新增任何 npm/Cargo 依赖），涉及系统托盘、物理声卡与 Android 真实音频焦点的二级专项仍按证据边界单列待实机验证。

### 基线与执行顺序

本轮拆分前对主要源码做静态统计，排除独立测试文件后有 16 个文件达到 1000 行，部分 Rust 文件含内联测试；TypeScript 语法树中有 9 个函数达到 800 行，其中 6 个超过 1000 行。下表记录各批拆分前后的函数/实现跨度变化（TS 含 JSX，Rust 仅统计非测试实现行）。P0 表示本轮优先治理，单凭规模不阻塞发版。

| 批次 | 优先级 | 拆分前 → 拆分后入口跨度 | 拆分后由入口保留的职责 |
| --- | --- | --- | --- |
| A1 | P0 | [App](../app/Xianpu.Tauri/src/app.tsx) 1795 → **509**（`useEffect` 14 → **3**） | 装配工作区、共享会话和平台能力 |
| A2 | P0 | [TheoryDrill](../app/Xianpu.Tauri/src/components/theory-drill.tsx) 1544 → **411**（`useEffect` 27 → **9**） | 组合练习流程、指板与谱面 |
| A3 | P0 | [TheoryStudio](../app/Xianpu.Tauri/src/components/theory-studio.tsx) 1409 → **445**（`useEffect` 14 → **6**）；`compileLickSteps` 227 → **8** | 组合课程、题目与试听 |
| A4 | P0 | [Backing](../app/Xianpu.Tauri/src/components/backing.tsx) 1384 → **207**（`useEffect` 14 → **4**，已移出基线） | 绑定当前曲谱和播放控制界面 |
| A5 | P1 | [PaperEditor](../app/Xianpu.Tauri/src/components/paper-editor.tsx) 1159 → **230**、[TabEditor](../app/Xianpu.Tauri/src/components/tab-editor.tsx) 1038 → **260**（`useEffect` 14 → **7**，均移出基线） | 各自的编辑上下文与工具装配 |
| A6 | P1 | [createScoreActivation](../app/Xianpu.Tauri/src/services/score-activation.ts) 950 → **39**（已移出基线） | 统一会话、请求顺序与操作仲裁 |
| A7 | P2 | [SettingsPanel](../app/Xianpu.Tauri/src/components/settings-panel.tsx) 876 → **127**、[PracticeDock](../app/Xianpu.Tauri/src/components/practice-dock.tsx) 806 → **154**（均移出基线） | 设置导航与练琴底栏布局 |
| A8 | P2 | Rust 非测试实现：`audio/lib.rs` 738 → **313**、`soundfont.rs` 999 → **440**、`lyric_edit.rs` 1380 → **417**、`tab.rs` 1210 → **398**（全部移出基线） | 对外接口、领域约束与错误语义 |
| A9 | 持续 | 复杂度基线 **55 TS / 17 Rust → 48 TS / 13 Rust**；存量类型循环 **2 → 1**；0 违规 / 0 新增预警 | 提醒新增复杂度，保护依赖方向 |

**实施顺序。** 先用 A9 的统计口径记录基线，再做 A1 的布局和弹窗。A2、A3 先后验证练功与课程间的状态归属，A4 独立验证播放。A5 两个编辑器分批交付。A6 单独调整会话事务，避免与 A1 的工作区接线同时变更。A7、A8 可按功能独立推进，最后复查 A9 的误报和依赖变化。

**每批做法。** 先为现有行为补一个正常路径和一个失败、取消或迟到路径，再提取纯逻辑、界面、异步协调。每次只迁移一项职责，保留旧导出直至调用方全部迁走。沿用现有 `features/`、`hooks/` 和 `services/`，不复制状态源、不向子组件透传整个工作区、不把整段业务搬进一个同等规模的 Hook。涉及 Core 契约时同步[核心设计指南](CORE-DESIGN.md)（本轮重构保持既有 Core/IPC/持久化契约与公开入口不变，未机械改写核心契约正文）。

### A1 工作区装配

- [x] 提取主工作区布局（[workspace-shell-layout.tsx](../app/Xianpu.Tauri/src/components/workspace-shell-layout.tsx)、[workspace-main-stage.tsx](../app/Xianpu.Tauri/src/components/workspace-main-stage.tsx)、[workspace-inline-slots.tsx](../app/Xianpu.Tauri/src/components/workspace-inline-slots.tsx)）与弹窗宿主（[workspace-overlay-host.tsx](../app/Xianpu.Tauri/src/components/workspace-overlay-host.tsx)）；布局只接收视图、可见状态和事件，弹窗宿主统一处理打开、关闭与焦点归还。
- [x] 迁移剩余内联事件与副作用至 [workspace-actions.ts](../app/Xianpu.Tauri/src/features/library/workspace-actions.ts) 与 `hooks/{use-workspace-notices,use-workspace-theme-audio,use-startup-probes,use-library-list-scroll,use-workspace-practice,use-workspace-compose-actions,use-workspace-coordinator}.ts`；共享会话与资源协调器只创建一次，视图切换不重复注册监听（`App` 1795 → 509 行，`useEffect` 14 → 3）。
- [x] **一级验收已通过。** [workspace-concurrency.ts](../app/Xianpu.Tauri/tests/workspace-concurrency.ts) 新增 `testWorkspaceShellActionsAndVisibilityA1`，[verify-ui-browser.mjs](../scripts/verify-ui-browser.mjs) 通过冷启动、托盘路径（模拟）、写谱/练琴/设置往返、Esc 逐层关闭与焦点归还、窄窗侧栏与未保存歌词回归。
- [ ] **二级专项待实机验证。** Windows 原生系统托盘唤起/隐藏与真实物理键盘回归（归入 UI-11 实机项）。

### A2 练功流程

- [x] 播放准备取消或抛错时复位运行和加载状态，不登记练习进度。初始化输出或节点失败时关闭已创建的音频上下文。过期请求的错误不得停止新一轮播放。故障用例见 [练功控制器测试](../app/Xianpu.Tauri/tests/feature-domains-p15.ts)。

- [x] 在 `features/theory` 下拆分练习站/选区/进度模型（[drill-model.ts](../app/Xianpu.Tauri/src/features/theory/drill-model.ts)）、四步播放生命周期（[drill-playback.ts](../app/Xianpu.Tauri/src/features/theory/drill-playback.ts) 与 [use-drill-playback.ts](../app/Xianpu.Tauri/src/features/theory/use-drill-playback.ts)：准备练习数据 → 等待指板与时间线就绪 → 启动播放器 → 停止与资源释放）、导出隔离（[use-drill-export.ts](../app/Xianpu.Tauri/src/features/theory/use-drill-export.ts)）与自定义练功组合（[use-drill-workout.ts](../app/Xianpu.Tauri/src/features/theory/use-drill-workout.ts)）。
- [x] 拆分 [drill-directory.tsx](../app/Xianpu.Tauri/src/components/drill/drill-directory.tsx)、[drill-toolbar.tsx](../app/Xianpu.Tauri/src/components/drill/drill-toolbar.tsx)、[drill-score-panel.tsx](../app/Xianpu.Tauri/src/components/drill/drill-score-panel.tsx)，工具栏/选区仅发出用户意图，PNG 与练习册 PDF 共用冻结练习数据且不改动当前进度（`TheoryDrill` 1544 → 411 行，`useEffect` 27 → 9）。
- [x] **一级验收已通过。** [feature-domains-p15.ts](../app/Xianpu.Tauri/tests/feature-domains-p15.ts) 新增 `testDrillFlowAndPlaybackLifecycleA2`，覆盖连续切站、预备拍中停止与取消清理、循环中变速、退出重进、进度单次记账及导出前后选区/指板不变；浏览器 UI 回归全通。

### A3 乐理工作台

- [x] 拆分课程导航、指板交互、控制条与工作台视图（`components/theory/{fretboard-geometry.ts,theory-fretboard-view.tsx,theory-board-controls.tsx,theory-workbench-stage.tsx}`）及和弦指法试听 Hook（[use-theory-audition.ts](../app/Xianpu.Tauri/src/features/theory/use-theory-audition.ts)），复用现有 `theory-session.ts` 出题/判分/切课单调门控（`TheoryStudio` 1409 → 445 行，`useEffect` 14 → 6）。
- [x] 将 [theory-licks.ts](../app/Xianpu.Tauri/src/theory-licks.ts) 的纯素材定义与编译逻辑拆分为 [theory-lick-compiler.ts](../app/Xianpu.Tauri/src/theory-lick-compiler.ts)（`compileLickSteps` 227 → 8 行），保留全部乐句 ID、顺序与旧练习记录引用，并彻底消除 `theory-drill.ts <-> theory-licks.ts` 存量类型循环。
- [x] **一级验收已通过。** [feature-domains-p15.ts](../app/Xianpu.Tauri/tests/feature-domains-p15.ts) 新增 `testTheoryStudioAuditionAndLickCompilerA3`，覆盖快速换课过期回包丢弃、重复答题单次记分、停止试听清理，以及全部 30+ 乐句在 12 调下的音高、时值、连奏与 TAB 落点校验；浏览器 UI 回归全通。

### A4 伴奏播放

- [x] 拆分播放模型/状态控制器与 R9 聚焦守卫（`features/practice/{backing-model,backing-controller,use-backing-clock,use-backing-transport,use-backing-settings}.ts`）及桌面/Android 面板（`components/backing/{backing-transport-controls,backing-desktop-bar,backing-android-sheet}.tsx`），保留 `components/backing/backing-utils.ts` 过渡导出与单例 `rememberedCueByScore`；混音与重置共用串行写序，过期曲目异步结果不污染当前曲（`Backing` 1384 → 207 行，`useEffect` 14 → 4，移出基线）。
- [x] 保持 Rust 播放协调器为音频焦点与续播单一权威、界面跟随共享音频时钟；在前端收紧 `shouldAcceptAndroidResume`（强制校验 `transientFocusPaused`），切曲、卸载、用户手动暂停、拔出耳机或永久失焦后迟到的焦点恢复均拒绝误播。
- [x] **一级验收已通过。** [feature-domains-p15.ts](../app/Xianpu.Tauri/tests/feature-domains-p15.ts) 新增 `testBackingPlaybackAndFocusGuardsA4`，覆盖预备拍首音、定位、AB 循环边界、连续调速、保存失败与多类迟到 `android-audio-resumed` 拒绝；浏览器 UI 回归全通。
- [ ] **二级专项待实机验证。** 真实声卡切换及 Android 真机音频焦点、耳机拔出、锁屏与后台续播（归入 UI-11 / Android 实机验收）。

### A5 谱面与六线谱编辑器

- [x] 拆分 `PaperEditor` 命中层、歌词草稿、和弦拖放/选指与浮层（`features/compose/{paper-editor-model,use-paper-lyric-draft,use-paper-chord-actions}.ts` 与 `components/paper-editor/{paper-chord-diagram,paper-reflow-zoom-bar,paper-lyric-overlay,paper-chord-picker,paper-voicing-dialog,paper-context-menus,paper-hit-layer}.tsx`，`PaperEditor` 1159 → 230 行，移出基线）；拆分 `TabEditor` 弦品输入、试听同步与技法网格（`features/compose/{tab-editor-model,use-tab-editor-preview,use-tab-editor-actions}.ts` 与 `components/tab-editor/{tab-bar-controls,tab-note-grid}.tsx`，`TabEditor` 1038 → 260 行，`useEffect` 14 → 7，移出基线），写入继续统一走曲库事务。
- [x] **一级验收已通过。** [feature-domains-p15.ts](../app/Xianpu.Tauri/tests/feature-domains-p15.ts) 新增 `testPaperAndTabEditorsA5`，覆盖中文/空行/行尾 `Position`/`BeforeChar`、缩放拖放、多位数品位/倚音/滑入/闷音 TAB 输入、跨小节导航、循环区间映射、撤销重做、切曲取消，以及屏幕版式与静态 PNG/A4 PDF 的换行分页一致性。
- [x] [浏览器导出用例](../app/Xianpu.Tauri/tests/static-export-browser.ts) 使用合成多页谱，校验 PNG 内嵌曲谱回读，逐像素比较 PNG、PDF 请求中的每页图像与静态画布。浏览器用例直接调用渲染模块，在原生 IPC 边界截取页面，不涉及真实保存对话框。
- [x] [Rust PDF 联测](../app/Xianpu.Tauri/src-tauri/src/print_pdf.rs) 用上述页面生成 PDF，核对页数、顺序和 RGB 图像流。复验时将环境变量 `XIANPU_TEST_PDF_PACKET` 指向临时目录内尚不存在的文件，运行 `npm --prefix app/Xianpu.Tauri run test:ui-browser` 后在同一环境执行 `cargo test --locked -p stringnote-tauri browser_pages_survive_pdf_encoding -- --ignored`。该用例依赖浏览器产物，默认工作区测试不执行。

### A6 曲谱激活与整库恢复

- [x] 拆分提交前准备/提交后刷新/失败项重试（[restore-stages.ts](../app/Xianpu.Tauri/src/services/activation/restore-stages.ts)）、待核对与删除回退（[reconcile-and-delete.ts](../app/Xianpu.Tauri/src/services/activation/reconcile-and-delete.ts)）、打开流程（[open-flows.ts](../app/Xianpu.Tauri/src/services/activation/open-flows.ts)）与共享契约（[types.ts](../app/Xianpu.Tauri/src/services/activation/types.ts)）；[score-activation.ts](../app/Xianpu.Tauri/src/services/score-activation.ts) 通过单一权威 `createAuthorityCore` 统一持有 `activationSeq`、`restoreEpoch`、会话代次与写入暂停态，子模块不另建锁或序号（`createScoreActivation` 950 → 39 行，移出基线），并在架构检查中禁止 UI 组件直引 `services/activation/*`。
- [x] 显式导出 `ACTIVATION_ALLOWED_TRANSITIONS` 状态变迁表（覆盖 `open`、`deleteCurrent`、`libraryRestore`、`nativeReconcile`），保留 R7/R8 锁序、独占锁外落盘歌词草稿与取消确认不丢段落编排。
- [x] **一级验收已通过。** [score-activation.ts](../app/Xianpu.Tauri/tests/score-activation.ts) 新增 `testA6TransitionTableAndSameIdLibrarySwap`，与既有 [score-activation.ts](../app/Xianpu.Tauri/tests/score-activation.ts)（`SCORE_ACTIVATION_CONCURRENCY_PASS`）及 [restore-stores-r7.ts](../app/Xianpu.Tauri/tests/restore-stores-r7.ts)（`RESTORE_STORES_R7_PASS`）共同覆盖延迟回包同 ID 换库、连续切曲、删除回退、提交结果未知零删除、核对失败重试与附属刷新仅重试失败项。

### A7 设置与练琴底栏

- [x] 设置页按通用、音频、存储、备份恢复与关于五个分区拆分（`components/settings/{settings-general-section,settings-audio-section,settings-storage-section,settings-backup-section,settings-about-section}.tsx`）并提取更新状态 Hook（[use-settings-updates.ts](../app/Xianpu.Tauri/src/hooks/use-settings-updates.ts)，由 `features/settings/index.ts` 复用导出，零循环依赖）；切分区沿用曲库维护 Hook，不重复提交或清空待核对提示（`SettingsPanel` 876 → 127 行，移出基线）。
- [x] 练琴底栏拆分为主操作、控制控件与 Android 布局（`components/practice-dock/{practice-dock-controls,practice-dock-primary,practice-dock-android}.tsx`），宽窄切换保留单一 `<Backing>` / `<Metronome>` 挂载槽位，杜绝重复挂载控制器（`PracticeDock` 806 → 154 行，移出基线）。
- [x] **一级验收已通过。** [feature-domains-p15.ts](../app/Xianpu.Tauri/tests/feature-domains-p15.ts) 新增 `testSettingsGuardsAndPracticeDockStatesA7`，覆盖恢复待核对时核对入口可达与危险操作禁用、无谱/无伴奏/有伴奏三态，以及窄窗往返单挂载；浏览器 UI 回归覆盖桌面与窄窗切换。

### A8 Rust 模块内聚度

- [x] 将 [音频入口](../crates/audio/src/lib.rs) 拆分为核心入口 + [playback.rs](../crates/audio/src/playback.rs) + 同级测试 [tests.rs](../crates/audio/src/tests.rs)（实现行 738 → 313）；将 [SoundFont](../crates/audio/src/soundfont.rs) 拆分为核心槽位 + [validate.rs](../crates/audio/src/soundfont/validate.rs) + [calibration.rs](../crates/audio/src/soundfont/calibration.rs) + [voice.rs](../crates/audio/src/soundfont/voice.rs) + 同级测试 [tests.rs](../crates/audio/src/soundfont/tests.rs)（实现行 999 → 440），保留全部私有可见性、测试数与 `#[ignore]` 标记。
- [x] 按调用关系将 [歌词编辑](../crates/score/src/lyric_edit.rs) 拆分为核心入口 + [lines.rs](../crates/score/src/lyric_edit/lines.rs) + [parts.rs](../crates/score/src/lyric_edit/parts.rs) + [anchor.rs](../crates/score/src/lyric_edit/anchor.rs)（实现行 1380 → 417），将 [六线谱](../crates/score/src/tab.rs) 拆分为核心模型 + [edit.rs](../crates/score/src/tab/edit.rs) + [validate.rs](../crates/score/src/tab/validate.rs)（实现行 1210 → 398），既有内聚子模块 `tab/{ascii,block,playback}.rs` 保持不变。
- [x] **一级验收已通过。** 公开 API、错误类别、序列化兼容与音频事件时序保持不变；`cargo clippy --locked --workspace --all-targets -- -D warnings` 0 告警，`cargo test --locked --workspace` 完整通过（290 passed / 3 ignored / 0 failed：`audio` 36、`library` 97+2i、`score` 83、`tauri` 74+1i，新增 1 项 ignored 为 A5 的 `browser_pages_survive_pdf_encoding` 联测，带浏览器产物已单独验证通过）。

### A9 复杂度预警与依赖检查

- [x] 递归检查内部函数、类方法和回调，按所属作用域分别统计。拆分曲谱导入导出、曲库操作、快捷键、调音器、指板和六线谱绘制等处首次递归检查发现的 16 个超长函数。保留原有基线，普通 CI 展示预警，显式指定 `--strict-complexity` 才因复杂度超限失败。依赖方向和 IPC 契约违规仍阻断。

- [x] 优先复用 TypeScript 语法树和现有 [功能域测试](../app/Xianpu.Tauri/tests/feature-domains-p15.ts)。已在 [check-architecture.mjs](../scripts/check-architecture.mjs) 中区分实现（`implementation`）、内联/独立测试（`test` 与 Rust `#[cfg(test)]` 拆分）、声明数据（`declarative-data`）、过渡门面（`facade`）和生成代码（`generated`），并按文件记录行数、组件跨度（含 `memo`/`forwardRef`）、最长函数、单组件 `useEffect`/`useLayoutEffect` 数与跨域导入。
- [x] 初始走查提示为单文件超过 500 行、组件超过 300 行、普通函数超过 80 行、单组件超过 8 个 `useEffect` 或 Rust 非测试实现超过 500 行。已落盘并随 A1–A8 完成收紧基线 [architecture-complexity-baseline.json](../scripts/architecture-complexity-baseline.json)（**55 TS / 17 Rust → 48 TS / 13 Rust**，A4/A5/A6/A7/A8 目标全部清零移出基线，A1/A2/A3 跨度与副作用大幅收敛）；默认仅对新增或恶化项输出预警提示，不机械卡行数（`--strict-complexity` 可按需切为严格模式，`--update-baseline` / `--report-complexity` 用于增量更新与走查）。
- [x] 依赖检查覆盖纯服务反向引用 React / WebView / UI 层、`src/api/` 反向引用上层、组件直连可写会话（含 `services/activation/*`）、根壳直订播放时钟、跨域绕开公共入口、新增运行时或未登记类型循环依赖、前端 IPC ↔ Rust `generate_handler![]` 注册以及 Rust crate 依赖方向；每条违规均定位到具体文件、行号与依赖链（`chain`），A1–A8 完成后全仓库 **0 违规、0 新增复杂度预警、0 运行时循环、存量类型循环由 2 组降至 1 组**（`theory-drill.ts <-> theory-licks.ts` 已随 A3 永久消除，仅余 `harmony.ts <-> score.ts`）。
- [x] **验收与终审复查已通过。** [check-architecture.test.mjs](../scripts/check-architecture.test.mjs)（8 组正反向隔离测试，含真实仓库 `crates/audio/src/tests.rs` 同级测试分类与 `legacy_migrate.rs` 内联测试剥离校验）已验证：同一提交重复统计深度等价；故意违规隔离样例准确定位文件、行号与完整依赖链；合法过渡门面、素材/类型定义、生成代码与同级/独立测试文件零误报；全仓库 `--strict-complexity` 通过。

### 分批验收与关闭

沿用[三级验收](#每批如何验收)。每批在 PR 中记录迁移职责、状态归属、实际运行的用例、结果和未测范围。勾选对应任务时保留尚未完成的专项项，避免把源码走查写成运行验证。

| 层级 | 适用范围 | 关闭依据 |
| --- | --- | --- |
| 一级 · 日常 | 各批按改动范围执行 | 前端运行 `npm --prefix app/Xianpu.Tauri test` 和 `npm --prefix app/Xianpu.Tauri run build`，界面改动再运行 `npm --prefix app/Xianpu.Tauri run test:ui-browser` 并补本批交互断言。Rust 运行 `cargo test --locked --workspace` 与 `cargo clippy --locked --workspace --all-targets -- -D warnings`。使用合成数据或隔离曲库 |
| 二级 · 原生专项 | 涉及托盘、文件选择、音频焦点、原生输入或平台生命周期 | 按受影响入口安排 Windows 或 Android 验证，记录设备、步骤与差异。设备缺失时单列待验，不阻塞日常拆分 |
| 三级 · 发布 | 正式交付 | 按[发布手册](RELEASING.md)核验签名、安装升级、冷启动和发布渠道，保留独立验收证据 |

## 性能与资源治理计划（B1–B8）

本轮优先回答三个问题。输入一个字时，哪些组件和谱行重新计算了？播放期间，界面工作是否挤占音频调度时间？长时间切曲后，旧曲资源能否释放？沿用 [P1-4](#p1-4-性能与资源加载) 已有的增量布局、离屏测量画布和按需加载机制，先核实它们在实际操作中是否生效。**状态（2026-12-29，一级本地/生产构建浏览器/隔离 SQLite 与音频验收已完成，二级原生硬件项单列待验）。**

### 执行顺序与测量口径

1. **建立基线。** 先做 B8 的采样与记录，再用同一份合成曲谱依次跑 B1、B2、B3。每次记录构建标识、平台、硬件、运行模式、窗口尺寸、缩放、样本、缓存状态和重复次数。
2. **定位并优化。** 从耗时最长或最容易复现卡顿的步骤开始。B4 跟进 B1 暴露的订阅问题，B5、B6 分别追踪启动和曲库查询，B7 贯穿播放、切曲和导出。一次只改一个主要因素，保留对照结果。
3. **复测并固化。** 相同环境下比较改动前后数据。高频交互预热后至少采样 30 次，记录中位数、P95 和最慢样本。启动、首次排版等低频场景至少独立测 5 次，列出各次结果和中位数。冷启动、热启动与缓存命中分别统计，不混算不同设备的数据。

样本使用固定种子（`mulberry32(20261229)`）的合成数据和隔离曲库。准备 100、500、1000 行三档曲谱，包含中文、空行、多段歌词、行尾和弦、重复段落和六线谱。普通交互使用 100 行样本（1,000 首模拟曲库），SQLite 另测 100 / 1,000 / 10,000 首三档。Windows 原生验证使用独立的 `XIANPU_TAURI_DATA_DIR`，不访问日常曲库。性能采样（[perf.ts](../app/Xianpu.Tauri/src/perf.ts)）默认关闭，不记录歌词、音频、曲名或用户路径。

### 首轮校准记录（旧计时口径）

以下数据保留用于历史对照。首轮浏览器使用模拟 IPC，和弦计时截至命令发出后的下一帧，切曲只观察列表选中态，压力测试按点击次数计数。当前完成条件见 B1、B7 和 B8，两种口径不可直接比较。SQLite 基准单独在 Rust 隔离库运行。

**实测环境**：Windows x64 · Intel Core i7-12650H (16 线程) · 31.7 GiB RAM · Node v24.13.0 · `Chrome/159.0.8154.113` · 生产构建 `dist/` · `1280×820` · 100% 缩放 · 固定种子 `20261229` · 校准基线文件 [perf-baseline.json](../scripts/perf-baseline.json)。

| 场景 | 计时起止或观察口径 | 优化前（BEFORE） | 优化后（AFTER） | 校准目标 / 状态 |
| --- | --- | --- | --- | --- |
| 歌词输入（30×） | 写谱原位输入至呈现；IME 提交另记 | 中位 16.2 ms · P95 18.1 ms · `PaperHitLayer` 31 次提交 | 中位 **16.6 ms** · P95 **17.6 ms** · IME **16.4 ms** · `PaperHitLayer` **0** 次提交 | P95 < 50 ms · 达标（一级） |
| 和弦插入（30×，模拟 `edit_chord`） | 确认至模拟 IPC 调用后下一帧 | 中位 133.8 ms · P95 249.8 ms · `PaperHitLayer` 120 次 · `pending_platform_open` 30 次 | 中位 **72.4 ms**（-46%）· P95 **197.1 ms** · `PaperHitLayer` **60** 次 · `pending_platform_open` **0** 次 | 浏览器模拟 IPC 含弹窗开关与内存曲谱回写，中位降 46%；原生持久化另归二级 |
| 普通切曲（30×，1,000 首库） | 点选行至列表选中态更新 | 中位 235.7 ms · P95 276.6 ms · `search_library`/切曲 0.967 | 中位 **164.9 ms**（-30%）· P95 **185.7 ms** · `search_library`/切曲 **0** | P95 < 200 ms · 旧口径达标 |
| 曲库搜索（10,000 首 `--release` 隔离 SQLite） | 30× 预热查询（非过滤/排序/分类统计/导航/中文 2–3 字） | 分类统计 15.65 ms · 伴奏优先 12.73 ms · 标题排序 8.27 ms · 未过滤导航 23.99 ms · FTS 导航 8.30 ms | 分类统计 **0.54 ms**（28.8×）· 伴奏优先 **0.39 ms**（33×）· 标题排序 **0.37 ms**（22.5×）· 未过滤导航 **1.94 ms**（12.4×）· FTS 导航 **3.05 ms** · 罕见 2 字中文 **6.56 ms**（P95 8.09 ms） | P95 < 100 ms · 达标（一级，10,000 首仍 < 9 ms） |
| 播放跟随（60 Hz 生产构建浏览器） | 伴奏播放 2.2 s 连续帧间隔与组件提交 | 帧中位 16.7 ms · 0 掉帧 · `ScorePlayhead` 142 次提交 | 帧中位 **16.7 ms** · P95 **16.7 ms** · 长帧(>20ms) **0** · 掉帧 **0** · `ScorePlayhead`/`App`/`LibrarySidebar` 均 **0** 次提交 | 接近 60 FPS · 达标（一级；60 s 实机声卡滚动归二级） |
| 500 行首次排版（真实 Chromium 字体，5×） | 字体就绪冷排版；增量改行另记 | 500L 中位 27.1 ms（11,905 次 `measureText`）· 1000L 32.9 ms（23,871 次） | 500L 中位 **33.2 ms**（6,476 次，-46%）· 1000L **37.1 ms**（12,867 次，-46%）· 500L 首/末行增量改字 P95 **1.5 / 2.0 ms**（复用 **99.8%**） | 中位数 < 500 ms · 达标（一级） |
| 启动与主包体量（生产构建浏览器，5×） | 入口可达脚本、主应用分包与三类启动中位数 | 空库 395.5 ms · 有库 761.5 ms · 托盘 359.6 ms · `app-*.js` **733.1 KiB**（误含 150 KB 练功预设/乐句） | 空库 **410.3 ms** · 有库 **659.2 ms**（-102 ms）· 托盘 **360.8 ms** · `app-*.js` **603.9 KiB**（-129.2 KiB，0 泄漏）· 设置/练功首次懒加载 **9.5 / 463.2 ms** | 浏览器一级达标；**Windows 原生二进制冷启动 (< 2 s) 归二级待验** |
| 连续切曲与长时循环 | 2×100 次切曲点击叠加弹窗/练功切换 + 30 分钟模拟循环 | 静置 JS 堆 R1 26.70 → R2 27.30 MiB | 静置 JS 堆 R1 **17.64 → R2 19.06 MiB**（-30%）；`audioLeak=0` · `intervalLeak=0` · `listenerDelta=0` · `canvas=1`；前端虚拟时钟 30 分钟（72,000 ticks）与 Rust WSOLA 30 分钟（1,440 万样本，1.48 s）均 0 泄漏 | 模拟与隔离一级达标；**真实 30 分钟物理声卡长跑归二级待验** |

### B1 · P0 React 渲染链路

- [x] 曲库行使用稳定的事件入口，忙碌时通过列表控件组统一禁用，打开的菜单单独处理。谱面一次计算主歌词与副歌行的命中区域，普通模式下切换快捷和弦不刷新所有行。
- [ ] 持续跟踪和弦插入与切曲 P95。以目标行、位置和名称匹配且弹窗关闭为插入完成条件。切曲要求活动曲目变化、列表选中、画布曲名一致、编辑入口可用，再等待下一帧。实际磁盘持久化另验。

- [x] 通过默认关闭的 [perf.ts](../app/Xianpu.Tauri/src/perf.ts) 与生产构建可用的 `usePerfCommit`（[perf-profiler.tsx](../app/Xianpu.Tauri/src/components/perf-profiler.tsx)）记录 [App](../app/Xianpu.Tauri/src/app.tsx)、写谱页、谱面命中层、曲库侧栏、练琴底栏与游标在歌词输入、和弦插入、切曲及播放跟随下的提交次数与生产构建耗时。
- [x] 隔离高频状态与重子树：`ScorePlayhead` 拆出独立 60 Hz 游标叶子组件 `ScorePlayheadCursor`（稳态播放提交 142→0）；`PaperHitLayer` / `PaperHitRow` 记忆化并用 ref 回调替代反应式 `busy`（打字提交 31→0，插和弦提交 120→60）；`LibrarySidebar` 将每行双 Radix 菜单改为单共享 `ContextMenu` + 按需 `DropdownMenu` + `memo(LibrarySongRow)`。
- [x] **一级验收通过。** 稳定播放期间 `App` / `LibrarySidebar` / `ScorePaperStage` / `PaperHitLayer` / `PracticeDock` / `ScorePlayhead` 提交次数均为 0，仅 `BackingProgress` 随音频时钟更新；帧间隔中位数/P95 均为 16.7 ms、0 掉帧。

### B2 · P0 大型曲谱排版与绘制

- [x] 级数调性、布局环境或分页总数变化时强制重绘。增加和弦名切换级数、第一页正文不变但总页数变化的浏览器像素对照。每档每个增量场景 30 次都与全量布局比较。

- [x] 扩展 [layout-perf.ts](../app/Xianpu.Tauri/tests/layout-perf.ts) 与真实字体浏览器基准（[perf-browser-bundle.ts](../app/Xianpu.Tauri/tests/perf-browser-bundle.ts)），在 [score.ts](../app/Xianpu.Tauri/src/score.ts) 暴露精确 `_stats`（歌词行/TAB 命中与失效次数），统计 100 / 500 / 1000 行冷排版与增量编辑的 `measureText`、缓存复用率、分页、画布像素与绘制耗时。
- [x] 新增 [score-paint-cache.ts](../app/Xianpu.Tauri/src/score-paint-cache.ts)：实现短文本有界字宽缓存 `measureTextCached`（`length <= 8`、上限 2048 项、字体状态变更自动失效，冷排版 `measureText` 减少 43%–46%）及局部脏带重绘 `drawScoreIncremental`（变更高度 > 45% 自动回退全量重绘），接入 [use-score-viewport.ts](../app/Xianpu.Tauri/src/hooks/use-score-viewport.ts)。
- [x] **一级验收通过。** 500 行首/末行改字增量缓存复用率 99.8%（P95 1.5–2.0 ms），与强制全量布局几何完全等价；真实 Chromium 浏览器回归（[static-export-browser.ts](../app/Xianpu.Tauri/tests/static-export-browser.ts)）验证 `drawScoreIncremental` 与全量 `drawScore` 逐像素 RGBA 差异为 0，且 A5 静态 PDF/PNG 导出完整不含编辑态。

### B3 · P0 音频启动与持续播放

- [x] 走查 [drill-playback.ts](../app/Xianpu.Tauri/src/features/theory/drill-playback.ts)、[backing-controller.ts](../app/Xianpu.Tauri/src/features/practice/backing-controller.ts) 与 [coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs)，量化伴奏与六线谱试听 IPC 轮询频率及采样合成拷贝成本。
- [x] 降低高频轮询并缓存降级采样：`PaperTabPlayhead`（[score-playhead.tsx](../app/Xianpu.Tauri/src/components/score-playhead.tsx)）轮询由 35 ms 降至 60 ms（预备拍 120 ms，实测 17.49 IPC/s）并去重 `onPositionChange`；编辑器 `useTabPreviewPolling`（[use-tab-editor-preview.ts](../app/Xianpu.Tauri/src/features/compose/use-tab-editor-preview.ts)）由 16 ms（62.5 IPC/s）降至 50 ms（预备拍 120 ms，降幅 68%）；[guitar-sample-bank.ts](../app/Xianpu.Tauri/src/guitar-sample-bank.ts) 独立缓存 Karplus-Strong 降级 PCM（不阻断原生 SoundFont 升级）并消除冗余 `Float32Array` 拷贝；伴奏保持 ~5 IPC/s（实测 4.98/s）与共享音频时钟。
- [x] **一级验收通过（软件链路）。** Rust `stringnote-audio` 37 项单测（含预备拍首音 0 帧漂移、变速、seek、短循环）及 30 分钟 WSOLA 模拟循环通过；**二级待验**：真实物理声卡出声延迟、蓝牙/耳机设备热切换与 Android 系统音频焦点/后台服务。

### B4 · P1 状态管理与订阅范围

- [x] [外部打开探测](../app/Xianpu.Tauri/src/services/external-open-probe.ts)按通知代次清理待处理标记。旧请求返回空值时不得覆盖更新的通知，回归覆盖延迟空回包和后续重新扫描。

- [x] 梳理当前曲目、修订号、歌词草稿、播放进度与外部文件打开订阅：[use-library-catalog.ts](../app/Xianpu.Tauri/src/features/library/use-library-catalog.ts) 将 `search_library` 与 `library_song_navigation` 拆为两条独立 `createLatestQuery`（消除切曲时每首 0.967 次全库重搜，降至 0），并记忆化分类统计派生；[library-sidebar.tsx](../app/Xianpu.Tauri/src/components/library-sidebar.tsx) 将 `current` 缩窄为 `currentId`；[use-desktop-bridge.ts](../app/Xianpu.Tauri/src/hooks/use-desktop-bridge.ts) 为 `pending_platform_open` 增加待处理标志，消除每次编辑翻动 `busy` 时的 30 次冗余 IPC。
- [x] **一级验收通过。** 切曲取消、撤销重做、同 ID 恢复、迟到回包与快速连续输入专项回归（`score-session`、`score-activation`、`restore-stores-r7`、`workspace-concurrency`）全部通过。

### B5 · P1 启动与资源加载

- [x] 审计 Vite 构建清单与 `app-*.js` 内部模块构成，定位到隐性泄漏：`drill-progress-store.ts` 仅需纯 `localStorage` 读写，却因静态导入 `theory-drill-log.ts` 将 `theory-drill.ts`、`theory-licks.ts` 与 `theory-drill-presets.json`（~151 KB 源码）拖入主启动分包。
- [x] 拆出纯存储模块 [drill-log-storage.ts](../app/Xianpu.Tauri/src/drill-log-storage.ts) 切断主包对乐理/练功预设的静态依赖，并将 `AddPaletteChord` 与 `ClipboardShareDialog` 改为 `lazyWithRetry` 延迟加载：`app-*.js` 由 733.1 KiB 降至 **603.9 KiB**（-129.2 KiB / -17.6%），有库启动中位数 761.5 → **659.2 ms**，设置/练功首次懒加载 9.5 / 463.2 ms，入口与主包均 0 泄漏可选分包。
- [x] **一级验收通过。** UI-01 离线启动、分块加载失败自动/手动重试与托盘唤起回归全部通过；**二级待验**：Windows 正式安装包冷启动原生进程计时。

### B6 · P1 曲库查询与列表

- [x] 用 100 / 1,000 / 10,000 首固定种子合成库在 `--release` 下实测中文 2–3 字、罕见 2 字、同名曲、无结果、收藏、分类、分类统计与导航查询，记录执行计划、IPC 负载（200 行 43.2 KB）、库文件体积与写入成本（[query_perf.rs](../crates/library/tests/query_perf.rs)）。
- [x] 在保持 `schema_meta.version = '3'` 及旧库 `open_read_only` 完全兼容前提下，新增 [query_nav.rs](../crates/library/src/query_nav.rs) 与 4 个非破坏性索引（`idx_songs_title_nocase_row`、`idx_songs_backing_row`、`idx_songs_category_summary`、`idx_songs_favorite_row`，均用 `json_valid()` 容错异常 JSON），重构动态 `WHERE` 拼装消除空查询全表扫描，并将 `song_navigation` 改为无窗口排序索引/单趟聚合路径；10,000 首下核心查询提速 **12×–33×**（库体积仅增 0.82 MB / +9.4%，写入仅增 0.12 ms/首）。
- [x] **一级验收通过。** 99/99 `stringnote-library` 测试（含与暴力全表排序的 16 组矩阵等价校验、大小写混排、`EXPLAIN QUERY PLAN` 索引断言、去索引旧库只读兼容及 R5/R6 容灾）全部通过；前端曲库 200 行列表保持轻量记忆化与防抖最新结果展示。

### B7 · P2 内存与资源生命周期

- [x] 审计并收敛缓存边界与异常释放：发现并修复 [backing-model.ts](../app/Xianpu.Tauri/src/features/practice/backing-model.ts) 中 `rememberedCueByScore` 无上限增长问题（改为 64 条 LRU `rememberBackingCue`）；核验原生 `TabPreviewCache`（3 条 / 96 MiB）、`guide_cache`（2 条 / 64 MiB）、`recent_deleted_scores`（64 条）、前端 `webAudioOutput`（`WeakMap`/`WeakRef`）与 `measureTextCached`（2048 条）均有界。
- [x] 补充全链路异常/取消/卸载与长时模拟循环验收：前端 [resource-lifecycle.ts](../app/Xianpu.Tauri/tests/resource-lifecycle.ts)（练功 30 轮启停、resume/focus/采样失败与取消、调音器 `getUserMedia` 取消、伴奏失败卸载及 **30 分钟虚拟时钟循环 72,000 ticks**）；Rust `stringnote-audio` 100 次并发切换与立即取消（`b7_hundred_backing_switches_and_cancel_leave_zero_threads`）及 **30 分钟 WSOLA 模拟循环**（1,440 万样本、~3,060 次回环、0 漂移、0 线程泄漏）；浏览器 2×100 次切曲叠加练功/设置/快捷键弹窗开关后静置堆 17.64→19.06 MiB（较优化前降 30%），`audioLeak=0`、`intervalLeak=0`、`listenerDelta=0`。
- [x] **一级验收通过（模拟与隔离环境）；二级待验**：实机物理声卡 30 分钟真实挂钟长跑、设备休眠唤醒与 Android 后台保活驻留内存。

### B8 · P2 性能基线与退化检测

- [x] 浏览器基准逐次等待目标曲可编辑，两轮各完成 100 次。缺失必测场景、样本不足、空报告及无效数值均判为证据不完整。`node scripts/perf-benchmark.mjs --check` 遇到结构性失败返回非零，延迟预警默认单列，`--strict-perf` 可将延迟预警也作为失败处理。

- [x] 落地统一采样、评估器与校准基线：[perf-benchmark.mjs](../scripts/perf-benchmark.mjs)（生产构建 Chromium 端到端采样）、[perf-eval.mjs](../scripts/perf-eval.mjs)（区分结构性不变量阻断与环境相关延迟预警）、[perf-baseline.json](../scripts/perf-baseline.json) 与 Rust [query_perf.rs](../crates/library/tests/query_perf.rs)。
- [x] 接入 CI 快速确定性守卫：CI（[.github/workflows/ci.yml](../.github/workflows/ci.yml)）运行 [perf-benchmark.test.mjs](../scripts/perf-benchmark.test.mjs)（覆盖注入全量重排、重复订阅、冗余搜索、音频 IPC 风暴、主包分块泄漏、SQLite 执行计划退化及音频/定时器/监听器/堆泄漏检测）、前端 `LAYOUT_PERF_AND_LAZY_RETRY_P14_PASS` + `RESOURCE_LIFECYCLE_B7_PASS`、Rust `b6_query_plans_use_indexes_without_full_table_sort` + `b7_hundred_backing_switches_and_cancel_leave_zero_threads` 与生产浏览器像素等价回归；大曲库（10,000 首）与完整浏览器基准保持按需独立运行，延迟指标仅预警不制造共享运行器抖动误报。
- [x] **一级验收通过。**

### B 系列二级待验清单（需真机/独立物理环境）

- [ ] Windows 正式签名安装包冷启动（独立 `XIANPU_TAURI_DATA_DIR`，目标中位数 < 2 s，单列曲库初始化与首曲加载）。
- [ ] Windows / macOS 物理声卡真实出声延迟、蓝牙/耳机设备热插拔及 60 s 真实伴奏滚屏帧率。
- [ ] Android 真机音频焦点抢占、耳机拔出、后台前台服务保活与 30 分钟真实挂钟循环播放内存与电量观察。

### B 系列关闭条件

沿用[三级验收](#每批如何验收)。一级以可重复的本地测试、生产构建及浏览器回归为主。每项在 PR 中列明瓶颈证据、改动前后数据、正确性回归和未测范围。若未复现明显瓶颈，记录测量范围与结论即可，不强制改代码。二级只跟踪涉及的原生设备行为，实机不作为日常优化前置条件。三级按[发布手册](RELEASING.md)执行。
