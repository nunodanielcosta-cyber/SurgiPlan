import { fitMidPlane, mirrorTemplate, reflect, type MidPlane, type MirrorResult } from '../core/symmetry';
import { meshLabel } from '../core/meshing';
import { toSTL } from '../core/fibula';
import { LABEL_BONE, LABEL_NONE, LABEL_RECON } from '../core/labels';
import type { EditContext } from '../core/edits';
import type { Vec3 } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface MirrorDeps {
  viewer: Viewer3D;
  ctx: () => EditContext | null;
  cursorWorld: () => Vec3 | null;
  /** máscara do osso antes do plano (para o plano médio não ser afetado pelas ressecções) */
  preopLabels: () => Uint8Array | null;
  addStructure: (name: string, voxels: Iterable<number>, o?: { color?: string; source?: string; opacity?: number }) => Promise<number | null>;
  setMidX: (x: number) => void;
  pickMode: () => void;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  redraw: () => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });

function download(buf: ArrayBuffer, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'model/stl' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Molde em espelho do lado saudável. */
export class MirrorTool {
  plane: MidPlane | null = null;
  center: Vec3 | null = null;
  result: MirrorResult | null = null;
  private fitText = '';

  constructor(private d: MirrorDeps) {
    $('mi-plane').onclick = () => this.fit();
    $('mi-pick').onclick = () => {
      if (!this.plane && !this.fit()) return;
      this.d.pickMode();
      this.d.toast('Clique no osso (ou na pele) no centro do defeito.', true);
    };
    $('mi-cursor').onclick = () => {
      const p = this.d.cursorWorld();
      if (p) this.setCenter(p);
    };
    $('mi-radius').onchange = () => this.center && this.compute();
    $('mi-tissue').onchange = () => {
      this.plane = null;
      if (this.center) this.compute();
    };
    $('mi-struct').onclick = () => this.saveStructure();
    $('mi-stl').onclick = () => this.stl(false);
    $('mi-stl-missing').onclick = () => this.stl(true);
    $('mi-clear').onclick = () => this.clear();
  }

  private tissue() {
    return ($('mi-tissue') as HTMLSelectElement).value as 'bone' | 'face';
  }

  private mask(labels: Uint8Array): Uint8Array {
    const bone = this.tissue() === 'bone';
    const m = new Uint8Array(labels.length);
    for (let i = 0; i < m.length; i++) {
      const l = labels[i];
      m[i] = bone ? (l === LABEL_BONE ? 1 : 0) : l !== LABEL_NONE && l !== LABEL_RECON ? 1 : 0;
    }
    return m;
  }

  /** Ajusta o plano médio-sagital (anatomia pré-operatória). */
  fit(): boolean {
    const ctx = this.d.ctx();
    if (!ctx) return false;
    this.d.busy(true, 'A ajustar o plano médio-sagital…');
    try {
      const pre = this.d.preopLabels() ?? ctx.labels;
      const f = fitMidPlane(this.mask(pre), ctx.dims, ctx.spacing, ctx.origin);
      this.plane = f.plane;
      this.d.setMidX(f.midX);
      this.fitText =
        `Plano médio: x = ${fmt(f.midX)} mm · rotação ${fmt(f.yawDeg)}° · inclinação ${fmt(f.rollDeg)}° · ` +
        `assimetria residual ${fmt(f.residualMm, 2)} mm (antes ${fmt(f.startResidualMm, 2)} mm)`;
      $('mi-info').textContent = this.fitText;
      this.d.redraw();
      return true;
    } catch (e) {
      this.d.toast((e as Error).message);
      return false;
    } finally {
      this.d.busy(false);
    }
  }

  setCenter(p: Vec3) {
    if (!this.plane && !this.fit()) return;
    this.center = p;
    this.compute();
  }

  private compute() {
    const ctx = this.d.ctx();
    if (!ctx || !this.plane || !this.center) return;
    this.d.busy(true, 'A criar o molde em espelho…');
    try {
      const R = Number(($('mi-radius') as HTMLInputElement).value) || 35;
      // fonte: lado saudável na anatomia atual (o lado operado é o do defeito)
      const cur = this.mask(ctx.labels);
      this.result = mirrorTemplate(cur, cur, ctx.dims, ctx.spacing, ctx.origin, this.plane, this.center, R);
      const r = this.result;
      if (!r.template.length) {
        this.d.toast('O lado oposto não tem este tecido nesta região: aumente o raio ou clique noutro ponto.');
        this.d.viewer.clearCustom('mirror-');
        return;
      }
      const full = new Uint8Array(ctx.labels.length);
      for (const i of r.template) full[i] = 1;
      const missing = new Uint8Array(ctx.labels.length);
      for (const i of r.missing) missing[i] = 1;
      this.d.viewer.setCustomMesh('mirror-tpl', meshLabel(full, ctx.dims, ctx.spacing, ctx.origin, [1], 1), '#5ec8ff', 0.35);
      this.d.viewer.setCustomMesh('mirror-missing', r.missing.length > 20 ? meshLabel(missing, ctx.dims, ctx.spacing, ctx.origin, [1], 1) : null, '#f97316', 0.9);
      const side = reflect(this.plane, this.center)[0] > this.center[0] ? 'direito' : 'esquerdo';
      $('mi-info').innerHTML =
        `${this.fitText}<br><b>Molde (lado ${side}):</b> ${fmt(r.templateCm3, 1)} cm³ · ` +
        `<span style="color:#f97316">em falta ${fmt(r.missingCm3, 1)} cm³</span> · ${fmt(r.overlapPct, 0)} % já presente`;
      this.d.log(`Molde em espelho (${this.tissue() === 'bone' ? 'osso' : 'contorno facial'}, lado ${side}): ${fmt(r.templateCm3, 1)} cm³, em falta ${fmt(r.missingCm3, 1)} cm³`);
      this.buttons();
      this.d.redraw();
    } finally {
      this.d.busy(false);
    }
  }

  private async saveStructure() {
    if (!this.result) return;
    const name = this.tissue() === 'bone' ? 'Molde em espelho (osso)' : 'Molde em espelho (contorno)';
    await this.d.addStructure(name, this.result.missing.length ? this.result.missing : this.result.template, { color: '#f97316', source: 'espelho', opacity: 0.8 });
    this.d.toast(`"${name}" guardado nas estruturas (exporta em DICOM SEG/RTSTRUCT).`, true);
  }

  private stl(missingOnly: boolean) {
    const ctx = this.d.ctx();
    if (!ctx || !this.result) return;
    const m = new Uint8Array(ctx.labels.length);
    for (const i of missingOnly ? this.result.missing : this.result.template) m[i] = 1;
    download(toSTL(meshLabel(m, ctx.dims, ctx.spacing, ctx.origin, [1], 1), 'SurgiPlan mirror template'), missingOnly ? 'surgiplan-espelho-falta.stl' : 'surgiplan-molde-espelho.stl');
  }

  private buttons() {
    const has = !!this.result?.template.length;
    for (const id of ['mi-struct', 'mi-stl']) ($(id) as HTMLButtonElement).disabled = !has;
    ($('mi-stl-missing') as HTMLButtonElement).disabled = !this.result?.missing.length;
    ($('mi-clear') as HTMLButtonElement).disabled = !this.plane && !has;
  }

  /** Linhas a desenhar: traço do plano médio e o ponto escolhido. */
  overlay(): { pts: Vec3[]; color: number }[] {
    const ctx = this.d.ctx();
    if (!this.plane || !ctx) return [];
    const n = this.plane.n;
    // retângulo do plano à volta do centro do volume
    const c: Vec3 = [0, 1, 2].map((a) => ctx.origin[a] + (ctx.dims[a] * ctx.spacing[a]) / 2) as Vec3;
    const t = n[0] * c[0] + n[1] * c[1] + n[2] * c[2] - this.plane.d;
    const p0: Vec3 = [c[0] - t * n[0], c[1] - t * n[1], c[2] - t * n[2]];
    const u0: Vec3 = [0, 1, 0], v0: Vec3 = [0, 0, 1];
    const proj = (v: Vec3): Vec3 => {
      const k = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
      return [v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]];
    };
    const u = proj(u0), v = proj(v0);
    const hy = (ctx.dims[1] * ctx.spacing[1]) / 2, hz = (ctx.dims[2] * ctx.spacing[2]) / 2;
    const P = (a: number, b: number): Vec3 => [p0[0] + u[0] * a + v[0] * b, p0[1] + u[1] * a + v[1] * b, p0[2] + u[2] * a + v[2] * b];
    const out = [{ pts: [P(-hy, -hz), P(hy, -hz), P(hy, hz), P(-hy, hz), P(-hy, -hz)], color: 0x5ec8ff }];
    if (this.center) out.push({ pts: [this.center], color: 0xf97316 });
    return out;
  }

  clear() {
    this.plane = null;
    this.center = null;
    this.result = null;
    this.fitText = '';
    this.d.viewer.clearCustom('mirror-');
    $('mi-info').textContent = '';
    this.buttons();
    this.d.redraw();
  }

  summary(): string {
    return this.result ? $('mi-info').innerHTML : '';
  }
}
