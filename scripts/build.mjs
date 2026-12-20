// The PWA ships native ES modules. Package public files without backend or ledger data.
import { mkdir, copyFile, cp, readFile, writeFile, access, rm } from "node:fs/promises";
import ts from "typescript";
import { join } from "node:path";

const dest = "dist";
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const appVersion = String(pkg.version || "3.1.0");
const cacheBase = `vyaj-infinity-cache-v${appVersion.replace(/[^a-zA-Z0-9]+/g, "-")}`;

await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });

const files = [
  "index.html",
  "privacy.html",
  "manifest.json",
  "icon.png",
  "icon-192.png",
  "icon-512.png",
  "icon-512-maskable.png",
  "sw.js",
  "firebase-messaging-sw.js"
];
for (const file of files) await copyFile(file, join(dest, file));

for (const dir of ["css", "src", ".well-known"]) {
  await cp(dir, join(dest, dir), {
    recursive: true,
    filter: (srcPath) => !srcPath.endsWith(`${dir.includes("/") ? "" : ""}package.json`) && !/[\\/]package\.json$/.test(srcPath)
  });
}

// Compact statement indentation and standalone developer notes in large application modules.
// Use source positions so multiline templates, comments and line numbers survive.
for (const file of ["src/features/cases.js", "src/features/case-intake.js", "src/data/cases-repo.js", "src/case-files/panel.mjs", "src/case-files/reader.mjs",
  "src/features/borrowers.js", "src/features/borrowers-modals.js", "src/features/dashboard.js", "src/features/security-pin.js", "src/features/udhaari.js"]) {
  const path = join(dest, file);
  const source = await readFile(path, "utf8");
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const lines = source.split("\n");
  function compact(node) {
    if (ts.isStatement(node)) {
      for (const comment of ts.getLeadingCommentRanges(source, node.pos) || []) {
        if (comment.kind !== ts.SyntaxKind.SingleLineCommentTrivia) continue;
        const pos = tree.getLineAndCharacterOfPosition(comment.pos);
        if (/^\s*\/\/\s/.test(lines[pos.line]) && !/copyright|license/i.test(lines[pos.line])) lines[pos.line] = "";
      }
      const { line, character } = tree.getLineAndCharacterOfPosition(node.getStart(tree));
      if (character && /^ +$/.test(lines[line].slice(0, character))) lines[line] = lines[line].slice(character);
    }
    ts.forEachChild(node, compact);
  }
  compact(tree);
  await writeFile(path, lines.join("\n"));
}

// Stamp icon URLs while preserving the exact service worker release.
const rawManifest = JSON.parse(await readFile(join(dest, "manifest.json"), "utf8"));
if (Array.isArray(rawManifest.icons)) {
  rawManifest.icons = rawManifest.icons.map((ic) => ({
    ...ic,
    src: `${String(ic.src || "").split("?")[0]}?v=${appVersion}`
  }));
}
await writeFile(join(dest, "manifest.json"), JSON.stringify(rawManifest, null, 2) + "\n", "utf8");

const worker = await readFile(join(dest, "sw.js"), "utf8");
const cacheTag = worker.match(/^const CACHE_NAME\s*=\s*["']([^"']+)["'];/m)?.[1];
if (!cacheTag || (cacheTag !== cacheBase && !cacheTag.startsWith(cacheBase + "-r"))) {
  throw new Error("Service worker cache version must match package.json");
}

const coreMatch = worker.match(/const\s+CORE_ASSETS\s*=\s*\[([\s\S]*?)\];/);
if (!coreMatch) {
  throw new Error("Could not locate CORE_ASSETS block in sw.js");
}
for (const [, path] of coreMatch[1].matchAll(/["']\.\/([^"']+)["']/g)) {
  await access(join(dest, path));
}
for (const icon of rawManifest.icons) {
  await access(join(dest, String(icon.src).split("?")[0]));
}
console.log(`Static PWA packaged (dist/, v${appVersion}, cache=${cacheTag}). Precache assets & icons verified.`);
