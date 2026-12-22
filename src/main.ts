import { cleanStructure, structureBoxes } from './core/cleanup';
import { registerServiceWorker } from './pwa/register';
import { getLang, initI18n } from './i18n/i18n';
import { describeDevice, detectDevice, initialQuality, loadingFinished, loadingStarted, onTimes, perfReport, recordTime, rememberQuality, rememberThreads, savedThreads, timesTable, type DeviceInfo } from './ui/perf';
import './styles.css';
import { refineToIso } from './core/meshRefine';
import type { MeshData } from './core/surfaceNets';
import { LABELS, LABEL_AIR, LABEL_BONE, LABEL_FAT, LABEL_RECON, LABEL_SKIN, LABEL_SOFT, type LabelDef } from './core/labels';
import { defaultSegParams, type SegParams } from './core/segmentation';
import {
  carveIncision, contourArea, densifyOnSurface, diffLabels, diffVolumeMm3, estimateMidX, length, polylineLength,
  raymarch, redoDiff, regionEdit, sub, undoDiff, type Diff, type EditContext, type PickOptions, type SurfacePoint,
} from './core/edits';
import { percentile, type Vec3, type Volume } from './core/volume';
import type { SeriesSummary } from './core/dicom';
import type { WorkerRequest, WorkerResponse } from './worker/protocol';
import { Viewer3D } from './viewer/viewer3d';
import { SliceView, screenScale, type PickInfo, type Axis } from './viewer/sliceView';
import { PHANTOM_STRUCTURES } from './core/phantom';
import { FlapTool } from './ui/flapTool';
import { FibulaTool } from './ui/fibulaTool';
import { AiTool } from './ui/aiTool';
import { MandibleTool } from './ui/mandibleTool';
import { voxelizeSegments } from './core/mandible';
import { detectNodes, type NodeCandidate } from './core/lymph';
import { AirwayTool } from './ui/airwayTool';
import { LarynxTool } from './ui/larynxTool';
import { RegionsTool } from './ui/regionsTool';
import { QualityTool } from './ui/qualityTool';
import { HeadNeckTool } from './ui/headNeckTool';
import { HeadNeck4Tool } from './ui/headNeck4Tool';
import { AnalysisClient } from './worker/analysisClient';
import { ProceduresTool } from './ui/proceduresTool';
import { ModelTool } from './ui/modelTool';
import { OncologyTool } from './ui/oncologyTool';
import { ReconTool } from './ui/reconTool';
import { HospitalTool } from './ui/hospitalTool';
import { OrTool } from './ui/orTool';
import { FusionTool } from './ui/fusionTool';
import { MirrorTool } from './ui/mirrorTool';
import { ImplantTool } from './ui/implantTool';
import { PanoTool } from './ui/panoTool';
import { PostopTool } from './ui/postopTool';
import { CompareTool } from './ui/compareTool';
import { ChecklistTool } from './ui/checklistTool';
import { CommandPalette } from './ui/commandPalette';
import { initTheme } from './ui/theme';
import { VoiceControl } from './ui/voiceControl';
import { planMetrics } from './core/planCompare';
import { ImageImport, isImageFile } from './ui/imageImport';
import { adaptSegParams } from './core/imageStack';
import { getCaseKind, initShell, revealElement, setCase, setDone, setModeHint, showTab } from './ui/shell';
import { buildVolumeFromSlices } from './core/dicom';
import type { SeriesRefs } from './core/dicom';
import { labelAt as aiLabelAt, type ModelGrid } from './ai/preprocess';
import type { ModelManifest } from './ai/manifest';
import { packPlan, rleDecode, rleEncode, unpackPlan, volumeChecksum } from './core/planFile';
import { clearAutosave, readAutosave, readAutosaveInfo, workSignature, writeAutosave } from './core/autosave';
import {
  assessDiff, defaultColor, MAX_STRUCTURES, prettyName, regionGrow, seedStats, STRUCT_CODE_OFFSET,
  type StructureAlert, type StructureDef,
} from './core/structures';

// ---------------------------------------------------------------- utilidades DOM
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });

function toast(msg: string, ok = false, ms = 4500) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('ok', ok);
  t.classList.remove('hidden');
  clearTimeout((toast as any)._t);
  (toast as any)._t = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------------------------------------------------------------- worker
const worker = new Worker(new URL('./worker/worker.ts', import.meta.url), { type: 'module' });
let reqId = 0;
const pending = new Map<number, { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }>();
let busyCount = 0;

function setBusy(delta: number, msg?: string) {
  busyCount = Math.max(0, busyCount + delta);
  $('busy').classList.toggle('hidden', busyCount === 0);
  if (msg) $('busy-msg').textContent = msg;
}

worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
  const r = ev.data;
  if (r.type === 'progress') {
    $('busy-msg').textContent = r.message;
    return;
  }
  const p = pending.get(r.id);
  if (!p) return;
  pending.delete(r.id);
  if (r.type === 'error') p.reject(new Error(r.message));
  else p.resolve(r);
};

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
function call<T extends WorkerResponse['type']>(
  req: DistributiveOmit<WorkerRequest, 'id'>,
  transfer: Transferable[] = [],
  busyMsg = 'A processar…',
): Promise<Extract<WorkerResponse, { type: T }>> {
  const id = ++reqId;
  setBusy(1, busyMsg);
  const t0 = performance.now();
  return new Promise<WorkerResponse>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...req, id }, transfer);
  })
    .then((r) => {
      const key = req.type === 'mesh' ? `mesh:${req.kind}` : req.type;
      const detail = req.type === 'mesh' ? `${req.ids.length} malha(s)` : req.type === 'dicom' ? `${req.files.length} ficheiros` : '';
      recordTime(key, performance.now() - t0, detail);
      return r;
    })
    .finally(() => setBusy(-1)) as Promise<Extract<WorkerResponse, { type: T }>>;
}

// ---------------------------------------------------------------- estado
type Mode = 'navigate' | 'incision' | 'region' | 'measure' | 'grow' | 'flap' | 'fibula' | 'mandible' | 'brush' | 'pivot' | 'landmark' | 'mirror' | 'implant' | 'arch';
interface HistoryEntry {
  diff: Diff;
  text: string;
  undone: boolean;
}

const state = {
  volume: null as Volume | null,
  labels: null as Uint8Array | null,
  depth: null as Uint16Array | null,
  params: null as SegParams | null,
  defs: LABELS.map((l) => ({ ...l })) as LabelDef[],
  cursor: [0, 0, 0] as Vec3,
  mode: 'navigate' as Mode,
  points: [] as SurfacePoint[],
  history: [] as HistoryEntry[],
  /** notas do plano que não alteram o volume (retalhos simulados, etc.) */
  notes: [] as string[],
  measurements: [] as { a: Vec3; b: Vec3 }[],
  midX: 0,
  files: [] as ArrayBuffer[],
  series: [] as SeriesSummary[],
  clip: [
    { axis: 0 as const, name: 'Sagital', enabled: false, t: 0.5, keepBelow: true },
    { axis: 1 as const, name: 'Coronal', enabled: false, t: 0.5, keepBelow: true },
    { axis: 2 as const, name: 'Axial', enabled: false, t: 0.5, keepBelow: true },
  ],
  wl: { window: 400, level: 40 },
  overlay: 0.35,
  /** estruturas nomeadas (volume de ids) */
  structs: null as Uint8Array | null,
  structDefs: [] as StructureDef[],
  /** distância (mm) e id da estrutura crítica mais próxima, por voxel */
  crit: null as { dist: Float32Array; nearest: Uint8Array } | null,
  protect: null as Uint8Array | null,
  seed: null as Vec3 | null,
  /** identificadores DICOM da série carregada (para SEG/RTSTRUCT/PACS) */
  refs: null as SeriesRefs | null,
  /** pontos de referência no modelo (RA / navegação) */
  landmarks: [] as { name: string; p: Vec3 }[],
};

const STRUCT_MESH_OFFSET = 1000;
const structMeshDef = (s: StructureDef) => ({
  id: STRUCT_MESH_OFFSET + s.id,
  key: 'struct',
  color: s.color,
  opacity: s.opacity,
  visible: s.visible,
  paletteCode: STRUCT_CODE_OFFSET + s.id,
});

const viewer = new Viewer3D($('three'));
const flapTool = new FlapTool({
  viewer,
  ctx: () => editCtx(),
  pick: () => pickOptions(),
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  skinColor: () => state.defs.find((d) => d.id === LABEL_SKIN)!.color,
});
const aiTool = new AiTool({
  volume: () => state.volume,
  bodyBox: () => bodyBox(),
  prepareInput: async (lo, hi, m) => {
    const vol = state.volume!;
    const r = await call<'aiInput'>(
      { type: 'aiInput', lo, hi, spacingZYX: m.spacing, normalization: m.normalization, fallback: state.files.length ? undefined : { ...vol, data: vol.data.slice() } },
      [],
      'A preparar a imagem para a IA…',
    );
    return { input: r.input, grid: r.grid, fromOriginal: r.fromOriginal };
  },
  applyLabels: (grid, labels, m) => applyAiLabels(grid, labels, m),
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
});

/** Caixa LPS dos voxels do corpo (tecidos ≠ 0). */
function bodyBox(): { lo: Vec3; hi: Vec3 } | null {
  const v = state.volume, L = state.labels;
  if (!v || !L) return null;
  const [nx, ny, nz] = v.dims;
  let x0 = nx, y0 = ny, z0 = nz, x1 = -1, y1 = -1, z1 = -1, p = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, p++)
        if (L[p]) {
          if (i < x0) x0 = i; if (i > x1) x1 = i;
          if (j < y0) y0 = j; if (j > y1) y1 = j;
          if (k < z0) z0 = k; if (k > z1) z1 = k;
        }
  if (x1 < 0) return null;
  const w = (a: number, i: number) => v.origin[a] + i * v.spacing[a];
  return { lo: [w(0, x0), w(1, y0), w(2, z0)], hi: [w(0, x1), w(1, y1), w(2, z1)] };
}

/** Resultado da IA (grelha do modelo) → estruturas nomeadas na grelha de trabalho. */
async function applyAiLabels(grid: ModelGrid, labels: Uint8Array, m: ModelManifest): Promise<number> {
  const v = state.volume;
  if (!v || !state.structs) return 0;
  const source = `IA · ${m.name}`;
  // nome de saída de cada classe (filtro e agrupamento do manifesto)
  const keep = m.keepClasses ? new Set(m.keepClasses) : null;
  const outName = new Map<number, string>();
  for (const [k, name] of Object.entries(m.classes)) {
    const c = Number(k);
    if (keep && !keep.has(c)) continue;
    outName.set(c, m.rename?.[c] ?? name);
  }
  // reutiliza estruturas do mesmo modelo (nova execução substitui a anterior)
  const nameToId = new Map<string, number>();
  const reused = new Set<number>();
  for (const d of state.structDefs) if (d.source === source) nameToId.set(d.name, d.id);
  for (let i = 0; i < state.structs.length; i++) {
    const s = state.structs[i];
    if (s && [...nameToId.values()].includes(s)) state.structs[i] = 0;
  }
  const classToStruct = new Map<number, number>();
  const reserved = new Set<number>();
  for (const [c, raw] of outName) {
    const { name } = prettyName(raw);
    let sid = nameToId.get(name);
    if (sid === undefined) {
      if (state.structDefs.length + reserved.size >= MAX_STRUCTURES) continue;
      sid = nextStructId(reserved);
      nameToId.set(name, sid);
    } else reused.add(sid);
    reserved.add(sid);
    classToStruct.set(c, sid);
  }
  const counts = new Map<number, number>();
  const [nx, ny, nz] = v.dims;
  let p = 0;
  for (let k = 0; k < nz; k++) {
    const z = v.origin[2] + k * v.spacing[2];
    for (let j = 0; j < ny; j++) {
      const y = v.origin[1] + j * v.spacing[1];
      for (let i = 0; i < nx; i++, p++) {
        const c = aiLabelAt(grid, labels, v.origin[0] + i * v.spacing[0], y, z);
        if (!c || state.structs[p]) continue;
        const sid = classToStruct.get(c);
        if (sid === undefined) continue;
        state.structs[p] = sid;
        counts.set(sid, (counts.get(sid) ?? 0) + 1);
      }
    }
  }
  // limpeza: ilhas pequenas e buracos fechados (por estrutura, na sua caixa envolvente)
  if (($('ai-clean') as HTMLInputElement | null)?.checked !== false && counts.size) {
    const boxes = structureBoxes(state.structs, v.dims);
    let isl = 0, fill = 0;
    for (const sid of new Set(classToStruct.values())) {
      const b = boxes.get(sid);
      if (!b || !counts.get(sid)) continue;
      const r = cleanStructure(state.structs, v.dims, v.spacing, sid, b);
      counts.set(sid, counts.get(sid)! - r.removedVoxels + r.filledVoxels);
      isl += r.removedIslands;
      fill += r.filledVoxels;
    }
    if (isl || fill) state.notes.push(`IA ${m.name}: limpeza removeu ${isl} ilha(s) e preencheu ${fill} voxel(s) de buracos`);
  }
  const touched: number[] = [];
  for (const [c, sid] of classToStruct) {
    if (touched.includes(sid)) continue;
    const exists = state.structDefs.find((d) => d.id === sid);
    if (!counts.get(sid)) {
      if (exists) {
        state.structDefs = state.structDefs.filter((d) => d.id !== sid);
        viewer.removeMesh(STRUCT_MESH_OFFSET + sid);
      }
      continue;
    }
    if (!exists) {
      const { name, critical } = prettyName(outName.get(c)!);
      state.structDefs.push({ id: sid, name, color: defaultColor(name, sid), visible: true, opacity: 1, critical, marginMm: 5, source });
    }
    touched.push(sid);
  }
  renderStructures();
  renderSlices();
  await remeshStructs(touched);
  await updateCritical();
  remesh([LABEL_SKIN]);
  return touched.length;
}

// ---------------------------------------------------------------- adenopatias (deteção assistida)
const LN_SOURCE = 'deteção assistida de adenopatias';
let lnCandidates: { c: NodeCandidate; sid: number; status: 'pendente' | 'confirmada' }[] = [];

async function detectLymph() {
  const v = state.volume;
  if (!v || !state.labels || !state.depth || !state.structs) return;
  // remove candidatos pendentes anteriores
  for (const x of lnCandidates.filter((x) => x.status === 'pendente')) removeStructure(x.sid);
  lnCandidates = lnCandidates.filter((x) => x.status !== 'pendente');
  const z0 = Number(($('ln-z0') as HTMLInputElement).value), z1 = Number(($('ln-z1') as HTMLInputElement).value);
  setBusy(1, 'A procurar adenopatias…');
  await new Promise((r) => setTimeout(r, 30));
  try {
    const names = new Map(state.structDefs.map((d) => [d.id, d.name]));
    const found = detectNodes(v, state.labels, state.structs, state.depth, names, {
      zMin: Number.isFinite(z0) ? z0 : v.origin[2], zMax: Number.isFinite(z1) ? z1 : v.origin[2] + v.dims[2] * v.spacing[2], midX: state.midX,
    }).slice(0, 25);
    const added: number[] = [];
    for (const c of found) {
      if (state.structDefs.length >= MAX_STRUCTURES) break;
      const sid = nextStructId();
      for (const i of c.voxels) if (!state.structs[i]) state.structs[i] = sid;
      const name = `Adenopatia? nível ${c.level} ${c.side === 'mediano' ? '' : c.side} · ${fmt(c.shortAxisMm, 0)} mm`.replace(/\s+/g, ' ');
      state.structDefs.push({ id: sid, name, color: c.suspicious ? '#c026d3' : '#a78bfa', visible: true, opacity: 1, critical: false, marginMm: 5, source: LN_SOURCE });
      lnCandidates.push({ c, sid, status: 'pendente' });
      added.push(sid);
    }
    renderStructures();
    renderLymph();
    renderSlices();
    await remeshStructs(added);
    remesh([LABEL_SKIN]);
    toast(`${found.length} candidato(s) a adenopatia — confirme ou rejeite cada um.`, true);
  } finally {
    setBusy(-1);
  }
}

function removeStructure(sid: number) {
  if (!state.structs) return;
  for (let i = 0; i < state.structs.length; i++) if (state.structs[i] === sid) state.structs[i] = 0;
  state.structDefs = state.structDefs.filter((d) => d.id !== sid);
  viewer.removeMesh(STRUCT_MESH_OFFSET + sid);
}

function renderLymph() {
  const el = $('ln-list');
  el.innerHTML = '';
  for (const x of lnCandidates) {
    const row = document.createElement('div');
    row.className = 'c' + (x.status === 'confirmada' ? ' ok' : '');
    const c = x.c;
    row.innerHTML =
      `<span>${x.status === 'confirmada' ? '✓ ' : ''}Nível <b>${c.level}</b> ${c.side} · eixo curto ${fmt(c.shortAxisMm, 1)} mm · longo ${fmt(c.longAxisMm, 1)} mm` +
      `${c.reasons.length ? `<br><span class="s">${c.reasons.join(' · ')}</span>` : ''}</span>` +
      (x.status === 'pendente' ? `<button class="btn" title="Confirmar">✓</button><button class="btn" title="Rejeitar">✕</button>` : '<span></span><span></span>');
    row.onclick = (e) => {
      if ((e.target as HTMLElement).tagName === 'BUTTON') return;
      const v = state.volume!;
      setCursor([0, 1, 2].map((a) => Math.round((c.center[a] - v.origin[a]) / v.spacing[a])) as Vec3);
    };
    const btns = row.querySelectorAll('button');
    if (btns.length) {
      btns[0].onclick = () => {
        x.status = 'confirmada';
        const d = state.structDefs.find((s) => s.id === x.sid);
        if (d) d.name = d.name.replace('Adenopatia?', 'Adenopatia');
        state.notes.push(`Adenopatia confirmada · nível ${c.level} ${c.side} · eixo curto ${fmt(c.shortAxisMm, 1)} mm${c.reasons.length ? ` <span class="m">(${c.reasons.join(', ')})</span>` : ''}`);
        renderStructures();
        renderLymph();
        renderLog();
      };
      btns[1].onclick = () => {
        removeStructure(x.sid);
        lnCandidates = lnCandidates.filter((y) => y !== x);
        renderStructures();
        renderLymph();
        renderSlices();
        remesh([LABEL_SKIN]);
      };
    }
    el.appendChild(row);
  }
}

/** Máscara dos voxels das estruturas cujo nome corresponde (null se não houver). */
function structMaskByName(re: RegExp): Uint8Array | null {
  if (!state.structs) return null;
  const ids = new Set(state.structDefs.filter((d) => re.test(d.name)).map((d) => d.id));
  if (!ids.size) return null;
  const m = new Uint8Array(state.structs.length);
  for (let i = 0; i < m.length; i++) if (ids.has(state.structs[i])) m[i] = 1;
  return m;
}

/** Regista uma alteração feita por uma ferramenta (histórico + desfazer + remalhar). Devolve o índice. */
function commitDiff(diff: Diff, text: string): number {
  state.history = state.history.filter((h) => !h.undone);
  if (state.structs && state.structDefs.length) {
    const v = state.volume!;
    const alerts = assessDiff(diff, state.structs, state.crit, state.structDefs, v.spacing[0] * v.spacing[1] * v.spacing[2]);
    if (alerts.length) text += alertsHtml(alerts);
  }
  state.history.push({ diff, text, undone: false });
  afterEdit(diff);
  return state.history.length - 1;
}

const mandibleTool = new MandibleTool({
  viewer,
  ctx: () => editCtx(),
  commit: (d, t) => commitDiff(d, t),
  historyDiff: (i) => (state.history[i] && !state.history[i].undone ? state.history[i].diff : null),
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  mandibleMask: () => structMaskByName(/^mandíbula$/i),
});

const airwayTool = new AirwayTool({
  volume: () => state.volume,
  labels: () => state.labels,
  structs: () => state.structs,
  names: () => new Map(state.structDefs.map((d) => [d.id, d.name])),
  midX: () => state.midX,
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
  redraw: () => drawOverlay(),
  goTo: (p) => {
    const v = state.volume!;
    setCursor([0, 1, 2].map((a) => Math.round((p[a] - v.origin[a]) / v.spacing[a])) as Vec3);
  },
});

const larynxTool = new LarynxTool({
  viewer,
  volume: () => state.volume,
  labels: () => state.labels,
  structs: () => state.structs,
  names: () => new Map(state.structDefs.map((d) => [d.id, d.name])),
  midX: () => state.midX,
  airway: () => airwayTool.report,
  commit: (d, t) => commitDiff(d, t),
  protectMask: () => state.protect,
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  goTo: (p) => {
    const v = state.volume!;
    setCursor([0, 1, 2].map((a) => Math.round((p[a] - v.origin[a]) / v.spacing[a])) as Vec3);
  },
  addStructure: (n, v, o) => addStructure(n, v, o),
  doseAt: (p) => fusionTool.doseAt(p),
  secondary: () => fusionTool.secondaryOnGrid(),
  patientName: () => (state.refs?.study.patientName ?? '').replace(/\^/g, ' '),
});

/** Cria (ou substitui, se overwrite e o nome já existir) uma estrutura com estes voxels. */
async function addStructure(
  name: string,
  voxels: Iterable<number>,
  o: { color?: string; critical?: boolean; opacity?: number; source?: string; overwrite?: boolean } = {},
): Promise<number | null> {
  if (!state.structs) return null;
  let def = o.overwrite ? state.structDefs.find((d) => d.name === name) : undefined;
  if (def) {
    for (let i = 0; i < state.structs.length; i++) if (state.structs[i] === def.id) state.structs[i] = 0;
  } else {
    if (state.structDefs.length >= MAX_STRUCTURES) {
      toast('Número máximo de estruturas atingido.');
      return null;
    }
    def = { id: nextStructId(), name, color: o.color ?? defaultColor(name, state.structDefs.length + 1), visible: true, opacity: o.opacity ?? 1, critical: !!o.critical, marginMm: 5, source: o.source ?? 'manual' };
    state.structDefs.push(def);
  }
  for (const i of voxels) if (!state.structs[i]) state.structs[i] = def.id;
  renderStructures();
  renderSlices();
  await remeshStructs([def.id]);
  if (def.critical) await updateCritical();
  return def.id;
}

const oncologyTool = new OncologyTool({
  viewer,
  volume: () => state.volume,
  ctx: () => editCtx(),
  structs: () => state.structs,
  defs: () => state.structDefs,
  midX: () => state.midX,
  addStructure,
  removeStructure,
  refreshStructure: (id) => {
    renderStructures();
    remeshStructs([id]);
  },
  commit: (d, t) => commitDiff(d, t),
  protectMask: () => state.protect,
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  setBrushMode: () => setMode('brush'),
});

const reconTool = new ReconTool({
  viewer,
  volume: () => state.volume,
  ctx: () => editCtx(),
  structs: () => state.structs,
  defs: () => state.structDefs,
  midX: () => state.midX,
  activeDiffs: () => state.history.filter((h) => !h.undone),
  commit: (d, t) => commitDiff(d, t),
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  redraw: () => drawOverlay(),
  pickPivot: () => setMode('pivot'),
});

const hospitalTool = new HospitalTool({
  viewer,
  volume: () => state.volume,
  structs: () => state.structs,
  defs: () => state.structDefs,
  refs: () => state.refs,
  addStructure: (n, v, o) => addStructure(n, v, o),
  openFiles: async (files) => {
    if (($('hp-target') as HTMLSelectElement).value === 'secondary') {
      await fusionTool.load(files);
      return;
    }
    state.files = files;
    await loadDicom();
  },
  planLog: () => [
    ...state.notes,
    ...[checklistTool.summary(), larynxTool.summary(), regionsTool.summary(), headNeckTool.summary(), headNeck4Tool.summary(), proceduresTool.summary(), modelTool.summary(), qualityTool.summary(), fusionTool.summary(), implantTool.summary(), postopTool.summary(), compareTool.summary()].filter(Boolean),
    ...state.history.filter((h) => !h.undone).map((h) => h.text),
  ],
  structVolume: (id) => structVolumeCm3(id),
  extraSections: () => [['Modelo anatómico do pescoço', modelTool.reportHtml()]],
  toast: (m, ok) => toast(m, ok),
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
});
void hospitalTool;

const LANDMARK_NAMES = ['Násio', 'Ponta do nariz', 'Mento', 'Trago dto.', 'Trago esq.', 'Canto lateral dto.', 'Canto lateral esq.', 'Comissura labial dta.', 'Comissura labial esq.', 'Glabela'];
function renderLandmarkCount() {
  const el = document.getElementById('nav-lm-count');
  if (el) el.textContent = state.landmarks.length ? `${state.landmarks.length} ponto(s)` : '';
}
const orTool = new OrTool({
  viewer,
  steps: () => state.history.map((h) => ({ text: h.text, undone: h.undone })),
  notes: () => state.notes,
  activeCount: () => state.history.filter((h) => !h.undone).length,
  undo: () => undo(),
  redo: () => redo(),
  landmarks: () => state.landmarks,
  clearLandmarks: () => {
    state.landmarks = [];
    renderLandmarkCount();
    drawOverlay();
  },
  setLandmarkMode: (on) => setMode(on ? 'landmark' : 'navigate'),
  patientName: () => (state.refs?.study.patientName ?? '').replace(/\^/g, ' '),
  toast: (m, ok) => toast(m, ok),
  redraw: () => drawOverlay(),
  stepRisk: (k) => modelTool.stepRiskHtml(k > 0 ? (state.history[k - 1]?.diff ?? null) : null),
});
$('nav-lm').onclick = () => {
  setMode('landmark');
  toast('Clique no modelo os pontos de referência, pela ordem em que os vai adquirir.', true);
};
$('nav-lm-clear').onclick = () => {
  state.landmarks = [];
  renderLandmarkCount();
  drawOverlay();
};

const fusionTool = new FusionTool({
  viewer,
  worker: (req, transfer, msg) => call(req, transfer, msg) as Promise<any>,
  volume: () => state.volume,
  primaryFrame: () => state.refs?.study.frameOfReferenceUID ?? '',
  primarySeries: () => state.refs?.seriesUID ?? '',
  structs: () => state.structs,
  defs: () => state.structDefs,
  cursor: () => state.cursor,
  addStructure: (n, v, o) => addStructure(n, v, o),
  render: () => renderSlices(),
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
});

const imageImport = new ImageImport({
  build: async (slices, description, p) => {
    setBusy(1, 'A reconstruir o volume a partir das imagens…');
    let vol: Volume;
    try {
      await new Promise((r) => setTimeout(r, 30));
      vol = buildVolumeFromSlices(slices, Number(($('sel-quality') as HTMLSelectElement).value));
      vol.description = description;
    } finally {
      setBusy(-1);
    }
    state.files = [];
    $('series-row').classList.add('hidden');
    let notes: string[] = [];
    if (p.modality === 'CT') {
      const a = adaptSegParams(defaultSegParams(vol), p.wl, p.ww);
      pendingParams = a.params;
      notes = a.notes;
    }
    await setVolume(vol, undefined, true);
    for (const n of notes) state.notes.push(n);
    state.notes.push('<span class="warnc">Volume reconstruído a partir de imagens não DICOM — tamanhos e densidades aproximados; não usar para medições, guias ou placas.</span>');
    renderLog();
  },
  toast: (m, ok) => toast(m, ok),
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  progress: (m) => ($('busy-msg').textContent = m),
});

const fibulaTool = new FibulaTool({
  viewer,
  worker: (req, transfer, msg) => call(req, transfer, msg) as Promise<any>,
  primarySeries: () => state.refs?.seriesUID ?? '',
  toast: (m, ok) => toast(m, ok),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
});
const logNote = (html: string) => {
  state.notes.push(html);
  renderLog();
};
const cursorWorld = (): Vec3 | null => {
  const v = state.volume;
  return v ? ([0, 1, 2].map((a) => v.origin[a] + state.cursor[a] * v.spacing[a]) as Vec3) : null;
};
const goToWorld = (p: Vec3) => {
  const v = state.volume!;
  setCursor([0, 1, 2].map((a) => Math.max(0, Math.min(v.dims[a] - 1, Math.round((p[a] - v.origin[a]) / v.spacing[a])))) as Vec3);
  drawOverlay();
};
/** Etiquetas antes de qualquer alteração do plano (anatomia pré-operatória). */
function preopLabels(): Uint8Array | null {
  if (!state.labels) return null;
  const l = state.labels.slice();
  const active = state.history.filter((h) => !h.undone);
  for (let i = active.length - 1; i >= 0; i--) undoDiff(l, active[i].diff);
  return l;
}
const mirrorTool = new MirrorTool({
  viewer,
  ctx: () => editCtx(),
  cursorWorld,
  preopLabels,
  addStructure: (n, v, o) => addStructure(n, v, o),
  setMidX: (x) => {
    state.midX = x;
    $('midx').textContent = `x = ${fmt(x)} mm`;
  },
  pickMode: () => setMode('mirror'),
  toast: (m, ok) => toast(m, ok),
  log: logNote,
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  redraw: () => drawOverlay(),
});
const implantTool = new ImplantTool({
  viewer,
  ctx: () => editCtx(),
  checkDeps: () => ({
    structs: state.structs,
    critical: new Map(state.structDefs.filter((d) => d.critical || /nervo|alveolar/i.test(d.name)).map((d) => [d.id, d.name])),
    doseAt: (p) => fusionTool.doseAt(p),
  }),
  pickMode: () => setMode('implant'),
  toast: (m, ok) => toast(m, ok),
  log: logNote,
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  redraw: () => drawOverlay(),
  changed: () => scheduleAutosave(),
});
const panoTool = new PanoTool({
  volume: () => state.volume,
  structs: () => state.structs,
  defs: () => state.structDefs,
  mandibleMask: () => structMaskByName(/^mandíbula/i),
  boneMask: () => null,
  planMask: () => {
    if (!state.labels) return null;
    const active = state.history.filter((h) => !h.undone);
    if (!active.length) return null;
    const m = new Uint8Array(state.labels.length);
    for (const h of active) {
      const d = h.diff;
      for (let q = 0; q < d.indices.length; q++) {
        if (d.after[q] === LABEL_RECON) m[d.indices[q]] = 2;
        else if (d.before[q] === LABEL_BONE && d.after[q] !== LABEL_BONE && m[d.indices[q]] !== 2) m[d.indices[q]] = 1;
      }
    }
    // o que está agora como reconstrução prevalece
    for (let i = 0; i < m.length; i++) if (m[i] && state.labels[i] === LABEL_RECON) m[i] = 2;
    return m;
  },
  planes: () => mandibleTool.planes ?? [],
  implants: () => implantTool.axes(),
  cursorWorld,
  goTo: goToWorld,
  pickMode: () => setMode('arch'),
  toast: (m, ok) => toast(m, ok),
  redraw: () => drawOverlay(),
});
const postopTool = new PostopTool({
  viewer,
  worker: (req, transfer, msg) => call(req, transfer, msg) as Promise<any>,
  volume: () => state.volume,
  labels: () => state.labels,
  primarySeries: () => state.refs?.seriesUID ?? '',
  activeDiffs: () => state.history.filter((h) => !h.undone).map((h) => h.diff),
  planes: () => mandibleTool.planes ?? [],
  fibulaJoints: () => fibulaTool.plan?.joints ?? [],
  implants: () => implantTool.implants,
  hideBone: (hide) => hideBoneLayers(hide),
  render: () => renderSlices(),
  toast: (m, ok) => toast(m, ok),
  log: logNote,
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
});
const goToLPS = (p: Vec3) => {
  const v = state.volume!;
  setCursor([0, 1, 2].map((a) => Math.round((p[a] - v.origin[a]) / v.spacing[a])) as Vec3);
};
const regionsTool = new RegionsTool({
  viewer,
  volume: () => state.volume,
  labels: () => state.labels,
  structs: () => state.structs,
  names: () => new Map(state.structDefs.map((d) => [d.id, d.name])),
  midX: () => state.midX,
  addStructure: (n, v, o) => addStructure(n, v, o),
  exposure: () => larynxTool.expo,
  toast: (m, ok) => toast(m, ok),
  log: logNote,
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  goTo: goToLPS,
});
const qualityTool = new QualityTool({
  viewer,
  volume: () => state.volume,
  labels: () => state.labels,
  structs: () => state.structs,
  names: () => new Map(state.structDefs.map((d) => [d.id, d.name])),
  activeDiffs: () => state.history.filter((h) => !h.undone).map((h) => h.diff),
  addStructure: (n, v, o) => addStructure(n, v, o),
  postOnGrid: () => postopTool.postOnGrid(),
  larynx: () => larynxTool.postopInputs(),
  prefillRegistry: (o) => larynxTool.prefillOutcome(o),
  toast: (m, ok) => toast(m, ok),
  log: logNote,
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
});
const headNeckTool = new HeadNeckTool({
  viewer,
  volume: () => state.volume,
  labels: () => state.labels,
  structs: () => state.structs,
  depth: () => state.depth,
  names: () => new Map(state.structDefs.map((d) => [d.id, d.name])),
  midX: () => state.midX,
  nodes: () => lnCandidates.map((x) => ({ center: x.c.center, longAxisMm: x.c.longAxisMm, side: x.c.side, level: x.c.level, confirmed: x.status === 'confirmada', suspicious: x.c.suspicious })),
  activeDiffs: () => state.history.filter((h) => !h.undone).map((h) => h.diff),
  cursorLPS: () => cursorWorld(),
  regions: () => ({ thyroid: regionsTool.thyroid, oro: regionsTool.oro, parotid: regionsTool.parotid, sino: regionsTool.sino }),
  larynxT: () => larynxTool.stage?.t ?? null,
  runAI: (ids) => aiTool.runModels(ids),
  rerunSino: () => $('sn-run').click(),
  setFibulaSegments: (n) => {
    ($('fb-seg') as HTMLSelectElement).value = String(Math.min(4, n));
  },
  patientName: () => (state.refs?.study.patientName ?? '').replace(/\^/g, ' '),
  addStructure: (n, v, o) => addStructure(n, v, o),
  checklistChanged: () => refreshChecklist(),
  toast: (m, ok) => toast(m, ok),
  log: logNote,
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  goTo: goToLPS,
});
const analysis = new AnalysisClient({
  volume: () => state.volume,
  labels: () => state.labels,
  structs: () => state.structs,
  depth: () => state.depth,
  names: () => new Map(state.structDefs.map((d) => [d.id, d.name])),
  midX: () => state.midX,
  post: () => postopTool.postOnGrid(),
  onTime: (name, ms, where) => recordTime('Análise: ' + name, ms, where),
});
const modelTool = new ModelTool({
  viewer,
  volume: () => state.volume,
  labels: () => state.labels,
  structs: () => state.structs,
  names: () => new Map(state.structDefs.map((d) => [d.id, d.name])),
  midX: () => state.midX,
  cursor: () => cursorWorld(),
  goTo: (p) => goToWorld(p),
  addStructure: (n, v, o) => addStructure(n, v, o),
  toast: (m, ok) => toast(m, ok),
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  log: (html) => {
    state.notes.push(html);
    renderLog();
  },
  analysis,
  activeDiffs: () => state.history.filter((h) => !h.undone).map((h) => h.diff),
  boneMesh: () => viewer.getMeshData(LABEL_BONE),
});
const proceduresTool = new ProceduresTool({
  analysis,
  viewer,
  commit: (d, t) => commitDiff(d, t),
  toast: (m, ok) => toast(m, ok),
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
  goTo: goToLPS,
});
const headNeck4Tool = new HeadNeck4Tool({
  analysis,
  viewer,
  fibulaPlan: () => fibulaTool.plan,
  plate: () => mandibleTool.plate,
  volume: () => state.volume,
  labels: () => state.labels,
  structs: () => state.structs,
  depth: () => state.depth,
  names: () => new Map(state.structDefs.map((d) => [d.id, d.name])),
  midX: () => state.midX,
  activeDiffs: () => state.history.filter((h) => !h.undone).map((h) => h.diff),
  neck: () => headNeckTool.neck,
  bed: () => qualityTool.bed,
  postOnGrid: () => postopTool.postOnGrid(),
  fibula: () => (fibulaTool.plan ? { joints: fibulaTool.plan.joints, radiusMm: (Number(($('fb-diam') as HTMLInputElement).value) || 14) / 2 } : null),
  implants: () => ({ list: implantTool.serialize(), restore: (l) => implantTool.restore(l) }),
  nodes: () => lnCandidates.filter((x) => x.status === 'confirmada' || x.c.suspicious).map((x) => ({ center: x.c.center, shortAxisMm: x.c.shortAxisMm, volumeMm3: x.c.volumeMm3, level: `${x.c.level} ${x.c.side}` })),
  prefillRegistry: (v) => headNeckTool.prefill('esvaziamento cervical', v),
  registryChanged: () => headNeckTool.renderStats(),
  addStructure: (n, v, o) => addStructure(n, v, o),
  reveal: (el) => revealElement(el),
  toast: (m, ok) => toast(m, ok),
  log: logNote,
  busy: (on, msg) => setBusy(on ? 1 : -1, msg),
});
let boneHiddenBefore: Map<number, boolean> | null = null;
function hideBoneLayers(hide: boolean) {
  const ids = [LABEL_BONE, LABEL_RECON];
  if (hide && !boneHiddenBefore) {
    boneHiddenBefore = new Map(ids.map((id) => [id, state.defs.find((d) => d.id === id)!.visible]));
    for (const d of state.defs) if (ids.includes(d.id)) {
      d.visible = false;
      viewer.updateLabel(d);
    }
  } else if (!hide && boneHiddenBefore) {
    for (const d of state.defs) if (boneHiddenBefore.has(d.id)) {
      d.visible = boneHiddenBefore.get(d.id)!;
      viewer.updateLabel(d);
    }
    boneHiddenBefore = null;
  }
  renderLayers();
}
function currentMetrics(name: string) {
    const v = state.volume;
    if (!v || !state.labels) return null;
    const active = state.history.filter((h) => !h.undone);
    const extra: { label: string; value: string }[] = [];
    const fp = fibulaTool.plan;
    if (fp) extra.push({ label: 'Fíbula', value: `${fp.lengths.length} segmento(s) · ${fmt(fp.totalLength, 0)} mm · desvio máx. ${fmt(fp.maxDevMm, 1)} mm` });
    if (mandibleTool.planes) extra.push({ label: 'Osteotomias mandibulares', value: 'definidas' });
    if (implantTool.implants.length) {
      const ok = implantTool.implants.filter((i) => i.check?.status === 'ok').length;
      extra.push({ label: 'Implantes', value: `${implantTool.implants.length} (${ok} sem alertas)` });
    }
    if (mirrorTool.result) extra.push({ label: 'Molde em espelho: em falta', value: `${fmt(mirrorTool.result.missingCm3, 1)} cm³` });
    if (flapTool.simulated) extra.push({ label: 'Retalho local', value: 'simulado' });
    return planMetrics(name, active.map((h) => h.diff), active.map((h) => h.text), v.spacing[0] * v.spacing[1] * v.spacing[2], state.structs,
      new Map(state.structDefs.map((d) => [d.id, { name: d.name, critical: d.critical }])), extra);
  }

const compareTool = new CompareTool({
  metrics: (name) => currentMetrics(name),
  snapshot: () => buildPlan(false),
  restore: (bytes) => openPlan(bytes),
  thumbnail: () => viewer.screenshot(),
  toast: (m, ok) => toast(m, ok),
});
let planSavedToFile = false, reportOpened = false;
const checklistTool = new ChecklistTool(() => {
  const m = state.volume && state.labels ? currentMetrics('atual') : null;
  const recon: string[] = [];
  if (fibulaTool.plan) recon.push(`fíbula (${fibulaTool.plan.lengths.length} segmento(s))`);
  if (mirrorTool.result) recon.push('molde em espelho');
  if (reconTool.reach) recon.push('retalho pediculado');
  if (flapTool.simulated) recon.push('retalho local');
  const kind = getCaseKind();
  return {
    exam: kind,
    segmented: !!state.labels,
    steps: state.history.filter((h) => !h.undone).length,
    criticalDefined: state.structDefs.filter((d) => d.critical).map((d) => d.name),
    criticalHit: (m?.structsHit ?? []).filter((h) => h.critical).map((h) => ({ name: h.name, cm3: h.cm3 })),
    tumor: state.structDefs.some((d) => /tumor/i.test(d.name)),
    marginMm: oncologyTool.marginUsedMm,
    boneRemovedCm3: m ? m.removed.bone : 0,
    reconstruction: recon,
    implants: { total: implantTool.implants.length, warn: implantTool.implants.filter((i) => i.check && i.check.status !== 'ok').length },
    airwayAnalysed: !!airwayTool.report,
    savedToFile: planSavedToFile,
    reportOpened,
    airwayRisk: headNeckTool.airway ? { difficulty: headNeckTool.airway.difficulty, intubation: headNeckTool.airway.intubation, tracheostomy: headNeckTool.airway.tracheostomy.recommended, reasons: headNeckTool.airway.reasons } : null,
  };
});
let checklistTimer: ReturnType<typeof setTimeout> | null = null;
function refreshChecklist() {
  if (checklistTimer) clearTimeout(checklistTimer);
  checklistTimer = setTimeout(() => {
    checklistTimer = null;
    checklistTool.refresh();
  }, 250);
}
const palette = new CommandPalette((m) => toast(m));
const voice = new VoiceControl({
  targets: () => [...state.defs.map((d) => d.name), ...state.structDefs.map((d) => d.name)],
  toast: (m, ok) => toast(m, ok),
  run: (c) => {
    switch (c.cmd) {
      case 'next':
      case 'prev':
      case 'first':
      case 'last': {
        const n = state.history.length, k = state.history.filter((h) => !h.undone).length;
        orTool.go(c.cmd === 'next' ? k + 1 : c.cmd === 'prev' ? k - 1 : c.cmd === 'first' ? 0 : n);
        return `passo ${state.history.filter((h) => !h.undone).length} de ${n}`;
      }
      case 'rotate':
        viewer.orbit(c.dir === 'left' ? -30 : c.dir === 'right' ? 30 : 0, c.dir === 'up' ? -20 : c.dir === 'down' ? 20 : 0);
        return null;
      case 'zoom':
        viewer.dolly(c.dir === 'in' ? 0.75 : 1.33);
        return null;
      case 'view':
        viewer.setView(c.view);
        return null;
      case 'reset':
        if (state.volume) {
          const v = state.volume;
          viewer.frame(v.origin, [0, 1, 2].map((a) => v.origin[a] + (v.dims[a] - 1) * v.spacing[a]) as Vec3);
        }
        return null;
      case 'realistic':
        viewer.setRealistic(c.on);
        return c.on ? 'modo realista' : 'cores por tecido';
      case 'exit':
        orTool.exit();
        return null;
      case 'show': {
        const d = state.defs.find((x) => x.name === c.target);
        if (d) {
          d.visible = c.on;
          viewer.updateLabel(d);
          renderLayers();
        } else {
          const s = state.structDefs.find((x) => x.name === c.target);
          if (!s) return 'não encontrado';
          s.visible = c.on;
          viewer.updateLabel(structMeshDef(s));
          renderStructures();
        }
        return `${c.on ? 'mostrar' : 'esconder'} ${c.target}`;
      }
      default:
        return null;
    }
  },
});


const sliceViews: Record<Axis, SliceView> = {
  axial: new SliceView($('c-axial') as HTMLCanvasElement, 'axial', (ijk, info) => slicePick(ijk, info), (ijk, e) => brushHover('axial', ijk, e)),
  coronal: new SliceView($('c-coronal') as HTMLCanvasElement, 'coronal', (ijk, info) => slicePick(ijk, info), (ijk, e) => brushHover('coronal', ijk, e)),
  sagittal: new SliceView($('c-sagittal') as HTMLCanvasElement, 'sagittal', (ijk, info) => slicePick(ijk, info), (ijk, e) => brushHover('sagittal', ijk, e)),
};

function editCtx(): EditContext | null {
  const v = state.volume;
  if (!v || !state.labels || !state.depth) return null;
  return { labels: state.labels, depth: state.depth, dims: v.dims, spacing: v.spacing, origin: v.origin };
}

// ---------------------------------------------------------------- carregamento
async function loadPhantom() {
  const r = await call<'volume'>({ type: 'phantom', spacing: 1.2 }, [], 'A gerar fantoma…');
  state.files = [];
  state.series = [];
  await setVolume(r.volume, r.structs);
}

async function readFiles(files: File[]) {
  if (!files.length) return;
  // só imagens comuns (JPEG/PNG…): importação como pilha de cortes, com geometria indicada pelo utilizador
  if (files.every(isImageFile)) {
    showTab('exame');
    return imageImport.open(files);
  }
  setBusy(1, `A ler ${files.length} ficheiros…`);
  try {
    state.files = await Promise.all(files.map((f) => f.arrayBuffer()));
  } finally {
    setBusy(-1);
  }
  await loadDicom();
}

async function loadDicom(seriesUID?: string) {
  if (!state.files.length) return;
  // se a página fechar a meio (memória esgotada), a próxima abertura usa uma resolução mais baixa
  loadingStarted(($('sel-quality') as HTMLSelectElement).value);
  try {
    await loadDicomInner(seriesUID);
  } finally {
    loadingFinished();
  }
}

async function loadDicomInner(seriesUID?: string) {
  // envia cópias para poder voltar a escolher outra série
  const copies = state.files.map((b) => b.slice(0));
  const r = await call<'volume'>(
    { type: 'dicom', files: copies, maxVoxels: Number(($('sel-quality') as HTMLSelectElement).value), seriesUID },
    copies,
    'A ler DICOM…',
  );
  state.series = r.series;
  const sel = $('sel-series') as HTMLSelectElement;
  sel.innerHTML = '';
  for (const s of r.series) {
    const o = document.createElement('option');
    o.value = s.uid;
    o.textContent = `${s.modality} · ${s.description || 'sem descrição'} (${s.count})`;
    o.selected = s.uid === r.selected;
    sel.appendChild(o);
  }
  $('series-row').classList.toggle('hidden', r.series.length < 2);
  for (const w of r.warnings) toast(w);
  await setVolume(r.volume);
  state.refs = r.refs ?? null;
  // RTSTRUCT / SEG na mesma pasta: importa como estruturas
  void hospitalTool.importBuffers(state.files, true).catch((e) => toast((e as Error).message));
}

async function setVolume(vol: Volume, structs?: Uint8Array, nonDicom = false) {
  state.volume = vol;
  // também ao reabrir um plano guardado com a imagem
  const isNonDicom = nonDicom || /não DICOM/.test(vol.description);
  $('nondicom-banner').classList.toggle('hidden', !isNonDicom);
  {
    const ext0 = vol.dims.map((d, a) => (d - 1) * vol.spacing[a]);
    setCase({
      name: vol.description || 'Exame',
      detail: `${vol.modality === 'CT' ? 'TAC' : vol.modality === 'MR' ? 'RM' : vol.modality} · ${ext0.map((e) => fmt(e, 0)).join(' × ')} mm · voxel ${fmt(vol.spacing[0], 2)} mm`,
      kind: isNonDicom ? 'nondicom' : /fantoma/i.test(vol.description) ? 'demo' : 'dicom',
    });
  }
  state.refs = null;
  state.landmarks = [];
  state.structs = structs ?? new Uint8Array(vol.data.length);
  state.structDefs = structs
    ? PHANTOM_STRUCTURES.map((p, i) => ({
        id: i + 1, name: p.name, color: defaultColor(p.name, i), visible: true, opacity: 1,
        critical: p.critical, marginMm: 5, source: 'fantoma',
      }))
    : [];
  state.crit = null;
  state.protect = null;
  viewer.clearCustom('onc-');
  reconTool.clear();
  fusionTool.clear();
  state.seed = null;
  renderStructures();
  state.labels = null;
  viewer.setCinematicSource(null, null);
  state.depth = null;
  state.history = [];
  state.notes = [];
  state.measurements = [];
  state.points = [];
  flapTool.center = null;
  flapTool.clear();
  fibulaTool.clear();
  mandibleTool.clear();
  mirrorTool.clear();
  implantTool.clear();
  checklistTool.manual = {};
  planSavedToFile = reportOpened = false;
  panoTool.clear();
  postopTool.clear();
  state.params = pendingParams ?? defaultSegParams(vol);
  pendingParams = null;
  state.cursor = [Math.floor(vol.dims[0] / 2), Math.floor(vol.dims[1] / 2), Math.floor(vol.dims[2] / 2)];
  viewer.clearMeshes();
  viewer.clearOverlay();
  const ext = vol.dims.map((d, a) => (d - 1) * vol.spacing[a]);
  $('vol-info').innerHTML =
    `<b>${vol.description}</b><br>${vol.dims.join(' × ')} voxels · ${fmt(vol.spacing[0], 2)} mm isotrópico<br>` +
    `Campo: ${ext.map((e) => fmt(e, 0)).join(' × ')} mm`;
  fillParamInputs();
  setupWindowPresets();
  renderLog();
  updateSliders();
  renderSlices();
  const hi: Vec3 = [vol.origin[0] + ext[0], vol.origin[1] + ext[1], vol.origin[2] + ext[2]];
  viewer.frame(vol.origin, hi);
  await runSegmentation();
}

// ---------------------------------------------------------------- segmentação
function fillParamInputs() {
  const p = state.params!;
  const set = (id: string, v: number) => (($(id) as HTMLInputElement).value = Number.isFinite(v) ? String(Math.round(v * 10) / 10) : '');
  set('p-body', p.bodyThreshold);
  set('p-bone', p.boneThreshold);
  set('p-fatlo', p.fatLow);
  set('p-fathi', p.fatHigh);
  set('p-skin', p.skinThicknessMm);
  set('p-close', p.closingMm);
  $('seg-hint').textContent =
    state.volume?.modality === 'CT'
      ? 'Valores em unidades Hounsfield (HU).'
      : 'RM: limiares relativos (estimados por Otsu). Na RM o osso cortical não é segmentável por limiar — deixe "Osso" vazio. Ajuste a gordura conforme a ponderação (T1: hiperintensa).';
  ($('btn-segment') as HTMLButtonElement).disabled = false;
}

function readParamInputs(): SegParams {
  const g = (id: string, def: number) => {
    const s = ($(id) as HTMLInputElement).value.trim();
    return s === '' ? def : Number(s);
  };
  return {
    bodyThreshold: g('p-body', state.params!.bodyThreshold),
    boneThreshold: g('p-bone', Number.POSITIVE_INFINITY),
    fatLow: g('p-fatlo', state.params!.fatLow),
    fatHigh: g('p-fathi', Number.POSITIVE_INFINITY),
    skinThicknessMm: g('p-skin', 2.5),
    closingMm: g('p-close', 6),
    preSmooth: state.params!.preSmooth,
  };
}

async function runSegmentation() {
  const vol = state.volume;
  if (!vol) return;
  state.params = readParamInputs();
  const copy: Volume = { ...vol, data: vol.data.slice() };
  try {
    const r = await call<'segmented'>({ type: 'segment', volume: copy, params: state.params }, [copy.data.buffer], 'A segmentar…');
    state.labels = r.labels;
    state.depth = r.depth;
    state.history = [];
    state.midX = estimateMidX(editCtx()!);
    $('midx').textContent = `x = ${fmt(state.midX)} mm`;
    renderLog();
    updateLayerVolumes();
    renderSlices();
    await remesh(state.defs.map((d) => d.id));
    if (state.structDefs.length) {
      await remeshStructs(state.structDefs.map((d) => d.id));
      await updateCritical();
    }
    for (const id of ['btn-stl-all', 'btn-shot', 'btn-reset'] as const) ($(id) as HTMLButtonElement).disabled = false;
    aiTool.onVolume();
    ($('ln-z0') as HTMLInputElement).value = ($('ai-z0') as HTMLInputElement).value;
    ($('ln-z1') as HTMLInputElement).value = ($('ai-z1') as HTMLInputElement).value;
    lnCandidates = [];
    renderLymph();
    airwayTool.report = null;
    $('aw-report').innerHTML = '';
    larynxTool.reset();
    regionsTool.reset();
    headNeckTool.reset();
    headNeck4Tool.reset();
    proceduresTool.reset();
    qualityTool.reset();
  } catch (e) {
    toast(`Erro na segmentação: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------- malhas (com fila)
let meshing = false;
const meshQueue = new Set<number>();

async function remesh(ids: Iterable<number>) {
  // a renderização cinemática lê diretamente o volume e as etiquetas (todas as edições passam por aqui)
  viewer.setCinematicSource(state.volume, state.labels);
  for (const id of ids) meshQueue.add(id);
  if (meshing) return;
  meshing = true;
  try {
    while (meshQueue.size && state.labels && state.volume) {
      const list = [...meshQueue];
      meshQueue.clear();
      const vol = state.volume;
      const labels = state.labels.slice();
      const smoothing = Number(($('p-smooth') as HTMLInputElement).value) || 0;
      const structs = list.includes(LABEL_SKIN) && state.structs ? state.structs.slice() : undefined;
      const r = await call<'meshes'>(
        {
          type: 'mesh', kind: 'tissue', labels, dims: vol.dims, spacing: vol.spacing, origin: vol.origin, ids: list, smoothing,
          structs, visibleStructs: state.structDefs.filter((d) => d.visible).map((d) => d.id),
          refine: refineReq(vol, tissueIso()),
        },
        withHu(structs ? [labels.buffer, structs.buffer] : [labels.buffer]),
        'A gerar malhas 3D…',
      );
      if (vol !== state.volume) break;
      if (r.meshes.some((m) => m.id === LABEL_SKIN)) flapTool.invalidate();
      for (const m of r.meshes) {
        const def = state.defs.find((d) => d.id === m.id)!;
        viewer.setMesh(def, r.refined === false ? subVoxel(m.id, m.mesh, vol) : m.mesh, m.vertexLabels);
        if (m.subvox) noteSubVox(m.id, m.subvox);
      }
    }
  } catch (e) {
    toast(`Erro ao gerar malhas: ${(e as Error).message}`);
  } finally {
    meshing = false;
  }
}

/**
 * Detalhe sub-voxel (TAC): o osso e a superfície do corpo passam para a fronteira de intensidade
 * (limiares da segmentação). Paredes de ressecções simuladas não têm cruzamento e ficam onde estão.
 */
const lastSubVox = new Map<number, { iso?: number; native?: boolean; added?: number; reused?: number; moved: number; total: number; meanShiftMm: number }>();
const subVoxOn = (vol: Volume) => vol.modality === 'CT' && !!($('p-subvox') as HTMLInputElement | null)?.checked;
/** limiares da segmentação para o osso e a superfície do corpo */
function tissueIso(): Record<number, number> {
  const p = state.params, o: Record<number, number> = {};
  if (p && Number.isFinite(p.boneThreshold)) o[LABEL_BONE] = p.boneThreshold;
  if (p && Number.isFinite(p.bodyThreshold)) o[LABEL_SKIN] = p.bodyThreshold;
  return o;
}
/** estruturas vasculares (limiar automático pelo contraste) */
function vesselIds(ids: number[]): number[] {
  return ids.filter((id) => /art[eé]ri|veia|car[oó]tid|jugular|aorta|subcl[aá]v|vertebral|tronco braquio/i.test(state.structDefs.find((d) => d.id === id)?.name ?? ''));
}
// as intensidades vão para o processo de malhas uma vez por volume
const huKeys = new WeakMap<Volume, number>();
let huSentKey = -1, huNext = 1, huPending: Float32Array | null = null;
function refineReq(vol: Volume, iso?: Record<number, number>, auto?: number[]) {
  if (!subVoxOn(vol) || (!iso && !auto?.length)) return undefined;
  let key = huKeys.get(vol);
  if (!key) huKeys.set(vol, (key = huNext++));
  huPending = null;
  if (key !== huSentKey) {
    huPending = vol.data.slice();
    huSentKey = key;
  }
  return { key, hu: huPending ?? undefined, iso, auto };
}
function withHu(t: Transferable[]): Transferable[] {
  const h = huPending;
  huPending = null;
  return h ? [...t, h.buffer] : t;
}
function noteSubVox(id: number, st: { iso?: number; native?: boolean; added?: number; reused?: number; moved: number; total: number; meanShiftMm: number }) {
  lastSubVox.set(id, st);
  const name = id === LABEL_BONE ? 'osso' : id === LABEL_SKIN ? 'corpo' : id >= 1000 ? state.structDefs.find((d) => d.id === id - 1000)?.name ?? 'estrutura' : 'tecido';
  recordTime('subvox', 0, `${name}: ${st.moved}/${st.total} vértices, desvio médio ${st.meanShiftMm.toFixed(2)} mm${st.iso !== undefined ? `, limiar ${st.iso.toFixed(0)} HU` : ''}${st.native ? ', cortes originais' : ''}${st.added ? `, +${st.added} vértices nas zonas curvas` : ''}${st.reused ? `, ${Math.round(st.reused * 100)} % reaproveitado` : ''}`);
}
/** recurso: sem intensidades no processo de malhas (p. ex. reiniciado), ajusta aqui */
function subVoxel(id: number, mesh: MeshData, vol: Volume): MeshData {
  const iso = tissueIso()[id];
  if (!subVoxOn(vol) || iso === undefined || !mesh.positions.length) return mesh;
  huSentKey = -1; // reenviar no próximo pedido
  const r = refineToIso(mesh, vol, { iso });
  noteSubVox(id, { iso, ...r.stats });
  return r.mesh;
}

// ---------------------------------------------------------------- estruturas nomeadas
async function remeshStructs(ids: number[]) {
  const vol = state.volume;
  if (!vol || !state.structs || !ids.length) return;
  const structs = state.structs.slice();
  const tissue = state.labels ? state.labels.slice() : undefined;
  const smoothing = Math.max(0.6, (Number(($('p-smooth') as HTMLInputElement).value) || 0) * 0.8);
  try {
    const r = await call<'meshes'>(
      { type: 'mesh', kind: 'struct', labels: structs, tissue, dims: vol.dims, spacing: vol.spacing, origin: vol.origin, ids, smoothing, refine: refineReq(vol, undefined, vesselIds(ids)) },
      withHu(tissue ? [structs.buffer, tissue.buffer] : [structs.buffer]),
      'A gerar malhas das estruturas…',
    );
    if (vol !== state.volume) return;
    for (const m of r.meshes) {
      const def = state.structDefs.find((d) => d.id === m.id);
      if (def) viewer.setMesh(structMeshDef(def), m.mesh);
      if (m.subvox) noteSubVox(m.id + 1000, m.subvox);
    }
  } catch (e) {
    toast(`Erro ao gerar estruturas: ${(e as Error).message}`);
  }
}

/** Recalcula a máscara de proteção e o mapa de distâncias às estruturas críticas. */
async function updateCritical() {
  const vol = state.volume;
  if (!vol || !state.structs) return;
  const critical = state.structDefs.filter((d) => d.critical).map((d) => d.id);
  const n = state.structs.length;
  const crit = new Set(critical);
  const protect = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (state.structs[i] && crit.has(state.structs[i])) protect[i] = 1;
  state.protect = protect;
  if (!critical.length) {
    state.crit = null;
    return;
  }
  const structs = state.structs.slice();
  const r = await call<'critdist'>(
    { type: 'critdist', structs, critical, maxMm: 40, dims: vol.dims, spacing: vol.spacing, origin: vol.origin },
    [structs.buffer],
    'A calcular distâncias às estruturas críticas…',
  );
  if (vol === state.volume) state.crit = { dist: r.dist, nearest: r.nearest };
  updateToolUI();
}

function structVolumeCm3(id: number): number {
  const vol = state.volume, st = state.structs;
  if (!vol || !st) return 0;
  let c = 0;
  for (let i = 0; i < st.length; i++) if (st[i] === id) c++;
  return (c * vol.spacing[0] * vol.spacing[1] * vol.spacing[2]) / 1000;
}

function renderStructures() {
  const el = $('structs');
  el.innerHTML = '';
  if (!state.structDefs.length) {
    el.innerHTML = '<p class="muted small">Sem estruturas. Importe segmentações NIfTI (ex.: TotalSegmentator) ou use o crescimento de região.</p>';
  }
  for (const d of state.structDefs) {
    const row = document.createElement('div');
    row.className = 'layer struct';
    row.innerHTML = `
      <input type="checkbox" ${d.visible ? 'checked' : ''} title="Mostrar/ocultar">
      <input type="color" class="sw" value="${d.color}" title="Cor">
      <span class="name"><input class="sname" value="${d.name.replace(/"/g, '&quot;')}" title="Nome"><span class="vol">${fmt(structVolumeCm3(d.id), 2)} cm³${d.critical ? ` · margem <input class="margin" type="number" min="0" step="1" value="${d.marginMm}"> mm` : ''}</span></span>
      <label class="crit" title="Estrutura crítica: preservada na dissecção e com alertas"><input type="checkbox" ${d.critical ? 'checked' : ''}>⚠</label>
      <button class="btn stl" title="Remover estrutura">✕</button>`;
    const [vis, col, nameSpan, critLbl, del] = row.children as unknown as HTMLElement[];
    (vis as HTMLInputElement).onchange = () => {
      d.visible = (vis as HTMLInputElement).checked;
      viewer.updateLabel(structMeshDef(d));
      renderSlices();
      remesh([LABEL_SKIN]);
    };
    (col as HTMLInputElement).oninput = () => {
      d.color = (col as HTMLInputElement).value;
      viewer.updateLabel(structMeshDef(d));
      renderSlices();
    };
    (nameSpan.querySelector('.sname') as HTMLInputElement).onchange = (e) => (d.name = (e.target as HTMLInputElement).value);
    const margin = nameSpan.querySelector('.margin') as HTMLInputElement | null;
    if (margin) margin.onchange = () => (d.marginMm = Number(margin.value) || 0);
    (critLbl.querySelector('input') as HTMLInputElement).onchange = (e) => {
      d.critical = (e.target as HTMLInputElement).checked;
      renderStructures();
      updateCritical();
    };
    (del as HTMLButtonElement).onclick = () => {
      if (!state.structs) return;
      for (let i = 0; i < state.structs.length; i++) if (state.structs[i] === d.id) state.structs[i] = 0;
      state.structDefs = state.structDefs.filter((x) => x !== d);
      viewer.removeMesh(STRUCT_MESH_OFFSET + d.id);
      renderStructures();
      renderSlices();
      updateCritical();
      remesh([LABEL_SKIN]);
    };
    el.appendChild(row);
  }
  viewer.setPalette(state.structDefs.map(structMeshDef));
  oncologyTool.refreshLists();
}

function nextStructId(reserved: Set<number> = new Set()): number {
  let id = 1;
  while (state.structDefs.some((d) => d.id === id) || reserved.has(id)) id++;
  return id;
}

async function importNifti(files: File[]) {
  const vol = state.volume;
  if (!vol || !state.structs) {
    toast('Carregue primeiro a TAC/RM do doente.');
    return;
  }
  const list = files.filter((f) => /\.nii(\.gz)?$/i.test(f.name));
  if (!list.length) {
    toast('Nenhum ficheiro .nii / .nii.gz selecionado.');
    return;
  }
  const data = await Promise.all(list.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
  const structs = state.structs.slice();
  const r = await call<'nifti'>(
    {
      type: 'nifti', files: data, structs, nextId: nextStructId(), maxStructures: MAX_STRUCTURES,
      dims: vol.dims, spacing: vol.spacing, origin: vol.origin,
    },
    [...data.map((d) => d.data), structs.buffer],
    'A importar segmentações…',
  );
  state.structs = r.structs;
  for (const a of r.added) {
    const { name, critical } = prettyName(a.rawName);
    state.structDefs.push({ id: a.id, name, color: defaultColor(name, a.id), visible: true, opacity: 1, critical, marginMm: 5, source: a.rawName });
  }
  for (const sk of r.skipped) toast(sk);
  renderStructures();
  renderSlices();
  toast(`${r.added.length} estruturas importadas.`, true);
  await remeshStructs(r.added.map((a) => a.id));
  await updateCritical();
  remesh([LABEL_SKIN]);
}

/** Clique numa vista 2D: no modo "crescimento" define a semente; senão move o cursor. */
/** Cursor do pincel nas vistas 2D (rato ou Apple Pencil a pairar), do tamanho real do pincel. */
function brushHover(axis: Axis, ijk: Vec3 | null, e: PointerEvent) {
  const el = $('brush-cursor');
  if (state.mode !== 'brush' || !ijk || !state.volume) {
    el.classList.add('hidden');
    return;
  }
  const pen = e.pointerType === 'pen';
  const r = oncologyTool.brushRadius(pen && e.pressure > 0 ? e.pressure : 0.5, pen);
  const d = ((2 * r) / state.volume.spacing[0]) * screenScale(sliceViews[axis]);
  el.classList.remove('hidden');
  el.classList.toggle('erase', ($('on-erase') as HTMLInputElement).checked);
  Object.assign(el.style, { width: `${d}px`, height: `${d}px`, left: `${e.clientX - d / 2}px`, top: `${e.clientY - d / 2}px` });
}

let lastBrush: Vec3 | null = null;
function slicePick(ijk: Vec3, info: PickInfo = { pressure: 0.5, pen: false, first: true }) {
  if (state.mode === 'brush') {
    const p = ijk.map((x) => Math.round(x)) as Vec3;
    // traço contínuo: preenche o intervalo entre eventos (movimentos rápidos do lápis ou do dedo)
    const vol = state.volume!;
    const stepVox = Math.max(1, (oncologyTool.brushRadius(info.pressure, info.pen) / vol.spacing[0]) * 0.5);
    if (!info.first && lastBrush) {
      const d = Math.hypot(p[0] - lastBrush[0], p[1] - lastBrush[1], p[2] - lastBrush[2]);
      const n = Math.floor(d / stepVox);
      for (let s = 1; s < n; s++) {
        const t = s / n;
        oncologyTool.paint(lastBrush.map((a, i) => Math.round(a + (p[i] - a) * t)) as Vec3, info.pressure, info.pen);
      }
    }
    oncologyTool.paint(p, info.pressure, info.pen);
    lastBrush = p;
    renderSlices();
    return;
  }
  if (state.mode === 'grow') {
    state.seed = ijk.map((x) => Math.round(x)) as Vec3;
    const st = seedStats(state.volume!, state.seed);
    $('g-info').textContent = `Semente: ${fmt(st.mean, 0)} ± ${fmt(st.sd, 0)} (intensidade local)`;
    previewGrow();
  }
  setCursor(ijk);
}

let growPreview: Int32Array | null = null;
function previewGrow() {
  const vol = state.volume;
  if (!vol || !state.seed) return;
  const tol = Number(($('g-tol') as HTMLInputElement).value) || 80;
  const radius = Number(($('g-radius') as HTMLInputElement).value) || 60;
  const st = seedStats(vol, state.seed);
  growPreview = regionGrow(vol, state.seed, { lo: st.mean - tol, hi: st.mean + tol, maxRadiusMm: radius, occupied: state.structs ?? undefined });
  const cm3 = (growPreview.length * vol.spacing[0] * vol.spacing[1] * vol.spacing[2]) / 1000;
  $('tool-info').textContent = growPreview.length
    ? `Pré-visualização: ${fmt(cm3, 2)} cm³ (${growPreview.length} voxels). Enter = criar estrutura.`
    : 'A semente está fora do intervalo ou numa estrutura já existente.';
  ($('btn-apply') as HTMLButtonElement).disabled = !growPreview.length;
  ($('btn-cancel') as HTMLButtonElement).disabled = false;
  renderSlices();
}

async function applyGrow() {
  if (!growPreview?.length || !state.structs) return;
  if (state.structDefs.length >= MAX_STRUCTURES) {
    toast('Limite de estruturas atingido.');
    return;
  }
  const id = nextStructId();
  for (const i of growPreview) state.structs[i] = id;
  const name = ($('g-name') as HTMLInputElement).value.trim() || `Estrutura ${id}`;
  const critical = ($('g-crit') as HTMLInputElement).checked;
  state.structDefs.push({ id, name, color: defaultColor(name, id), visible: true, opacity: 1, critical, marginMm: 5, source: 'crescimento de região' });
  growPreview = null;
  state.seed = null;
  renderStructures();
  renderSlices();
  await remeshStructs([id]);
  await updateCritical();
  remesh([LABEL_SKIN]);
  toast(`Estrutura "${name}" criada.`, true);
}

function alertsHtml(alerts: StructureAlert[]): string {
  return alerts
    .map((a) =>
      a.severity === 'lesão'
        ? `<div class="alert bad">⛔ ${a.name}: atingida (${fmt(a.injuredMm3 / 1000, 2)} cm³)</div>`
        : `<div class="alert warn">⚠ ${a.name}: a ${fmt(a.minDistMm, 1)} mm (margem ${state.structDefs.find((d) => d.id === a.id)?.marginMm ?? 0} mm)</div>`,
    )
    .join('');
}

/** Estrutura crítica mais próxima de um conjunto de pontos (LPS). */
function nearestCritical(pts: Vec3[]): { name: string; dist: number } | null {
  const vol = state.volume, cd = state.crit;
  if (!vol || !cd) return null;
  let best: { name: string; dist: number } | null = null;
  for (const p of pts) {
    const i = Math.round((p[0] - vol.origin[0]) / vol.spacing[0]);
    const j = Math.round((p[1] - vol.origin[1]) / vol.spacing[1]);
    const k = Math.round((p[2] - vol.origin[2]) / vol.spacing[2]);
    if (i < 0 || j < 0 || k < 0 || i >= vol.dims[0] || j >= vol.dims[1] || k >= vol.dims[2]) continue;
    const idx = i + vol.dims[0] * (j + vol.dims[1] * k);
    const id = cd.nearest[idx];
    if (!id) continue;
    if (!best || cd.dist[idx] < best.dist) best = { name: state.structDefs.find((d) => d.id === id)?.name ?? '?', dist: cd.dist[idx] };
  }
  return best;
}

// ---------------------------------------------------------------- guardar / abrir planos
let pendingParams: SegParams | null = null;

/** JSON não representa Infinity: guardamos como texto. */
const jsonNum = (x: number) => (Number.isFinite(x) ? x : x > 0 ? 'Infinity' : '-Infinity');
const numJson = (x: number | string) => (typeof x === 'number' ? x : x === 'Infinity' ? Infinity : x === '-Infinity' ? -Infinity : Number(x));
const INPUTS_SAVED = [
  'p-smooth', 'i-depth', 'i-top', 'i-bottom', 'r-depth', 'f-type', 'f-radius', 'f-ratio', 'f-angle',
  'fb-diam', 'fb-seg', 'fb-min', 'fb-maxdev', 'fb-offset', 'g-tol', 'g-radius',
];

/** Empacota o estado atual num ficheiro .surgiplan. */
async function buildPlan(includeImage: boolean): Promise<Uint8Array> {
    const vol = state.volume!;
    const p = state.params!;
    const meta = {
      app: 'SurgiPlan',
      version: 1,
      saved: new Date().toISOString(),
      volume: { dims: vol.dims, spacing: vol.spacing, origin: vol.origin, modality: vol.modality, description: vol.description, checksum: volumeChecksum(vol.data) },
      includesImage: includeImage,
      segParams: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, jsonNum(v as number)])),
      inputs: Object.fromEntries(INPUTS_SAVED.map((id) => [id, ($(id) as HTMLInputElement).value])),
      defs: state.defs,
      structDefs: state.structDefs,
      notes: state.notes,
      measurements: state.measurements,
      clip: state.clip,
      wl: state.wl,
      history: state.history.map((h) => ({ text: h.text, undone: h.undone })),
      flap: flapTool.center ? { center: flapTool.center, simulated: flapTool.simulated } : null,
      fibula: fibulaTool.points.length ? { points: fibulaTool.points, planned: !!fibulaTool.plan } : null,
      mandible: mandibleTool.serialize(),
      implants: implantTool.serialize(),
      checklist: checklistTool.serialize(),
      larynx: larynxTool.frame ? larynxTool.serialize() : undefined,
      archPoints: panoTool.points,
      airwayOutcome: airwayTool.outcome(),
      airwayAnalysed: !!airwayTool.report,
      refs: state.refs,
      landmarks: state.landmarks,
    };
    const blocks: Record<string, Uint8Array | Int32Array | Int16Array | Float32Array> = { labels: rleEncode(state.labels!) };
    if (state.structs) blocks.structs = rleEncode(state.structs);
    state.history.forEach((h, i) => {
      blocks[`h${i}i`] = h.diff.indices;
      blocks[`h${i}b`] = h.diff.before;
      blocks[`h${i}a`] = h.diff.after;
    });
    if (includeImage) blocks.image = vol.modality === 'CT' ? Int16Array.from(vol.data, (v) => Math.max(-32768, Math.min(32767, Math.round(v)))) : vol.data;
    return packPlan(meta, blocks);
}

async function savePlan() {
  const vol = state.volume;
  if (!vol || !state.labels) {
    toast('Nada para guardar: carregue uma TAC/RM.');
    return;
  }
  setBusy(1, 'A guardar o plano…');
  try {
    const includeImage = ($('plan-img') as HTMLInputElement).checked;
    const buf = await buildPlan(includeImage);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }));
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    a.download = `plano-${stamp}.surgiplan`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast(`Plano guardado (${fmt(buf.byteLength / 1e6, 1)} MB${includeImage ? ', com imagem' : ''}).`, true);
    planSavedToFile = true;
    refreshChecklist();
  } catch (e) {
    toast(`Erro ao guardar: ${(e as Error).message}`);
  } finally {
    setBusy(-1);
  }
}

async function openPlan(file: File | Uint8Array, recovered = false) {
  setBusy(1, recovered ? 'A recuperar o trabalho…' : 'A abrir o plano…');
  try {
    const bytes = file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
    const { meta, blocks } = await unpackPlan<any>(bytes);
    if (meta.app !== 'SurgiPlan') throw new Error('Ficheiro não reconhecido.');
    const mv = meta.volume;
    const params = Object.fromEntries(Object.entries(meta.segParams).map(([k, v]) => [k, numJson(v as number | string)])) as unknown as SegParams;
    for (const [id, v] of Object.entries(meta.inputs ?? {})) if ($(id)) ($(id) as HTMLInputElement).value = String(v);
    const n = mv.dims[0] * mv.dims[1] * mv.dims[2];
    if (meta.includesImage && blocks.image) {
      const data = blocks.image instanceof Float32Array ? blocks.image : Float32Array.from(blocks.image as Int16Array);
      state.files = [];
      pendingParams = params;
      await setVolume({ dims: mv.dims, spacing: mv.spacing, origin: mv.origin, modality: mv.modality, description: `${mv.description} (do plano)`, data });
    } else {
      const v = state.volume;
      const same = v && v.dims.every((d, i) => d === mv.dims[i]) && v.spacing.every((d, i) => Math.abs(d - mv.spacing[i]) < 1e-4) &&
        v.origin.every((d, i) => Math.abs(d - mv.origin[i]) < 1e-3);
      if (!same) throw new Error(`Este plano é de outra imagem (${mv.description}). Abra primeiro essa série DICOM com a mesma resolução de trabalho, ou guarde o plano com a imagem incluída.`);
      if (volumeChecksum(v!.data) !== mv.checksum) toast('Atenção: a imagem aberta difere ligeiramente da usada no plano.');
      const differs = Object.keys(params).some((k) => (params as any)[k] !== (state.params as any)[k]);
      if (differs || !state.labels) {
        state.params = params;
        fillParamInputs();
        await runSegmentation();
      }
    }
    // restaura o estado
    state.labels!.set(rleDecode(blocks.labels as Uint8Array, n));
    if (blocks.structs) state.structs = rleDecode(blocks.structs as Uint8Array, n);
    state.history = (meta.history ?? []).map((h: { text: string; undone: boolean }, i: number) => ({
      text: h.text,
      undone: h.undone,
      diff: { indices: blocks[`h${i}i`] as Int32Array, before: blocks[`h${i}b`] as Uint8Array, after: blocks[`h${i}a`] as Uint8Array },
    }));
    state.notes = meta.notes ?? [];
    state.measurements = meta.measurements ?? [];
    state.defs = meta.defs ?? state.defs;
    state.structDefs = meta.structDefs ?? [];
    state.clip.forEach((c, i) => Object.assign(c, meta.clip?.[i] ?? {}));
    if (meta.wl) state.wl = meta.wl;
    viewer.setPalette(state.defs);
    for (const d of state.defs) viewer.updateLabel(d);
    renderLayers();
    renderClips();
    applyClipping();
    renderStructures();
    renderLog();
    updateLayerVolumes();
    renderSlices();
    viewer.clearMeshes((id) => id >= STRUCT_MESH_OFFSET);
    await remesh(state.defs.map((d) => d.id));
    await remeshStructs(state.structDefs.map((d) => d.id));
    await updateCritical();
    fibulaTool.clear();
    if (meta.fibula) {
      fibulaTool.points = meta.fibula.points;
      if (meta.fibula.planned) fibulaTool.compute();
    }
    flapTool.clear();
    flapTool.center = null;
    if (meta.flap) {
      flapTool.setCenter(meta.flap.center);
      if (meta.flap.simulated) flapTool.simulate();
    }
    if (meta.mandible) await mandibleTool.restore(meta.mandible);
    implantTool.restore(meta.implants);
    checklistTool.restore(meta.checklist);
    panoTool.points = meta.archPoints ?? [];
    if (meta.refs && !state.refs) state.refs = meta.refs;
    state.landmarks = meta.landmarks ?? [];
    renderLandmarkCount();
    airwayTool.setOutcome(meta.airwayOutcome);
    airwayTool.report = null;
    if (meta.airwayAnalysed) airwayTool.run();
    larynxTool.reset();
    if (meta.larynx) {
      larynxTool.restore(meta.larynx);
      larynxTool.run();
      larynxTool.restore(meta.larynx);
    }
    // as ferramentas recalculadas acima registam notas: repõe as notas guardadas
    state.notes = meta.notes ?? [];
    renderLog();
    drawOverlay();
    updateToolUI();
    autosaveSig = workSignature(state);
    toast(`${recovered ? 'Trabalho recuperado' : 'Plano aberto'} (${new Date(meta.saved).toLocaleString('pt-PT')}).`, true);
  } catch (e) {
    toast(`Não foi possível abrir o plano: ${(e as Error).message}`);
  } finally {
    setBusy(-1);
  }
}

// ---------------------------------------------------------------- gravação automática
let autosaveSig = '';
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let autosaving = false;

/** Agenda a gravação automática quando há trabalho novo (operações, notas, estruturas, medições). */
function scheduleAutosave(delayMs = 4000) {
  if (!state.volume || !state.labels) return;
  const sig = workSignature(state);
  // só há trabalho a proteger depois de uma operação, nota ou medição do utilizador
  if (sig === autosaveSig || !(state.history.length || state.notes.length || state.measurements.length)) return;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => void autosaveNow(), delayMs);
}

async function autosaveNow() {
  autosaveTimer = null;
  if (autosaving || !state.volume || !state.labels) return;
  const sig = workSignature(state);
  if (sig === autosaveSig) return;
  autosaving = true;
  try {
    const buf = await buildPlan(true);
    await writeAutosave({ saved: new Date().toISOString(), description: state.volume.description, operations: state.history.filter((h) => !h.undone).length + state.notes.length }, buf);
    autosaveSig = sig;
    $('st-save').textContent = `${getLang() === 'en' ? 'Autosaved at' : 'Gravado automaticamente às'} ${new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })}`;
  } catch (e) {
    $('st-save').textContent = 'Gravação automática indisponível';
    console.warn('autosave', e);
  } finally {
    autosaving = false;
  }
}

async function showRecovery() {
  const info = await readAutosaveInfo();
  const el = $('wl-recover');
  if (!info) return el.classList.add('hidden');
  el.classList.remove('hidden');
  el.querySelector('.rc-desc')!.textContent = `${info.description} · ${new Date(info.saved).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })} · ${info.operations} operação(ões)`;
}

$('rc-open').onclick = async () => {
  try {
    const buf = await readAutosave();
    if (!buf) throw new Error('não encontrado');
    $('wl-recover').classList.add('hidden');
    await openPlan(buf, true);
  } catch (e) {
    toast(`Não foi possível recuperar: ${(e as Error).message}`);
  }
};
$('rc-discard').onclick = async () => {
  await clearAutosave();
  $('wl-recover').classList.add('hidden');
  toast('Trabalho gravado automaticamente descartado.');
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && autosaveTimer) {
    clearTimeout(autosaveTimer);
    void autosaveNow();
  }
});
void showRecovery();

// ---------------------------------------------------------------- camadas
function renderLayers() {
  const el = $('layers');
  el.innerHTML = '';
  for (const d of state.defs) {
    const row = document.createElement('div');
    row.className = 'layer';
    row.innerHTML = `
      <input type="checkbox" ${d.visible ? 'checked' : ''} title="Mostrar/ocultar">
      <input type="color" class="sw" value="${d.color}" title="Cor">
      <span class="name" title="${d.name}">${d.name}<span class="vol" data-vol="${d.id}"></span></span>
      <input type="range" min="0" max="1" step="0.05" value="${d.opacity}" title="Opacidade">
      <button class="btn stl" title="Exportar STL desta camada">STL</button>`;
    const [vis, col, , op, stl] = row.children as unknown as HTMLInputElement[];
    vis.onchange = () => {
      d.visible = vis.checked;
      viewer.updateLabel(d);
    };
    col.oninput = () => {
      d.color = col.value;
      viewer.updateLabel(d);
    };
    op.oninput = () => {
      d.opacity = Number(op.value);
      viewer.updateLabel(d);
    };
    stl.onclick = () => downloadSTL([d.id], d.key);
    el.appendChild(row);
  }
}

function updateLayerVolumes() {
  const vol = state.volume, labels = state.labels;
  if (!vol || !labels) return;
  const counts = new Float64Array(256);
  for (let i = 0; i < labels.length; i++) counts[labels[i]]++;
  const vv = vol.spacing[0] * vol.spacing[1] * vol.spacing[2];
  for (const d of state.defs) {
    const s = document.querySelector<HTMLElement>(`[data-vol="${d.id}"]`);
    if (s) s.textContent = `${fmt((counts[d.id] * vv) / 1000, 1)} cm³`;
  }
}

function downloadSTL(ids: number[], name: string) {
  const blob = viewer.exportSTL(ids);
  if (!blob) {
    toast('Sem malha para exportar.');
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `surgiplan-${name}.stl`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------------------------------------------------------- planos de corte
function renderClips() {
  const el = $('clips');
  el.innerHTML = '';
  for (const c of state.clip) {
    const row = document.createElement('div');
    row.className = 'clip';
    row.innerHTML = `
      <input type="checkbox" ${c.enabled ? 'checked' : ''}>
      <span>${c.name}</span>
      <input type="range" min="0" max="1" step="0.002" value="${c.t}">
      <button class="btn" title="Inverter lado mantido">⇄</button>`;
    const [en, , sl, flip] = row.children as unknown as HTMLInputElement[];
    en.onchange = () => {
      c.enabled = en.checked;
      applyClipping();
    };
    sl.oninput = () => {
      c.t = Number(sl.value);
      if (!c.enabled) {
        c.enabled = true;
        en.checked = true;
      }
      applyClipping();
    };
    flip.onclick = () => {
      c.keepBelow = !c.keepBelow;
      applyClipping();
    };
    el.appendChild(row);
  }
}

function clipValue(c: (typeof state.clip)[number]): number {
  const v = state.volume!;
  return v.origin[c.axis] + c.t * (v.dims[c.axis] - 1) * v.spacing[c.axis];
}

function applyClipping() {
  if (!state.volume) return;
  viewer.setClipping(state.clip.filter((c) => c.enabled).map((c) => ({ axis: c.axis, value: clipValue(c), keepBelow: c.keepBelow })));
}

function clipTest(p: Vec3): boolean {
  if (!state.volume) return true;
  for (const c of state.clip) {
    if (!c.enabled) continue;
    const v = clipValue(c);
    if (c.keepBelow ? p[c.axis] > v : p[c.axis] < v) return false;
  }
  return true;
}

// ---------------------------------------------------------------- vistas 2D
function setupWindowPresets() {
  const sel = $('sel-wl') as HTMLSelectElement;
  sel.innerHTML = '';
  const vol = state.volume!;
  const presets: [string, number, number][] =
    vol.modality === 'CT'
      ? [['Partes moles', 400, 40], ['Osso', 2200, 450], ['Cérebro', 90, 40], ['Via aérea', 1600, -500]]
      : (() => {
          const lo = percentile(vol.data, 1), hi = percentile(vol.data, 99.5);
          return [['Automática', hi - lo, (hi + lo) / 2], ['Contraste alto', (hi - lo) * 0.6, lo + (hi - lo) * 0.45]] as [string, number, number][];
        })();
  for (const [name, w, l] of presets) {
    const o = document.createElement('option');
    o.textContent = name;
    o.value = `${w},${l}`;
    sel.appendChild(o);
  }
  state.wl = { window: presets[0][1], level: presets[0][2] };
}

function updateSliders() {
  const vol = state.volume;
  if (!vol) return;
  for (const ax of ['axial', 'coronal', 'sagittal'] as Axis[]) {
    const sv = sliceViews[ax];
    const s = $(`s-${ax}`) as HTMLInputElement;
    s.max = String(sv.sliceCount(vol) - 1);
    s.value = String(Math.round(state.cursor[sv.sliceAxis()]));
    const asp = sv.aspect(vol);
    sv.canvas.style.aspectRatio = String(asp);
    const pos = vol.origin[sv.sliceAxis()] + state.cursor[sv.sliceAxis()] * vol.spacing[sv.sliceAxis()];
    $(`pos-${ax}`).textContent = `${['x', 'y', 'z'][sv.sliceAxis()]} = ${fmt(pos, 0)} mm`;
  }
}

let sliceRaf = 0;
function renderSlices() {
  if (sliceRaf) return;
  sliceRaf = requestAnimationFrame(() => {
    sliceRaf = 0;
    const vol = state.volume;
    if (!vol) return;
    const marks = state.points.map((p) => p.p);
    const structColors = new Map<number, [number, number, number]>();
    for (const d of state.structDefs)
      if (d.visible) {
        const c = parseInt(d.color.slice(1), 16);
        structColors.set(d.id, [(c >> 16) & 255, (c >> 8) & 255, c & 255]);
      }
    // pré-visualização do crescimento de região: id temporário 255
    let structs = state.structs;
    if (state.mode === 'grow' && growPreview?.length && structs) {
      structs = structs.slice();
      for (const i of growPreview) structs[i] = 255;
      structColors.set(255, [255, 255, 255]);
    }
    for (const sv of Object.values(sliceViews))
      sv.render({
        volume: vol, labels: state.labels, cursor: state.cursor, window: state.wl.window, level: state.wl.level,
        overlay: state.overlay, marks, structs, structColors, seed: state.mode === 'grow' ? state.seed : null,
        layers: [...fusionTool.layers(), ...postopTool.layers()],
      });
    const fc = document.getElementById('fu-cursor');
    if (fc) fc.textContent = fusionTool.cursorText();
  });
}

let cursorMarkerKey = '';
function setCursor(ijk: Vec3) {
  state.cursor = ijk.map((x) => Math.round(x)) as Vec3;
  updateSliders();
  renderSlices();
  cursorMarkerKey = ijk.join(',');
  drawOverlay();
}

// ---------------------------------------------------------------- ferramentas
function pickOptions(): PickOptions {
  const pickable = new Set(state.defs.filter((d) => d.visible && d.opacity >= 0.5).map((d) => d.id));
  return { pickable, clipTest };
}

function cancelTool() {
  if (state.mode === 'fibula') fibulaTool.clear();
  if (state.mode === 'mandible') mandibleTool.clear();
  if (state.mode === 'flap') {
    flapTool.clear();
    flapTool.center = null;
  }
  state.points = [];
  state.seed = null;
  growPreview = null;
  drawOverlay();
  updateToolUI();
}

function setMode(m: Mode) {
  state.mode = m;
  viewer.setHover(null);
  $('brush-cursor').classList.add('hidden');
  state.points = [];
  state.seed = null;
  growPreview = null;
  document.querySelectorAll<HTMLButtonElement>('.mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  document.querySelectorAll<HTMLElement>('.tool').forEach((t) => t.classList.toggle('hidden', t.dataset.tool !== m));
  $('viewport').classList.toggle('picking', m !== 'navigate' && m !== 'grow');
  setModeHint(m);
  $('slices').classList.toggle('seeding', m === 'grow' || m === 'brush');
  if (m !== 'brush') oncologyTool.stopBrush();
  updateToolUI();
  drawOverlay();
}

function densePath(closed: boolean): SurfacePoint[] {
  const ctx = editCtx();
  if (!ctx || state.points.length < 2) return state.points.slice();
  const pts = closed ? [...state.points, state.points[0]] : state.points;
  return densifyOnSurface(ctx, pts, Math.max(0.5, state.volume!.spacing[0]), pickOptions());
}

function updateToolUI() {
  const n = state.points.length;
  const canApply = (state.mode === 'incision' && n >= 2) || (state.mode === 'region' && n >= 3);
  ($('btn-apply') as HTMLButtonElement).disabled = !canApply;
  ($('btn-cancel') as HTMLButtonElement).disabled = n === 0;
  ($('btn-undo') as HTMLButtonElement).disabled = !state.history.some((h) => !h.undone);
  ($('btn-redo') as HTMLButtonElement).disabled = !state.history.some((h) => h.undone);
  let info = '';
  if (state.mode === 'incision') info = n ? `${n} pontos · comprimento ${fmt(polylineLength(densePath(false)))} mm` : 'Clique na pele para iniciar o traçado.';
  if ((state.mode === 'incision' || state.mode === 'region') && n) {
    // proximidade às estruturas críticas ao longo do traçado e em profundidade
    const depth = Number(($(state.mode === 'incision' ? 'i-depth' : 'r-depth') as HTMLInputElement).value) || 0;
    const pts: Vec3[] = [];
    for (const q of densePath(state.mode === 'region'))
      for (let t = 0; t <= depth; t += 2) pts.push([q.p[0] - q.n[0] * t, q.p[1] - q.n[1] * t, q.p[2] - q.n[2] * t]);
    const nc = nearestCritical(pts);
    if (nc && nc.dist < 40) info += ` · ${nc.dist < 5 ? '⚠ ' : ''}${nc.name} a ${fmt(nc.dist, 1)} mm`;
  }
  if (state.mode === 'region') info = n ? `${n} pontos · área ≈ ${fmt(contourArea(state.points) / 100, 2)} cm²` : 'Clique na superfície para contornar a região.';
  if (state.mode === 'measure') info = n === 1 ? 'Clique no segundo ponto.' : state.measurements.length ? `Última medição: ${fmt(length(sub(state.measurements.at(-1)!.b, state.measurements.at(-1)!.a)))} mm` : '';
  if (state.mode === 'landmark') info = `Clique no modelo o ponto ${state.landmarks.length + 1} (${LANDMARK_NAMES[state.landmarks.length] ?? 'livre'}). Navegar = terminar.`;
  if (state.mode === 'pivot') info = 'Clique na pele no local do pivô do retalho.';
  if (state.mode === 'implant') info = `Clique no osso para colocar o implante ${implantTool.implants.length + 1}. Navegar = terminar.`;
  if (state.mode === 'arch') info = `Clique ao longo da mandíbula, da direita para a esquerda do doente (${panoTool.points.length} ponto(s)). Navegar = terminar.`;
  if (state.mode === 'mirror') info = 'Clique no centro do defeito (lado a reconstruir).';
  if (state.mode === 'brush') info = 'Pincel: clique/arraste nas vistas 2D para contornar o tumor (ou outra estrutura). Navegar = terminar.';
  if (state.mode === 'navigate') info = 'Arraste para rodar, roda do rato para zoom, botão direito para deslocar. Clique na superfície para posicionar os cortes 2D.';
  if (state.mode === 'mandible') {
    const k = mandibleTool.points.length;
    ($('btn-apply') as HTMLButtonElement).disabled = true;
    ($('btn-cancel') as HTMLButtonElement).disabled = k === 0;
    info = k ? `${k} pontos · ${k >= 2 ? 'planos de osteotomia definidos' : 'marque a osteotomia distal'}.` : 'Clique na mandíbula no local da osteotomia proximal.';
  }
  if (state.mode === 'fibula') {
    const k = fibulaTool.points.length;
    ($('btn-apply') as HTMLButtonElement).disabled = k < 2;
    ($('btn-cancel') as HTMLButtonElement).disabled = k === 0;
    info = k ? `${k} pontos no contorno a reconstruir.` + (k >= 2 ? ' Aplicar para planear.' : '') : 'Clique no coto proximal da mandíbula para iniciar o contorno.';
  }
  if (state.mode === 'flap') {
    ($('btn-apply') as HTMLButtonElement).disabled = !flapTool.center;
    ($('btn-cancel') as HTMLButtonElement).disabled = !flapTool.center;
    info = flapTool.center ? (flapTool.simulated ? 'Simulação concluída. Use "Movimento" para animar.' : 'Desenho pronto: Aplicar para simular.') : 'Clique na pele no centro do defeito a reconstruir.';
  }
  if (state.mode === 'grow') {
    ($('btn-apply') as HTMLButtonElement).disabled = !growPreview?.length;
    ($('btn-cancel') as HTMLButtonElement).disabled = !state.seed;
    info = growPreview?.length ? $('tool-info').textContent ?? '' : 'Clique numa vista 2D (axial/coronal/sagital) dentro da estrutura para definir a semente.';
  }
  $('tool-info').textContent = info;
}

function drawOverlay() {
  viewer.clearOverlay();
  const vol = state.volume;
  if (!vol) return;
  // medições
  for (const m of state.measurements) {
    viewer.addPolyline([m.a, m.b], 0xffd84f);
    viewer.addPoints([m.a, m.b], 0xffd84f, 1.2);
    viewer.addLabel([(m.a[0] + m.b[0]) / 2, (m.a[1] + m.b[1]) / 2, (m.a[2] + m.b[2]) / 2], `${fmt(length(sub(m.b, m.a)))} mm`, '#ffd84f');
  }
  // traçado atual
  if (state.points.length) {
    const closed = state.mode === 'region' && state.points.length >= 3;
    const path = densePath(closed);
    viewer.addPolyline(path.map((p) => p.p), state.mode === 'region' ? 0x4fe3ff : 0xff4fd8, false, path.map((p) => p.n));
    viewer.addPoints(state.points.map((p) => p.p), state.mode === 'region' ? 0x4fe3ff : 0xff4fd8);
  }
  // via aérea: membrana cricotiroideia e local de traqueotomia
  state.landmarks.forEach((l, i) => {
    viewer.addPoints([l.p], 0x22d3ee, 1.8);
    viewer.addLabel([l.p[0], l.p[1] - 8, l.p[2]], `${i + 1} ${l.name}`, '#22d3ee');
  });
  for (const o of reconTool.overlay()) {
    if (o.pts.length === 1) viewer.addPoints(o.pts, o.color, 2.2);
    else viewer.addPolyline(o.pts, o.color);
    if (o.label) viewer.addLabel([o.pts[0][0], o.pts[0][1] - 10, o.pts[0][2]], o.label, `#${o.color.toString(16).padStart(6, '0')}`);
  }
  for (const m of airwayTool.markers()) {
    viewer.addPoints([m.p], m.color, 2);
    viewer.addLabel([m.p[0], m.p[1] - 12, m.p[2]], m.label, `#${m.color.toString(16).padStart(6, '0')}`);
  }
  // mandíbula: pontos e planos de osteotomia
  if (mandibleTool.points.length) {
    viewer.addPoints(mandibleTool.points.map((q) => q.p), 0xff3b3b, 1.4);
    for (const l of mandibleTool.overlay()) viewer.addPolyline(l.pts, l.color);
  }
  // contorno da reconstrução com fíbula
  if (fibulaTool.points.length) {
    viewer.addPoints(fibulaTool.points.map((q) => q.p), 0xffb84f);
    if (fibulaTool.plan) viewer.addPolyline(fibulaTool.plan.curve, 0xffffff);
    else if (fibulaTool.points.length >= 2) viewer.addPolyline(fibulaTool.points.map((q) => q.p), 0xffb84f);
  }
  // molde em espelho (plano médio) e arcada da panorâmica
  for (const o of mirrorTool.overlay()) {
    if (o.pts.length === 1) viewer.addPoints(o.pts, o.color, 2);
    else viewer.addPolyline(o.pts, o.color);
  }
  if (panoTool.points.length) {
    viewer.addPoints(panoTool.points, 0xa78bfa, 1.4);
    if (panoTool.points.length >= 2) viewer.addPolyline(panoTool.points, 0xa78bfa);
  }
  // desenho do retalho local
  if (state.mode === 'flap' || flapTool.center) for (const l of flapTool.designLines()) viewer.addPolyline(l.pts, l.color);
  // cursor 2D
  if (cursorMarkerKey) {
    const c = state.cursor;
    viewer.addPoints([[vol.origin[0] + c[0] * vol.spacing[0], vol.origin[1] + c[1] * vol.spacing[1], vol.origin[2] + c[2] * vol.spacing[2]]], 0x50dcff, 1.2);
  }
  renderSlices();
}

function selectedTissues(): Set<number> {
  const s = new Set<number>();
  document.querySelectorAll<HTMLInputElement>('#r-tissues input').forEach((i) => i.checked && s.add(Number(i.value)));
  return s;
}

function renderTissueChecks() {
  const el = $('r-tissues');
  el.innerHTML = '';
  for (const d of state.defs) {
    const l = document.createElement('label');
    l.innerHTML = `<input type="checkbox" value="${d.id}" ${d.id === LABEL_SKIN || d.id === LABEL_FAT ? 'checked' : ''}> <span style="color:${d.color}">■</span> ${d.name.split(' (')[0]}`;
    el.appendChild(l);
  }
}

const PRESETS: Record<string, { tissues: number[]; mode: 'remove' | 'mirror'; depth?: number }> = {
  flap: { tissues: [LABEL_SKIN, LABEL_FAT], mode: 'remove' },
  muscle: { tissues: [LABEL_SKIN, LABEL_FAT, LABEL_SOFT], mode: 'remove', depth: 30 },
  bone: { tissues: [LABEL_BONE], mode: 'remove', depth: 40 },
  all: { tissues: [LABEL_SKIN, LABEL_FAT, LABEL_SOFT, LABEL_BONE, LABEL_AIR, LABEL_RECON], mode: 'remove', depth: 40 },
};

function applyTool() {
  if (state.mode === 'grow') {
    applyGrow();
    return;
  }
  if (state.mode === 'flap') {
    flapTool.simulate();
    drawOverlay();
    updateToolUI();
    return;
  }
  if (state.mode === 'fibula') {
    fibulaTool.compute();
    drawOverlay();
    updateToolUI();
    return;
  }
  const ctx = editCtx();
  if (!ctx) return;
  const protect = ($('protect') as HTMLInputElement).checked ? state.protect ?? undefined : undefined;
  let diff: Diff | null = null;
  let text = '';
  const vv = (d: Diff) => diffVolumeMm3(ctx, d) / 1000;
  if (state.mode === 'incision' && state.points.length >= 2) {
    const path = densePath(false);
    const o = {
      depth: Number(($('i-depth') as HTMLInputElement).value),
      widthTop: Number(($('i-top') as HTMLInputElement).value),
      widthBottom: Number(($('i-bottom') as HTMLInputElement).value),
      stopAtBone: ($('i-bone') as HTMLInputElement).checked,
      protect,
    };
    diff = carveIncision(ctx, path, o);
    text = `Incisão de ${fmt(polylineLength(path))} mm, profundidade ${o.depth} mm <span class="m">(${fmt(vv(diff), 2)} cm³)</span>`;
  } else if (state.mode === 'region' && state.points.length >= 3) {
    const mode = ($('r-mode') as HTMLSelectElement).value as 'remove' | 'mirror';
    const depth = Number(($('r-depth') as HTMLInputElement).value);
    const tissues = selectedTissues();
    const area = contourArea(state.points) / 100;
    diff = regionEdit(ctx, state.points, { depth, tissues, mode, midX: state.midX, protect });
    const names = state.defs.filter((d) => tissues.has(d.id)).map((d) => d.name.split(' ')[0].toLowerCase()).join(', ');
    text =
      mode === 'remove'
        ? `Dissecção/ressecção (${names}) · ${fmt(area, 2)} cm² · prof. ${depth} mm <span class="m">(${fmt(vv(diff), 2)} cm³ removidos)</span>`
        : `Reconstrução por espelho (${names}) · ${fmt(area, 2)} cm² <span class="m">(${fmt(vv(diff), 2)} cm³ de enxerto/retalho)</span>`;
  }
  if (!diff) return;
  state.points = [];
  if (!diff.indices.length) {
    toast('A operação não alterou nenhum tecido (verifique os tecidos selecionados e a profundidade).');
    drawOverlay();
    updateToolUI();
    return;
  }
  // estruturas críticas atingidas ou dentro da margem
  if (state.structs && state.structDefs.length) {
    const v = state.volume!;
    const alerts = assessDiff(diff, state.structs, state.crit, state.structDefs, v.spacing[0] * v.spacing[1] * v.spacing[2]);
    if (alerts.length) {
      text += alertsHtml(alerts);
      const worst = alerts[0];
      toast(worst.severity === 'lesão' ? `Atenção: ${worst.name} atingida pela operação.` : `Atenção: ${worst.name} a ${fmt(worst.minDistMm, 1)} mm.`);
    } else if (protect) text += ' <span class="m ok">· estruturas críticas preservadas</span>';
  }
  // descarta operações desfeitas (novo ramo)
  state.history = state.history.filter((h) => !h.undone);
  state.history.push({ diff, text, undone: false });
  afterEdit(diff);
}

function afterEdit(diff: Diff) {
  renderLog();
  updateLayerVolumes();
  drawOverlay();
  updateToolUI();
  // a superfície corporal (pele) muda sempre que algum tecido muda
  remesh(new Set([...diffLabels(diff), LABEL_SKIN]));
  // estruturas atravessadas pela operação (partes ressecadas deixam de ser desenhadas)
  if (state.structs) {
    const touched = new Set<number>();
    for (const i of diff.indices) if (state.structs[i]) touched.add(state.structs[i]);
    if (touched.size) remeshStructs([...touched]);
  }
  // o modelo anatómico segue o plano (risco recalculado, estruturas ressecadas retiradas)
  modelTool.planChanged();
}

function undo() {
  const h = [...state.history].reverse().find((x) => !x.undone);
  if (!h || !state.labels) return;
  undoDiff(state.labels, h.diff);
  h.undone = true;
  afterEdit(h.diff);
}
function redo() {
  const h = state.history.find((x) => x.undone);
  if (!h || !state.labels) return;
  redoDiff(state.labels, h.diff);
  h.undone = false;
  afterEdit(h.diff);
}
function resetAll() {
  if (!state.labels) return;
  const touched = new Set<number>();
  for (const h of [...state.history].reverse()) {
    if (h.undone) continue;
    undoDiff(state.labels, h.diff);
    diffLabels(h.diff).forEach((x) => touched.add(x));
  }
  state.history = [];
  state.measurements = [];
  state.points = [];
  renderLog();
  updateLayerVolumes();
  drawOverlay();
  updateToolUI();
  touched.add(LABEL_SKIN);
  remesh(touched);
  if (state.structDefs.length) remeshStructs(state.structDefs.map((d) => d.id));
}

function renderLog() {
  scheduleAutosave();
  refreshChecklist();
  setDone({
    exame: !!state.labels,
    anatomia: state.structDefs.length > 0,
    cirurgia: state.history.some((h) => !h.undone),
    oncologia: state.structDefs.some((d) => /tumor/i.test(d.name)),
  });
  const el = $('log');
  el.innerHTML = '';
  for (const n of state.notes) {
    const li = document.createElement('li');
    li.innerHTML = n;
    el.appendChild(li);
  }
  if (!state.history.length && !state.notes.length) {
    el.innerHTML = '<li class="muted">Sem operações.</li>';
    return;
  }
  for (const h of state.history) {
    const li = document.createElement('li');
    li.innerHTML = h.text;
    if (h.undone) li.classList.add('undone');
    el.appendChild(li);
  }
}

// ---------------------------------------------------------------- interação 3D
let down: { x: number; y: number } | null = null;
const canvas3d = viewer.renderer.domElement;
// ---- Apple Pencil (e rato): pré-visualização ao pairar e traçado contínuo da incisão/região
const HOVER_MODES = new Set<Mode>(['incision', 'region', 'measure', 'fibula', 'mandible', 'flap', 'landmark', 'pivot', 'implant', 'arch', 'mirror']);
const STROKE_MODES = new Set<Mode>(['incision', 'region']);
let hoverRaf = 0;
let hoverEv: PointerEvent | null = null;
let penStroke: { last: Vec3 } | null = null;
let lastPen3d = -1e9;

function surfaceHit(e: PointerEvent) {
  const ctx = editCtx();
  if (!ctx) return null;
  const ray = viewer.rayFromEvent(e);
  if (state.mode === 'mandible' || state.mode === 'implant' || state.mode === 'arch' || (state.mode === 'mirror' && ($('mi-tissue') as HTMLSelectElement).value === 'bone'))
    return raymarch(ctx, ray.from, ray.dir, { pickable: new Set([LABEL_BONE, LABEL_RECON]), clipTest });
  return raymarch(ctx, ray.from, ray.dir, pickOptions());
}

canvas3d.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'pen') lastPen3d = performance.now();
  if (penStroke) {
    // traço com o lápis: um ponto a cada ~3 mm (região: ~5 mm) ao longo da pele
    const step = state.mode === 'region' ? 5 : 3;
    for (const ce of typeof e.getCoalescedEvents === 'function' && e.getCoalescedEvents().length ? e.getCoalescedEvents() : [e]) {
      const hit = surfaceHit(ce);
      if (!hit) continue;
      if (Math.hypot(hit.p[0] - penStroke.last[0], hit.p[1] - penStroke.last[1], hit.p[2] - penStroke.last[2]) >= step) {
        state.points.push(hit);
        penStroke.last = hit.p;
      }
    }
    drawOverlay();
    updateToolUI();
    return;
  }
  if (e.buttons !== 0 || !HOVER_MODES.has(state.mode) || e.pointerType === 'touch') return;
  hoverEv = e;
  if (!hoverRaf)
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      const h = hoverEv && HOVER_MODES.has(state.mode) ? surfaceHit(hoverEv) : null;
      viewer.setHover(h ? h.p : null, state.mode === 'region' ? 0x4fe3ff : state.mode === 'measure' ? 0xffd84f : 0xff4fd8);
    });
});
canvas3d.addEventListener('pointerleave', () => viewer.setHover(null));

canvas3d.addEventListener('pointerdown', (e) => {
  // rejeição da palma enquanto se usa o lápis
  if (e.pointerType === 'touch' && performance.now() - lastPen3d < 1500 && STROKE_MODES.has(state.mode)) {
    down = null;
    return;
  }
  if (e.button === 0) down = { x: e.clientX, y: e.clientY };
  if (e.pointerType === 'pen' && e.button === 0 && STROKE_MODES.has(state.mode)) {
    lastPen3d = performance.now();
    const hit = surfaceHit(e);
    if (!hit) return;
    viewer.controls.enabled = false; // o lápis desenha; os dedos continuam a rodar o modelo
    viewer.setHover(null);
    state.points.push(hit);
    penStroke = { last: hit.p };
    drawOverlay();
    updateToolUI();
  }
});
const endPenStroke = () => {
  if (!penStroke) {
    viewer.controls.enabled = true;
    return false;
  }
  penStroke = null;
  viewer.controls.enabled = true;
  down = null;
  return true;
};
canvas3d.addEventListener('pointercancel', () => endPenStroke());
canvas3d.addEventListener('pointerup', (e) => {
  if (endPenStroke()) return;
  if (!down || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  down = null;
  if (moved > 4) return;
  const ctx = editCtx();
  if (!ctx) return;
  const ray = viewer.rayFromEvent(e);
  const hit = raymarch(ctx, ray.from, ray.dir, pickOptions());
  if (!hit) return;
  const vol = state.volume!;
  const ijk: Vec3 = [0, 1, 2].map((a) => Math.round((hit.p[a] - vol.origin[a]) / vol.spacing[a])) as Vec3;
  if (state.mode === 'navigate') {
    setCursor(ijk);
    return;
  }
  if (state.mode === 'landmark') {
    state.landmarks.push({ name: LANDMARK_NAMES[state.landmarks.length] ?? `Ponto ${state.landmarks.length + 1}`, p: hit.p });
    renderLandmarkCount();
    drawOverlay();
    return;
  }
  if (state.mode === 'pivot') {
    reconTool.setPivot(hit.p);
    setMode('navigate');
    return;
  }
  if (state.mode === 'implant' || state.mode === 'arch' || state.mode === 'mirror') {
    const boneOnly = state.mode !== 'mirror' || ($('mi-tissue') as HTMLSelectElement).value === 'bone';
    const bh = boneOnly ? raymarch(ctx, ray.from, ray.dir, { pickable: new Set([LABEL_BONE, LABEL_RECON]), clipTest }) : hit;
    if (!bh) return;
    if (state.mode === 'implant') implantTool.add(bh);
    else if (state.mode === 'arch') panoTool.addPoint(bh.p);
    else {
      mirrorTool.setCenter(bh.p);
      setMode('navigate');
    }
    drawOverlay();
    updateToolUI();
    return;
  }
  if (state.mode === 'mandible') {
    // atravessa os tecidos moles: só o osso (e a reconstrução) contam
    const bh = raymarch(ctx, ray.from, ray.dir, { pickable: new Set([LABEL_BONE, LABEL_RECON]), clipTest });
    if (bh) mandibleTool.addPoint(bh);
    drawOverlay();
    updateToolUI();
    return;
  }
  if (state.mode === 'fibula') {
    if (fibulaTool.plan) fibulaTool.clear();
    fibulaTool.points.push(hit);
    drawOverlay();
    updateToolUI();
    return;
  }
  if (state.mode === 'flap') {
    flapTool.setCenter(hit);
    state.cursor = ijk;
    updateSliders();
    drawOverlay();
    updateToolUI();
    return;
  }
  if (state.mode === 'measure') {
    state.points.push(hit);
    if (state.points.length === 2) {
      state.measurements.push({ a: state.points[0].p, b: state.points[1].p });
      state.points = [];
    }
  } else {
    state.points.push(hit);
  }
  state.cursor = ijk;
  updateSliders();
  drawOverlay();
  updateToolUI();
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' || tag === 'SELECT') return;
  if (e.key === 'Enter') applyTool();
  else if (e.key === 'Escape') cancelTool(); else if (e.key === 'Backspace') {
    if (state.mode === 'fibula' && !fibulaTool.plan) fibulaTool.points.pop();
    state.points.pop();
    drawOverlay();
    updateToolUI();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.shiftKey ? redo() : undo();
    e.preventDefault();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    redo();
    e.preventDefault();
  }
});

// ---------------------------------------------------------------- ligações UI
$('btn-phantom').onclick = () => loadPhantom().catch((e) => toast(e.message));
($('in-dir') as HTMLInputElement).onchange = (e) => readFiles([...((e.target as HTMLInputElement).files ?? [])]).catch((er) => toast(er.message));
($('in-files') as HTMLInputElement).onchange = (e) => readFiles([...((e.target as HTMLInputElement).files ?? [])]).catch((er) => toast(er.message));
($('sel-series') as HTMLSelectElement).onchange = (e) => loadDicom((e.target as HTMLSelectElement).value).catch((er) => toast(er.message));
($('sel-quality') as HTMLSelectElement).onchange = () => {
  rememberQuality(($('sel-quality') as HTMLSelectElement).value);
  if (state.files.length) loadDicom(($('sel-series') as HTMLSelectElement).value || undefined).catch((er) => toast(er.message));
};
$('btn-segment').onclick = () => runSegmentation();
($('p-smooth') as HTMLInputElement).onchange = () => remesh(state.defs.map((d) => d.id));
($('p-subvox') as HTMLInputElement).onchange = () => {
  remesh([LABEL_BONE, LABEL_SKIN]);
  void remeshStructs(vesselIds(state.structDefs.map((d) => d.id)));
};
$('btn-stl-all').onclick = () => downloadSTL(state.defs.filter((d) => d.visible).map((d) => d.id), 'modelo');
$('btn-shot').onclick = () => {
  const a = document.createElement('a');
  a.href = viewer.screenshot();
  a.download = 'surgiplan.png';
  a.click();
};
document.querySelectorAll<HTMLButtonElement>('.mode').forEach((b) => (b.onclick = () => setMode(b.dataset.mode as Mode)));
document.querySelectorAll<HTMLButtonElement>('#view-buttons button[data-view]').forEach((b) => (b.onclick = () => viewer.setView(b.dataset.view as any)));
// modo realista (preferência guardada neste navegador)
viewer.onRealistic = (on) => {
  $('real-toggle').classList.toggle('on', on);
  try {
    localStorage.setItem('surgiplan-realista', on ? '1' : '0');
  } catch {
    /* sem armazenamento */
  }
};
$('real-toggle').onclick = () => viewer.setRealistic(!viewer.realistic);
// renderização cinemática (path tracing do volume)
{
  const bar = $('cine-bar');
  let last = 0;
  viewer.onCinematic = (on, spp, max) => {
    $('cine-toggle').classList.toggle('on', on);
    bar.classList.toggle('hidden', !on);
    const now = performance.now();
    if (spp === 0 || spp >= max || now - last > 250) {
      last = now;
      $('cine-spp').textContent = on ? (spp >= max ? `${spp} amostras · concluído` : `${spp}/${max} amostras`) : '';
    }
  };
  $('cine-toggle').onclick = () => {
    if (!state.labels) return toast('Carregue e segmente primeiro uma TAC.');
    viewer.setCinematic(!viewer.cinematic);
  };
  const c = viewer.cine;
  ($('cine-preset') as HTMLSelectElement).onchange = (e) => {
    c.preset = (e.target as HTMLSelectElement).value as any;
    viewer.refreshCinematic();
  };
  ($('cine-light') as HTMLInputElement).oninput = (e) => {
    c.lightAzimuth = Number((e.target as HTMLInputElement).value);
    viewer.refreshCinematic();
  };
  ($('cine-exp') as HTMLInputElement).oninput = (e) => {
    c.exposure = Number((e.target as HTMLInputElement).value);
    viewer.requestRender();
  };
  ($('cine-q') as HTMLSelectElement).onchange = (e) => {
    const q = (e.target as HTMLSelectElement).value;
    c.bounces = q === 'alta' ? 4 : q === 'rapida' ? 1 : 3;
    c.maxSpp = q === 'alta' ? 1000 : q === 'rapida' ? 120 : 400;
    viewer.refreshCinematic();
  };
  $('cine-save').onclick = () => {
    const a = document.createElement('a');
    a.href = viewer.screenshot();
    a.download = 'surgiplan-cinematico.png';
    a.click();
  };
}
try {
  if (localStorage.getItem('surgiplan-realista') === '1') viewer.setRealistic(true);
} catch {
  /* sem armazenamento */
}
document.querySelectorAll<HTMLButtonElement>('.chip').forEach(
  (b) =>
    (b.onclick = () => {
      const p = PRESETS[b.dataset.preset!];
      document.querySelectorAll<HTMLInputElement>('#r-tissues input').forEach((i) => (i.checked = p.tissues.includes(Number(i.value))));
      ($('r-mode') as HTMLSelectElement).value = p.mode;
      if (p.depth) ($('r-depth') as HTMLInputElement).value = String(p.depth);
    }),
);
$('btn-apply').onclick = () => applyTool();
$('btn-cancel').onclick = () => cancelTool();
($('in-nifti') as HTMLInputElement).onchange = (e) =>
  importNifti([...((e.target as HTMLInputElement).files ?? [])]).catch((er) => toast(er.message));
for (const id of ['g-tol', 'g-radius']) ($(id) as HTMLInputElement).onchange = () => previewGrow();
for (const id of ['f-type', 'f-radius', 'f-angle', 'f-ratio']) $(id).addEventListener('input', () => {
  if (flapTool.simulated) flapTool.clear();
  drawOverlay();
  updateToolUI();
});
$('fb-clear').addEventListener('click', () => {
  drawOverlay();
  updateToolUI();
});
$('f-clear').addEventListener('click', () => {
  drawOverlay();
  updateToolUI();
});
$('btn-undo').onclick = () => undo();
$('btn-redo').onclick = () => redo();
$('btn-reset').onclick = () => resetAll();
($('sel-wl') as HTMLSelectElement).onchange = (e) => {
  const [w, l] = (e.target as HTMLSelectElement).value.split(',').map(Number);
  state.wl = { window: w, level: l };
  renderSlices();
};
($('ov') as HTMLInputElement).oninput = (e) => {
  state.overlay = Number((e.target as HTMLInputElement).value);
  renderSlices();
};
for (const ax of ['axial', 'coronal', 'sagittal'] as Axis[]) {
  ($(`s-${ax}`) as HTMLInputElement).oninput = (e) => {
    const c = [...state.cursor] as Vec3;
    c[sliceViews[ax].sliceAxis()] = Number((e.target as HTMLInputElement).value);
    setCursor(c);
  };
}

// arrastar e largar pastas
const vp = $('viewport');
vp.addEventListener('dragover', (e) => {
  e.preventDefault();
  $('drop-hint').classList.remove('hidden');
});
vp.addEventListener('dragleave', () => $('drop-hint').classList.add('hidden'));
vp.addEventListener('drop', async (e) => {
  e.preventDefault();
  $('drop-hint').classList.add('hidden');
  const items = [...(e.dataTransfer?.items ?? [])];
  const files: File[] = [];
  const walk = async (entry: any): Promise<void> => {
    if (!entry) return;
    if (entry.isFile) files.push(await new Promise<File>((res, rej) => entry.file(res, rej)));
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch: any[] = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const b of batch) await walk(b);
      }
    }
  };
  for (const it of items) await walk(it.webkitGetAsEntry?.());
  if (!files.length) files.push(...(e.dataTransfer?.files ?? []));
  readFiles(files).catch((er) => toast(er.message));
});

$('orient').textContent = 'Frente: esq. do doente à dta. do ecrã · S ↑';
initShell();
initTheme((t) => viewer.setBackground(t === 'light' ? 0xd5dde6 : 0x14181f));
$('hp-report').addEventListener('click', () => {
  reportOpened = true;
  refreshChecklist();
});
$('tb-check').onclick = () => {
  checklistTool.refresh();
  showTab('bloco');
};
initI18n();

// ---------------------------------------------------------------- desempenho do aparelho
let device: DeviceInfo | null = null;
let computeInfo = { threads: 1, shared: false };
async function configureThreads(n: number) {
  const r = await new Promise<WorkerResponse>((resolve, reject) => {
    const id = ++reqId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ type: 'config', threads: n || Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)), id });
  });
  if (r.type === 'config') computeInfo = { threads: r.threads, shared: r.shared };
  if (device) $('perf-device').textContent = describeDevice(device, computeInfo.threads, computeInfo.shared);
}
function renderTimes() {
  const rows = timesTable();
  const tbl = $('perf-table');
  tbl.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    for (const c of r) {
      const td = document.createElement('td');
      td.textContent = c;
      tr.appendChild(td);
    }
    tbl.appendChild(tr);
  }
}
onTimes(renderTimes);
($('perf-threads') as HTMLSelectElement).value = String(savedThreads());
($('perf-threads') as HTMLSelectElement).onchange = (e) => {
  const n = Number((e.target as HTMLSelectElement).value);
  rememberThreads(n);
  void configureThreads(n);
};
$('perf-export').onclick = () => {
  if (!device) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([perfReport(device, computeInfo.threads, computeInfo.shared, $('st-vol').textContent || '—')], { type: 'text/plain' }));
  a.download = 'surgiplan-desempenho.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
};
void detectDevice().then((d) => {
  device = d;
  const q = initialQuality(d);
  const sel = $('sel-quality') as HTMLSelectElement;
  if (!state.volume) sel.value = q.value;
  if (q.note) toast(q.note);
  // aparelho potente: renderização cinemática em qualidade alta
  if (d.tier === 'alto') {
    const cq = $('cine-q') as HTMLSelectElement;
    cq.value = 'alta';
    cq.dispatchEvent(new Event('change'));
  }
  void configureThreads(savedThreads());
});
registerServiceWorker();

viewer.setPalette(state.defs);
renderLayers();
renderClips();
($('clip-caps') as HTMLInputElement).addEventListener('change', (e) => viewer.setCaps((e.target as HTMLInputElement).checked));
renderTissueChecks();
renderLog();
setMode('navigate');

// API mínima para testes automáticos
(window as any).surgiplan = { lastSubVox, aiTool, state, viewer, loadPhantom, applyTool, setMode, undo, redo, raymarch, editCtx, slicePick, flapTool, fibulaTool, oncologyTool, addStructure, reconTool, orTool, fusionTool, mirrorTool, implantTool, panoTool, postopTool, compareTool, voice, mandibleTool, buildPlan, openPlan, checklistTool, palette, larynxTool, regionsTool, qualityTool, headNeckTool, headNeck4Tool, analysis, proceduresTool, modelTool };

// arranque automático com o fantoma (?demo)
if (new URLSearchParams(location.search).has('demo')) loadPhantom().catch((e) => toast(e.message));
$('btn-grow').onclick = () => setMode('grow');
$('ln-run').onclick = () => detectLymph().catch((e) => toast(e.message));
$('fb-from-mand').onclick = () => {
  if (mandibleTool.points.length < 2) {
    toast('Marque primeiro as osteotomias na ferramenta Mandíbula.');
    return;
  }
  fibulaTool.clear();
  fibulaTool.points = mandibleTool.points.slice();
  drawOverlay();
  updateToolUI();
};
$('fb-apply').onclick = () => {
  const ctx = editCtx();
  if (!ctx || !fibulaTool.plan) return;
  const r = (Number(($('fb-diam') as HTMLInputElement).value) || 14) / 2;
  const d = voxelizeSegments(ctx, fibulaTool.plan.joints, r);
  commitDiff(d, `Fíbula aplicada ao modelo · ${fibulaTool.plan.lengths.length} segmentos <span class="m">(${fmt(diffVolumeMm3(ctx, d) / 1000, 2)} cm³)</span>`);
};
$('btn-save-plan').onclick = () => savePlan();
($('in-plan') as HTMLInputElement).onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) openPlan(f);
  (e.target as HTMLInputElement).value = '';
};
