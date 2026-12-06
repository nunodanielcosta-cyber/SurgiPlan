import { segmentMetabolic, volumeCenter, type RigidParams } from '../core/fusion';
import { meshLabel } from '../core/meshing';
import { combineDoses, doseStats, DVH_LEVELS, type DoseStats } from '../core/rtdose';
import type { StructureDef } from '../core/structures';
import type { Vec3, Volume } from '../core/volume';
import type { FusionLayer } from '../viewer/sliceView';
import type { Viewer3D } from '../viewer/viewer3d';

type SecInfo = { modality: string; description: string; frameOfReferenceUID: string; dims: Volume['dims']; spacing: Volume['spacing']; suv: boolean; suvNote: string };
type DoseInfo = { index: number; description: string; frameOfReferenceUID: string; maxDose: number; units: string; type: string; summation: string; dims: [number, number, number] };

export interface FusionDeps {
  viewer: Viewer3D;
  /** pedido ao worker (como call() do main) */
  worker: (req: any, transfer: Transferable[], msg: string) => Promise<any>;
  volume: () => Volume | null;
  primaryFrame: () => string;
  primarySeries: () => string;
  structs: () => Uint8Array | null;
  defs: () => StructureDef[];
  cursor: () => Vec3;
  addStructure: (name: string, voxels: Iterable<number>, o?: { color?: string; source?: string }) => Promise<number | null>;
  render: () => void;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }) : '—');
const PKEYS = ['fu-rx', 'fu-ry', 'fu-rz', 'fu-tx', 'fu-ty', 'fu-tz'];

/** Painel "Fusão de imagem e radioterapia". */
export class FusionTool {
  info: SecInfo | null = null;
  params: RigidParams = [0, 0, 0, 0, 0, 0];
  private sec: { data: Float32Array; lo: number; hi: number; max: number } | null = null;
  private doseList: DoseInfo[] = [];
  private dose: { data: Float32Array; max: number; info: DoseInfo } | null = null;
  private stats: DoseStats[] = [];
  private timer = 0;

  constructor(private d: FusionDeps) {
    ($('fu-files') as HTMLInputElement).onchange = (e) => this.load([...((e.target as HTMLInputElement).files ?? [])]).catch((er) => this.d.toast(er.message));
    ($('fu-dir') as HTMLInputElement).onchange = (e) => this.load([...((e.target as HTMLInputElement).files ?? [])]).catch((er) => this.d.toast(er.message));
    ($('fu-dose-file') as HTMLInputElement).onchange = (e) => this.load([...((e.target as HTMLInputElement).files ?? [])]).catch((er) => this.d.toast(er.message));
    $('fu-register').onclick = () => this.register(false).catch((e) => this.d.toast(e.message));
    $('fu-reset').onclick = () => {
      this.setParams([0, 0, 0, 0, 0, 0]);
      this.resample();
    };
    for (const k of PKEYS)
      ($(k) as HTMLInputElement).oninput = () => {
        this.params = PKEYS.map((x) => Number(($(x) as HTMLInputElement).value) || 0) as RigidParams;
        this.invalidateDeform();
        clearTimeout(this.timer);
        this.timer = window.setTimeout(() => this.resample(), 350);
      };
    for (const id of ['fu-alpha', 'fu-cmap', 'fu-lo', 'fu-hi', 'fu-dose-alpha', 'fu-dose-min', 'fu-dose-show']) $(id).addEventListener('input', () => this.d.render());
    $('fu-pet-seg').onclick = () => this.petSegment();
    $('fu-deform').onclick = () => this.deform().catch((e) => this.d.toast(e.message));
    $('fu-deform-on').addEventListener('change', () => void this.resample());
    $('fu-dose-sel').onchange = () => this.showDose().catch((e) => this.d.toast(e.message));
    $('fu-dose-iso').onclick = () => this.isodose();
    $('fu-dvh-struct').onchange = () => this.drawDVH();
    $('fu-sum-run').onclick = () => this.sumDoses().catch((e) => this.d.toast(e.message));
  }

  /** Recebe ficheiros (de uma pasta, ficheiros soltos ou do PACS). */
  async load(files: File[] | ArrayBuffer[], seriesUID?: string) {
    if (!this.d.volume()) throw new Error('Carregue primeiro a TAC principal.');
    if (!files.length) return;
    const bufs = files[0] instanceof ArrayBuffer ? (files as ArrayBuffer[]) : await Promise.all((files as File[]).map((f) => f.arrayBuffer()));
    const r = await this.d.worker({ type: 'secondary', files: bufs, maxVoxels: 8e6, seriesUID, excludeSeries: this.d.primarySeries() || undefined }, bufs, 'A ler a 2.ª série…');
    for (const w of r.warnings) this.d.toast(w);
    if (r.info) {
      this.info = r.info;
      const same = !!r.info.frameOfReferenceUID && r.info.frameOfReferenceUID === this.d.primaryFrame();
      // PET/TAC do mesmo aparelho partilham o referencial: começa na identidade
      this.setParams([0, 0, 0, 0, 0, 0]);
      const isPet = r.info.modality === 'PT';
      ($('fu-cmap') as HTMLSelectElement).value = isPet ? 'hot' : 'gray';
      $('fu-info').innerHTML =
        `<b>${r.info.modality}</b> ${r.info.description || ''} · ${r.info.dims.join('×')} · ${fmt(r.info.spacing[0])} mm` +
        `<br>${same ? '<span class="ok">mesmo referencial que a TAC (alinhamento DICOM)</span>' : 'referencial diferente: use o registo automático'}` +
        (r.info.suvNote ? `<br>${r.info.suvNote}` : '');
      $('fu-pet').classList.toggle('hidden', !isPet);
      const sel = $('fu-series') as HTMLSelectElement;
      sel.innerHTML = r.series.map((s: any) => `<option value="${s.uid}" ${s.uid === r.selected ? 'selected' : ''}>${s.modality} · ${s.description || '—'} (${s.count})</option>`).join('');
      sel.parentElement!.classList.toggle('hidden', r.series.length < 2);
      sel.onchange = () => this.d.toast('Volte a escolher a pasta para carregar outra série.');
      if (!same) await this.register(true);
      else await this.resample();
      this.d.log(`Fusão: ${r.info.modality} ${r.info.description || ''}${same ? ' (mesmo referencial)' : ''}`);
    }
    if (r.doses.length) {
      this.doseList = r.doses;
      const sel = $('fu-dose-sel') as HTMLSelectElement;
      sel.innerHTML = r.doses.map((x: DoseInfo) => `<option value="${x.index}">${x.description || 'Dose'} · ${x.summation} · máx ${fmt(x.maxDose)} ${x.units}</option>`).join('');
      $('fu-sum-list').innerHTML = r.doses
        .map((x: DoseInfo) => `<label class="row"><input type="checkbox" class="fu-sum-on" data-i="${x.index}" checked /> ${x.description || 'Dose ' + (x.index + 1)} (máx ${fmt(x.maxDose)} Gy) · frações <input type="number" class="fu-sum-fx" data-i="${x.index}" value="${Math.max(1, Math.round(x.maxDose / 2.1))}" min="1" step="1" style="width:4.5em" /></label>`)
        .join('');
      $('fu-dose').classList.remove('hidden');
      await this.showDose();
    }
  }

  private invalidateDeform() {
    this.deformed = false;
    const cb = document.getElementById('fu-deform-on') as HTMLInputElement | null;
    if (cb) cb.disabled = true;
    const inf = document.getElementById('fu-deform-info');
    if (inf) inf.textContent = '';
  }

  private setParams(p: RigidParams) {
    this.params = p;
    this.invalidateDeform();
    PKEYS.forEach((k, i) => (($(k) as HTMLInputElement).value = p[i].toFixed(i < 3 ? 1 : 1)));
  }

  async register(autoInit = false) {
    const v = this.d.volume();
    if (!v || !this.info) return;
    const primary = { ...v, data: v.data.slice() };
    const r = await this.d.worker({ type: 'register', primary, init: this.params, autoInit }, [primary.data.buffer], 'A registar (informação mútua)…');
    this.setParams(r.params.map((x: number) => Math.round(x * 10) / 10) as RigidParams);
    $('fu-reg-info').textContent = `NMI ${r.nmiStart.toFixed(3)} → ${r.nmi.toFixed(3)}. Confirme visualmente (bordos do osso, via aérea, globos oculares).`;
    this.d.log(`Registo ${this.info.modality}→TAC: rot ${r.params.slice(0, 3).map((x: number) => x.toFixed(1)).join('/')}° · trans ${r.params.slice(3).map((x: number) => x.toFixed(1)).join('/')} mm`);
    await this.resample();
  }

  /** campo deformável calculado para os parâmetros rígidos atuais */
  private deformed = false;

  async deform() {
    const v = this.d.volume();
    if (!v || !this.info) throw new Error('Carregue e alinhe primeiro a 2.ª série.');
    const primary = { ...v, data: v.data.slice() };
    const r = await this.d.worker({ type: 'deform', primary, params: this.params, center: volumeCenter(v) }, [primary.data.buffer], 'Registo deformável…');
    this.deformed = true;
    const cb = $('fu-deform-on') as HTMLInputElement;
    cb.disabled = false;
    cb.checked = true;
    $('fu-deform-info').innerHTML = `Semelhança local ${fmt(r.simBefore, 2)} → ${fmt(r.simAfter, 2)} · deslocamento médio ${fmt(r.meanDispMm, 1)} mm, máx. ${fmt(r.maxDispMm, 1)} mm. Confirme nas vistas 2D; zonas operadas ou com tumor novo não devem ser «corrigidas».`;
    this.d.log(`Registo deformável ${this.info.modality}→TAC: deslocamento médio ${fmt(r.meanDispMm, 1)} mm (máx. ${fmt(r.maxDispMm, 1)} mm)`);
    await this.resample();
  }

  private async resample() {
    const v = this.d.volume();
    if (!v || !this.info) return;
    const deformable = this.deformed && ($('fu-deform-on') as HTMLInputElement).checked;
    const r = await this.d.worker({ type: 'resample', params: this.params, center: volumeCenter(v), dims: v.dims, spacing: v.spacing, origin: v.origin, deformable }, [], 'A reamostrar a 2.ª série…');
    this.sec = { data: r.data, lo: r.lo, hi: r.hi, max: r.max };
    const pet = this.info.modality === 'PT';
    ($('fu-lo') as HTMLInputElement).value = String(pet ? 0 : Math.round(r.lo));
    ($('fu-hi') as HTMLInputElement).value = String(pet ? (this.info.suv ? 8 : Math.round(r.hi)) : Math.round(r.hi));
    // a dose pode depender deste registo (referencial da 2.ª série)
    if (this.dose && this.dose.info.frameOfReferenceUID === this.info.frameOfReferenceUID && this.dose.info.frameOfReferenceUID !== this.d.primaryFrame()) await this.showDose();
    this.d.render();
  }

  layers(): FusionLayer[] {
    const out: FusionLayer[] = [];
    if (this.sec && this.info) {
      const pet = this.info.modality === 'PT';
      const lo = Number(($('fu-lo') as HTMLInputElement).value), hi = Number(($('fu-hi') as HTMLInputElement).value);
      out.push({
        data: this.sec.data, lo, hi, cmap: ($('fu-cmap') as HTMLSelectElement).value as FusionLayer['cmap'],
        alpha: Number(($('fu-alpha') as HTMLInputElement).value), min: pet ? lo + (hi - lo) * 0.08 : undefined,
      });
    }
    if (this.dose && ($('fu-dose-show') as HTMLInputElement).checked) {
      const min = Number(($('fu-dose-min') as HTMLInputElement).value) || 0;
      out.push({ data: this.dose.data, lo: min, hi: this.dose.max, cmap: 'jet', alpha: Number(($('fu-dose-alpha') as HTMLInputElement).value), min });
    }
    return out;
  }

  /** 2.ª série reamostrada e registada na grelha da TAC (ex.: RM para a laringe). */
  secondaryOnGrid(): { data: Float32Array; modality: string; label: string } | null {
    return this.sec && this.info ? { data: this.sec.data, modality: this.info.modality, label: `${this.info.modality} ${this.info.description}`.trim() } : null;
  }

  /** Dose (Gy) num ponto LPS, se houver RTDOSE importado. */
  doseAt(p: Vec3): number | null {
    const v = this.d.volume();
    if (!v || !this.dose) return null;
    const i = Math.round((p[0] - v.origin[0]) / v.spacing[0]), j = Math.round((p[1] - v.origin[1]) / v.spacing[1]), k = Math.round((p[2] - v.origin[2]) / v.spacing[2]);
    if (i < 0 || j < 0 || k < 0 || i >= v.dims[0] || j >= v.dims[1] || k >= v.dims[2]) return null;
    return this.dose.data[i + v.dims[0] * (j + v.dims[1] * k)];
  }

  /** Valores no cursor (para a linha de estado). */
  cursorText(): string {
    const v = this.d.volume();
    if (!v) return '';
    const c = this.d.cursor();
    const i = c[0] + v.dims[0] * (c[1] + v.dims[1] * c[2]);
    const parts: string[] = [];
    if (this.sec && this.info) parts.push(`${this.info.modality}: ${fmt(this.sec.data[i], this.info.suv ? 2 : 0)}${this.info.suv ? ' SUV' : ''}`);
    if (this.dose) parts.push(`dose: ${fmt(this.dose.data[i], 1)} Gy`);
    return parts.join(' · ');
  }

  // ---------------------------------------------------------------- PET
  private async petSegment() {
    const v = this.d.volume();
    if (!v || !this.sec || !this.info) return;
    const mode = ($('fu-pet-mode') as HTMLSelectElement).value as 'percent' | 'absolute';
    const val = Number(($('fu-pet-val') as HTMLInputElement).value) || (mode === 'percent' ? 41 : 2.5);
    const r = segmentMetabolic(v, this.sec.data, this.d.cursor(), { mode, value: val, radiusMm: Number(($('fu-pet-r') as HTMLInputElement).value) || 40, occupied: undefined });
    if (!r || !r.voxels.length) {
      this.d.toast('Sem captação acima do limiar perto do cursor: clique na lesão nas vistas 2D.');
      return;
    }
    const u = this.info.suv ? 'SUV' : '';
    const name = `Tumor metabólico (PET) ${u}máx ${fmt(r.suvMax, 1)}`;
    await this.d.addStructure(name, r.voxels, { color: '#ff7a00', source: 'PET' });
    $('fu-pet-out').innerHTML =
      `<table class="tbl"><tr><td>${u}máx</td><td>${fmt(r.suvMax, 2)}</td></tr><tr><td>${u}médio</td><td>${fmt(r.suvMean, 2)}</td></tr>` +
      `<tr><td>Volume metabólico (MTV)</td><td>${fmt(r.mtvCm3, 2)} cm³</td></tr><tr><td>TLG</td><td>${fmt(r.tlg, 1)}</td></tr>` +
      `<tr><td>Limiar</td><td>${fmt(r.threshold, 2)} ${mode === 'percent' ? `(${val} % do máximo)` : ''}</td></tr></table>`;
    this.d.log(`PET: ${name} · MTV ${fmt(r.mtvCm3, 2)} cm³ · TLG ${fmt(r.tlg, 1)}`);
  }

  // ---------------------------------------------------------------- dose
  private async showDose() {
    const v = this.d.volume();
    if (!v || !this.doseList.length) return;
    const info = this.doseList[Number(($('fu-dose-sel') as HTMLSelectElement).value) || 0];
    const r = await this.doseGrid(info);
    this.dose = { data: r.data, max: r.max, info };
    $('fu-dose-info').innerHTML = `${info.type} · ${info.summation} · máx. na grelha da TAC ${fmt(r.max)} Gy · ${r.note}`;
    this.computeStats();
    this.d.render();
  }

  /** Soma dos cursos escolhidos (física ou EQD2), mostrada como a dose atual. */
  async sumDoses() {
    const v = this.d.volume();
    if (!v || !this.doseList.length) throw new Error('Carregue primeiro os RTDOSE.');
    const on = [...document.querySelectorAll<HTMLInputElement>('.fu-sum-on')].filter((c) => c.checked).map((c) => Number(c.dataset.i));
    if (!on.length) throw new Error('Escolha pelo menos um curso.');
    const mode = ($('fu-sum-mode') as HTMLSelectElement).value as 'física' | 'EQD2';
    const ab = Number(($('fu-sum-ab') as HTMLSelectElement).value) || 3;
    const courses: { data: Float32Array; fractions: number }[] = [];
    const notes: string[] = [];
    for (const i of on) {
      const info = this.doseList.find((d) => d.index === i)!;
      const r = await this.doseGrid(info);
      const fx = Number((document.querySelector(`.fu-sum-fx[data-i="${i}"]`) as HTMLInputElement | null)?.value) || 1;
      courses.push({ data: r.data, fractions: fx });
      notes.push(`${info.description || 'Dose ' + (i + 1)}: ${fx} fr.`);
    }
    const data = combineDoses(courses, mode, ab);
    let max = 0;
    for (let i = 0; i < data.length; i++) if (data[i] > max) max = data[i];
    const base = this.doseList.find((d) => d.index === on[0])!;
    this.dose = { data, max, info: { ...base, description: mode === 'EQD2' ? `EQD2 (α/β ${ab})` : 'Soma física', summation: `${on.length} curso(s)` } };
    $('fu-dose-info').innerHTML = `${mode === 'EQD2' ? `EQD2 com α/β = ${ab} Gy` : 'Dose física somada'} · ${notes.join(' + ')} · máx. ${fmt(max)} Gy${mode === 'EQD2' ? ' (Gy EQD2)' : ''}`;
    this.computeStats();
    this.d.render();
    this.d.log(`Dose ${mode === 'EQD2' ? `EQD2 (α/β ${ab})` : 'física'} somada de ${on.length} curso(s): máx. ${fmt(max)} Gy`);
  }

  private async doseGrid(info: DoseInfo): Promise<{ data: Float32Array; max: number; note: string }> {
    const v = this.d.volume()!;
    const prim = this.d.primaryFrame();
    let params: RigidParams | undefined, note = '';
    if (info.frameOfReferenceUID && info.frameOfReferenceUID === prim) note = 'mesmo referencial que a TAC';
    else if (this.info && info.frameOfReferenceUID && info.frameOfReferenceUID === this.info.frameOfReferenceUID) {
      params = this.params;
      note = 'no referencial da 2.ª série (TAC de planeamento) — usa o registo dessa série';
    } else note = '<span class="warnc">referencial desconhecido: carregue também a TAC de planeamento da radioterapia como 2.ª série e registe-a</span>';
    const r = await this.d.worker(
      { type: 'doseGrid', index: info.index, params, center: params ? volumeCenter(v) : undefined, dims: v.dims, spacing: v.spacing, origin: v.origin },
      [],
      'A reamostrar a dose…',
    );
    return { data: r.data, max: r.max, note };
  }

  private computeStats() {
    const v = this.d.volume(), st = this.d.structs();
    if (!v || !st || !this.dose) return;
    const vox = v.spacing[0] * v.spacing[1] * v.spacing[2];
    this.stats = this.d
      .defs()
      .map((s) => doseStats(this.dose!.data, st, s.id, s.name, vox))
      .filter((x): x is DoseStats => !!x && x.dmax > 0.5)
      .sort((a, b) => b.dmean - a.dmean);
    const mand = this.stats.find((s) => /^mandíbula/i.test(s.name));
    $('fu-dose-table').innerHTML =
      (this.stats.length
        ? `<table class="tbl"><tr><th>Estrutura</th><th>Dmédia (Gy)</th><th>Dmáx (Gy)</th><th>D2cc (Gy)</th>${[50, 60].map((l) => `<th>V${l}</th>`).join('')}</tr>${this.stats
            .slice(0, 30)
            .map((s) => `<tr><td>${s.name}</td><td>${fmt(s.dmean)}</td><td>${fmt(s.dmax)}</td><td>${fmt(s.d2cc)}</td><td>${fmt(s.v[50], 0)} %</td><td>${fmt(s.v[60], 0)} %</td></tr>`)
            .join('')}</table>`
        : '<p class="muted small">Nenhuma estrutura recebe dose (segmente as estruturas com a IA).</p>') +
      (mand
        ? `<p class="small"><b>Mandíbula:</b> Dmáx ${fmt(mand.dmax)} Gy · V60 ${fmt(mand.v[60], 0)} % (${fmt((mand.v[60] / 100) * mand.volumeCm3, 1)} cm³). ` +
          `${mand.dmax >= 60 ? '<span class="warnc">Há osso com ≥ 60 Gy: maior risco de osteorradionecrose — considerar em extrações, implantes, osteotomias e na posição da placa/fíbula.</span>' : 'Sem zonas ≥ 60 Gy.'}</p>`
        : '');
    const sel = $('fu-dvh-struct') as HTMLSelectElement;
    sel.innerHTML = this.stats.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
    if (mand) sel.value = String(mand.id);
    this.drawDVH();
    this.d.log(`Dose importada (${fmt(this.dose.max)} Gy máx.)${mand ? ` · mandíbula Dmáx ${fmt(mand.dmax)} Gy, V60 ${fmt(mand.v[60], 0)} %` : ''}`);
  }

  private drawDVH() {
    const id = Number(($('fu-dvh-struct') as HTMLSelectElement).value);
    const sel = this.stats.filter((s) => s.id === id);
    const others = this.stats.filter((s) => s.id !== id).slice(0, 4);
    const all = [...sel, ...others];
    if (!all.length || !this.dose) {
      $('fu-dvh').innerHTML = '';
      return;
    }
    const W = 280, H = 160, pad = 26;
    const maxD = Math.max(10, Math.ceil(this.dose.max / 10) * 10);
    const X = (d: number) => pad + (d / maxD) * (W - pad - 6), Y = (p: number) => H - pad + 4 - (p / 100) * (H - pad - 6);
    const colors = ['#f59e0b', '#60a5fa', '#a78bfa', '#34d399', '#f472b6'];
    const grid = [0, 20, 40, 60, 80].filter((x) => x <= maxD).map((d) => `<line x1="${X(d)}" y1="${Y(0)}" x2="${X(d)}" y2="${Y(100)}" class="g"/><text x="${X(d)}" y="${H - 6}" text-anchor="middle">${d}</text>`).join('');
    const lines = all
      .map((s, i) => `<polyline fill="none" stroke="${colors[i]}" stroke-width="${i === 0 ? 2.2 : 1.2}" points="${s.dvh.dose.map((d, k) => `${X(d).toFixed(1)},${Y(s.dvh.pct[k]).toFixed(1)}`).join(' ')}"/>`)
      .join('');
    $('fu-dvh').innerHTML =
      `<svg viewBox="0 0 ${W} ${H}" class="dvh">${grid}<line x1="${X(0)}" y1="${Y(0)}" x2="${X(maxD)}" y2="${Y(0)}" class="a"/><line x1="${X(0)}" y1="${Y(0)}" x2="${X(0)}" y2="${Y(100)}" class="a"/>` +
      `<text x="4" y="${Y(100) + 4}">100%</text><text x="${W - 4}" y="${H - 6}" text-anchor="end">Gy</text>${lines}</svg>` +
      `<div class="legend">${all.map((s, i) => `<span><i style="background:${colors[i]}"></i>${s.name}</span>`).join('')}</div>`;
  }

  private isodose() {
    const v = this.d.volume();
    if (!v || !this.dose) return;
    const lvl = Number(($('fu-iso-level') as HTMLInputElement).value) || 60;
    const mask = new Uint8Array(this.dose.data.length);
    let n = 0;
    for (let i = 0; i < mask.length; i++) if (this.dose.data[i] >= lvl) {
      mask[i] = 1;
      n++;
    }
    if (!n) {
      this.d.viewer.clearCustom('dose-');
      this.d.toast(`Nenhuma zona recebe ≥ ${lvl} Gy.`);
      return;
    }
    this.d.viewer.setCustomMesh('dose-iso', meshLabel(mask, v.dims, v.spacing, v.origin, [1], 1), lvl >= 60 ? '#ef4444' : '#f59e0b', 0.35);
    this.d.toast(`Isodose ${lvl} Gy: ${fmt((n * v.spacing[0] ** 3) / 1000, 1)} cm³.`, true);
  }

  clear() {
    this.info = null;
    this.sec = null;
    this.dose = null;
    this.doseList = [];
    this.stats = [];
    this.invalidateDeform();
    this.d.viewer.clearCustom('dose-');
    for (const id of ['fu-info', 'fu-reg-info', 'fu-pet-out', 'fu-dose-info', 'fu-dose-table', 'fu-dvh']) $(id).innerHTML = '';
    $('fu-pet').classList.add('hidden');
    $('fu-dose').classList.add('hidden');
  }

  /** para o plano/relatório */
  summary(): string {
    return [$('fu-info').innerHTML, $('fu-pet-out').innerHTML, $('fu-dose-table').innerHTML].filter(Boolean).join('');
  }
}

export const DVH_SHOWN = DVH_LEVELS;
