#!/usr/bin/env node
/**
 * P2-2 Automated Architecture & Dependency-Direction Gate (zero extra dependencies).
 *
 * Uses the repository's existing TypeScript Compiler API (`typescript` AST) to:
 * 1. Enforce strict layer boundaries while distinguishing type-only vs runtime imports:
 *    - `src/services/**` stays free of React, Tauri WebView, components, hooks, and features.
 *    - `src/components/**` does not directly runtime-import writable score session/edit stores.
 *    - `src/app.tsx` does not subscribe directly to `usePlaybackClock`.
 *    - Cross-feature imports must go through `src/features/<domain>/index.ts` barrels.
 * 2. Enforce zero runtime circular dependencies across `src/**` (Tarjan SCC), while tracking
 *    type-only cycles separately against an explicit baseline so zero false positives occur
 *    and newly introduced cycles are blocked.
 * 3. Verify every frontend `invoke("<cmd>")` literal & `ScoreCommands` key exists in Rust's
 *    `tauri::generate_handler![...]` registration list, locating exact file/line/command.
 * 4. Verify Rust workspace crate dependency direction (`score` / `audio` / `library`).
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

const requireFromApp = createRequire(
  path.join(DEFAULT_REPO_ROOT, "app", "Xianpu.Tauri", "package.json"),
);
const ts = requireFromApp("typescript");

export const KNOWN_TYPE_ONLY_CYCLES = [
  "harmony.ts <-> score.ts",
  "theory-drill.ts <-> theory-licks.ts",
];

const SERVICE_FORBIDDEN_EXTERNALS = /^(react|react-dom|@tauri-apps)(\/|$)/;
const SERVICE_FORBIDDEN_INTERNAL_DIRS = /^(components|hooks|features)\//;
const COMPONENT_FORBIDDEN_SESSION_WRITERS = new Set([
  "services/score-session.ts",
  "services/score-edits.ts",
  "services/score-activation.ts",
  "hooks/use-score-session.ts",
]);

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function walkTsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

function resolveModule(srcRoot, fromFile, specifier) {
  let base;
  if (specifier.startsWith("@/")) {
    base = path.join(srcRoot, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return { kind: "external", target: specifier };
  }
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const rel = toPosix(path.relative(srcRoot, candidate));
      if (!rel.startsWith("..")) {
        return { kind: "internal", target: rel };
      }
      return { kind: "outside", target: rel };
    }
  }
  return { kind: "unresolved", target: specifier };
}

function getLine(sourceFile, pos) {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function extractFileFacts(srcRoot, filePath) {
  const rel = toPosix(path.relative(srcRoot, filePath));
  const content = fs.readFileSync(filePath, "utf8");
  const scriptKind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);

  const imports = [];
  const invokedCommands = [];
  const scoreCommandKeys = [];

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      const clause = node.importClause;
      let typeOnly = false;
      const named = [];
      if (clause) {
        if (clause.isTypeOnly) {
          typeOnly = true;
        } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            named.push({ name: (el.propertyName ?? el.name).text, typeOnly: el.isTypeOnly });
          }
          if (!clause.name && named.length > 0 && named.every((el) => el.typeOnly)) {
            typeOnly = true;
          }
        }
      }
      imports.push({
        specifier,
        typeOnly,
        named,
        line: getLine(sf, node.getStart(sf)),
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const specifier = node.moduleSpecifier.text;
      let typeOnly = Boolean(node.isTypeOnly);
      if (!typeOnly && node.exportClause && ts.isNamedExports(node.exportClause)) {
        const elems = node.exportClause.elements;
        if (elems.length > 0 && elems.every((el) => el.isTypeOnly)) {
          typeOnly = true;
        }
      }
      imports.push({
        specifier,
        typeOnly,
        named: [],
        line: getLine(sf, node.getStart(sf)),
      });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push({
        specifier: node.arguments[0].text,
        typeOnly: false,
        named: [],
        dynamic: true,
        line: getLine(sf, node.getStart(sf)),
      });
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "invoke" &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const command = node.arguments[0].text;
      if (!command.startsWith("plugin:")) {
        invokedCommands.push({ command, line: getLine(sf, node.getStart(sf)) });
      }
    } else if (
      rel === "api/score-types.ts" &&
      ts.isTypeAliasDeclaration(node) &&
      node.name.text === "ScoreCommands" &&
      ts.isTypeLiteralNode(node.type)
    ) {
      for (const member of node.type.members) {
        if (ts.isPropertySignature(member) && member.name) {
          const name = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
            ? member.name.text
            : null;
          if (name) {
            scoreCommandKeys.push({ command: name, line: getLine(sf, member.getStart(sf)) });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { rel, imports, invokedCommands, scoreCommandKeys };
}

function findStronglyConnectedCycles(adjacency) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(node) {
    indices.set(node, index);
    lowlink.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);

    for (const next of adjacency.get(node) ?? []) {
      if (!indices.has(next)) {
        strongConnect(next);
        lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(next)));
      } else if (onStack.has(next)) {
        lowlink.set(node, Math.min(lowlink.get(node), indices.get(next)));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1) {
        cycles.push(component.sort().join(" <-> "));
      }
    }
  }

  for (const node of adjacency.keys()) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cycles.sort();
}

export function extractRustHandlers(libRsPath) {
  const text = fs.readFileSync(libRsPath, "utf8");
  const marker = "tauri::generate_handler![";
  const start = text.indexOf(marker);
  if (start === -1) {
    throw new Error(`Could not locate ${marker} in ${libRsPath}`);
  }
  let depth = 1;
  let cursor = start + marker.length;
  while (cursor < text.length && depth > 0) {
    const ch = text[cursor];
    if (ch === "[") depth += 1;
    else if (ch === "]") depth -= 1;
    cursor += 1;
  }
  if (depth !== 0) {
    throw new Error(`Unclosed tauri::generate_handler![] block in ${libRsPath}`);
  }
  const body = text.slice(start + marker.length, cursor - 1);
  const handlers = new Set();
  for (const line of body.split(/\r?\n/)) {
    const cleaned = line.replace(/\/\/.*$/, "").trim();
    if (!cleaned || cleaned.startsWith("#[")) continue;
    const item = cleaned.replace(/,+$/, "").trim();
    if (!item) continue;
    const name = item.split("::").pop();
    if (name && /^[a-z0-9_]+$/.test(name)) {
      handlers.add(name);
    }
  }
  return handlers;
}

function parseCargoDependencies(cargoTomlPath) {
  const text = fs.readFileSync(cargoTomlPath, "utf8");
  const deps = [];
  let inDeps = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const section = line.match(/^\[(.+)\]$/);
    if (section) {
      const header = section[1].trim();
      inDeps =
        header === "dependencies" ||
        header.endsWith(".dependencies") ||
        header === "build-dependencies";
      continue;
    }
    if (!inDeps) continue;
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=/);
    if (kv) deps.push(kv[1]);
  }
  return deps;
}

export function analyzeArchitecture({
  repoRoot = DEFAULT_REPO_ROOT,
  srcRoot = path.join(repoRoot, "app", "Xianpu.Tauri", "src"),
  rustLibRs = path.join(repoRoot, "app", "Xianpu.Tauri", "src-tauri", "src", "lib.rs"),
  checkRustCrates = true,
  checkIpcHandlers = true,
  knownTypeCycles = KNOWN_TYPE_ONLY_CYCLES,
} = {}) {
  const files = walkTsFiles(srcRoot);
  const relFiles = files.map((f) => toPosix(path.relative(srcRoot, f)));
  const runtimeAdj = new Map(relFiles.map((f) => [f, new Set()]));
  const allAdj = new Map(relFiles.map((f) => [f, new Set()]));
  const violations = [];

  const rustHandlers = checkIpcHandlers && fs.existsSync(rustLibRs)
    ? extractRustHandlers(rustLibRs)
    : null;

  let checkedInvokeCalls = 0;

  for (const filePath of files) {
    const facts = extractFileFacts(srcRoot, filePath);
    const { rel, imports, invokedCommands, scoreCommandKeys } = facts;

    for (const imp of imports) {
      const resolved = resolveModule(srcRoot, filePath, imp.specifier);

      if (resolved.kind === "external") {
        if (rel.startsWith("services/") && SERVICE_FORBIDDEN_EXTERNALS.test(resolved.target)) {
          violations.push({
            rule: "service-no-ui-runtime",
            file: rel,
            line: imp.line,
            detail: `Service module imports forbidden external '${resolved.target}'`,
          });
        }
        if (rel.startsWith("components/") && !imp.typeOnly && resolved.target === "zustand") {
          violations.push({
            rule: "component-no-direct-session-write",
            file: rel,
            line: imp.line,
            detail: "Component imports 'zustand' directly; state mutations belong in services/hooks",
          });
        }
        continue;
      }

      if (resolved.kind !== "internal") continue;

      allAdj.get(rel)?.add(resolved.target);
      if (!imp.typeOnly) {
        runtimeAdj.get(rel)?.add(resolved.target);
      }

      if (rel.startsWith("services/") && SERVICE_FORBIDDEN_INTERNAL_DIRS.test(resolved.target)) {
        violations.push({
          rule: "service-no-ui-runtime",
          file: rel,
          line: imp.line,
          detail: `Service module imports UI/domain layer '${resolved.target}'`,
        });
      }

      if (
        rel.startsWith("components/") &&
        !imp.typeOnly &&
        COMPONENT_FORBIDDEN_SESSION_WRITERS.has(resolved.target)
      ) {
        violations.push({
          rule: "component-no-direct-session-write",
          file: rel,
          line: imp.line,
          detail: `Component runtime-imports writable session/edit module '${resolved.target}'`,
        });
      }

      if (rel === "app.tsx" && resolved.target === "session.ts" && !imp.typeOnly) {
        const pullsClock = imp.named.some((n) => n.name === "usePlaybackClock" && !n.typeOnly);
        if (pullsClock) {
          violations.push({
            rule: "app-no-playback-clock",
            file: rel,
            line: imp.line,
            detail: "Root App shell must not subscribe directly to usePlaybackClock",
          });
        }
      }

      if (resolved.target.startsWith("features/") && !resolved.target.endsWith("/index.ts")) {
        const targetFeature = resolved.target.split("/")[1];
        const sourceFeature = rel.startsWith("features/") ? rel.split("/")[1] : null;
        if (sourceFeature !== targetFeature) {
          violations.push({
            rule: "no-cross-feature-deep-import",
            file: rel,
            line: imp.line,
            detail: `Cross-feature deep import '${resolved.target}' (import '@/features/${targetFeature}' instead)`,
          });
        }
      }
    }

    if (rustHandlers) {
      for (const call of [...invokedCommands, ...scoreCommandKeys]) {
        checkedInvokeCalls += 1;
        if (!rustHandlers.has(call.command)) {
          violations.push({
            rule: "ipc-command-registered",
            file: rel,
            line: call.line,
            detail: `Frontend IPC command '${call.command}' is not registered in src-tauri/src/lib.rs`,
          });
        }
      }
    }
  }

  const runtimeCycles = findStronglyConnectedCycles(runtimeAdj);
  for (const cycle of runtimeCycles) {
    violations.push({
      rule: "no-runtime-cycles",
      file: cycle.split(" <-> ")[0],
      line: 1,
      detail: `Runtime circular dependency: ${cycle}`,
    });
  }

  const allCycles = findStronglyConnectedCycles(allAdj);
  const runtimeCycleSet = new Set(runtimeCycles);
  const typeOnlyCycles = allCycles.filter((c) => !runtimeCycleSet.has(c));
  const baselineSet = new Set(knownTypeCycles);
  for (const cycle of typeOnlyCycles) {
    if (!baselineSet.has(cycle)) {
      violations.push({
        rule: "no-new-type-cycles",
        file: cycle.split(" <-> ")[0],
        line: 1,
        detail: `New unrecorded type-only cycle: ${cycle}`,
      });
    }
  }

  if (checkRustCrates) {
    const crateRules = [
      {
        manifest: path.join(repoRoot, "crates", "score", "Cargo.toml"),
        forbidden: ["stringnote-library", "stringnote-audio", "tauri"],
      },
      {
        manifest: path.join(repoRoot, "crates", "audio", "Cargo.toml"),
        forbidden: ["stringnote-library", "tauri"],
      },
      {
        manifest: path.join(repoRoot, "crates", "library", "Cargo.toml"),
        forbidden: ["stringnote-audio", "tauri"],
      },
    ];
    for (const rule of crateRules) {
      if (!fs.existsSync(rule.manifest)) continue;
      const deps = parseCargoDependencies(rule.manifest);
      const relManifest = toPosix(path.relative(repoRoot, rule.manifest));
      for (const dep of deps) {
        if (rule.forbidden.includes(dep)) {
          violations.push({
            rule: "rust-crate-direction",
            file: relManifest,
            line: 1,
            detail: `Forbidden crate dependency '${dep}' in ${relManifest}`,
          });
        }
      }
    }
  }

  return {
    totalFiles: files.length,
    checkedInvokeCalls,
    rustHandlerCount: rustHandlers ? rustHandlers.size : 0,
    runtimeCycles,
    typeOnlyCycles,
    violations,
  };
}

export function formatViolations(violations) {
  return violations
    .map((v) => `  [${v.rule}] ${v.file}:${v.line} - ${v.detail}`)
    .join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const report = analyzeArchitecture();
  if (report.violations.length > 0) {
    console.error("ARCHITECTURE_CHECK_FAILED:");
    console.error(formatViolations(report.violations));
    process.exit(1);
  }
  console.log(
    `ARCHITECTURE_CHECK_PASS (${report.totalFiles} TS/TSX files, ${report.checkedInvokeCalls} IPC refs -> ${report.rustHandlerCount} Rust handlers, 0 runtime cycles, ${report.typeOnlyCycles.length} baseline type-only cycles)`,
  );
}
