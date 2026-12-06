import { operativeBed, removedFromDiffs, type BedResult } from '../core/rtBed';
import { compareVoxelSets, parseLabelNames, suggestMapping, validationCSV, validationSummary, type ValidationCase, type ValidationRow } from '../core/validation';
import { larynxPlannedVsActual, type LarynxPostopResult } from '../core/larynxPostop';
import { readNiftiToGrid } from '../core/structures';
import { meshLabel } from '../core/meshing';
import { posOf, tumorGroups } from '../core/hnCommon';
import type { Diff } from '../core/edits';
import type { Vec3, Volume } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface QualityDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  structs: () => Uint8Array | null;
  names: () => Map<number, string>;
  activeDiffs: () => Diff[];
  addStructure: (name: string, voxels: Iterable<number>, o?: { color?: string; source?: string; critical?: boolean; overwrite?: boolean }) => Promise<number | null>;
  /** TAC pós-operatória já registada na grelha da pré-operatória */
  postOnGrid: () => Float32Array | null;
  larynx: () => { planned: Uint8Array; puncture: Vec3 | null; prosthesisMm: number | null } | null;
  prefillRegistry: (o: { prosthesisMm?: number | null; matchPct?: number | null; offsetMm?: number | null }) => void;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
}

const VAL_KEY = 'surgiplan-validacao-v1';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (x: number | null | undefined, d = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));
const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;

/**
 * Qualidade e seguimento: leito operatório para RT pós-operatória, validação com contornos de
 * referência e laringe planeada vs real (TAC pós-operatória).
 */
export class QualityTool {
  bed: BedResult | null = null;
  lxpo: LarynxPostopResult | null = null;
  private ref: { values: Uint16Array; names: Map<number, string> } | null = null;
  private refNames: Map<number, string> | null = null;
  private lastRows: ValidationRow[] = [];

  constructor(private d: QualityDeps) {
    $('bed-run').onclick = () => this.runBed();
    $('bed-save').onclick = () => void this.saveBed();
    ($('val-file') as HTMLInputElement).onchange = (e) => void this.loadRef((e.target as HTMLInputElement).files?.[0]);
    ($('val-names') as HTMLInputElement).onchange = (e) => void this.loadNames((e.target as HTMLInputElement).files?.[0]);
    $('val-run').onclick = () => this.runValidation();
    $('val-save').onclick = () => this.saveCase();
    $('val-csv').onclick = () => this.exportCsv();
    $('lxpo-run').onclick = () => this.runLarynxPostop();
    $('lxpo-reg').onclick = () => this.toRegistry();
    this.renderSummary();
  }

  // ---------------------------------------------------------------- leito operatório
  runBed() {
    const v = this.d.volume(), labels = this.d.labels(), structs = this.d.structs();
    if (!v || !labels) return this.d.toast('Abra um exame primeiro.');
    this.d.busy(true, 'A marcar o leito operatório…');
    setTimeout(() => {
      try {
        const removed = removedFromDiffs(this.d.activeDiffs());
        // só os tumores desta ressecção (com voxels removidos ou centroide junto à cavidade)
        const rem = new Set(removed);
        const rp = removed.filter((_, q) => q % 11 === 0).map((i) => posOf(v, i));
        const box = rp.length ? [0, 1, 2].map((a) => [Math.min(...rp.map((p) => p[a])) - 15, Math.max(...rp.map((p) => p[a])) + 15]) : null;
        const tumor = tumorGroups(v, structs, this.d.names())
          .filter((t) => t.vox.some((i) => rem.has(i)) || (box && t.c.every((x, a) => x >= box[a][0] && x <= box[a][1])))
          .flatMap((t) => t.vox);
        const r = (this.bed = operativeBed(v, labels, removed, tumor, { closeMm: Number(($('bed-close') as HTMLInputElement).value) || 5, bedRingMm: Number(($('bed-ring') as HTMLInputElement).value) || 10 }));
        const mesh = (name: string, vox: number[], color: string, op: number) => {
          if (!vox.length) return this.d.viewer.setCustomMesh(name, null);
          const m = new Uint8Array(labels.length);
          for (const i of vox) m[i] = 1;
          this.d.viewer.setCustomMesh(name, meshLabel(m, v.dims, v.spacing, v.origin, [1], 1), color, op, true);
        };
        mesh('bed-ctv', r.bedVoxels, '#60a5fa', 0.22);
        mesh('bed-hr', r.highRiskVoxels, '#f59e0b', 0.6);
        mesh('bed-pos', r.positiveVoxels, '#ef4444', 0.85);
        mesh('bed-res', r.residualVoxels, '#a855f7', 0.9);
        $('bed-report').innerHTML =
          `<table class="tbl">${row('Volume removido no plano', `${fmt(r.removedMl, 1)} ml`)}${row('Tumor na peça', `${fmt(r.tumorRemovedPct, 1)} %${r.residualMl ? ` · <b class="warnc">${fmt(r.residualMl, 2)} ml fora</b>` : ''}`)}${row('Margem mínima prevista', r.minMarginMm === null ? '—' : `<b>${fmt(r.minMarginMm, 1)} mm</b>`)}${row('Superfície junto ao tumor com margem próxima', `${fmt(r.closeSurfacePct)} %`)}${row('Leito tumoral (azul)', `${fmt((r.bedVoxels.length * v.spacing[0] * v.spacing[1] * v.spacing[2]) / 1000, 1)} ml`)}${row('Alto risco (âmbar) / positiva (vermelho)', `${r.highRiskVoxels.length ? 'sim' : 'não'} / ${r.positiveVoxels.length ? 'sim' : 'não'}`)}</table>` +
          `<ul class="small">${r.advice.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
        ($('bed-save') as HTMLButtonElement).disabled = false;
        this.d.log(`Leito operatório para RT: margem mínima ${fmt(r.minMarginMm, 1)} mm · ${fmt(r.closeSurfacePct)} % da superfície com margem próxima`);
      } catch (e) {
        $('bed-report').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
      } finally {
        this.d.busy(false);
      }
    }, 20);
  }

  async saveBed() {
    const r = this.bed;
    if (!r) return;
    let n = 0;
    if (await this.d.addStructure('Leito tumoral (CTV pós-op)', r.bedVoxels, { color: '#60a5fa', source: 'leito operatório', overwrite: true })) n++;
    if (r.highRiskVoxels.length && (await this.d.addStructure('Zona de alto risco (margem próxima)', r.highRiskVoxels, { color: '#f59e0b', source: 'leito operatório', overwrite: true }))) n++;
    if (r.positiveVoxels.length && (await this.d.addStructure('Margem positiva provável', r.positiveVoxels, { color: '#ef4444', source: 'leito operatório', overwrite: true }))) n++;
    if (r.residualVoxels.length && (await this.d.addStructure('Tumor fora da peça planeada', r.residualVoxels, { color: '#a855f7', source: 'leito operatório', overwrite: true }))) n++;
    this.d.toast(`${n} ${n === 1 ? 'estrutura para RT criada' : 'estruturas para RT criadas'} — exporte em RTSTRUCT (Exame → Hospital).`, true);
  }

  // ---------------------------------------------------------------- validação
  async loadRef(f: File | undefined) {
    const v = this.d.volume();
    if (!f || !v) return;
    this.d.busy(true, 'A ler os contornos de referência…');
    try {
      const r = readNiftiToGrid(await f.arrayBuffer(), v);
      const present = new Set<number>();
      for (let i = 0; i < r.values.length; i++) if (r.values[i]) present.add(r.values[i]);
      const names = new Map<number, string>();
      for (const l of [...present].sort((a, b) => a - b)) names.set(l, this.refNames?.get(l) ?? `Etiqueta ${l}`);
      this.ref = { values: r.values, names };
      this.renderMapping();
      ($('val-run') as HTMLButtonElement).disabled = false;
    } catch (e) {
      this.d.toast((e as Error).message);
    } finally {
      this.d.busy(false);
    }
  }

  async loadNames(f: File | undefined) {
    if (!f) return;
    this.refNames = parseLabelNames(await f.text());
    if (this.ref) {
      for (const l of this.ref.names.keys()) if (this.refNames.has(l)) this.ref.names.set(l, this.refNames.get(l)!);
      this.renderMapping();
    }
    this.d.toast(`${this.refNames.size} nomes de etiquetas lidos.`, true);
  }

  private renderMapping() {
    const ref = this.ref!, structs = this.d.structs();
    const app = this.d.names();
    // overlap para sugerir quando os nomes não ajudam
    const overlap = (lab: number, id: number) => {
      if (!structs) return 0;
      let inter = 0, n = 0;
      for (let i = 0; i < ref.values.length; i += 3)
        if (ref.values[i] === lab) {
          n++;
          if (structs[i] === id) inter++;
        }
      return n ? inter / n : 0;
    };
    const map = suggestMapping(ref.names, app, overlap);
    const opts = (sel: number | null) => `<option value="">— ignorar —</option>${[...app].map(([id, n]) => `<option value="${id}"${id === sel ? ' selected' : ''}>${esc(n)}</option>`).join('')}`;
    $('val-map').innerHTML = `<table class="tbl">${[...ref.names].map(([l, n]) => `<tr><td>${esc(n)}</td><td><select data-ref="${l}">${opts(map.get(l) ?? null)}</select></td></tr>`).join('')}</table>`;
  }

  runValidation() {
    const v = this.d.volume(), structs = this.d.structs();
    if (!v || !structs || !this.ref) return;
    const ref = this.ref;
    this.d.busy(true, 'A medir a concordância…');
    setTimeout(() => {
      try {
        const rows: ValidationRow[] = [];
        for (const sel of $('val-map').querySelectorAll<HTMLSelectElement>('select[data-ref]')) {
          if (!sel.value) continue;
          const lab = Number(sel.dataset.ref), id = Number(sel.value);
          const a: number[] = [], b: number[] = [];
          for (let i = 0; i < structs.length; i++) {
            if (structs[i] === id) a.push(i);
            if (ref.values[i] === lab) b.push(i);
          }
          rows.push({ structure: this.d.names().get(id) ?? String(id), refLabel: lab, ...compareVoxelSets(v, a, b) });
        }
        this.lastRows = rows;
        const cls = (dc: number) => (dc >= 0.8 ? '' : dc >= 0.6 ? ' class="warnc"' : ' class="warnc"');
        $('val-report').innerHTML = rows.length
          ? `<table class="tbl"><tr><th>Estrutura</th><th>Dice</th><th>HD95</th><th>DMS</th><th>Vol. app/ref</th></tr>${rows.map((r) => `<tr><td>${esc(r.structure)}</td><td${cls(r.dice)}>${fmt(r.dice, 2)}</td><td>${fmt(r.hd95Mm, 1)} mm</td><td>${fmt(r.msdMm, 1)} mm</td><td>${fmt(r.volA, 1)}/${fmt(r.volB, 1)} ml</td></tr>`).join('')}</table><p class="muted small">Dice ≥ 0,8 e HD95 ≤ 3 mm: concordância boa para planeamento. DMS = distância média de superfície.</p>`
          : '<p class="small muted">Escolha pelo menos uma correspondência.</p>';
        ($('val-save') as HTMLButtonElement).disabled = !rows.length;
        if (rows.length) this.d.log(`Validação: ${rows.map((r) => `${esc(r.structure)} Dice ${fmt(r.dice, 2)}`).join(' · ')}`);
      } finally {
        this.d.busy(false);
      }
    }, 20);
  }

  private cases(): ValidationCase[] {
    try {
      return JSON.parse(localStorage.getItem(VAL_KEY) || '[]');
    } catch {
      return [];
    }
  }

  private saveCase() {
    if (!this.lastRows.length) return;
    const all = this.cases();
    all.push({ date: new Date().toISOString().slice(0, 10), rows: this.lastRows });
    try {
      localStorage.setItem(VAL_KEY, JSON.stringify(all));
    } catch {
      return this.d.toast('Não foi possível guardar neste navegador.');
    }
    this.renderSummary();
    this.d.toast('Caso de validação guardado (só neste navegador, sem identificação).', true);
  }

  private renderSummary() {
    const cs = this.cases();
    const s = validationSummary(cs);
    $('val-stats').innerHTML = s.length
      ? `<p class="ck-h">Acumulado (${cs.length} casos)</p><table class="tbl"><tr><th>Estrutura</th><th>n</th><th>Dice médio</th><th>mín.</th><th>HD95</th></tr>${s.map((r) => `<tr><td>${esc(r.structure)}</td><td>${r.n}</td><td>${fmt(r.diceMean, 2)}</td><td>${fmt(r.diceMin, 2)}</td><td>${fmt(r.hd95Mean, 1)} mm</td></tr>`).join('')}</table>`
      : '';
  }

  private exportCsv() {
    const cs = this.cases();
    if (!cs.length) return this.d.toast('Ainda não há casos guardados.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + validationCSV(cs)], { type: 'text/csv' }));
    a.download = 'validacao-contornos.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------------------------------------------------------------- laringe planeada vs real
  runLarynxPostop() {
    const v = this.d.volume(), post = this.d.postOnGrid();
    if (!v) return this.d.toast('Abra a TAC pré-operatória (a do plano).');
    if (!post) return this.d.toast('Abra primeiro a TAC pós-operatória no cartão «Resultado pós-operatório».');
    const lx = this.d.larynx();
    if (!lx) return this.d.toast('Analise a laringe e escolha a laringectomia (cartão Laringe e hipofaringe).');
    this.d.busy(true, 'A comparar a laringe planeada com a real…');
    setTimeout(() => {
      try {
        const structs = this.d.structs();
        let cart: Uint8Array | null = null;
        if (structs) {
          const ids = new Set([...this.d.names()].filter(([, n]) => /cricoide|cartilagem tiroide|hioide/i.test(n)).map(([id]) => id));
          if (ids.size) {
            cart = new Uint8Array(structs.length);
            for (let i = 0; i < structs.length; i++) if (ids.has(structs[i])) cart[i] = 1;
          }
        }
        const r = (this.lxpo = larynxPlannedVsActual({ grid: v, pre: v.data, post, planned: lx.planned, cartilage: cart, puncture: lx.puncture, prosthesisPlannedMm: lx.prosthesisMm }));
        $('lxpo-report').innerHTML =
          `<table class="tbl">${row('Cartilagem na peça planeada', `${fmt(r.plannedCartMl, 1)} ml — <b>${fmt(r.removedAsPlannedPct)} % removida</b>`)}${row('Remanescente / fora do plano', `${fmt(r.residualCartMl, 2)} ml / ${fmt(r.extraRemovedMl, 2)} ml`)}` +
          (r.prosthesis ? row('Prótese fonatória', `a ${fmt(r.prosthesis.offsetMm, 1)} mm da punção planeada · ${fmt(r.prosthesis.lengthMm, 1)} mm (≈ ${r.prosthesis.nearestSize} mm)`) : '') +
          `</table><ul class="small">${r.verdict.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
        ($('lxpo-reg') as HTMLButtonElement).disabled = false;
        this.d.log(`Laringe planeada vs real: ${fmt(r.removedAsPlannedPct)} % da cartilagem planeada removida${r.prosthesis ? ` · prótese a ${fmt(r.prosthesis.offsetMm, 1)} mm` : ''}`);
      } catch (e) {
        $('lxpo-report').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
      } finally {
        this.d.busy(false);
      }
    }, 20);
  }

  private toRegistry() {
    const r = this.lxpo;
    if (!r) return;
    this.d.prefillRegistry({ prosthesisMm: r.prosthesis?.nearestSize ?? null, matchPct: r.removedAsPlannedPct, offsetMm: r.prosthesis?.offsetMm ?? null });
    this.d.toast('Registo de desfechos preenchido — complete o resto e guarde.', true);
    document.getElementById('lx-reg-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  reset() {
    this.bed = this.lxpo = null;
    this.ref = null;
    for (const p of ['bed-ctv', 'bed-hr', 'bed-pos', 'bed-res']) this.d.viewer.setCustomMesh(p, null);
    for (const id of ['bed-report', 'val-report', 'val-map', 'lxpo-report']) $(id).innerHTML = '';
    for (const id of ['bed-save', 'val-run', 'val-save', 'lxpo-reg']) ($(id) as HTMLButtonElement).disabled = true;
  }

  summary(): string {
    const parts: string[] = [];
    if (this.bed) parts.push(`Leito operatório: margem mínima prevista ${fmt(this.bed.minMarginMm, 1)} mm; ${fmt(this.bed.closeSurfacePct)} % da superfície junto ao tumor com margem próxima.`);
    if (this.lxpo) parts.push(`Laringe planeada vs real: ${fmt(this.lxpo.removedAsPlannedPct)} % da cartilagem planeada removida.`);
    return parts.join(' ');
  }
}
