#!/usr/bin/env node
/**
 * P2-2 & A9 Automated Architecture, Dependency-Direction & Complexity Gate (zero extra dependencies).
 *
 * Uses the repository's existing TypeScript Compiler API (`typescript` AST) plus a
 * comment/string-aware Rust scanner to:
 * 1. Enforce strict layer boundaries while distinguishing type-only vs runtime imports:
 *    - `src/services/**` stays free of React, Tauri WebView, components, hooks, and features.
 *    - `src/api/**` stays free of upward imports into components, hooks, features, or services.
 *    - `src/components/**` does not directly runtime-import writable score session/edit stores.
 *    - `src/app.tsx` does not subscribe directly to `usePlaybackClock`.
 *    - Cross-feature imports must go through `src/features/<domain>/index.ts` barrels.
 * 2. Enforce zero runtime circular dependencies across `src/**` (Tarjan SCC with concrete
 *    directed cycle chains), while tracking type-only cycles separately against an explicit
 *    baseline so zero false positives occur and newly introduced cycles are blocked.
 * 3. Verify every frontend `invoke("<cmd>")` literal & `ScoreCommands` key exists in Rust's
 *    `tauri::generate_handler![...]` registration list, locating exact file/line/command.
 * 4. Verify Rust workspace crate dependency direction (`score` / `audio` / `library`).
 * 5. Track A9 complexity early warnings deterministically across TS/TSX & Rust:
 *    - Classifies files into `implementation`, `declarative-data`, `facade`, `test`, `generated`
 *      so legal transitional facades, catalog/material definitions, generated code, and test
 *      files are never misclassified as business components.
 *    - Separates Rust implementation lines from inline `#[cfg(test)]` blocks.
 *    - Records file lines, React component spans, longest non-component functions, component
 *      `useEffect`/`useLayoutEffect` counts, and cross-domain imports.
 *    - Compares against `scripts/architecture-complexity-baseline.json` and reports ONLY new
 *      threshold crossings or worsened baseline entries (advisory by default; `--strict-complexity`
 *      escalates to exit code 1).
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");
export const DEFAULT_COMPLEXITY_BASELINE_PATH = path.join(
  __dirname,
  "architecture-complexity-baseline.json",
);

const requireFromApp = createRequire(
  path.join(DEFAULT_REPO_ROOT, "app", "Xianpu.Tauri", "package.json"),
);
const ts = requireFromApp("typescript");

export const KNOWN_TYPE_ONLY_CYCLES = [
  "harmony.ts <-> score.ts",
];

export const COMPLEXITY_THRESHOLDS = Object.freeze({
  maxFileLines: 500,
  maxComponentLines: 300,
  maxFunctionLines: 80,
  maxComponentEffects: 8,
  maxRustImplLines: 500,
});

const SERVICE_FORBIDDEN_EXTERNALS = /^(react|react-dom|@tauri-apps)(\/|$)/;
const SERVICE_FORBIDDEN_INTERNAL_DIRS = /^(components|hooks|features)\//;
const API_FORBIDDEN_INTERNAL_DIRS = /^(components|hooks|features|services)\//;
const COMPONENT_FORBIDDEN_SESSION_WRITERS = new Set([
  "services/score-session.ts",
  "services/score-edits.ts",
  "services/score-activation.ts",
  "hooks/use-score-session.ts",
]);

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function countNormalizedLines(text) {
  if (!text) return 0;
  return text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length;
}

function walkFiles(dir, extRe, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", "target", "gen"].includes(entry.name)) continue;
      walkFiles(full, extRe, out);
    } else if (extRe.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

function walkTsFiles(dir) {
  return walkFiles(dir, /\.(ts|tsx)$/);
}

function walkRustFiles(dir) {
  return walkFiles(dir, /\.rs$/);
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

function nodeContainsJsx(node) {
  let found = false;
  function visit(child) {
    if (found) return;
    if (
      ts.isJsxElement(child) ||
      ts.isJsxSelfClosingElement(child) ||
      ts.isJsxFragment(child)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(child, visit);
  }
  visit(node);
  return found;
}

function nodeHasControlFlow(node) {
  let found = false;
  function visit(child) {
    if (found) return;
    if (
      ts.isIfStatement(child) ||
      ts.isForStatement(child) ||
      ts.isForInStatement(child) ||
      ts.isForOfStatement(child) ||
      ts.isWhileStatement(child) ||
      ts.isDoStatement(child) ||
      ts.isSwitchStatement(child) ||
      ts.isTryStatement(child)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(child, visit);
  }
  visit(node);
  return found;
}

function countTopLevelEffects(fnNode) {
  let count = 0;
  function visit(child) {
    if (
      child !== fnNode &&
      (ts.isFunctionDeclaration(child) ||
        ts.isFunctionExpression(child) ||
        ts.isArrowFunction(child))
    ) {
      return;
    }
    if (ts.isCallExpression(child)) {
      const expr = child.expression;
      const callee = ts.isIdentifier(expr)
        ? expr.text
        : ts.isPropertyAccessExpression(expr)
          ? expr.name.text
          : "";
      if (callee === "useEffect" || callee === "useLayoutEffect") {
        count += 1;
      }
    }
    ts.forEachChild(child, visit);
  }
  if (fnNode.body) {
    ts.forEachChild(fnNode.body, visit);
  }
  return count;
}

function unwrapReactHocFunction(expr) {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  if (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) {
    return current;
  }
  if (ts.isCallExpression(current) && current.arguments.length >= 1) {
    const callee = ts.isIdentifier(current.expression)
      ? current.expression.text
      : ts.isPropertyAccessExpression(current.expression)
        ? current.expression.name.text
        : "";
    if (callee === "memo" || callee === "forwardRef") {
      return unwrapReactHocFunction(current.arguments[0]);
    }
  }
  return null;
}

function classifyTsFile({
  rel,
  content,
  lines,
  components,
  totalEffects,
  exportFromCount,
  nonTypeStmtCount,
  typeDeclLines,
  dataDeclLines,
  execDeclLines,
  importsFromFeatures,
  hasControlFlow,
}) {
  if (
    /(^|\/)(gen|generated|dist)\//.test(rel) ||
    rel.endsWith(".d.ts") ||
    /^[^\n]*(?:@generated\b|auto-generated)/i.test(content.slice(0, 400))
  ) {
    return "generated";
  }
  if (/(^|\/)(tests|__tests__)\//.test(rel) || /\.(test|spec)\.(ts|tsx)$/.test(rel)) {
    return "test";
  }
  if (nonTypeStmtCount > 0 && exportFromCount === nonTypeStmtCount) {
    return "facade";
  }
  if (
    components.length === 0 &&
    totalEffects === 0 &&
    !hasControlFlow &&
    importsFromFeatures &&
    lines <= 250
  ) {
    return "facade";
  }
  const stmtLines = typeDeclLines + dataDeclLines + execDeclLines;
  const declRatio = stmtLines > 0 ? (typeDeclLines + dataDeclLines) / stmtLines : 0;
  if (components.length === 0 && totalEffects === 0 && stmtLines > 0 && declRatio >= 0.65) {
    return "declarative-data";
  }
  return "implementation";
}

function extractFileFacts(srcRoot, filePath) {
  const rel = toPosix(path.relative(srcRoot, filePath));
  const content = fs.readFileSync(filePath, "utf8");
  const lines = countNormalizedLines(content);
  const scriptKind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);

  const imports = [];
  const invokedCommands = [];
  const scoreCommandKeys = [];

  function visitAll(node) {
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
    ts.forEachChild(node, visitAll);
  }

  visitAll(sf);

  // Extract top-level complexity facts for A9
  const components = [];
  const functions = [];
  let typeDeclLines = 0;
  let dataDeclLines = 0;
  let execDeclLines = 0;
  let exportFromCount = 0;
  let nonTypeStmtCount = 0;
  let totalEffects = 0;
  let hasControlFlow = false;

  const isTsx = filePath.endsWith(".tsx");
  const inspected = new Map();
  const inspectCallable = (name, fnNode, spanNode) => {
    inspected.set(fnNode, name);
    const startLine = getLine(sf, spanNode.getStart(sf));
    const endLine = getLine(sf, spanNode.getEnd());
    const span = endLine - startLine + 1;
    const effects = countTopLevelEffects(fnNode);
    totalEffects += effects;
    if (nodeHasControlFlow(fnNode)) hasControlFlow = true;
    const isComponent = isTsx && /^[A-Z]/.test(name) && nodeContainsJsx(fnNode);
    if (isComponent) {
      components.push({ name, line: startLine, lines: span, effects });
    } else {
      functions.push({ name, line: startLine, lines: span, effects });
    }
  };

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) continue;
    const startLine = getLine(sf, stmt.getStart(sf));
    const endLine = getLine(sf, stmt.getEnd());
    const span = endLine - startLine + 1;

    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      typeDeclLines += span;
      continue;
    }
    if (ts.isExportDeclaration(stmt)) {
      const isTypeOnlyExport =
        Boolean(stmt.isTypeOnly) ||
        (stmt.exportClause &&
          ts.isNamedExports(stmt.exportClause) &&
          stmt.exportClause.elements.length > 0 &&
          stmt.exportClause.elements.every((el) => el.isTypeOnly));
      if (isTypeOnlyExport) {
        typeDeclLines += span;
      } else if (stmt.moduleSpecifier) {
        nonTypeStmtCount += 1;
        exportFromCount += 1;
        execDeclLines += span;
      } else {
        nonTypeStmtCount += 1;
        execDeclLines += span;
      }
      continue;
    }

    nonTypeStmtCount += 1;
    if (ts.isFunctionDeclaration(stmt) && stmt.body) {
      const name = stmt.name?.text ?? "default";
      execDeclLines += span;
      inspectCallable(name, stmt, stmt);
    } else if (ts.isVariableStatement(stmt)) {
      let anyCallable = false;
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
        const fnNode = unwrapReactHocFunction(decl.initializer);
        if (fnNode) {
          anyCallable = true;
          inspectCallable(decl.name.text, fnNode, decl);
        }
      }
      if (anyCallable) {
        execDeclLines += span;
      } else {
        dataDeclLines += span;
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      execDeclLines += span;
      if (nodeHasControlFlow(stmt)) hasControlFlow = true;
    } else {
      execDeclLines += span;
      if (nodeHasControlFlow(stmt)) hasControlFlow = true;
    }
  }

  // Qualify callbacks by lexical owner so unrelated functions never share a baseline.
  const occurrences = new Map();
  function walk(node, owner) {
    let scope = inspected.get(node) ?? owner;
    if (ts.isClassDeclaration(node)) scope = node.name?.text ?? "class";
    if (ts.isFunctionLike(node) && node.body && !inspected.has(node)) {
      const parent = node.parent;
      const label = node.name?.getText(sf) ?? parent.name?.getText(sf)
        ?? (ts.isCallExpression(parent) ? parent.expression.getText(sf).split(".").at(-1) : "callback");
      const key = owner ? `${owner}.${label}` : label;
      const count = (occurrences.get(key) ?? 0) + 1;
      occurrences.set(key, count);
      scope = count === 1 ? key : `${key}#${count}`;
      functions.push({
        name: scope, line: getLine(sf, node.getStart(sf)),
        lines: getLine(sf, node.getEnd()) - getLine(sf, node.getStart(sf)) + 1,
        effects: countTopLevelEffects(node),
      });
    }
    ts.forEachChild(node, child => walk(child, scope));
  }
  walk(sf, "");

  const importsFromFeatures = imports.some(
    (imp) => !imp.typeOnly && /^(@\/|\.\.?\/).*features\//.test(imp.specifier),
  );
  const classification = classifyTsFile({
    rel,
    content,
    lines,
    components,
    totalEffects,
    exportFromCount,
    nonTypeStmtCount,
    typeDeclLines,
    dataDeclLines,
    execDeclLines,
    importsFromFeatures,
    hasControlFlow,
  });

  const maxComponent = components.reduce(
    (best, item) => (!best || item.lines > best.lines ? { name: item.name, line: item.line, lines: item.lines } : best),
    null,
  );
  const maxFunction = functions.reduce(
    (best, item) => (!best || item.lines > best.lines ? { name: item.name, line: item.line, lines: item.lines } : best),
    null,
  );
  const maxComponentEffects = components.reduce(
    (best, item) =>
      item.effects > 0 && (!best || item.effects > best.effects)
        ? { name: item.name, line: item.line, effects: item.effects }
        : best,
    null,
  );

  return {
    rel,
    lines,
    classification,
    components,
    functions,
    maxComponent,
    maxFunction,
    maxComponentEffects,
    imports,
    invokedCommands,
    scoreCommandKeys,
  };
}

/**
 * State-aware Rust scanner that separates implementation lines from inline `#[cfg(test)]`
 * blocks without being fooled by braces inside comments, string literals, or raw strings
 * (e.g. malformed JSON test payloads like `r#"{"Title":"broken"#`).
 */
export function analyzeRustFileMetrics(rel, rawText) {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const totalLines = normalized.length === 0 ? 0 : normalized.split("\n").length;
  if (/(^|\/)(gen|target)\//.test(rel)) {
    return { file: rel, classification: "generated", totalLines, implLines: 0, inlineTestLines: 0 };
  }
  if (/(^|\/)tests\//.test(rel) || /_tests\.rs$/.test(rel) || /(^|\/)tests\.rs$/.test(rel)) {
    return { file: rel, classification: "test", totalLines, implLines: 0, inlineTestLines: totalLines };
  }

  if (!normalized.includes("#[cfg(test)]")) {
    return {
      file: rel,
      classification: "implementation",
      totalLines,
      implLines: totalLines,
      inlineTestLines: 0,
    };
  }

  // Lex Rust source into code-only line tokens tracking `{` / `}` depth while skipping
  // line comments, nested block comments, normal/byte strings, raw/byte-raw strings, and char literals.
  const len = normalized.length;
  let lineNo = 1;
  let idx = 0;
  let blockCommentDepth = 0;
  let inLineComment = false;
  let inString = false;
  let rawHashes = -1; // >= 0 when inside r#"..."#

  const lineOpenDelta = new Int32Array(totalLines + 2);
  const lineHasOpenBrace = new Uint8Array(totalLines + 2);
  const lineEndsStatement = new Uint8Array(totalLines + 2);
  const lineStartsInCode = new Uint8Array(totalLines + 2);
  lineStartsInCode[1] = 1;

  while (idx < len) {
    const ch = normalized[idx];
    const next = idx + 1 < len ? normalized[idx + 1] : "";

    if (ch === "\n") {
      inLineComment = false;
      lineNo += 1;
      if (blockCommentDepth === 0 && rawHashes < 0 && !inString) {
        lineStartsInCode[lineNo] = 1;
      }
      idx += 1;
      continue;
    }

    if (inLineComment) {
      idx += 1;
      continue;
    }

    if (blockCommentDepth > 0) {
      if (ch === "/" && next === "*") {
        blockCommentDepth += 1;
        idx += 2;
      } else if (ch === "*" && next === "/") {
        blockCommentDepth -= 1;
        idx += 2;
      } else {
        idx += 1;
      }
      continue;
    }

    if (rawHashes >= 0) {
      if (ch === '"') {
        let hashes = 0;
        while (hashes < rawHashes && normalized[idx + 1 + hashes] === "#") {
          hashes += 1;
        }
        if (hashes === rawHashes) {
          rawHashes = -1;
          idx += 1 + hashes;
          continue;
        }
      }
      idx += 1;
      continue;
    }

    if (inString) {
      if (ch === "\\") {
        if (next === "\n") {
          lineNo += 1;
        }
        idx += 2;
      } else if (ch === '"') {
        inString = false;
        idx += 1;
      } else {
        idx += 1;
      }
      continue;
    }

    // Start of line or block comment
    if (ch === "/" && next === "/") {
      inLineComment = true;
      idx += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockCommentDepth = 1;
      idx += 2;
      continue;
    }

    // Raw string `r"..."`, `r#"..."#`, `br"..."`, `br#"..."#`
    if (
      (ch === "r" || (ch === "b" && next === "r")) &&
      (idx === 0 || !/[A-Za-z0-9_]/.test(normalized[idx - 1]))
    ) {
      let probe = ch === "b" ? idx + 2 : idx + 1;
      let hashes = 0;
      while (probe < len && normalized[probe] === "#") {
        hashes += 1;
        probe += 1;
      }
      if (probe < len && normalized[probe] === '"') {
        rawHashes = hashes;
        idx = probe + 1;
        continue;
      }
    }

    // Normal or byte string `"..."` / `b"..."`
    if (ch === '"') {
      inString = true;
      idx += 1;
      continue;
    }

    // Char literal `'{'` / `'\''` / `'\x7b'` (avoid confusing lifetimes like `'a`)
    if (ch === "'") {
      if (next === "\\") {
        const endTick = normalized.indexOf("'", idx + 2);
        if (endTick !== -1 && endTick - idx <= 10 && !normalized.slice(idx, endTick).includes("\n")) {
          idx = endTick + 1;
          continue;
        }
      } else if (idx + 2 < len && normalized[idx + 2] === "'") {
        idx += 3;
        continue;
      }
    }

    if (ch === "{") {
      lineOpenDelta[lineNo] += 1;
      lineHasOpenBrace[lineNo] = 1;
    } else if (ch === "}") {
      lineOpenDelta[lineNo] -= 1;
    } else if (ch === ";") {
      lineEndsStatement[lineNo] = 1;
    }
    idx += 1;
  }

  const linesArr = normalized.split("\n");
  const cfgTestLines = [];
  for (let i = 0; i < linesArr.length; i += 1) {
    if (lineStartsInCode[i + 1] && /^\s*#\[cfg\(\s*test\s*\)\]/.test(linesArr[i])) {
      cfgTestLines.push(i + 1);
    }
  }

  // Mark every line belonging to a #[cfg(test)] item/block (deduplicated via bitmap)
  const testLineBitmap = new Uint8Array(totalLines + 2);
  for (const startLine of cfgTestLines) {
    if (testLineBitmap[startLine]) continue;
    let depth = 0;
    let opened = false;
    let endLine = startLine;
    for (let l = startLine; l <= totalLines; l += 1) {
      endLine = l;
      if (lineHasOpenBrace[l]) opened = true;
      depth += lineOpenDelta[l];
      if (opened && depth <= 0) break;
      if (!opened && lineEndsStatement[l]) break;
    }
    for (let l = startLine; l <= endLine; l += 1) {
      testLineBitmap[l] = 1;
    }
  }

  let inlineTestLines = 0;
  for (let l = 1; l <= totalLines; l += 1) {
    if (testLineBitmap[l]) inlineTestLines += 1;
  }
  const implLines = Math.max(0, totalLines - inlineTestLines);
  return {
    file: rel,
    classification: "implementation",
    totalLines,
    implLines,
    inlineTestLines,
  };
}

function findConcreteCycleChain(component, adjacency) {
  const memberSet = new Set(component);
  const start = component[0];
  // BFS from start to find the shortest directed cycle back to start inside this SCC.
  const queue = [[start]];
  const visited = new Set();
  while (queue.length > 0) {
    const trail = queue.shift();
    const current = trail[trail.length - 1];
    const neighbors = [...(adjacency.get(current) ?? [])]
      .filter((n) => memberSet.has(n))
      .sort();
    for (const next of neighbors) {
      if (next === start && trail.length > 1) {
        return [...trail, start];
      }
      if (!visited.has(next)) {
        visited.add(next);
        queue.push([...trail, next]);
      }
    }
  }
  return [...component, start];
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

    for (const next of [...(adjacency.get(node) ?? [])].sort()) {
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
        const sorted = component.sort();
        const key = sorted.join(" <-> ");
        const chain = findConcreteCycleChain(sorted, adjacency);
        cycles.push({ key, chain });
      }
    }
  }

  for (const node of [...adjacency.keys()].sort()) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cycles.sort((a, b) => a.key.localeCompare(b.key));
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

function loadComplexityBaseline(baselinePath) {
  if (!baselinePath || !fs.existsSync(baselinePath)) return null;
  return JSON.parse(fs.readFileSync(baselinePath, "utf8"));
}

function buildBaselineSnapshot(
  tsMetrics,
  rustMetrics,
  previousBaseline = null,
  thresholds = COMPLEXITY_THRESHOLDS,
) {
  const prevTs = previousBaseline?.ts ?? {};
  const prevRust = previousBaseline?.rust ?? {};

  const tsEntries = {};
  for (const m of tsMetrics) {
    if (m.classification !== "implementation" && m.classification !== "declarative-data") {
      continue;
    }
    const entry = {};
    if (m.classification === "implementation" && m.lines > thresholds.maxFileLines) {
      entry.fileLines = m.lines;
    }
    if (m.classification === "implementation") {
      const overComponents = {};
      for (const comp of [...m.components].sort((a, b) => a.name.localeCompare(b.name))) {
        if (comp.lines > thresholds.maxComponentLines) {
          overComponents[comp.name] = Math.max(overComponents[comp.name] ?? 0, comp.lines);
        }
      }
      if (Object.keys(overComponents).length > 0) {
        entry.components = overComponents;
      }

      const overEffects = {};
      for (const comp of [...m.components].sort((a, b) => a.name.localeCompare(b.name))) {
        if (comp.effects > thresholds.maxComponentEffects) {
          overEffects[comp.name] = Math.max(overEffects[comp.name] ?? 0, comp.effects);
        }
      }
      if (Object.keys(overEffects).length > 0) {
        entry.componentEffects = overEffects;
      }
    }

    const overFunctions = {};
    for (const fn of [...m.functions].sort((a, b) => a.name.localeCompare(b.name))) {
      if (fn.lines > thresholds.maxFunctionLines) {
        overFunctions[fn.name] = Math.max(overFunctions[fn.name] ?? 0, fn.lines);
      }
    }
    if (Object.keys(overFunctions).length > 0) {
      entry.functions = overFunctions;
    }

    if (Object.keys(entry).length > 0) {
      entry.reason = prevTs[m.file]?.reason ?? "baseline-existing";
      tsEntries[m.file] = entry;
    }
  }

  const rustEntries = {};
  for (const m of rustMetrics) {
    if (m.classification !== "implementation") continue;
    if (m.implLines > thresholds.maxRustImplLines) {
      rustEntries[m.file] = {
        implLines: m.implLines,
        inlineTestLines: m.inlineTestLines,
        reason: prevRust[m.file]?.reason ?? "baseline-existing",
      };
    }
  }

  return {
    schemaVersion: 1,
    thresholds,
    ts: tsEntries,
    rust: rustEntries,
  };
}

function compareAgainstBaseline(tsMetrics, rustMetrics, baseline, thresholds) {
  const warnings = [];
  const improvements = [];
  const baselineTs = baseline?.ts ?? {};
  const baselineRust = baseline?.rust ?? {};

  for (const m of tsMetrics) {
    if (m.classification !== "implementation" && m.classification !== "declarative-data") {
      continue;
    }
    const base = baselineTs[m.file] ?? null;

    if (m.classification === "implementation") {
      if (m.lines > thresholds.maxFileLines) {
        const limit = base?.fileLines ?? null;
        if (limit === null) {
          warnings.push({
            status: "new",
            metric: "fileLines",
            file: m.file,
            symbol: null,
            line: 1,
            actual: m.lines,
            threshold: thresholds.maxFileLines,
            baseline: null,
            detail: `Implementation file exceeds ${thresholds.maxFileLines} lines (${m.lines})`,
          });
        } else if (m.lines > limit) {
          warnings.push({
            status: "worsened",
            metric: "fileLines",
            file: m.file,
            symbol: null,
            line: 1,
            actual: m.lines,
            threshold: thresholds.maxFileLines,
            baseline: limit,
            detail: `Implementation file grew past baseline ${limit} -> ${m.lines} lines`,
          });
        } else if (m.lines < limit) {
          improvements.push({ metric: "fileLines", file: m.file, baseline: limit, actual: m.lines });
        }
      } else if (base?.fileLines) {
        improvements.push({ metric: "fileLines", file: m.file, baseline: base.fileLines, actual: m.lines });
      }

      const compByName = new Map();
      for (const comp of m.components) {
        const prev = compByName.get(comp.name);
        if (!prev || comp.lines > prev.lines) compByName.set(comp.name, comp);
      }
      const baseComps = base?.components ?? {};
      for (const [name, comp] of [...compByName.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        const limit = baseComps[name] ?? null;
        if (comp.lines > thresholds.maxComponentLines) {
          if (limit === null) {
            warnings.push({
              status: "new",
              metric: "componentLines",
              file: m.file,
              symbol: name,
              line: comp.line,
              actual: comp.lines,
              threshold: thresholds.maxComponentLines,
              baseline: null,
              detail: `Component '${name}' exceeds ${thresholds.maxComponentLines} lines (${comp.lines})`,
            });
          } else if (comp.lines > limit) {
            warnings.push({
              status: "worsened",
              metric: "componentLines",
              file: m.file,
              symbol: name,
              line: comp.line,
              actual: comp.lines,
              threshold: thresholds.maxComponentLines,
              baseline: limit,
              detail: `Component '${name}' grew past baseline ${limit} -> ${comp.lines} lines`,
            });
          } else if (comp.lines < limit) {
            improvements.push({ metric: "componentLines", file: m.file, symbol: name, baseline: limit, actual: comp.lines });
          }
        } else if (limit !== null) {
          improvements.push({ metric: "componentLines", file: m.file, symbol: name, baseline: limit, actual: comp.lines });
        }
      }
      for (const [name, limit] of Object.entries(baseComps)) {
        if (!compByName.has(name)) {
          improvements.push({ metric: "componentLines", file: m.file, symbol: name, baseline: limit, actual: 0 });
        }
      }

      const fxByName = new Map();
      for (const comp of m.components) {
        const prev = fxByName.get(comp.name);
        if (!prev || comp.effects > prev.effects) fxByName.set(comp.name, comp);
      }
      const baseEffects = base?.componentEffects ?? {};
      for (const [name, comp] of [...fxByName.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        const limit = baseEffects[name] ?? null;
        if (comp.effects > thresholds.maxComponentEffects) {
          if (limit === null) {
            warnings.push({
              status: "new",
              metric: "componentEffects",
              file: m.file,
              symbol: name,
              line: comp.line,
              actual: comp.effects,
              threshold: thresholds.maxComponentEffects,
              baseline: null,
              detail: `Component '${name}' has ${comp.effects} useEffect/useLayoutEffect hooks (threshold ${thresholds.maxComponentEffects})`,
            });
          } else if (comp.effects > limit) {
            warnings.push({
              status: "worsened",
              metric: "componentEffects",
              file: m.file,
              symbol: name,
              line: comp.line,
              actual: comp.effects,
              threshold: thresholds.maxComponentEffects,
              baseline: limit,
              detail: `Component '${name}' effects grew past baseline ${limit} -> ${comp.effects}`,
            });
          } else if (comp.effects < limit) {
            improvements.push({ metric: "componentEffects", file: m.file, symbol: name, baseline: limit, actual: comp.effects });
          }
        } else if (limit !== null) {
          improvements.push({ metric: "componentEffects", file: m.file, symbol: name, baseline: limit, actual: comp.effects });
        }
      }
      for (const [name, limit] of Object.entries(baseEffects)) {
        if (!fxByName.has(name)) {
          improvements.push({ metric: "componentEffects", file: m.file, symbol: name, baseline: limit, actual: 0 });
        }
      }
    }

    const fnByName = new Map();
    for (const fn of m.functions) {
      const prev = fnByName.get(fn.name);
      if (!prev || fn.lines > prev.lines) fnByName.set(fn.name, fn);
    }
    const baseFns = base?.functions ?? {};
    for (const [name, fn] of [...fnByName.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const limit = baseFns[name] ?? null;
      if (fn.lines > thresholds.maxFunctionLines) {
        if (limit === null) {
          warnings.push({
            status: "new",
            metric: "functionLines",
            file: m.file,
            symbol: name,
            line: fn.line,
            actual: fn.lines,
            threshold: thresholds.maxFunctionLines,
            baseline: null,
            detail: `Function '${name}' exceeds ${thresholds.maxFunctionLines} lines (${fn.lines})`,
          });
        } else if (fn.lines > limit) {
          warnings.push({
            status: "worsened",
            metric: "functionLines",
            file: m.file,
            symbol: name,
            line: fn.line,
            actual: fn.lines,
            threshold: thresholds.maxFunctionLines,
            baseline: limit,
            detail: `Function '${name}' grew past baseline ${limit} -> ${fn.lines} lines`,
          });
        } else if (fn.lines < limit) {
          improvements.push({ metric: "functionLines", file: m.file, symbol: name, baseline: limit, actual: fn.lines });
        }
      } else if (limit !== null) {
        improvements.push({ metric: "functionLines", file: m.file, symbol: name, baseline: limit, actual: fn.lines });
      }
    }
    for (const [name, limit] of Object.entries(baseFns)) {
      if (!fnByName.has(name)) {
        improvements.push({ metric: "functionLines", file: m.file, symbol: name, baseline: limit, actual: 0 });
      }
    }
  }

  for (const m of rustMetrics) {
    if (m.classification !== "implementation") continue;
    const base = baselineRust[m.file] ?? null;
    if (m.implLines > thresholds.maxRustImplLines) {
      const limit = base?.implLines ?? null;
      if (limit === null) {
        warnings.push({
          status: "new",
          metric: "rustImplLines",
          file: m.file,
          symbol: null,
          line: 1,
          actual: m.implLines,
          threshold: thresholds.maxRustImplLines,
          baseline: null,
          detail: `Rust implementation exceeds ${thresholds.maxRustImplLines} non-test lines (${m.implLines} impl / ${m.inlineTestLines} inline test)`,
        });
      } else if (m.implLines > limit) {
        warnings.push({
          status: "worsened",
          metric: "rustImplLines",
          file: m.file,
          symbol: null,
          line: 1,
          actual: m.implLines,
          threshold: thresholds.maxRustImplLines,
          baseline: limit,
          detail: `Rust implementation grew past baseline ${limit} -> ${m.implLines} non-test lines`,
        });
      } else if (m.implLines < limit) {
        improvements.push({ metric: "rustImplLines", file: m.file, baseline: limit, actual: m.implLines });
      }
    } else if (base?.implLines) {
      improvements.push({ metric: "rustImplLines", file: m.file, baseline: base.implLines, actual: m.implLines });
    }
  }

  return { warnings, improvements };
}

export function analyzeArchitecture({
  repoRoot = DEFAULT_REPO_ROOT,
  srcRoot = path.join(repoRoot, "app", "Xianpu.Tauri", "src"),
  rustLibRs = path.join(repoRoot, "app", "Xianpu.Tauri", "src-tauri", "src", "lib.rs"),
  rustScanRoots = undefined,
  checkRustCrates = true,
  checkIpcHandlers = true,
  checkRustComplexity = undefined,
  complexityBaseline = undefined,
  complexityBaselinePath = DEFAULT_COMPLEXITY_BASELINE_PATH,
  complexityThresholds = COMPLEXITY_THRESHOLDS,
  knownTypeCycles = KNOWN_TYPE_ONLY_CYCLES,
} = {}) {
  const defaultSrcRoot = path.join(DEFAULT_REPO_ROOT, "app", "Xianpu.Tauri", "src");
  const isCustomSrcRoot = path.resolve(srcRoot) !== path.resolve(defaultSrcRoot);
  const effectiveCheckRustComplexity =
    checkRustComplexity ?? (!isCustomSrcRoot || rustScanRoots !== undefined);
  const effectiveRustScanRoots = rustScanRoots ?? [
    path.join(repoRoot, "crates"),
    path.join(repoRoot, "app", "Xianpu.Tauri", "src-tauri", "src"),
  ];
  const files = walkTsFiles(srcRoot);
  const relFiles = files.map((f) => toPosix(path.relative(srcRoot, f)));
  const runtimeAdj = new Map(relFiles.map((f) => [f, new Set()]));
  const allAdj = new Map(relFiles.map((f) => [f, new Set()]));
  const violations = [];
  const tsMetrics = [];

  const rustHandlers = checkIpcHandlers && fs.existsSync(rustLibRs)
    ? extractRustHandlers(rustLibRs)
    : null;

  let checkedInvokeCalls = 0;

  for (const filePath of files) {
    const facts = extractFileFacts(srcRoot, filePath);
    const { rel, imports, invokedCommands, scoreCommandKeys } = facts;
    const crossDomainImports = [];

    for (const imp of imports) {
      const resolved = resolveModule(srcRoot, filePath, imp.specifier);

      if (resolved.kind === "external") {
        if (rel.startsWith("services/") && SERVICE_FORBIDDEN_EXTERNALS.test(resolved.target)) {
          violations.push({
            rule: "service-no-ui-runtime",
            file: rel,
            line: imp.line,
            chain: [rel, resolved.target],
            detail: `Service module imports forbidden external '${resolved.target}'`,
          });
        }
        if (rel.startsWith("components/") && !imp.typeOnly && resolved.target === "zustand") {
          violations.push({
            rule: "component-no-direct-session-write",
            file: rel,
            line: imp.line,
            chain: [rel, resolved.target],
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
          chain: [rel, resolved.target],
          detail: `Service module imports UI/domain layer '${resolved.target}'`,
        });
      }

      if (rel.startsWith("api/") && API_FORBIDDEN_INTERNAL_DIRS.test(resolved.target)) {
        violations.push({
          rule: "api-no-upward-import",
          file: rel,
          line: imp.line,
          chain: [rel, resolved.target],
          detail: `API contract module imports upward layer '${resolved.target}'`,
        });
      }

      if (
        rel.startsWith("components/") &&
        !imp.typeOnly &&
        (COMPONENT_FORBIDDEN_SESSION_WRITERS.has(resolved.target) ||
          resolved.target.startsWith("services/activation/"))
      ) {
        violations.push({
          rule: "component-no-direct-session-write",
          file: rel,
          line: imp.line,
          chain: [rel, resolved.target],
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
            chain: [rel, `${resolved.target}#usePlaybackClock`],
            detail: "Root App shell must not subscribe directly to usePlaybackClock",
          });
        }
      }

      if (resolved.target.startsWith("features/")) {
        const targetFeature = resolved.target.split("/")[1];
        const sourceFeature = rel.startsWith("features/") ? rel.split("/")[1] : null;
        if (sourceFeature !== targetFeature) {
          crossDomainImports.push({
            target: resolved.target,
            line: imp.line,
            viaBarrel: resolved.target.endsWith("/index.ts"),
            typeOnly: imp.typeOnly,
          });
          if (!resolved.target.endsWith("/index.ts")) {
            violations.push({
              rule: "no-cross-feature-deep-import",
              file: rel,
              line: imp.line,
              chain: [rel, resolved.target],
              detail: `Cross-feature deep import '${resolved.target}' (import '@/features/${targetFeature}' instead)`,
            });
          }
        }
      }
    }

    tsMetrics.push({
      file: rel,
      classification: facts.classification,
      lines: facts.lines,
      components: facts.components,
      functions: facts.functions,
      maxComponent: facts.maxComponent,
      maxFunction: facts.maxFunction,
      maxComponentEffects: facts.maxComponentEffects,
      crossDomainImports,
    });

    if (rustHandlers) {
      for (const call of [...invokedCommands, ...scoreCommandKeys]) {
        checkedInvokeCalls += 1;
        if (!rustHandlers.has(call.command)) {
          violations.push({
            rule: "ipc-command-registered",
            file: rel,
            line: call.line,
            chain: [rel, `invoke:${call.command}`],
            detail: `Frontend IPC command '${call.command}' is not registered in src-tauri/src/lib.rs`,
          });
        }
      }
    }
  }

  const runtimeCycleInfos = findStronglyConnectedCycles(runtimeAdj);
  const runtimeCycles = runtimeCycleInfos.map((c) => c.key);
  for (const cycle of runtimeCycleInfos) {
    violations.push({
      rule: "no-runtime-cycles",
      file: cycle.chain[0],
      line: 1,
      chain: cycle.chain,
      detail: `Runtime circular dependency: ${cycle.chain.join(" -> ")}`,
    });
  }

  const allCycleInfos = findStronglyConnectedCycles(allAdj);
  const runtimeCycleSet = new Set(runtimeCycles);
  const typeOnlyCycleInfos = allCycleInfos.filter((c) => !runtimeCycleSet.has(c.key));
  const typeOnlyCycles = typeOnlyCycleInfos.map((c) => c.key);
  const baselineCycleSet = new Set(knownTypeCycles);
  for (const cycle of typeOnlyCycleInfos) {
    if (!baselineCycleSet.has(cycle.key)) {
      violations.push({
        rule: "no-new-type-cycles",
        file: cycle.chain[0],
        line: 1,
        chain: cycle.chain,
        detail: `New unrecorded type-only cycle: ${cycle.chain.join(" -> ")}`,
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
            chain: [relManifest, dep],
            detail: `Forbidden crate dependency '${dep}' in ${relManifest}`,
          });
        }
      }
    }
  }

  const rustMetrics = [];
  if (effectiveCheckRustComplexity) {
    for (const root of effectiveRustScanRoots) {
      for (const filePath of walkRustFiles(root)) {
        const rel = toPosix(path.relative(repoRoot, filePath));
        const rawText = fs.readFileSync(filePath, "utf8");
        rustMetrics.push(analyzeRustFileMetrics(rel, rawText));
      }
    }
    rustMetrics.sort((a, b) => a.file.localeCompare(b.file));
  }

  const resolvedBaseline =
    complexityBaseline !== undefined
      ? complexityBaseline
      : isCustomSrcRoot && complexityBaselinePath === DEFAULT_COMPLEXITY_BASELINE_PATH
        ? null
        : loadComplexityBaseline(complexityBaselinePath);

  const { warnings: complexityWarnings, improvements: complexityImprovements } =
    compareAgainstBaseline(tsMetrics, rustMetrics, resolvedBaseline, complexityThresholds);

  const classificationCounts = {
    implementation: 0,
    "declarative-data": 0,
    facade: 0,
    test: 0,
    generated: 0,
  };
  for (const m of tsMetrics) {
    classificationCounts[m.classification] = (classificationCounts[m.classification] ?? 0) + 1;
  }

  const complexity = {
    thresholds: complexityThresholds,
    baselineLoaded: resolvedBaseline !== null,
    tsFiles: tsMetrics,
    rustFiles: rustMetrics,
    classificationCounts,
    warnings: complexityWarnings,
    improvements: complexityImprovements,
    snapshot: buildBaselineSnapshot(tsMetrics, rustMetrics, resolvedBaseline, complexityThresholds),
  };

  return {
    totalFiles: files.length,
    checkedInvokeCalls,
    rustHandlerCount: rustHandlers ? rustHandlers.size : 0,
    runtimeCycles,
    typeOnlyCycles,
    violations,
    complexity,
  };
}

export function formatViolations(violations) {
  return violations
    .map((v) => {
      const chainSuffix = Array.isArray(v.chain) && v.chain.length > 0
        ? ` [chain: ${v.chain.join(" -> ")}]`
        : "";
      return `  [${v.rule}] ${v.file}:${v.line} - ${v.detail}${chainSuffix}`;
    })
    .join("\n");
}

export function formatComplexityWarnings(warnings) {
  return warnings
    .map((w) => {
      const target = w.symbol ? `${w.file}:${w.line} (${w.symbol})` : `${w.file}:${w.line}`;
      return `  [${w.status}:${w.metric}] ${target} - ${w.detail}`;
    })
    .join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = new Set(process.argv.slice(2));
  const report = analyzeArchitecture();

  if (args.has("--update-baseline")) {
    const out = `${JSON.stringify(report.complexity.snapshot, null, 2)}\n`;
    fs.writeFileSync(DEFAULT_COMPLEXITY_BASELINE_PATH, out, "utf8");
    console.log(
      `ARCHITECTURE_BASELINE_UPDATED (${Object.keys(report.complexity.snapshot.ts).length} TS entries, ${Object.keys(report.complexity.snapshot.rust).length} Rust entries -> ${toPosix(path.relative(DEFAULT_REPO_ROOT, DEFAULT_COMPLEXITY_BASELINE_PATH))})`,
    );
    process.exit(0);
  }

  if (args.has("--json")) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.violations.length > 0 ? 1 : 0);
  }

  if (report.violations.length > 0) {
    console.error("ARCHITECTURE_CHECK_FAILED:");
    console.error(formatViolations(report.violations));
    process.exit(1);
  }

  if (report.complexity.warnings.length > 0) {
    console.warn(
      `COMPLEXITY_EARLY_WARNING (${report.complexity.warnings.length} new or worsened item(s) vs baseline):`,
    );
    console.warn(formatComplexityWarnings(report.complexity.warnings));
    if (args.has("--strict-complexity")) {
      process.exit(1);
    }
  }

  if (args.has("--report-complexity")) {
    const snap = report.complexity.snapshot;
    console.log("=== TS COMPLEXITY BASELINE SNAPSHOT ===");
    for (const [file, info] of Object.entries(snap.ts)) {
      console.log(`  ${file}: ${JSON.stringify(info)}`);
    }
    console.log("=== RUST IMPL > 500 LINES (EXCLUDING INLINE TESTS) ===");
    for (const [file, info] of Object.entries(snap.rust)) {
      console.log(`  ${file}: impl=${info.implLines}, inlineTest=${info.inlineTestLines} (${info.reason})`);
    }
    if (report.complexity.improvements.length > 0) {
      console.log("=== IMPROVEMENTS VS BASELINE ===");
      for (const imp of report.complexity.improvements) {
        console.log(`  [${imp.metric}] ${imp.file}${imp.symbol ? ` (${imp.symbol})` : ""}: ${imp.baseline} -> ${imp.actual}`);
      }
    }
  }

  const tsBaselineCount = Object.keys(report.complexity.snapshot.ts).length;
  const rustBaselineCount = Object.keys(report.complexity.snapshot.rust).length;
  console.log(
    `ARCHITECTURE_CHECK_PASS (${report.totalFiles} TS/TSX files, ${report.checkedInvokeCalls} IPC refs -> ${report.rustHandlerCount} Rust handlers, 0 runtime cycles, ${report.typeOnlyCycles.length} baseline type-only cycles, complexity warnings: ${report.complexity.warnings.length} [tracked baseline: ${tsBaselineCount} TS / ${rustBaselineCount} Rust])`,
  );
}
