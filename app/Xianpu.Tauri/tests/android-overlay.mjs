import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

const mainActivity = readFileSync(
  "src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/MainActivity.kt", "utf8",
);
const backScript = /private val androidBackScript = """([\s\S]*?)"""\.trimIndent\(\)/.exec(mainActivity)?.[1];
assert.ok(backScript, "use the JavaScript actually evaluated by Android");
const key = class {
  constructor(type, init) { Object.assign(this, { type }, init); }
};
const applyBack = new Function("document", "KeyboardEvent", "Event", "return (\n" + backScript + "\n)");
const backActions = [];
const modal = { querySelector: () => null, requestClose: () => backActions.push("dialog") };
const menu = {
  contains: () => false,
  dispatchEvent: (event) => { assert.equal(event.key, "Escape"); backActions.push("menu"); },
};
assert.equal(applyBack({
  activeElement: null, querySelectorAll: () => [], querySelector: () => null,
}, key, Event), false, "root Back goes to Android");
assert.equal(applyBack({
  activeElement: { closest: (select) => select === "dialog:modal" ? modal : menu },
  querySelectorAll: () => [modal], querySelector: () => null,
}, key, Event), true, "submenus consume Back before the modal");
assert.deepEqual(backActions, ["menu"]);
assert.equal(applyBack({
  activeElement: null, querySelectorAll: () => [modal], querySelector: () => null,
}, key, Event), true);
assert.deepEqual(backActions, ["menu", "dialog"]);
const oldWebView = { querySelector: () => null,
  dispatchEvent: (event) => { assert.equal(event.type, "cancel"); return false; },
  close: () => { throw new Error("cancelled close must not dismiss or leave the application"); },
};
assert.equal(applyBack({
  activeElement: null, querySelectorAll: () => [oldWebView], querySelector: () => null,
}, key, Event), true);
console.log("ANDROID_OVERLAY_BACK_PASS");
