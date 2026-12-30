export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, (item as Record<string, unknown>)[key]]));
  });
}

export function adjustContrast(d: Uint8ClampedArray<ArrayBuffer>) {
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i+1] + 0.114 * d[i+2];
    const v = g > 215 ? 255 : Math.max(0, Math.min(255, (g-128)*1.38+128));
    d[i] = d[i+1] = d[i+2] = v;
  }
  return d;
}

// Short-lived workers hold neither credentials nor a copy of the last backup after completion.
async function runTask<T>(payload: unknown, fallback: () => T): Promise<T> {
  if (typeof Worker === "undefined") return fallback();
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const workerUrl = typeof location !== "undefined" && location.protocol.startsWith("http") ? new URL("/src/core/background.worker.js", location.origin) : new URL("./background.worker.js", import.meta.url);
    const task = worker = new Worker(workerUrl, { type: "module" });
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Worker timed out")), 15000);
      task.onmessage = e => {
        if (e.data && typeof e.data === "object" && "__workerError" in e.data) {
          reject(new Error(String(e.data.__workerError || "Worker failed")));
        } else {
          resolve(e.data);
        }
      };
      task.onerror = task.onmessageerror = () => reject(new Error("Worker unavailable"));
      task.postMessage(payload);
    });
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}

export function processPixels(pixels: Uint8ClampedArray<ArrayBuffer>) {
  return runTask({ pixels }, () => adjustContrast(pixels));
}

export function serializeBackup(value: unknown, sorted = true) {
  return runTask({ value, sorted }, () => sorted ? stableJson(value) : JSON.stringify(value));
}
