import { readFileSync } from "node:fs";

const expected = new Map([
  ["xianpu", "app.stringnote.desktop.score"],
  ["xianpupack", "app.stringnote.desktop.practice-pack"],
]);
const same = (expectedValue, actual) =>
  JSON.stringify(expectedValue) === JSON.stringify(actual);
function requireThat(ok, detail) {
  if (!ok) throw new Error(detail);
}

try {
  const plist = JSON.parse(readFileSync(0, "utf8"));
  const docs = plist.CFBundleDocumentTypes;
  const declarations = plist.UTExportedTypeDeclarations;
  requireThat(Array.isArray(docs) && docs.length === expected.size, "Expected exactly two document handlers");
  requireThat(Array.isArray(declarations) && declarations.length === expected.size, "Expected exactly two exported types");
  for (const [extension, identifier] of expected) {
    const matching = docs.filter(doc => same([extension], doc.CFBundleTypeExtensions));
    requireThat(matching.length === 1, `Expected a sole handler for .${extension}`);
    requireThat(same([identifier], matching[0].LSItemContentTypes), `.${extension} must handle only ${identifier}`);
    const types = declarations.filter(type => type.UTTypeIdentifier === identifier);
    requireThat(types.length === 1, `Missing or duplicate declaration for ${identifier}`);
    const tags = types[0].UTTypeTagSpecification;
    requireThat(same([extension], tags?.["public.filename-extension"]), `Incorrect extension tags for ${identifier}`);
    requireThat(tags?.["public.mime-type"] === undefined, `Ambiguous MIME tag for ${identifier}`);
  }
  console.log("macOS handles only .xianpu and .xianpupack via StringNote's private type identifiers.");
} catch (error) {
  console.error(`Invalid macOS document associations: ${error.message}`);
  process.exitCode = 1;
}
