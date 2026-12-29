// व्याज Infinity X - Smart Persistent Export Folder (File System Access API + IndexedDB) व Unified File Naming (src-ts/data/export-folder.ts)

const DB_NAME = "vyaj_export_folder_db_v1";
const STORE_NAME = "handles";
const HANDLE_KEY = "default_export_dir";

function openFolderDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
  });
}

async function readStoredHandle(): Promise<any | null> {
  try {
    const db = await openFolderDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      req.onsuccess = () => { db.close(); resolve(req.result || null); };
      req.onerror = () => { db.close(); resolve(null); };
    });
  } catch {
    return null;
  }
}

async function writeStoredHandle(handle: any | null): Promise<void> {
  try {
    const db = await openFolderDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      if (handle) store.put(handle, HANDLE_KEY);
      else store.delete(HANDLE_KEY);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    });
  } catch {
    /* ignore */
  }
}

function getCapacitorFilesystem(): any | null {
  if (typeof window === "undefined") return null;
  const cap = (window as any).Capacitor;
  if (!cap || typeof cap.isNativePlatform !== "function" || !cap.isNativePlatform()) return null;
  return cap.Plugins?.Filesystem || null;
}

export function isNativeAndroidFolderSupported(): boolean {
  return Boolean(getCapacitorFilesystem());
}

export function isDirectoryPickerSupported(): boolean {
  return typeof window !== "undefined" && typeof (window as any).showDirectoryPicker === "function";
}

export function sanitizeExportSegment(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 48);
}

export function buildSmartExportFileName(
  kind: "Backup" | "Excel" | "MasterPDF" | "Passbook" | "Receipt" | "Report",
  label: string,
  ext = ""
): string {
  const cleanLabel = sanitizeExportSegment(label) || "export";
  const suffix = ext ? (ext.startsWith(".") ? ext : `.${ext}`) : "";
  return `vyaj-hishob-${kind.toLowerCase()}-${cleanLabel}${suffix}`;
}

export async function getSavedExportFolderName(): Promise<string> {
  if (!isDirectoryPickerSupported()) return "";
  const handle = await readStoredHandle();
  return handle && typeof handle.name === "string" ? handle.name : "";
}

export async function pickAndSaveExportFolder(): Promise<{
  ok: boolean;
  name?: string;
  unsupported?: boolean;
  cancelled?: boolean;
  error?: string;
}> {
  if (!isDirectoryPickerSupported()) {
    return {
      ok: false,
      unsupported: true,
      error: "हा मोबाईल ब्राउझर थेट फोल्डर लॉक करण्यास परवानगी देत नाही; सर्व फाईल्स आपोआप VyajHishob_ नावाने Downloads मध्ये सेव्ह होतील."
    };
  }
  try {
    const handle = await (window as any).showDirectoryPicker({
      id: "vyaj-hishob-vault",
      mode: "readwrite"
    });
    if (!handle) return { ok: false, cancelled: true };
    await writeStoredHandle(handle);
    return { ok: true, name: String(handle.name || "Selected Folder") };
  } catch (err: any) {
    if (err?.name === "AbortError") return { ok: false, cancelled: true };
    return { ok: false, error: String(err?.message || "फोल्डर निवडता आला नाही.") };
  }
}

export async function clearSavedExportFolder(): Promise<void> {
  await writeStoredHandle(null);
}

export async function saveFileToSelectedFolder(
  fileName: string,
  content: string | Blob,
  mimeType = "application/octet-stream"
): Promise<{ savedToFolder: boolean; folderName?: string }> {
  const capFs = getCapacitorFilesystem();
  if (capFs && typeof capFs.writeFile === "function") {
    try {
      const textData = content instanceof Blob ? await content.text() : String(content);
      await capFs.writeFile({ path: `VyajHishob/${fileName}`, data: textData, directory: "DOCUMENTS", encoding: "utf8", recursive: true });
      return { savedToFolder: true, folderName: "Documents/VyajHishob" };
    } catch {}
  }
  if (!isDirectoryPickerSupported()) return { savedToFolder: false };
  const dirHandle = await readStoredHandle();
  if (!dirHandle) return { savedToFolder: false };

  try {
    if (typeof dirHandle.queryPermission === "function") {
      let perm = await dirHandle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted" && typeof dirHandle.requestPermission === "function") {
        perm = await dirHandle.requestPermission({ mode: "readwrite" });
      }
      if (perm !== "granted") return { savedToFolder: false };
    }
    const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    const data = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    await writable.write(data);
    await writable.close();
    return { savedToFolder: true, folderName: String(dirHandle.name || "Folder") };
  } catch {
    return { savedToFolder: false };
  }
}
