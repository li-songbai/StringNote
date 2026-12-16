import assert from "node:assert/strict";
import { isMacOpenShortcut, scoreClipboardShortcut, scoreExportExtension } from "../src/platform/macos";
import { isSameScoreRevision, type LibraryEditModal } from "../src/api/studio-types";

assert.deepEqual(scoreExportExtension("xianpu.json", true), { suffix: "xianpu", filter: "xianpu" });
assert.deepEqual(scoreExportExtension("xianpu.zip", true), { suffix: "xianpupack", filter: "xianpupack" });
assert.deepEqual(scoreExportExtension("xianpu.json", false), { suffix: "xianpu.json", filter: "json" });
assert.deepEqual(scoreExportExtension("xianpu.zip", false), { suffix: "xianpu.zip", filter: "zip" });

const open = { key: "O", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
assert.equal(isMacOpenShortcut(open), true);
assert.equal(isMacOpenShortcut({ ...open, key: "P" }), false);
assert.equal(isMacOpenShortcut({ ...open, ctrlKey: true }), false);
assert.equal(isMacOpenShortcut({ ...open, altKey: true }), false);
assert.equal(isMacOpenShortcut({ ...open, shiftKey: true }), false);
assert.equal(isMacOpenShortcut({ ...open, metaKey: false }), false);
for (const key of ["c", "v", "d"] as const) {
  const mac = { ...open, key: key.toUpperCase() };
  assert.equal(scoreClipboardShortcut(mac, true), key);
  assert.equal(scoreClipboardShortcut({ ...mac, metaKey: false, ctrlKey: true }, false), key);
  assert.equal(scoreClipboardShortcut({ ...mac, metaKey: false, ctrlKey: true }, true), key);
  assert.equal(scoreClipboardShortcut(mac, false), undefined);
  assert.equal(scoreClipboardShortcut({ ...mac, ctrlKey: true }, true), undefined);
  assert.equal(scoreClipboardShortcut({ ...mac, shiftKey: true }, true), undefined);
  assert.equal(scoreClipboardShortcut({ ...mac, altKey: true }, true), undefined);
}
assert.equal(scoreClipboardShortcut(open, true), undefined); // ⌘O remains a global action.
// Holding a draft must never turn a same-revision score switch into a write.
for (const kind of ["lyrics", "category", "rename"] as const) {
  const draft: LibraryEditModal = { id: "A", revision: 7, title: "曲 A", kind, text: "旧曲草稿" };
  assert.equal(isSameScoreRevision(draft, { id: "A", revision: 7 }), true);
  assert.equal(isSameScoreRevision(draft, { id: "B", revision: 7 }), false);
  assert.equal(isSameScoreRevision(draft, { id: "A", revision: 8 }), false);
  assert.equal(isSameScoreRevision(draft, null), false);
}
console.log("MACOS_PLATFORM_TESTS_PASS");
