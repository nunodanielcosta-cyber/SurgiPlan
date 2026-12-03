/**
 * Importação de imagens comuns (JPEG, PNG, BMP, WebP) como uma pilha de cortes.
 *
 * Uma imagem comum não tem o tamanho do píxel, a distância entre cortes, a orientação nem as HU.
 * O utilizador indica-os; os tons de cinzento são convertidos para HU invertendo a janela com que as
 * imagens foram exportadas (nível/largura). O resultado é aproximado: serve para ensino, explicação
 * e estudo, **não** para medições exatas, guias de corte ou placas.
 */
import type { DicomSlice } from './dicom';
import type { Vec3 } from './volume';
import type { SegParams } from './segmentation';

export type StackPlane = 'axial' | 'coronal' | 'sagittal';

export interface StackParams {
  /** tamanho do píxel (mm) */
  pixelMm: number;
  /** distância entre cortes consecutivos (mm) */
  sliceMm: number;
  plane: StackPlane;
  /** a primeira imagem (por ordem de nome) é a do início do eixo: superior / anterior / direita do doente */
  firstIsStart: boolean;
  modality: 'CT' | 'MR';
  /** janela usada ao exportar as imagens (TAC): nível e largura em HU */
  wl: number;
  ww: number;
  /** imagens em negativo (osso escuro) */
  invert: boolean;
}

export interface GreyImage {
  name: string;
  width: number;
  height: number;
  grey: Uint8Array;
}

/** Janelas habituais de exportação. */
export const WINDOW_PRESETS: { key: string; name: string; wl: number; ww: number }[] = [
  { key: 'moles', name: 'Partes moles (40 / 400)', wl: 40, ww: 400 },
  { key: 'osso', name: 'Osso (500 / 2000)', wl: 500, ww: 2000 },
  { key: 'cerebro', name: 'Cérebro (40 / 80)', wl: 40, ww: 80 },
  { key: 'pulmao', name: 'Pulmão (−600 / 1500)', wl: -600, ww: 1500 },
];

/** Ordenação "natural": corte2 antes de corte10. */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** Luminância (Rec. 601) de RGBA; devolve também a fração de píxeis coloridos (texto/anotações a cores). */
export function rgbaToGrey(rgba: Uint8ClampedArray | Uint8Array): { grey: Uint8Array; colourFraction: number } {
  const n = rgba.length / 4;
  const grey = new Uint8Array(n);
  let coloured = 0;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    grey[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    if (Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) > 40) coloured++;
  }
  return { grey, colourFraction: coloured / Math.max(1, n) };
}

/** Converte um tom de cinzento (0–255) no valor do volume (HU na TAC). */
export function greyToValue(g: number, p: Pick<StackParams, 'modality' | 'wl' | 'ww' | 'invert'>): number {
  const v = p.invert ? 255 - g : g;
  if (p.modality === 'MR') return v * 4;
  return p.wl - p.ww / 2 + (v / 255) * p.ww;
}

/** Orientação (LPS) das linhas/colunas da imagem e direção de empilhamento para cada plano. */
export function planeAxes(plane: StackPlane, firstIsStart: boolean): { rowDir: Vec3; colDir: Vec3; stackDir: Vec3 } {
  // convenção radiológica: à esquerda do ecrã está a direita do doente; em cima está superior/anterior
  if (plane === 'axial') return { rowDir: [1, 0, 0], colDir: [0, 1, 0], stackDir: firstIsStart ? [0, 0, -1] : [0, 0, 1] };
  if (plane === 'coronal') return { rowDir: [1, 0, 0], colDir: [0, 0, -1], stackDir: firstIsStart ? [0, 1, 0] : [0, -1, 0] };
  return { rowDir: [0, 1, 0], colDir: [0, 0, -1], stackDir: firstIsStart ? [1, 0, 0] : [-1, 0, 0] };
}

/** Nome do início do eixo de empilhamento, para a interface. */
export const PLANE_START: Record<StackPlane, [string, string]> = {
  axial: ['superior (cabeça)', 'inferior (pescoço/tórax)'],
  coronal: ['anterior (face)', 'posterior (nuca)'],
  sagittal: ['direita do doente', 'esquerda do doente'],
};

/**
 * Valida as imagens e cria "cortes" com a geometria indicada, prontos para a reconstrução do volume
 * (a mesma usada para o DICOM). As imagens têm de estar já ordenadas.
 */
export function stackToSlices(images: GreyImage[], p: StackParams): { slices: DicomSlice[]; warnings: string[] } {
  if (images.length < 2) throw new Error('São precisas pelo menos 2 imagens (cortes seguidos).');
  if (!(p.pixelMm > 0) || !(p.sliceMm > 0)) throw new Error('Indique o tamanho do píxel e a distância entre cortes.');
  if (p.modality === 'CT' && !(p.ww > 0)) throw new Error('A largura da janela tem de ser positiva.');
  const warnings: string[] = [];
  const { width, height } = images[0];
  const ok = images.filter((im) => im.width === width && im.height === height);
  if (ok.length < images.length) warnings.push(`${images.length - ok.length} imagem(ns) com tamanho diferente foram ignoradas.`);
  if (ok.length < 2) throw new Error('As imagens têm tamanhos diferentes.');
  const { rowDir, colDir, stackDir } = planeAxes(p.plane, p.firstIsStart);
  const slices: DicomSlice[] = ok.map((im, k) => {
    const pixels = new Float32Array(width * height);
    for (let i = 0; i < pixels.length; i++) pixels[i] = greyToValue(im.grey[i], p);
    return {
      seriesUID: 'imagens',
      seriesDescription: `Imagens ${p.plane} (${ok.length}) — NÃO DICOM`,
      modality: p.modality,
      rows: height,
      cols: width,
      pixelSpacing: [p.pixelMm, p.pixelMm],
      ipp: [stackDir[0] * k * p.sliceMm, stackDir[1] * k * p.sliceMm, stackDir[2] * k * p.sliceMm],
      rowDir,
      colDir,
      instanceNumber: k + 1,
      pixels,
    };
  });
  const ext = [width * p.pixelMm, height * p.pixelMm, ok.length * p.sliceMm];
  if (ext[0] > 600 || ext[1] > 600) warnings.push(`O campo resultante (${ext[0].toFixed(0)} × ${ext[1].toFixed(0)} mm) é invulgarmente grande: confirme o tamanho do píxel.`);
  if (ext[0] < 60 || ext[1] < 60) warnings.push(`O campo resultante (${ext[0].toFixed(0)} × ${ext[1].toFixed(0)} mm) é invulgarmente pequeno: confirme o tamanho do píxel.`);
  if (p.sliceMm > 3) warnings.push('Cortes espessos (> 3 mm): a reconstrução 3D fica em degraus.');
  return { slices, warnings };
}


/**
 * Limiares de segmentação adaptados à janela das imagens: fora da janela os valores saturam
 * (ex.: janela 40/400 → tudo abaixo de −160 HU fica igual, incluindo o ar; o osso satura em +240 HU).
 */
export function adaptSegParams(base: SegParams, wl: number, ww: number): { params: SegParams; notes: string[] } {
  const lo = wl - ww / 2, hi = wl + ww / 2;
  const notes: string[] = [];
  const params = { ...base };
  params.bodyThreshold = Math.max(base.bodyThreshold, lo + 0.03 * ww);
  params.fatLow = Math.max(base.fatLow, params.bodyThreshold);
  params.fatHigh = Math.min(base.fatHigh, hi - 0.02 * ww);
  if (params.fatHigh <= params.fatLow) {
    params.fatLow = Infinity;
    params.fatHigh = -Infinity;
    notes.push('A janela não distingue a gordura das partes moles.');
  }
  if (hi < base.boneThreshold + 1) {
    params.boneThreshold = hi - 0.06 * ww;
    notes.push(`O osso satura na janela (máx. ${Math.round(hi)} HU): o limiar do osso foi baixado para ${Math.round(params.boneThreshold)} HU e pode incluir calcificações/contraste.`);
  }
  if (lo > -500) notes.push(`O ar satura na janela (mín. ${Math.round(lo)} HU): o limite do corpo foi ajustado para ${Math.round(params.bodyThreshold)} HU.`);
  return { params, notes };
}
