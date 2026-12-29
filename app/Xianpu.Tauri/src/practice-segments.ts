import type { GuideVisit } from "./session";
import type { TabSection } from "./tab";

export type PracticeSegment = {
  key: string;
  scope: string;
  label: string;
  range: [number, number];
  speed: number;
  targetBpm: number;
};

const prefix = "stringnote.practice-segments.v1.";
const recordLimit = 24;

export function practiceSegmentScoreKey(sections: readonly TabSection[]): string {
  // Compact fingerprint. A changed TAB layout must not silently reuse old bar timings.
  let hash = 0x811c9dc5;
  const text = JSON.stringify(sections);
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

export function practiceSegmentBounds(
  visits: readonly GuideVisit[], range: [number, number],
  title: (section: number) => string,
): { label: string; range: [number, number] } | null {
  // Only exact measure loops are eligible, allowing the storage precision of one millisecond.
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.001;
  const firstIndex = visits.findIndex((visit) => near(visit.start, range[0]));
  if (firstIndex < 0) return null;
  const last = visits.slice(firstIndex).find((visit) => near(visit.end, range[1]));
  if (!last) return null;
  const first = visits[firstIndex];
  if (last.end - first.start < 0.1 || first.start < 0) return null;
  const lastIndex = visits.indexOf(last);
  const occurrence = (index: number) => {
    const { section, bar } = visits[index];
    return visits.slice(0, index).filter(row => row.section === section && row.bar === bar).length + 1;
  };
  const labelAt = (visit: GuideVisit, index: number) => {
    const pass = occurrence(index);
    return `${title(visit.section)} · 第 ${visit.bar + 1} 小节${pass > 1 ? `（第 ${pass} 遍）` : ""}`;
  };
  const consecutive = visits.slice(firstIndex, lastIndex + 1)
    .every((visit, i) => visit.section === first.section && visit.bar === first.bar + i);
  const pass = occurrence(firstIndex);
  const label = first === last ? labelAt(first, firstIndex) : consecutive
    ? `${title(first.section)} · 第 ${first.bar + 1}–${last.bar + 1} 小节${pass > 1 ? `（从第 ${pass} 遍起）` : ""}`
    : `${labelAt(first, firstIndex)} → ${labelAt(last, lastIndex)}`;
  return { label, range: [first.start, last.end] };
}

export function practiceSegmentKey(scope: string, range: [number, number]): string {
  return JSON.stringify([scope, ...range.map((t) => Math.round(t * 1000))]);
}

export function updatePracticeSegment(records: readonly PracticeSegment[], record: PracticeSegment): PracticeSegment[] {
  return [record, ...records.filter((entry) => entry.key !== record.key)].slice(0, recordLimit);
}

function validSegment(value: unknown): value is PracticeSegment {
  if (!value || typeof value !== "object") return false;
  const r = value as PracticeSegment;
  return typeof r.scope === "string" && typeof r.label === "string"
    && Array.isArray(r.range) && r.range.length === 2 && r.range.every(Number.isFinite)
    && r.range[0] >= 0 && r.range[1] - r.range[0] >= 0.1
    && r.key === practiceSegmentKey(r.scope, r.range)
    && Number.isFinite(r.speed) && r.speed >= 0.5 && r.speed <= 1.5
    && Number.isInteger(r.targetBpm) && r.targetBpm >= 12 && r.targetBpm <= 360;
}

export function readPracticeSegments(scoreId: string, storage: Pick<Storage, "getItem"> = globalThis.localStorage): PracticeSegment[] {
  try {
    const data: unknown = JSON.parse(storage?.getItem(prefix + scoreId) ?? "[]");
    return Array.isArray(data) ? data.filter(validSegment).slice(0, recordLimit) : [];
  } catch { return []; }
}

export type PracticeSegmentDiagnosis =
  | { status: "ready" }
  | { status: "follow-off"; reason: string }
  | { status: "duration-exceeded"; reason: string }
  | { status: "scope-changed"; reason: string; canFallbackSeconds: boolean };

export function diagnosePracticeSegmentStatus(
  entry: PracticeSegment,
  context: { following: boolean; segmentScope: string; duration?: number },
): PracticeSegmentDiagnosis {
  if (!context.following) {
    return { status: "follow-off", reason: "谱面联动已关闭，开启后可恢复此练习段" };
  }
  if (!context.duration || entry.range[1] > context.duration) {
    return { status: "duration-exceeded", reason: "原伴奏已更换或变短，原区间超出伴奏时长，建议移除后重新圈选" };
  }
  if (entry.scope !== context.segmentScope) {
    return {
      status: "scope-changed",
      reason: "原曲谱面或伴奏对齐已改版，小节位置可能变化",
      canFallbackSeconds: true,
    };
  }
  return { status: "ready" };
}

export function writePracticeSegments(scoreId: string, records: readonly PracticeSegment[], storage: Pick<Storage, "setItem"> = globalThis.localStorage) {
  if (!storage) throw new Error("无法使用本机存储来保存练习段。");
  storage.setItem(prefix + scoreId, JSON.stringify(records));
}
