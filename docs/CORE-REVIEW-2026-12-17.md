# Core 代码走查 · 2026-12-17

本记录保留以 `1c5e3dd` 为基线的审查和候选验证证据，不等于新版本验收。补指法及 CORE-01～04 随 #72（c3f1778）进入 Windows / Android v2.0.5；macOS 2.0.3 Beta 不受本次发行影响。表中“旧行为”表示并非由该候选引入，不表示已经逐个验证所有公开安装包。以[设计与变更指南](CORE-DESIGN.md)为长期契约；后续修复在对应编号下补提交、体验影响和验证，勿删掉当时的边界。

- **已复现**：在独立 F 盘审查工作区以合成谱、测试录音和临时曲库运行；未读写用户曲库。
- **代码确认**：调用路径可查，不代表性能或设备故障已实测。
- **待实机**：实际输出、平台行为、复杂设备和网络。没有用源码检查或绿色 CI 写成实机通过。

## 候选阶段修复与回归记录

以下记录的是合并前的修补与验证，不能替代发布、安装、真机和声卡复测。

| 问题 | 候选处置 | 回归证据 |
| --- | --- | --- |
| CORE-01 | 文件及 Android 走统一入库前音频探测，附近互传调用同一校验但不激活播放，直接绑定共享底层验证；旧曲目保留，播放失败提示更换伴奏。 | Tauri `practice_pack_rejects_unplayable_audio_before_any_library_write` 和 `nearby_pack_checks_playability_before_persisting`：四声道拒收，无新曲/媒体残件；双声道可导入，原曲 revision 未变。 |
| CORE-02 | 追加只固化来源曲内可解析的指法，不合并目标表/全局库。来源缺失的旧自定义 ID 不误绑目标同名指法。 | Core `append_keeps_a_source_local_diagram_without_replacing_a_same_named_destination` 覆盖同名冲突、Unicode 字位、字前、源把位 25 品、反复与弱起、保留目标 BPM、序列化再读。 |
| CORE-03 | 普通保存保留源 GP 多房号；显式改成无跳房或一/二房使当前小节的旧 mask 及对应 GP 轨迹不再生效。 | Core `explicitly_clearing_or_choosing_an_ending_drops_only_the_edited_imported_mask`：保留往返、清除和一/二房分别验证，别的小节/音符/拍号/弱起不变。 |
| CORE-04 | 歌词和弦 MIDI 使用 Core 音程表及实际低音、capo，未知和弦留空保留时长；TAB 音符、跳房和技巧走原通路。 | Core `lyric_midi_interprets_extensions_inversions_capo_and_unknown_labels` 加前端 MIDI 事件级测试：Cadd9 包含 D，G/B 最低为 B；9、sus、半减和弦、capo、未知名称、现有 TAB 反复/推弦/倚音通过。 |

本轮候选验证：Windows 隔离工作区 211 项 Rust 测试通过，Clippy（零警告）、前端测试与生产构建通过。另用合成谱把 Rust 返回的音高映射经 JSON 送入 TS 编码，再读实际 MIDI 音符事件：变调夹 2 品时 Cadd9 仍保留升高后的九度音，G/B 的低音随 capo 成为 C♯，未知名称保留空小节。

CORE-05（音频线程欠载）及 CORE-06（候选表快照摘要）仍开放，本次不修改。

## 原始发现与建议顺序

| 编号 | 优先级 / 证据 | 现象与影响 | 开发收口及验收 |
| --- | --- | --- | --- |
| CORE-01 | **P1 已复现** · 旧行为 | **容器能导入，但伴奏后来不能播。** [PracticePack::read](../crates/score/src/lib.rs#L320) 验包和资源是否存在；[Library::import/store_audio](../crates/library/src/lib.rs#L229) 写前验支持的文件头，不等于解码或声道支持。普通四声道 PCM 测试录音打包后可导入为新曲，歌曲数增加；[Track::open](../crates/audio/src/backing_stream.rs#L59) 拒绝超过双声道，实际播放开启才报错。直接绑定伴奏的 [attach_backing](../app/Xianpu.Tauri/src-tauri/src/lib.rs#L404) 反而会先解码。文件导入/Android 原生接收/附近练琴包不是同一层的“可播证明”。 | 优先在应用层将可播校验统一到入库前，避免在 SQLite 写事务中做长解码；不要让 library 反向依赖 audio。任选拒绝并保留原库，或明确询问是否只导入纯谱。用正常双声道及不受支持的媒体各测新曲、安卓系统入口和附近互传；不可确认带伴奏成功后才发现不能播放。 |
| CORE-02 | **P1 已复现** · 旧行为 | **追加谱面丢失旧式曲内自定义把位的依赖。** [append_score_content](../crates/score/src/lib.rs#L156) 将行与 TAB 追加、重定位，保留 `custom:调:名称` ID，却不带入源谱 `CustomChordPalette`。接受原生 JSON 的 AI 追加仍可走这条路；目标缺对应条目时会回退到默认图或只有名称，难以听/弹原把位。合成样例确认同一导入中候选新增的自包含 `pinned:` 串仍随行保留。 | 明确定义追加的字段所有权。不要整包覆盖目标 palette；宜将实际被引用的旧指法转换成独立点位，或仅合并无冲突引用。验源/目标同名不同指法、跨调、无可用图、撤销、JSON/练琴包再导。若不支持，预检给出哪一个指法不会跟来。 |
| CORE-03 | **P2 已复现** · 旧行为 | **GP 共享房号在“小节属性”看似无房号，保存后仍按原路线。** [GP 转换](../app/Xianpu.Tauri/src/guitar-pro.ts#L163) 将多房位写 `AlternateEndingMask`，普通选择字段可为 0，界面已显示「无跳房」；[小节设置](../crates/score/src/tab.rs#L1106) 只有显式选择一/二房才删除 mask。在合成双小节谱经小节设置命令提交「无跳房」后，mask 和 GP 路由序号未变，普通预览仍经过两遍；显式编辑器 A/B 按书写顺序只经过两节，这是设计差异。影响集中在共有房号编辑，不说所有 GP 路由都错。 | 将“保留 GP 多房号”和“清除房号”做成两个明确操作；能改 mask 时复核原路径失效提示和撤销。普通音符编辑/清空不能把 GP 跳转误删；要跨试听和 MIDI 验同一路径。 |
| CORE-04 | **P2 已复现** · 旧行为 | **歌词和弦 MIDI 简化了实际和声。** [midi-export.ts](../app/Xianpu.Tauri/src/midi-export.ts#L57) 截掉斜杠低音、扩展音只有部分识别；读取实际 MIDI 事件：Cadd9 得 C–E–G（无 D），G/B 最低为 G 不是 B。试听/纸谱可正确，而导入编曲软件后听感不同。TAB 正常导出走 Rust steps，与该歌词和弦轨不是同一个转换。歌词本身无原始节拍，定时及独立分轨也是编配近似，不作为此次规格错误。 | 要么在导出前明确“基础和弦编配，扩展音及转位可能省略”，要么复用统一符号解释/选定把位生成 MIDI。优先加 Cadd9、G/B、静音弦和 capo 的事件级测试，再决定歌词节奏是否另做功能。 |
| CORE-05 | **P2 代码确认，性能未实测** | [伴奏流 BackingStream::next](../crates/audio/src/backing_stream.rs#L177) 在消费空块时阻塞等队列；循环边界会重开解码器，seek 还要等新块。虽已有生产者、有界缓存、原速采样与循环回归测试，但高 I/O 延迟或慢设备下没有“最坏等待不拖住音频输出”的证据。不是已经确认有爆音/卡顿，也不应在没有对照前改成静音填充让游标跑快。 | 在慢磁盘/移动设备收集队列耗尽、首播、seek 和循环重开耗时；用注入可控迟缓源测试。根据数据选择预读或受控欠载策略，须对齐 A/B、节拍器与原时间轴。 |
| CORE-06 | **P2 候选代码确认，范围较小** | 自动快照变更摘要 [snapshot_fingerprint](../crates/library/src/snapshots.rs#L62) 覆盖原本的 `library_custom_chords`，未列补指法分支新增的 `library_chord_suggestions`。只加常用候选、曲目本体没变化时未必触发自动快照；手动快照/整库恢复走 DB 复制及独立集合合并，不等同丢记录。 | 决定候选是否计入自动快照“有变更”，若计入则加专表的非空摘要，保留旧库无该表与空表等价；补仅候选变化、备份恢复、旧库恢复不覆盖默认指法的用例。 |

### 四项复现的入口与预期

1. **CORE-01**：导入结构完整但含应用不支持的四声道音频的测试练琴包。预期在显示“带伴奏导入成功”前拒绝或得到明确的“只导谱”选择。实测 pack/container + Library 收入新曲，播放器拒绝媒体；应用文件/Android 转入指向相同存储链路的结论来自源码，不是 GUI 真机录屏。
2. **CORE-02**：向已有曲谱追加一份原生 JSON，旧自定义把位只在源曲内的指法表中定义。预期出现的两个谱标记都仍可解析，且不覆盖目标谱的旧按法。实测保存的旧 ID 悬空，目标没有对应表；同份样例的新 pinned ID 不依赖该表。
3. **CORE-03**：GP 共有房号转成原生后，在当前小节属性中提交「无跳房」。预期移除共享房号或明确提示仍保留 GP 原演奏路线。实测命令为 0 仍留 mask，原序列继续按两遍展开。合成样例模拟 GP 转换产出的字段，未借用用户的原 GP 文件，也未实机操作该控件。
4. **CORE-04**：含 Cadd9、G/B 的两份极小合成歌词谱走相同 MIDI 导出模块。预期可辨认扩展九音和转位低音；实测分别丢 D、保留 G 低音。原始谱/伴奏数据正常，差异只在歌词和弦的编配导出。

本轮走查最初建议先处理 **CORE-01 让“导入成功”与可播一致、CORE-02 防止追加时丢谱内按法**。两项都不应靠用户重录或从常用库猜。CORE-03 与 CORE-04 也有确定的产物差异，现已一并修补，见上方候选记录。CORE-05 要测出设备边界再修改音频线程。

## 旧问题复核：已有防线不应返工移除

| 旧风险 | 现在有什么证据 | 未覆盖场景 |
| --- | --- | --- |
| 不同网格粘贴吞掉音符；清空小节误删跳转 | [TAB 回归](../crates/score/tests/tab.rs) 断言跨网格保留原分辨率与标记、清空保留导入路由；块复制先验证路径再写。 | 含多房 mask 的“编辑属性”见 CORE-03；不要同时宣称所有导入技法无损。 |
| 助理导入内容写错曲或旧 revision | [预检](../app/Xianpu.Tauri/src/components/ai-import.tsx#L36) 和[事务](../crates/library/src/history.rs#L58) 双层保护；应用测试记录有 AI preflight。 | 字段形状检查不等于语义完整；追加依赖见 CORE-02。 |
| 编辑/删除 B 将 A 的播放源清空 | [backing ownership 自动用例](../app/Xianpu.Tauri/src-tauri/src/backing.rs) 覆盖隔离曲库操作 B、持续 A 直到删除 A；桥按曲目/owner/generation 校验。 | 麦克风/音频焦点、实际耳机断开、系统后台仍需按平台验。 |
| 短循环降速却渲染整首 | [soundfont 测试](../crates/audio/src/soundfont.rs) 覆盖靠后短循环在半速和 0.75× 的 PCM 大小、跨 A 点尾音；[audio 测试](../crates/audio/src/lib.rs) 覆盖有符号偏移、两次回环、seek、变速与跟拍同步。 | 读取损坏/慢设备与回环时欠载见 CORE-05。 |
| 外置库不在线时误写出另一份；旧版迁移忽略 WAL；恢复损坏包半提交 | [library_location](../app/Xianpu.Tauri/src-tauri/src/library_location.rs) 的断连只读/重连用例，[legacy_migrate](../crates/library/src/legacy_migrate.rs) 的 WAL 用例与 [backup](../crates/library/src/backup.rs) 的损坏/回滚用例均通过。 | 装置断电、第三方同步工具、真实安装覆盖升级及旧库大型迁移不可由内存测试替代。 |
| 局部补指法影响同名谱或同名不同位置 | 候选 [chord_assist](../crates/score/tests/chord_assist.rs) 和 [fingering_suggestion](../crates/library/tests/fingering_suggestion.rs) 验独立指法、旧形状回退、同名不同位置保护与常用库不覆盖；候选表与默认表分开。 | 真机导入、选择范围与听感待验；新表是否触发快照见 CORE-06。 |

## 本轮验证记录

- Windows F 盘隔离环境以候选源码运行 `cargo test --locked --offline --workspace`，**206 项通过**（Rust Core、曲库、音频及 Tauri 命令边界）；`cargo clippy --locked --offline --workspace --all-targets -- -D warnings` 通过。
- 独立合成 fixture 复现 CORE-01、02、03；前端同一导出模块生成 MIDI 并读取实际音符事件复现 CORE-04。另验证含补充平面字的 UTF-16 字位、行末合法且不会落入代理对中间。审查夹具只用于本轮，不属于现有自动化门禁。
- 本轮前端测试和 TypeScript/Vite 生产构建通过；浏览器上一次候选回归只证实鼠标/键盘/尺寸与模拟桥交互，本轮不借该结果声称 Android 真机/后台音频已验。没有构建/签名安装包，没有触碰旧曲库或上新版本。

优先级约定：P1 = 实际功能不符合输出或数据保留承诺，可能造成返工；P2 = 限定场景、兼容/体验风险或需量化后优化。记录修复时写“提交 / 新测试 / 原观察是否关闭 / 已验平台”。
