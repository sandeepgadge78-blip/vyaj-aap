// व्याज Infinity X - Dedicated Financial Web Worker (UI Thread 60 FPS ठेवून बॅच गणना व Rust WASM) (src-ts/core/ledger.worker.ts)
import { computeBorrowerLedgersBatchFast, initWasmEngine, sha256HexFast } from "./wasm-engine.js";
if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
    void initWasmEngine();
    self.addEventListener("message", async (ev) => {
        const msg = ev.data;
        if (!msg || !msg.reqId)
            return;
        try {
            if (msg.type === "PING") {
                const ready = await initWasmEngine();
                self.postMessage({ reqId: msg.reqId, ok: true, engine: ready ? "rust-wasm" : "ts-bigint" });
                return;
            }
            if (msg.type === "SHA256") {
                const hash = await sha256HexFast(String(msg.text || ""));
                self.postMessage({ reqId: msg.reqId, ok: true, hash });
                return;
            }
            if (msg.type === "COMPUTE_BATCH") {
                const { engine, rows } = await computeBorrowerLedgersBatchFast(Array.isArray(msg.borrowers) ? msg.borrowers : [], msg.ym, { asOfIso: msg.asOfIso });
                self.postMessage({
                    reqId: msg.reqId,
                    ok: true,
                    engine,
                    rows: rows.map((r) => ({
                        status: r.status,
                        isLocked: r.isLocked,
                        lateDays: r.lateDays,
                        effectivePrincipalPaise: r.effectivePrincipalPaise.toString(),
                        monthlyInterestPaise: r.monthlyInterestPaise.toString(),
                        paidThisMonthPaise: r.paidThisMonthPaise.toString(),
                        collectedInMonthPaise: r.collectedInMonthPaise.toString(),
                        remainingThisMonthPaise: r.remainingThisMonthPaise.toString(),
                        pastDuePaise: r.pastDuePaise.toString(),
                        lateFeePaise: r.lateFeePaise.toString(),
                        totalPayablePaise: r.totalPayablePaise.toString()
                    }))
                });
            }
        }
        catch (err) {
            self.postMessage({
                reqId: msg.reqId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
            });
        }
    });
}
