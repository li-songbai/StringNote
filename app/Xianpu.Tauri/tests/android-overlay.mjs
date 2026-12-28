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
const {
  isLibraryOpenInLayout,
  librarySlotForLayout,
  createInitialDesktopSidebarState,
  isComposeSidebarSqueezed,
  isEffectiveSidebarOpen,
  applyManualSidebarToggle,
  applyScoreActivatedSidebar,
  applyScoreClearedSidebar,
  applyInspectorCountSidebar,
  applyViewportResizeSidebar,
} = libraryModule.exports;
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

// UI-08 desktop narrow compose sidebar state machine
assert.equal(isComposeSidebarSqueezed({ viewportWidth: 800, libraryWidth: 244, currentlySqueezed: false }), true);
assert.equal(isComposeSidebarSqueezed({ viewportWidth: 900, libraryWidth: 244, currentlySqueezed: false }), true);
assert.equal(isComposeSidebarSqueezed({ viewportWidth: 1240, libraryWidth: 244, currentlySqueezed: false }), false);
// Hysteresis prevents flutter between enter (600px) and exit (664px) available canvas width.
assert.equal(isComposeSidebarSqueezed({ viewportWidth: 990, libraryWidth: 244, currentlySqueezed: false }), false);
assert.equal(isComposeSidebarSqueezed({ viewportWidth: 990, libraryWidth: 244, currentlySqueezed: true }), true);
assert.equal(isComposeSidebarSqueezed({ viewportWidth: 1060, libraryWidth: 244, currentlySqueezed: true }), false);

let desk = createInitialDesktopSidebarState();
assert.equal(isEffectiveSidebarOpen(desk, false, "compose"), true, "unselected narrow compose keeps library reachable");
desk = applyScoreActivatedSidebar(desk, { singlePane: false, mode: "compose", squeezed: true });
assert.equal(isEffectiveSidebarOpen(desk, false, "compose"), false, "activating a score in squeezed narrow compose collapses sidebar");
// Opening and closing an inspector must NOT reopen a sidebar that was collapsed by narrow compose.
desk = applyInspectorCountSidebar(desk, { singlePane: false, mode: "compose", prevCount: 0, nextCount: 1, viewportWidth: 800 });
desk = applyInspectorCountSidebar(desk, { singlePane: false, mode: "compose", prevCount: 1, nextCount: 0, viewportWidth: 800 });
assert.equal(isEffectiveSidebarOpen(desk, false, "compose"), false, "closing inspector preserves narrow-compose collapse");
// User explicitly opens sidebar in narrow compose -> subsequent song switches must honor manual override!
desk = applyManualSidebarToggle(desk, { singlePane: false, mode: "compose", nextOpen: true, squeezed: true });
assert.equal(isEffectiveSidebarOpen(desk, false, "compose"), true);
desk = applyScoreActivatedSidebar(desk, { singlePane: false, mode: "compose", squeezed: true });
assert.equal(isEffectiveSidebarOpen(desk, false, "compose"), true, "manual override stays open on subsequent song activation");
// Inspector temporarily collapses & restores the user's open narrow sidebar cleanly.
desk = applyInspectorCountSidebar(desk, { singlePane: false, mode: "compose", prevCount: 0, nextCount: 1, viewportWidth: 800 });
assert.equal(isEffectiveSidebarOpen(desk, false, "compose"), false);
desk = applyInspectorCountSidebar(desk, { singlePane: false, mode: "compose", prevCount: 1, nextCount: 0, viewportWidth: 800 });
assert.equal(isEffectiveSidebarOpen(desk, false, "compose"), true, "closing inspector restores manually opened sidebar");
// Returning to wide restores auto-collapsed layout, but NEVER reopens a manually closed sidebar.
let autoCollapsed = applyScoreActivatedSidebar(createInitialDesktopSidebarState(), { singlePane: false, mode: "compose", squeezed: true });
autoCollapsed = applyViewportResizeSidebar(autoCollapsed, { singlePane: false, mode: "compose", hasCurrentScore: true, wasSqueezed: true, nowSqueezed: false });
assert.equal(isEffectiveSidebarOpen(autoCollapsed, false, "compose"), true, "wide viewport restores auto-collapsed sidebar");
let userClosed = applyManualSidebarToggle(createInitialDesktopSidebarState(), { singlePane: false, mode: "compose", nextOpen: false, squeezed: true });
userClosed = applyViewportResizeSidebar(userClosed, { singlePane: false, mode: "compose", hasCurrentScore: true, wasSqueezed: true, nowSqueezed: false });
assert.equal(isEffectiveSidebarOpen(userClosed, false, "compose"), false, "wide viewport never overrides user manual close");
// Deleting last score restores library reachability when auto-collapsed.
let cleared = applyScoreActivatedSidebar(createInitialDesktopSidebarState(), { singlePane: false, mode: "compose", squeezed: true });
cleared = applyScoreClearedSidebar(cleared, { singlePane: false, mode: "compose" });
assert.equal(isEffectiveSidebarOpen(cleared, false, "compose"), true, "clearing active score makes library reachable again");
// Android singlePane is completely isolated from desktop narrow-compose strategy.
let androidState = applyManualSidebarToggle(createInitialDesktopSidebarState(), { singlePane: true, mode: "compose", nextOpen: true, squeezed: true });
androidState = applyScoreActivatedSidebar(androidState, { singlePane: true, mode: "compose", squeezed: true });
assert.equal(isEffectiveSidebarOpen(androidState, true, "compose"), true, "desktop auto-collapse does not mutate Android singlePane");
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
