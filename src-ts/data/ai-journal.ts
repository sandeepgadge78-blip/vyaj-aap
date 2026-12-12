import { digest } from "./ai-plan.js";

const statuses = ["reserved", "executing", "unknown", "queued", "failed", "committed"] as const;
type Status = (typeof statuses)[number];
type Operation = {
  ownerId: string;
  borrowerId: string;
  idempotencyKey: string;
  planDigest: string;
  status: Status;
  receiptId?: string;
};
const segment = (s: unknown): s is string =>
  typeof s === "string" && /^[a-zA-Z0-9_.:-]{1,300}$/.test(s) && s !== "." && s !== "..";
export function legacyOperations(uid: string, storage: Pick<Storage, "getItem">) {
  const rows: Operation[] = [];
  let quarantine = 0;
  try {
    if (!uid || uid === "local") throw new Error();
    const list = JSON.parse(storage.getItem("vyaj_mitra_op_journal_v2") ?? "[]");
    if (!Array.isArray(list)) throw new Error();
    const seen = new Set<string>();
    for (const r of list) {
      if (!r || typeof r.ownerId !== "string") {
        quarantine++;
        continue;
      }
      if (r.ownerId !== uid) continue;
      if (
        !segment(r.idempotencyKey) ||
        !segment(r.borrowerId) ||
        !segment(r.planDigest) ||
        (r.receiptId !== undefined && !segment(r.receiptId)) ||
        !statuses.includes(r.status) ||
        seen.has(r.idempotencyKey)
      ) {
        quarantine++;
        continue;
      }
      seen.add(r.idempotencyKey);
      rows.push({
        ownerId: uid,
        borrowerId: r.borrowerId,
        idempotencyKey: r.idempotencyKey,
        planDigest: r.planDigest,
        status: r.status,
        receiptId: r.receiptId,
      });
    }
  } catch {
    quarantine++;
  }
  return { rows, quarantine };
}

// Resolve on transaction completion, including quota/abort failures after a successful request.
function transact<T>(write: boolean, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("vyaj-assistant-v3", 1);
    let blocked = false;
    open.onblocked = () => {
      blocked = true;
      reject(new Error("Close other tabs"));
    };
    open.onerror = () => reject(open.error);
    open.onupgradeneeded = () => open.result.createObjectStore("entries");
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      if (blocked) {
        db.close();
        return;
      }
      try {
        const tx = db.transaction("entries", write ? "readwrite" : "readonly");
        tx.onabort = () => reject(tx.error);
        const req = run(tx.objectStore("entries"));
        tx.oncomplete = () => resolve(req.result);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function reserve(op: Operation) {
  const row = {
    ownerId: op.ownerId,
    borrowerId: op.borrowerId,
    idempotencyKey: op.idempotencyKey,
    planDigest: op.planDigest,
    status: "unknown",
  };
  await transact(true, (s) => s.add(row, ["op", op.ownerId, op.idempotencyKey]));
}
export async function markCommitted(op: Operation) {
  const { ownerId, borrowerId, idempotencyKey, planDigest } = op;
  await transact(true, (s) =>
    s.put({ ownerId, borrowerId, idempotencyKey, planDigest, status: "committed" }, [
      "op",
      ownerId,
      idempotencyKey,
    ]),
  );
}
export async function journal(uid: string) {
  const legacy = legacyOperations(uid, localStorage);
  const current: Operation[] = await transact(false, (s) =>
    s.getAll(IDBKeyRange.bound(["op", uid], ["op", uid, []])),
  );
  for (const r of current) {
    if (
      r?.ownerId !== uid ||
      !segment(r.idempotencyKey) ||
      !segment(r.borrowerId) ||
      !segment(r.planDigest) ||
      !statuses.includes(r.status)
    )
      legacy.quarantine++;
    else legacy.rows.push(r);
  }
  return legacy;
}

type Message = { role: "user" | "assistant"; text: string; ts: number };
export function legacyHistory(uid: string, storage: Pick<Storage, "getItem">) {
  if (!uid || uid === "local" || uid.trim() !== uid) throw new Error("Owner required");
  const source = storage.getItem("vyaj_mitra_chat_sessions_v1:" + uid);
  if (!source || source.length > 4000000) throw new Error("History unavailable");
  const sessions = JSON.parse(source);
  if (!Array.isArray(sessions) || sessions.length > 25) throw new Error("Invalid sessions");
  return sessions.map((session) => {
    if (!segment(session?.id) || !Array.isArray(session.messages) || session.messages.length > 60)
      throw new Error("Invalid session");
    return {
      id: session.id,
      messages: session.messages.map((m: Message) => {
        if (
          !m ||
          !["user", "assistant"].includes(m.role) ||
          typeof m.text !== "string" ||
          m.text.length > 8000 ||
          !Number.isSafeInteger(m.ts)
        )
          throw new Error("Invalid message");
        return { role: m.role, text: m.text, ts: m.ts };
      }),
    };
  });
}
const encode = new TextEncoder();
async function historyKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  if (password.length < 12) throw new Error("Use a longer passphrase");
  const material = await crypto.subtle.importKey("raw", encode.encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function saveHistory(uid: string, password: string, live: () => boolean, messages?: Message[]) {
  if (!live()) throw new Error("Locked");
  const sessions = messages ? [{ id: crypto.randomUUID(), messages }] : legacyHistory(uid, localStorage);
  const checksum = await digest([uid, sessions]);
  const salt = crypto.getRandomValues(new Uint8Array(16)),
    iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await historyKey(password, salt);
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode.encode(uid) },
    key,
    encode.encode(JSON.stringify(sessions)),
  );
  if (!live()) throw new Error("Locked");
  const id = ["history", uid, checksum];
  const existing = await transact(false, (s) => s.get(id));
  if (!live()) throw new Error("Locked");
  if (!existing) await transact(true, (s) => s.add({ version: 1, checksum, salt, iv, data }, id));
  const saved = await transact(false, (s) => s.get(id));
  if (!live() || saved?.checksum !== checksum) throw new Error("History verification failed");
  await decrypt(uid, password, saved);
}
type Sealed = {
  version: number;
  checksum: string;
  salt: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
};
async function decrypt(uid: string, password: string, entry: Sealed) {
  if (entry.version !== 1) throw new Error("Unknown version");
  const key = await historyKey(password, entry.salt);
  const clear = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: entry.iv, additionalData: encode.encode(uid) },
    key,
    entry.data,
  );
  const sessions = JSON.parse(new TextDecoder().decode(clear));
  if ((await digest([uid, sessions])) !== entry.checksum) throw new Error("History mismatch");
  return sessions as Array<{ id: string; messages: Message[] }>;
}
export async function readHistory(uid: string, password: string, live: () => boolean) {
  const rows: Sealed[] = await transact(false, (s) =>
    s.getAll(IDBKeyRange.bound(["history", uid], ["history", uid, []])),
  );
  const messages: Message[] = [];
  for (const row of rows) {
    if (!live()) throw new Error("Locked");
    const sessions = await decrypt(uid, password, row).catch(() => []);
    for (const session of sessions) messages.push(...session.messages);
  }
  if (!live() || !messages.length) throw new Error("No readable history");
  return messages.sort((a, b) => a.ts - b.ts);
}
