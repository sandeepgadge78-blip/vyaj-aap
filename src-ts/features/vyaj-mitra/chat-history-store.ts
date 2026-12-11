// VYAJ MITRA AI X (v3.4.0) - Persistent Per-User Chat History Store
// Saves conversations locally per UID so chats survive closing the drawer or reloading the app.
// Security invariant: only serializable message text/role/timestamps are stored; never active financial proposals.

export interface StoredChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  ts: number;
}

export interface ChatSessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredChatMessage[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_PREFIX = "vyaj_mitra_chat_sessions_v1:";
const MAX_SESSIONS = 25;
const MAX_MESSAGES_PER_SESSION = 60;

function getStorage(custom?: StorageLike): StorageLike | null {
  if (custom) return custom;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

function storageKey(uid: string): string {
  const clean = String(uid || "local").trim() || "local";
  return `${STORAGE_PREFIX}${clean}`;
}

export function deriveChatTitle(messages: StoredChatMessage[]): string {
  const firstUser = messages.find((m) => m.role === "user" && m.text.trim().length > 0);
  const raw = (firstUser?.text || "नवीन चॅट").replace(/\s+/g, " ").trim();
  return raw.length > 38 ? `${raw.slice(0, 38)}…` : raw;
}

export function listChatSessions(uid: string, storage?: StorageLike): ChatSessionRecord[] {
  const st = getStorage(storage);
  if (!st) return [];
  try {
    const raw = st.getItem(storageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: ChatSessionRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Partial<ChatSessionRecord>;
      if (typeof rec.id !== "string" || !Array.isArray(rec.messages)) continue;
      const msgs: StoredChatMessage[] = rec.messages
        .filter((m): m is StoredChatMessage => Boolean(m && typeof m.text === "string" && (m.role === "user" || m.role === "assistant")))
        .slice(-MAX_MESSAGES_PER_SESSION)
        .map((m, idx) => ({
          id: typeof m.id === "string" ? m.id : `m_${idx}`,
          role: m.role,
          text: m.text,
          ts: typeof m.ts === "number" ? m.ts : Date.now()
        }));
      valid.push({
        id: rec.id,
        title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : deriveChatTitle(msgs),
        createdAt: typeof rec.createdAt === "number" ? rec.createdAt : Date.now(),
        updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
        messages: msgs
      });
    }
    return valid.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SESSIONS);
  } catch {
    return [];
  }
}

function writeSessions(uid: string, sessions: ChatSessionRecord[], storage?: StorageLike): void {
  const st = getStorage(storage);
  if (!st) return;
  try {
    const trimmed = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SESSIONS);
    st.setItem(storageKey(uid), JSON.stringify(trimmed));
  } catch {
    // ignore quota errors
  }
}

export function saveChatSession(
  uid: string,
  sessionId: string | null,
  messages: StoredChatMessage[],
  storage?: StorageLike
): ChatSessionRecord | null {
  const hasUserMsg = messages.some((m) => m.role === "user" && m.text.trim().length > 0);
  if (!hasUserMsg) return null;

  const now = Date.now();
  const cleanMsgs = messages.slice(-MAX_MESSAGES_PER_SESSION).map((m, idx) => ({
    id: m.id || `m_${idx}`,
    role: m.role,
    text: m.text,
    ts: typeof m.ts === "number" ? m.ts : now
  }));

  const existing = listChatSessions(uid, storage);
  const id = sessionId || `chat_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const idx = existing.findIndex((s) => s.id === id);

  const record: ChatSessionRecord = {
    id,
    title: deriveChatTitle(cleanMsgs),
    createdAt: idx >= 0 ? existing[idx].createdAt : now,
    updatedAt: now,
    messages: cleanMsgs
  };

  if (idx >= 0) {
    existing[idx] = record;
  } else {
    existing.unshift(record);
  }

  writeSessions(uid, existing, storage);
  return record;
}

export function getChatSessionById(
  uid: string,
  sessionId: string,
  storage?: StorageLike
): ChatSessionRecord | null {
  return listChatSessions(uid, storage).find((s) => s.id === sessionId) || null;
}

export function loadLatestChatSession(uid: string, storage?: StorageLike): ChatSessionRecord | null {
  const all = listChatSessions(uid, storage);
  return all.length > 0 ? all[0] : null;
}

export function deleteChatSession(uid: string, sessionId: string, storage?: StorageLike): ChatSessionRecord[] {
  const next = listChatSessions(uid, storage).filter((s) => s.id !== sessionId);
  writeSessions(uid, next, storage);
  return next;
}

export function formatChatTimestampMr(ts: number): string {
  try {
    return new Date(ts).toLocaleString("mr-IN", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace("T", " ");
  }
}