import { cagedPositions, pitchNames, scales, threeNotePositions, type ScaleId } from "@/theory";
import { guitarTunings } from "@/tunings";

export type NotebookSnapshot = {
  tuningId: keyof typeof guitarTunings;
  root: number;
  scale: ScaleId;
  layer: "scale" | "caged" | "3nps" | "chord" | "identify";
  positionId: string;
  capo: number;
  labels: "degree" | "name" | "interval" | "finger";
  chord: string;
  picked: (number | null)[];
  shapeIndex: number;
  capsules?: boolean;
};
export type TheoryNote<T> = { id: string; title: string; tag: string; body: string; summary: string; snapshot: T };

export function notebookSummary(snapshot: NotebookSnapshot) {
  const { root, scale, tuningId, capo, layer, positionId, chord } = snapshot;
  const tuning = guitarTunings[tuningId].midi.map((open) => open + capo);
  const position = layer === "caged" ? cagedPositions(root, scale, tuning).find((item) => item.id === positionId || item.id.startsWith(positionId + ":"))
    : layer === "3nps" ? threeNotePositions(root, scale, tuning).find((item) => item.id === positionId) : undefined;
  const shape = position?.label ?? (layer === "caged" ? "CAGED 全指板" : layer === "3nps" ? "3NPS 全指板" : "");
  return [pitchNames[root] + " " + scales[scale].label, shape, layer === "chord" ? chord : "", guitarTunings[tuningId].label, capo ? "Capo " + capo : ""].filter(Boolean).join(" · ");
}

export async function legacyNotebookCards(raw: unknown[]): Promise<TheoryNote<NotebookSnapshot>[]> {
  const cards: TheoryNote<NotebookSnapshot>[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const source = value as Record<string, unknown>;
    const get = (name: string) => source[name] ?? source[name[0].toLowerCase() + name.slice(1)];
    const string = (name: string) => { const val = get(name); return typeof val === "string" ? val : ""; };
    const number = (name: string) => { const val = get(name); return typeof val === "number" && Number.isFinite(val) ? Math.trunc(val) : 0; };
    const root = Math.min(11, Math.max(0, number("TonicPitch")));
    const capo = Math.min(11, Math.max(0, number("Capo")));
    const scaleName = string("ScaleId");
    const tuningName = string("TuningId");
    const scale = Object.hasOwn(scales, scaleName) ? scaleName as ScaleId : "major";
    const tuningId = Object.hasOwn(guitarTunings, tuningName) ? tuningName as keyof typeof guitarTunings : "standard";
    const caged = get("ShowCaged") !== false;
    const three = get("ShowThreeNps") === true;
    const chord = string("HighlightChord").trim();
    const cagedFilter = string("ActiveCagedFilter").trim().toUpperCase();
    const nps = Math.min(7, Math.max(0, number("ActiveThreeNpsPosition")));
    const tuning = guitarTunings[tuningId].midi.map((open) => open + capo);
    const layer = three ? "3nps" : caged ? "caged" : chord ? "chord" : "scale";
    const positionId = three && nps > 0
      ? (threeNotePositions(root, scale, tuning).find((item) => item.id === String(nps - 1))?.id ?? "")
      : caged && !three && /^[CAGED]$/.test(cagedFilter)
        ? (cagedPositions(root, scale, tuning).find((item) => item.id.startsWith(cagedFilter + ":"))?.id ?? "") : "";
    const snapshot: NotebookSnapshot = { tuningId, root, scale, layer, positionId, capo, labels: "degree", chord: chord || "C",
      picked: Array(6).fill(null), shapeIndex: 0, capsules: !three && get("ShowCapsules") === true };
    const title = string("Title").trim() || "未命名乐理卡片";
    const tag = string("Tag").trim() || "CAGED";
    const body = string("Content");
    const oldId = string("Id").trim().toLowerCase();
    let id = "legacy-wpf:" + oldId;
    if (!oldId) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([title, tag, body, snapshot]))));
      id += Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
    cards.push({ id, title, tag, body, snapshot, summary: notebookSummary(snapshot) });
  }
  return cards;
}

export function mergeNotebookCards<T>(existing: TheoryNote<T>[], incoming: TheoryNote<T>[]) {
  const seen = new Set(existing.map((card) => card.id));
  const added = incoming.filter((card) => {
    if (seen.has(card.id)) return false;
    seen.add(card.id);
    return true;
  });
  return { added, merged: [...added, ...existing], skipped: incoming.length - added.length };
}
