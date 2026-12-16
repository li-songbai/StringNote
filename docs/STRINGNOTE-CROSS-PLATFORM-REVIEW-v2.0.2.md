# 弦笺 v2.0.2：共享 Core 与 Windows / macOS / Android 代码审查

审查日期：2026-12-16 · 基线：本机 D 盘项目 `main`，`922f1492ede5b0340e8bc1c0a17799417b5ea3ad`（`v2.0.2`，审查前工作树干净）。[查看对应公开提交](https://github.com/li-songbai/StringNote/tree/922f1492ede5b0340e8bc1c0a17799417b5ea3ad)。四路 GPT-6.3 Astra Ultra 并行，只读审查并交叉核对。未读取实际曲库、签名凭据或用户素材，未修改业务代码、未提交/推送、未触发 CI。


## 一、结论与处理顺序

1. **第一批：保住用户写入。** 先修六线谱跨网格粘贴丢音（C0）和外部打开可能串写歌词（M1）、外置曲库回退可写（W2）、退出/升级前最后一笔保存（W3）；普通 JSON 识别（C3）一并补格式回归。
2. **第一批并行：统一播放会话。** C1 与 A1 共用一套代次，解决旧请求起播、Android 中断后迟到恢复；然后把短 A–B 的示范音限定在必要区间（C2）。
3. **下一次发布前：按端分别把关。** Windows 独立更新清单（W1）；macOS 定清最低 WebKit 能力及 Beta/正式门槛（M2、M4）；Android 加完整 QA APK 检查（Q1）。不必为了发一端重发三端。
4. **第二批：体验和大库。** 大包流式传输和备份恢复（C4/C5/A2）、键盘与文件关联（W4/M3）、Android 分屏、键盘弹窗和其他音频中断（A3–A5）。

**优先级口径**：P1 优先处理，会影响主要使用路径、数据正确性或发布；P2 是可排期的可靠性、性能与可维护性改进。标为“源码确认”的是已见到的分支/数据流，用户可见表现仍需指定环境验证；测试替身不是实际设备或正式安装包的证明。

继续保留 `crates/score`、`crates/library`、`crates/audio` 与 Tauri 胶水的边界。共享层只修曲谱、库和音频行为；Windows 的安装/更新、macOS 的系统菜单/文件打开、Android 的 Intent/音频焦点分别落在各端。先补缺口，不建议重写 Core 或把三端界面重新分叉。


## 二、Core 与共享编排

### C0 · P1 · 跨网格粘贴会静默覆盖同弦击音

- **证据**：[`tab-editor.tsx:609–619`](../app/Xianpu.Tauri/src/components/tab-editor.tsx#L609-L619) 用源实际列数复制；[`score/src/tab.rs:610–614、1034–1061`](../crates/score/src/tab.rs#L1034-L1061) 把列位置等比缩到目标网格，按偶数舍入，再用映射插入。例如 16 列小节同弦的第 0、1 列粘到 8 列，两者都映到第 0 列，后值覆盖先值；和弦标记及节奏元数据也有同键风险。保存能成功且可撤销，非不可逆丢库。
- **建议与验收**：整小节默认保留源有效列数；必须适配目标网格时先查碰撞并示意，不能静默覆盖。隔离测试 16→8、64→8、同拍不同弦、同弦近邻击音、节奏、撤销/重做及导出回读。另外 [清空小节](../app/Xianpu.Tauri/src/components/tab-editor.tsx#L924-L934) 也走粘贴，可能移除 [GP 路线序号](../crates/score/src/tab.rs#L1050-L1061)，使 [演奏访问顺序](../crates/score/src/tab/playback.rs#L169-L198) 回退。清内容不改结构时保留路线；加含 D.S./Coda 的空小节回归。


### C1 · P1 · 播放请求归属不够细，旧的准备任务可能抢回播放

- **证据**：[`src-tauri/src/lib.rs:663–700`](../app/Xianpu.Tauri/src-tauri/src/lib.rs#L663-L700) 和 [`backing.rs:317–388、724–782`](../app/Xianpu.Tauri/src-tauri/src/backing.rs#L317-L388) 有锁外准备和稍后提交；Android 后台 epoch 只覆盖后台切换。曲谱 ID 或音轨指针相同也不能识别同曲的两次新请求；前端 [`backing.tsx:205–216、279–301`](../app/Xianpu.Tauri/src/components/backing.tsx#L205-L216) 的过期清理没有把停止限定到旧会话。这是竞态窗口，未在真机判定出现频率。
- **建议**：开始、停止、切曲递增全端使用的会话编号；后台准备完成后，在同一锁内查编号和归属再发布播放器；前端停止带会话 ID。保留现有的取 B 曲元信息不影响 A 曲的保护。
- **验收**：用可控调度分别使“先停止、先切曲、后发先到”；旧请求都不能开始发声，也不能停掉新会话。覆盖原生伴奏和示范音。

### C2 · P1 · 短 A–B 跟练仍可能为整曲渲染示范音

- **证据**：[`backing.tsx:279–301`](../app/Xianpu.Tauri/src/components/backing.tsx#L279-L301) 选全部谱段的事件；[`backing.rs:695–720、747–762`](../app/Xianpu.Tauri/src-tauri/src/backing.rs#L695-L762) 与 [`audio/src/lib.rs:149–179`](../crates/audio/src/lib.rs#L149-L179) 先准备该事件集合的示范音；[`soundfont.rs:198–211、248、392–393`](../crates/audio/src/soundfont.rs#L198-L211) 有合成时长上限。6 分钟谱在 0.5× 时按整曲要合成约 12 分钟，即使局部只圈两小节，也可能碰上 600 秒上限。600 秒立体声 48 kHz/f32 的原始 PCM 约 220 MiB，这不是实测峰值。
- **建议**：先把 A–B 的播放区间变换到谱面时间轴，再按需渲染、分块缓存，保留入点前跨界延音、伴奏偏移和循环相位。先修短跟练，不扩大整曲内存预算。
- **验收**：长谱两小节在 0.5× 和 0.75× 可启动；伴奏正/负偏移各测两轮，核对 MIDI、节拍与回绕不漂移；记录首声延迟与峰值内存。

### C3 · P1 · 普通 JSON 导入不能把不兼容内容当空白谱保存

- **证据**：[`use-score-io.ts:124–135`](../app/Xianpu.Tauri/src/hooks/use-score-io.ts#L124-L135) 区分整库但其他裸 JSON 会走普通导入；[`src-tauri/lib.rs:194–214、346–356`](../app/Xianpu.Tauri/src-tauri/src/lib.rs#L194-L214) 进入 [`score/src/lib.rs:34–47、390–400`](../crates/score/src/lib.rs#L34-L47) 的默认字段反序列化；[`library/src/lib.rs:171–199`](../crates/library/src/lib.rs#L171-L199) 会落库。用户常用的 AI 输出是小写 `mode/title/parts/tabs`，走错入口可能生成无名空谱并显示成功。
- **建议**：增加明确且共享的格式识别（原生谱、AI、整库、练琴包、不认识），AI 指向既有转换；不认识的失败且不写库。合法空白原生谱、纯 TAB 和旧谱的可扩展字段仍保持兼容。
- **验收**：用合成样本覆盖正常、纯 TAB、AI 弹唱、合法空白、非谱 JSON、旧库对象；失败不增加曲库条目、不切曲。确保三端同样行为。

### C4 · P2 · 整库备份体积和内存随历史伴奏增大

- **证据**：[`library/src/backup.rs:44–64、77–115、232–261`](../crates/library/src/backup.rs#L44-L115) 将媒体全量纳入备份，512 MiB 有上限；恢复同时保留压缩载荷和已解压字节。[`use-library-admin.ts:334–359`](../app/Xianpu.Tauri/src/hooks/use-library-admin.ts#L334-L359) 还走全量 IPC，移动端更容易吃紧。
- **建议**：在**备份临时副本**内按当前曲谱及明确纳入的历史/快照引用筛选，不改源库；图片、伴奏流式写入/校验暂存，失败保留旧库和恢复前快照。先定文档：整库导出究竟是否承诺保留历史及仅历史引用的媒体，再做裁剪。
- **验收**：小库、含历史媒体的大库及超限库均验证：曲谱总数、伴奏引用和校验一致；失败无部分覆盖；记移动端和 Windows 内存。

### C5 · P2 · 对齐恢复上限与伴奏缺失语义

- [`backup.rs:18、118–151、250–266`](../crates/library/src/backup.rs#L118-L151) 的整库包上限与 [`snapshots.rs:9、67–84、110–112、173–174`](../crates/library/src/snapshots.rs#L67-L112) 的 128 MiB 数据库保护快照不对称。超 128 MiB 但小于整库包上限的库可能恢复成功，却无法生成下一次安全快照，从而卡住再次恢复。将上限在预检时统一，或提供大库可用的落盘安全快照；测 127/129 MiB 与失败回滚。
- [`score/src/lib.rs:363–381`](../crates/score/src/lib.rs#L363-L381) 对声明有伴奏、却无可用音频的练琴包可接受空音频，[库写入](../crates/library/src/lib.rs#L177-L202) 仍可能保留伴奏元信息；[导出器](../crates/score/src/pack_export.rs#L40-L48) 又会拒绝无对应内容的打包。建议识别“原本就是纯谱”和“应有伴奏但不完整”，允许用户明确仅导谱；[同哈希媒体复用](../crates/library/src/lib.rs#L635-L648) 时先查长度/内容一致性，异常原子替换或报错。验纯谱旧包、缺轨提示及正常包重导。

### C6 · P2 · 伴奏节拍器应能跟随乐谱变拍

- [`guitar-pro.ts:158–161`](../app/Xianpu.Tauri/src/guitar-pro.ts#L158-L161) 和 [`score/src/tab/playback.rs:183–191`](../crates/score/src/tab/playback.rs#L183-L191) 保留逐节拍号，单独 TAB 试听已按小节给重拍；[`backing.tsx:288–293、879–883`](../app/Xianpu.Tauri/src/components/backing.tsx#L879-L883) 给伴奏只传单一拍号，[合成端](../crates/audio/src/practice_mix.rs#L190-L205) 据此生成拍点。120 BPM、无偏移的 4/4→3/4→4/4，第三小节起点 3.5 秒，用固定 4/4 的重拍落在 4 秒；现有固定拍号仍应保留作为用户选择。
- 增加显式“跟谱拍号／固定拍号”，由同一条实际演奏顺序的拍点表驱动音频、灯和高亮；用弱起、变拍、跳房、0.5× 与 A–B 验音画同步。


## 三、Windows

### W1 · P1 · Windows 更新与全仓库 Latest 耦合

- **证据**：[`tauri.conf.json:54–58`](../app/Xianpu.Tauri/src-tauri/tauri.conf.json#L54-L58) 唯一安装更新入口为仓库 `releases/latest/download/latest.json`；启动角标另走 [`app.tsx:611–626`](../app/Xianpu.Tauri/src/app.tsx#L611-L626) 和 [`update-check.ts:34–37、112–154`](../app/Xianpu.Tauri/src/update-check.ts#L112-L154)，没有严格按 Windows 资产和版本过滤。在本机替换公开接口的返回数据，当前 `2.0.2` 遇 `android-v2.0.1` 演示为“有更新”。[`settings-panel.tsx:138–153`](../app/Xianpu.Tauri/src/components/settings-panel.tsx#L138-L153) 的并行请求也可能因 GitHub API 失败掩盖已成功的原生结果。
- **建议**：给 Windows 独立稳定清单 URL，原生签名清单为准；说明页请求失败不否决原生有效结果；严格识别版本、平台、架构和资产。迁移前继续保证旧入口下的仓库 Latest 有 Windows 清单及对应资产。**上述是源码和替身验证，不宣称当前线上更新已失效。**
- **验收**：发布 Android-only 或 macOS Beta 后老 Windows 仍能检查；针对正常、有清单无说明、旧版本、网络中断各跑一例。使用隔离 Windows 安装验证旧版升级，核对签名和备份可恢复。

### W2 · P1 · 外置曲库掉线后回退仍可写，恢复原盘会出现两套进度

- **证据**：[`library_location.rs:102–120、145–168`](../app/Xianpu.Tauri/src-tauri/src/library_location.rs#L102-L168) 在迁移位置不可用时启用回退路径，原活动路径仍保留；[`library/src/lib.rs:127–163`](../crates/library/src/lib.rs#L127-L163) 正常可写，[前端提示](../app/Xianpu.Tauri/src/hooks/use-library-admin.ts#L103-L108) 不封锁编辑。因此掉线期间的改动可能留在备用库，下次接回原盘并重启后不会出现在原库；不是已证实的物理删除。
- **建议**：默认回退只读并给“重连、明确切换、导出副本”；若允许应急编辑，持久记录分叉，恢复前先辨认、备份和比较两边。
- **验收**：用两个隔离目录做迁移→掉线→编辑尝试→恢复→重启，确认应用不会静默走回旧进度且两边均可找回。

### W3 · P1 · 真正退出/更新前缺少写盘屏障

- **证据**：[`notebook-store.ts:69–98`](../app/Xianpu.Tauri/src/notebook-store.ts#L69-L98) 有防抖，[练功 store:35–53](../app/Xianpu.Tauri/src/drill-progress-store.ts#L35-L53) 有内存保存队列；[`windows/tray.rs:109、155–164`](../app/Xianpu.Tauri/src-tauri/src/platform/windows/tray.rs#L109-L164) 可直接结束进程。[`settings-panel.tsx:159–175、612–615`](../app/Xianpu.Tauri/src/components/settings-panel.tsx#L159-L175) 的安装 UX 不应依靠安装器接手后还可由 UI 再重启或等待写盘。风险主要落于最后一笔笔记/练功进度和保存失败，不泛化成普通谱面编辑一定丢。
- **建议**：先统一显式退出、Alt+F4 的真实关闭和安装前的 flush；等待所有相关队列，失败时能重试或明确放弃。隐藏到托盘不算退出。
- **验收**：输入末字立即 Alt+F4、在托盘“彻底退出”、安装升级，以及故意产生保存失败；重开逐项核对笔记/练功进度，且真正退出前能看见失败。

### W4 · P2 · 把六线谱快捷键、文件关联与托盘状态补齐

- [`tab-editor.tsx:687–724`](../app/Xianpu.Tauri/src/components/tab-editor.tsx#L687-L724) 在卡片级拦截 Alt+↑/↓，若原生 select 的键事件冒泡，有机会提交换弦。只在谱格/网格作用，避开输入、下拉、输入法组合与已处理事件；Windows 在 125%/150% DPI 各验表单控件不会改谱、网格内仍可纯键盘写完整小节。
- [`windows/tray.rs:35、138`](../app/Xianpu.Tauri/src-tauri/src/platform/windows/tray.rs#L35-L138) 建菜单时可用性标记尚未置位，重启后的“关闭到托盘”勾选可与实际行为不一致；初始化完成后从同一状态刷新。[`windows/file_open.rs:44–59、78–86`](../app/Xianpu.Tauri/src-tauri/src/platform/windows/file_open.rs#L44-L86) 与 [共享队列](../app/Xianpu.Tauri/src-tauri/src/platform/file_open.rs#L30-L39) 有容量，超限应给明确反馈；[`tauri.conf.json:40–51`](../app/Xianpu.Tauri/src-tauri/tauri.conf.json#L40-L51) 的文件关联补专用 `.xianpu/.xianpupack`，保留旧后缀，不接管通用 JSON/ZIP。用干净 Windows 验冷、热启动与批量打开。
- **待真机优化**：[`audio/src/lib.rs:70–90`](../crates/audio/src/lib.rs#L70-L90) 输出首次创建后复用，补默认设备或耳机断开后的明确失败提示和非实时线程重建；测试不会擅自恢复出声。此轮未测 Windows 蓝牙、声卡切换。


## 四、macOS（双架构 Beta）

### M1 · P1 · 外部打开可在旧编辑对话框还存在时换曲

- **证据**：[`platform/macos.rs:41–54`](../app/Xianpu.Tauri/src-tauri/src/platform/macos.rs#L41-L54) 交给桌面桥，[桥:207–240](../app/Xianpu.Tauri/src/hooks/use-desktop-bridge.ts#L207-L240) 只检查忙状态，确认导入时可打开另一首；[`studio-types.ts:33–36`](../app/Xianpu.Tauri/src/api/studio-types.ts#L33-L36) 的编辑草稿不带原曲 ID；[`app.tsx:311–316、357–373、1169–1185`](../app/Xianpu.Tauri/src/app.tsx#L1169-L1185) 提交取最新当前曲的 id/revision。旧歌词草稿因此可能被提交到另一首。这条 Windows 也共享，未在 Finder 或资源管理器实机确认。
- **建议**：草稿从打开时绑定 `scoreId + revision`，提交时不匹配就保留原草稿、禁止写入；存在阻塞编辑时暂停消费外部打开，编辑结束后提示再处理。优先覆盖批量歌词，其余持久化编辑也按同一规则。
- **验收**：两首合成谱，编辑 A 未保存时在 Finder/资源管理器打开 B，组合确认、取消和关闭次序，逐字核对两首以及 revision；绝不让 A 的写入落在 B。

### M2 · P1 · macOS 最低版本承诺与旧 WebKit 能力需要对齐

- **证据**：[`tauri.macos.conf.json:37–39`](../app/Xianpu.Tauri/src-tauri/tauri.macos.conf.json#L37-L39) 和[下载页](download.html#L43-L48) 标 macOS 13.0；[`share-code.ts:23–30、72–106、128–131`](../app/Xianpu.Tauri/src/share-code.ts#L23-L106) 直接实例化压缩/解压流，无能力回退。[WebKit Safari 16.4 工程说明](https://webkit.org/blog/13966/#compression-streams-api) 将该 API 列为新能力，[Tailwind v4 指南](https://tailwindcss.com/docs/upgrade-guide#browser-requirements) 同样把 Safari 16.4 作为基线。早期 13.x 或未更新的 WebKit 可能打不开新口令或无法生成带谱 PNG；不是所有 macOS 13 环境都失效。
- **建议**：对压缩能力做探测，缺失时用已有 Rust gzip 能力兜底并保持现有口令字节格式；若 UI 也依赖旧版 WebKit 没有的样式特性，就以实际覆盖的最低系统/版本为准，同步官网与配置，不静默抬高承诺。
- **验收**：先禁用这两个 Web API 验口令/PNG 回退，再在最低承诺系统及近期 Apple Silicon、Intel 上验读写口令、PNG 嵌谱、关键弹窗和文字输入。

### M3 · P2 · macOS 谱行、六线谱的 ⌘ 快捷键还未与说明对齐

- **证据**：[`shortcuts-dialog.tsx:21`](../app/Xianpu.Tauri/src/components/shortcuts-dialog.tsx#L21) 写 Ctrl/⌘ C/V，[写谱:235–247](../app/Xianpu.Tauri/src/components/paper-editor.tsx#L235-L247) 与 [TAB:950、997–1005、1218–1222](../app/Xianpu.Tauri/src/components/tab-editor.tsx#L997-L1005) 的相应处理却排除 Meta；[全局桌面粘贴](../app/Xianpu.Tauri/src/hooks/use-desktop-bridge.ts#L387-L413) 在编辑器未消费时还可能进入口令/谱图导入分支。
- **建议与验收**：统一平台 Mod 键；聚焦谱行/谱格时优先处理，文本输入、中文输入法和弹窗保留原生行为。Mac 实测谱行 ⌘C/V、TAB 小节 ⌘C/V/D、文本框输入与独立口令粘贴四组；Windows Ctrl 行为保持。

### M4 · P2 · Beta 与正式发行分清，已有冒烟还未验证整条使用路径

- **证据**：[`macos-ci.yml:22–35、64–95`](../.github/workflows/macos-ci.yml#L22-L95) 验两架构 QA DMG；[`verify-macos-qa-package.sh:66–89`](../scripts/verify-macos-qa-package.sh#L66-L89) 用临时库启动两次、截图且调用 Finder 打开测试文件，但未断言确认框、导入结果或音频；[另一个安装验收](../.github/workflows/macos-package-qa.yml#L3-L32) 钉死历史工作流 run ID，不会随当前候选自动更新；[`RELEASING.md:49–56`](RELEASING.md#L49-L56) 和官网当前 Beta 口径应同步。现有验证提升了可启动证据，不证明系统下载后的 Gatekeeper 放行。
- **建议**：保持官网 Beta 标识；正式候选用当前 tag/SHA/run 的同一份 DMG，验证摘要、目标架构、版本、预期 Team ID 和公证，再用原样下载件安装。补一份完整合成谱和自制 WAV 的实机流程：Dock/⌘W/⌘Q、Finder 连续打开、麦克风允许/拒绝、伴奏 0.75× 与 A–B。未签名/公证不写成正式可安装；无需在用户电脑找签名材料。
- **发布核对**：打开 [v2.0.2 发布页](https://github.com/li-songbai/StringNote/releases/tag/v2.0.2) 与 [资产清单](https://github.com/li-songbai/StringNote/releases/expanded_assets/v2.0.2) 的抓取结果未列出安装工件，而仓库下载页指向这些工件。抓取可能缓存，不能断言线上 404。正式推广前用匿名新会话逐个核对 Windows EXE/更新清单、APK、两份 DMG 与对应校验值；链接须真正下载到对应平台资产。

### M5 · P2 · 系统全屏、睡眠与输出切换需复核

- [`platform/macos.rs:61–73`](../app/Xianpu.Tauri/src-tauri/src/platform/macos.rs#L61-L73) 与 [`use-desktop-bridge.ts:106–131、250–262`](../app/Xianpu.Tauri/src/hooks/use-desktop-bridge.ts#L250-L262) 未分开记录系统绿钮已全屏 vs 练琴主动申请全屏；建议退出练琴只撤自己的申请，按原生转换完成更新状态。测试绿钮已全屏→进练琴→换工作区，及 Esc/F11 组合。
- 复用 W4 的默认输出重建；[`tuner.tsx:74–108、144–158、205–209`](../app/Xianpu.Tauri/src/components/tuner.tsx#L144-L158) 再补音轨静音或音频上下文挂起时的停采/重试提示。待 Mac 实机测断开 USB、蓝牙切换、睡眠唤醒，核实麦克风资源与实际声音。


### M6 · P2 · 曲库非当前项的拖拽与导出不应顺手切换正在编辑的谱

- [`use-library-admin.ts:409–426、477–507`](../app/Xianpu.Tauri/src/hooks/use-library-admin.ts#L409-L426) 的收藏/分类拖拽及按非当前曲导出或复制口令仍可走曲谱打开路径；取消导出也可能已换谱。复用按 ID 的不激活读取，收藏走只读元信息，分类按目标 revision 提交。用合成 A/B 验操作 B 不改变 A 的编辑位置或伴奏归属；拖拽适用写谱场景，不能说练琴中一定触发。


## 五、Android

### A1 · P1 · 中断发生在变速/拖动进度时，旧操作可能重新放出声音

- **证据**：[`backing.tsx:224–229、564–573、631–633、788–798`](../app/Xianpu.Tauri/src/components/backing.tsx#L564-L573) 跨异步定位仍使用先前的播放状态，结束可调用恢复；[`backing.rs:34–49、771–779、805–809`](../app/Xianpu.Tauri/src-tauri/src/backing.rs#L805-L809) 的最后恢复没有核验原播放代次。焦点被夺走、拔耳机或用户已按通知栏暂停时，迟到的旧定位可能覆盖暂停；只是源码推演，尚未证实设备发生。
- **建议**：复用 C1 的会话编号；在 Android 加音频焦点租约，失焦、拔耳机、通知栏暂停均作废待恢复操作，前后端在同次请求重新确认。中断后只由新的用户操作重新开始。
- **验收**：让定位等待期间收到三类中断，断言播放保持停止；重新点播放后能正常继续，并测降速、后台混音、节拍器以及来电打断。

### A2 · P2 · 大文件改为原生流式通道；分享请求用独立票据

- [`use-library-admin.ts:334–359`](../app/Xianpu.Tauri/src/hooks/use-library-admin.ts#L334-L359) 至 [`binary-ipc.ts:4–14`](../app/Xianpu.Tauri/src/platform/binary-ipc.ts#L4-L14) 的分块只是 JS 编码，最终拼回一条 Base64。512 MiB 约变成 7.16 亿字符，再叠加原数组和 Rust 解码，不等于受限流式传输。建议文件选择器直接以受限流写入私有临时文件，Rust 用票据和文件流校验，取消/空间不足回滚；与 C4 合并实施。测 64、256、接近上限 MiB，记录真机 RSS 和用时。
- [`PracticePlugin.kt:41–43、53–82、98–103`](../app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlugin.kt#L41-L103) 主线程查询名称且只存一条收件，[前端](../app/Xianpu.Tauri/src/platform/android.ts#L145-L167) 在读取中忽略再次通知。先将慢云盘名称查询移到后台，分享用独立票据+有界队列，忙时明确提示。验同一会话接收 A/B、确认和取消、进程冷启动、慢第三方文件提供器；确认取消 A 不会消费 B。

### A3 · P2 · 小平板分屏与横屏自定义和弦仍缺验收

- **已有**：[`android-layout.ts:4–39`](../app/Xianpu.Tauri/src/platform/android-layout.ts#L4-L39) 有手机/矮窗/中屏/展开四档，学习双栏还看实际横屏尺寸；[`android-overlay.ts:3–28`](../app/Xianpu.Tauri/src/platform/android-overlay.ts#L3-L28) 接真实可视视口高度变化，相关逻辑测试本轮通过。无需分成两套 APK。
- **缺口**：[`add-palette-chord.tsx:142–190、218–281、320–352`](../app/Xianpu.Tauri/src/components/add-palette-chord.tsx#L142-L190) 整体结构仍堆名称、五个指法行、预览和操作；新建默认聚焦输入。矮窗加键盘时，即便主操作条吸底，也不代表能在不拉长弹窗的情况下编辑五品与预览。不要把这条泛化到已优化的“和弦与把位”或所有弹窗。
- **建议**：矮横屏优先左编辑、右紧凑预览，名称和高级文本可按需展开，Android 不默认拉起键盘；键盘出现时主动进入局部编辑态，不用全屏长滚才能找主要动作。常规正文布局保留指板，不引入整页横滚。
- **验收**：真实签名包的手机竖/横、平板竖/横、分屏拖动跨 600/840px，分别对照和弦、自定义和弦、AI 导入、分享。每种保留按钮和内容同框截图，再测系统返回先收键盘、再关闭对应浮层，以及旋转保留草稿。模拟器与实际设备证据分开。

### A4 · P2 · 分屏缩窄时，不应由原侧栏状态把谱面整块藏掉

- **证据**：[`app.tsx:101–109、281–293、811–846`](../app/Xianpu.Tauri/src/app.tsx#L811-L846) 的侧栏状态保留；[`android-layout.css:23–32`](../app/Xianpu.Tauri/src/platform/android-layout.css#L23-L32) 进入单栏后只要库仍开着就隐藏谱面。宽窗写谱默认打开旁边曲库，旋转或分屏缩窄可能在没点曲库时变成只见曲库。
- **建议与验收**：分开记录“宽屏侧栏偏好”和“单栏主动打开曲库”，跨 839/840、479/480 时保留谱面、未保存编辑、焦点和播放位；从单栏主动开的曲库回来仍按正常选曲路径。

### A5 · P2 · 练耳、律动和调音器补齐音频中断覆盖

- **证据**：[`ear-trainer.tsx:86–115、164–180`](../app/Xianpu.Tauri/src/components/ear-trainer.tsx#L86-L115)、[`theory-groove.tsx:158–203、240–252`](../app/Xianpu.Tauri/src/components/theory-groove.tsx#L158-L203) 和 [`real-song-deck.tsx:419–434`](../app/Xianpu.Tauri/src/components/real-song-deck.tsx#L419-L434) 有持续声或循环，[Android 所有者与暂停回调](../app/Xianpu.Tauri/src/platform/android.ts#L114-L137) 未覆盖这些路径；系统是否替它们停止尚未实测。[`tuner.tsx:102–145`](../app/Xianpu.Tauri/src/components/tuner.tsx#L102-L145) 还需区分等待权限和真正切后台。
- **建议与验收**：纳入同一个前台中断策略，取消未完成加载并清理播放；仅用户明确授权的伴奏允许按已经定义的规则续播。实际测练耳持续音、律动、真歌、等待麦克风授权时分别 Home、来电、拔耳机、回前台，不自行重播或在后台开麦。


## 六、跨端发布与验证

### Q1 · P2 · 合并重复的 Windows 检查，把 Android 真实包纳入合并闸门

- **证据**：[`ci.yml:3–49`](../.github/workflows/ci.yml#L3-L49) 与 [`tauri-ci.yml:3–49`](../.github/workflows/tauri-ci.yml#L3-L49) 在改动应用的普通 PR 上都安排 Windows npm 构建、Rust Clippy 与单测；前者还独立执行 `tsc`，而 [`package.json:7`](../app/Xianpu.Tauri/package.json#L7) 的构建已跑 `tsc --noEmit`。相反，[`android-core.yml:3–4,45–57`](../.github/workflows/android-core.yml#L3-L57) 只能手动触发，只构建链接 ARM64 Rust 与查 ELF 对齐，不会编译 Activity/Manifest/Gradle、走 R8 或验证 APK ZIP 对齐。
- **方案**：先查保护规则，再用一个稳定名字保留 Windows 必需检查；启用同 PR 新提交淘汰旧运行。按路径判定轻/重：Core/桥接跑共享测试；触及 Android Kotlin、Manifest、工具链、共享 Rust/桥接时跑**无发布权限**的 Android APK 编译联结与对齐；发布再对同一 commit 的签名实物验签、查版本和覆盖安装。macOS PR 的双架构只保留必要检查，可将双架构完整 DMG 安装与交互回归放候选发布，不能用单端绿色替代其他端。
- **验收**：文档改动不排三套重构建；真正的三端代码批量做完后跑一次需要的矩阵；每个候选记录 commit、平台/架构、版本、签名/校验结果和未验证项。更新发布第二天若用户遇到跳版，可从这一份记录追到具体资产。

### Q2 · P2 · 把“音频继续前进”升级成“跑完一整轮且不中断”

- **证据**：[`backing.rs:980–986,1004–1071`](../app/Xianpu.Tauri/src-tauri/src/backing.rs#L980-L1071) 的测试遇到音频启动错误会直接返回；有效设备上的断言检查归属、位置范围和位置有变，未要求实际越过 B 并回到 A。不能用这条通过替代听到伴奏跨循环或证实音频无断点。
- **方案**：拆出不依赖声卡的状态回归，再用注入的时钟或采样输出验证至少一次 B→A；设备用例将无设备明示为跳过，其他启动错误保留失败。真机统一使用合成谱和自制 WAV：A 播伴奏并开启 MIDI+节拍，依次收藏/取消删除/实删 B，木吉他或 MIDI 不应断；删 A 才停。实机再查 0.75×、分轨音量与拔插/焦点。
- **验收证据**：Windows 原生壳记录时间线与 WASAPI；Apple Silicon 和 Intel 各保留一个输出/麦克风确认，Android 保留竖横屏、前后台和焦点录屏；截图可证明交互状态，音频路径另需录音/日志。发布日志同时写清“源码、单测、产包、真机”四种证据，不用一列绿灯代替全部。


## 七、本轮实际验证和待验证

| 项目 | 结果 |
| --- | --- |
| 本机仓库`git status`、HEAD、Tag | 确认上述基线；未改源码 |
| `npm test` | 通过，包含共享运输时序、分享往返、macOS 平台逻辑、Android 后台测试替身、指板窗口与 Overlay 几何 |
| 项目本地 `tsc --noEmit` | 通过 |
| Rust 工作区测试、客户端完整构建与跨端 CI | 本轮未重新运行 |
| 实际设备与签名安装包 | 本轮未启动 Windows GUI 原生壳、无 macOS 实机、未装 Android 正式签名 APK；无发布可用性承诺 |

建议后续以一个小批次实现 P1，每项带最小回归用例；P2 不阻塞该批。所有 `文件:行` 均以审查基线为准。



## 八、修复分支进度（2026-12-16）

分支 `fix/audit-p1`。以上问题仍保留为 v2.0.2 审查基线；下面列明后续实际修复，不应把未完成项当作已关闭。

| 项目 | 本轮结果 | 验收边界 |
| --- | --- | --- |
| C0、M1 | 保留源小节网格，清空保留结构；桌面草稿与曲谱和版本绑定，外部打开等待并串行处理 | Rust 与前端回归；Finder/资源管理器实机未跑 |
| C1、A1 | 用播放代次阻止停止、换曲、中断之后的旧请求提交；重配时在同一个原生请求中决定位置与暂停状态 | Rust 代次与前端模拟回归；Android 来电、拔耳机及通知栏真机待验 |
| C3 | 通用 JSON 导入检查实际曲谱结构，错误入口不会落一首空谱；AI/整库/六线谱片段给各自入口 | Rust 格式、练琴包、隔离曲库 Tauri 回归 |
| W2 | 外置库离线时旧副本只读；可读、播放和导出，恢复在线后重启优先原库；仍离线才可显式复制恢复到新目录 | 用两个临时库验证，不覆盖用户真实数据 |
| W1 | 先信原生更新；GitHub 后备仅认有 Windows x64 安装资产的发布，能正确给手动下载 | 独立、可供旧版读取的 Windows 自动更新端点尚未上线，不能算发布端闭环 |
| M2、M3 | 旧 WebKit 压缩流缺失时走有上限的原生 gzip，保持口令格式；Mac 支持谱行与 TAB 快捷键，局部粘贴不抢路由 | 禁用 Web API 的前端往返、原生 gzip 和修饰键测试；旧版 macOS 真机待验 |
| A3、A4 | 自定义和弦竖屏/短横屏重排、安卓不自动拉起键盘；宽屏侧栏与窄屏全栏不共用同一个开关 | 844×390 全部品位和保存同屏；390×844 无滚动；740×320 仍需局部滚动，均为浏览器模拟 |

**先做下一批**：W3 真正退出/更新的写盘屏障、C2 长谱短 A–B 按实际时间范围渲染示范音。W1 发布端、真实安装和系统交互单列。其他未列入已修表的条目仍在待办。


**分支本机终检**：165 项 Rust 测试通过；全工作区 Clippy（-D warnings）通过；前端测试、类型检查与生产构建通过；Android ARM64 原生库链接通过，4 个 ELF LOAD 段均为 16 KiB 对齐。未构建正式签名 APK，未做 Mac/Android 真机或 Windows 正式升级测试，未触发 CI。Android 默认前台模式的独立拔耳机监听还需验证或补齐；本轮保证在已经收到中断时迟到请求不覆盖它。


## 九、第三批修复与分享改进（2026-12-16）

- **W3**：Windows 正常关闭窗口、托盘退出与“保存并安装”先等收集本、练功和真歌库设置保存；失败停在应用中可重试。隐藏到托盘依旧不触发退出。已验证原生请求标识和三个真实 store 的模拟 IPC，尚未在原生窗口按键或安装器上实测。
- **C2**：启用短 A–B 时示范音仅保留所需的 PCM 窗口；合成必要的前置状态以保留已发声的连音、延音和尾音，不改变原谱高亮、节拍和伴奏时间轴。过 600 秒的合成谱验证了 0.5×/0.75×、正负偏移、定位和回绕。很长且持续有声的前半段仍需推进合成状态，不承诺立即出声。
- **C5**：备份包仍上限 512 MiB，数据库和安全快照统一 128 MiB；预检含合并后的数据库。超限、声明有伴奏但音轨缺失、同摘要的本地伴奏内容不一致时明确拒绝，不动原库。旧纯谱不会因此被挡。备份端到端流式化不在本次。
- **W1 发布准备**：本地配置新增 Windows 独立清单，保留旧 GitHub Latest 入口；透明记录同版清单、签名及升版门槛。用于推进清单的工作流手动运行，尚未执行，GitHub 稳定分支和线上独立通道尚未启用。
- **A5 部分**：安卓 WebView 收到临时中断或变到后台时，练耳、律动和真歌停止，已经等待的乐理试听也取消；不自动恢复。麦克风授权流程、默认前台独立拔耳机监听及设备实测仍待验。
- **分享**：隐形选择符仍占字符配额，不用于规避平台。分享面板显示两种口令的 UTF-16 长度；新增 1440×1440 高对比聊天二维码，直接由图像像素携带数据，不依赖 PNG 元数据。超单码容量时先对小于 256 KiB 的谱面试原生 gzip 高压缩，保持既有协议；仍过大则推荐直接分享曲谱文件，含伴奏要导出练琴包。官网李荣浩《我不难过》样例原口令 2,992 字符，超过 2,953 字符的单码容量；高压缩后单码能载下、原始 JSON 无损回读。不承诺抖音图片是否能发或其二次压缩后必能解码。


**第三批终检**：174 项 Rust 测试、全工作区 Clippy、前端用例及生产构建通过；Windows 更新清单 4 条离线用例通过；Android ARM64 Rust 原生库锁定依赖离线链接，4 个 LOAD 段 16 KiB。合成谱 14 份，1440 方形二维码模拟缩放到 960/720、转 JPEG（质量 0.75）后 28/28 回读；原始 PNG 同时附标准曲谱口令作识图兜底。未在抖音实发、未跑正式安装器、未打安卓签名包、未触发 CI。

## 十、PR #61 之后的本地修复（2026-12-16）

以下改动为 PR #61 之后的独立审查修复，不包含局域网互传实现。

- **C4｜整库 ZIP**：Windows/macOS 选文件后由 Rust 直接读写，不把整包经由 WebView 搬运。恢复先校验内容和限额，临时写入并支持失败回滚。Android 仍走系统 URI，压缩包还会跨 IPC，不能标作已解决大文件整包内存传输。
- **A2｜Android 连续接收**：最多排队 8 个分享项，不覆盖当前确认。文件名在后台限时查询，用户同意后才读取内容，取消或失败后继续下一项，不持久化 URI 访问权限。
- **Q2｜播放回归**：用内存音频输出验证 A 曲循环跨边界、两个完整周期采样一致；对 B 查元信息、收藏、删除不打断 A。删除 A 会停止旧采样，切 C 不串音。此用例不是 Windows 原生窗口或声卡的验收。
- **自动快照**：实际内容有变化且距上次自动快照至少 24 小时才新增，自动档保留最近 5 份；升级不主动清走现存快照。曲谱保存仍立即写入，手动与恢复前快照不受自动档限频。
- **分享入口**：「分享曲谱」默认露出高清二维码和复制口令，较长曲谱直接提示文件；「导入好友分享」接收口令、二维码/图片和曲谱/练琴包文件。旧版兼容仅保留在读取端，不在界面暴露协议版本。360×780、780×360 浏览器模拟检查通过，未做真机。

**未覆盖**：macOS 原生文件弹窗、Windows 原生窗口、正式签名 APK/Android 真机、Android 前台插拔耳机中断，以及真实大备份在 Android 的内存表现。未触发 GitHub CI、未发版。

**本地验证**：Rust 全工作区测试与 Clippy `-D warnings`、前端全套测试和生产构建通过；Android ARM64 本地链接通过，4 个 ELF LOAD 段均 16 KiB 对齐。Android 收件 Kotlin 编译及 2 个单测通过。
