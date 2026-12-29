import { tabColumns, type TabSection } from "@/tab";
import type { TabEdit } from "@/session";

export type BarPattern = Extract<TabEdit, { kind: "applyBarPattern" }>["pattern"];
export type HistoryDirection = "undo" | "redo";

export type TabPreviewStatus =
  | { kind: "countIn"; beat: number; total: number }
  | { kind: "playing"; bar: number; column: number; revision: number }
  | { kind: "finished" };

export type FretConnection =
  | { kind: "grace"; fret: string; link: 1 | 2 | 3 }
  | { kind: "slideIn" };

export type TabLoop = { section: number; count: number; bars: [number, number] };
export type TabSelection = { section: number; bar: number; column: number; string: number; loop?: TabLoop };

export type RecentDigitState = {
  cell: string;
  fret: string;
  time: number;
  connection?: FretConnection;
};

export type ArmedConnectionState = {
  cell: string;
  connection: FretConnection;
};

export function resolveTypedFretInput(params: {
  key: string;
  nowMs: number;
  gridCell: string;
  section: number;
  bar: number;
  column: number;
  stringIndex: number;
  previous?: RecentDigitState;
  armed?: ArmedConnectionState;
}): { nextRecent: RecentDigitState; edit: TabEdit } {
  const { key, nowMs, gridCell, section, bar, column, stringIndex, previous, armed } = params;
  const pending = armed?.cell === gridCell ? armed.connection : undefined;
  const joined = !pending && previous?.cell === gridCell && nowMs - previous.time < 900
    ? previous.fret + key
    : "";
  const pair = /^[1-3]\d$/.test(joined) && Number(joined) <= 36;
  const value = pair ? joined : key;
  const connection = key === "x" ? undefined : pending ?? (pair ? previous?.connection : undefined);
  const nextRecent: RecentDigitState = { cell: gridCell, fret: value, time: nowMs, connection };
  const position = { section, bar, column, stringIndex };
  const edit: TabEdit = connection
    ? {
        kind: "setConnectedFret",
        ...position,
        fret: Number(value),
        grace: connection.kind === "grace" ? { fret: connection.fret, link: connection.link } : undefined,
      }
    : { kind: "setFret", ...position, fret: value };
  return { nextRecent, edit };
}

export function resolveArmedConnection(params: {
  key: string;
  link: 1 | 2 | 3;
  gridCell: string;
  previous?: RecentDigitState;
  savedFret?: string;
}): ArmedConnectionState | null {
  const { key, link, gridCell, previous, savedFret } = params;
  const fretValue = previous?.cell === gridCell ? previous.fret : savedFret?.trim();
  const hasFret = fretValue !== undefined && /^\d{1,2}$/.test(fretValue) && Number(fretValue) <= 36;
  if (!hasFret && fretValue && fretValue !== "/") return null;
  return {
    cell: gridCell,
    connection: !hasFret && key === "/"
      ? { kind: "slideIn" }
      : { kind: "grace", fret: hasFret ? fretValue : "0", link },
  };
}

export function computeNextGridCell(params: {
  key: string;
  backwards: boolean;
  track: TabSection;
  selectedBar: number;
  selectedColumn: number;
  columns: number;
  stringIndex: number;
}): { bar: number; column: number; stringIndex: number } | null {
  const { key, backwards, track, selectedBar, selectedColumn, columns, stringIndex } = params;
  let nextBar = selectedBar;
  let nextColumn = selectedColumn;
  const nextString = Math.max(0, Math.min(5, stringIndex + Number(key === "ArrowDown") - Number(key === "ArrowUp")));
  const step = key === "ArrowLeft" || backwards ? -1 : 1;
  if (key !== "ArrowUp" && key !== "ArrowDown") {
    nextColumn += step;
    if (nextColumn < 0 && nextBar > 0) {
      nextBar -= 1;
      nextColumn = tabColumns(track, track.Bars[nextBar]) - 1;
    } else if (nextColumn >= columns && nextBar + 1 < track.Bars.length) {
      nextBar += 1;
      nextColumn = 0;
    } else {
      nextColumn = Math.max(0, Math.min(columns - 1, nextColumn));
    }
  }
  if (key === "Tab" && nextBar === selectedBar && nextColumn === selectedColumn) return null;
  return { bar: nextBar, column: nextColumn, stringIndex: nextString };
}

export function remapLoopAfterSingleBarEdit(
  loopBars: [number, number] | undefined,
  selectedSection: number,
  barCount: number,
  at: number,
  insert: boolean,
): TabLoop | undefined {
  if (!loopBars) return undefined;
  const [start, end] = loopBars;
  if (!insert && start === end && at === start) return undefined;
  const bars: [number, number] = insert
    ? [start + Number(at <= start), end + Number(at <= end)]
    : [start - Number(at < start), end - Number(at <= end)];
  return { section: selectedSection, count: barCount + (insert ? 1 : -1), bars };
}

export function computeNextMarkLoop(
  loopBars: [number, number] | undefined,
  selectedSection: number,
  barCount: number,
  selectedBar: number,
): TabLoop | undefined {
  if (!loopBars) {
    return { section: selectedSection, count: barCount, bars: [selectedBar, selectedBar] };
  }
  if (loopBars[0] === loopBars[1] && loopBars[0] !== selectedBar) {
    return {
      section: selectedSection,
      count: barCount,
      bars: [Math.min(loopBars[0], selectedBar), Math.max(loopBars[0], selectedBar)],
    };
  }
  return undefined;
}

export function resolveTabFieldInspectorTab(id: string): "note" | "rhythm" | "bar" {
  if (["tab-duration", "tab-tuplet", "tab-strum"].includes(id)) return "rhythm";
  if (["tab-meter", "tab-marker", "tab-grid-size", "tab-pattern-options", "tab-ascii", "tab-fragment-file"].includes(id)) {
    return "bar";
  }
  return "note";
}
