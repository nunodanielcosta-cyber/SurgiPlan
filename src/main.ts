import './styles.css';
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
import { SliceView, type Axis } from './viewer/sliceView';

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
  return new Promise<WorkerResponse>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...req, id }, transfer);
  })
    .finally(() => setBusy(-1)) as Promise<Extract<WorkerResponse, { type: T }>>;
}

// ---------------------------------------------------------------- estado
type Mode = 'navigate' | 'incision' | 'region' | 'measure';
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
};

const viewer = new Viewer3D($('three'));
const sliceViews: Record<Axis, SliceView> = {
  axial: new SliceView($('c-axial') as HTMLCanvasElement, 'axial', (ijk) => setCursor(ijk)),
  coronal: new SliceView($('c-coronal') as HTMLCanvasElement, 'coronal', (ijk) => setCursor(ijk)),
  sagittal: new SliceView($('c-sagittal') as HTMLCanvasElement, 'sagittal', (ijk) => setCursor(ijk)),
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
  await setVolume(r.volume);
}

async function readFiles(files: File[]) {
  if (!files.length) return;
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
}

async function setVolume(vol: Volume) {
  state.volume = vol;
  state.labels = null;
  state.depth = null;
  state.history = [];
  state.measurements = [];
  state.points = [];
  state.params = defaultSegParams(vol);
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
    for (const id of ['btn-stl-all', 'btn-shot', 'btn-reset'] as const) ($(id) as HTMLButtonElement).disabled = false;
  } catch (e) {
    toast(`Erro na segmentação: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------- malhas (com fila)
let meshing = false;
const meshQueue = new Set<number>();

async function remesh(ids: Iterable<number>) {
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
      const r = await call<'meshes'>(
        { type: 'mesh', labels, dims: vol.dims, spacing: vol.spacing, origin: vol.origin, ids: list, smoothing },
        [labels.buffer],
        'A gerar malhas 3D…',
      );
      if (vol !== state.volume) break;
      for (const m of r.meshes) {
        const def = state.defs.find((d) => d.id === m.id)!;
        viewer.setMesh(def, m.mesh, m.vertexLabels);
      }
    }
  } catch (e) {
    toast(`Erro ao gerar malhas: ${(e as Error).message}`);
  } finally {
    meshing = false;
  }
}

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
    for (const sv of Object.values(sliceViews))
      sv.render({ volume: vol, labels: state.labels, cursor: state.cursor, window: state.wl.window, level: state.wl.level, overlay: state.overlay, marks });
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

function setMode(m: Mode) {
  state.mode = m;
  state.points = [];
  document.querySelectorAll<HTMLButtonElement>('.mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  document.querySelectorAll<HTMLElement>('.tool').forEach((t) => t.classList.toggle('hidden', t.dataset.tool !== m));
  $('viewport').classList.toggle('picking', m !== 'navigate');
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
  if (state.mode === 'region') info = n ? `${n} pontos · área ≈ ${fmt(contourArea(state.points) / 100, 2)} cm²` : 'Clique na superfície para contornar a região.';
  if (state.mode === 'measure') info = n === 1 ? 'Clique no segundo ponto.' : state.measurements.length ? `Última medição: ${fmt(length(sub(state.measurements.at(-1)!.b, state.measurements.at(-1)!.a)))} mm` : '';
  if (state.mode === 'navigate') info = 'Arraste para rodar, roda do rato para zoom, botão direito para deslocar. Clique na superfície para posicionar os cortes 2D.';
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
  const ctx = editCtx();
  if (!ctx) return;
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
    };
    diff = carveIncision(ctx, path, o);
    text = `Incisão de ${fmt(polylineLength(path))} mm, profundidade ${o.depth} mm <span class="m">(${fmt(vv(diff), 2)} cm³)</span>`;
  } else if (state.mode === 'region' && state.points.length >= 3) {
    const mode = ($('r-mode') as HTMLSelectElement).value as 'remove' | 'mirror';
    const depth = Number(($('r-depth') as HTMLInputElement).value);
    const tissues = selectedTissues();
    const area = contourArea(state.points) / 100;
    diff = regionEdit(ctx, state.points, { depth, tissues, mode, midX: state.midX });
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
}

function renderLog() {
  const el = $('log');
  el.innerHTML = '';
  if (!state.history.length) {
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
canvas3d.addEventListener('pointerdown', (e) => {
  if (e.button === 0) down = { x: e.clientX, y: e.clientY };
});
canvas3d.addEventListener('pointerup', (e) => {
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
  else if (e.key === 'Escape') {
    state.points = [];
    drawOverlay();
    updateToolUI();
  } else if (e.key === 'Backspace') {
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
  if (state.files.length) loadDicom(($('sel-series') as HTMLSelectElement).value || undefined).catch((er) => toast(er.message));
};
$('btn-segment').onclick = () => runSegmentation();
($('p-smooth') as HTMLInputElement).onchange = () => remesh(state.defs.map((d) => d.id));
$('btn-stl-all').onclick = () => downloadSTL(state.defs.filter((d) => d.visible).map((d) => d.id), 'modelo');
$('btn-shot').onclick = () => {
  const a = document.createElement('a');
  a.href = viewer.screenshot();
  a.download = 'surgiplan.png';
  a.click();
};
document.querySelectorAll<HTMLButtonElement>('.mode').forEach((b) => (b.onclick = () => setMode(b.dataset.mode as Mode)));
document.querySelectorAll<HTMLButtonElement>('#view-buttons button').forEach((b) => (b.onclick = () => viewer.setView(b.dataset.view as any)));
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
$('btn-cancel').onclick = () => {
  state.points = [];
  drawOverlay();
  updateToolUI();
};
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

$('orient').textContent = 'Vista de frente: esquerda do doente à direita do ecrã · S = cima';

viewer.setPalette(state.defs);
renderLayers();
renderClips();
renderTissueChecks();
renderLog();
setMode('navigate');

// API mínima para testes automáticos
(window as any).surgiplan = { state, viewer, loadPhantom, applyTool, setMode, undo, raymarch, editCtx };

// arranque automático com o fantoma (?demo)
if (new URLSearchParams(location.search).has('demo')) loadPhantom().catch((e) => toast(e.message));
