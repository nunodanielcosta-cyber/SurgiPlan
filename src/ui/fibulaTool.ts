import { cuttingGuide, mergeMeshes, planFibula, planMeshes, toSTL, type FibulaPlan } from '../core/fibula';
import type { SurfacePoint } from '../core/edits';
import { harvestFit, type LegFibulaResult, type LegSide } from '../core/fibulaCT';
import type { Vec3 } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface FibulaDeps {
  viewer: Viewer3D;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  /** pedido ao worker principal (leitura de DICOM) */
  worker?: (req: any, transfer: Transferable[], msg: string) => Promise<any>;
  primarySeries?: () => string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });
const SEG_COLORS = ['#e9c46a', '#f4a261', '#e9d8a6', '#d4a373'];

function download(buf: ArrayBuffer, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'model/stl' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Ferramenta "Fíbula": planeamento de reconstrução mandibular com retalho livre de fíbula. */
export class FibulaTool {
  points: SurfacePoint[] = [];
  plan: FibulaPlan | null = null;
  leg: LegFibulaResult | null = null;

  constructor(private d: FibulaDeps) {
    for (const id of ['fb-leg-dir', 'fb-leg-files'])
      ($(id) as HTMLInputElement).onchange = (e) => this.loadLeg([...((e.target as HTMLInputElement).files ?? [])]).catch((er) => this.d.toast(er.message));
    $('fb-stl-segs').addEventListener('click', () => this.exportSegments());
    $('fb-stl-guide').addEventListener('click', () => this.exportGuide());
    $('fb-clear').addEventListener('click', () => this.clear());
  }

  private radius() {
    return (Number(($('fb-diam') as HTMLInputElement).value) || 14) / 2;
  }

  /** Eixo da neomandíbula: ponto clicado deslocado para dentro do osso. */
  centerline(): Vec3[] {
    const off = Number(($('fb-offset') as HTMLInputElement).value);
    const o = Number.isFinite(off) ? off : this.radius();
    return this.points.map((q) => [q.p[0] - q.n[0] * o, q.p[1] - q.n[1] * o, q.p[2] - q.n[2] * o] as Vec3);
  }

  compute() {
    if (this.points.length < 2) return;
    try {
      const segSel = Number(($('fb-seg') as HTMLSelectElement).value);
      this.plan = planFibula(this.centerline(), {
        segments: segSel,
        minSegment: Number(($('fb-min') as HTMLInputElement).value) || 20,
        maxDev: Number(($('fb-maxdev') as HTMLInputElement).value) || 3,
        maxSegments: 4,
      });
    } catch (e) {
      this.d.toast((e as Error).message);
      return;
    }
    const p = this.plan;
    this.d.viewer.clearCustom('fibula-');
    planMeshes(p, this.radius()).forEach((m, i) => this.d.viewer.setCustomMesh(`fibula-${i}`, m, SEG_COLORS[i % SEG_COLORS.length]));
    this.renderReport();
    this.renderLeg();
    ($('fb-stl-segs') as HTMLButtonElement).disabled = false;
    ($('fb-stl-guide') as HTMLButtonElement).disabled = false;
    ($('fb-clear') as HTMLButtonElement).disabled = false;
    ($('fb-apply') as HTMLButtonElement).disabled = false;
    this.d.log(
      `Reconstrução com fíbula: ${p.lengths.length} segmento(s) (${p.lengths.map((l) => fmt(l, 0)).join(' + ')} mm = ${fmt(p.totalLength, 0)} mm)` +
        `<span class="m"> · cunhas ${p.wedgeAngles.map((a) => fmt(a, 0) + '°').join(', ') || '—'} · desvio máx. ${fmt(p.maxDevMm, 1)} mm</span>`,
    );
  }

  private renderReport() {
    const p = this.plan!;
    const rows = p.lengths
      .map((l, i) => {
        const w = i < p.wedgeAngles.length ? `${fmt(p.wedgeAngles[i], 0)}° (rot. ${fmt(p.wedgeRotations[i], 0)}°)` : '—';
        return `<tr><td><span class="dot" style="background:${SEG_COLORS[i % 4]}"></span>${i + 1}</td><td>${fmt(l, 1)} mm</td><td>${w}</td></tr>`;
      })
      .join('');
    const harvest = p.totalLength + 20;
    $('fb-report').innerHTML =
      `<table class="tbl"><tr><th>Seg.</th><th>Comprimento</th><th>Cunha até ao seguinte</th></tr>${rows}</table>` +
      `<p class="small">Desvio da curva planeada: máx. ${fmt(p.maxDevMm, 1)} mm · médio ${fmt(p.meanDevMm, 1)} mm<br>` +
      `Osso a colher: ≈ ${fmt(harvest / 10, 1)} cm (inclui 1 cm de margem em cada extremo)` +
      `${harvest > 220 ? ' — <b class="warnc">excede o comprimento útil habitual (~22 cm, preservando 6–7 cm proximais e distais)</b>' : ''}</p>` +
      this.svg();
  }

  async loadLeg(files: File[]) {
    if (!files.length || !this.d.worker) return;
    const bufs = await Promise.all(files.map((f) => f.arrayBuffer()));
    const side = (($('fb-leg-side') as HTMLSelectElement).value || undefined) as LegSide | undefined;
    const r = await this.d.worker({ type: 'leg', files: bufs, side, excludeSeries: this.d.primarySeries?.() || undefined }, bufs, 'A ler a TAC da perna…');
    this.applyLeg(r.result);
  }

  /** Usa o perónio medido: diâmetro, zona utilizável e perfurantes. */
  applyLeg(r: LegFibulaResult) {
    this.leg = r;
    ($('fb-diam') as HTMLInputElement).value = String(Math.round(r.diam.mean * 2) / 2);
    this.renderLeg();
    if (this.plan) {
      this.compute();
    }
    this.d.log(`TAC da perna ${r.side}: perónio ${fmt(r.lengthMm / 10, 1)} cm, Ø ${fmt(r.diam.mean, 1)} mm, zona utilizável ${fmt(r.usable.lengthMm / 10, 1)} cm${r.contrast ? `, ${r.perforators.length} perfurante(s)` : ', sem contraste'}`);
  }

  private renderLeg() {
    const r = this.leg;
    if (!r) return;
    let fit = '';
    if (this.plan) {
      const f = harvestFit(r, this.plan.lengths);
      fit =
        `<tr><td>Colheita necessária</td><td>${fmt(f.needMm / 10, 1)} cm ${f.ok ? '<span class="ok">cabe</span>' : '<b class="warnc">não cabe na zona utilizável</b>'}</td></tr>` +
        `<tr><td>Posição</td><td>de ${fmt(f.startMm / 10, 1)} a ${fmt((f.startMm + f.needMm) / 10, 1)} cm da cabeça · pedículo ≈ ${fmt(f.pedicleMm / 10, 1)} cm</td></tr>` +
        f.segs.map((s, i) => `<tr><td>Segmento ${i + 1}</td><td>${fmt(s.from / 10, 1)}–${fmt(s.to / 10, 1)} cm${r.contrast ? (s.perforators.length ? ` · perfurante a ${s.perforators.map((x) => fmt(x / 10, 1)).join(', ')} cm` : ' · <span class="warnc">sem perfurante</span>') : ''}</td></tr>`).join('') +
        (r.contrast ? `<tr><td>Ilha cutânea</td><td>${f.skinPaddleAtMm !== null ? `centrar a ${fmt(f.skinPaddleAtMm / 10, 1)} cm da cabeça` : '<b class="warnc">sem perfurante na zona colhida</b>'}</td></tr>` : '');
    }
    $('fb-leg-report').innerHTML =
      `<table class="tbl"><tr><td>Perónio ${r.side}</td><td>${fmt(r.lengthMm / 10, 1)} cm${r.truncated.head || r.truncated.ankle ? ' (cortado pelo exame)' : ''}</td></tr>` +
      `<tr><td>Diâmetro</td><td>${fmt(r.diam.min, 1)} / ${fmt(r.diam.mean, 1)} / ${fmt(r.diam.max, 1)} mm (mín./médio/máx.)</td></tr>` +
      `<tr><td>Zona utilizável</td><td>${fmt(r.usable.fromMm / 10, 1)}–${fmt(r.usable.toMm / 10, 1)} cm da cabeça (${fmt(r.usable.lengthMm / 10, 1)} cm)</td></tr>` +
      `<tr><td>Perfurantes</td><td>${r.contrast ? (r.perforators.length ? r.perforators.map((p) => `${fmt(p.fromHeadMm / 10, 1)} cm (pele a ${p.toSkinMm} mm)`).join(' · ') : 'nenhuma visível') : 'sem contraste'}</td></tr>` +
      fit +
      `</table><ul>${r.notes.map((n) => `<li>${n}</li>`).join('')}</ul>`;
  }

  /** Esquema da fíbula reta com os cortes (vista lateral; a rotação de cada cunha vem na tabela). */
  private svg(): string {
    const p = this.plan!;
    const R = this.radius();
    const lead = 10;
    const L = p.totalLength + 2 * lead;
    const W = 290, sx = (W - 20) / L, y0 = 34, H = 2 * R * sx * 1.6 + 4;
    const X = (x: number) => 10 + x * sx;
    let out = `<svg viewBox="0 0 ${W} ${y0 + H + 34}" class="fbsvg" role="img" aria-label="Plano de cortes da fíbula">`;
    out += `<rect x="${X(0)}" y="${y0}" width="${L * sx}" height="${H}" rx="4" class="bone"/>`;
    out += `<rect x="${X(0)}" y="${y0}" width="${lead * sx}" height="${H}" class="waste"/><rect x="${X(L - lead)}" y="${y0}" width="${lead * sx}" height="${H}" class="waste"/>`;
    let x = lead;
    out += `<line x1="${X(x)}" y1="${y0 - 4}" x2="${X(x)}" y2="${y0 + H + 4}" class="cut"/>`;
    p.lengths.forEach((l, i) => {
      out += `<text x="${X(x + l / 2)}" y="${y0 - 8}" class="lbl">${fmt(l, 0)}</text>`;
      x += l;
      if (i < p.wedgeAngles.length) {
        const half = Math.tan((p.wedgeAngles[i] * Math.PI) / 360) * H * 1.0;
        out += `<polygon points="${X(x) - half},${y0} ${X(x) + half},${y0} ${X(x)},${y0 + H}" class="wedge"/>`;
        out += `<text x="${X(x)}" y="${y0 + H + 14}" class="lbl">${fmt(p.wedgeAngles[i], 0)}°</text>`;
      } else out += `<line x1="${X(x)}" y1="${y0 - 4}" x2="${X(x)}" y2="${y0 + H + 4}" class="cut"/>`;
    });
    out += `<text x="${X(0)}" y="${y0 + H + 28}" class="lbl" text-anchor="start">proximal</text><text x="${X(L)}" y="${y0 + H + 28}" class="lbl" text-anchor="end">distal</text>`;
    return out + '</svg>';
  }

  exportSegments() {
    if (!this.plan) return;
    download(toSTL(mergeMeshes(planMeshes(this.plan, this.radius())), 'SurgiPlan fibula segments'), 'surgiplan-fibula-segmentos.stl');
  }

  exportGuide() {
    if (!this.plan) return;
    const g = cuttingGuide(this.plan, { radius: this.radius() });
    download(toSTL(g.mesh, 'SurgiPlan fibula cutting guide'), 'surgiplan-guia-corte-fibula.stl');
    this.d.toast(`Guia de corte exportado (${fmt(g.lengthMm, 0)} mm, ${g.cuts.length} fendas).`, true);
  }

  clear() {
    this.points = [];
    this.plan = null;
    this.d.viewer.clearCustom('fibula-');
    $('fb-report').innerHTML = '';
    for (const id of ['fb-stl-segs', 'fb-stl-guide', 'fb-clear', 'fb-apply']) ($(id) as HTMLButtonElement).disabled = true;
  }
}
