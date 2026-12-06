import { archFromMask, archFromPoints, panoramic, panoToWorld, worldToPano, type ArchCurve, type Panorama } from '../core/panoramic';
import type { OsteotomyPlane } from '../core/mandible';
import type { StructureDef } from '../core/structures';
import type { Vec3, Volume } from '../core/volume';

export interface PanoDeps {
  volume: () => Volume | null;
  structs: () => Uint8Array | null;
  /** 1 = osso removido pelo plano, 2 = reconstrução */
  planMask: () => Uint8Array | null;
  defs: () => StructureDef[];
  mandibleMask: () => Uint8Array | null;
  /** osso abaixo da órbita (sem mandíbula segmentada) */
  boneMask: () => Uint8Array | null;
  planes: () => OsteotomyPlane[];
  implants: () => { p: Vec3; q: Vec3; status: string; diameter: number }[];
  cursorWorld: () => Vec3 | null;
  goTo: (p: Vec3) => void;
  pickMode: () => void;
  toast: (m: string, ok?: boolean) => void;
  redraw: () => void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 1) => x.toLocaleString('pt-PT', { maximumFractionDigits: d, minimumFractionDigits: d });
const STATUS: Record<string, string> = { ok: '#33c3a0', warn: '#ffb547', bad: '#ff5b5b' };

/** Vista panorâmica da mandíbula. */
export class PanoTool {
  /** pontos marcados à mão (opcional) */
  points: Vec3[] = [];
  private arch: ArchCurve | null = null;
  private pano: Panorama | null = null;
  private timer = 0;

  constructor(private d: PanoDeps) {
    $('pa-open').onclick = () => this.open();
    $('pa-pick').onclick = () => {
      this.points = [];
      this.d.pickMode();
      this.d.toast('Clique ao longo da mandíbula, do lado direito do doente para o esquerdo (≥ 3 pontos). Depois "Abrir panorâmica".', true);
      this.info();
    };
    $('pa-auto').onclick = () => {
      this.points = [];
      this.arch = null;
      this.info();
      this.d.redraw();
    };
    $('pa-close').onclick = () => this.close();
    $('pano-pop').addEventListener('pointerdown', (e) => e.target === $('pano-pop') && this.close());
    for (const id of ['pa-thick', 'pa-off', 'pa-mode']) $(id).addEventListener('input', () => this.schedule());
    for (const id of ['pa-wl', 'pa-ovl']) $(id).addEventListener('input', () => this.draw());
    $('pa-png').onclick = () => {
      const a = document.createElement('a');
      a.href = ($('pa-canvas') as HTMLCanvasElement).toDataURL('image/png');
      a.download = 'surgiplan-panoramica.png';
      a.click();
    };
    const cv = $('pa-canvas') as HTMLCanvasElement;
    cv.addEventListener('pointerdown', (e) => {
      if (!this.pano) return;
      const r = cv.getBoundingClientRect();
      // a imagem é desenhada com object-fit: contain
      const sc = Math.min(r.width / cv.width, r.height / cv.height);
      const ox = (r.width - cv.width * sc) / 2, oy = (r.height - cv.height * sc) / 2;
      const k = this.pano.width / cv.width;
      const u = ((e.clientX - r.left - ox) / sc) * k, v = ((e.clientY - r.top - oy) / sc) * k;
      if (u < 0 || v < 0 || u >= this.pano.width || v >= this.pano.height) return;
      const p = panoToWorld(this.pano, u, v);
      this.d.goTo(p);
      this.draw();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!this.pano) return;
      const r = cv.getBoundingClientRect();
      const sc = Math.min(r.width / cv.width, r.height / cv.height);
      const ox = (r.width - cv.width * sc) / 2, oy = (r.height - cv.height * sc) / 2;
      const k = this.pano.width / cv.width;
      const u = Math.round(((e.clientX - r.left - ox) / sc) * k), v = Math.round(((e.clientY - r.top - oy) / sc) * k);
      if (u < 0 || v < 0 || u >= this.pano.width || v >= this.pano.height) return;
      const val = this.pano.data[u + this.pano.width * v];
      const sid = this.pano.structs[u + this.pano.width * v];
      const name = sid ? this.d.defs().find((x) => x.id === sid)?.name : '';
      $('pa-status').textContent = `${fmt((u * this.pano.step), 0)} mm ao longo da arcada · ${fmt(val, 0)} HU${name ? ` · ${name}` : ''}`;
    });
  }

  addPoint(p: Vec3) {
    this.points.push(p);
    this.arch = null;
    this.info();
    this.d.redraw();
  }

  private info() {
    $('pa-info').textContent = this.points.length
      ? `${this.points.length} ponto(s) marcados na arcada${this.points.length < 3 ? ' (mínimo 3)' : ''}.`
      : this.arch
        ? `Arcada automática · ${fmt(this.pano?.lengthMm ?? 0, 0)} mm.`
        : '';
    ($('pa-auto') as HTMLButtonElement).disabled = !this.points.length;
  }

  private buildArch(): ArchCurve | null {
    const v = this.d.volume();
    if (!v) return null;
    if (this.points.length >= 3) return archFromPoints(this.points);
    const m = this.d.mandibleMask() ?? this.d.boneMask();
    return m ? archFromMask(m, v.dims, v.spacing, v.origin) : null;
  }

  open() {
    const v = this.d.volume();
    if (!v) return;
    this.arch = this.buildArch();
    if (!this.arch) {
      this.d.toast('Não encontrei a mandíbula: segmente-a com a IA ou marque a arcada ("Marcar arcada").');
      return;
    }
    $('pano-pop').classList.remove('hidden');
    this.compute();
    this.info();
  }

  close() {
    $('pano-pop').classList.add('hidden');
  }

  private schedule() {
    $('pa-thick-v').textContent = `${($('pa-thick') as HTMLInputElement).value} mm`;
    $('pa-off-v').textContent = `${($('pa-off') as HTMLInputElement).value} mm`;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.compute(), 120);
  }

  private compute() {
    const v = this.d.volume();
    if (!v || !this.arch) return;
    this.pano = panoramic(
      v,
      this.arch,
      {
        thickness: Number(($('pa-thick') as HTMLInputElement).value) || 12,
        offset: Number(($('pa-off') as HTMLInputElement).value) || 0,
        step: Math.max(0.3, v.spacing[0] * 0.5),
        mode: ($('pa-mode') as HTMLSelectElement).value as 'mean' | 'mip',
      },
      this.d.structs(),
      this.d.planMask(),
    );
    this.draw();
  }

  /** Desenha a imagem e as sobreposições. */
  draw() {
    const p = this.pano;
    if (!p) return;
    const cv = $('pa-canvas') as HTMLCanvasElement;
    // resolução do ecrã (linhas e texto nítidos, do mesmo tamanho em qualquer ecrã)
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const S = Math.max(1, ((cv.parentElement?.clientWidth || 1200) * dpr) / p.width);
    const F = dpr; // escala para texto e linhas
    cv.width = Math.round(p.width * S);
    cv.height = Math.round(p.height * S);
    const ctx = cv.getContext('2d')!;
    const img = ctx.createImageData(p.width, p.height);
    const soft = ($('pa-wl') as HTMLSelectElement).value === 'soft';
    const [W, L] = soft ? [400, 40] : [2200, 600];
    const lo = L - W / 2;
    const ovl = ($('pa-ovl') as HTMLInputElement).checked;
    const colors = new Map<number, [number, number, number]>();
    if (ovl)
      for (const s of this.d.defs()) {
        if (!s.visible || /mandíbula|^osso/i.test(s.name)) continue;
        const c = parseInt(s.color.slice(1), 16);
        colors.set(s.id, [(c >> 16) & 255, (c >> 8) & 255, c & 255]);
      }
    for (let i = 0; i < p.data.length; i++) {
      let g = ((p.data[i] - lo) / W) * 255;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      let r = g, gg = g, b = g;
      const pm = p.plan[i];
      if (pm === 1) {
        // osso ressecado: vermelho translúcido
        r = r * 0.45 + 230 * 0.55;
        gg = gg * 0.45 + 40 * 0.55;
        b = b * 0.45 + 40 * 0.55;
      } else if (pm === 2) {
        // reconstrução (fíbula, espelho): laranja
        r = r * 0.3 + 255 * 0.7;
        gg = gg * 0.3 + 170 * 0.7;
        b = b * 0.3 + 60 * 0.7;
      }
      const c = ovl && !pm ? colors.get(p.structs[i]) : undefined;
      if (c) {
        r = r * 0.5 + c[0] * 0.5;
        gg = gg * 0.5 + c[1] * 0.5;
        b = b * 0.5 + c[2] * 0.5;
      }
      img.data[4 * i] = r;
      img.data[4 * i + 1] = gg;
      img.data[4 * i + 2] = b;
      img.data[4 * i + 3] = 255;
    }
    const tmp = document.createElement('canvas');
    tmp.width = p.width;
    tmp.height = p.height;
    tmp.getContext('2d')!.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(tmp, 0, 0, cv.width, cv.height);
    ctx.lineWidth = 2 * F;
    const toPx = (q: Vec3) => {
      const w = worldToPano(p, q);
      return { x: w.u * S, y: w.v * S, dist: w.dist };
    };
    // osteotomias: traço do plano de corte na panorâmica
    for (const pl of this.d.planes()) {
      const v: Vec3 = [pl.n[1] * pl.out[2] - pl.n[2] * pl.out[1], pl.n[2] * pl.out[0] - pl.n[0] * pl.out[2], pl.n[0] * pl.out[1] - pl.n[1] * pl.out[0]];
      ctx.strokeStyle = '#ff3b3b';
      ctx.setLineDash([8 * F, 5 * F]);
      ctx.beginPath();
      for (let t = -25; t <= 25; t += 2) {
        const q = toPx([pl.p[0] + v[0] * t, pl.p[1] + v[1] * t, pl.p[2] + v[2] * t]);
        t === -25 ? ctx.moveTo(q.x, q.y) : ctx.lineTo(q.x, q.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // implantes
    this.d.implants().forEach((im, i) => {
      const a = toPx(im.p), b = toPx(im.q);
      ctx.strokeStyle = STATUS[im.status] ?? '#fff';
      ctx.lineWidth = Math.max(3 * F, (im.diameter / p.step) * S);
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff';
      ctx.font = `600 ${14 * F}px system-ui`;
      ctx.fillText(String(i + 1), a.x - 4 * F, a.y - 8 * F);
    });
    ctx.lineWidth = 2 * F;
    // cursor 2D
    const c = this.d.cursorWorld();
    if (c) {
      const q = toPx(c);
      if (Math.abs(q.dist) < 20) {
        ctx.strokeStyle = 'rgba(80,220,255,0.8)';
        ctx.beginPath();
        ctx.moveTo(q.x, 0);
        ctx.lineTo(q.x, cv.height);
        ctx.moveTo(q.x - 12 * F, q.y);
        ctx.lineTo(q.x + 12 * F, q.y);
        ctx.stroke();
      }
    }
    // escala (10 mm)
    const ten = (10 / p.step) * S;
    ctx.strokeStyle = '#fff';
    ctx.beginPath();
    ctx.moveTo(14 * F, cv.height - 14 * F);
    ctx.lineTo(14 * F + ten, cv.height - 14 * F);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = `${12 * F}px system-ui`;
    ctx.fillText('10 mm', 14 * F, cv.height - 20 * F);
  }

  /** pontos da arcada para desenhar no 3D */
  overlay(): Vec3[] {
    return this.points;
  }

  clear() {
    this.points = [];
    this.arch = null;
    this.pano = null;
    this.close();
    this.info();
  }
}
