import assert from "node:assert/strict";
import { isMacOpenShortcut, scoreExportExtension } from "../src/platform/macos";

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
console.log("MACOS_PLATFORM_TESTS_PASS");
