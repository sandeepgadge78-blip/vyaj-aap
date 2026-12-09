// The PWA ships native ES modules. Package public files without backend or ledger data.
import { mkdir, copyFile, cp, readFile, writeFile, access, rm } from "node:fs/promises";
import { join } from "node:path";

const dest = "dist";
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const appVersion = String(pkg.version || "3.1.0");
const cacheTag = `vyaj-infinity-cache-v${appVersion.replace(/[^a-zA-Z0-9]+/g, "-")}`;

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

// Stamp single-source versioned cache/assets inside dist/ only (keeps git working tree clean)
const rawManifest = JSON.parse(await readFile(join(dest, "manifest.json"), "utf8"));
if (Array.isArray(rawManifest.icons)) {
  rawManifest.icons = rawManifest.icons.map((ic) => ({
    ...ic,
    src: `${String(ic.src || "").split("?")[0]}?v=${appVersion}`
  }));
}
await writeFile(join(dest, "manifest.json"), JSON.stringify(rawManifest, null, 2) + "\n", "utf8");

const worker = await readFile("sw.js", "utf8");
const stampedWorker = worker.replace(
  /const CACHE_NAME\s*=\s*["'][^"']+["'];/,
  `const CACHE_NAME = "${cacheTag}";`
);
await writeFile(join(dest, "sw.js"), stampedWorker, "utf8");

const coreMatch = stampedWorker.match(/const\s+CORE_ASSETS\s*=\s*\[([\s\S]*?)\];/);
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
