import { LABELS } from '../core/labels';
import type { Vec3, Volume } from '../core/volume';

export type Axis = 'axial' | 'coronal' | 'sagittal';

export interface SliceState {
  volume: Volume;
  labels: Uint8Array | null;
  /** cruzamento atual em índices do volume */
  cursor: Vec3;
  window: number;
  level: number;
  overlay: number; // opacidade da sobreposição de tecidos (0..1)
  /** estruturas nomeadas: volume de ids e cor RGB de cada id visível */
  structs?: Uint8Array | null;
  structColors?: Map<number, [number, number, number]>;
  /** semente do crescimento de região (índices) */
  seed?: [number, number, number] | null;
  marks: Vec3[]; // pontos (LPS) a mostrar
  /** camadas fundidas (2.ª série, dose), na grelha do volume principal */
  layers?: FusionLayer[];
}

export interface FusionLayer {
  data: Float32Array;
  lo: number;
  hi: number;
  cmap: 'gray' | 'hot' | 'jet';
  alpha: number;
  /** abaixo deste valor a camada não é desenhada */
  min?: number;
}

/** Tabela de cores (256 entradas RGB). */
function makeLut(cmap: FusionLayer['cmap']): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let r = t, g = t, b = t;
    if (cmap === 'hot') {
      r = Math.min(1, t * 2.5);
      g = Math.min(1, Math.max(0, t * 2.5 - 1));
      b = Math.min(1, Math.max(0, t * 2.5 - 2) * 2);
    } else if (cmap === 'jet') {
      r = Math.min(1, Math.max(0, 1.5 - Math.abs(4 * t - 3)));
      g = Math.min(1, Math.max(0, 1.5 - Math.abs(4 * t - 2)));
      b = Math.min(1, Math.max(0, 1.5 - Math.abs(4 * t - 1)));
    }
    lut[i * 3] = r * 255;
    lut[i * 3 + 1] = g * 255;
    lut[i * 3 + 2] = b * 255;
  }
  return lut;
}
const LUTS = { gray: makeLut('gray'), hot: makeLut('hot'), jet: makeLut('jet') };

const labelRGB = new Map<number, [number, number, number]>(
  LABELS.map((l) => {
    const c = parseInt(l.color.slice(1), 16);
    return [l.id, [(c >> 16) & 255, (c >> 8) & 255, c & 255]];
  }),
);

/**
 * Vista 2D (MPR). Convenção radiológica: na axial e coronal a direita do doente
 * fica à esquerda do ecrã; na axial o anterior fica em cima; na sagital o anterior à esquerda.
 */
/** Dados do toque/clique: pressão do lápis (0–1; 0,5 no rato e no dedo). */
export interface PickInfo {
  pressure: number;
  pen: boolean;
  /** primeiro ponto do traço */
  first: boolean;
}

let lastPen = -1e9;

export class SliceView {
  private ctx: CanvasRenderingContext2D;
  private img: ImageData | null = null;
  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly axis: Axis,
    private onPick: (ijk: Vec3, info: PickInfo) => void,
    private onHover?: (ijk: Vec3 | null, ev: PointerEvent) => void,
  ) {
    this.ctx = canvas.getContext('2d')!;
    let dragging: string | null = null;
    const toIjk = (ev: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const u = ((ev.clientX - r.left) / r.width) * canvas.width;
      const v = ((ev.clientY - r.top) / r.height) * canvas.height;
      return this.lastState ? this.uvToIjk(u, v, this.lastState) : null;
    };
    const handle = (ev: PointerEvent, first: boolean) => {
      // o lápis gera eventos intermédios (até 240 Hz): usa-os todos para um traço contínuo
      const evs = !first && typeof ev.getCoalescedEvents === 'function' ? ev.getCoalescedEvents() : [ev];
      for (const e of evs.length ? evs : [ev]) {
        const ijk = toIjk(e);
        if (ijk) this.onPick(ijk, { pressure: e.pointerType === 'pen' ? e.pressure : 0.5, pen: e.pointerType === 'pen', first: first && e === ev });
      }
    };
    canvas.addEventListener('pointerdown', (e) => {
      // rejeição da palma: com o lápis em uso, o toque com a mão não pinta
      if (e.pointerType === 'touch' && performance.now() - lastPen < 1500) return;
      if (e.pointerType === 'pen') lastPen = performance.now();
      dragging = e.pointerType;
      canvas.setPointerCapture(e.pointerId);
      handle(e, true);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'pen') lastPen = performance.now();
      if (dragging && dragging === e.pointerType) handle(e, false);
      else if (!dragging) this.onHover?.(toIjk(e), e);
    });
    canvas.addEventListener('pointerup', () => (dragging = null));
    canvas.addEventListener('pointercancel', () => (dragging = null));
    canvas.addEventListener('pointerleave', (e) => !dragging && this.onHover?.(null, e));
  }

  private lastState: SliceState | null = null;

  /** (u,v) no ecrã → eixos do volume */
  private axes(): { u: 0 | 1 | 2; v: 0 | 1 | 2; w: 0 | 1 | 2; flipV: boolean } {
    switch (this.axis) {
      case 'axial':
        return { u: 0, v: 1, w: 2, flipV: false }; // x→direita, y (posterior)→baixo
      case 'coronal':
        return { u: 0, v: 2, w: 1, flipV: true }; // x→direita, z (superior)→cima
      case 'sagittal':
        return { u: 1, v: 2, w: 0, flipV: true }; // y→direita (anterior à esquerda), z→cima
    }
  }

  private uvToIjk(u: number, v: number, s: SliceState): Vec3 | null {
    const a = this.axes();
    const d = s.volume.dims;
    const iu = Math.floor(u), iv = Math.floor(v);
    if (iu < 0 || iv < 0 || iu >= d[a.u] || iv >= d[a.v]) return null;
    const out: Vec3 = [...s.cursor] as Vec3;
    out[a.u] = iu;
    out[a.v] = a.flipV ? d[a.v] - 1 - iv : iv;
    return out;
  }

  render(s: SliceState) {
    this.lastState = s;
    const a = this.axes();
    const { dims, data } = s.volume;
    const W = dims[a.u], H = dims[a.v];
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
      this.img = null;
    }
    if (!this.img) this.img = this.ctx.createImageData(W, H);
    const px = this.img.data;
    const w = Math.round(Math.max(0, Math.min(dims[a.w] - 1, s.cursor[a.w])));
    const lo = s.level - s.window / 2;
    const scale = 255 / Math.max(1e-6, s.window);
    const strides = [1, dims[0], dims[0] * dims[1]];
    const ov = s.overlay;
    for (let v = 0; v < H; v++) {
      const gv = a.flipV ? H - 1 - v : v;
      for (let u = 0; u < W; u++) {
        const idx = u * strides[a.u] + gv * strides[a.v] + w * strides[a.w];
        let g = (data[idx] - lo) * scale;
        g = g < 0 ? 0 : g > 255 ? 255 : g;
        let r = g, gg = g, b = g;
        if (s.labels && ov > 0) {
          const c = labelRGB.get(s.labels[idx]);
          if (c) {
            r = r * (1 - ov) + c[0] * ov;
            gg = gg * (1 - ov) + c[1] * ov;
            b = b * (1 - ov) + c[2] * ov;
          }
        }
        if (s.layers)
          for (const L of s.layers) {
            const val = L.data[idx];
            if (L.min !== undefined && !(val >= L.min)) continue;
            let t = Math.round(((val - L.lo) / (L.hi - L.lo || 1)) * 255);
            t = t < 0 ? 0 : t > 255 ? 255 : t;
            const lut = LUTS[L.cmap], al = L.alpha;
            r = r * (1 - al) + lut[t * 3] * al;
            gg = gg * (1 - al) + lut[t * 3 + 1] * al;
            b = b * (1 - al) + lut[t * 3 + 2] * al;
          }
        if (s.structs && s.structColors) {
          const sid = s.structs[idx];
          const c = sid ? s.structColors.get(sid) : undefined;
          if (c) {
            r = r * 0.35 + c[0] * 0.65;
            gg = gg * 0.35 + c[1] * 0.65;
            b = b * 0.35 + c[2] * 0.65;
          }
        }
        const o = (v * W + u) * 4;
        px[o] = r;
        px[o + 1] = gg;
        px[o + 2] = b;
        px[o + 3] = 255;
      }
    }
    this.ctx.putImageData(this.img, 0, 0);
    // cruz
    const cu = s.cursor[a.u] + 0.5;
    const cv = (a.flipV ? H - 1 - s.cursor[a.v] : s.cursor[a.v]) + 0.5;
    this.ctx.strokeStyle = 'rgba(80,220,255,0.7)';
    this.ctx.lineWidth = Math.max(0.5, W / 300);
    this.ctx.beginPath();
    this.ctx.moveTo(cu, 0);
    this.ctx.lineTo(cu, H);
    this.ctx.moveTo(0, cv);
    this.ctx.lineTo(W, cv);
    this.ctx.stroke();
    // semente do crescimento de região
    if (s.seed && Math.abs(s.seed[a.w] - w) < 1) {
      this.ctx.strokeStyle = '#ffffff';
      this.ctx.lineWidth = Math.max(1, W / 200);
      const su = s.seed[a.u] + 0.5, sv = (a.flipV ? H - 1 - s.seed[a.v] : s.seed[a.v]) + 0.5;
      this.ctx.beginPath();
      this.ctx.arc(su, sv, Math.max(3, W / 60), 0, Math.PI * 2);
      this.ctx.stroke();
    }
    // marcas (pontos de incisão/contorno) perto deste corte
    this.ctx.fillStyle = '#ff4fd8';
    for (const m of s.marks) {
      const ijk = [
        (m[0] - s.volume.origin[0]) / s.volume.spacing[0],
        (m[1] - s.volume.origin[1]) / s.volume.spacing[1],
        (m[2] - s.volume.origin[2]) / s.volume.spacing[2],
      ];
      if (Math.abs(ijk[a.w] - w) > 2) continue;
      const mu = ijk[a.u] + 0.5;
      const mv = (a.flipV ? H - 1 - ijk[a.v] : ijk[a.v]) + 0.5;
      this.ctx.beginPath();
      this.ctx.arc(mu, mv, Math.max(1.5, W / 120), 0, Math.PI * 2);
      this.ctx.fill();
    }
  }

  /** Proporção física largura/altura (para o CSS). */
  aspect(vol: Volume): number {
    const a = this.axes();
    return (vol.dims[a.u] * vol.spacing[a.u]) / (vol.dims[a.v] * vol.spacing[a.v]);
  }

  sliceCount(vol: Volume): number {
    return vol.dims[this.axes().w];
  }

  sliceAxis(): 0 | 1 | 2 {
    return this.axes().w;
  }
}

/** Píxeis de ecrã por voxel nesta vista (para desenhar o cursor do pincel). */
export function screenScale(view: SliceView): number {
  const r = view.canvas.getBoundingClientRect();
  return view.canvas.width ? r.width / view.canvas.width : 1;
}
