export function stableJson(value) {
    return JSON.stringify(value, (_, item) => {
        if (!item || typeof item !== "object" || Array.isArray(item))
            return item;
        return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
    });
}
export function adjustContrast(d) {
    for (let i = 0; i < d.length; i += 4) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const v = g > 215 ? 255 : Math.max(0, Math.min(255, (g - 128) * 1.38 + 128));
        d[i] = d[i + 1] = d[i + 2] = v;
    }
    return d;
}
async function runTask(payload, fallback) {
    if (typeof Worker === "undefined")
        return fallback();
    let worker;
    let timer;
    try {
        const workerUrl = typeof location !== "undefined" && location.protocol.startsWith("http") ? new URL("/src/core/background.worker.js", location.origin) : new URL("./background.worker.js", import.meta.url);
        const task = worker = new Worker(workerUrl, { type: "module" });
        return await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Worker timed out")), 15000);
            task.onmessage = e => {
                if (e.data && typeof e.data === "object" && "__workerError" in e.data) {
                    reject(new Error(String(e.data.__workerError || "Worker failed")));
                }
                else {
                    resolve(e.data);
                }
            };
            task.onerror = task.onmessageerror = () => reject(new Error("Worker unavailable"));
            task.postMessage(payload);
        });
    }
    catch {
        return fallback();
    }
    finally {
        clearTimeout(timer);
        worker?.terminate();
    }
}
export function processPixels(pixels) {
    return runTask({ pixels }, () => adjustContrast(pixels));
}
export function serializeBackup(value, sorted = true) {
    return runTask({ value, sorted }, () => sorted ? stableJson(value) : JSON.stringify(value));
}
