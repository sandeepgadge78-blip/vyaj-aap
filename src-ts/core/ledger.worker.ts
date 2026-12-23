// व्याज Infinity X - Dedicated Financial Web Worker (UI Thread 60 FPS ठेवून बॅच गणना व Rust WASM) (src-ts/core/ledger.worker.ts)

import { computeBorrowerLedger } from "./ledger-v16.js";
import type { Borrower } from "../types/domain.js";
import { computeBorrowerLedgersBatchFast, initWasmEngine, sha256HexFast } from "./wasm-engine.js";

export interface WorkerBatchRequest {
  reqId: string;
  type: "FULL_LEDGERS" | "COMPUTE_BATCH" | "SHA256" | "PING";
  borrowers?: Borrower[];
  ym?: string;
  asOfIso?: string;
  text?: string;
}

export interface WorkerBatchResponse {
  reqId: string;
  ok: boolean;
  engine?: "rust-wasm" | "ts-bigint";
  rows?: Array<{
    status: string;
    isLocked: boolean;
    lateDays: number;
    effectivePrincipalPaise: string;
    monthlyInterestPaise: string;
    paidThisMonthPaise: string;
    collectedInMonthPaise: string;
    remainingThisMonthPaise: string;
    pastDuePaise: string;
    lateFeePaise: string;
    totalPayablePaise: string;
  }>;
  hash?: string;
  error?: string;
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
  void initWasmEngine();

  self.addEventListener("message", async (ev: MessageEvent<WorkerBatchRequest>) => {
    const msg = ev.data;
    if (!msg || !msg.reqId) return;

    try {
      if (msg.type === "FULL_LEDGERS") {
        const ledgers = (msg.borrowers || []).map(b => computeBorrowerLedger(b, msg.ym, { asOfIso: msg.asOfIso }));
        self.postMessage({ reqId: msg.reqId, ok: true, ledgers });
        return;
      }
      if (msg.type === "PING") {
        const ready = await initWasmEngine();
        self.postMessage({ reqId: msg.reqId, ok: true, engine: ready ? "rust-wasm" : "ts-bigint" } satisfies WorkerBatchResponse);
        return;
      }

      if (msg.type === "SHA256") {
        const hash = await sha256HexFast(String(msg.text || ""));
        self.postMessage({ reqId: msg.reqId, ok: true, hash } satisfies WorkerBatchResponse);
        return;
      }

      if (msg.type === "COMPUTE_BATCH") {
        const { engine, rows } = await computeBorrowerLedgersBatchFast(
          Array.isArray(msg.borrowers) ? msg.borrowers : [],
          msg.ym,
          { asOfIso: msg.asOfIso }
        );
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
        } satisfies WorkerBatchResponse);
      }
    } catch (err) {
      self.postMessage({
        reqId: msg.reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      } satisfies WorkerBatchResponse);
    }
  });
}
