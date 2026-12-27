export type ComposeSaveStatus = "saved" | "dirty" | "saving" | "error";

export interface ActiveLyricDraft {
  scoreId: string;
  line: number;
  verse: number;
  dirty: boolean;
  error: boolean;
  flush: () => Promise<boolean>;
}

export function resolveComposeSaveStatus(options: {
  busy: boolean;
  draft: Pick<ActiveLyricDraft, "dirty" | "error"> | null;
}): ComposeSaveStatus {
  if (options.busy) return "saving";
  if (options.draft?.error) return "error";
  if (options.draft?.dirty) return "dirty";
  return "saved";
}

export function composeSaveBadgeLabel(status: ComposeSaveStatus): string {
  switch (status) {
    case "saving":
      return "保存中…";
    case "error":
      return "保存失败 · 重试";
    case "dirty":
      return "歌词待保存";
    case "saved":
      return "已保存";
  }
}

export type ChordPickerPrimaryAction =
  | { kind: "insert"; label: "保存和弦" }
  | { kind: "rename"; label: "保存新和弦" }
  | { kind: "voicing"; all: boolean; label: string }
  | { kind: "keep"; label: "保存和弦" };

export function resolveChordPickerPrimaryAction(options: {
  existingName?: string;
  draftName: string;
  hasSelectedVoicing: boolean;
  selectedShapeId?: string;
  applyAll: boolean;
  sameChordCount: number;
}): ChordPickerPrimaryAction {
  const norm = (s: string) => s.trim().replaceAll("♯", "#").replaceAll("♭", "b").toLowerCase();
  if (!options.existingName) return { kind: "insert", label: "保存和弦" };
  if (options.draftName.trim() && norm(options.draftName) !== norm(options.existingName)) {
    return { kind: "rename", label: "保存新和弦" };
  }
  if (options.hasSelectedVoicing) {
    const canAll = !options.selectedShapeId?.startsWith("pinned:") && options.sameChordCount > 1;
    const all = Boolean(options.applyAll && canAll);
    return {
      kind: "voicing",
      all,
      label: all ? `应用把位（全曲 ${options.sameChordCount} 处）` : "应用此把位",
    };
  }
  return { kind: "keep", label: "保存和弦" };
}

const LRC_TAG_RE = /^\[(ti|ar|al|by|re|ve|offset):([^\]]*)\]$/i;
const LRC_STAMP_RE = /\[[0-9]{1,2}:[0-9]{2}(?:[.:][0-9]{1,3})?\]|<[0-9]{1,2}:[0-9]{2}(?:[.:][0-9]{1,3})?>/g;
const SECTION_BRACKET_RE = /^---+\s*(.+?)\s*---+$|^\[([^\]:]+)\]$/;
const SECTION_BARE_RE =
  /^(?:主歌|副歌|预副歌|导歌|桥段|尾声|尾奏|前奏|引子|间奏|过渡|段落|重复|Part|Verse|Chorus|Pre-?Chorus|Bridge|Outro|Intro|Hook|Refrain|[A-Za-z]段)(?:[\s\-_#]*[0-9A-Za-z一二三四五六七八九十]+)?(?:\s*[（(].*?[)）])?$/i;
const CREDIT_LINE_RE =
  /^(?:作词|作曲|编曲|制作人?|词|曲|演唱|原唱|混音|母带|录音|吉他|贝斯|鼓|弦乐|和声|统筹|出品|发行|监制|OP|SP|联合出品)\s*[:：]/i;

export interface BulkLyricsDraftSummary {
  lineCount: number;
  sectionCount: number;
  sections: string[];
}

export function summarizeBulkLyricsDraft(text: string): BulkLyricsDraftSummary {
  let lineCount = 0;
  const sections: string[] = [];
  for (const rawLine of text.replace(/\r\n/g, "\n").split(/[\r\n]/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || LRC_TAG_RE.test(trimmed)) continue;
    const stripped = trimmed.replace(LRC_STAMP_RE, "").trim();
    if (!stripped) continue;
    const bracketed = SECTION_BRACKET_RE.exec(stripped);
    if (bracketed) {
      const label = (bracketed[1] ?? bracketed[2] ?? "").trim();
      if (label) sections.push(label);
      continue;
    }
    if (SECTION_BARE_RE.test(stripped)) {
      sections.push(stripped);
      continue;
    }
    if (lineCount === 0 && CREDIT_LINE_RE.test(stripped)) continue;
    lineCount += 1;
  }
  return {
    lineCount,
    sectionCount: sections.length,
    sections,
  };
}

export interface SongNavigationScopeInfo {
  badge: string;
  scopeName: string;
  filtered: boolean;
  outsideScope: boolean;
  prevHint: string;
  nextHint: string;
}

export function describeSongNavigationScope(options: {
  rehearsalActive: boolean;
  rehearsalIndex: number;
  rehearsalCount: number;
  rehearsalPrevTitle?: string;
  rehearsalNextTitle?: string;
  query: string;
  favoritesOnly: boolean;
  backingOnly: boolean;
  category: string;
  total: number;
  position: number | null;
  prevTitle?: string | null;
  nextTitle?: string | null;
}): SongNavigationScopeInfo {
  if (options.rehearsalActive) {
    if (options.rehearsalIndex >= 0) {
      const pos = options.rehearsalIndex + 1;
      const badge = `曲单 · ${pos}/${options.rehearsalCount}`;
      return {
        badge,
        scopeName: "曲单",
        filtered: false,
        outsideScope: false,
        prevHint: options.rehearsalPrevTitle
          ? `上一首：${options.rehearsalPrevTitle}（Alt+←）`
          : `已是排练曲单第 1 首（${badge}）`,
        nextHint: options.rehearsalNextTitle
          ? `下一首：${options.rehearsalNextTitle}（Alt+→）`
          : `已是排练曲单最后一首（${badge}）`,
      };
    }
    return {
      badge: `曲单外 · 共 ${options.rehearsalCount} 首`,
      scopeName: "曲单",
      filtered: false,
      outsideScope: true,
      prevHint: "当前曲目不在排练曲单中，点「曲单」可选择或退出按曲单切歌",
      nextHint: "当前曲目不在排练曲单中，点「曲单」可选择或退出按曲单切歌",
    };
  }

  const trimmedQuery = options.query.trim();
  const scopeParts: string[] = [];
  if (trimmedQuery) scopeParts.push("搜索");
  if (options.favoritesOnly) scopeParts.push("收藏");
  if (options.category) scopeParts.push(options.category);
  if (options.backingOnly) scopeParts.push("伴奏");
  const filtered = scopeParts.length > 0;
  const scopeName = scopeParts.length ? scopeParts.join("·") : "全部";

  if (options.position !== null && options.total > 0) {
    const badge = `${scopeName} · ${options.position}/${options.total}`;
    const singleFilteredHint = filtered && options.total === 1
      ? `当前${scopeName}仅 1 首匹配曲目，点「清除筛选」可切换全部曲谱`
      : undefined;
    return {
      badge,
      scopeName,
      filtered,
      outsideScope: false,
      prevHint: options.prevTitle
        ? `上一首：${options.prevTitle}（Alt+←）`
        : singleFilteredHint ?? `已是${scopeName}第 1 首（${badge}）`,
      nextHint: options.nextTitle
        ? `下一首：${options.nextTitle}（Alt+→）`
        : singleFilteredHint ?? `已是${scopeName}最后一首（${badge}）`,
    };
  }

  if (filtered) {
    return {
      badge: `${scopeName}外 · 共 ${options.total} 首`,
      scopeName,
      filtered: true,
      outsideScope: true,
      prevHint: `当前曲目不在「${scopeName}」结果内，清除筛选后可按全部曲谱切歌`,
      nextHint: `当前曲目不在「${scopeName}」结果内，清除筛选后可按全部曲谱切歌`,
    };
  }

  return {
    badge: options.total > 0 ? `全部 · ${options.total} 首` : "全部 · 0 首",
    scopeName: "全部",
    filtered: false,
    outsideScope: false,
    prevHint: "没有上一首曲谱",
    nextHint: "没有下一首曲谱",
  };
}

export function resolveWorkspaceStatusText(options: {
  mode: "compose" | "practice" | "drill" | "theory";
  scoreTitle?: string;
  nonEmptyLineCount?: number;
  totalLineCount?: number;
  tabSectionCount?: number;
  selectedLineIndex?: number;
  selectedPartTitle?: string;
  practiceTabLabel?: string;
  practiceTabBar?: number;
  practiceTabPaused?: boolean;
  practiceBackingActive?: boolean;
  practiceBackingSeconds?: number | null;
  practiceBackingBar?: number | null;
  practiceScroll?: boolean;
}): string {
  if (options.mode === "drill") {
    return "每日练功 · 选择爬格子、节奏或和弦转换开始跟练。";
  }
  if (options.mode === "theory") {
    return "扒谱与指板 · 探索音阶把位、CAGED、和弦解剖与真歌扒谱。";
  }
  if (!options.scoreTitle && options.totalLineCount === undefined) {
    return "就绪 · 请选择曲谱或新建、导入曲目。";
  }
  const title = options.scoreTitle?.trim() || "未命名曲谱";
  if (options.mode === "practice") {
    if (options.practiceTabBar !== undefined && options.practiceTabLabel) {
      return `练琴 · 《${title}》 · ${options.practiceTabLabel} · 第 ${options.practiceTabBar + 1} 小节${options.practiceTabPaused ? "（已暂停）" : "（试听中）"}`;
    }
    if (options.practiceBackingSeconds !== undefined && options.practiceBackingSeconds !== null && options.practiceBackingSeconds > 0) {
      const totalSec = Math.max(0, Math.floor(options.practiceBackingSeconds));
      const mins = Math.floor(totalSec / 60);
      const secs = String(totalSec % 60).padStart(2, "0");
      const barPart = typeof options.practiceBackingBar === "number" ? ` · 第 ${options.practiceBackingBar + 1} 小节` : "";
      const statePart = options.practiceBackingActive === false ? "（已暂停）" : "";
      return `练琴 · 《${title}》 · ${mins}:${secs}${barPart}${statePart}`;
    }
    if (options.practiceScroll) {
      return `练琴 · 《${title}》 · 自动滚屏中`;
    }
    return `练琴 · 《${title}》 · 就绪`;
  }

  if (options.selectedLineIndex !== undefined && (options.totalLineCount ?? 0) > 0) {
    const part = options.selectedPartTitle?.trim() ? `${options.selectedPartTitle.trim()} · ` : "";
    return `写谱 · 《${title}》 · ${part}第 ${options.selectedLineIndex + 1}/${options.totalLineCount} 句`;
  }
  const lyricSummary = (options.nonEmptyLineCount ?? 0) > 0 ? `${options.nonEmptyLineCount} 句歌词` : "空白歌词";
  const tabSummary = (options.tabSectionCount ?? 0) > 0 ? ` · ${options.tabSectionCount} 段六线谱` : "";
  return `写谱 · 《${title}》 · ${lyricSummary}${tabSummary}`;
}
