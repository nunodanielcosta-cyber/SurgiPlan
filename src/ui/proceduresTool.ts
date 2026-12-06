import type { AnalysisClient } from '../worker/analysisClient';
import type { CentralNeck, ThyroidectomyResult, ThyroidExtent, TracheostomyLevel, TracheostomyResult } from '../core/neckProcedures';
import { mergeMeshes, segmentMesh } from '../core/fibula';
import type { Diff } from '../core/edits';
import type { Vec3 } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface ProceduresDeps {
  analysis: AnalysisClient;
  viewer: Viewer3D;
  commit: (d: Diff, text: string) => number;
  toast: (m: string, ok?: boolean) => void;
  busy: (on: boolean, msg?: string) => void;
  goTo: (p: Vec3) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (x: number | null | undefined, d = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));
const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
const ul = (a: string[], cls = '') => (a.length ? `<ul class="${cls}">${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');

/** Tiroidectomia e traqueotomia executadas no modelo (entram no histórico e podem ser desfeitas). */
export class ProceduresTool {
  thyroid: ThyroidectomyResult | null = null;
  trach: TracheostomyResult | null = null;

  constructor(private d: ProceduresDeps) {
    $('tx-run').onclick = () => void this.run('tx', () => this.thyroidectomy());
    $('tq-run').onclick = () => void this.run('tq', () => this.tracheostomy());
  }

  private async run(prefix: string, f: () => Promise<void>) {
    this.d.busy(true, 'A simular…');
    try {
      await f();
    } catch (e) {
      $(prefix + '-report').innerHTML = `<div class="alert warn small">${esc((e as Error).message)}</div>`;
    } finally {
      this.d.busy(false);
    }
  }

  private line(name: string, pts: Vec3[], color: string) {
    const segs = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
      const n: Vec3 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L, (b[2] - a[2]) / L];
      segs.push(segmentMesh(a, b, n, n, 0.8, 8));
    }
    if (segs.length) this.d.viewer.setCustomMesh(name, mergeMeshes(segs), color, 0.95, true);
  }

  private sphere(name: string, c: Vec3, r: number, color: string) {
    this.d.viewer.setCustomMesh(name, mergeMeshes([segmentMesh([c[0], c[1], c[2] - r], [c[0], c[1], c[2] + r], [0, 0, 1], [0, 0, 1], r, 14)]), color, 0.6, true);
  }

  async thyroidectomy() {
    const extent = ($('tx-extent') as HTMLSelectElement).value as ThyroidExtent;
    const central = ($('tx-central') as HTMLSelectElement).value as CentralNeck;
    const r = (this.thyroid = await this.d.analysis.run('thyroidectomy', { extent, central }));
    this.d.commit(r.diff, `Tiroidectomia simulada: ${esc(r.notes[0])}${central !== 'nenhum' ? ` + nível VI ${central}` : ''} <span class="m">(${fmt(r.removedMl, 1)} ml)</span>`);
    this.d.viewer.clearCustom('tx-');
    r.nerves.forEach((n, i) => this.line(`tx-nerve-${i}`, n.points, n.atRisk ? '#ef4444' : '#facc15'));
    r.parathyroids.forEach((p, i) => this.sphere(`tx-pth-${i}`, p.center, p.radiusMm, p.removedPct >= 50 ? '#ef4444' : '#a3e635'));
    this.d.viewer.setView('anterior');
    $('tx-report').innerHTML =
      `<table class="tbl">${row('Peça', `${fmt(r.removedMl, 1)} ml · tiroide removida ${fmt(r.glandRemovedMl, 1)} ml, fica ${fmt(r.glandLeftMl, 1)} ml${r.centralMl ? ` · nível VI ${fmt(r.centralMl, 1)} ml` : ''}`)}` +
      r.nerves.map((n) => row(esc(n.name), `${n.distMm === null ? '—' : fmt(n.distMm, 1) + ' mm da peça'}${n.atRisk ? ' · <b class="warnc">em risco</b>' : ''}`)).join('') +
      r.parathyroids.map((p) => row(esc(p.name), `${p.removedPct} % da zona na peça${p.removedPct >= 50 ? ' · <b class="warnc">autotransplante?</b>' : ''}`)).join('') +
      row('Hipocalcemia', `<b class="${r.hypocalcemiaRisk === 'baixo' ? 'ok' : 'warnc'}">${r.hypocalcemiaRisk}</b>`) +
      `</table>${ul(r.notes)}<p class="muted small">Recorrentes (amarelo; vermelho se a &lt; 10 mm da peça) e paratiroides (verde; vermelho se na peça) são estimados. Desfazer (Ctrl+Z) repõe a tiroide.</p>`;
  }

  async tracheostomy() {
    const level = ($('tq-level') as HTMLSelectElement).value as TracheostomyLevel;
    const technique = ($('tq-tech') as HTMLSelectElement).value as 'cirúrgica' | 'percutânea';
    const r = (this.trach = await this.d.analysis.run('tracheostomy', { level, technique }));
    this.d.commit(r.diff, `Traqueotomia ${technique} (anéis ${level}) <span class="m">pele–traqueia ${fmt(r.skinToTracheaMm, 0)} mm · cânula ${esc(r.cannula.text)}</span>`);
    this.d.goTo(r.skinPoint);
    this.d.viewer.setView('anterior');
    $('tq-report').innerHTML =
      `<table class="tbl">${row('Nível', `anéis ${level} (z ${fmt(r.z, 0)} mm)`)}${row('Pele → parede anterior', `${fmt(r.skinToTracheaMm, 0)} mm`)}` +
      row('Istmo', r.isthmusDivided ? '<b class="warnc">no trajeto</b>' : 'fora do trajeto') +
      row('Tronco braquiocefálico', r.bctBelowMm === null ? '—' : `${fmt(r.bctBelowMm, 0)} mm abaixo do estoma`) +
      row('Lúmen (transversal)', r.lumenWidthMm === null ? '—' : `${fmt(r.lumenWidthMm, 1)} mm`) +
      row('Cânula sugerida', `<b>${esc(r.cannula.text)}</b>`) +
      row('Percutânea', r.percutaneousOk ? '<span class="ok">possível</span>' : '<b class="warnc">preferir cirúrgica</b>') +
      `</table>${r.alerts.length ? `<div class="alert warn small">${r.alerts.map(esc).join('<br>')}</div>` : ''}${ul(r.notes)}`;
  }

  summary(): string {
    const p: string[] = [];
    if (this.thyroid) p.push(`Tiroidectomia simulada (${this.thyroid.extent}${this.thyroid.central !== 'nenhum' ? ', nível VI ' + this.thyroid.central : ''}), hipocalcemia ${this.thyroid.hypocalcemiaRisk}`);
    if (this.trach) p.push(`Traqueotomia ${this.trach.technique} anéis ${this.trach.level}, cânula ${this.trach.cannula.text}`);
    return p.join(' · ');
  }

  reset() {
    this.thyroid = this.trach = null;
    this.d.viewer.clearCustom('tx-');
    $('tx-report').innerHTML = $('tq-report').innerHTML = '';
  }
}
