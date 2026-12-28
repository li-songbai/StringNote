#!/usr/bin/env node
/**
 * P2-2 Zero-Dependency Dependency Governance Gate.
 *
 * Enforces:
 * 1. npm (`app/Xianpu.Tauri/package.json` + `package-lock.json`):
 *    - Lockfile parity for every declared direct dependency / devDependency.
 *    - Approved registry origins only (no unreviewed git/http/arbitrary tarballs).
 *    - Recursive SPDX AND/OR license validation (rejects missing/copyleft-only licenses).
 * 2. Cargo (`Cargo.lock` + workspace `Cargo.toml` manifests):
 *    - Every external crate in `Cargo.lock` originates from crates.io registry.
 *    - No `git =` dependencies or out-of-workspace `path =` escapes in manifests.
 * 3. Optional `--cargo-licenses` (offline-only via `cargo metadata --locked --offline --filter-platform`):
 *    - Validates every resolved host-platform Cargo crate's SPDX license expression.
 * 4. Optional `--bundle` (post `vite build`):
 *    - Guards frontend entry chunk budget & verifies heavy modules remain lazy-split.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

export const ALLOWED_NPM_ORIGINS = new Set([
  "https://registry.npmjs.org",
  "https://registry.npmmirror.com",
]);

export const ALLOWED_CARGO_SOURCES = new Set([
  "registry+https://github.com/rust-lang/crates.io-index",
]);

export const ALLOWED_LICENSES = new Set([
  "MIT",
  "MIT-0",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "MPL-2.0",
  "Zlib",
  "Unlicense",
  "CC0-1.0",
  "CC-BY-4.0",
  "BlueOak-1.0.0",
  "CDLA-Permissive-2.0",
  "Unicode-3.0",
  "BSL-1.0",
]);

/**
 * Recursive SPDX AND / OR / slash evaluator.
 * - `A OR B` (and legacy Cargo `A / B`): allowed if at least one branch is allowed.
 * - `A AND B`: allowed only if all branches are allowed.
 */
export function isSpdxAllowed(rawExpression, allowed = ALLOWED_LICENSES) {
  if (typeof rawExpression !== "string") return false;
  const expr = rawExpression.trim();
  if (!expr) return false;

  // Tokenize parentheses, AND, OR, /, and license identifiers (preserving WITH exceptions).
  const normalized = expr.replace(/\s*\/\s*/g, " OR ");
  const tokens = [];
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === "(" || ch === ")") {
      tokens.push(ch);
      i += 1;
    } else {
      let start = i;
      while (i < normalized.length && !/[\s()]/.test(normalized[i])) i += 1;
      const word = normalized.slice(start, i);
      if (word === "AND" || word === "OR") {
        tokens.push(word);
      } else if (word === "WITH" && tokens.length > 0) {
        // Merge `<license> WITH <exception>` into one leaf token.
        while (i < normalized.length && /\s/.test(normalized[i])) i += 1;
        const excStart = i;
        while (i < normalized.length && !/[\s()]/.test(normalized[i])) i += 1;
        const exc = normalized.slice(excStart, i);
        if (!exc) return false;
        tokens[tokens.length - 1] = `${tokens[tokens.length - 1]} WITH ${exc}`;
      } else {
        tokens.push(word);
      }
    }
  }

  let pos = 0;
  function parseOr() {
    let left = parseAnd();
    while (tokens[pos] === "OR") {
      pos += 1;
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }

  function parseAnd() {
    let left = parsePrimary();
    while (tokens[pos] === "AND") {
      pos += 1;
      const right = parsePrimary();
      left = left && right;
    }
    return left;
  }

  function parsePrimary() {
    const tok = tokens[pos];
    if (tok === undefined) return false;
    if (tok === "(") {
      pos += 1;
      const inner = parseOr();
      if (tokens[pos] !== ")") return false;
      pos += 1;
      return inner;
    }
    if (tok === ")" || tok === "AND" || tok === "OR") return false;
    pos += 1;
    return allowed.has(tok);
  }

  const ok = parseOr();
  return ok && pos === tokens.length;
}

export function checkNpmDependencies(appDir) {
  const pkgPath = path.join(appDir, "package.json");
  const lockPath = path.join(appDir, "package-lock.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const packages = lock.packages ?? {};
  const issues = [];

  for (const section of ["dependencies", "devDependencies"]) {
    for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
      if (typeof spec === "string" && /^(git\+|https?:|file:)/i.test(spec)) {
        issues.push(`[npm-source] ${section}.${name} uses non-registry spec '${spec}'`);
      }
      if (!packages[`node_modules/${name}`]) {
        issues.push(`[npm-lockfile] ${section}.${name} missing from package-lock.json`);
      }
    }
  }

  let checkedPackages = 0;
  for (const [pkgKey, info] of Object.entries(packages)) {
    if (!pkgKey) continue;
    checkedPackages += 1;
    if (info.resolved) {
      let origin = "";
      try {
        origin = new URL(info.resolved).origin;
      } catch {
        origin = "";
      }
      if (!ALLOWED_NPM_ORIGINS.has(origin)) {
        issues.push(`[npm-registry] ${pkgKey} resolves from unapproved source '${info.resolved}'`);
      }
    }
    if (!info.license) {
      issues.push(`[npm-license] ${pkgKey} is missing a license declaration`);
    } else if (!isSpdxAllowed(info.license)) {
      issues.push(`[npm-license] ${pkgKey} uses unapproved license '${info.license}'`);
    }
  }

  return { checkedPackages, issues };
}

export function checkCargoLockAndManifests(repoRoot) {
  const issues = [];
  const lockText = fs.readFileSync(path.join(repoRoot, "Cargo.lock"), "utf8");
  const blocks = lockText.split(/\r?\n\[\[package\]\]\r?\n/).slice(1);
  let externalPackages = 0;

  for (const block of blocks) {
    const nameMatch = block.match(/^name\s*=\s*"([^"]+)"/m);
    const versionMatch = block.match(/^version\s*=\s*"([^"]+)"/m);
    const sourceMatch = block.match(/^source\s*=\s*"([^"]+)"/m);
    if (!sourceMatch) continue;
    externalPackages += 1;
    const source = sourceMatch[1];
    if (!ALLOWED_CARGO_SOURCES.has(source)) {
      issues.push(
        `[cargo-source] ${nameMatch?.[1] ?? "unknown"}@${versionMatch?.[1] ?? "?"} uses unapproved source '${source}'`,
      );
    }
  }

  const manifests = [
    path.join(repoRoot, "Cargo.toml"),
    path.join(repoRoot, "crates", "score", "Cargo.toml"),
    path.join(repoRoot, "crates", "audio", "Cargo.toml"),
    path.join(repoRoot, "crates", "library", "Cargo.toml"),
    path.join(repoRoot, "app", "Xianpu.Tauri", "src-tauri", "Cargo.toml"),
  ];
  const canonicalRoot = path.resolve(repoRoot);
  for (const manifest of manifests) {
    if (!fs.existsSync(manifest)) continue;
    const rel = path.relative(repoRoot, manifest).split(path.sep).join("/");
    const text = fs.readFileSync(manifest, "utf8");
    for (const [idx, rawLine] of text.split(/\r?\n/).entries()) {
      const line = rawLine.replace(/#.*$/, "");
      if (/\bgit\s*=/.test(line)) {
        issues.push(`[cargo-manifest] ${rel}:${idx + 1} declares an unreviewed git dependency`);
      }
      const pathMatch = line.match(/\bpath\s*=\s*"([^"]+)"/);
      if (pathMatch) {
        const resolved = path.resolve(path.dirname(manifest), pathMatch[1]);
        if (!resolved.startsWith(canonicalRoot)) {
          issues.push(
            `[cargo-manifest] ${rel}:${idx + 1} references external path '${pathMatch[1]}' outside workspace`,
          );
        }
      }
    }
  }

  return { externalPackages, issues };
}

export function checkCargoLicensesOffline(repoRoot) {
  const rustcInfo = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const hostMatch = rustcInfo.match(/^host:\s*(\S+)/m);
  const args = ["metadata", "--locked", "--offline", "--format-version", "1"];
  if (hostMatch) {
    args.push("--filter-platform", hostMatch[1]);
  }
  const meta = JSON.parse(
    execFileSync("cargo", args, {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  const issues = [];
  let checkedCrates = 0;
  for (const pkg of meta.packages) {
    if (!pkg.source) continue;
    checkedCrates += 1;
    if (!ALLOWED_CARGO_SOURCES.has(pkg.source)) {
      issues.push(`[cargo-source] ${pkg.name}@${pkg.version} uses unapproved source '${pkg.source}'`);
    }
    if (!pkg.license) {
      issues.push(`[cargo-license] ${pkg.name}@${pkg.version} is missing SPDX license`);
    } else if (!isSpdxAllowed(pkg.license)) {
      issues.push(
        `[cargo-license] ${pkg.name}@${pkg.version} uses unapproved license '${pkg.license}'`,
      );
    }
  }
  return { checkedCrates, issues };
}

function normalizeDistAssetPath(spec, baseDir = "") {
  if (typeof spec !== "string") return null;
  const clean = spec.split(/[?#]/)[0].trim();
  if (!clean || /^(?:[a-z]+:|\/\/)/i.test(clean)) return null;
  const normalized = clean.startsWith(".")
    ? path.posix.normalize(path.posix.join(baseDir, clean))
    : path.posix.normalize(clean.replace(/^\/+/, ""));
  if (!normalized || normalized === "." || normalized.startsWith("..") || path.posix.isAbsolute(normalized)) {
    return null;
  }
  return normalized;
}

function parseEntryHtml(html) {
  const moduleScripts = [];
  const modulePreloads = [];
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = match[1];
    if (!/\btype\s*=\s*["']module["']/i.test(attrs)) continue;
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    if (!srcMatch) continue;
    const normalized = normalizeDistAssetPath(srcMatch[1]);
    if (normalized) moduleScripts.push(normalized);
  }
  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1];
    if (!/\brel\s*=\s*["']modulepreload["']/i.test(attrs)) continue;
    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const normalized = normalizeDistAssetPath(hrefMatch[1]);
    if (normalized) modulePreloads.push(normalized);
  }
  return {
    moduleScripts: [...new Set(moduleScripts)],
    modulePreloads: [...new Set(modulePreloads)],
  };
}

function extractJsModuleDeps(code, relPath) {
  const dir = path.posix.dirname(relPath);
  const staticDeps = new Set();
  const dynamicDeps = new Set();
  const resolveJs = (spec) => {
    const target = normalizeDistAssetPath(spec, dir);
    return target && /\.m?js$/i.test(target) ? target : null;
  };

  // Static ES imports/exports, including Rollup/Vite minified syntax (`import{a}from"./x.js"`, `import"./x.js"`, `export*from"./x.js"`).
  const staticRe = /(?:^|[;}\n\r])\s*(?:import|export)(?:\s*(?:\{[^}]*\}|\*\s*(?:as\s+[A-Za-z_$][\w$]*)?|[A-Za-z_$][\w$]*(?:\s*,\s*(?:\{[^}]*\}|\*\s*as\s+[A-Za-z_$][\w$]*))?)\s*from\s*|\s*)["'](\.[^"']+\.m?js)["']/g;
  for (const match of code.matchAll(staticRe)) {
    const target = resolveJs(match[1]);
    if (target) staticDeps.add(target);
  }

  // Dynamic `import("./chunk.js")` expressions.
  const dynamicRe = /\bimport\s*\(\s*["'](\.[^"']+\.m?js)["']\s*\)/g;
  for (const match of code.matchAll(dynamicRe)) {
    const target = resolveJs(match[1]);
    if (target) dynamicDeps.add(target);
  }

  // Vite dynamic preload table: `__vite__mapDeps = ... ["assets/foo.js", ...]`
  for (const table of code.matchAll(/__vite__mapDeps\s*=[\s\S]{0,200}?\[([^\]]+)\]/g)) {
    for (const entry of table[1].matchAll(/["']([^"']+\.m?js)["']/g)) {
      const target = resolveJs(entry[1]);
      if (target && !staticDeps.has(target)) dynamicDeps.add(target);
    }
  }

  return { staticDeps: [...staticDeps], dynamicDeps: [...dynamicDeps] };
}

function collectStaticClosure(graph, roots) {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    const node = graph.get(current);
    if (!node) continue;
    for (const dep of node.staticDeps) {
      if (!seen.has(dep)) stack.push(dep);
    }
  }
  return seen;
}

export function checkFrontendBundle(appDir) {
  const distDir = path.join(appDir, "dist");
  const entryHtmlPath = path.join(distDir, "index.html");
  const manifestPath = path.join(distDir, ".vite", "manifest.json");
  const issues = [];
  const emptyResult = (source = "html-graph", entryScript = null) => ({
    entryHtml: "dist/index.html",
    entryScript,
    appChunk: null,
    alphatabChunk: null,
    theoryChunk: null,
    entryBytes: 0,
    jsChunks: 0,
    source,
    issues,
  });

  if (!fs.existsSync(entryHtmlPath)) {
    issues.push("[bundle] missing entry HTML: dist/index.html (run npm run build first)");
    return emptyResult();
  }

  const html = fs.readFileSync(entryHtmlPath, "utf8");
  const { moduleScripts, modulePreloads } = parseEntryHtml(html);
  if (moduleScripts.length === 0) {
    issues.push("[bundle] dist/index.html does not declare a <script type=\"module\" src=\"...\"> entry");
    return emptyResult();
  }

  const entryScript = moduleScripts[0];
  for (const scriptRel of moduleScripts) {
    if (!fs.existsSync(path.join(distDir, scriptRel))) {
      issues.push(`[bundle] entry script '${scriptRel}' declared in dist/index.html is missing`);
    }
  }
  for (const preloadRel of modulePreloads) {
    if (!fs.existsSync(path.join(distDir, preloadRel))) {
      issues.push(`[bundle] modulepreload asset '${preloadRel}' declared in dist/index.html is missing`);
    }
  }
  if (issues.length > 0) {
    return emptyResult("html-graph", entryScript);
  }

  const graph = new Map();
  let source = "html-graph";

  if (fs.existsSync(manifestPath)) {
    source = "manifest";
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch (error) {
      issues.push(`[bundle] invalid dist/.vite/manifest.json: ${String(error)}`);
      return emptyResult(source, entryScript);
    }

    const htmlEntry = manifest["index.html"]
      ?? Object.values(manifest).find((item) => item && item.isEntry && item.file === entryScript);
    if (!htmlEntry || typeof htmlEntry.file !== "string") {
      issues.push(
        `[bundle] dist/.vite/manifest.json has no entry matching dist/index.html entry '${entryScript}'`,
      );
      return emptyResult(source, entryScript);
    }
    const manifestEntryFile = normalizeDistAssetPath(htmlEntry.file);
    if (manifestEntryFile !== entryScript) {
      issues.push(
        `[bundle] dist/.vite/manifest.json entry '${htmlEntry.file}' does not match dist/index.html entry '${entryScript}'`,
      );
      return emptyResult(source, entryScript);
    }

    const byKey = new Map(Object.entries(manifest));
    const visitedKeys = new Set();
    const visitKey = (key) => {
      if (visitedKeys.has(key)) return;
      visitedKeys.add(key);
      const item = byKey.get(key);
      if (!item || typeof item.file !== "string") {
        issues.push(`[bundle] dist/.vite/manifest.json references missing manifest key '${key}' from entry '${entryScript}'`);
        return;
      }
      const rel = normalizeDistAssetPath(item.file);
      if (!rel || !/\.m?js$/i.test(rel)) return;
      const fullPath = path.join(distDir, rel);
      if (!fs.existsSync(fullPath)) {
        issues.push(`[bundle] chunk '${rel}' referenced by manifest entry '${entryScript}' is missing on disk`);
        return;
      }
      const staticDeps = [];
      for (const impKey of item.imports ?? []) {
        const target = byKey.get(impKey);
        if (!target || typeof target.file !== "string") {
          issues.push(`[bundle] manifest chunk '${rel}' references missing static import key '${impKey}'`);
          continue;
        }
        const depRel = normalizeDistAssetPath(target.file);
        if (depRel && /\.m?js$/i.test(depRel)) staticDeps.push(depRel);
      }
      const dynamicDeps = [];
      for (const dynKey of item.dynamicImports ?? []) {
        const target = byKey.get(dynKey);
        if (!target || typeof target.file !== "string") {
          issues.push(`[bundle] manifest chunk '${rel}' references missing dynamic import key '${dynKey}'`);
          continue;
        }
        const depRel = normalizeDistAssetPath(target.file);
        if (depRel && /\.m?js$/i.test(depRel)) dynamicDeps.push(depRel);
      }
      graph.set(rel, {
        size: fs.statSync(fullPath).size,
        staticDeps: [...new Set(staticDeps)],
        dynamicDeps: [...new Set(dynamicDeps)],
      });
      for (const nextKey of [...(item.imports ?? []), ...(item.dynamicImports ?? [])]) {
        visitKey(nextKey);
      }
    };

    const rootKey = Object.entries(manifest).find(([, item]) => item === htmlEntry)?.[0];
    if (rootKey) visitKey(rootKey);
  } else {
    const visitFile = (rel, referencedBy) => {
      if (graph.has(rel)) return;
      const fullPath = path.join(distDir, rel);
      if (!fs.existsSync(fullPath)) {
        issues.push(`[bundle] chunk '${rel}' referenced by '${referencedBy}' (entry '${entryScript}') is missing on disk`);
        return;
      }
      const code = fs.readFileSync(fullPath, "utf8");
      const deps = extractJsModuleDeps(code, rel);
      graph.set(rel, {
        size: fs.statSync(fullPath).size,
        staticDeps: deps.staticDeps,
        dynamicDeps: deps.dynamicDeps,
      });
      for (const dep of [...deps.staticDeps, ...deps.dynamicDeps]) {
        visitFile(dep, rel);
      }
    };
    for (const root of [...moduleScripts, ...modulePreloads.filter((rel) => /\.m?js$/i.test(rel))]) {
      visitFile(root, "dist/index.html");
    }
  }

  const reachableJs = [...graph.keys()];
  const matchReachable = (pattern) =>
    reachableJs.filter((rel) => pattern.test(path.posix.basename(rel)));

  const appChunks = matchReachable(/^app-[A-Za-z0-9_-]+\.js$/);
  const alphatabChunks = matchReachable(/^vendor-alphatab-[A-Za-z0-9_-]+\.js$/);
  const theoryChunks = matchReachable(/^theory-studio-[A-Za-z0-9_-]+\.js$/);

  const appChunk = appChunks[0] ?? null;
  const alphatabChunk = alphatabChunks[0] ?? null;
  const theoryChunk = theoryChunks[0] ?? null;

  let entryBytes = 0;
  if (!appChunk) {
    issues.push(`[bundle] entry '${entryScript}' does not reference an app-*.js chunk`);
  } else {
    if (appChunks.length > 1) {
      issues.push(
        `[bundle] entry '${entryScript}' references multiple app-*.js chunks: ${appChunks.join(", ")}`,
      );
    }
    entryBytes = graph.get(appChunk)?.size ?? 0;
    // Current baseline ~660 KiB raw; alert if entry grows past 900 KiB.
    if (entryBytes > 900 * 1024) {
      issues.push(
        `[bundle] entry '${entryScript}' -> '${appChunk}' is ${(entryBytes / 1024).toFixed(1)} KiB (budget <= 900 KiB)`,
      );
    }
  }

  const startupStaticJs = collectStaticClosure(graph, [
    ...moduleScripts,
    ...modulePreloads.filter((rel) => /\.m?js$/i.test(rel)),
  ]);
  const appStaticJs = appChunk ? collectStaticClosure(graph, [appChunk]) : new Set();

  if (!alphatabChunk) {
    issues.push(
      `[bundle] entry '${entryScript}' does not reference a code-split vendor-alphatab-*.js chunk (must remain split outside entry app chunk)`,
    );
  } else if (startupStaticJs.has(alphatabChunk) || appStaticJs.has(alphatabChunk)) {
    issues.push(
      `[bundle] entry '${entryScript}' statically imports '${alphatabChunk}' in startup/app graph (must remain lazy code-split)`,
    );
  }

  if (!theoryChunk) {
    issues.push(
      `[bundle] entry '${entryScript}' does not reference a code-split theory-studio-*.js chunk (must remain split outside entry app chunk)`,
    );
  } else if (startupStaticJs.has(theoryChunk) || appStaticJs.has(theoryChunk)) {
    issues.push(
      `[bundle] entry '${entryScript}' statically imports '${theoryChunk}' in startup/app graph (must remain lazy code-split)`,
    );
  }

  return {
    entryHtml: "dist/index.html",
    entryScript,
    appChunk,
    alphatabChunk,
    theoryChunk,
    entryBytes,
    jsChunks: graph.size,
    source,
    issues,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const flags = new Set(process.argv.slice(2));
  const appDir = path.join(DEFAULT_REPO_ROOT, "app", "Xianpu.Tauri");
  const npmResult = checkNpmDependencies(appDir);
  const cargoResult = checkCargoLockAndManifests(DEFAULT_REPO_ROOT);
  const issues = [...npmResult.issues, ...cargoResult.issues];
  const parts = [
    `${npmResult.checkedPackages} npm packages`,
    `${cargoResult.externalPackages} Cargo.lock crates`,
  ];

  if (flags.has("--cargo-licenses")) {
    const licResult = checkCargoLicensesOffline(DEFAULT_REPO_ROOT);
    issues.push(...licResult.issues);
    parts.push(`${licResult.checkedCrates} host Cargo SPDX licenses`);
  }
  if (flags.has("--bundle")) {
    const bundleResult = checkFrontendBundle(appDir);
    issues.push(...bundleResult.issues);
    parts.push(
      `entry ${bundleResult.appChunk ?? bundleResult.entryScript ?? "missing"} ${(bundleResult.entryBytes / 1024).toFixed(1)} KiB across ${bundleResult.jsChunks} reachable JS chunks (${bundleResult.source})`,
    );
  }

  if (issues.length > 0) {
    console.error("DEPENDENCY_GOVERNANCE_FAILED:");
    for (const issue of issues) console.error(`  ${issue}`);
    process.exit(1);
  }
  console.log(`DEPENDENCY_GOVERNANCE_PASS (${parts.join(", ")})`);
}
