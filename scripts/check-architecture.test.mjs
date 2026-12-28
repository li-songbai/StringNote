import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { analyzeArchitecture } from "./check-architecture.mjs";

function makeTempSrc(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stringnote-arch-test-"));
  const srcRoot = path.join(dir, "src");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(srcRoot, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return { dir, srcRoot };
}

test("real repository passes all architecture and IPC registration checks", () => {
  const report = analyzeArchitecture();
  assert.equal(report.violations.length, 0, JSON.stringify(report.violations, null, 2));
  assert.ok(report.totalFiles >= 150);
  assert.ok(report.checkedInvokeCalls >= 40);
  assert.ok(report.rustHandlerCount >= 100);
  assert.deepEqual(report.runtimeCycles, []);
});

test("distinguishes type-only imports from runtime violations without false positives", () => {
  const { dir, srcRoot } = makeTempSrc({
    "services/score-session.ts": "export type SessionState = { id: string }; export const scoreSession = {};",
    "services/score-edits.ts": "export type EditFn = () => void; export function createScoreEdits() {}",
    "components/good-panel.tsx": `
      import type { SessionState } from "@/services/score-session";
      import { type EditFn } from "@/services/score-edits";
      export function GoodPanel(_p: { s?: SessionState; e?: EditFn }) { return null; }
    `,
    "features/demo/internal.ts": "export const x = 1;",
    "features/demo/index.ts": "export { x } from './internal';",
    "components/feature-consumer.tsx": "import { x } from '@/features/demo'; export const y = x;",
    "a.ts": "import type { B } from './b'; export type A = { b?: B }; export const a = 1;",
    "b.ts": "import type { A } from './a'; export type B = { a?: A }; export const b = 2;",
  });
  try {
    const report = analyzeArchitecture({
      srcRoot,
      checkRustCrates: false,
      checkIpcHandlers: false,
      knownTypeCycles: ["a.ts <-> b.ts"],
    });
    assert.equal(report.violations.length, 0, JSON.stringify(report.violations, null, 2));
    assert.deepEqual(report.runtimeCycles, []);
    assert.deepEqual(report.typeOnlyCycles, ["a.ts <-> b.ts"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("catches service UI imports, component session writes, app playback clock, cross-feature deep imports, runtime cycles, and unknown IPC commands", () => {
  const { dir, srcRoot } = makeTempSrc({
    "session.ts": "export const usePlaybackClock = () => null;",
    "services/score-session.ts": "export const scoreSession = {};",
    "services/bad-service.ts": `
      import { useState } from "react";
      import { invoke } from "@tauri-apps/api/core";
      export const x = [useState, invoke];
    `,
    "components/bad-component.tsx": `
      import { scoreSession } from "@/services/score-session";
      import { create } from "zustand";
      export const bad = [scoreSession, create];
    `,
    "app.tsx": `
      import { usePlaybackClock } from "./session";
      export const clock = usePlaybackClock;
    `,
    "features/library/internal.ts": "export const secret = 1;",
    "features/library/index.ts": "export { secret } from './internal';",
    "features/compose/bad.ts": "import { secret } from '@/features/library/internal'; export const v = secret;",
    "cycle-a.ts": "import { b } from './cycle-b'; export const a = () => b();",
    "cycle-b.ts": "import { a } from './cycle-a'; export const b = () => a();",
    "api/bad-ipc.ts": `
      declare function invoke(cmd: string): Promise<void>;
      export const run = () => invoke("nonexistent_command_xyz");
    `,
  });
  const fakeLibRs = path.join(dir, "lib.rs");
  fs.writeFileSync(fakeLibRs, "tauri::generate_handler![commands::score::create_score,];", "utf8");
  try {
    const report = analyzeArchitecture({
      srcRoot,
      rustLibRs: fakeLibRs,
      checkRustCrates: false,
      checkIpcHandlers: true,
      knownTypeCycles: [],
    });
    const rules = new Set(report.violations.map((v) => v.rule));
    assert.ok(rules.has("service-no-ui-runtime"));
    assert.ok(rules.has("component-no-direct-session-write"));
    assert.ok(rules.has("app-no-playback-clock"));
    assert.ok(rules.has("no-cross-feature-deep-import"));
    assert.ok(rules.has("no-runtime-cycles"));
    assert.ok(rules.has("ipc-command-registered"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
