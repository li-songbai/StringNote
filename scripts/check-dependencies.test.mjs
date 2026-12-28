import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  DEFAULT_REPO_ROOT,
  checkCargoLockAndManifests,
  checkNpmDependencies,
  isSpdxAllowed,
} from "./check-dependencies.mjs";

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
