import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_REPO_ROOT,
  checkCargoLockAndManifests,
  checkFrontendBundle,
  checkNpmDependencies,
  isSpdxAllowed,
} from "./check-dependencies.mjs";

function withTempAppDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stringnote-bundle-test-"));
  try {
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function writeValidBuild(appDir, ids = {
  entry: "index-NEW001.js",
  react: "vendor-react-NEW001.js",
  app: "app-zzzNEW01.js",
  gp: "guitar-pro-NEW001.js",
  alphatab: "vendor-alphatab-NEW001.js",
  theory: "theory-studio-NEW001.js",
}, options = {}) {
  const appPadBytes = options.appPadBytes ?? 2048;
  const includeAlphatab = options.includeAlphatab ?? true;
  const includeTheory = options.includeTheory ?? true;
  const staticTheory = options.staticTheory ?? false;
  const withManifest = options.withManifest ?? false;

  writeFile(
    appDir,
    "dist/index.html",
    `<!doctype html><html><head>
      <script type="module" crossorigin src="/assets/${ids.entry}"></script>
      <link rel="modulepreload" crossorigin href="/assets/${ids.react}">
    </head><body><div id="root"></div></body></html>`,
  );
  writeFile(
    appDir,
    `dist/assets/${ids.entry}`,
    `import{r}from"./${ids.react}";export const boot=()=>import("./${ids.app}");`,
  );
  writeFile(appDir, `dist/assets/${ids.react}`, `export const r=1;`);

  const appImports = [];
  if (staticTheory && includeTheory) {
    appImports.push(`import"./${ids.theory}";`);
  }
  const appDynamics = [];
  if (includeAlphatab) {
    appDynamics.push(`()=>import("./${ids.gp}")`);
    writeFile(
      appDir,
      `dist/assets/${ids.gp}`,
      `import{S}from"./${ids.alphatab}";export const gp=S;`,
    );
    writeFile(appDir, `dist/assets/${ids.alphatab}`, `export const S=42;`);
  }
  if (includeTheory) {
    if (!staticTheory) {
      appDynamics.push(`()=>import("./${ids.theory}")`);
    }
    writeFile(appDir, `dist/assets/${ids.theory}`, `export const th=1;`);
  }
  const pad = "a".repeat(appPadBytes);
  writeFile(
    appDir,
    `dist/assets/${ids.app}`,
    `${appImports.join("")}import{r}from"./${ids.react}";export const loaders=[${appDynamics.join(",")}];export const pad="${pad}";`,
  );

  if (withManifest) {
    const manifest = {
      "index.html": {
        file: `assets/${ids.entry}`,
        src: "index.html",
        isEntry: true,
        imports: [`_vendor-react`],
        dynamicImports: [`src/app.tsx`],
      },
      "_vendor-react": {
        file: `assets/${ids.react}`,
        name: "vendor-react",
      },
      "src/app.tsx": {
        file: `assets/${ids.app}`,
        src: "src/app.tsx",
        isDynamicEntry: true,
        imports: staticTheory && includeTheory ? ["_vendor-react", "src/theory-studio.tsx"] : ["_vendor-react"],
        dynamicImports: [
          ...(includeAlphatab ? ["src/guitar-pro.ts"] : []),
          ...(includeTheory && !staticTheory ? ["src/theory-studio.tsx"] : []),
        ],
      },
    };
    if (includeAlphatab) {
      manifest["src/guitar-pro.ts"] = {
        file: `assets/${ids.gp}`,
        src: "src/guitar-pro.ts",
        isDynamicEntry: true,
        imports: ["_vendor-alphatab"],
      };
      manifest["_vendor-alphatab"] = {
        file: `assets/${ids.alphatab}`,
        name: "vendor-alphatab",
      };
    }
    if (includeTheory) {
      manifest["src/theory-studio.tsx"] = {
        file: `assets/${ids.theory}`,
        src: "src/theory-studio.tsx",
        isDynamicEntry: true,
      };
    }
    writeFile(appDir, "dist/.vite/manifest.json", JSON.stringify(manifest, null, 2));
  }
}

test("SPDX recursive evaluator accepts permissive / dual-licensed expressions and rejects copyleft-only or unknown licenses", () => {
  for (const expr of [
    "MIT",
    "Apache-2.0",
    "MIT OR Apache-2.0",
    "MIT/Apache-2.0",
    "(Apache-2.0 OR MIT) AND BSD-3-Clause",
    "(MIT OR Apache-2.0) AND Unicode-3.0",
    "Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT",
    "MIT OR Apache-2.0 OR LGPL-2.1-or-later",
    "MPL-2.0",
  ]) {
    assert.equal(isSpdxAllowed(expr), true, `expected allowed: ${expr}`);
  }

  for (const expr of [
    "",
    "GPL-3.0-only",
    "AGPL-3.0-or-later",
    "SSPL-1.0",
    "LGPL-2.1-only",
    "MIT AND GPL-3.0-only",
    "Proprietary",
    "((MIT)",
  ]) {
    assert.equal(isSpdxAllowed(expr), false, `expected rejected: ${expr}`);
  }
});

test("real repository passes npm lockfile/registry/license and Cargo.lock/manifest governance checks", () => {
  const npm = checkNpmDependencies(path.join(DEFAULT_REPO_ROOT, "app", "Xianpu.Tauri"));
  assert.equal(npm.issues.length, 0, JSON.stringify(npm.issues, null, 2));
  assert.ok(npm.checkedPackages >= 100);

  const cargo = checkCargoLockAndManifests(DEFAULT_REPO_ROOT);
  assert.equal(cargo.issues.length, 0, JSON.stringify(cargo.issues, null, 2));
  assert.ok(cargo.externalPackages >= 100);
});

test("R3 bundle check: old small + new oversized app chunk fails and names actual new chunk", () => {
  withTempAppDir((appDir) => {
    // Stale old chunk sorts BEFORE new chunk alphabetically and is tiny!
    writeFile(appDir, "dist/assets/app-000OLD.js", "export const old=1;");
    writeValidBuild(appDir, undefined, { appPadBytes: 950 * 1024 });

    const result = checkFrontendBundle(appDir);
    assert.ok(result.issues.length > 0, "oversized current app chunk must fail even if small old app chunk exists");
    assert.ok(
      result.issues.some((msg) => msg.includes("app-zzzNEW01.js") && msg.includes("index-NEW001.js")),
      `expected failure to cite actual entry & new app chunk, got: ${JSON.stringify(result.issues)}`,
    );
  });
});

test("R3 bundle check: old oversized + new valid app chunk passes cleanly", () => {
  withTempAppDir((appDir) => {
    // Stale old oversized chunk sorts BEFORE new valid chunk alphabetically!
    writeFile(appDir, "dist/assets/app-000OLD.js", "x".repeat(950 * 1024));
    writeValidBuild(appDir, undefined, { appPadBytes: 4096 });

    const result = checkFrontendBundle(appDir);
    assert.deepEqual(result.issues, [], `stale oversized app chunk must not fail valid current build: ${result.issues}`);
    assert.equal(result.appChunk, "assets/app-zzzNEW01.js");
    assert.ok(result.entryBytes < 16 * 1024);
  });
});

test("R3 bundle check: stale split chunks on disk cannot mask merged/missing splits in current build", () => {
  withTempAppDir((appDir) => {
    // Historical leftover split chunks exist in dist/assets/, but current build dropped/merged both!
    writeFile(appDir, "dist/assets/theory-studio-000OLD.js", "export const oldTheory=1;");
    writeFile(appDir, "dist/assets/vendor-alphatab-000OLD.js", "export const oldAlpha=1;");
    writeValidBuild(appDir, undefined, { includeAlphatab: false, includeTheory: false });

    const result = checkFrontendBundle(appDir);
    assert.ok(
      result.issues.some((msg) => msg.includes("vendor-alphatab") && msg.includes("index-NEW001.js")),
      `expected missing vendor-alphatab split error, got: ${JSON.stringify(result.issues)}`,
    );
    assert.ok(
      result.issues.some((msg) => msg.includes("theory-studio") && msg.includes("index-NEW001.js")),
      `expected missing theory-studio split error, got: ${JSON.stringify(result.issues)}`,
    );
  });
});

test("R3 bundle check: statically importing theory-studio into app chunk fails lazy-split invariant", () => {
  withTempAppDir((appDir) => {
    writeValidBuild(appDir, undefined, { staticTheory: true });

    const result = checkFrontendBundle(appDir);
    assert.ok(
      result.issues.some((msg) => msg.includes("theory-studio-NEW001.js") && msg.includes("statically")),
      `expected static import violation for theory-studio, got: ${JSON.stringify(result.issues)}`,
    );
  });
});

test("R3 bundle check: missing entry HTML or missing entry script reports exact entry and reason", () => {
  withTempAppDir((appDir) => {
    writeFile(appDir, "dist/assets/app-000OLD.js", "export const x=1;");
    const noHtml = checkFrontendBundle(appDir);
    assert.ok(noHtml.issues.some((msg) => msg.includes("dist/index.html")));
  });

  withTempAppDir((appDir) => {
    writeFile(
      appDir,
      "dist/index.html",
      `<!doctype html><html><head><script type="module" src="/assets/index-MISSING.js"></script></head></html>`,
    );
    writeFile(appDir, "dist/assets/app-000OLD.js", "export const x=1;");
    const missingEntry = checkFrontendBundle(appDir);
    assert.ok(
      missingEntry.issues.some((msg) => msg.includes("assets/index-MISSING.js") && msg.includes("missing")),
      `expected missing entry script error, got: ${JSON.stringify(missingEntry.issues)}`,
    );
  });
});

test("R3 bundle check: clean dir vs polluted dir produce identical conclusions in both HTML-graph and manifest modes", () => {
  for (const withManifest of [false, true]) {
    const cleanRes = withTempAppDir((appDir) => {
      writeValidBuild(appDir, undefined, { withManifest });
      return checkFrontendBundle(appDir);
    });
    const pollutedRes = withTempAppDir((appDir) => {
      writeValidBuild(appDir, undefined, { withManifest });
      // Add dozens of stale historical chunks that sort before & after current chunks.
      writeFile(appDir, "dist/assets/app-000STALE.js", "x".repeat(1200 * 1024));
      writeFile(appDir, "dist/assets/theory-studio-000STALE.js", "export const old=1;");
      writeFile(appDir, "dist/assets/vendor-alphatab-000STALE.js", "export const old=1;");
      writeFile(appDir, "dist/assets/index-000STALE.js", `import"./app-000STALE.js";`);
      return checkFrontendBundle(appDir);
    });

    assert.deepEqual(cleanRes.issues, []);
    assert.deepEqual(pollutedRes.issues, []);
    assert.equal(pollutedRes.entryScript, cleanRes.entryScript);
    assert.equal(pollutedRes.appChunk, cleanRes.appChunk);
    assert.equal(pollutedRes.alphatabChunk, cleanRes.alphatabChunk);
    assert.equal(pollutedRes.theoryChunk, cleanRes.theoryChunk);
    assert.equal(pollutedRes.entryBytes, cleanRes.entryBytes);
    assert.equal(pollutedRes.jsChunks, cleanRes.jsChunks);
    assert.equal(cleanRes.source, withManifest ? "manifest" : "html-graph");
  }

  // Mismatched stale manifest must be rejected rather than silently trusted.
  withTempAppDir((appDir) => {
    writeValidBuild(appDir, undefined, { withManifest: true });
    writeFile(
      appDir,
      "dist/.vite/manifest.json",
      JSON.stringify({ "index.html": { file: "assets/index-STALE999.js", isEntry: true } }),
    );
    const res = checkFrontendBundle(appDir);
    assert.ok(
      res.issues.some((msg) => msg.includes("manifest.json") && msg.includes("index-NEW001.js")),
      `expected stale manifest mismatch error, got: ${JSON.stringify(res.issues)}`,
    );
  });
});
