// The PWA ships esbuild code-split & tree-shaken ES module chunks for ultra-fast cold boot.
import { mkdir, copyFile, cp, readFile, writeFile, access, rm, readdir } from "node:fs/promises";
import { build as esbuildBundle, transform } from "esbuild";
import { join, relative } from "node:path";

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

for (const dir of ["css", ".well-known"]) {
  await cp(dir, join(dest, dir), {
    recursive: true,
    filter: (srcPath) => !/[\\/]package\.json$/.test(srcPath)
  });
}

await esbuildBundle({
  entryPoints: [
    "src/main.js",
    "src/features/dashboard.js",
    "src/features/borrowers.js",
    "src/features/security-pin.js",
    "src/core/ledger-v16.js",
    "src/core/ledger.worker.js",
    "src/core/background.worker.js",
    "src/case-files/reader.mjs"
  ],
  outdir: join(dest, "src"),
  outbase: "src",
  bundle: true,
  splitting: true,
  format: "esm",
  minify: true,
  keepNames: true,
  target: "es2022",
  chunkNames: "chunks/chunk-[hash]",
  external: ["*.wasm", "node:*"]
});

await mkdir(join(dest, "src/core/wasm"), { recursive: true });
await copyFile("src/core/wasm/vyaj_engine.wasm", join(dest, "src/core/wasm/vyaj_engine.wasm"));

async function minifyCssDir(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      await minifyCssDir(full);
    } else if (e.name.endsWith(".css")) {
      const code = await readFile(full, "utf8");
      const out = await transform(code, { loader: "css", minify: true, target: "es2022" });
      await writeFile(full, out.code, "utf8");
    }
  }
}
await minifyCssDir(join(dest, "css"));

const rawManifest = JSON.parse(await readFile(join(dest, "manifest.json"), "utf8"));
if (Array.isArray(rawManifest.icons)) {
  rawManifest.icons = rawManifest.icons.map((ic) => ({
    ...ic,
    src: `${String(ic.src || "").split("?")[0]}?v=${appVersion}`
  }));
}
await writeFile(join(dest, "manifest.json"), JSON.stringify(rawManifest, null, 2) + "\n", "utf8");

async function listDistSrc(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) await listDistSrc(full, out);
    else if (/\.(m?js|wasm)$/.test(e.name)) out.push("./" + relative(dest, full).replace(/\\/g, "/"));
  }
  return out.sort();
}
const bundledSrcAssets = await listDistSrc(join(dest, "src"));
const staticCoreAssets = [
  "./", "./index.html", "./privacy.html", "./manifest.json",
  "./icon.png", "./icon-192.png", "./icon-512.png", "./icon-512-maskable.png",
  "./css/design-system.css", "./css/themes-enterprise.css", "./css/print-a4.css"
];

let worker = await readFile(join(dest, "sw.js"), "utf8");
const cacheTag = worker.match(/^const CACHE_NAME\s*=\s*["']([^"']+)["'];/m)?.[1];
if (!cacheTag || (cacheTag !== cacheBase && !cacheTag.startsWith(cacheBase + "-r"))) {
  throw new Error("Service worker cache version must match package.json");
}

const coreMatch = worker.match(/const\s+CORE_ASSETS\s*=\s*\[([\s\S]*?)\];/);
if (!coreMatch) throw new Error("Could not locate CORE_ASSETS block in sw.js");
const nextCoreBlock = `const CORE_ASSETS = [\n  ...SDK_ASSETS,\n${[...staticCoreAssets, ...bundledSrcAssets].map((p) => `  "${p}"`).join(",\n")}\n];`;
worker = worker.replace(coreMatch[0], nextCoreBlock);
await writeFile(join(dest, "sw.js"), worker, "utf8");

for (const p of [...staticCoreAssets, ...bundledSrcAssets]) {
  if (p !== "./") await access(join(dest, p.slice(2)));
}
for (const icon of rawManifest.icons) await access(join(dest, String(icon.src).split("?")[0]));
console.log(`Static PWA chunk-bundled & esbuild-minified (dist/, v${appVersion}, chunks=${bundledSrcAssets.length}, cache=${cacheTag}).`);
