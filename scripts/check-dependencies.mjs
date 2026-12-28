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

export function checkFrontendBundle(appDir) {
  const assetsDir = path.join(appDir, "dist", "assets");
  const issues = [];
  if (!fs.existsSync(assetsDir)) {
    issues.push("[bundle] dist/assets does not exist (run npm run build first)");
    return { entryBytes: 0, jsChunks: 0, issues };
  }
  const files = fs.readdirSync(assetsDir).filter((name) => name.endsWith(".js"));
  const appChunk = files.find((name) => /^app-[A-Za-z0-9_-]+\.js$/.test(name));
  const alphatabChunk = files.find((name) => /^vendor-alphatab-[A-Za-z0-9_-]+\.js$/.test(name));
  const theoryChunk = files.find((name) => /^theory-studio-[A-Za-z0-9_-]+\.js$/.test(name));

  let entryBytes = 0;
  if (!appChunk) {
    issues.push("[bundle] missing entry app-*.js chunk");
  } else {
    entryBytes = fs.statSync(path.join(assetsDir, appChunk)).size;
    // Current baseline ~676 kB raw; alert if entry grows past 900 KiB.
    if (entryBytes > 900 * 1024) {
      issues.push(
        `[bundle] entry chunk ${appChunk} is ${(entryBytes / 1024).toFixed(1)} KiB (budget <= 900 KiB)`,
      );
    }
  }
  if (!alphatabChunk) {
    issues.push("[bundle] vendor-alphatab must remain code-split outside entry app chunk");
  }
  if (!theoryChunk) {
    issues.push("[bundle] theory-studio must remain code-split outside entry app chunk");
  }
  return { entryBytes, jsChunks: files.length, issues };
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
      `entry ${(bundleResult.entryBytes / 1024).toFixed(1)} KiB across ${bundleResult.jsChunks} JS chunks`,
    );
  }

  if (issues.length > 0) {
    console.error("DEPENDENCY_GOVERNANCE_FAILED:");
    for (const issue of issues) console.error(`  ${issue}`);
    process.exit(1);
  }
  console.log(`DEPENDENCY_GOVERNANCE_PASS (${parts.join(", ")})`);
}
