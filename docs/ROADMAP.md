# 弦笺路线图

> 维护基线为 `release` 工作区。已实现表示代码已落地，公开版本以[官网下载页](https://li-songbai.github.io/StringNote/download.html)和[功能与平台一览](FEATURES.md)为准。优先级表示建议顺序，不承诺发布日期。

## 编辑可靠性与架构改进计划

**P0-1（切曲与会话）与 P0-2（导入、导出与伴奏绑定）均已完成代码落地与自动化对抗测试，下一批推进 P0-3（曲库与恢复专项故障注入验证）。** 当前切曲、导入单飞确认、冻结目标导出、三段校验伴奏绑定与错误分类防重弹已统一收口至纯服务层并经自动化测试验证；真机与真实可见窗口验证仍在待补验收清单中明确跟踪。

| 顺序 | 状态 | 工作范围 | 进入下一步的条件 |
| --- | --- | --- | --- |
| P0-1 | 已落地（待实机验收） | [切曲与会话](#p0-1-切曲与会话) | 切曲成功、失败、取消后，界面、曲库修订和原生播放对象一致 |
| P0-2 | 已落地（待实机验收） | [导入、导出与伴奏绑定](#p0-2-导入导出与伴奏绑定) | 各入口采用相同的草稿保护和目标校验，失败可恢复 |
| P0-3 | 待专项回归 | [曲库与恢复](#p0-3-曲库与恢复) | 隔离库通过故障注入、旧库升级、恢复后重开验证 |
| P1-1 | 部分完成 | [音频协调](#p1-1-音频协调) | 旧请求不能影响新播放，内存音频和真实输出分别验收 |
| P1-2 | 部分完成 | [工作区与并发](#p1-2-工作区与并发) | 无关只读任务可并行，冲突写入可追踪、有反馈 |
| P1-3 | 部分完成 | [IPC 契约](#p1-3-ipc-契约) | 新旧数据往返一致，命令参数变化可被测试发现 |
| P1-4 | 已有基线 | [性能与资源加载](#p1-4-性能与资源加载) | 先定位瓶颈，再用同一批样本对照性能和输出 |
| P1-5 | 部分完成 | [前端功能域](#p1-5-前端按功能域迁移) | 每个工作区通过公开入口协作，共享能力可单独测试 |
| P1-6 | 待拆分 | [音频内部职责](#p1-6-音频内部职责) | 按 P1-1 的共存规则逐项迁移，资源有明确释放方 |
| P1-7 | 部分完成 | [Rust 命令与曲库](#p1-7-rust-命令与曲库职责) | 复用业务流程，保留事务、权限及平台边界 |
| P2-1 | 待评估 | [领域模型与格式兼容](#p2-1-领域模型与格式兼容) | 有独立演进需求再拆模型，旧格式往返与恢复验证通过 |
| P2-2 | 待完善 | [自动化架构检查](#p2-2-自动化架构检查与测试体系) | 能识别新增违规并定位问题，不将模拟测试等同于设备验收 |

### 已实现与验证边界

| 已实现 | 已有证据 | 仍需验证 |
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
- [x] **分清失败发生在哪一步。** 草稿保存失败或用户取消时保留原曲不发原生请求；已入库但被新切曲抢先时返回 `activated: false`，刷新曲库并提示无需重复导入；原生已切换而前端未接收时调用 `active_playback_score` 重新核对同步或清空，不让旧曲界面控制新音轨。

**待实机补验：** 在 Windows 可见窗口与 Android 真机中实际验证 A 播放期间收藏、改名、导出 B 不打断播放，以及真正切到 B 后旧播放回包、试听清理和待保存操作不改变 B。

### P0-2 导入、导出与伴奏绑定

- [x] **导入。** 已将[文件导入](../app/Xianpu.Tauri/src/hooks/use-score-io.ts)、[剪贴板与系统打开](../app/Xianpu.Tauri/src/hooks/use-desktop-bridge.ts)、[AI 识谱与追加](../app/Xianpu.Tauri/src/components/ai-import.tsx)、Guitar Pro 选轨、[分享面板](../app/Xianpu.Tauri/src/components/share-panel.tsx)与剪贴板弹窗接入统一[导入管道](../app/Xianpu.Tauri/src/services/score-import.ts)（附近互传保留两步确认、单首流式校验与不切当前曲边界）。预检/取消不写库，单飞锁确保确认只写一次，AI 追加前先落盘原位歌词并核对目标修订。
- [x] **导出。** 已在[导出服务](../app/Xianpu.Tauri/src/services/score-export.ts)中开始即固定目标 ID、修订、静态 `printLayout` 与文件名净化（含 Windows 保留名处理）；保存对话框期间切曲仍按确认版本导出（并支持显式中止策略）。[自动化测试](../app/Xianpu.Tauri/tests/score-io-p02.ts)与 [Rust 测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)覆盖 JSON、练琴包、PNG、A4 PDF、MIDI、后台导出伴奏归属及静态谱面拒绝编辑态/随屏排版。
- [x] **伴奏。** 已将文件绑定/替换、解绑、旧库补绑与真歌转入统一接入[伴奏绑定服务](../app/Xianpu.Tauri/src/services/backing-binding.ts)，在触发选文件前冻结目标，于选择/读取、确认替换后及落库后分阶段校验目标；替换现有伴奏前统一确认；重绑成功才刷新会话、清空前端 cue 位置缓存及原生 `guide_cache`。已验证坏音频拒收、重复绑定内容去重、取消、切曲与重开持久化。
- [x] **错误反馈。** 已落地[统一错误分类与去重](../app/Xianpu.Tauri/src/services/io-errors.ts)，明确区分用户取消、版本冲突、格式不支持、文件不可读、磁盘写入失败、已保存但界面过期及忙碌状态；仅对安全可重做步骤标记可重试，AI/分享等面板内联展示并保留可复制草稿，避免同一错误在全局 toast 与内联提示重复弹出。

**待实机补验：** Windows / Android 真实系统文件选择器与保存对话框下实测取消、覆盖、大练琴包导入、成品 PNG/PDF/MIDI 打开抽检及换伴奏后的实际音频播放。

### P0-3 曲库与恢复

此项是可靠性专项验证，全程仅对可丢弃的隔离曲库（`tempfile::tempdir`）注入故障，不触碰真实用户曲库。

- [x] **事务与媒体故障注入。** 已在[隔离故障恢复测试](../crates/library/tests/fault_recovery.rs)中对内容写入、历史快照、FTS5 索引（`songs_fts_data`）、`history_bpm` 联动写入、媒体复制受阻及整库/快照替换加锁失败注入故障；新增 `CreatedAssets` 回滚守卫在事务失败时清理本次新建的孤立音频且不碰共享音频。重开校验修订、历史步、搜索结果与共享音频摘要无半条记录。
- [x] **旧格式与旧库兼容。** 已覆盖旧 SQLite（schema v1/v2 及缺 `history_bpm` 的早期 v3 备份与快照）、旧分享口令 v1/v2、`.xianpu.json`、`.xianpu.zip` 与旧 .NET WPF 目录只读迁移（迁移前后逐文件 SHA-256 校验原目录零改动）。修复了[整库恢复](../crates/library/src/backup.rs)与[快照恢复](../crates/library/src/snapshots.rs)在恢复旧库后当次会话缺 `history_bpm` 表的隐患并自动恢复 WAL；无 BPM 联动记录时撤销仅恢复谱面，绝不推测覆盖手动校准原速。
- [x] **异常场景与恢复后全链路校验。** 已覆盖外置曲库断连退只读（[library_location.rs](../app/Xianpu.Tauri/src-tauri/src/library_location.rs) 与 `open_existing`）、只读库写入拦截与可读导出、超限数据库拒收、损坏备份/快照拒收及缺失伴奏文件仍可打开编辑/解绑并在播放时报可替换提示。在 [Tauri 端到端恢复测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)中验证整库恢复后曲目数量、抽样内容、撤销/重做历史、音频 SHA-256、内存音频解码播放输出及恢复前安全快照回退。
- [x] **恢复前提示与回退路径。** 已在[设置备份页](../app/Xianpu.Tauri/src/components/settings-panel.tsx)、[恢复确认弹窗](../app/Xianpu.Tauri/src/hooks/use-library-admin.ts)与[使用说明](USER_GUIDE.md)明确提示恢复前保留外部 ZIP 备份，区分替换范围（曲谱、编辑历史、分类、伴奏关联）与合并范围（收集本、自定义和弦、练功记录、真歌库），并标明通过自动生成的「恢复前」安全快照回退的路径。

**待实机补验：** 真实物理 U 盘/移动硬盘热拔插、真实磁盘写满（`ENOSPC`）以及 Windows / Android 界面内点击恢复弹窗与安全快照回退的实机走查。

### P1-1 音频协调

先确定各播放源的共存规则，再拆分[原生播放状态](../app/Xianpu.Tauri/src-tauri/src/backing/mod.rs)。保持现有共享音频输出时钟。

- [x] **共存矩阵与设备归属。** 已在 [CORE-DESIGN.md](CORE-DESIGN.md#5-音频时轴和会话) 明确伴奏、六线谱试听、独立/托盘节拍器、吉他示范（伴奏内联与独立试听）及调音器的允许混音、拒绝与必须停止规则，覆盖桌面托盘与 Android 音频焦点，并明确由协调层（`BackingState::release_idle_device` / `AudioOutput::release_device`）与调音器独占释放底层设备。修复了 Android 前台持有音频焦点时缺少 `ACTION_AUDIO_BECOMING_NOISY` 耳机拔出监听的问题（[PracticePlugin.kt](../app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlugin.kt)）。
- [x] **拆分协调层与播放源。** 已将原单体 `backing/mod.rs` 拆分为纯协调层[coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs)与伴奏源[backing_track.rs](../app/Xianpu.Tauri/src-tauri/src/backing/backing_track.rs)，并把[tab_preview.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tab_preview.rs)、[metronome.rs](../app/Xianpu.Tauri/src-tauri/src/backing/metronome.rs)、[audition.rs](../app/Xianpu.Tauri/src-tauri/src/backing/audition.rs)和[guide_cache.rs](../app/Xianpu.Tauri/src-tauri/src/backing/guide_cache.rs)接入同一共存提交与取消规则，保留全部既有 Tauri 命令名。
- [x] **播放竞态与暂停定位校验。** 已为 `backing_position`、`backing_duration`、`seek_backing` 增加 `scoreId` 与 `generation` 校验并在[backing.tsx](../app/Xianpu.Tauri/src/components/backing.tsx)拦截过期回包，防止旧回包移动新曲游标。在[crates/audio](../crates/audio/src/lib.rs)与[backing/tests.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)自动化覆盖预备拍首音对齐、暂停中定位保持暂停、0.5–1.5× 变速、A–B 循环、快速换歌、准备中停止、失焦/耳机拔出中断与后台保活恢复。
- [x] **资源占用与释放验证。** 已为 `PendingLazyGuide` 增加 drop 取消标记、在整库恢复时清理 `tab_preview_cache`、在 `crates/audio` 增加活跃解码线程计数并验证连续 8–9 首打开/播放/试听/停止/关闭循环下：`tab_preview_cache <= 3 条且 <= 96 MiB`、`guide_cache <= 2 条且切歌归零`、闲置设备可释放且 `"stringnote-backing"` 后台解码线程归零。

**待实机补验：** 真实物理声卡/蓝牙耳机拔出（Android 前台与后台、Windows 设备切换）、真实桌面托盘与长时间多曲切换的 OS 级内存/句柄曲线。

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

**待实机补验：** Windows / Android 真实窗口下在伴奏 60 FPS 播放期间实测侧栏收藏/改名非当前曲、快速筛选搜索、全屏与多弹窗 Esc 焦点回落以及 React DevTools Profiler 帧耗实测。

### P1-3 IPC 契约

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

| 环境 | 已有证据 | 待补验收 |
| --- | --- | --- |
| Windows | 早期隐藏开发窗口在 900px 宽度下跑通部分命令和模拟快捷键 | 最新构建运行完整写谱、切曲、保存、练琴流程；窄窗、1240×760、宽屏、125% / 150% DPI、深浅主题、物理键盘、二级弹窗和实际音频输出 |
| Android | 已有自动化模拟，最近一次检查未发现连接的真机 | [ARM64 CI](../.github/workflows/android-core.yml)、正式签名 APK、冷启动、同签名覆盖、16 KiB 对齐、DEX/JNI、最小权限、手机与平板、横竖屏和分屏、系统文件提供器、后台续播与焦点中断 |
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

1. 使用合成曲谱或隔离曲库。Windows 通过 `XIANPU_TAURI_DATA_DIR` 指向测试目录，Android 使用隔离测试环境的应用私有目录。
2. 按[工程规范](ENGINEERING-STANDARDS.md#42-变更验证门禁)执行对应的前端与 Rust 检查。涉及曲库写入时重开验证，涉及音频时实际试听预备拍、变速、定位和循环边界。涉及 Core 契约时同步[核心设计与回归](CORE-DESIGN.md)。
3. Windows 实际窗口核对 125% / 150% DPI、键盘、弹窗焦点和深浅主题。Android 涉及平台层时核对 ARM64 CI，并在手机、平板核对触控、横竖屏、分屏、返回键和前后台切换。浏览器预检与真机结果分开记录。
4. 用户可见改动同步[使用指南](USER_GUIDE.md)或[功能与平台一览](FEATURES.md)。涉及主要入口时按[发布手册](RELEASING.md)核对官网、手册与截图，未公开功能保留计划状态。
5. 每批在 PR 或发布说明列出已验证入口、未测范围、回退方法及需要更新的官网页面、手册和截图。一次性计时和设备日志留在 PR 中。路线图仅更新状态、剩余工作和长期验收条件。
