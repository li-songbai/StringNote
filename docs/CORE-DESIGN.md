# 弦笺 Core：设计、契约与变更指南

> **这是一份长期开发契约，不是单次发版说明。** 本文记录 `score` / `library` / `audio` 与 Tauri 原生桥的数据、时轴及持久化边界；各端当前已公开安装包版本以[官网下载页](https://li-songbai.github.io/StringNote/download.html)与[功能矩阵](FEATURES.md)为准。

## 1. 分层与两条主通路

| 层 | 拥有什么 | 不拥有 |
| --- | --- | --- |
| [`stringnote-score`](../crates/score/) | 歌词、和弦、六线谱的 JSON 模型与编辑语义，转调、指法查找/反查，时值和反复展开，旧口令及单曲练琴包格式 | 曲库目录、UI 坐标、设备和声卡 |
| [`stringnote-library`](../crates/library/) | SQLite 曲目、历史、全库自定义项、媒体引用、快照/备份、旧库导入与迁移 | 系统打开文件、实际音频解码及输出 |
| [`stringnote-audio`](../crates/audio/) | 媒体解码、变速、采样合成、节拍、混音、循环与输出时间映射 | 选择曲目、判断小节归属、系统音频焦点 |
| [Tauri 原生桥](../app/Xianpu.Tauri/src-tauri/src/) | IPC 输入与修订版本、文件与权限、播放会话/归属、包与曲库提交协调、系统平台接口 | 不另写一套谱面编辑或节奏算法 |
| [共享 TypeScript](../app/Xianpu.Tauri/src/) | 导入交互/AI 草稿与 Guitar Pro 转换、编辑命令模型、谱面布局/命中、MIDI/PNG/PDF、分享交互 | 不把界面临时状态当存档，不用界面定时器替代音频时钟 |

1. **编辑与存档**：界面读取曲目 ID 与 revision → 命令校验输入/目标 → Library 事务拿到现有 Score → 领域编辑返回新数据 → 同事务更新曲目、搜索索引和撤销历史 → 界面以返回的 revision 与 Score 重新渲染。只改显示不应改数据；错误不提交半个 Score。
   - [曲谱会话](../app/Xianpu.Tauri/src/services/score-session.ts)统一更新当前曲目、伴奏和撤销标签。[激活服务](../app/Xianpu.Tauri/src/services/score-activation.ts)统一协调曲库点选、启动恢复、上下首、排练曲单、删除回退、恢复清空与各导入入口的草稿保护、单调 `activationSeq` 传递、已入库未激活提示及原生核对；打开或清空时切换会话代次，即使重开同一首、修订相同，旧任务也不能写入新会话。已落库但界面过期时仅提示重新打开核对，不能把前端拒收当成数据库回滚。服务测试见[合成会话测试](../app/Xianpu.Tauri/tests/score-session.ts)与[切曲竞态测试](../app/Xianpu.Tauri/tests/score-activation.ts)。
   - [编辑服务](../app/Xianpu.Tauri/src/services/score-edits.ts)在入队时绑定曲目与会话代次，执行时读取最新修订；草稿和延迟确认额外校验原修订。回包必须匹配发起时的会话对象，伴奏设置仅合并修订号与伴奏字段。过载和忙碌拒绝必须给出反馈。服务测试使用[合成会话与模拟命令](../app/Xianpu.Tauri/tests/score-session.ts)。
   - [工作区并发与控制器](../app/Xianpu.Tauri/src/services/concurrency.ts)将前端异步任务分为三类：只读查询（`createLatestQuery` 局部加载 + 单调序号丢弃过期结果，覆盖搜索、指法查图与和声试听预查）、分资源写入（`runScoped("song-meta:<id>")`，非当前曲收藏/改名/分类不抬升全局 `busy`、不打断当前练琴）、独占屏障（`runExclusive`，用于整库恢复、迁移、目录切换、冗余清理与 Windows 退出，进入前排空在途 scoped 写入并在失败/取消时可靠释放）。导航、草稿保护、快捷键/Esc 优先级与高频播放状态订阅分别收敛在 [workspace-controller.ts](../app/Xianpu.Tauri/src/services/workspace-controller.ts) 与 [WorkspaceStatusText](../app/Xianpu.Tauri/src/components/workspace-status-bar.tsx)，禁止根组件 `App` 直接订阅 `usePlaybackClock(state.seconds)`，回归测试见 [workspace-concurrency.ts](../app/Xianpu.Tauri/tests/workspace-concurrency.ts)。
   - **IPC 契约与服务边界**：前端按切曲/曲库、导入导出、伴奏绑定与设置、播放协调四组维护纯类型契约（[score-types.ts](../app/Xianpu.Tauri/src/api/score-types.ts)、[ipc-types.ts](../app/Xianpu.Tauri/src/api/ipc-types.ts)、[binary-framing.ts](../app/Xianpu.Tauri/src/api/binary-framing.ts)）与命令适配器（[score-commands.ts](../app/Xianpu.Tauri/src/api/score-commands.ts)）。为零依赖覆盖自定义二进制头（`x-activation-seq` / `x-score-id` / `x-score-revision`）、`NUL` 分隔帧、Android `binaryBase64` 通道、`#[serde(flatten)]` 旧未知字段保留及 Rust 独立范围校验，选用手工分组契约加共享夹具 [ipc-contract-fixtures.json](../app/Xianpu.Tauri/tests/ipc-contract-fixtures.json) 的双向校验（[ipc_contract_tests.rs](../app/Xianpu.Tauri/src-tauri/src/commands/ipc_contract_tests.rs) 与 [ipc-contract.ts](../app/Xianpu.Tauri/tests/ipc-contract.ts)），不引入 `specta`/`tauri-specta`/`ts-rs`。`src/services/` 禁止引入 React、Tauri WebView、组件或 Hook，`src/api/` 与 `src/services/` 禁止循环依赖，由自动化测试守卫。
   - **增量布局、历史策略与按需加载边界**：[score.ts](../app/Xianpu.Tauri/src/score.ts) 的 `layoutScore(..., previous)` 仅在同画布上下文与排版环境键下按 `(shapeSig, lineJSON)` 复用未变歌词行（重映射 `group: Symbol()` 与 `lineIndex` 防跨行合并分页组）、按 `sectionJSON` 复用未变六线谱段，谱头、谱首总览、分栏与分页始终重算，并与全量 `layoutScore` 做几何及 `paintScore` 绘制流等价回归（[layout-perf.ts](../app/Xianpu.Tauri/tests/layout-perf.ts)）。经 `--release` 60/1,000 行实测，[history.rs](../crates/library/src/history.rs) 的压缩与 `search_text` 合计 `< 0.23ms`，明确保留整份 zlib 快照与整曲 FTS 文本而不引入高风险差分快照。Guitar Pro、MIDI、乐理/练功、二维码/名片与打印模块按首用动态加载，统一经 [lazy-module.ts](../app/Xianpu.Tauri/src/services/lazy-module.ts) 与 [lazy-module-boundary.tsx](../app/Xianpu.Tauri/src/components/lazy-module-boundary.tsx) 自动/手动重试恢复，且离线首用不依赖外部 CDN。
   - **前端五大功能域与设备/会话边界**：前端按曲库外壳（[features/library](../app/Xianpu.Tauri/src/features/library/index.ts)）、写谱（[features/compose](../app/Xianpu.Tauri/src/features/compose/index.ts)）、练琴调音（[features/practice](../app/Xianpu.Tauri/src/features/practice/index.ts)）、乐理练功（[features/theory](../app/Xianpu.Tauri/src/features/theory/index.ts)）、分享设置（[features/share](../app/Xianpu.Tauri/src/features/share/index.ts)、[features/settings](../app/Xianpu.Tauri/src/features/settings/index.ts)）归拢域模块并保留原有 `@/hooks/*` 过渡出口；调音器麦克风/参考音/订阅释放（[tuner-device.ts](../app/Xianpu.Tauri/src/services/tuner-device.ts)）、乐理出题判分/进度聚合与切课单调任务门控（[theory-session.ts](../app/Xianpu.Tauri/src/services/theory-session.ts)）、局域网接收串行化与取消清理多播锁/QR ObjectURL（[lan-session.ts](../app/Xianpu.Tauri/src/services/lan-session.ts)）及设备偏好迁移与缺能力回退（[preferences.ts](../app/Xianpu.Tauri/src/services/preferences.ts)）均收口到无 React/WebView 纯服务层并由 [feature-domains-p15.ts](../app/Xianpu.Tauri/tests/feature-domains-p15.ts) 回归守卫。
   - 谱头编辑通过 `Score::edit_header_changed` 比较规范化后的目标字段，区分字段缺失与显式空值。未变化时保留修订号和重做分支；有变化时与通用编辑共用快照写入、裁剪和索引更新。新增谱头字段需验证返回的变化标记与持久化结果一致。
   - [谱速联动历史](../crates/library/src/history.rs)只记录自动修改的伴奏原速。可写库启动、整库恢复（[backup.rs](../crates/library/src/backup.rs)）与快照恢复（[snapshots.rs](../crates/library/src/snapshots.rs)）均按需补建 `history_bpm` 并在恢复提交后切回 WAL，以曲目和目标步关联 `song_history`，随历史分叉或裁剪级联清理。旧库或旧快照无联动记录时只恢复谱面，绝不推测覆盖手动校准原速。撤销和重做在同一事务核对当前原速、恢复联动值并返回伴奏元数据，保留偏移、倍率与循环。手动修改原速、解绑或重新绑定伴奏时清理该曲联动记录。
2. **从谱到声音**：谱段及小节顺序 → Rust 展开 `TabPlaybackStep`（书写小节、播放第几次经过、列范围、四分音符拍数、MIDI 音高、技巧/击奏）→ 音频核心合成或流式解码伴奏 → 桥返回原伴奏秒数与当前这次经过的小节 → UI 绘制。不让两个谱或两个播放代次共享响应。桌面与 Android 原生差异收敛在 `src-tauri/src/platform/` 与前端 [platform.tsx](../app/Xianpu.Tauri/src/platform.tsx)；iOS/iPadOS 暂无客户端，不能将 Android 目录、WebView 或后台音频方案直接当作 Apple 移动端结论。
   - [六线谱试听](../app/Xianpu.Tauri/src-tauri/src/backing/tab_preview.rs)在启动成功后保留原生分配的 `generation`。谱面与编辑器按该编号查询、暂停、定位和停止。旧编号不得操作新播放，清理上一段声音也不能取消正在准备的下一段。定位完成后沿用当前暂停状态，播放时间仍由原生音频输出决定。

## 2. 记谱、编辑与和弦

| 契约 | 入口与维护要求 |
| --- | --- |
| JSON 兼容与语义分级 | [score/lib.rs](../crates/score/src/lib.rs) 与 [tab.rs](../crates/score/src/tab.rs) 采用 PascalCase、camelCase 别名与 `null_as_default` 边界读取，**必须保留的未知字段**覆盖全 8 层结构（`Score`、`LyricLine`、`ChordPlacement`、`TabSection`、`TabBar`、`TabNote`、`TabColumnMeta`、`BackingMetadata.other`）；**允许规范化的值**限于 UTF-8 BOM 剥离、写回规范 PascalCase、歌词编辑 `\r\n` 清理、`SyncOffsetSec`/`SpeedRatio` 千分位舍入与 `.xianpu.zip` 归档入口归一（`audio/backing.<ext>`、`SchemaVersion = 1`）；**缺省与空值语义**：显式 `null` 按缺省值解码、`Bpm = 0` 表示未设、谱头 `edit_header_changed` 区分字段缺失与显式空值、`Capo`/`Bpm` 只读兼容旧数字/字符串表达且不改写原字段。兼容判断收敛在序列化边界，不预先为整份 `Score` 复制冗余 DTO；格式样本集与全链路往返测试见 [format_compat_corpus.json](../crates/score/tests/fixtures/format_compat_corpus.json)、[score/tests/format_compat.rs](../crates/score/tests/format_compat.rs) 与 [library/tests/format_compat.rs](../crates/library/tests/format_compat.rs)。 |
| 歌词和弦绑定 | `Position` 是 UTF-16 代码单元偏移，行末合法，不能落在代理对之间（[lyric_edit.rs](../crates/score/src/lyric_edit.rs) 按 `char` 与 UTF-16 偏移表对齐）；`BeforeChar` 是同一偏移的字前与字上区别。不要拿 Rust 的字节下标/Unicode 字符数或 UI 的像素坐标入库。用户可见的字形和叠行对齐另做验证，包含补充平面字与组合字，不只测简体字。 |
| 断句、合并、叠行、引用 | [lyric_edit.rs](../crates/score/src/lyric_edit.rs) 负责字位重映射、段落结构、叠行和间奏锚点；[chord_edit.rs](../crates/score/src/chord_edit.rs) 负责移动、粘贴和弦与把位修改。反复/引用行不是独立可写源；调整段落后还要核对间奏、反复和歌词顺序。复制只应复制指定范围，不能无意将目标和弦或引用清掉。 |
| 和弦标记与实际声音 | `Name` 是谱面标记，`ShapeId` 是把位标识。原调、选调/指法调、实际音高（含 capo）是三件事。改谱头标签不是整谱移调命令；整谱移调由 [chord_transpose.rs](../crates/score/src/chord_transpose.rs) 平移根音和斜杠低音，并按目标调选升降号。歌词和弦移调不等于把六线谱指型/伴奏一起移调。不可用字符串全局替换。 |
| 名查图、图反查名 | [chord_catalog.json](../crates/score/src/chord_catalog.json) 与 [chord_voicing.rs](../crates/score/src/chord_voicing.rs) 提供固定、CAGED 与生成把位；[theory_chords.rs](../crates/score/src/theory_chords.rs) 按实际调弦、六弦从粗到细的音高集合/最低音计算名称候选（覆盖三/七/九/十一/十三及 `6/9`、`add11`、`9sus4` 等扩展和弦，搜索 11/13 把位时按乐理允许省略 5/9/11 音，并在查图/发声归一中兼容前置升降号如 `#Fm7`、`bEm7-5` 与国内记号 `m7-4` → `m11`，不改写谱面原名）。Cadd9 原已收录；同一指型可能被解释为 Am7 或 C6/A。语法可保留的符号不保证有候选图；空弦和闷弦不能混同，非标准调弦不能套标准图直接猜。 |
| 单点补指法与常用候选 | [fingering-assist.tsx](../app/Xianpu.Tauri/src/components/fingering-assist.tsx) 和 [add-palette-chord.tsx](../app/Xianpu.Tauri/src/components/add-palette-chord.tsx) 将缺图选择、手画、标准调弦名称候选接到写谱。名称和调弦不被自动改变。仅当前点位使用可独立还原的 `pinned:` ShapeId；检查曲目 revision、旧名、字位、字前/字上和旧指法。不拿不匹配的旧指法套给转调后的和弦；撤销可还原本曲修改。常用候选另表、显式加入、同调同名不覆盖、不是旧谱缺图的隐式默认。旧版读到新 ID 时退化为已有图或纯名称，不保证旧编辑器二次改写后仍保持新图。 |

## 3. 六线谱与时序

- **结构和上限**：[tab.rs](../crates/score/src/tab.rs) 的段落、列数、`Notes`、`ColumnMetas`、标记分开。64 限制的是**每小节网格列**，不是音符数；同一列可多弦。持久化弦索引从细弦计 0–5；`OpenStringMidi` 和指型数组从粗到细，接入时始终显式转换。谱段调弦、capo 覆盖、拍号以及小节级拍号/弱起有独立语义。
- **编辑不是重建整小节**：跨不同列数粘贴保留源网格，防止舍入吞音；缩网格的截断则是明确编辑行为，同时清理超界时值/标记。清空内容保留网格、拍号和未动的演奏路径。连续块复制 2–64 小节仅限同谱段，拒绝跨边缘连音、源反复/跳房、无法保留既有实际顺序的插入。维护 [tab/block.rs](../crates/score/src/tab/block.rs) 时先验证候选，再一次提交。
- **保存的乐谱 vs 演奏记录**：[tab/playback.rs](../crates/score/src/tab/playback.rs) 校验 GP 导入的段落路径和小节序号，符合时复用原路径；结构身份或反复语义改变时从现有标记重算。候选修复将「原谱多房号」与「无跳房 / 一房 / 二房」分开：普通保存或改拍号保留原 mask，明确改房号才移除旧 mask 并令导入路线在受影响段失效，按现有可表示的标记重算。测试一/二房、共享房号、弱起、前后跳、跨小节连音中断及无效范围。**编辑器显式选 A/B** 按书写小节直走；[练琴联动](../app/Xianpu.Tauri/src-tauri/src/backing/guide_cache.rs) 的访次由实际展开的路径和原伴奏时轴计算。不要按书写小节编号去重访次。
- **同一音乐规则，多种用途**：听音、练琴引导、谱面标记和 MIDI 输出不能随意各自算一遍。复用 Native preview steps，区分被迫的降级路径与预期差异。查看[音频](#5-音频时轴和会话)及下面的导出条目。

## 4. 导入、分享、导出与曲库

### 格式的责任和降级

| 用户入口 | 源码以及不得丢失的内容 |
| --- | --- |
| 曲谱 JSON、旧 WPF 库 | [`decode_score_file`](../crates/score/src/lib.rs) 是外部单曲入口：按曲谱集合形状鉴别，区分旧整库、AI 草稿和 TAB 片段，显式的空谱合法。收到分享/OS 文件入口后用同一解码，不允许任意 JSON 混进曲库。旧数据库/伴奏/练功走 [legacy_migrate.rs](../crates/library/src/legacy_migrate.rs)、[legacy.rs](../crates/library/src/legacy.rs)、[legacy_backing.rs](../crates/library/src/legacy_backing.rs)，包含 WAL 校验、只读旧库和可重试迁移，禁止覆盖旧文件。 |
| 歌词 TXT/LRC | [lyric_import.rs](../crates/score/src/lyric_import.rs) 2 MiB，支持 BOM、UTF-8 与无 BOM 时 GB18030 后备；保留可解释的段落/叠行/和弦锚点，歌词时间标记不是给伴奏自动配拍的承诺。测试中文变体、无时间戳、同次时刻多歌词和原文损坏。 |
| AI 识谱或编排 | [ai-score.ts](../app/Xianpu.Tauri/src/ai-score.ts) 与 [ai-import-preview.ts](../app/Xianpu.Tauri/src/ai-import-preview.ts) 宽容解析（支持将原谱明确画出的特殊指法如 `[Am7:xx5555]` 或 `frets` 落为逐点 `pinned:` ShapeId，短句合并按和弦指法图占宽校验不产生孤字折行），生成规范 Score 并在写前预览数量/警告（含弹唱谱缺图和弦与纯过渡和弦行提示）；[ai-import.tsx](../app/Xianpu.Tauri/src/components/ai-import.tsx) 把快照绑定曲目 ID/revision，用户分开确认新建或追加。Rust 的 `append_score_content` 追加歌词/TAB 并重新定位间奏，默认不套用源曲标题、调号和全曲设置。候选修复先解析追加行引用的旧式曲内指法，固化为逐点自包含 ShapeId（兼容已有 36 品数据），不合并两首歌的指法表。无法在源谱解析的自定义引用不借用目标同名 ID，保留原和弦名。预检不能替代核心不变量校验，也不应静默改动原谱或整个库。 |
| Guitar Pro / ASCII / 片段 | [guitar-pro.ts](../app/Xianpu.Tauri/src/guitar-pro.ts) 选轨，用 AlphaTab 做 GP 演奏路由，保留调弦、capo、弱起/变拍、常见技巧与推弦；网格放不下拒绝并定位，近似起点/多声部合并/速度变化有提示。[tab/ascii.rs](../crates/score/src/tab/ascii.rs) 导入六行以 `|` 分段的 ASCII；不能把文本对齐当完整节奏。替换**当前谱段**的操作核对接收处位置与新路径/调弦，不能重建整首歌。 |
| 口令、二维码、曲谱名片 | [share-code.ts](../app/Xianpu.Tauri/src/share-code.ts)、[share-card.ts](../app/Xianpu.Tauri/src/share-card.ts)、[legacy_share.rs](../crates/score/src/legacy_share.rs)、[share_gzip.rs](../app/Xianpu.Tauri/src-tauri/src/share_gzip.rs)。旧编码继续解码；共用 Score，不含伴奏；同一首用口令和文件往返比音符/指法/字位，不能只比标题。隐形两行被聊天裁剪时走纯文本或文件。不能把二维码扫描等同局域网发现。 |
| `.xianpu.zip` 与附近互传 | 定义及限额在 [score/lib.rs](../crates/score/src/lib.rs) / [pack_export.rs](../crates/score/src/pack_export.rs)：单曲 JSON、backing.json、伴奏文件。64 MiB 总量、展开体积及 32 条目受限，声称带伴奏却缺文件或为空要报错。同步偏移、循环、BPM、速度和伴奏属于该曲，导入生成新曲目标识。文件、系统打开、Android 接收和附近互传入库前，以与直接绑定相同的音频读取/声道和采样率检查拒绝不支持的伴奏；不在 SQLite 写事务内解码。附近互传在 [lan_nearby/mod.rs](../app/Xianpu.Tauri/src-tauri/src/lan_nearby/mod.rs) 通过 TLS 1.3 ALPN 协商 `stringnote-nearby/2`（一次 8 位 SAS 配对后保持前台会话，可点选或勾选多首连续发送，按单首流式暂存、逐首校验提交并支持拒收/跳过不拆连，5 分钟空闲超时且不持久化跨会话静默信任）并兼容旧版 `stringnote-nearby/1`。旧库缺伴奏文件时仍允许加载谱面编辑与解绑，播放时提示更换。 |
| PNG / A4 PDF / MIDI | [布局](../app/Xianpu.Tauri/src/score.ts) 与[导出服务](../app/Xianpu.Tauri/src/services/score-export.ts)共用分页绘制，开始导出即冻结目标 ID、修订与静态 `printLayout`（拒绝随屏重排或 `editableScoreLayout` 编辑态），保存对话框期间切曲仍导出确认版本或中止，并净化 Windows 保留文件名。PNG 可带曲谱数据，PDF 是可读成品。MIDI [编码层](../app/Xianpu.Tauri/src/midi-export.ts) 使用 480 TPQN，正常 TAB 导出用 Core 步、保留弱起/反复和表达；歌词和弦轨无原始时值，仅作近似编配素材，不是演唱节奏也不是吉他采样。候选修复由 Core 和声公式提供歌词和弦音高（含扩展音、斜杠低音与 capo），TS 只编码时值与事件；未知和弦留空并提示，不猜大三和弦。 |

### 数据保存边界

1. **单曲、模块职责与文件**：`stringnote-library` 内部按核心入口与迁移（[lib.rs](../crates/library/src/lib.rs)）、只读查询/搜索/导航（[query.rs](../crates/library/src/query.rs)）、单事务写入与分类变更（[edits.rs](../crates/library/src/edits.rs)）、媒体摘要存储与校验（[media.rs](../crates/library/src/media.rs)）以及历史/快照/备份/清理/迁移子模块组织。曲目用 UUID 标识、SQLite WAL 管理记录、音频按内容摘要复用；副本/导入不覆盖同名曲。伴奏引用与曲目关联，不因解除一首就删除磁盘音频。进程内写事务失败时通过 `CreatedAssets` 回滚清理本次新建的未提交音频且绝不删除既有共享资源；异常断电或进程崩溃残留的未引用资源仍由受控清理收尾，不能把文件系统操作说成 SQLite 自动回滚。
2. **修订与撤销**：[history.rs](../crates/library/src/history.rs) 的立即事务按 ID/revision 读取；快照、曲目、FTS 一起提交；无变化不进历史，单曲最多 50 步撤销，撤销后新编辑剪掉 redo。伴奏、设置、整库候选不是歌词/音符级撤销的同一个域。耗时操作不能只记住曲名或当前 UI 行号。
3. **历史快照、结构升级与整库 ZIP**：[snapshots.rs](../crates/library/src/snapshots.rs) 只保 DB 并引用现有媒体，自动快照有变更且至少隔 24h、轮转 5 份，不替代整库 ZIP。[lib.rs](../crates/library/src/lib.rs) 的 v1/v2 → v3 结构升级在单个 `Immediate` 事务内执行，升级中断原子回滚至原版本且可重试；未知未来版本（如 `version = '4'`）在 `open`、`open_existing`、`open_read_only` 与 `restore_backup` 均明确拒绝且对原库零字节改写。[backup.rs](../crates/library/src/backup.rs) 导出一致性 DB 与引用媒体；恢复前在 staging 中升级 v1/v2 并校验完整性、外键、资源大小与摘要，留恢复前安全快照后才提交，同时保留 v2 备份中已有的 `song_history` 撤销链。自定义项、练功、收藏及真歌等有各自合并/留存规则，不等于逐曲合并两台设备。测试失败恢复时原库与媒体内容保持不变。
4. **清理与迁移**：[media_cleanup.rs](../crates/library/src/media_cleanup.rs) 计算当前库和快照引用，预览及确认范围不同时阻止删除。[directory_copy.rs](../crates/library/src/directory_copy.rs) 与 [library_location.rs](../app/Xianpu.Tauri/src-tauri/src/library_location.rs) 协作处理本地/可移动介质路径；断连退只读，不自动创建两套可写曲库。旧 WPF 路径只读，Windows 专属发现不进 Android。

5. **其他本地数据不是曲谱字段**：[real_song.rs](../crates/library/src/real_song.rs) 管独立真歌、调性与媒体引用；[notebook.rs](../crates/library/src/notebook.rs) 与 [drill_progress.rs](../crates/library/src/drill_progress.rs) 有各自数据及合并规则。前端[练习段](../app/Xianpu.Tauri/src/practice-segments.ts)与[练琴曲单](../app/Xianpu.Tauri/src/rehearsal-setlist.ts)另有本地存储，不要默认进入单曲包或整库 ZIP。若要迁移这两类记录，先约定去重键、缺曲处理和恢复优先级再改格式。
6. **原生命令复用、错误分类与锁序约定**：[commands/mod.rs](../app/Xianpu.Tauri/src-tauri/src/commands/mod.rs) 统一收口 `with_library`、`edit_score_in_library`、`load_decoded_score`、`load_practice_pack_for_export`、`split_nul_framed_payload` 与 `import_score_file_from_path`，并以 `CommandErrorKind` 区分版本冲突（`VersionConflict`）、取消/过期（`Cancelled`）、文件与只读错误（`FileError`）、设备不可用（`DeviceUnavailable`）与参数校验（`Validation`）。原生锁序必须遵守：① `Mutex<Library>` 与 `BackingState.0` 绝不嵌套持有；② `BackingState` 内部只允许释放 `.0` 后再取 `.2`（`AuditionSlot`），禁止反向获取；③ 绝不跨 `.await` 持有任何同步 `MutexGuard`（全部 `async fn` 命令经 `spawn_blocking` 隔离）；④ 练琴包导出读盘（`load_practice_pack_for_export`）、真歌音频读盘校验（`real_song_audio_ref` + `read_verified_real_song_audio`）、音频解码（`Track::open` / `Track::decode` / 旧库时长探测）与音色合成全部在 `Mutex<Library>` 与 `BackingState` 锁外执行；⑤ Windows 专属旧版 WPF 目录探测隔离在 [platform/windows/mod.rs](../app/Xianpu.Tauri/src-tauri/src/platform/windows/mod.rs)（`platform::default_legacy_wpf_dir`），不渗入共享命令层，亦不放宽 CSP 或 capability 权限。回归测试见 [p17_tests.rs](../app/Xianpu.Tauri/src-tauri/src/commands/p17_tests.rs) 与 [edits.rs](../crates/library/src/edits.rs)。

## 5. 音频时轴和会话

- **三种时间单位**：谱面用四分音符时值（GP 弱起的 tick 是 960 每四分音符）；伴奏同步偏移 `SyncOffsetSec`、保存的 A/B 和 seek 使用**原音频秒数**；变速后的采样/播放器时间映射回原秒数，以原秒数驱动 UI。64 BPM / 4 拍小节是 3.75 秒；0.75× 时听 5 秒，但原时间轴仍走 3.75 秒。
- **对齐与声音**：[桥的 guide_timeline](../app/Xianpu.Tauri/src-tauri/src/backing/guide_cache.rs) 累加 Rust 展开的各步时值后加 offset；没有时值的歌词没有时间轴。不因示范声或节拍器静音改变游标。伴奏、吉他、节拍器分别调增益；伴奏内的跟拍和吉他示范与伴奏流共时钟，不另开漂移的浏览器计时器。[practice_mix.rs](../crates/audio/src/practice_mix.rs) 管混音、预备拍和拍号；[soundfont.rs](../crates/audio/src/soundfont.rs) 管吉他采样和技巧，四个内置与自定义音色槽（由原生桥验证，不混入曲谱格式）在载入时按 `(音色包, 槽位, 箱体润色开关)` 分别执行 ITU-R BS.1770-4 K 加权 RMS 响度校准，并通过无状态软限幅（`> 0.92`）保持窗口与整谱渲染逐样本一致，同时统一原生试听与 Web Audio 单音采样响度；Rust 与 Web Audio 木鱼节拍器共用基准幅值（`0.37 / 0.48`），前端三处混音入口（设置、上琴练曲、每日练功）及练耳/律动共用同一套持久化的听感幂律音量曲线（`(p/100)^1.8`）。
- **循环和变速**：[backing_stream.rs](../crates/audio/src/backing_stream.rs) 流式读、变速不应改音高，速度 0.50–1.50×，A/B 至少 0.1 秒且在音频范围内。伴奏 1.00× 原速基准 `backing.base_bpm` 与练习倍速 `speed_ratio` 分离：按练习 BPM 或倍速变速只更新 `speed_ratio`、不反写 `base_bpm`，且日常对齐/循环/倍速操作不夹带未保存的原速草稿；[library/lib.rs](../crates/library/src/lib.rs) 的 `edit_header` 在修改有效曲谱 BPM 时，仅当 `backing.base_bpm` 仍等于旧曲谱 BPM（或未设时的默认 80）才同事务同步，保留用户手工校准值，练琴界面在二者不一致时提示并提供一键按曲谱原速恢复。[tab_loop.rs](../crates/audio/src/tab_loop.rs) 到循环边界切换最新的预备段，预备拍只走一次。分开验未按播放先选段、原地换速、seek、停/续、重复两轮以及 A 点之前已在响的连音。节拍器结束或辅助轨停不应重置另一轨。
- **曲目归属、播放源共存与平台生命周期**：原生音频层拆分为纯协调层[coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs)与独立播放源[backing_track.rs](../app/Xianpu.Tauri/src-tauri/src/backing/backing_track.rs)、[tab_preview.rs](../app/Xianpu.Tauri/src-tauri/src/backing/tab_preview.rs)、[metronome.rs](../app/Xianpu.Tauri/src-tauri/src/backing/metronome.rs)、[audition.rs](../app/Xianpu.Tauri/src-tauri/src/backing/audition.rs)、[guide_cache.rs](../app/Xianpu.Tauri/src-tauri/src/backing/guide_cache.rs)。同一个锁约束当前曲目、owner、generation 与单调 `activation_seq`（含最近已删曲目防重激活与只读核对命令 `active_playback_score`），`backing_position` / `backing_duration` / `seek_backing` 均核对 `scoreId` 与 `generation`，旧回包不得移动新曲游标，暂停中定位保持暂停；共存规则：
  - **伴奏启动**：必须停止六线谱试听、独立/托盘节拍器与独立吉他试听（伴奏内跟拍与示范走同一 `BackingStream` 共享时钟）。
  - **六线谱试听启动**：必须停止活跃伴奏、独立/托盘节拍器与独立吉他试听，避免双时钟叠音。
  - **独立/托盘节拍器启动**：活跃或暂停伴奏存在时拒绝启动并引导使用伴奏同步跟拍；存在六线谱试听时必须停止试听；允许短时和弦/音阶试听（`AuditionSlot`）混音。桌面切歌保留 `metro_from_tray` 托盘节拍器。
  - **独立吉他试听（`AuditionSlot`）**：替换前一次 `AuditionSlot`，允许在伴奏/节拍器/试听期间短暂点按混音；调音器开启麦克风时主动停止独立试听，调音器独占释放 `MediaStream` 与 `AudioContext`。
  - **中断与恢复状态机**：[coordinator.rs](../app/Xianpu.Tauri/src-tauri/src/backing/coordinator.rs) 按 `InterruptionKind`（`TransientFocusLoss` / `PermanentFocusLoss` / `DeviceDisconnected` / `BackgroundStop` / `BackgroundKeep`）区分中断来源：仅当伴奏处于活跃播放且遭遇短时系统焦点中断时登记 `ResumeCandidate { score_id, owner, generation }` 并允许原曲原代次恢复；用户主动暂停（`pause_backing`）、主动停播（`stop_backing`）、换曲、耳机拔出（`DeviceDisconnected`）、永久失焦或非续播切后台均清空候选且绝不自动复播。
  - **四类原生缓存键、容量、失效与锁边界**：耗时解码（`Track::open`）、窗口合成（`render_backing_guide_window` / `Playback::prepare_tab`）与自定义音色校准（`prepare_custom_soundfont`）均在 `BackingState` 互斥锁外执行，避免阻塞查询与切曲：
    - 音轨缓存 `Backing::track`（容量 1）：键为当前 `audio: Arc<PathBuf>` 指针身份，切曲、解绑/换伴奏、整库恢复时清空。
    - 伴奏示范缓存 `Backing::guide_cache`（上限 2 条 / 64 MiB LRU）：键为 `(score_id, revision, section, bpm, speed_bits, tone, studio_tone, soundfont_version)` 加时间窗覆盖；仅在谱段全曲无可播音符时缓存 `None`（偏移前空窗 `req_end <= 0` 不写通配 `None` 避免污染后续窗口），切曲、换伴奏与整库恢复时清空，延迟后台任务随 `PendingLazyGuide` 析构取消。
    - 六线谱试听缓存 `Backing::tab_preview_cache`（上限 3 条 / 96 MiB LRU + 并发去重）：键为 `(score_id, revision, section, loop_bars, from_editor, bpm_bits, tone, studio_tone, soundfont_version)`，整库恢复调用 `clear()` 递增 `epoch` 防止在途旧渲染完成后回填。
    - 音色缓存 [soundfont.rs](../crates/audio/src/soundfont.rs)（4 个内置 `OnceLock` 槽 + 4 个自定义 `RwLock` 覆盖槽，单文件 ≤ 64 MiB）：每次替换/重置递增 `CUSTOM_SOUNDFONT_VERSION` 自动令 `guide_cache` 与 `tab_preview_cache` 的键失效。
  - **设备与资源释放**：切歌、停播或整库恢复时 drop 活跃流并终止 `"stringnote-backing"` 后台解码线程，取消未完成的 `PendingLazyGuide`；所有播放源闲置或 Android 非保活中断时由 `BackingState::release_idle_device` 释放底层 `AudioOutput`（下次播放自动按需重开）。
  - **绑定与平台边界**：过期打开或延迟导入（`activated: false`）不得替换当前音轨，伴奏文件绑定/替换、解绑、真歌转入与旧库补绑统一经由[伴奏绑定服务](../app/Xianpu.Tauri/src/services/backing-binding.ts)分阶段核对目标，且原生仅在仍为当前曲时通过 `refresh_if_score` 刷新播放对象并清理旧 `guide_cache` 与前端 cue 缓存；Android 在[PracticePlugin.kt](../app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlugin.kt)前台持焦与[PracticePlaybackService.kt](../app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlaybackService.kt)后台续播期间均监听 `ACTION_AUDIO_BECOMING_NOISY`（耳机拔出）与音频焦点变化并通知停播；换歌/退后台/失焦的旧回调不能复播，修改 B 不打断 A。导入单飞确认与错误分类见[导入服务](../app/Xianpu.Tauri/src/services/score-import.ts)与[错误分类](../app/Xianpu.Tauri/src/services/io-errors.ts)，测试见[P0-2 自动化测试](../app/Xianpu.Tauri/tests/score-io-p02.ts)与[原生协调测试](../app/Xianpu.Tauri/src-tauri/src/backing/tests.rs)。Android 休眠、真实耳机拔出、权限、前台服务及 Windows/macOS 物理声卡切换仍须实机验证。



## 6. 测什么才算改完

| 改动域 | 自动化/源码起点 | 仍须检查的实际行为 |
| --- | --- | --- |
| 格式、写谱、和弦 | [format_compat.rs](../crates/score/tests/format_compat.rs)、[lyric_import.rs](../crates/score/tests/lyric_import.rs)、[lyric_structure.rs](../crates/score/tests/lyric_structure.rs)、[transpose.rs](../crates/score/tests/transpose.rs)、[候选指法](../crates/score/tests/chord_assist.rs)、[前端 suite](../app/Xianpu.Tauri/tests/suite.ts) | 至少一份旧谱和新谱往返；字前/字上、行末、叠行/引用与间奏、转位+capo；安卓用触控、桌面用鼠标和键盘。 |
| TAB、节奏、导入和输出 | [tab.rs](../crates/score/tests/tab.rs)、[score_file.rs](../crates/score/tests/score_file.rs)、[suite.ts](../app/Xianpu.Tauri/tests/suite.ts)、[跨端验收](FUNCTIONAL-ACCEPTANCE.md) | GP 弱起/变拍/共享房号/多次访次、ASCII 与不同网格；耳听并对照游标，PDF/PNG 页面边界及 MIDI 事件，不能只看导出文件存在。 |
| 分享、练琴包、备份/迁移 | [share.rs](../crates/score/tests/share.rs)、[practice_pack.rs](../crates/score/tests/practice_pack.rs)、[storage.rs](../crates/library/tests/storage.rs)、[read_only.rs](../crates/library/tests/read_only.rs)、[fault_recovery.rs](../crates/library/tests/fault_recovery.rs)、[library/format_compat.rs](../crates/library/tests/format_compat.rs)、[跨端及局域网验收](FUNCTIONAL-ACCEPTANCE.md#局域网互传专项回归) | 用隔离库检验合法/缺损、未确认时不写入、新曲不覆盖同名；mDNS 发现非认证，TLS 比码与接收确认后才入库；尺寸上限与失败恢复、旧库 WAL；系统文件选择器与实际手机剪贴板/分享接收。 |
| 音频、循环与平台 | [audio/lib.rs](../crates/audio/src/lib.rs)、[soundfont.rs](../crates/audio/src/soundfont.rs)、[backing/mod.rs](../app/Xianpu.Tauri/src-tauri/src/backing/mod.rs)、[Android 实机项](FUNCTIONAL-ACCEPTANCE.md#android-使用与验收) | 真实音频设备、不同速度下 A/B 与 seek、预备拍、暂停/切歌、两轮循环和峰值内存；Android 音频焦点/退后台与耳机插拔，Windows 托盘/设备切换，Mac Beta 独立核查。 |
| 架构、契约与依赖治理 | [check-architecture.mjs](../scripts/check-architecture.mjs)、[check-dependencies.mjs](../scripts/check-dependencies.mjs)、[business-flows-p22.ts](../app/Xianpu.Tauri/tests/business-flows-p22.ts)、[p22_flow_tests.rs](../app/Xianpu.Tauri/src-tauri/src/commands/p22_flow_tests.rs)、[ipc-contract.ts](../app/Xianpu.Tauri/tests/ipc-contract.ts) | 自动化覆盖服务层边界、零运行时循环依赖、前端 `invoke` ↔ Rust `generate_handler![]` 一致、npm/Cargo 来源与 SPDX 许可、入口分包体量及双端核心业务链路；**证据分级**：模拟 IPC、隔离 SQLite + `BackingState`、桌面/移动端窗口与真实硬件分别记录，不以模拟测试替代真机。外部工具（ESLint / dependency-cruiser / cargo-deny / Vitest）仅在证明现有 `tsc` AST + `esbuild` + `node --test` + `clippy` 存在明确缺口（如 CVE 漏洞库审计）时评估引入。 |

本地基础验证（按影响范围执行）：

~~~sh
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
npm --prefix app/Xianpu.Tauri test
npm --prefix app/Xianpu.Tauri run build
node scripts/check-dependencies.mjs --cargo-licenses --bundle
~~~

Tauri workspace 测试前如缺前端产物，先构建前端；有本机 F 盘构建约定时按[发布手册](RELEASING.md)加载工具链，不将临时数据或产物放进日常项目。涉及共享 Core、通用 IPC 或格式，按现有分流验 Windows、Android 和 macOS，不能用一端的 CI 代替三端实机。涉及媒体性能补量化记录：使用的封装、长度、采样率、速度、区间、首播耗时与中断情况，标注设备；无头/内存测试不证明扬声器、蓝牙或后台行为。

### 待量化与后续观察

- **CORE-05（慢盘/高 I/O 延迟下的伴奏流欠载边界）**：[`BackingStream::next`](../crates/audio/src/backing_stream.rs) 在消费空块时阻塞等待有界队列，循环边界重开解码器、seek 需等新块。未在慢设备实测出队列耗尽耗时前，不盲目改为静音填充以免游标与节拍器跑快；后续优化须先用可控迟缓源量化首播、seek 与回环耗时。
- **CORE-06（常用候选指法表的自动快照摘要）**：自动快照变更摘要 [`snapshot_fingerprint`](../crates/library/src/snapshots.rs) 目前覆盖 `library_custom_chords`，未计入 `library_chord_suggestions`（手动快照与整库 ZIP 仍完整包含该表）。若后续要求“仅新增常用候选而未改曲目”也触发 24h 自动快照，需补齐非空表摘要并保持旧库无该表与空表等价。

## 7. 核心改动 PR 的文档与验证清单

- **说清影响**：写明用户能看到什么改变、涉及的 crates/桥/前端入口、影响平台和旧数据。纯内部重构如不改契约/外部行为，在 PR 写“不影响”及依据，不硬改正文或新增机械 CI 阻断。
- **同一个 PR 同步**：变更持久化格式/迁移、撤销或恢复范围、和弦/谱段/反复语义、导入验证或降级、时轴/循环、共享输出或跨端契约时，**必须更新本设计的对应节与测试矩阵**，并把要保留的不变量写成回归测试。已有不一致在走查记录标注修复提交与证据，不把历史观察全部复制回正文。
- **用户入口另验**：若菜单、支持平台、公开格式、可见操作或版本改变，按[发布手册](RELEASING.md)同步 README、[功能矩阵](FEATURES.md)、[使用说明](USER_GUIDE.md) / 生成的网页版和验收项；未发布变更只写候选说明，不提前改当前公开承诺。
- **留可复查的证据**：PR 描述写“行为变化或无影响原因 / 测试级别与结果 / 同步的文档或不适用原因 / 仍需真人验的设备”。有格式和行为权衡时，把“为什么这样做、保持了什么、拒绝或降级策略、回滚或兼容方式”记进本设计；测试标注关联问题或契约，下一次不用从聊天记录反推。

历史改动与走查修复可按 Git 查；工程原则、分支规则与发布分别以[工程规范](ENGINEERING-STANDARDS.md)、[AGENTS](../AGENTS.md)、[发布手册](RELEASING.md)为准。
