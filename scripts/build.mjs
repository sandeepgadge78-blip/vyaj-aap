// The PWA ships native ES modules. Package public files without backend or ledger data.
import {mkdir,copyFile,cp,readFile,access} from "node:fs/promises";
import {join} from "node:path";
const dest = "dist";
const files = ["index.html","manifest.json","icon.png","sw.js","firebase-messaging-sw.js"];
await mkdir(dest,{recursive:true});
for (const file of files) await copyFile(file,join(dest,file));
for (const dir of ["css", "src", ".well-known"]) await cp(dir,join(dest,dir),{recursive:true});
const worker = await readFile("sw.js","utf8");
const core = worker.split("const CORE_ASSETS = [")[1].split("];")[0];
for (const [,path] of core.matchAll(/["']\.\/([^"']+)["']/g)) await access(join(dest,path));
for (const icon of JSON.parse(await readFile("manifest.json","utf8")).icons) await access(join(dest,icon.src.split("?")[0]));
console.log("Static PWA packaged. Local precache assets and manifest icons verified.");
