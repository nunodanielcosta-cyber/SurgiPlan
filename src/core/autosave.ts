/**
 * Gravação automática do plano no próprio navegador (IndexedDB), para recuperar o trabalho se o
 * separador fechar ou o computador bloquear. Guarda só o último plano; nada sai do computador.
 */
const DB = 'surgiplan';
const STORE = 'autosave';
const KEY = 'last';

export interface AutosaveInfo {
  saved: string;
  description: string;
  operations: number;
  bytes: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB indisponível'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export async function writeAutosave(info: Omit<AutosaveInfo, 'bytes'>, buf: Uint8Array): Promise<void> {
  await tx('readwrite', (s) => s.put({ info: { ...info, bytes: buf.byteLength }, buf }, KEY));
}

export async function readAutosaveInfo(): Promise<AutosaveInfo | null> {
  try {
    const r = await tx<{ info: AutosaveInfo } | undefined>('readonly', (s) => s.get(KEY));
    return r?.info ?? null;
  } catch {
    return null;
  }
}

export async function readAutosave(): Promise<Uint8Array | null> {
  const r = await tx<{ buf: Uint8Array } | undefined>('readonly', (s) => s.get(KEY));
  return r?.buf ?? null;
}

export async function clearAutosave(): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(KEY));
  } catch {
    /* sem armazenamento */
  }
}

/** Assinatura simples do trabalho feito: muda quando há uma operação nova, desfeita ou uma nota. */
export function workSignature(s: { history: { undone: boolean }[]; notes: unknown[]; structDefs: unknown[]; measurements: unknown[] }): string {
  return [s.history.length, s.history.filter((h) => h.undone).length, s.notes.length, s.structDefs.length, s.measurements.length].join('/');
}
