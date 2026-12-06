import { volumeCenter, type RigidParams } from '../core/fusion';
import { comparePostop, implantDeviation, type DeviationStats, type PostopResult } from '../core/postop';
import { meshLabel } from '../core/meshing';
import type { Implant } from '../core/implant';
import type { OsteotomyPlane } from '../core/mandible';
import type { Diff } from '../core/edits';
import type { Vec3, Volume } from '../core/volume';
import type { FusionLayer } from '../viewer/sliceView';
import type { Viewer3D } from '../viewer/viewer3d';

export interface PostopDeps {
  viewer: Viewer3D;
  worker: (req: any, transfer: Transferable[], msg: string) => Promise<any>;
  volume: () => Volume | null;
  labels: () => Uint8Array | null;
  primarySeries: () => string;
  activeDiffs: () => Diff[];
  planes: () => OsteotomyPlane[];
  fibulaJoints: () => Vec3[];
  implants: () => Implant[];
  /** esconde/mostra o osso e a reconstrução no 3D (para ver o mapa de cores) */
  hideBone: (hide: boolean) => void;
  render: () => void;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }) : '—');
const num = (id: string, def: number) => {
  const v = Number(($(id) as HTMLInputElement).value);
  return Number.isFinite(v) ? v : def;
};

/** Controlo de qualidade com a TAC pós-operatória. */
export class PostopTool {
  info: { modality: string; description: string } | null = null;
  params: RigidParams = [0, 0, 0, 0, 0, 0];
  private post: Float32Array | null = null;
  private result: PostopResult | null = null;
  private implantRows: string[] = [];
  private nmi = '';

  constructor(private d: PostopDeps) {
    for (const id of ['po-dir', 'po-files'])
      ($(id) as HTMLInputElement).onchange = (e) => this.load([...((e.target as HTMLInputElement).files ?? [])]).catch((er) => this.d.toast(er.message));
    $('po-register').onclick = () => this.register(true).catch((e) => this.d.toast(e.message));
    $('po-run').onclick = () => this.run();
    $('po-clear').onclick = () => this.clear();
    $('po-show').addEventListener('input', () => this.d.render());
    $('po-actual').addEventListener('input', () => this.showActual());
    $('po-lim').addEventListener('change', () => this.result && this.run());
  }

  async load(files: File[] | ArrayBuffer[]) {
    if (!this.d.volume()) throw new Error('Abra primeiro a TAC pré-operatória (a do plano).');
    if (!files.length) return;
    const bufs = files[0] instanceof ArrayBuffer ? (files as ArrayBuffer[]) : await Promise.all((files as File[]).map((f) => f.arrayBuffer()));
    const r = await this.d.worker({ type: 'secondary', slot: 'postop', files: bufs, maxVoxels: 12e6, excludeSeries: this.d.primarySeries() || undefined }, bufs, 'A ler a TAC pós-operatória…');
    if (!r.info) throw new Error('Não encontrei imagens na pasta.');
    if (r.info.modality !== 'CT') this.d.toast('A série pós-operatória não é TAC: a comparação do osso pode não ser fiável.');
    this.info = r.info;
    $('po-info').innerHTML = `<b>${r.info.modality}</b> ${r.info.description || ''} · ${r.info.dims.join('×')} · ${fmt(r.info.spacing[0])} mm`;
    await this.register(true);
  }

  async register(autoInit: boolean) {
    const v = this.d.volume();
    if (!v || !this.info) return;
    const primary = { ...v, data: v.data.slice() };
    const r = await this.d.worker({ type: 'register', slot: 'postop', primary, init: this.params, autoInit }, [primary.data.buffer], 'A alinhar a TAC pós-operatória (informação mútua)…');
    this.params = r.params;
    this.nmi = `alinhamento NMI ${r.nmiStart.toFixed(3)} → ${r.nmi.toFixed(3)} · rot ${r.params.slice(0, 3).map((x: number) => fmt(x)).join('/')}° · trans ${r.params.slice(3).map((x: number) => fmt(x)).join('/')} mm`;
    const rs = await this.d.worker({ type: 'resample', slot: 'postop', params: this.params, center: volumeCenter(v), dims: v.dims, spacing: v.spacing, origin: v.origin }, [], 'A reamostrar a TAC pós-operatória…');
    this.post = rs.data;
    $('po-info').innerHTML += `<br>${this.nmi}. Confirme nas vistas 2D (crânio, coluna, maxilar).`;
    for (const id of ['po-register', 'po-run', 'po-clear']) ($(id) as HTMLButtonElement).disabled = false;
    this.d.render();
    this.d.log(`TAC pós-operatória carregada e alinhada (${this.nmi})`);
  }

  /** TAC pós-operatória reamostrada na grelha da pré-operatória (ou null) */
  postOnGrid(): Float32Array | null {
    return this.post;
  }

  layers(): FusionLayer[] {
    if (!this.post || !($('po-show') as HTMLInputElement).checked) return [];
    return [{ data: this.post, lo: 200, hi: 2000, cmap: 'hot', alpha: 0.55, min: num('po-hu', 250) }];
  }

  run() {
    const v = this.d.volume(), labels = this.d.labels();
    if (!v || !labels || !this.post) return;
    this.d.busy(true, 'A comparar o plano com a TAC pós-operatória…');
    setTimeout(() => {
      try {
        const regions: { name: string; center: Vec3; radiusMm: number }[] = [];
        this.d.planes().forEach((pl, i) => regions.push({ name: `Osteotomia ${i === 0 ? 'proximal' : 'distal'}`, center: pl.p, radiusMm: 12 }));
        const J = this.d.fibulaJoints();
        for (let i = 1; i < J.length; i++) {
          const c: Vec3 = [(J[i][0] + J[i - 1][0]) / 2, (J[i][1] + J[i - 1][1]) / 2, (J[i][2] + J[i - 1][2]) / 2];
          const L = Math.hypot(J[i][0] - J[i - 1][0], J[i][1] - J[i - 1][1], J[i][2] - J[i - 1][2]);
          regions.push({ name: `Segmento de fíbula ${i}`, center: c, radiusMm: Math.max(8, L / 2) });
        }
        const lim = num('po-lim', 4);
        const r = comparePostop(
          { labels, dims: v.dims, spacing: v.spacing, origin: v.origin, post: this.post!, edited: this.d.activeDiffs().map((x) => x.indices), regions, colorLimit: lim },
          { boneHU: num('po-hu', 250), metalHU: num('po-metal', 2500), marginMm: num('po-margin', 20) },
        );
        this.result = r;
        this.d.hideBone(true);
        this.d.viewer.setCustomMesh('postop-dev', r.mesh, '#ffffff', 1);
        this.showActual();
        // implantes
        this.implantRows = this.d.implants().map((im, i) => {
          const dv = implantDeviation(this.post!, v.dims, v.spacing, v.origin, im, num('po-metal', 2500));
          return dv
            ? `<tr><td>Implante ${i + 1}</td><td>${fmt(dv.entryMm)} mm</td><td>${fmt(dv.apexMm)} mm</td><td>${fmt(dv.angleDeg)}°</td><td>${dv.depthMm >= 0 ? '+' : ''}${fmt(dv.depthMm)} mm</td></tr>`
            : `<tr><td>Implante ${i + 1}</td><td colspan="4" class="muted">não encontrado na TAC pós-op</td></tr>`;
        });
        $('po-l1').textContent = `−${fmt(lim, 1)}`;
        $('po-l2').textContent = `+${fmt(lim, 1)} mm`;
        $('po-legend').classList.remove('hidden');
        $('po-report').innerHTML = this.reportHtml();
        const o = r.overall;
        this.d.log(`Controlo pós-operatório: desvio médio ${fmt(o.meanAbs, 2)} mm, P95 ${fmt(o.p95, 1)} mm, ${fmt(o.within2, 0)} % ≤ 2 mm · Dice ${fmt(r.dice, 2)}`);
      } catch (e) {
        this.d.toast((e as Error).message);
      } finally {
        this.d.busy(false);
      }
    }, 30);
  }

  private showActual() {
    const v = this.d.volume();
    if (!v || !this.post || !this.result || !($('po-actual') as HTMLInputElement).checked) {
      this.d.viewer.setCustomMesh('postop-actual', null);
      return;
    }
    const hu = num('po-hu', 250), metal = num('po-metal', 2500);
    const m = new Uint8Array(this.post.length);
    const [nx, ny] = v.dims;
    const lo = this.result.lo, hi = this.result.hi;
    const i0 = Math.round((lo[0] - v.origin[0]) / v.spacing[0]), i1 = Math.round((hi[0] - v.origin[0]) / v.spacing[0]);
    const j0 = Math.round((lo[1] - v.origin[1]) / v.spacing[1]), j1 = Math.round((hi[1] - v.origin[1]) / v.spacing[1]);
    const k0 = Math.round((lo[2] - v.origin[2]) / v.spacing[2]), k1 = Math.round((hi[2] - v.origin[2]) / v.spacing[2]);
    for (let k = k0; k <= k1; k++)
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const id = i + nx * (j + ny * k);
          const x = this.post[id];
          m[id] = x >= metal ? 2 : x >= hu ? 1 : 0;
        }
    this.d.viewer.setCustomMesh('postop-actual', meshLabel(m, v.dims, v.spacing, v.origin, [1], 1), '#f1f5f9', 0.35);
    this.d.viewer.setCustomMesh('postop-metal', meshLabel(m, v.dims, v.spacing, v.origin, [2], 0.6), '#a5b4fc', 0.9);
  }

  private row(name: string, s: DeviationStats) {
    return `<tr><td>${name}</td><td>${fmt(s.meanAbs, 2)}</td><td>${fmt(s.rms, 2)}</td><td>${fmt(s.p95, 1)}</td><td>${fmt(s.max, 1)}</td><td>${fmt(s.within2, 0)} %</td><td>${s.meanSigned >= 0 ? '+' : ''}${fmt(s.meanSigned, 2)}</td></tr>`;
  }

  private reportHtml(): string {
    const r = this.result;
    if (!r) return '';
    return (
      `<table class="tbl"><tr><th>Superfície</th><th>|d| médio</th><th>RMS</th><th>P95</th><th>Máx.</th><th>≤ 2 mm</th><th>Sinal</th></tr>` +
      this.row('Toda a zona operada', r.overall) +
      r.regions.map((x) => this.row(x.name, x.stats)).join('') +
      `</table><p class="small">Valores em mm. Sinal + = osso real aquém do plano; − = osso real além do plano. ` +
      `Dice ${fmt(r.dice, 2)} · osso planeado ${fmt(r.plannedCm3, 1)} cm³ / real ${fmt(r.actualCm3, 1)} cm³ · metal ${fmt(r.metalCm3, 2)} cm³.</p>` +
      (this.implantRows.length ? `<table class="tbl"><tr><th>Implante</th><th>Plataforma</th><th>Ápex</th><th>Eixo</th><th>Profund.</th></tr>${this.implantRows.join('')}</table>` : '') +
      `<p class="muted small">Inclui o erro do registo e da segmentação por limiar (≈ 1 voxel). O metal (placa, parafusos) causa artefactos perto das osteotomias.</p>`
    );
  }

  clear() {
    this.post = null;
    this.result = null;
    this.info = null;
    this.implantRows = [];
    this.d.viewer.clearCustom('postop-');
    this.d.hideBone(false);
    $('po-legend').classList.add('hidden');
    for (const id of ['po-info', 'po-report']) $(id).innerHTML = '';
    for (const id of ['po-register', 'po-run', 'po-clear']) ($(id) as HTMLButtonElement).disabled = true;
    this.d.render();
  }

  summary(): string {
    return this.result ? `<b>Controlo pós-operatório</b> (${this.nmi})${this.reportHtml()}` : '';
  }
}
