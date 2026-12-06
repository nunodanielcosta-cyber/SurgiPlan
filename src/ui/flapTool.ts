import {
  designFlap, extractPatch, fromLocal, SheetLifter, simulateFlap2D, strainColor, tangentFrame,
  type FlapDesign, type FlapParams, type FlapResult, type FlapType, type Frame, type P2, type SkinModel,
} from '../core/flaps';
import { raymarch, type EditContext, type PickOptions, type SurfacePoint } from '../core/edits';
import { LABEL_SKIN } from '../core/labels';
import type { Vec3 } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface FlapDeps {
  viewer: Viewer3D;
  ctx: () => EditContext | null;
  pick: () => PickOptions;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  skinColor: () => string;
}

const TYPE_NAMES: Record<FlapType, string> = {
  advancement: 'Retalho de avanço unipediculado',
  rotation: 'Retalho de rotação',
  rhomboid: 'Retalho romboide (Limberg)',
  primary: 'Encerramento direto fusiforme',
  bilobed: 'Retalho bilobado (Zitelli)',
  vy: 'Retalho de avanço em V-Y',
  nasolabial: 'Retalho nasogeniano (transposição)',
};
/** proporção por omissão de cada desenho na comparação */
const DEFAULT_RATIO: Record<FlapType, number> = { advancement: 1.5, rotation: 4, rhomboid: 2, primary: 3, bilobed: 2, vy: 2, nasolabial: 2 };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });

/** Ferramenta "Retalho local": desenho sobre a pele, simulação e mapa de tensão. */
export class FlapTool {
  center: SurfacePoint | null = null;
  private sim: {
    frame: Frame;
    design: FlapDesign;
    result: FlapResult;
    from: Float32Array;
    to: Float32Array;
    strainColors: Float32Array;
    plainColors: Float32Array;
    hidden: Uint32Array;
  } | null = null;

  constructor(private d: FlapDeps) {
    for (const id of ['f-type', 'f-radius', 'f-angle', 'f-ratio', 'f-rstl']) $(id).addEventListener('input', () => this.onParams());
    $('f-compare').addEventListener('click', () => this.compare());
    $('f-progress').addEventListener('input', () => this.applyProgress());
    $('f-tension').addEventListener('change', () => this.applyProgress());
    $('f-clear').addEventListener('click', () => this.clear());
    this.onParams();
  }

  params(): FlapParams {
    return {
      type: ($('f-type') as HTMLSelectElement).value as FlapType,
      radius: Number(($('f-radius') as HTMLInputElement).value) || 10,
      ratio: Number(($('f-ratio') as HTMLInputElement).value) || 2,
    };
  }
  /** modelo de pele escolhido (null = modelo elástico linear antigo) */
  skinModel(designAngle: number): SkinModel | undefined {
    if (!($('f-model') as HTMLInputElement).checked) return undefined;
    const rstlOn = ($('f-rstl-on') as HTMLInputElement).checked;
    const und = ($('f-under') as HTMLInputElement).value;
    return {
      nonlinear: true,
      rstlDeg: rstlOn ? Number(($('f-rstl') as HTMLInputElement).value) - designAngle : null,
      anisotropy: 1.6,
      undermineMm: und === '' ? undefined : Number(und),
    };
  }

  private angle() {
    return Number(($('f-angle') as HTMLInputElement).value) || 0;
  }

  private onParams() {
    const p = this.params();
    $('f-angle-v').textContent = `${this.angle()}°`;
    $('f-rstl-v').textContent = `${($('f-rstl') as HTMLInputElement).value}°`;
    $('f-ratio-lbl').textContent = p.type === 'advancement' ? 'Comprimento / diâmetro' : p.type === 'rotation' ? 'Raio do arco / raio do defeito' : p.type === 'primary' ? 'Comprimento / largura' : p.type === 'bilobed' ? 'Comprimento do 2.º lobo / raio' : p.type === 'vy' ? 'Comprimento do V / diâmetro' : p.type === 'nasolabial' ? 'Comprimento / largura' : '—';
    ($('f-ratio') as HTMLInputElement).disabled = p.type === 'rhomboid';
    if (this.center && !this.sim) this.d.viewer.requestRender();
  }

  setCenter(hit: SurfacePoint) {
    this.clear();
    this.center = hit;
  }

  /** Converte um ponto do desenho (coordenadas locais) num ponto da pele. */
  private lift(f: Frame, x: number, y: number, ctx: EditContext, pick: PickOptions): Vec3 {
    const from = fromLocal(f, x, y, 40);
    const hit = raymarch(ctx, from, [-f.normal[0], -f.normal[1], -f.normal[2]], pick);
    if (hit && Math.hypot(hit.p[0] - from[0], hit.p[1] - from[1], hit.p[2] - from[2]) < 90) return hit.p;
    return fromLocal(f, x, y, 0);
  }

  /** Linhas do desenho (para a sobreposição 3D). */
  designLines(): { pts: Vec3[]; color: number; closed: boolean }[] {
    const ctx = this.d.ctx();
    if (!this.center || !ctx) return [];
    const pick = this.d.pick();
    const f = this.sim?.frame ?? tangentFrame(this.center.p, this.center.n, this.angle());
    const des = this.sim?.design ?? designFlap(this.params());
    const dens = (pl: P2[], closed: boolean) => {
      const out: Vec3[] = [];
      const list = closed ? [...pl, pl[0]] : pl;
      for (let i = 0; i + 1 < list.length; i++) {
        const [a, b] = [list[i], list[i + 1]];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const n = Math.max(1, Math.ceil(L / 1.5));
        for (let k = 0; k < n; k++) out.push(this.lift(f, a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, ctx, pick));
      }
      if (!closed) out.push(this.lift(f, list.at(-1)![0], list.at(-1)![1], ctx, pick));
      return out;
    };
    if (this.sim) return []; // após simular, a pele deformada substitui o desenho
    return [
      { pts: dens(des.defect, true), color: 0xff4040, closed: false },
      ...des.incisions.map((pl) => ({ pts: dens(pl, false), color: 0xff4fd8, closed: false })),
      { pts: dens(des.flap, true), color: 0x4fe3ff, closed: false },
    ];
  }

  /** Simula todos os desenhos no mesmo ponto e ordena-os (tensão nas suturas, zonas de risco, encerramento). */
  compare() {
    const skin = this.d.viewer.getMeshData(LABEL_SKIN);
    if (!this.center || !skin) return this.d.toast('Clique primeiro na pele, no centro do defeito.');
    this.d.busy(true, 'A comparar desenhos…');
    setTimeout(() => {
      try {
        const r = Number(($('f-radius') as HTMLInputElement).value) || 10;
        const types: FlapType[] = ['primary', 'advancement', 'rotation', 'rhomboid', 'bilobed', 'vy', 'nasolabial'];
        const rows: { t: FlapType; m: FlapResult['metrics']; score: number }[] = [];
        for (const t of types) {
          const design = designFlap({ type: t, radius: r, ratio: DEFAULT_RATIO[t] });
          // o fusiforme e o avanço alinham-se com as RSTL se estiverem definidas
          const rstlOn = ($('f-rstl-on') as HTMLInputElement).checked;
          const ang = rstlOn && (t === 'primary' || t === 'advancement' || t === 'vy') ? Number(($('f-rstl') as HTMLInputElement).value) : this.angle();
          const frame = tangentFrame(this.center!.p, this.center!.n, ang);
          const patch = extractPatch(skin, frame, Math.max(40, 0.9 * design.size + 12));
          const res = simulateFlap2D(patch.sheet, design, 220, this.skinModel(ang) ?? { nonlinear: true });
          const m = res.metrics;
          const score = m.sutureStrainPct + 0.3 * m.sutureTensionIdx + 40 * m.highStrainCm2 + 5 * m.dogEarCm2 + Math.max(0, 85 - m.closedPct);
          rows.push({ t, m, score });
        }
        rows.sort((a, b) => a.score - b.score);
        $('f-compare-report').innerHTML =
          `<table class="tbl"><tr><th>Desenho</th><th>Suturas</th><th>Tensão</th><th>&gt; 30 %</th><th>Pregas</th><th>Fecho</th></tr>` +
          rows.map((x, i) => `<tr${i === 0 ? ' class="ok"' : ''}><td>${i === 0 ? '<b>' : ''}${TYPE_NAMES[x.t]}${i === 0 ? '</b>' : ''}</td><td>${fmt(x.m.sutureStrainPct, 0)} %</td><td>${fmt(x.m.sutureTensionIdx, 0)}</td><td>${fmt(x.m.highStrainCm2, 2)} cm²</td><td>${fmt(x.m.dogEarCm2, 2)} cm²</td><td>${fmt(x.m.closedPct, 0)} %</td></tr>`).join('') +
          `</table><p class="small">Melhor neste ponto: <b>${TYPE_NAMES[rows[0].t]}</b>. Escolha-o em «Tipo» e prima Aplicar para ver a simulação.</p>`;
        this.compared = rows.map((x) => ({ type: x.t, ...x.m }));
      } catch (e) {
        this.d.toast(`Não foi possível comparar: ${(e as Error).message}`);
      } finally {
        this.d.busy(false);
      }
    }, 20);
  }
  compared: ({ type: FlapType } & FlapResult['metrics'])[] | null = null;

  simulate() {
    const ctx = this.d.ctx();
    if (!this.center || !ctx) return;
    const skin = this.d.viewer.getMeshData(LABEL_SKIN);
    if (!skin) {
      this.d.toast('Superfície cutânea ainda não disponível.');
      return;
    }
    this.d.busy(true, 'A simular o retalho…');
    try {
      const p = this.params();
      const frame = tangentFrame(this.center.p, this.center.n, this.angle());
      const design = designFlap(p);
      const patch = extractPatch(skin, frame, Math.max(40, 0.9 * design.size + 12));
      const result = simulateFlap2D(patch.sheet, design, 220, this.skinModel(this.angle()));
      const pick = this.d.pick();
      const n = patch.vertexIds.length;
      const from = new Float32Array(3 * n);
      const to = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) from.set(skin.positions.subarray(3 * patch.vertexIds[i], 3 * patch.vertexIds[i] + 3), 3 * i);
      // reprojeção na malha suavizada da pele (interpolação baricêntrica na folha aplanada)
      const lifter = new SheetLifter(patch.sheet, from);
      for (let i = 0; i < n; i++) {
        const v = patch.vertexIds[i];
        const x = result.pos[2 * i], y = result.pos[2 * i + 1];
        const q = lifter.lift(x, y) ?? this.lift(frame, x, y, ctx, pick);
        // ligeiramente acima da pele original (ao longo da normal local), para não lutar com ela
        to[3 * i] = q[0] + skin.normals[3 * v] * 0.2;
        to[3 * i + 1] = q[1] + skin.normals[3 * v + 1] * 0.2;
        to[3 * i + 2] = q[2] + skin.normals[3 * v + 2] * 0.2;
      }
      const c = parseInt(this.d.skinColor().slice(1), 16);
      const neutral: [number, number, number] = [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
      // cores sRGB → lineares (o atributo de cor do three.js é linear)
      const lin = (x: number) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));
      const strainColors = new Float32Array(3 * n);
      const plainColors = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) {
        strainColors.set(strainColor(result.strain[i], neutral).map(lin), 3 * i);
        plainColors.set(neutral.map(lin), 3 * i);
      }
      // a pele original só desaparece no defeito excisado (o resto fica por baixo da pele simulada)
      const hidden: number[] = [];
      for (let i = 0; i < n; i++) if (result.removed[i]) hidden.push(patch.vertexIds[i]);
      this.sim = { frame, design, result, from, to, strainColors, plainColors, hidden: Uint32Array.from(hidden) };
      this.d.viewer.hideVertices(LABEL_SKIN, this.sim.hidden);
      this.d.viewer.setFlapMesh(to.slice(), result.tris, strainColors.slice());
      ($('f-progress') as HTMLInputElement).value = '1';
      this.applyProgress();
      $('flap-legend').classList.remove('hidden');
      ($('f-clear') as HTMLButtonElement).disabled = false;
      const m = result.metrics;
      const level = m.sutureStrainPct < 10 ? 'baixa' : m.sutureStrainPct < 20 ? 'moderada' : 'elevada';
      this.d.log(
        `${TYPE_NAMES[p.type]} · defeito ${fmt(m.defectAreaCm2, 2)} cm² · retalho ${fmt(m.flapAreaCm2, 2)} cm²` +
          `<span class="m"> · tensão nas suturas ${fmt(m.sutureStrainPct, 0)} % (${level}) · p95 ${fmt(m.p95StrainPct, 0)} % · encerramento ${fmt(m.closedPct, 0)} %</span>`,
      );
      $('f-metrics').innerHTML =
        `Tensão nas suturas: <b>${fmt(m.sutureStrainPct, 0)} %</b> (${level})<br>` +
        `Estiramento p95 / p99: ${fmt(m.p95StrainPct, 0)} % / ${fmt(m.p99StrainPct, 0)} %<br>` +
        `Bordos aproximados: ${fmt(m.closedPct, 0)} % · defeito ${fmt(m.defectAreaCm2, 2)} cm² · retalho ${fmt(m.flapAreaCm2, 2)} cm²` +
        (this.skinModel(0) ? `<br>Índice de tensão nas suturas: ${fmt(m.sutureTensionIdx, 0)} · estiramento &gt; 30 %: ${fmt(m.highStrainCm2, 2)} cm²${m.highStrainCm2 > 0.2 ? ' <b class="warnc">(risco de sofrimento)</b>' : ''} · pregas prováveis: ${fmt(m.dogEarCm2, 2)} cm²${m.dogEarCm2 > 0.5 ? ' <b class="warnc">(corrigir «dog-ear»)</b>' : ''}` : '');
    } catch (e) {
      this.d.toast(`Não foi possível simular: ${(e as Error).message}`);
    } finally {
      this.d.busy(false);
    }
  }

  private applyProgress() {
    if (!this.sim) return;
    const t = Number(($('f-progress') as HTMLInputElement).value);
    const { from, to } = this.sim;
    const pos = new Float32Array(from.length);
    for (let i = 0; i < pos.length; i++) pos[i] = from[i] + (to[i] - from[i]) * t;
    const tension = ($('f-tension') as HTMLInputElement).checked;
    this.d.viewer.updateFlapMesh(pos, tension ? this.sim.strainColors : this.sim.plainColors);
    $('flap-legend').classList.toggle('hidden', !tension);
  }

  /** Remove a simulação (a pele volta ao estado anterior). */
  clear() {
    if (this.sim) this.d.viewer.hideVertices(LABEL_SKIN, null);
    this.sim = null;
    this.d.viewer.setFlapMesh(null);
    $('flap-legend').classList.add('hidden');
    $('f-metrics').innerHTML = '';
    ($('f-clear') as HTMLButtonElement).disabled = true;
  }

  /** A malha da pele foi regenerada: a simulação deixa de corresponder. */
  invalidate() {
    if (this.sim) {
      this.sim = null;
      this.d.viewer.setFlapMesh(null);
      $('flap-legend').classList.add('hidden');
      ($('f-clear') as HTMLButtonElement).disabled = true;
    }
  }

  get simulated() {
    return !!this.sim;
  }
}
