import { estimateNerves, marginMask, neckLevels, rasterTube, removedPerStructure, resectWithMargin, tumorBoneRelation } from '../core/oncology';
import type { Diff, EditContext } from '../core/edits';
import type { StructureDef } from '../core/structures';
import type { Vec3, Volume } from '../core/volume';
import { meshLabel } from '../core/meshing';
import type { Viewer3D } from '../viewer/viewer3d';

export interface OncologyDeps {
  viewer: Viewer3D;
  volume: () => Volume | null;
  ctx: () => EditContext | null;
  structs: () => Uint8Array | null;
  defs: () => StructureDef[];
  midX: () => number;
  /** cria (ou substitui) uma estrutura com estes voxels; devolve o id */
  addStructure: (name: string, voxels: Iterable<number>, o?: { color?: string; critical?: boolean; opacity?: number; source?: string; overwrite?: boolean }) => Promise<number | null>;
  removeStructure: (id: number) => void;
  refreshStructure: (id: number) => void;
  commit: (d: Diff, text: string) => number;
  protectMask: () => Uint8Array | null;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  setBrushMode: () => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number | undefined, d = 1) => (x === undefined || !Number.isFinite(x) ? '—' : x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }));
const LEVEL_COLORS: Record<string, string> = {
  IA: '#fde68a', IB: '#fcd34d', IIA: '#86efac', IIB: '#4ade80', III: '#7dd3fc', IV: '#60a5fa', VA: '#f9a8d4', VB: '#f472b6', VI: '#c4b5fd',
};

/** Painel "Tumor e oncologia". */
export class OncologyTool {
  private brushTarget = 0;
  private remeshTimer = 0;
  /** margem (mm) usada na última margem/ressecção (lista de verificação) */
  marginUsedMm: number | null = null;

  constructor(private d: OncologyDeps) {
    $('on-brush').addEventListener('click', () => this.startBrush());
    $('on-margin-show').addEventListener('click', () => this.showMargin());
    $('on-resect').addEventListener('click', () => this.resect());
    $('on-bone').addEventListener('click', () => this.boneRelation());
    $('on-levels').addEventListener('click', () => this.levels());
    $('on-nerves').addEventListener('click', () => this.nerves());
  }

  /** Atualiza as listas de estruturas (chamar quando as estruturas mudam). */
  refreshLists() {
    const defs = this.d.defs();
    for (const id of ['on-target', 'on-tumor']) {
      const sel = $(id) as HTMLSelectElement;
      const cur = sel.value;
      sel.innerHTML = id === 'on-target' ? '<option value="0">nova estrutura…</option>' : '';
      for (const s of defs) {
        if (id === 'on-tumor' && !/tumor|lesão|neoplasia|gtv/i.test(s.name) && sel.options.length) continue;
        const o = document.createElement('option');
        o.value = String(s.id);
        o.textContent = s.name;
        sel.appendChild(o);
      }
      if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
      else if (id === 'on-tumor') {
        const t = defs.find((s) => /tumor|lesão|neoplasia|gtv/i.test(s.name));
        if (t) sel.value = String(t.id);
      }
    }
  }

  private async startBrush() {
    let id = Number(($('on-target') as HTMLSelectElement).value);
    if (!id) {
      const name = ($('on-newname') as HTMLInputElement).value.trim() || 'Tumor';
      const created = await this.d.addStructure(name, [], { color: '#9c27b0', source: 'pincel' });
      if (!created) return;
      id = created;
      this.refreshLists();
      ($('on-target') as HTMLSelectElement).value = String(id);
    }
    this.brushTarget = id;
    this.d.setBrushMode();
    this.d.toast('Pincel ativo: pinte nas vistas 2D (axial, coronal, sagital). Marque "apagar" para corrigir.', true);
  }

  /** Pinta (ou apaga) uma esfera à volta do voxel ijk. */
  /** Raio do pincel (mm); com o Apple Pencil varia com a pressão (0,5 = raio indicado). */
  brushRadius(pressure = 0.5, pen = false): number {
    const r = Number(($('on-radius') as HTMLInputElement).value) || 3;
    return pen ? r * Math.max(0.3, Math.min(1.7, 0.3 + 1.4 * pressure)) : r;
  }

  paint(ijk: Vec3, pressure = 0.5, pen = false) {
    const v = this.d.volume(), st = this.d.structs(), ctx = this.d.ctx();
    if (!v || !st || !ctx || !this.brushTarget) return;
    const r = this.brushRadius(pressure, pen);
    const erase = ($('on-erase') as HTMLInputElement).checked;
    const [nx, ny, nz] = v.dims;
    const soft = new Set(this.d.defs().filter((s) => s.source === 'níveis').map((s) => s.id));
    const R = Math.ceil(r / v.spacing[0]);
    for (let dk = -R; dk <= R; dk++)
      for (let dj = -R; dj <= R; dj++)
        for (let di = -R; di <= R; di++) {
          if ((di * di + dj * dj + dk * dk) * v.spacing[0] ** 2 > r * r) continue;
          const i = ijk[0] + di, j = ijk[1] + dj, k = ijk[2] + dk;
          if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
          const id = i + nx * (j + ny * k);
          if (erase) {
            if (st[id] === this.brushTarget) st[id] = 0;
          } else if (ctx.labels[id] !== 0 && (st[id] === 0 || st[id] === this.brushTarget || soft.has(st[id]))) st[id] = this.brushTarget;
        }
    clearTimeout(this.remeshTimer);
    const target = this.brushTarget;
    this.remeshTimer = window.setTimeout(() => this.d.refreshStructure(target), 500);
  }

  private tumorIds(): Set<number> | null {
    const id = Number(($('on-tumor') as HTMLSelectElement).value);
    if (!id) {
      this.d.toast('Escolha a estrutura do tumor (pincel, crescimento de região ou importação).');
      return null;
    }
    return new Set([id]);
  }

  private showMargin() {
    const ctx = this.d.ctx(), st = this.d.structs(), t = this.tumorIds();
    if (!ctx || !st || !t) return;
    const mm = Number(($('on-margin') as HTMLInputElement).value) || 10;
    this.marginUsedMm = mm;
    this.d.busy(true, 'A calcular a margem…');
    try {
      const { mask } = marginMask(ctx, st, t, mm);
      let c = 0;
      for (let i = 0; i < mask.length; i++) if (mask[i]) c++;
      // a margem é só uma camada visual translúcida (não ocupa voxels das estruturas)
      this.d.viewer.setCustomMesh('onc-margin', meshLabel(mask, ctx.dims, ctx.spacing, ctx.origin, [1], 1), '#f43f5e', 0.3);
      this.report(`Margem de ${mm} mm (camada vermelha translúcida): ${fmt((c * ctx.spacing[0] ** 3) / 1000, 1)} cm³ incluindo o tumor.`);
    } finally {
      this.d.busy(false);
    }
  }

  private resect() {
    const ctx = this.d.ctx(), st = this.d.structs(), t = this.tumorIds();
    if (!ctx || !st || !t) return;
    const mm = Number(($('on-margin') as HTMLInputElement).value) || 10;
    this.marginUsedMm = mm;
    this.d.busy(true, 'A ressecar tumor + margem…');
    try {
      const { mask } = marginMask(ctx, st, t, mm);
      const protect = ($('on-protect') as HTMLInputElement).checked ? this.d.protectMask() ?? undefined : undefined;
      const diff = resectWithMargin(ctx, mask, {
        includeBone: ($('on-incl-bone') as HTMLInputElement).checked,
        includeSkin: ($('on-incl-skin') as HTMLInputElement).checked,
        protect,
      });
      const names = new Map(this.d.defs().map((s) => [s.id, s.name]));
      const rows = removedPerStructure(diff, st, names, ctx.spacing[0] ** 3).filter((r) => !/^(Margem|Nível)/.test(r.name));
      const vol = (diff.indices.length * ctx.spacing[0] ** 3) / 1000;
      const table = rows.slice(0, 12).map((r) => `${r.name}: ${fmt(r.removedMm3 / 1000, 2)} cm³ (${fmt(r.pct, 0)} %; resta ${fmt((r.totalMm3 - r.removedMm3) / 1000, 1)} cm³)`);
      this.d.viewer.clearCustom('onc-');
      this.d.commit(diff, `Ressecção tumor + margem ${mm} mm · ${fmt(vol, 1)} cm³ <span class="m">${table.length ? '· ' + table.join(' · ') : ''}</span>`);
      this.report(
        `<b>Ressecção em bloco</b> (${fmt(vol, 1)} cm³)` +
          (rows.length ? `<table class="tbl"><tr><th>Estrutura</th><th>Removido</th><th>Resta</th></tr>${rows.slice(0, 12).map((r) => `<tr><td>${r.name}</td><td>${fmt(r.pct, 0)} %</td><td>${fmt((r.totalMm3 - r.removedMm3) / 1000, 1)} cm³</td></tr>`).join('')}</table>` : ''),
      );
    } finally {
      this.d.busy(false);
    }
  }

  private boneRelation() {
    const v = this.d.volume(), st = this.d.structs(), t = this.tumorIds();
    if (!v || !st || !t) return;
    const mand = this.d.defs().find((s) => /^mandíbula$/i.test(s.name));
    if (!mand) {
      this.d.toast('Segmente a mandíbula (IA "Mandíbula, dentes e crânio").');
      return;
    }
    const bone = new Uint8Array(st.length);
    for (let i = 0; i < st.length; i++) if (st[i] === mand.id) bone[i] = 1;
    const mm = Number(($('on-margin') as HTMLInputElement).value) || 10;
    this.d.busy(true, 'A medir a relação com a mandíbula…');
    try {
      const r = tumorBoneRelation(v, st, t, bone, mm);
      if (!r) return;
      const contact = r.minDistMm <= 1.5 * v.spacing[0];
      this.report(
        `<b>Tumor e mandíbula</b><table class="tbl">` +
          `<tr><td>Volume do tumor</td><td>${fmt(r.tumorVolumeCm3, 1)} cm³ · espessura máx. ${fmt(r.tumorThicknessMm, 0)} mm</td></tr>` +
          `<tr><td>Distância mínima</td><td>${contact ? '<b>em contacto</b>' : fmt(r.minDistMm, 1) + ' mm'}</td></tr>` +
          `<tr><td>Área de contacto</td><td>${fmt(r.contactAreaMm2, 0)} mm²</td></tr>` +
          `<tr><td>Altura da mandíbula no local</td><td>${r.minDistMm > mm ? '— (tumor longe do osso)' : fmt(r.boneHeightMm, 0) + ' mm'}</td></tr>` +
          `<tr><td>Osso que resta numa ressecção marginal com ${mm} mm</td><td>${r.minDistMm > mm ? '—' : fmt(r.residualHeightMm, 0) + ' mm'}</td></tr></table>` +
          `<p class="muted small">Indicativo: a decisão entre mandibulectomia marginal e segmentar depende também da invasão cortical/medular (melhor avaliada com cortes finos em janela óssea e RM), da dentição, de radioterapia prévia e da altura óssea residual.</p>`,
      );
      this.d.log(`Tumor–mandíbula: ${contact ? 'contacto' : fmt(r.minDistMm, 1) + ' mm'} · contacto ${fmt(r.contactAreaMm2, 0)} mm² · altura óssea ${fmt(r.boneHeightMm, 0)} mm`);
    } finally {
      this.d.busy(false);
    }
  }

  private async levels() {
    const v = this.d.volume(), st = this.d.structs(), ctx = this.d.ctx();
    if (!v || !st || !ctx) return;
    this.d.busy(true, 'A mapear os níveis do esvaziamento…');
    try {
      const names = new Map(this.d.defs().map((s) => [s.id, s.name]));
      const lv = neckLevels(v, ctx.labels, st, ctx.depth, names, this.d.midX());
      const side = ($('on-side') as HTMLSelectElement).value;
      let n = 0;
      for (const [key, vox] of lv) {
        if (side !== 'ambos' && !key.includes(side) && key !== 'IA' && key !== 'VI') continue;
        const base = key.split(' ')[0];
        const id = await this.d.addStructure(`Nível ${key} (esvaziamento)`, vox, { color: LEVEL_COLORS[base] ?? '#a3a3a3', opacity: 0.35, source: 'níveis', overwrite: true });
        if (id) n++;
      }
      this.report(`${n} regiões ganglionares criadas (${side}). Aproximação geométrica a partir do hioide, cricoide, ECM, submandibulares, carótidas, jugulares, trapézio e clavículas.`);
      this.d.log(`Mapa de níveis do esvaziamento cervical (${side}) · ${n} regiões`);
    } catch (e) {
      this.d.toast((e as Error).message);
    } finally {
      this.d.busy(false);
    }
  }

  private async nerves() {
    const v = this.d.volume(), st = this.d.structs();
    if (!v || !st) return;
    const names = new Map(this.d.defs().map((s) => [s.id, s.name]));
    const nv = estimateNerves(v, st, names, this.d.midX());
    if (!nv.length) {
      this.d.toast('Faltam marcos: segmente o ECM, a jugular interna (e o trapézio) e a mandíbula com a IA.');
      return;
    }
    for (const n of nv) await this.d.addStructure(n.name, rasterTube(v, n.points, 1.5), { color: '#ffeb3b', critical: true, source: 'trajeto estimado', overwrite: true });
    this.report(nv.map((n) => `<b>${n.name}</b> — ${n.note}`).join('<br>'));
    this.d.log(`Trajetos nervosos estimados: ${nv.map((n) => n.name.replace(' (trajeto estimado)', '')).join(', ')}`);
  }

  private report(html: string) {
    $('on-report').innerHTML = html;
  }

  get brushing() {
    return this.brushTarget > 0;
  }
  stopBrush() {
    this.brushTarget = 0;
  }
}
