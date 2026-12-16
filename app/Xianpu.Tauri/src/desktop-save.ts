export const desktopBeforeSave = "stringnote:desktop-before-save";

let saving = false;

export function desktopSaveInProgress() {
  return saving;
}

export type PendingWrite = { name: string; save: () => Promise<void> };

export async function persistBeforeDesktopAction(
  pendingWrites: readonly PendingWrite[],
  complete: () => Promise<void>,
) {
  // Keep editing frozen until every queue has settled, including when one rejects.
  const results = await Promise.allSettled(pendingWrites.map(async ({ save }) => save()));
  const problems = results.flatMap((result, i) => result.status === "rejected"
    ? [pendingWrites[i].name + "：" + String(result.reason)] : []);
  if (problems.length) throw new Error(problems.join("；"));
  await complete();
}

export async function freezeForDesktopAction(run: () => Promise<void>) {
  if (saving) throw new Error("正在完成另一次保存，请稍候。");
  saving = true;
  const surfaces = Array.from(document.querySelectorAll<HTMLElement>("#root, dialog[open]"));
  const previous = surfaces.map((element) => element.inert);
  const focused = document.activeElement as HTMLElement | null;
  const suppressInput = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const inputEvents = ["keydown", "click", "drop"] as const;
  inputEvents.forEach((event) => window.addEventListener(event, suppressInput, true));
  try {
    surfaces.forEach((element) => { element.inert = true; });
    // Practice stops synchronously and queues the completed part of its log before flushing.
    window.dispatchEvent(new Event(desktopBeforeSave));
    await run();
  } finally {
    surfaces.forEach((element, index) => { element.inert = previous[index]; });
    inputEvents.forEach((event) => window.removeEventListener(event, suppressInput, true));
    saving = false;
    if (focused?.isConnected) focused.focus({ preventScroll: true });
  }
}
