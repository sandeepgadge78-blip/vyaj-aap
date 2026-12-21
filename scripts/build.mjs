// The PWA ships native ES modules, minified via esbuild for ultra-fast cold boot.
import { mkdir, copyFile, cp, readFile, writeFile, access, rm, readdir } from "node:fs/promises";
import { transform } from "esbuild";
import { join } from "node:path";

const dest = "dist";
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const appVersion = String(pkg.version || "3.1.0");
const cacheBase = `vyaj-infinity-cache-v${appVersion.replace(/[^a-zA-Z0-9]+/g, "-")}`;

await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });

const files = [
  "index.html", "privacy.html", "manifest.json",
  "icon.png", "icon-192.png", "icon-512.png", "icon-512-maskable.png",
  "sw.js", "firebase-messaging-sw.js"
];
for (const file of files) await copyFile(file, join(dest, file));

for (const dir of ["css", "src", ".well-known"]) {
  await cp(dir, join(dest, dir), {
    recursive: true,
    filter: (srcPath) => !/[\\/]package\.json$/.test(srcPath)
  });
}

async function minifyDir(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      await minifyDir(full);
    } else if (/\.(m?js|css)$/.test(e.name)) {
      const code = await readFile(full, "utf8");
      const loader = e.name.endsWith(".css") ? "css" : "js";
      const out = await transform(code, { loader, minify: true, keepNames: true, target: "es2022" });
      await writeFile(full, out.code, "utf8");
    }
  }
}
await minifyDir(join(dest, "src"));
await minifyDir(join(dest, "css"));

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
if (!coreMatch) throw new Error("Could not locate CORE_ASSETS block in sw.js");
for (const [, p] of coreMatch[1].matchAll(/["']\.\/([^"']+)["']/g)) await access(join(dest, p));
for (const icon of rawManifest.icons) await access(join(dest, String(icon.src).split("?")[0]));
console.log(`Static PWA packaged & esbuild-minified (dist/, v${appVersion}, cache=${cacheTag}).`);
