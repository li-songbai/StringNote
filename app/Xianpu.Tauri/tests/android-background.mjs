import assert from "node:assert/strict";
import esbuild from "esbuild";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const built = esbuild.buildSync({ entryPoints: ["src/platform/android.ts"], bundle: true, platform: "node",
  format: "cjs", write: false, external: ["react", "@tauri-apps/api/core", "@tauri-apps/api/event"] });
const calls = [];
const listeners = new Map();
const doc = new EventTarget();
doc.documentElement = { dataset: { platform: "android" } };
doc.visibilityState = "visible";
globalThis.document = doc;
let grant = true;
let visibilityResult = { position: 0, keepBacking: false };
let delayedGrant;
let delayNextGrant = false;
let delayedVisibility;
let delayVisibility = false;
let tabGeneration = 0;

const mock = async (command, args) => {
  calls.push({ command, args });
  if (command === "begin_tab_preview") return ++tabGeneration;
  if (command === "android_pause_for_background") {
    if (delayVisibility) { delayVisibility = false; return new Promise(resolve => { delayedVisibility = resolve; }); }
    return visibilityResult;
  }
  if (command === "android_audio_focus" && args?.acquire && delayNextGrant) {
    delayNextGrant = false;
    return new Promise(resolve => { delayedGrant = resolve; });
  }
  return grant;
};

const result = { exports: {} };
new Function("module", "exports", "require", built.outputFiles[0].text)(result, result.exports, (name) => {
  if (name === "@tauri-apps/api/core") return { invoke: mock };
  if (name === "@tauri-apps/api/event") return { listen: async (name, fn) => {
    listeners.set(name, fn);
    return () => listeners.delete(name);
  } };
  return require(name);
});
const android = result.exports;
const turn = () => new Promise(resolve => setImmediate(resolve));
const audio = () => calls.filter(c => c.command === "android_audio_focus");
const emit = (payload) => listeners.get("stringnote-android-audio-paused")({ payload });
const dispose = android.installAndroidLifecycle();
const interruptions = [];
let tunerStops = 0;
let transientStops = 0;
let webStops = 0;
const unsubscribeWeb = android.subscribeAndroidWebAudioPause(() => webStops++);
android.subscribeAndroidAudioPause(position => interruptions.push(position));
android.subscribeAndroidBeforePause(() => transientStops++);
android.subscribeAndroidInterruption(() => tunerStops++);

await android.acquireAndroidAudio("backing", "示例曲");
assert.equal(audio().at(-1).args.backgroundTitle, "示例曲");
await android.acquireAndroidAudio("drill");
doc.visibilityState = "hidden";
visibilityResult = { position: null, keepBacking: true };
doc.dispatchEvent(new Event("visibilitychange"));
assert.equal(webStops, 1, "WebView audio pauses immediately even if IPC is pending");
assert.equal(android.androidWebAudioMayStart(), false);
await turn();
assert.deepEqual(interruptions, []);
assert.equal(tunerStops, 1);
assert.equal(transientStops, 1);
const before = audio().length;
android.releaseAndroidAudio("drill");
await turn();
assert.equal(audio().length, before, "stopping transient audio must retain the backing lease");

doc.visibilityState = "visible";
assert.equal(android.androidWebAudioMayStart(), true);
await android.acquireAndroidAudio("paper-tab");
android.releaseAndroidAudio("backing");
await turn();
assert.deepEqual(audio().at(-1).args, { acquire: false, backgroundOnly: true });
android.releaseAndroidAudio("paper-tab");
await turn();
assert.deepEqual(audio().at(-1).args, { acquire: false, backgroundOnly: false });

await android.acquireAndroidAudio("backing", "带循环的谱");
delayVisibility = true;
doc.visibilityState = "hidden";
doc.dispatchEvent(new Event("visibilitychange"));
emit({ position: 6.2, keepBacking: false });
delayedVisibility({ position: null, keepBacking: true });
await turn();
assert.deepEqual(interruptions, [6.2], "native pause takes precedence over a queued visibility fallback");

doc.visibilityState = "visible";
delayNextGrant = true;
const pending = android.acquireAndroidAudio("backing", "慢启动");
const rejected = assert.rejects(pending, /无法启动后台续播/);
await turn();
emit({ position: null, keepBacking: false });
delayedGrant(true);
await rejected;
assert.equal(audio().at(-1).args.acquire, false);

// A native interruption while the preview IPC is in flight must not send an
// unconditional stop when the old reply arrives: that could stop a new preview.
let completeTab;
const slowTab = android.playAndroidTabPreview("paper-tab", "A", generation => {
  assert.equal(generation, 1);
  return new Promise(resolve => { completeTab = resolve; });
});
const cancelledTab = assert.rejects(slowTab, /试听已被系统中断/);
await turn();
emit({ position: null, keepBacking: false });
const currentGeneration = await android.playAndroidTabPreview("paper-tab", "A", async generation => {
  assert.equal(generation, 2);
});
assert.equal(currentGeneration, 2, "controls must target the generation that started playback");
completeTab();
await cancelledTab;
assert.equal(calls.filter(row => row.command === "stop_tab_preview").length, 0);
assert.equal(audio().at(-1).args.acquire, true, "a stale preview must not release the newer preview's focus");
android.releaseAndroidAudio("paper-tab");
await turn();

unsubscribeWeb();
const webStopsBeforeUnsubscribe = webStops;
emit({ position: null, keepBacking: false });
assert.equal(webStops, webStopsBeforeUnsubscribe);
grant = false;
await assert.rejects(android.acquireAndroidAudio("backing", "被拒绝"), /无法启动后台续播/);
dispose();
await turn();

// Notifications can race the native peek reply, and should not turn into
// duplicate confirmations or be lost while an explicit choice is pending.
{
  const queue = [];
  const prompts = [];
  const errors = [];
  let deliverInitialPeek;
  let finishFirst;
  let firstRead = true;
  const drain = android.createAndroidInboxDrain(
    () => true,
    async () => {
      if (!firstRead) return queue[0] ?? {};
      firstRead = false;
      return new Promise(resolve => { deliverInitialPeek = resolve; });
    },
    async (token) => {
      prompts.push(token);
      if (token === "a") await new Promise(resolve => { finishFirst = resolve; });
      assert.equal(queue.shift()?.token, token);
      if (token === "b") throw new Error("the provider revoked B");
      return true; // user explicitly canceled A or finished C
    },
    error => errors.push(String(error)),
  );
  const draining = drain.wake();
  queue.push({ token: "a", name: "A.xianpu.zip" });
  await drain.wake(); // arrives while the stale empty native peek is still queued
  deliverInitialPeek({});
  await turn();
  assert.deepEqual(prompts, ["a"]);
  queue.push({ token: "b", name: "B.xianpu.zip" }, { token: "c", name: "C.xianpu.zip" });
  await drain.wake();
  await drain.wake();
  assert.deepEqual(prompts, ["a"], "B cannot displace an open A confirmation");
  finishFirst();
  await draining;
  assert.deepEqual(prompts, ["a", "b", "c"], "cancel and failed import must both advance the queue");
  assert.equal(errors.length, 1);
  assert.match(errors[0], /revoked B/);
  drain.dispose();
}

{
  let ready = false;
  let locked = true;
  let accepted = 0;
  const item = { token: "token", name: "Valid.xianpu.zip" };
  const drain = android.createAndroidInboxDrain(
    () => ready,
    async () => item, // same snapshot appears once more after acknowledgement
    async () => { if (locked) return false; accepted++; return true; },
    error => { throw error; },
  );
  await drain.wake();
  assert.equal(accepted, 0);
  ready = true;
  await drain.wake();
  assert.equal(accepted, 0, "a concurrent busy action must not be silently skipped");
  locked = false;
  await drain.wake();
  await drain.wake();
  assert.equal(accepted, 1, "a lingering native read must not prompt for the same token twice");
  drain.dispose();
}
{
  let finishPeek;
  let prompted = false;
  const drain = android.createAndroidInboxDrain(
    () => true,
    () => new Promise(resolve => { finishPeek = resolve; }),
    async () => { prompted = true; return true; },
    error => { throw error; },
  );
  const waking = drain.wake();
  drain.dispose();
  finishPeek({ token: "after-close", name: "Closed.xianpu.zip" });
  await waking;
  await drain.wake();
  assert.equal(prompted, false, "disposing while lookup is pending cannot open a confirmation");
}
console.log("ANDROID_SHARE_INBOX_PASS");
assert.equal(listeners.size, 0);
const board = esbuild.buildSync({ entryPoints: ["src/platform/android-fretboard.ts"], bundle: true,
  platform: "node", format: "cjs", write: false });
const boardExports = { exports: {} };
new Function("module", "exports", board.outputFiles[0].text)(boardExports, boardExports.exports);
const { activeDrillFrets, activeShapeFrets, androidFretWindow, androidLearningFretWindow } = boardExports.exports;
assert.deepEqual(androidFretWindow(undefined, 17), [0, 17]);
assert.deepEqual(androidFretWindow([7, 8, 9, 10], 17), [6, 11]);
assert.deepEqual(androidFretWindow([0, 2], 17), [0, 3]);
assert.deepEqual(androidFretWindow([15, 17], 17), [14, 17]);
console.log("ANDROID_BACKGROUND_LIFECYCLE_PASS");
console.log("ANDROID_FRETBOARD_WINDOW_PASS");

assert.deepEqual(androidLearningFretWindow("auto", undefined, undefined, 17), [0, 5]);
assert.deepEqual(androidLearningFretWindow("all", [7, 8], undefined, 17), [0, 17]);
assert.deepEqual(androidLearningFretWindow(12, undefined, undefined, 17), [12, 17]);
assert.deepEqual(androidLearningFretWindow("auto", [7, 8, 9, 10], undefined, 17), [6, 11]);
assert.deepEqual(androidLearningFretWindow("auto", undefined, activeShapeFrets([null, 8, 7, 5, 6, 5]), 17), [4, 9]);
for (const fret of [0, 5, 6, 11, 12, 17]) {
  const [start, end] = androidLearningFretWindow("auto", activeDrillFrets({ notes: [{ fret }] }), undefined, 17);
  assert.ok(start <= fret && end >= fret, "practice note must stay visible");
}
console.log("ANDROID_LEARNING_WINDOW_PASS");