import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const dir = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(dir, "suite.ts");

const built = esbuild.buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
  write: false,
});

const fn = new Function("require", built.outputFiles[0].text);
fn(require);
