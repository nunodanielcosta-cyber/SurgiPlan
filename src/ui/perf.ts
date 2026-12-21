/**
 * Desempenho: identifica o aparelho (núcleos, placa gráfica, WebGPU, isolamento de origem), escolhe
 * automaticamente a resolução de trabalho e o número de núcleos, regista os tempos de cada passo e
 * protege contra o esgotamento de memória (se a página fechar a meio da abertura de um exame, a
 * resolução seguinte é mais baixa).
 */
export type Tier = 'alto' | 'médio' | 'básico';

export interface DeviceInfo {
  cores: number;
  memoryGB?: number;
  gpu: string;
  webgpu: boolean;
  isolated: boolean;
  ipad: boolean;
  touch: boolean;
  tier: Tier;
}

const QUALITY = { básico: '6000000', médio: '14000000', alto: '28000000' } as const;
/** resolução por omissão de cada nível (os aparelhos básicos ficam na Normal; a Rápida escolhe-se à mão) */
const DEFAULT_Q: Record<Tier, string> = { básico: QUALITY.médio, médio: QUALITY.médio, alto: QUALITY.alto };
const QKEY = 'surgiplan-quality';
const LOADKEY = 'surgiplan-loading';
const TKEY = 'surgiplan-threads';

const ls = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* sem armazenamento */
    }
  },
};

function gpuName(): string {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return 'sem WebGL';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return String(name);
  } catch {
    return 'desconhecida';
  }
}

export async function detectDevice(): Promise<DeviceInfo> {
  const cores = navigator.hardwareConcurrency || 4;
  const memoryGB = (navigator as any).deviceMemory as number | undefined;
  let webgpu = false;
  try {
    webgpu = !!(await (navigator as any).gpu?.requestAdapter());
  } catch {
    webgpu = false;
  }
  const ipad = /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const gpu = gpuName();
  const software = /swiftshader|llvmpipe|software/i.test(gpu);
  let tier: Tier = 'médio';
  if (software || cores <= 4 || (memoryGB !== undefined && memoryGB < 4)) tier = 'básico';
  else if (cores >= 8 && webgpu && (memoryGB === undefined || memoryGB >= 8)) tier = 'alto';
  return { cores, memoryGB, gpu, webgpu, isolated: self.crossOriginIsolated === true, ipad, touch: navigator.maxTouchPoints > 0, tier };
}

/**
 * Resolução de trabalho inicial: a escolhida pelo utilizador, senão a do nível do aparelho.
 * Se a última abertura de exame não terminou (página fechada por falta de memória), desce um nível.
 */
export function initialQuality(dev: DeviceInfo): { value: string; note?: string } {
  const crashed = ls.get(LOADKEY);
  if (crashed) {
    ls.set(LOADKEY, null);
    const lower = crashed === QUALITY.alto ? QUALITY.médio : QUALITY.básico;
    ls.set(QKEY, lower);
    return { value: lower, note: 'A última abertura de exame não terminou (provavelmente falta de memória): a resolução de trabalho foi reduzida.' };
  }
  return { value: ls.get(QKEY) ?? DEFAULT_Q[dev.tier] };
}

export const rememberQuality = (v: string) => ls.set(QKEY, v);
export const loadingStarted = (quality: string) => ls.set(LOADKEY, quality);
export const loadingFinished = () => ls.set(LOADKEY, null);
export const savedThreads = () => Number(ls.get(TKEY) ?? 0) || 0;
export const rememberThreads = (n: number) => ls.set(TKEY, n ? String(n) : null);

// ---------------------------------------------------------------- tempos
const NAMES: Record<string, string> = {
  dicom: 'Ler DICOM e criar o volume',
  phantom: 'Gerar a demonstração',
  segment: 'Separar os tecidos',
  'mesh:tissue': 'Malhas 3D dos tecidos',
  'mesh:struct': 'Malhas 3D das estruturas',
  subvox: 'Detalhe sub-voxel (osso e corpo)',
  critdist: 'Distâncias às estruturas críticas',
  register: 'Registo de imagens',
  aiInput: 'Preparar a imagem para a IA',
};

const times = new Map<string, { ms: number; detail: string }>();
let listener: (() => void) | null = null;

const ANALYSIS_NAMES: Record<string, string> = {
  salvage: 'Resgate (carótida, pré-vertebral)', maxillectomy: 'Maxilectomia (Brown)', maxillaGuide: 'Guia da maxila e obturador', neckLevels: 'Níveis cervicais',
  ctv: 'CTV adjuvante', neckPostop: 'Esvaziamento real vs planeado', fibulaImplants: 'Implantes na fíbula', fibulaPlate: 'Placa e implantes na fíbula', thyroidectomy: 'Tiroidectomia simulada', tracheostomy: 'Traqueotomia simulada',
};
for (const [k, v] of Object.entries(ANALYSIS_NAMES)) NAMES['Análise: ' + k] = v;

export function recordTime(key: string, ms: number, detail = '') {
  if (!NAMES[key]) return;
  times.set(key, { ms, detail });
  listener?.();
}

export function onTimes(f: () => void) {
  listener = f;
}

export function timesTable(): [string, string, string][] {
  return [...times.entries()].map(([k, v]) => [NAMES[k], `${(v.ms / 1000).toFixed(2)} s`, v.detail]);
}

export function describeDevice(d: DeviceInfo, threads: number, shared: boolean): string {
  const tierTxt = { alto: 'alto', médio: 'médio', básico: 'básico' }[d.tier];
  return [
    `${d.ipad ? 'iPad · ' : ''}${d.cores} núcleos${d.memoryGB ? ` · ${d.memoryGB} GB` : ''}`,
    `placa gráfica: ${d.gpu}`,
    `WebGPU (IA na placa gráfica): ${d.webgpu ? 'sim' : 'não'}`,
    `cálculo em ${threads} núcleo(s)${threads > 1 ? (shared ? ', memória partilhada' : ', sem memória partilhada (só as malhas e o DICOM em paralelo)') : ''}`,
    `nível: ${tierTxt}`,
  ].join(' · ');
}

export function perfReport(d: DeviceInfo, threads: number, shared: boolean, volume: string): string {
  return [
    'SurgiPlan — relatório de desempenho',
    new Date().toISOString(),
    navigator.userAgent,
    describeDevice(d, threads, shared),
    `isolamento de origem: ${d.isolated ? 'sim' : 'não'}`,
    `exame: ${volume}`,
    '',
    ...timesTable().map((r) => `${r[0]}: ${r[1]}${r[2] ? ` (${r[2]})` : ''}`),
  ].join('\n');
}
