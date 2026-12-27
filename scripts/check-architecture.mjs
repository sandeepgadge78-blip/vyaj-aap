import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "src");
const RUN_SYNTAX = process.argv.includes("--syntax");

function walkCodeFiles(dir, exts = [".js", ".mjs"]) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkCodeFiles(full, exts));
    else if (entry.isFile() && exts.some((e) => entry.name.endsWith(e))) out.push(full);
  }
  return out.sort();
}

function walkJs(dir) {
  return walkCodeFiles(dir, [".js"]);
}

function toRel(absPath) {
  return path.relative(ROOT, absPath).replace(/\\/g, "/");
}

function layerOf(rel) {
  if (rel === "src/main.js") return "main";
  const m = rel.match(/^src\/(core|data|ui|guardian|features)\//);
  return m ? m[1] : "other";
}

const errors = [];
const allFiles = walkJs(SRC_DIR);
const graph = new Map();

const ALLOWED_LAYERS = {
  core: new Set(["core"]),
  ui: new Set(["core", "ui"]),
  data: new Set(["core", "data"]),
  guardian: new Set(["core", "data", "ui", "guardian"]),
  features: new Set(["core", "data", "ui", "guardian", "features"]),
  main: new Set(["core", "data", "ui", "guardian", "features", "main"])
};

for (const file of allFiles) {
  const rel = toRel(file);
  const srcLayer = layerOf(rel);
  const code = fs.readFileSync(file, "utf8");
  const deps = [];

  for (const match of code.matchAll(/import\s+(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g)) {
    const resolved = path.resolve(path.dirname(file), match[1]);
    const depRel = toRel(resolved);
    if (!fs.existsSync(resolved)) {
      errors.push(`[MISSING_IMPORT] ${rel} -> ${depRel}`);
      continue;
    }
    deps.push(depRel);
    const dstLayer = layerOf(depRel);
    const allowed = ALLOWED_LAYERS[srcLayer];
    if (allowed && !allowed.has(dstLayer)) {
      errors.push(`[LAYER_VIOLATION] ${rel} (${srcLayer}) must not import ${depRel} (${dstLayer})`);
    }
  }

  for (const match of code.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']\.\.\/core\/firebase\.js["']/g)) {
    const syms = match[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    if (srcLayer === "features" || srcLayer === "guardian") {
      const forbidden = syms.filter((s) => s === "db" || s === "getUserPaths" || s === "FieldValue");
      if (forbidden.length) {
        errors.push(`[FIRESTORE_BOUNDARY] ${rel} (${srcLayer}) must not import Firestore primitives (${forbidden.join(", ")}) directly; route through src/data/`);
      }
    }
  }

  if (srcLayer === "features" || rel === "src/main.js") {
    if (/maybeAutoPostCashbook\s*\([\s\S]{0,260}?kind\s*:\s*["'](?:CREDIT|DEBIT)["']/.test(code)) {
      errors.push(`[CASHBOOK_KIND] ${rel} passes invalid legacy Cashbook kind ("CREDIT"/"DEBIT"); use "borrower", "udhaari", or "udhaari_out"`);
    }
  }
  for (const m of code.matchAll(/window\.open\([^\n;]+\)/g)) {
    if (/["']_blank["']/.test(m[0]) && !/noopener/.test(m[0])) {
      errors.push(`[TABNABBING_RISK] ${rel} calls window.open(..., "_blank") without "noopener,noreferrer"`);
    }
  }

  graph.set(rel, deps);
}

// DFS cycle detection across ESM graph
const color = new Map(); // 0=unvisited, 1=visiting, 2=done
const stack = [];
function dfs(node) {
  color.set(node, 1);
  stack.push(node);
  for (const dep of graph.get(node) || []) {
    const c = color.get(dep) || 0;
    if (c === 1) {
      const cycleStart = stack.indexOf(dep);
      errors.push(`[CIRCULAR_DEP] ${stack.slice(cycleStart).concat(dep).join(" -> ")}`);
    } else if (c === 0) {
      dfs(dep);
    }
  }
  stack.pop();
  color.set(node, 2);
}
for (const node of graph.keys()) {
  if (!color.get(node)) dfs(node);
}

// Verify all src/*.js files exist in sw.js CORE_ASSETS & local CORE_ASSETS exist
const swCode = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
const swAssets = new Set();
const arrayBlock = swCode.match(/const CORE_ASSETS\s*=\s*\[([\s\S]*?)\];/);
if (!arrayBlock) {
  errors.push("[SW_MISSING] Could not find CORE_ASSETS array in sw.js");
} else {
  for (const m of arrayBlock[1].matchAll(/["'](\.[^"']+)["']/g)) {
    const rawAsset = m[1];
    const cleanRel = rawAsset.replace(/^\.\//, "");
    swAssets.add(cleanRel);
    if (rawAsset !== "./" && !fs.existsSync(path.join(ROOT, cleanRel))) {
      errors.push(`[SW_BROKEN_ASSET] sw.js references missing file: ${rawAsset}`);
    }
  }
  for (const f of allFiles) {
    const rel = toRel(f);
    if (!swAssets.has(rel)) {
      errors.push(`[SW_UNTRACKED] Module missing from sw.js CORE_ASSETS: ./${rel}`);
    }
  }
}

// Verify every svgIcon("key") exists in src/ui/icons.js
const iconsCode = fs.readFileSync(path.join(ROOT, "src/ui/icons.js"), "utf8");
const iconDefs = new Set(Array.from(iconsCode.matchAll(/^\s*([a-zA-Z0-9_]+)\s*:/gm)).map((m) => m[1]));
for (const f of allFiles) {
  const rel = toRel(f);
  const code = fs.readFileSync(f, "utf8");
  for (const m of code.matchAll(/svgIcon\(\s*["']([^"']+)["']/g)) {
    if (!iconDefs.has(m[1])) {
      errors.push(`[MISSING_ICON] ${rel} calls svgIcon("${m[1]}") which is not defined in src/ui/icons.js`);
    }
  }
}

if (RUN_SYNTAX) {
  const syntaxTargets = walkCodeFiles(ROOT, [".js", ".mjs", ".cjs"]);
  for (const target of syntaxTargets) {
    try {
      execFileSync(process.execPath, ["--check", target], { stdio: "pipe" });
    } catch (err) {
      errors.push(`[SYNTAX_ERROR] ${toRel(target)}: ${err.stderr?.toString() || err.message}`);
    }
  }
}

const encodingTargets = [
  ...walkCodeFiles(path.join(ROOT, "src-ts"), [".ts"]),
  ...walkCodeFiles(path.join(ROOT, "functions"), [".js"]),
  ...walkCodeFiles(path.join(ROOT, "scripts"), [".js", ".mjs", ".cjs"]),
  ...["index.html", "privacy.html", "manifest.json", "twa-manifest.json", "sw.js", "firestore.rules"]
    .map((f) => path.join(ROOT, f))
    .filter((f) => fs.existsSync(f))
];
for (const target of encodingTargets) {
  const text = fs.readFileSync(target, "utf8");
  if (text.includes("\uFFFD")) {
    errors.push(`[CORRUPT_ENCODING] Replacement character (U+FFFD) found in ${toRel(target)}`);
  }
}

if (errors.length) {
  console.error("Architecture guard FAILED:\n" + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}

console.log(`Architecture guard PASSED: ${allFiles.length} modules verified${RUN_SYNTAX ? " (+ syntax checks)" : ""} (zero cycles, strict DAG, SW & icons complete).`);
