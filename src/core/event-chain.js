// Vyaj Hishob Vahi - Tamper-Evident SHA-256 Audit Hash Chain (src-ts/core/event-chain.ts)
// Layer: core (zero app imports, pure deterministic crypto)
const GENESIS_HASH = "0".repeat(64);
function canonicalize(value) {
    if (typeof value === "bigint")
        return value.toString();
    if (Array.isArray(value))
        return value.map(canonicalize);
    if (value && typeof value === "object") {
        const obj = value;
        return Object.fromEntries(Object.keys(obj)
            .sort()
            .map((k) => [k, canonicalize(obj[k])]));
    }
    return value;
}
export function stableSerialize(value) {
    return JSON.stringify(canonicalize(value));
}
export async function sha256Hex(text) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
        throw new Error("Web Crypto SHA-256 उपलब्ध नाही.");
    }
    const bytes = new TextEncoder().encode(String(text || ""));
    const buf = await subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}
export async function computeEventHash({ seq, prevHash, ts, action, uid, payload }) {
    const body = stableSerialize({
        seq: Number(seq || 0),
        prevHash: String(prevHash || GENESIS_HASH),
        ts: String(ts || ""),
        action: String(action || ""),
        uid: String(uid || ""),
        payload: payload ?? null
    });
    return sha256Hex(body);
}
export async function appendChainedEvent(chain, { action, uid, payload, ts = new Date().toISOString() }) {
    const list = Array.isArray(chain) ? chain : [];
    const last = list.length ? list[list.length - 1] : null;
    const seq = last ? Number(last.seq || 0) + 1 : 1;
    const prevHash = last ? String(last.hash || GENESIS_HASH) : GENESIS_HASH;
    const hash = await computeEventHash({ seq, prevHash, ts, action, uid, payload });
    const entry = {
        seq,
        ts,
        action: String(action || "EVENT"),
        uid: String(uid || ""),
        payload: canonicalize(payload ?? null),
        prevHash,
        hash
    };
    return { entry, chain: [...list, entry] };
}
export async function verifyHashChain(chain) {
    const list = Array.isArray(chain) ? chain : [];
    let expectedPrev = GENESIS_HASH;
    for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        if (!item || typeof item !== "object") {
            return { valid: false, brokenAt: i, reason: "अवैध इव्हेंट नोंद" };
        }
        const expectedSeq = i + 1;
        if (Number(item.seq) !== expectedSeq) {
            return { valid: false, brokenAt: i, reason: `क्रम क्रमांक चुकला (अपेक्षित ${expectedSeq}, आढळला ${item.seq})` };
        }
        if (String(item.prevHash || "") !== expectedPrev) {
            return { valid: false, brokenAt: i, reason: "मागील हॅश लिंक तुटलेली आढळली (Tamper Alert)" };
        }
        const recomputed = await computeEventHash({
            seq: item.seq,
            prevHash: item.prevHash,
            ts: item.ts,
            action: item.action,
            uid: item.uid,
            payload: item.payload
        });
        if (recomputed !== item.hash) {
            return { valid: false, brokenAt: i, reason: `नोंद #${item.seq} मध्ये अनधिकृत बदल आढळला` };
        }
        expectedPrev = item.hash;
    }
    return {
        valid: true,
        length: list.length,
        headHash: list.length ? list[list.length - 1].hash : GENESIS_HASH
    };
}
export { GENESIS_HASH };
