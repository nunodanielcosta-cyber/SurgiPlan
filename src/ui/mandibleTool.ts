import { cuttingGuideMesh, osteotomyPlanes, plateMesh, resectSegment, type OsteotomyPlane, type PlateResult } from '../core/mandible';
import { mergeMeshes, toSTL } from '../core/fibula';
import { meshLabel } from '../core/meshing';
import { LABEL_BONE, LABEL_RECON } from '../core/labels';
import type { Diff, EditContext, SurfacePoint } from '../core/edits';
import type { MeshData } from '../core/surfaceNets';
import type { Vec3 } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface MandibleDeps {
  viewer: Viewer3D;
  ctx: () => EditContext | null;
  /** regista uma alteração do volume (histórico, desfazer, remalhar) */
  commit: (diff: Diff, text: string) => number;
  /** diff de uma entrada do histórico (null se desfeita/inexistente) */
  historyDiff: (i: number) => Diff | null;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  /** voxels da mandíbula segmentada pela IA (null se não existir) */
  mandibleMask: () => Uint8Array | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });
const num = (id: string, def: number) => {
  const v = Number(($(id) as HTMLInputElement).value);
  return Number.isFinite(v) && v > 0 ? v : def;
};

function download(buf: ArrayBuffer, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'model/stl' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Ferramenta "Mandíbula": osteotomias, guias de corte e placa de reconstrução. */
export class MandibleTool {
  points: SurfacePoint[] = [];
  planes: [OsteotomyPlane, OsteotomyPlane] | null = null;
  private resectionIdx = -1;
  private guides: MeshData[] = [];
  plate: PlateResult | null = null;

  constructor(private d: MandibleDeps) {
    $('mb-resect').addEventListener('click', () => this.resect());
    $('mb-guides').addEventListener('click', () => this.makeGuides());
    $('mb-plate').addEventListener('click', () => this.makePlate());
    $('mb-stl-guides').addEventListener('click', () => this.guides.length && download(toSTL(mergeMeshes(this.guides), 'SurgiPlan mandible guides'), 'surgiplan-guias-mandibula.stl'));
    $('mb-stl-plate').addEventListener('click', () => this.plate && download(toSTL(this.plate.mesh, 'SurgiPlan plate'), 'surgiplan-placa.stl'));
    $('mb-stl-model').addEventListener('click', () => this.exportModel());
    $('mb-clear').addEventListener('click', () => this.clear());
  }

  addPoint(hit: SurfacePoint) {
    this.points.push(hit);
    this.updatePlanes();
  }

  private updatePlanes() {
    const ctx = this.d.ctx();
    this.planes = null;
    if (ctx && this.points.length >= 2) {
      try {
        this.planes = osteotomyPlanes(ctx, this.points).planes;
      } catch {
        this.planes = null;
      }
    }
    this.buttons();
  }

  private buttons() {
    const has = this.points.length >= 2;
    ($('mb-resect') as HTMLButtonElement).disabled = !has;
    ($('mb-guides') as HTMLButtonElement).disabled = !has;
    ($('mb-plate') as HTMLButtonElement).disabled = !has;
    ($('mb-stl-guides') as HTMLButtonElement).disabled = !this.guides.length;
    ($('mb-stl-plate') as HTMLButtonElement).disabled = !this.plate;
    ($('mb-stl-model') as HTMLButtonElement).disabled = !has;
    ($('mb-clear') as HTMLButtonElement).disabled = !this.points.length;
  }

  /** Linhas a desenhar: retângulos dos planos de osteotomia. */
  overlay(): { pts: Vec3[]; color: number }[] {
    const out: { pts: Vec3[]; color: number }[] = [];
    for (const pl of this.planes ?? []) {
      const v: Vec3 = [pl.n[1] * pl.out[2] - pl.n[2] * pl.out[1], pl.n[2] * pl.out[0] - pl.n[0] * pl.out[2], pl.n[0] * pl.out[1] - pl.n[1] * pl.out[0]];
      const c = (a: number, b: number): Vec3 => [pl.p[0] + pl.out[0] * a + v[0] * b, pl.p[1] + pl.out[1] * a + v[1] * b, pl.p[2] + pl.out[2] * a + v[2] * b];
      out.push({ pts: [c(4, -16), c(4, 16), c(-22, 16), c(-22, -16), c(4, -16)], color: 0xff3b3b });
    }
    return out;
  }

  private boneMask(): Uint8Array | null {
    const ctx = this.d.ctx();
    if (!ctx) return null;
    const m = new Uint8Array(ctx.labels.length);
    const mand = this.d.mandibleMask();
    for (let i = 0; i < m.length; i++) if (ctx.labels[i] === LABEL_BONE && (!mand || mand[i])) m[i] = 1;
    // o guia assenta na anatomia pré-operatória: inclui o segmento ressecado
    const diff = this.resectionIdx >= 0 ? this.d.historyDiff(this.resectionIdx) : null;
    if (diff) for (let q = 0; q < diff.indices.length; q++) if (diff.before[q] === LABEL_BONE) m[diff.indices[q]] = 1;
    return m;
  }

  resect() {
    const ctx = this.d.ctx();
    if (!ctx || this.points.length < 2) return;
    this.d.busy(true, 'A ressecar o segmento mandibular…');
    try {
      const mand = this.d.mandibleMask();
      const r = resectSegment(ctx, this.points, num('mb-radius', 22), 1, mand ?? undefined);
      if (!r.diff.indices.length) {
        this.d.toast('Nenhum osso entre os planos: marque as osteotomias sobre a mandíbula.');
        return;
      }
      this.planes = r.planes;
      const vol = (r.diff.indices.length * ctx.spacing[0] * ctx.spacing[1] * ctx.spacing[2]) / 1000;
      this.resectionIdx = this.d.commit(
        r.diff,
        `Mandibulectomia segmentar · ${fmt(r.lengthMm, 0)} mm ao longo do contorno <span class="m">(${fmt(vol, 2)} cm³ de osso)</span>`,
      );
      this.report(`Segmento ressecado: ${fmt(r.lengthMm, 0)} mm, ${fmt(vol, 2)} cm³${mand ? ' (limitado à mandíbula segmentada pela IA)' : ''}.`);
    } catch (e) {
      this.d.toast((e as Error).message);
    } finally {
      this.d.busy(false);
      this.buttons();
    }
  }

  makeGuides() {
    const ctx = this.d.ctx();
    const bone = this.boneMask();
    if (!ctx || !bone || !this.planes) return;
    this.d.busy(true, 'A gerar os guias de corte…');
    try {
      const opts = { slotHalf: num('mb-slot', 9), thickness: num('mb-thick', 3) };
      this.guides = this.planes.map((pl, i) => cuttingGuideMesh(ctx, bone, pl, { ...opts, label: `M${i + 1}` }).mesh);
      this.d.viewer.clearCustom('mand-guide-');
      this.guides.forEach((m, i) => this.d.viewer.setCustomMesh(`mand-guide-${i}`, m, '#35b6c9'));
      this.d.log(`Guias de corte mandibulares · 2 osteotomias · fenda ${fmt(opts.slotHalf * 2, 0)} mm · espessura ${fmt(opts.thickness, 1)} mm · 3 furos de fixação cada`);
      this.report('Guias gerados (negativo da cortical vestibular, fenda no plano de osteotomia, furos de Ø 1,8 mm).');
    } catch (e) {
      this.d.toast(`Guias: ${(e as Error).message}`);
    } finally {
      this.d.busy(false);
      this.buttons();
    }
  }

  makePlate() {
    const ctx = this.d.ctx();
    if (!ctx || !this.planes || this.points.length < 2) return;
    this.d.busy(true, 'A moldar a placa…');
    try {
      this.plate = plateMesh(ctx, this.points, this.planes, { width: num('mb-pw', 7), thickness: num('mb-pt', 2.4), holeSpacing: num('mb-ph', 7) });
      this.d.viewer.setCustomMesh('mand-plate', this.plate.mesh, '#c3ccd6');
      const nearCut = (h: Vec3, pl: OsteotomyPlane) => (h[0] - pl.p[0]) * pl.n[0] + (h[1] - pl.p[1]) * pl.n[1] + (h[2] - pl.p[2]) * pl.n[2];
      const [a, b] = this.planes;
      const prox = this.plate.holes.filter((h) => nearCut(h, a) < 0).length;
      const dist = this.plate.holes.filter((h) => nearCut(h, b) < 0).length;
      const warn = prox < 3 || dist < 3 ? ' <b class="warnc">— recomendam-se ≥ 3 parafusos em cada coto</b>' : '';
      this.d.log(`Placa de reconstrução pré-moldada · ${fmt(this.plate.lengthMm, 0)} mm · ${this.plate.holes.length} furos (coto proximal ${prox}, distal ${dist})`);
      this.report(`Placa: ${fmt(this.plate.lengthMm, 0)} mm, ${this.plate.holes.length} furos — coto proximal ${prox}, distal ${dist}${warn}.`);
    } catch (e) {
      this.d.toast(`Placa: ${(e as Error).message}`);
    } finally {
      this.d.busy(false);
      this.buttons();
    }
  }

  /** Modelo para impressão e moldagem da placa: osso + reconstrução na região mandibular. */
  exportModel() {
    const ctx = this.d.ctx();
    if (!ctx || this.points.length < 2) return;
    const [nx, ny, nz] = ctx.dims, sp = ctx.spacing, o = ctx.origin;
    const lo = [0, 1, 2].map((a) => Math.min(...this.points.map((q) => q.p[a])) - 45);
    const hi = [0, 1, 2].map((a) => Math.max(...this.points.map((q) => q.p[a])) + 45);
    const crop = new Uint8Array(ctx.labels.length);
    for (let k = Math.max(0, Math.floor((lo[2] - o[2]) / sp[2])); k <= Math.min(nz - 1, Math.ceil((hi[2] - o[2]) / sp[2])); k++)
      for (let j = Math.max(0, Math.floor((lo[1] - o[1]) / sp[1])); j <= Math.min(ny - 1, Math.ceil((hi[1] - o[1]) / sp[1])); j++)
        for (let i = Math.max(0, Math.floor((lo[0] - o[0]) / sp[0])); i <= Math.min(nx - 1, Math.ceil((hi[0] - o[0]) / sp[0])); i++) {
          const id = i + nx * (j + ny * k);
          const l = ctx.labels[id];
          if (l === LABEL_BONE || l === LABEL_RECON) crop[id] = 1;
        }
    const m = meshLabel(crop, ctx.dims, ctx.spacing, ctx.origin, [1], 0.8);
    download(toSTL(m, 'SurgiPlan reconstructed mandible model'), 'surgiplan-modelo-mandibula.stl');
  }

  private report(html: string) {
    $('mb-report').innerHTML = html;
  }

  clear() {
    this.points = [];
    this.planes = null;
    this.guides = [];
    this.plate = null;
    this.resectionIdx = -1;
    this.d.viewer.clearCustom('mand-');
    this.report('');
    this.buttons();
  }

  serialize() {
    if (!this.points.length) return null;
    return {
      points: this.points,
      resectionIdx: this.resectionIdx,
      guides: this.guides.length > 0,
      plate: !!this.plate,
      inputs: Object.fromEntries(['mb-radius', 'mb-slot', 'mb-thick', 'mb-pw', 'mb-pt', 'mb-ph'].map((id) => [id, ($(id) as HTMLInputElement).value])),
    };
  }

  async restore(s: { points: SurfacePoint[]; resectionIdx: number; guides: boolean; plate: boolean; inputs: Record<string, string> }) {
    this.clear();
    for (const [id, v] of Object.entries(s.inputs ?? {})) ($(id) as HTMLInputElement).value = v;
    this.points = s.points;
    this.resectionIdx = s.resectionIdx;
    this.updatePlanes();
    if (s.guides) this.makeGuides();
    if (s.plate) this.makePlate();
  }
}
