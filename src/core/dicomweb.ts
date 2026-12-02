/**
 * Cliente DICOMweb (QIDO-RS, WADO-RS, STOW-RS) para o PACS do hospital
 * (ex.: Orthanc com o plugin DICOMweb, dcm4chee, Google Healthcare API…).
 * O servidor tem de permitir CORS para a origem da aplicação.
 */

export interface DicomWebConfig {
  /** URL base do serviço DICOMweb, ex.: https://pacs.hospital/dicom-web */
  baseUrl: string;
  /** token (Bearer) ou credenciais "utilizador:palavra-passe" (Basic) */
  auth?: string;
  fetchFn?: typeof fetch;
}

export interface StudyRow {
  studyUID: string;
  patientName: string;
  patientID: string;
  date: string;
  description: string;
  accession: string;
  modalities: string;
}
export interface SeriesRow {
  seriesUID: string;
  modality: string;
  description: string;
  number: string;
  instances: number;
}

type DJson = Record<string, { vr: string; Value?: any[] }>;

const val = (o: DJson, tag: string): string => {
  const v = o[tag]?.Value?.[0];
  if (v === undefined || v === null) return '';
  if (typeof v === 'object' && 'Alphabetic' in v) return String(v.Alphabetic);
  return String(v);
};
const vals = (o: DJson, tag: string): string => (o[tag]?.Value ?? []).join('\\');

function headers(c: DicomWebConfig, accept?: string): Record<string, string> {
  const h: Record<string, string> = {};
  if (accept) h.Accept = accept;
  if (c.auth) h.Authorization = c.auth.includes(':') && !/^bearer /i.test(c.auth) ? 'Basic ' + btoa(c.auth) : `Bearer ${c.auth.replace(/^bearer /i, '')}`;
  return h;
}

const base = (c: DicomWebConfig) => c.baseUrl.replace(/\/+$/, '');
const F = (c: DicomWebConfig) => c.fetchFn ?? fetch.bind(globalThis);

async function check(r: Response, what: string) {
  if (!r.ok) throw new Error(`${what}: o PACS respondeu ${r.status} ${r.statusText}`);
}

/** QIDO-RS: procura estudos (por ID do doente, nome — aceita * — ou nº de acesso). */
export async function searchStudies(c: DicomWebConfig, q: { patientID?: string; patientName?: string; accession?: string; date?: string; limit?: number }): Promise<StudyRow[]> {
  const p = new URLSearchParams();
  if (q.patientID) p.set('PatientID', q.patientID);
  if (q.patientName) p.set('PatientName', q.patientName);
  if (q.accession) p.set('AccessionNumber', q.accession);
  if (q.date) p.set('StudyDate', q.date);
  p.set('limit', String(q.limit ?? 50));
  p.append('includefield', '00081030');
  p.append('includefield', '00080061');
  const r = await F(c)(`${base(c)}/studies?${p}`, { headers: headers(c, 'application/dicom+json') });
  await check(r, 'Pesquisa de estudos');
  if (r.status === 204) return [];
  const js = (await r.json()) as DJson[];
  return js.map((o) => ({
    studyUID: val(o, '0020000D'),
    patientName: val(o, '00100010').replace(/\^/g, ' ').trim(),
    patientID: val(o, '00100020'),
    date: val(o, '00080020'),
    description: val(o, '00081030'),
    accession: val(o, '00080050'),
    modalities: vals(o, '00080061'),
  }));
}

/** QIDO-RS: séries de um estudo. */
export async function searchSeries(c: DicomWebConfig, studyUID: string): Promise<SeriesRow[]> {
  const r = await F(c)(`${base(c)}/studies/${studyUID}/series?includefield=00201209&includefield=0008103E`, { headers: headers(c, 'application/dicom+json') });
  await check(r, 'Pesquisa de séries');
  if (r.status === 204) return [];
  const js = (await r.json()) as DJson[];
  return js
    .map((o) => ({
      seriesUID: val(o, '0020000E'),
      modality: val(o, '00080060'),
      description: val(o, '0008103E'),
      number: val(o, '00200011'),
      instances: Number(val(o, '00201209')) || 0,
    }))
    .sort((a, b) => b.instances - a.instances);
}

// ---------------------------------------------------------------- multipart
const te = new TextEncoder();

function indexOf(h: Uint8Array, n: Uint8Array, from: number): number {
  outer: for (let i = from; i <= h.length - n.length; i++) {
    for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer;
    return i;
  }
  return -1;
}

/** Divide uma resposta multipart/related nas suas partes (só o corpo de cada parte). */
export function parseMultipart(body: Uint8Array, contentType: string): Uint8Array[] {
  const m = /boundary="?([^";]+)"?/i.exec(contentType);
  if (!m) throw new Error('Resposta multipart sem "boundary".');
  const delim = te.encode('--' + m[1]);
  const parts: Uint8Array[] = [];
  let pos = indexOf(body, delim, 0);
  while (pos >= 0) {
    let start = pos + delim.length;
    // "--" final
    if (body[start] === 45 && body[start + 1] === 45) break;
    // fim dos cabeçalhos da parte
    const hdrEnd = indexOf(body, te.encode('\r\n\r\n'), start);
    if (hdrEnd < 0) break;
    start = hdrEnd + 4;
    const next = indexOf(body, delim, start);
    if (next < 0) break;
    let end = next;
    if (body[end - 2] === 13 && body[end - 1] === 10) end -= 2;
    parts.push(body.slice(start, end));
    pos = next;
  }
  return parts;
}

/** Constrói um corpo multipart/related com ficheiros DICOM (para o STOW-RS). */
export function buildMultipart(files: Uint8Array[], boundary = 'surgiplan-' + Math.random().toString(16).slice(2)): { body: Uint8Array; contentType: string } {
  const chunks: Uint8Array[] = [];
  for (const f of files) {
    chunks.push(te.encode(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`));
    chunks.push(f);
    chunks.push(te.encode('\r\n'));
  }
  chunks.push(te.encode(`--${boundary}--\r\n`));
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const body = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    body.set(c, o);
    o += c.length;
  }
  return { body, contentType: `multipart/related; type="application/dicom"; boundary=${boundary}` };
}

/** WADO-RS: descarrega todas as instâncias de uma série (ficheiros DICOM Part 10). */
export async function retrieveSeries(c: DicomWebConfig, studyUID: string, seriesUID: string, progress: (m: string) => void = () => {}): Promise<ArrayBuffer[]> {
  progress('A descarregar a série do PACS…');
  const accept = 'multipart/related; type="application/dicom"; transfer-syntax=*';
  const r = await F(c)(`${base(c)}/studies/${studyUID}/series/${seriesUID}`, { headers: headers(c, accept) });
  if (r.ok) {
    const ct = r.headers.get('content-type') ?? '';
    const buf = new Uint8Array(await r.arrayBuffer());
    if (/multipart/i.test(ct)) return parseMultipart(buf, ct).map((p) => p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength) as ArrayBuffer);
    return [buf.buffer];
  }
  // alguns servidores só servem instância a instância
  const q = await F(c)(`${base(c)}/studies/${studyUID}/series/${seriesUID}/instances`, { headers: headers(c, 'application/dicom+json') });
  await check(q, 'Lista de instâncias');
  const list = ((await q.json()) as DJson[]).map((o) => val(o, '00080018'));
  const out: ArrayBuffer[] = [];
  for (let i = 0; i < list.length; i++) {
    if (i % 10 === 0) progress(`A descarregar ${i}/${list.length}…`);
    const ri = await F(c)(`${base(c)}/studies/${studyUID}/series/${seriesUID}/instances/${list[i]}`, { headers: headers(c, accept) });
    await check(ri, 'Instância');
    const ct = ri.headers.get('content-type') ?? '';
    const buf = new Uint8Array(await ri.arrayBuffer());
    if (/multipart/i.test(ct)) for (const p of parseMultipart(buf, ct)) out.push(p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength) as ArrayBuffer);
    else out.push(buf.buffer);
  }
  return out;
}

/** STOW-RS: envia objetos DICOM (SEG, RTSTRUCT…) para o PACS. Devolve o número de instâncias aceites. */
export async function storeInstances(c: DicomWebConfig, files: Uint8Array[], studyUID?: string): Promise<{ stored: number; failed: number }> {
  const { body, contentType } = buildMultipart(files);
  const url = studyUID ? `${base(c)}/studies/${studyUID}` : `${base(c)}/studies`;
  const r = await F(c)(url, { method: 'POST', headers: { ...headers(c, 'application/dicom+json'), 'Content-Type': contentType }, body });
  await check(r, 'Envio para o PACS');
  let stored = files.length, failed = 0;
  try {
    const js = (await r.json()) as DJson;
    const ok = js['00081199']?.Value?.length;
    const bad = js['00081198']?.Value?.length;
    if (ok !== undefined) stored = ok;
    if (bad !== undefined) failed = bad;
  } catch {
    /* resposta sem corpo */
  }
  return { stored, failed };
}
