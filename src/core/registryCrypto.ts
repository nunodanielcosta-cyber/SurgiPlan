/**
 * Exportar/importar os registos (resultados, seguimento) num ficheiro cifrado com senha
 * (AES-GCM 256, chave PBKDF2-SHA-256 com 250 000 iterações), para juntar casos de vários
 * computadores sem servidor. Formato: "SPREG1" + sal(16) + iv(12) + texto cifrado.
 */
import type { OutcomeRecord } from './outcomes';
import type { FollowUpStore } from './followUp';

export interface RegistryBundle {
  version: 1;
  exported: string;
  outcomes: OutcomeRecord[];
  followUp: FollowUpStore;
}

const MAGIC = new TextEncoder().encode('SPREG1');
const ITER = 250_000;

async function key(password: string, salt: Uint8Array, usage: KeyUsage[]) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, usage);
}

export async function encryptBundle(b: RegistryBundle, password: string): Promise<Uint8Array> {
  if (password.length < 8) throw new Error('A senha deve ter pelo menos 8 caracteres.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await key(password, salt, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify(b))));
  const out = new Uint8Array(MAGIC.length + 28 + ct.length);
  out.set(MAGIC, 0);
  out.set(salt, MAGIC.length);
  out.set(iv, MAGIC.length + 16);
  out.set(ct, MAGIC.length + 28);
  return out;
}

export async function decryptBundle(bytes: Uint8Array, password: string): Promise<RegistryBundle> {
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC[i]) throw new Error('Não é um ficheiro de registo do SurgiPlan.');
  const salt = bytes.slice(MAGIC.length, MAGIC.length + 16);
  const iv = bytes.slice(MAGIC.length + 16, MAGIC.length + 28);
  const k = await key(password, salt, ['decrypt']);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, k, bytes.slice(MAGIC.length + 28));
  } catch {
    throw new Error('Senha errada ou ficheiro danificado.');
  }
  const b = JSON.parse(new TextDecoder().decode(plain));
  if (b?.version !== 1 || !Array.isArray(b.outcomes)) throw new Error('Formato de registo desconhecido.');
  return b as RegistryBundle;
}

/** Junta registos por id (sem duplicados) e exames de seguimento por código+data. */
export function mergeBundles(a: RegistryBundle, b: RegistryBundle): { bundle: RegistryBundle; added: number; addedExams: number } {
  const ids = new Set(a.outcomes.map((r) => r.id));
  const extra = b.outcomes.filter((r) => !ids.has(r.id));
  const fu: FollowUpStore = JSON.parse(JSON.stringify(a.followUp ?? {}));
  let addedExams = 0;
  for (const [code, exams] of Object.entries(b.followUp ?? {})) {
    const cur = (fu[code] ??= []);
    for (const e of exams) if (!cur.some((x) => x.date === e.date)) {
      cur.push(e);
      addedExams++;
    }
    cur.sort((x, y) => x.date.localeCompare(y.date));
  }
  return { bundle: { version: 1, exported: new Date().toISOString(), outcomes: [...a.outcomes, ...extra], followUp: fu }, added: extra.length, addedExams };
}
