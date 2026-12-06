import { apex, checkImplant, defaultAxis, drillGuideMesh, implantMesh, tiltAxis, type CheckDeps, type Implant, type ImplantCheck } from '../core/implant';
import { mergeMeshes, toSTL } from '../core/fibula';
import { LABEL_BONE, LABEL_RECON } from '../core/labels';
import type { EditContext, SurfacePoint } from '../core/edits';
import type { MeshData } from '../core/surfaceNets';
import type { Vec3 } from '../core/volume';
import type { Viewer3D } from '../viewer/viewer3d';

export interface ImplantDeps {
  viewer: Viewer3D;
  ctx: () => EditContext | null;
  checkDeps: () => CheckDeps;
  pickMode: () => void;
  toast: (m: string, ok?: boolean) => void;
  log: (html: string) => void;
  busy: (on: boolean, msg?: string) => void;
  redraw: () => void;
  changed: () => void;
}

interface PlacedImplant extends Implant {
  /** eixo antes das inclinações manuais */
  base: Vec3;
  bl: number;
  md: number;
  /** normal da superfície no ponto clicado */
  n?: Vec3;
  check?: ImplantCheck;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d }) : '—');
const num = (id: string, def: number) => {
  const v = Number(($(id) as HTMLInputElement).value);
  return Number.isFinite(v) ? v : def;
};
const COLORS = { ok: '#33c3a0', warn: '#ffb547', bad: '#ff5b5b' };

function download(buf: ArrayBuffer, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'model/stl' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Planeamento de implantes dentários e guia de perfuração. */
export class ImplantTool {
  implants: PlacedImplant[] = [];
  selected = -1;
  private guide: MeshData | null = null;

  constructor(private d: ImplantDeps) {
    $('im-add').onclick = () => {
      if (!this.d.ctx()) return;
      this.d.pickMode();
      this.d.toast('Clique no osso (crista da mandíbula ou da fíbula) onde quer o implante.', true);
    };
    $('im-del').onclick = () => this.remove();
    $('im-clear').onclick = () => this.clear();
    $('im-guide').onclick = () => this.makeGuide();
    $('im-stl-guide').onclick = () => this.guide && download(toSTL(this.guide, 'SurgiPlan drill guide'), 'surgiplan-guia-implantes.stl');
    $('im-stl-impl').onclick = () => this.implants.length && download(toSTL(mergeMeshes(this.implants.map(implantMesh)), 'SurgiPlan implants'), 'surgiplan-implantes.stl');
    ($('im-sel') as HTMLSelectElement).onchange = (e) => this.select(Number((e.target as HTMLSelectElement).value));
    for (const id of ['im-bl', 'im-md', 'im-pro']) $(id).addEventListener('input', () => this.editSelected());
    for (const id of ['im-d', 'im-l']) $(id).addEventListener('change', () => this.editSelected());
  }

  /** Coloca um implante no ponto da superfície óssea. */
  add(hit: SurfacePoint) {
    const pro = num('im-pro', 50) / 100;
    const base = defaultAxis(hit, pro);
    // a plataforma fica ao nível da crista (ligeiramente abaixo da superfície)
    const p: Vec3 = [hit.p[0] + base[0] * 0.3, hit.p[1] + base[1] * 0.3, hit.p[2] + base[2] * 0.3];
    const im: PlacedImplant = { p, base, axis: base, bl: 0, md: 0, diameter: num('im-d', 4.1), length: num('im-l', 10), n: hit.n };
    ($('im-bl') as HTMLInputElement).value = '0';
    ($('im-md') as HTMLInputElement).value = '0';
    this.implants.push(im);
    this.selected = this.implants.length - 1;
    this.guide = null;
    this.d.viewer.setCustomMesh('implant-guide', null);
    this.update();
    this.d.log(`Implante ${this.selected + 1} colocado (Ø ${fmt(im.diameter)} × ${fmt(im.length)} mm)`);
  }

  private select(i: number) {
    this.selected = i;
    const im = this.implants[i];
    if (im) {
      ($('im-bl') as HTMLInputElement).value = String(im.bl);
      ($('im-md') as HTMLInputElement).value = String(im.md);
      ($('im-d') as HTMLInputElement).value = String(im.diameter);
      ($('im-l') as HTMLInputElement).value = String(im.length);
    }
    this.update();
  }

  private editSelected() {
    $('im-bl-v').textContent = `${num('im-bl', 0)}°`;
    $('im-md-v').textContent = `${num('im-md', 0)}°`;
    $('im-pro-v').textContent = `${num('im-pro', 50)} %`;
    const im = this.implants[this.selected] as PlacedImplant | undefined;
    if (!im) return;
    if (im.n) im.base = defaultAxis({ p: im.p, n: im.n } as SurfacePoint, num('im-pro', 50) / 100);
    im.bl = num('im-bl', 0);
    im.md = num('im-md', 0);
    im.axis = tiltAxis(im.base, im.bl, im.md);
    im.diameter = num('im-d', im.diameter);
    im.length = num('im-l', im.length);
    if (this.guide) {
      this.guide = null;
      this.d.viewer.setCustomMesh('implant-guide', null);
    }
    this.update();
  }

  private remove() {
    if (this.selected < 0) return;
    this.d.viewer.setCustomMesh(`implant-${this.implants.length - 1}`, null);
    this.implants.splice(this.selected, 1);
    this.selected = Math.min(this.selected, this.implants.length - 1);
    this.update();
  }

  /** Recalcula verificações, malhas e tabela. */
  update() {
    const ctx = this.d.ctx();
    this.d.viewer.clearCustom('implant-');
    if (ctx) {
      const deps = this.d.checkDeps();
      for (const im of this.implants) im.check = checkImplant(ctx, im, this.implants, deps);
    }
    this.implants.forEach((im, i) => this.d.viewer.setCustomMesh(`implant-${i}`, implantMesh(im), COLORS[im.check?.status ?? 'ok'], i === this.selected ? 1 : 0.85));
    if (this.guide) this.d.viewer.setCustomMesh('implant-guide', this.guide, '#e2e8f0', 0.75);
    const sel = $('im-sel') as HTMLSelectElement;
    sel.innerHTML = this.implants.map((_, i) => `<option value="${i}" ${i === this.selected ? 'selected' : ''}>${i + 1}</option>`).join('');
    $('im-table').innerHTML = this.implants.length
      ? `<table class="tbl"><tr><th>#</th><th>Ø×L</th><th>Osso</th><th>Parede</th><th>Estrutura crítica</th><th>Outro impl.</th><th>Dose</th></tr>${this.implants
          .map((im, i) => {
            const c = im.check;
            const cls = `st-${c?.status ?? 'ok'}`;
            return (
              `<tr data-i="${i}" class="${i === this.selected ? 'sel' : ''}"><td class="${cls}">● ${i + 1}</td><td>${fmt(im.diameter)}×${fmt(im.length)}</td>` +
              `<td>${c ? fmt(c.boneFraction, 0) : '—'} %</td><td>${c ? fmt(c.minWallMm) : '—'} mm</td>` +
              `<td>${c?.critical ? `${c.critical.name} ${fmt(c.critical.mm)} mm` : '—'}</td>` +
              `<td>${c && Number.isFinite(c.nearestImplantMm) ? `${fmt(Math.max(0, c.nearestImplantMm))} mm` : '—'}</td>` +
              `<td>${c?.doseMax != null ? `${fmt(c.doseMax, 0)} Gy` : '—'}</td></tr>` +
              (c?.notes.length ? `<tr data-i="${i}"><td></td><td colspan="6" class="${cls}">${c.notes.join(' · ')}</td></tr>` : '')
            );
          })
          .join('')}</table>`
      : '<p class="muted small">Sem implantes. "Colocar implante" e clique no osso.</p>';
    $('im-table').querySelectorAll<HTMLTableRowElement>('tr[data-i]').forEach((tr) => (tr.onclick = () => this.select(Number(tr.dataset.i))));
    const has = this.implants.length > 0;
    ($('im-del') as HTMLButtonElement).disabled = this.selected < 0;
    ($('im-guide') as HTMLButtonElement).disabled = !has;
    ($('im-stl-impl') as HTMLButtonElement).disabled = !has;
    ($('im-stl-guide') as HTMLButtonElement).disabled = !this.guide;
    ($('im-clear') as HTMLButtonElement).disabled = !has;
    this.d.redraw();
    this.d.changed();
  }

  private makeGuide() {
    const ctx = this.d.ctx();
    if (!ctx || !this.implants.length) return;
    this.d.busy(true, 'A gerar a guia de perfuração…');
    setTimeout(() => {
      try {
        const bone = new Uint8Array(ctx.labels.length);
        for (let i = 0; i < bone.length; i++) bone[i] = ctx.labels[i] === LABEL_BONE || ctx.labels[i] === LABEL_RECON ? 1 : 0;
        this.guide = drillGuideMesh(ctx, bone, this.implants);
        this.update();
        this.d.log(`Guia de perfuração para ${this.implants.length} implante(s) (mangas de 5 mm)`);
        this.d.toast('Guia de perfuração pronta: exporte o STL para impressão.', true);
      } catch (e) {
        this.d.toast((e as Error).message);
      } finally {
        this.d.busy(false);
      }
    }, 30);
  }

  /** Eixos (para a panorâmica e o relatório). */
  axes(): { p: Vec3; q: Vec3; status: string; diameter: number }[] {
    return this.implants.map((im) => ({ p: im.p, q: apex(im), status: im.check?.status ?? 'ok', diameter: im.diameter }));
  }

  clear() {
    this.implants = [];
    this.selected = -1;
    this.guide = null;
    this.d.viewer.clearCustom('implant-');
    this.update();
  }

  serialize() {
    return this.implants.map((im) => ({ p: im.p, base: im.base, axis: im.axis, bl: im.bl, md: im.md, diameter: im.diameter, length: im.length, n: im.n }));
  }

  restore(list: any[] | undefined) {
    this.implants = (list ?? []).map((x) => ({ ...x }));
    this.selected = this.implants.length - 1;
    this.guide = null;
    this.update();
  }

  summary(): string {
    if (!this.implants.length) return '';
    return (
      `<b>Implantes dentários (${this.implants.length}):</b> ` +
      this.implants
        .map((im, i) => `${i + 1}: Ø ${fmt(im.diameter)} × ${fmt(im.length)} mm, osso ${fmt(im.check?.boneFraction ?? NaN, 0)} %, parede ${fmt(im.check?.minWallMm ?? NaN)} mm${im.check?.notes.length ? ` — <span class="warnc">${im.check.notes.join('; ')}</span>` : ''}`)
        .join(' · ')
    );
  }
}
