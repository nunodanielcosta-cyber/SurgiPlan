import {
  analyzeDefect, estimatePivot, flapReach, FREE_FLAPS, geodesicFrom, nearestVertex, PEDICLED_FLAPS, pedicleNeeded, reachZone, recipientVessels, suggestReconstruction,
  type DefectAnalysis, type PedicledFlap, type ReachResult, type RecipientVessel,
} from '../core/reconstruction';
import type { Diff, EditContext } from '../core/edits';
import { LABEL_RECON, LABEL_SKIN } from '../core/labels';
import type { StructureDef } from '../core/structures';
import type { Vec3, Volume } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface ReconDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  ctx: () => EditContext | null;
  structs: () => Uint8Array | null;
  defs: () => StructureDef[];
  midX: () => number;
  /** alterações ativas (não desfeitas), da mais antiga para a mais recente */
  activeDiffs: () => { diff: Diff; text: string }[];
  commit: (d: Diff, text: string) => number;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  redraw: () => void;
  pickPivot: () => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 0) => (Number.isFinite(x) ? x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }) : '—');
const STORE = 'surgiplan-retalhos-v1';

type Overrides = Record<string, { pedicleMm?: number; paddleW?: number; paddleL?: number }>;
function loadOverrides(): Overrides {
  try {
    return JSON.parse(localStorage.getItem(STORE) || '{}');
  } catch {
    return {};
  }
}
function saveOverrides(o: Overrides) {
  try {
    localStorage.setItem(STORE, JSON.stringify(o));
  } catch {
    /* sem armazenamento */
  }
}

/** Painel "Reconstrução": defeito, sugestões, vasos recetores, retalhos pediculados (alcance) e livres. */
export class ReconTool {
  defect: DefectAnalysis | null = null;
  pivot: Vec3 | null = null;
  reach: ReachResult | null = null;
  private vessels: RecipientVessel[] = [];
  private overrides = loadOverrides();

  constructor(private d: ReconDeps) {
    const sel = $('rc-flap') as HTMLSelectElement;
    sel.innerHTML = PEDICLED_FLAPS.map((f) => `<option value="${f.key}">${f.name}</option>`).join('');
    sel.onchange = () => this.fillFlap();
    this.fillFlap();
    for (const id of ['rc-pedicle', 'rc-pw', 'rc-pl'])
      ($(id) as HTMLInputElement).onchange = () => {
        const f = this.flap();
        this.overrides[f.key] = { pedicleMm: this.num('rc-pedicle'), paddleW: this.num('rc-pw'), paddleL: this.num('rc-pl') };
        saveOverrides(this.overrides);
      };
    $('rc-analyse').onclick = () => this.analyse();
    $('rc-pivot-auto').onclick = () => this.autoPivot();
    $('rc-pivot-click').onclick = () => {
      this.d.pickPivot();
      this.d.toast('Clique na pele, no local do pivô (ponto de rotação do pedículo).', true);
    };
    $('rc-reach').onclick = () => this.evaluateReach();
    $('rc-apply').onclick = () => this.apply();
    this.renderFree();
  }

  private num(id: string) {
    return Number(($(id) as HTMLInputElement).value) || 0;
  }
  private flap(): PedicledFlap {
    const key = ($('rc-flap') as HTMLSelectElement).value;
    return PEDICLED_FLAPS.find((f) => f.key === key) ?? PEDICLED_FLAPS[0];
  }
  private fillFlap() {
    const f = this.flap();
    const o = this.overrides[f.key] ?? {};
    ($('rc-pedicle') as HTMLInputElement).value = String(o.pedicleMm ?? f.pedicleMm);
    ($('rc-pw') as HTMLInputElement).value = String(o.paddleW ?? f.paddleW);
    ($('rc-pl') as HTMLInputElement).value = String(o.paddleL ?? f.paddleL);
    $('rc-flap-info').innerHTML =
      `<b>${f.vessel}</b><br>Pivô: ${f.pivotHint}<br>Componentes: ${f.components}<br>Alcance típico: ${f.reach}<br><span class="muted">${f.notes}</span>`;
    this.pivot = null;
    this.reach = null;
    this.d.viewer.clearCustom('recon-');
    this.d.redraw();
  }

  /** Analisa o defeito a partir das ressecções ativas. */
  analyse() {
    const v = this.d.volume(), ctx = this.d.ctx(), st = this.d.structs();
    if (!v || !ctx) return;
    const all = this.d.activeDiffs();
    const which = ($('rc-source') as HTMLSelectElement).value;
    const diffs = (which === 'last' ? all.slice(-1) : all).map((h) => h.diff);
    if (!diffs.length) {
      this.d.toast('Ainda não há ressecções: use "Ressecar tumor + margem", a ressecção por região ou a mandibulectomia.');
      return;
    }
    this.d.busy(true, 'A analisar o defeito…');
    try {
      const def = analyzeDefect(v, ctx.labels, diffs, this.d.midX());
      this.defect = def;
      if (!def) {
        $('rc-report').innerHTML = '<p class="muted small">As alterações escolhidas não removeram tecido.</p>';
        return;
      }
      if (def.side !== 'mediano') ($('rc-side') as HTMLSelectElement).value = def.side;
      const names = new Map(this.d.defs().map((s) => [s.id, s.name]));
      this.vessels = st ? recipientVessels(v, st, names, def) : [];
      const sug = suggestReconstruction(def);
      const art = this.vessels.filter((x) => x.kind === 'artéria').slice(0, 4);
      const vein = this.vessels.filter((x) => x.kind === 'veia').slice(0, 4);
      const nearestA = art[0]?.distMm ?? Infinity, nearestV = vein[0]?.distMm ?? Infinity;
      const need = pedicleNeeded(Math.max(nearestA, nearestV));
      $('rc-report').innerHTML =
        `<table class="tbl"><tr><td>Volume do defeito</td><td>${fmt(def.volumeCm3, 1)} cm³ (${def.side})</td></tr>` +
        `<tr><td>Pele</td><td>${def.skinAreaCm2 ? `${fmt(def.skinAreaCm2, 1)} cm² · ${fmt(def.skinLengthMm)} × ${fmt(def.skinWidthMm)} mm` : '—'}</td></tr>` +
        `<tr><td>Mucosa / forro</td><td>${def.mucosaAreaCm2 ? fmt(def.mucosaAreaCm2, 1) + ' cm²' : '—'}${def.throughAndThrough ? ' · <b>transfixivo</b>' : ''}</td></tr>` +
        `<tr><td>Osso</td><td>${def.boneVolumeCm3 ? `${fmt(def.boneVolumeCm3, 1)} cm³ · segmento ≈ ${fmt(def.boneLengthMm)} mm` : '—'}</td></tr></table>` +
        `<b>Sugestões</b><ol class="sug">${sug.map((s) => `<li><b>${s.flap}</b> <span class="muted">(${s.kind})</span> — ${s.why}</li>`).join('')}</ol>` +
        (this.vessels.length
          ? `<b>Vasos recetores</b> <span class="muted small">(distância ao defeito)</span><table class="tbl">${[...art, ...vein].map((x) => `<tr><td>${x.name}</td><td>${fmt(x.distMm)} mm</td></tr>`).join('')}</table>` +
            `<p class="small">Pedículo necessário ≈ <b>${fmt(need)} mm</b> (vaso mais distante do par artéria/veia + 2 cm de folga).</p>` +
            `<table class="tbl"><tr><th>Retalho livre</th><th>Pedículo</th><th></th></tr>${FREE_FLAPS.map((f) => {
              const ped = this.freePedicle(f.key, f.pedicleMm);
              return `<tr><td>${f.name}</td><td>${ped} mm</td><td>${ped >= need ? '<span class="ok">✓</span>' : '<span class="warn">curto — enxerto venoso ou outro vaso</span>'}</td></tr>`;
            }).join('')}</table>`
          : '<p class="muted small">Sem vasos segmentados para avaliar os vasos recetores (use a IA: vasos do pescoço).</p>');
      this.d.log(`Defeito: ${fmt(def.volumeCm3, 1)} cm³${def.skinAreaCm2 ? ` · pele ${fmt(def.skinAreaCm2, 1)} cm²` : ''}${def.boneLengthMm ? ` · osso ${fmt(def.boneLengthMm)} mm` : ''} · sugestão: ${sug[0]?.flap ?? '—'}`);
    } finally {
      this.d.busy(false);
    }
  }

  private freePedicle(key: string, def: number) {
    const inp = document.querySelector<HTMLInputElement>(`#rc-free input[data-key="${key}"]`);
    return Number(inp?.value) || def;
  }

  private renderFree() {
    const el = $('rc-free');
    el.innerHTML =
      `<table class="tbl"><tr><th>Retalho</th><th>Pedículo (mm)</th><th>Artéria</th></tr>` +
      FREE_FLAPS.map((f) => {
        const ped = (this.overrides['free-' + f.key]?.pedicleMm ?? f.pedicleMm);
        return `<tr title="${f.vessel} · ${f.paddle}${f.bone ? ' · ' + f.bone : ''} · ${f.notes}"><td>${f.name}<br><span class="muted small">${f.paddle}${f.bone ? ' · ' + f.bone : ''}</span></td><td><input type="number" data-key="${f.key}" value="${ped}" min="10" step="5" style="width:64px"></td><td>${f.arteryMm} mm</td></tr>`;
      }).join('') +
      '</table>';
    el.querySelectorAll<HTMLInputElement>('input').forEach(
      (i) =>
        (i.onchange = () => {
          this.overrides['free-' + i.dataset.key] = { pedicleMm: Number(i.value) };
          saveOverrides(this.overrides);
        }),
    );
  }

  private autoPivot() {
    const v = this.d.volume(), st = this.d.structs();
    if (!v || !st) return;
    const f = this.flap();
    if (f.pivot === 'manual') {
      this.d.toast(`Pivô do ${f.name}: ${f.pivotHint}. Clique em "Clicar pivô".`);
      return;
    }
    const side = ($('rc-side') as HTMLSelectElement).value as 'dta.' | 'esq.';
    const names = new Map(this.d.defs().map((s) => [s.id, s.name]));
    const r = estimatePivot(f.pivot, v, st, names, side, this.d.midX());
    if (!r) {
      this.d.toast(f.pivot === 'facial-mandibula' ? 'Segmente a mandíbula (IA) ou clique no pivô.' : 'Segmente as clavículas (IA "ossos e medula") ou clique no pivô. Se a TAC não incluir o tórax, o pivô fica fora do volume.');
      return;
    }
    this.setPivot(this.snapToSkin(r.point));
    this.d.toast(`Pivô: ${r.how}.`, true);
  }

  private snapToSkin(p: Vec3): Vec3 {
    const m = this.d.viewer.getMeshData(LABEL_SKIN);
    if (!m) return p;
    const i = nearestVertex(m, p);
    return [m.positions[3 * i], m.positions[3 * i + 1], m.positions[3 * i + 2]];
  }

  setPivot(p: Vec3) {
    this.pivot = p;
    this.reach = null;
    this.d.viewer.clearCustom('recon-');
    $('rc-pivot-info').textContent = `Pivô: (${p.map((x) => fmt(x)).join(', ')}) mm`;
    this.d.redraw();
  }

  evaluateReach() {
    const v = this.d.volume();
    if (!v) return;
    if (!this.defect) this.analyse();
    if (!this.defect) return;
    if (!this.pivot) {
      this.d.toast('Defina o pivô (automático ou clique na pele).');
      return;
    }
    const mesh = this.d.viewer.getMeshData(LABEL_SKIN);
    const f = this.flap();
    const flap = { pedicleMm: this.num('rc-pedicle'), paddleL: this.num('rc-pl') };
    this.d.busy(true, 'A calcular o arco de rotação…');
    try {
      let geo;
      if (mesh) {
        const s = nearestVertex(mesh, this.pivot);
        const dist = geodesicFrom(mesh, s, flap.pedicleMm + flap.paddleL + 60);
        geo = { mesh, dist };
        const avail = flap.pedicleMm + flap.paddleL;
        this.d.viewer.setCustomMesh('recon-zone', reachZone(mesh, dist, avail), '#22c55e', 0.28);
        this.d.viewer.setCustomMesh('recon-rim', reachZone(mesh, dist, avail, avail - 4, 0.9), '#16a34a', 0.95);
        if (flap.pedicleMm > 0) this.d.viewer.setCustomMesh('recon-ped', reachZone(mesh, dist, flap.pedicleMm, flap.pedicleMm - 3, 0.9), '#facc15', 0.95);
      }
      const r = flapReach(v, this.pivot, this.defect, flap, geo);
      this.reach = r;
      const W = this.num('rc-pw');
      const needW = this.defect.skinWidthMm || Math.sqrt(Math.max(this.defect.mucosaAreaCm2, this.defect.volumeCm3 ** (2 / 3)) * 100);
      const needL = this.defect.skinLengthMm || needW;
      $('rc-reach-info').innerHTML =
        `<table class="tbl"><tr><td>Distância necessária</td><td><b>${fmt(r.neededMm)} mm</b> <span class="muted">(pele ${fmt(r.geodesicMm)} · túnel ${fmt(r.straightMm * 1.1)} + folga 15)</span></td></tr>` +
        `<tr><td>Alcance do retalho</td><td>${fmt(r.availableMm)} mm (pedículo ${fmt(flap.pedicleMm)} + ilha ${fmt(flap.paddleL)})</td></tr>` +
        `<tr><td>Resultado</td><td>${r.ok ? '<span class="ok"><b>chega</b></span>' : `<span class="warn"><b>não chega</b> — faltam ${fmt(r.neededMm - r.availableMm)} mm</span>`}</td></tr>` +
        `<tr><td>Desenho da ilha</td><td>bordo distal a ${fmt(r.designDistalMm)} mm do pivô; ilha ≈ ${fmt(needL * 1.1)} × ${fmt(needW * 1.1)} mm${needW * 1.1 > W ? ' <span class="warn">(mais larga que o máximo indicado)</span>' : ''}</td></tr></table>` +
        `<p class="muted small">Verde = zona alcançável pela ilha; linha amarela = fim do pedículo. Geodésica sobre a pele (trajeto subcutâneo); para defeitos intraorais conta a reta × 1,1 (túnel).</p>`;
      this.d.log(`${f.name}: necessário ${fmt(r.neededMm)} mm, alcance ${fmt(r.availableMm)} mm → ${r.ok ? 'chega' : 'não chega'}`);
      this.d.redraw();
    } finally {
      this.d.busy(false);
    }
  }

  /** Preenche o defeito com o retalho (tecido de reconstrução; a ilha cutânea repõe a pele). */
  apply() {
    const ctx = this.d.ctx();
    if (!ctx) return;
    if (!this.defect) this.analyse();
    const def = this.defect;
    if (!def) return;
    const free = ($('rc-apply-kind') as HTMLSelectElement).value;
    const name = free === 'pediculado' ? this.flap().name : free;
    const idx: number[] = [], bef: number[] = [], aft: number[] = [];
    // tecido original de cada voxel do defeito (para repor pele onde havia pele)
    const orig = new Map<number, number>();
    for (const h of this.d.activeDiffs())
      for (let q = 0; q < h.diff.indices.length; q++) if (!orig.has(h.diff.indices[q])) orig.set(h.diff.indices[q], h.diff.before[q]);
    const skinPaddle = ($('rc-paddle') as HTMLInputElement).checked;
    for (const i of def.voxels) {
      const now = ctx.labels[i];
      const to = skinPaddle && orig.get(i) === LABEL_SKIN ? LABEL_SKIN : LABEL_RECON;
      if (now === to) continue;
      idx.push(i);
      bef.push(now);
      aft.push(to);
      ctx.labels[i] = to;
    }
    if (!idx.length) return;
    this.d.commit({ indices: Int32Array.from(idx), before: Uint8Array.from(bef), after: Uint8Array.from(aft) }, `Reconstrução: ${name} · ${fmt(def.volumeCm3, 1)} cm³`);
    this.d.viewer.clearCustom('recon-');
    this.defect = null;
  }

  overlay(): { pts: Vec3[]; color: number; label?: string }[] {
    const out: { pts: Vec3[]; color: number; label?: string }[] = [];
    if (this.pivot) out.push({ pts: [this.pivot], color: 0xfacc15, label: 'pivô' });
    if (this.pivot && this.reach) out.push({ pts: [this.pivot, this.reach.farthest], color: this.reach.ok ? 0x22c55e : 0xef4444 });
    return out;
  }

  clear() {
    this.defect = null;
    this.pivot = null;
    this.reach = null;
    this.d.viewer.clearCustom('recon-');
  }
}
