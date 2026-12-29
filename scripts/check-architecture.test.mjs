import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  analyzeArchitecture,
  analyzeRustFileMetrics,
  COMPLEXITY_THRESHOLDS,
  formatComplexityWarnings,
  formatViolations,
} from "./check-architecture.mjs";

function makeTempWorkspace(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stringnote-arch-test-"));
  const srcRoot = path.join(dir, "app", "Xianpu.Tauri", "src");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(srcRoot, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return { dir, srcRoot };
}

function makeLines(count, lineText = "  sum += 1;") {
  return Array.from({ length: count }, () => lineText).join("\n");
}

test("real repository passes all architecture, IPC, and A9 complexity baseline checks", () => {
  const report = analyzeArchitecture();
  assert.equal(report.violations.length, 0, JSON.stringify(report.violations, null, 2));
  assert.ok(report.totalFiles >= 150);
  assert.ok(report.checkedInvokeCalls >= 40);
  assert.ok(report.rustHandlerCount >= 100);
  assert.deepEqual(report.runtimeCycles, []);

  assert.equal(report.complexity.baselineLoaded, true);
  // The CLI reports advisory warnings. Only --strict-complexity makes them fatal.

  // Legal facades & declarative data in the real repo must not be misclassified.
  const byFile = new Map(report.complexity.tsFiles.map((f) => [f.file, f]));
  assert.equal(byFile.get("hooks/use-library-admin.ts")?.classification, "facade");
  assert.equal(byFile.get("features/library/index.ts")?.classification, "facade");
  assert.equal(byFile.get("components/nearby-foreground.tsx")?.classification, "facade");
  assert.equal(byFile.get("theory-licks.ts")?.classification, "declarative-data");
  assert.equal(byFile.get("theory-licks.ts")?.components.length, 0);
  assert.equal(byFile.get("api/ipc-types.ts")?.classification, "declarative-data");
  assert.equal(byFile.get("api/score-types.ts")?.classification, "declarative-data");

  // Rust scanner classifies sibling test files as "test" and separates inline #[cfg(test)] from impl lines.
  const rustByFile = new Map(report.complexity.rustFiles.map((f) => [f.file, f]));
  const audioLib = rustByFile.get("crates/audio/src/lib.rs");
  assert.ok(audioLib);
  assert.equal(audioLib.classification, "implementation");
  assert.equal(audioLib.implLines + audioLib.inlineTestLines, audioLib.totalLines);

  const audioUnitTests = rustByFile.get("crates/audio/src/tests.rs");
  assert.ok(audioUnitTests);
  assert.equal(audioUnitTests.classification, "test");
  assert.equal(audioUnitTests.implLines, 0);

  const legacyMigrate = rustByFile.get("crates/library/src/legacy_migrate.rs");
  assert.ok(legacyMigrate);
  assert.equal(legacyMigrate.classification, "implementation");
  assert.ok(legacyMigrate.inlineTestLines > 100);
  assert.equal(legacyMigrate.implLines + legacyMigrate.inlineTestLines, legacyMigrate.totalLines);

  const storageTests = rustByFile.get("crates/library/tests/storage.rs");
  assert.ok(storageTests);
  assert.equal(storageTests.classification, "test");
  assert.equal(storageTests.implLines, 0);
});

test("nested functions, callbacks and class methods have separate complexity warnings", () => {
  const { dir, srcRoot } = makeTempWorkspace({
    "components/demo.tsx": `export function Panel() {
      function inner() { let sum = 0;
${makeLines(81)}
      }
      return <button onClick={() => { let sum = 0;
${makeLines(81)}
      }} />;
    }`,
    "model.ts": `class Model { update() { let sum = 0;
${makeLines(81)}
    } }`,
  });
  try {
    const report = analyzeArchitecture({ repoRoot: dir, srcRoot, checkRustCrates: false, checkIpcHandlers: false });
    const names = report.complexity.warnings.filter(w => w.metric === "functionLines").map(w => w.symbol);
    assert.deepEqual(names.sort(), ["Model.update", "Panel.callback", "Panel.inner"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("repeated analysis on the same commit produces identical deterministic results", () => {
  const first = analyzeArchitecture();
  const second = analyzeArchitecture();
  assert.deepEqual(second, first);
  assert.equal(
    JSON.stringify(second.complexity.snapshot),
    JSON.stringify(first.complexity.snapshot),
  );
});

test("distinguishes type-only imports from runtime violations without false positives", () => {
  const { dir, srcRoot } = makeTempWorkspace({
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
    const consumer = report.complexity.tsFiles.find((f) => f.file === "components/feature-consumer.tsx");
    assert.equal(consumer?.crossDomainImports.length, 1);
    assert.equal(consumer?.crossDomainImports[0].viaBarrel, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("intentional dependency violations pinpoint exact file, line, and dependency chain", () => {
  const { dir, srcRoot } = makeTempWorkspace({
    "session.ts": "export const usePlaybackClock = () => null;",
    "services/score-session.ts": "export const scoreSession = {};",
    "components/some-widget.tsx": "export function SomeWidget() { return <div />; }",
    "services/bad-service.ts": [
      'import { useState } from "react";',
      'import { invoke } from "@tauri-apps/api/core";',
      'import { SomeWidget } from "@/components/some-widget";',
      "export const x = [useState, invoke, SomeWidget];",
    ].join("\n"),
    "api/bad-api.ts": [
      'import { scoreSession } from "@/services/score-session";',
      "export const leaked = scoreSession;",
    ].join("\n"),
    "components/bad-component.tsx": [
      'import { scoreSession } from "@/services/score-session";',
      'import { create } from "zustand";',
      "export const bad = [scoreSession, create];",
    ].join("\n"),
    "app.tsx": [
      'import { usePlaybackClock } from "./session";',
      "export const clock = usePlaybackClock;",
    ].join("\n"),
    "features/library/internal.ts": "export const secret = 1;",
    "features/library/index.ts": "export { secret } from './internal';",
    "features/compose/bad.ts": "import { secret } from '@/features/library/internal'; export const v = secret;",
    "cycle-a.ts": "import { b } from './cycle-b'; export const a = () => b();",
    "cycle-b.ts": "import { c } from './cycle-c'; export const b = () => c();",
    "cycle-c.ts": "import { a } from './cycle-a'; export const c = () => a();",
    "type-a.ts": "import type { TB } from './type-b'; export type TA = { b?: TB };",
    "type-b.ts": "import type { TA } from './type-a'; export type TB = { a?: TA };",
    "api/bad-ipc.ts": [
      "declare function invoke(cmd: string): Promise<void>;",
      'export const run = () => invoke("nonexistent_command_xyz");',
    ].join("\n"),
  });

  const fakeLibRs = path.join(dir, "lib.rs");
  fs.writeFileSync(fakeLibRs, "tauri::generate_handler![commands::score::create_score,];", "utf8");
  const badScoreCargo = path.join(dir, "crates", "score", "Cargo.toml");
  fs.mkdirSync(path.dirname(badScoreCargo), { recursive: true });
  fs.writeFileSync(
    badScoreCargo,
    '[package]\nname = "stringnote-score"\n[dependencies]\nstringnote-audio = { path = "../audio" }\n',
    "utf8",
  );

  try {
    const report = analyzeArchitecture({
      repoRoot: dir,
      srcRoot,
      rustLibRs: fakeLibRs,
      checkRustCrates: true,
      checkIpcHandlers: true,
      checkRustComplexity: false,
      knownTypeCycles: [],
    });

    const byRule = (rule) => report.violations.filter((v) => v.rule === rule);

    const svcViolations = byRule("service-no-ui-runtime");
    assert.equal(svcViolations.length, 3);
    assert.deepEqual(svcViolations[0].chain, ["services/bad-service.ts", "react"]);
    assert.equal(svcViolations[0].line, 1);
    assert.deepEqual(svcViolations[1].chain, ["services/bad-service.ts", "@tauri-apps/api/core"]);
    assert.equal(svcViolations[1].line, 2);
    assert.deepEqual(svcViolations[2].chain, ["services/bad-service.ts", "components/some-widget.tsx"]);
    assert.equal(svcViolations[2].line, 3);

    const apiViolations = byRule("api-no-upward-import");
    assert.equal(apiViolations.length, 1);
    assert.equal(apiViolations[0].file, "api/bad-api.ts");
    assert.equal(apiViolations[0].line, 1);
    assert.deepEqual(apiViolations[0].chain, ["api/bad-api.ts", "services/score-session.ts"]);

    assert.equal(byRule("component-no-direct-session-write").length, 2);

    const clockViolations = byRule("app-no-playback-clock");
    assert.equal(clockViolations.length, 1);
    assert.deepEqual(clockViolations[0].chain, ["app.tsx", "session.ts#usePlaybackClock"]);

    const deepViolations = byRule("no-cross-feature-deep-import");
    assert.equal(deepViolations.length, 1);
    assert.deepEqual(deepViolations[0].chain, [
      "features/compose/bad.ts",
      "features/library/internal.ts",
    ]);

    const cycleViolations = byRule("no-runtime-cycles");
    assert.equal(cycleViolations.length, 1);
    assert.deepEqual(cycleViolations[0].chain, [
      "cycle-a.ts",
      "cycle-b.ts",
      "cycle-c.ts",
      "cycle-a.ts",
    ]);
    assert.match(
      formatViolations(cycleViolations),
      /\[chain: cycle-a\.ts -> cycle-b\.ts -> cycle-c\.ts -> cycle-a\.ts\]/,
    );

    const typeCycleViolations = byRule("no-new-type-cycles");
    assert.equal(typeCycleViolations.length, 1);
    assert.deepEqual(typeCycleViolations[0].chain, ["type-a.ts", "type-b.ts", "type-a.ts"]);

    const ipcViolations = byRule("ipc-command-registered");
    assert.equal(ipcViolations.length, 1);
    assert.equal(ipcViolations[0].file, "api/bad-ipc.ts");
    assert.equal(ipcViolations[0].line, 2);
    assert.deepEqual(ipcViolations[0].chain, ["api/bad-ipc.ts", "invoke:nonexistent_command_xyz"]);

    const crateViolations = byRule("rust-crate-direction");
    assert.equal(crateViolations.length, 1);
    assert.deepEqual(crateViolations[0].chain, ["crates/score/Cargo.toml", "stringnote-audio"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("legal transitional facades, declarative material/type files, generated code, and test files are not misclassified or flagged", () => {
  const dataEntries = Array.from(
    { length: 560 },
    (_, i) => `  { id: "lick-${i}", name: "Lick ${i}", bars: 2 },`,
  ).join("\n");
  const typeFields = Array.from({ length: 540 }, (_, i) => `  field_${i}: string;`).join("\n");
  const testComponentBody = [
    ...Array.from({ length: 10 }, (_, i) => `  useEffect(() => { void ${i}; }, []);`),
    makeLines(320, "  const tmp = 1;"),
    "  return <div>{tmp}</div>;",
  ].join("\n");

  const { dir, srcRoot } = makeTempWorkspace({
    "features/demo/internal.ts": "export function usePartA() { return { a: 1 }; } export function usePartB() { return { b: 2 }; }",
    "features/demo/index.ts": "export { usePartA, usePartB } from './internal';",
    "hooks/use-legacy-demo.ts": [
      'import { usePartA, usePartB } from "@/features/demo";',
      "export interface LegacyDemoOptions {",
      ...Array.from({ length: 40 }, (_, i) => `  opt${i}?: number;`),
      "}",
      "export function useLegacyDemo(_opts: LegacyDemoOptions) {",
      "  const partA = usePartA();",
      "  const partB = usePartB();",
      "  return { ...partA, ...partB };",
      "}",
    ].join("\n"),
    "catalog/lick-materials.ts": [
      "export interface LickItem { id: string; name: string; bars: number; }",
      "export function makeLick(id: string, name: string): LickItem { return { id, name, bars: 2 }; }",
      "export const LICK_MATERIALS: LickItem[] = [",
      dataEntries,
      "];",
    ].join("\n"),
    "api/huge-contract-types.ts": `export interface HugeContract {\n${typeFields}\n}\n`,
    "generated/auto-bridge.ts": `export function generatedFn() {\n  let sum = 0;\n${makeLines(520)}\n  return sum;\n}\n`,
    "gen/tauri-generated.ts": `export function skippedGenFn() {\n  let sum = 0;\n${makeLines(520)}\n  return sum;\n}\n`,
    "auto-emitted.ts": `// @generated by codegen tool\nexport function emittedFn() {\n  let sum = 0;\n${makeLines(520)}\n  return sum;\n}\n`,
    "components/widget.test.tsx": `declare function useEffect(fn: () => void, deps: unknown[]): void;\nexport function BigTestFixture() {\n${testComponentBody}\n}\n`,
  });

  try {
    const report = analyzeArchitecture({
      srcRoot,
      checkRustCrates: false,
      checkIpcHandlers: false,
      complexityBaseline: { schemaVersion: 1, thresholds: COMPLEXITY_THRESHOLDS, ts: {}, rust: {} },
    });

    assert.equal(report.violations.length, 0, JSON.stringify(report.violations, null, 2));
    assert.equal(
      report.complexity.warnings.length,
      0,
      formatComplexityWarnings(report.complexity.warnings),
    );

    const byFile = new Map(report.complexity.tsFiles.map((f) => [f.file, f]));
    assert.equal(byFile.get("features/demo/index.ts")?.classification, "facade");
    assert.equal(byFile.get("hooks/use-legacy-demo.ts")?.classification, "facade");
    assert.equal(byFile.get("hooks/use-legacy-demo.ts")?.components.length, 0);

    assert.equal(byFile.get("catalog/lick-materials.ts")?.classification, "declarative-data");
    assert.equal(byFile.get("catalog/lick-materials.ts")?.components.length, 0);

    assert.equal(byFile.get("api/huge-contract-types.ts")?.classification, "declarative-data");
    assert.equal(byFile.get("generated/auto-bridge.ts")?.classification, "generated");
    assert.equal(byFile.get("gen/tauri-generated.ts"), undefined);
    assert.equal(byFile.get("auto-emitted.ts")?.classification, "generated");
    assert.equal(byFile.get("components/widget.test.tsx")?.classification, "test");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("complexity baseline warns only on new crossings or worsened entries and prevents per-symbol masking", () => {
  const effectCalls = (n) =>
    Array.from({ length: n }, (_, i) => `  useEffect(() => { void ${i}; }, []);`).join("\n");

  const { dir, srcRoot } = makeTempWorkspace({
    // Unchanged & improved baseline entries
    "components/stable-panel.tsx": [
      "declare function useEffect(fn: () => void, deps: unknown[]): void;",
      "declare function memo<T>(c: T): T;",
      "export const StablePanel = memo(function StablePanel() {",
      effectCalls(9),
      makeLines(310, "  const n = 1;"),
      "  return <div>{n}</div>;",
      "});",
    ].join("\n"),
    // Worsened component (+lines & +effects) and worsened file
    "components/worsened-panel.tsx": [
      "declare function useEffect(fn: () => void, deps: unknown[]): void;",
      "export function WorsenedPanel() {",
      effectCalls(11),
      makeLines(500, "  const k = 1;"),
      "  return <div>{k}</div>;",
      "}",
    ].join("\n"),
    // Existing baseline function (140 lines) PLUS brand-new unrecorded function (95 lines)
    // to prove the larger baseline function does not mask the new one.
    "services/mixed-helpers.ts": [
      `export function existingLongFn() {\n  let sum = 0;\n${makeLines(130)}\n  return sum;\n}`,
      `export function newUnrecordedFn() {\n  let sum = 0;\n${makeLines(90)}\n  return sum;\n}`,
    ].join("\n\n"),
    // Declarative data file (>600 lines) with an unrecorded 95-line imperative compiler function:
    // fileLines must stay exempt, while the imperative function still triggers a warning.
    "catalog/mixed-catalog.ts": [
      "export const CATALOG = [",
      Array.from({ length: 560 }, (_, i) => `  { id: ${i} },`).join("\n"),
      "];",
      `export function giantCompiler() {\n  let sum = 0;\n${makeLines(90)}\n  return sum;\n}`,
    ].join("\n"),
  });

  const baseline = {
    schemaVersion: 1,
    thresholds: COMPLEXITY_THRESHOLDS,
    ts: {
      "components/stable-panel.tsx": {
        components: { StablePanel: 340 },
        componentEffects: { StablePanel: 10 },
        reason: "A1 baseline",
      },
      "components/worsened-panel.tsx": {
        fileLines: 505,
        components: { WorsenedPanel: 505 },
        componentEffects: { WorsenedPanel: 10 },
        reason: "A2 baseline",
      },
      "services/mixed-helpers.ts": {
        functions: { existingLongFn: 140 },
        reason: "existing helper",
      },
    },
    rust: {},
  };

  try {
    const report = analyzeArchitecture({
      srcRoot,
      checkRustCrates: false,
      checkIpcHandlers: false,
      complexityBaseline: baseline,
    });

    assert.equal(report.violations.length, 0);

    // StablePanel improved (340 -> 323 lines, 10 -> 9 effects): 0 warnings, 2 improvements
    assert.equal(
      report.complexity.warnings.filter((w) => w.file === "components/stable-panel.tsx").length,
      0,
    );
    assert.ok(
      report.complexity.improvements.some(
        (imp) => imp.file === "components/stable-panel.tsx" && imp.metric === "componentLines",
      ),
    );
    assert.ok(
      report.complexity.improvements.some(
        (imp) => imp.file === "components/stable-panel.tsx" && imp.metric === "componentEffects",
      ),
    );

    // WorsenedPanel grew in fileLines, componentLines, and componentEffects
    const worsened = report.complexity.warnings.filter(
      (w) => w.file === "components/worsened-panel.tsx",
    );
    assert.deepEqual(
      worsened.map((w) => `${w.status}:${w.metric}`).sort(),
      ["worsened:componentEffects", "worsened:componentLines", "worsened:fileLines"],
    );

    // Per-symbol check catches newUnrecordedFn despite existingLongFn being larger
    const mixedWarnings = report.complexity.warnings.filter(
      (w) => w.file === "services/mixed-helpers.ts",
    );
    assert.equal(mixedWarnings.length, 1);
    assert.equal(mixedWarnings[0].status, "new");
    assert.equal(mixedWarnings[0].metric, "functionLines");
    assert.equal(mixedWarnings[0].symbol, "newUnrecordedFn");

    // Mixed declarative-data file exempts fileLines (>600) while catching giantCompiler (>80)
    const catalogWarnings = report.complexity.warnings.filter(
      (w) => w.file === "catalog/mixed-catalog.ts",
    );
    assert.equal(catalogWarnings.length, 1);
    assert.equal(catalogWarnings[0].metric, "functionLines");
    assert.equal(catalogWarnings[0].symbol, "giantCompiler");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Rust scanner accurately separates implementation from inline #[cfg(test)] despite raw strings and comments", () => {
  const sampleRust = [
    "pub fn real_impl() -> &'static str {",
    '    let fake_attr = r#"',
    "#[cfg(test)]",
    "mod not_a_real_test {",
    '    let broken = "{";',
    '"#;',
    '    let continued = "hello \\',
    ' world {";',
    "    /* nested /* { { */ comment */",
    "    let ch = '{';",
    "    let _ = (fake_attr, continued, ch);",
    '    "ok"',
    "}",
    "",
    "#[cfg(test)]",
    "#[allow(dead_code)]",
    "mod tests {",
    "    #[test]",
    "    fn handles_malformed_json() {",
    '        let broken_raw = r#"{"Title":"broken"#;',
    '        let broken_bytes = br##"{{{{""##;',
    '        let escaped = "{\\"unclosed";',
    "        // {{{ unbalanced comment brace",
    "        assert!(!broken_raw.is_empty() && !broken_bytes.is_empty() && !escaped.is_empty());",
    "    }",
    "}",
    "",
    "pub fn trailing_impl() -> usize {",
    "    42",
    "}",
    "",
    "#[cfg(test)]",
    "mod external_tests;",
  ].join("\n");

  const lfMetrics = analyzeRustFileMetrics("crates/demo/src/sample.rs", sampleRust);
  const crlfMetrics = analyzeRustFileMetrics(
    "crates/demo/src/sample.rs",
    sampleRust.replace(/\n/g, "\r\n") + "\r\n",
  );

  assert.deepEqual(crlfMetrics, lfMetrics);
  assert.equal(lfMetrics.classification, "implementation");
  assert.equal(lfMetrics.totalLines, 33);
  // Lines 15..26 (12 lines) + lines 32..33 (2 lines) = 14 inline test lines; 19 impl lines
  assert.equal(lfMetrics.inlineTestLines, 14);
  assert.equal(lfMetrics.implLines, 19);

  const standaloneTest = analyzeRustFileMetrics("crates/demo/tests/integration.rs", sampleRust);
  assert.equal(standaloneTest.classification, "test");
  assert.equal(standaloneTest.implLines, 0);

  const suffixTest = analyzeRustFileMetrics("crates/demo/src/foo_tests.rs", sampleRust);
  assert.equal(suffixTest.classification, "test");
  assert.equal(suffixTest.implLines, 0);

  // Verify Rust complexity warning uses implLines (not totalLines):
  // 200 impl lines + 400 inline test lines = 600 total lines -> 0 warnings;
  // 520 impl lines -> triggers new rustImplLines warning.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stringnote-rust-arch-"));
  try {
    const cratesDir = path.join(dir, "crates", "demo", "src");
    fs.mkdirSync(cratesDir, { recursive: true });
    fs.writeFileSync(
      path.join(cratesDir, "mostly_tests.rs"),
      [
        "pub fn ok() -> usize {",
        makeLines(195, "    let _x = 1;"),
        "    1",
        "}",
        "#[cfg(test)]",
        "mod tests {",
        makeLines(400, "    // test line {"),
        "}",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(cratesDir, "big_impl.rs"),
      ["pub fn big() -> usize {", makeLines(510, "    let _x = 1;"), "    1", "}"].join("\n"),
      "utf8",
    );

    const report = analyzeArchitecture({
      repoRoot: dir,
      srcRoot: path.join(dir, "app", "Xianpu.Tauri", "src"),
      rustScanRoots: [path.join(dir, "crates")],
      checkRustCrates: false,
      checkIpcHandlers: false,
      checkRustComplexity: true,
      complexityBaseline: { schemaVersion: 1, thresholds: COMPLEXITY_THRESHOLDS, ts: {}, rust: {} },
    });

    assert.equal(report.complexity.warnings.length, 1);
    assert.equal(report.complexity.warnings[0].status, "new");
    assert.equal(report.complexity.warnings[0].metric, "rustImplLines");
    assert.equal(report.complexity.warnings[0].file, "crates/demo/src/big_impl.rs");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
