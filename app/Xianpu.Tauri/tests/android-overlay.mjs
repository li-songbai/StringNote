import assert from "node:assert/strict";
import { buildSync } from "esbuild";

const built = buildSync({ entryPoints: ["src/platform/android-overlay.ts"], bundle: true, platform: "node", format: "cjs", write: false });
const m = { exports: {} };
new Function("module", "exports", built.outputFiles[0].text)(m, m.exports);
const { androidOverlayBounds, installAndroidOverlayViewport } = m.exports;
assert.deepEqual(androidOverlayBounds(null, 640), { height: 640, top: 0 });
assert.deepEqual(androidOverlayBounds({ height: 271.5, offsetTop: 18 }, 640), { height: 271.5, top: 18 });
assert.deepEqual(androidOverlayBounds({ height: 0, offsetTop: -70 }, 640), { height: 640, top: 0 });
assert.deepEqual(androidOverlayBounds({ height: NaN, offsetTop: Infinity }, NaN), { height: 1, top: 0 });

const vars = new Map();
const doc = { documentElement: { style: {
  setProperty: (key, value) => vars.set(key, value),
  removeProperty: (key) => vars.delete(key),
} } };
const browser = Object.assign(new EventTarget(), { innerHeight: 640, visualViewport: Object.assign(new EventTarget(), {height: 625, offsetTop: 0}) });
globalThis.document = doc;
globalThis.window = browser;
const dispose = installAndroidOverlayViewport();
assert.equal(vars.get("--android-overlay-height"), "625px");
Object.assign(browser.visualViewport, { height: 288, offsetTop: 12 });
browser.visualViewport.dispatchEvent(new Event("resize"));
assert.equal(vars.get("--android-overlay-height"), "288px");
assert.equal(vars.get("--android-overlay-top"), "12px");
dispose();
browser.visualViewport.dispatchEvent(new Event("resize"));
browser.dispatchEvent(new Event("resize"));
assert.equal(vars.size, 0);
console.log("ANDROID_OVERLAY_VIEWPORT_PASS");

const libraryBuilt = buildSync({ entryPoints: ["src/platform/library-layout.ts"], bundle: true, platform: "node", format: "cjs", write: false });
const libraryModule = { exports: {} };
new Function("module", "exports", libraryBuilt.outputFiles[0].text)(libraryModule, libraryModule.exports);
const { isLibraryOpenInLayout, librarySlotForLayout } = libraryModule.exports;
const wideCompose = { compact: false, wideCompose: true, wideOther: false };
assert.equal(isLibraryOpenInLayout(wideCompose, false, "compose"), true);
assert.equal(isLibraryOpenInLayout(wideCompose, true, "compose"), false, "narrowing the window must not hide the score");
assert.equal(isLibraryOpenInLayout(wideCompose, true, "practice"), false);
assert.equal(isLibraryOpenInLayout(wideCompose, false, "practice"), false);
const explicitlyOpened = { ...wideCompose, [librarySlotForLayout(true, "compose")]: true };
assert.equal(isLibraryOpenInLayout(explicitlyOpened, true, "compose"), true);
const wideClosed = { ...explicitlyOpened, [librarySlotForLayout(false, "compose")]: false };
assert.equal(isLibraryOpenInLayout(wideClosed, false, "compose"), false);
assert.equal(isLibraryOpenInLayout(wideClosed, true, "compose"), true, "the two preferences remain independent");
console.log("ANDROID_LIBRARY_LAYOUT_PASS");
