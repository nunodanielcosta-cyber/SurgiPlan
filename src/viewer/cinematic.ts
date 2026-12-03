/**
 * Renderização cinemática: traçado de caminhos (path tracing) Monte Carlo diretamente sobre o volume da TAC,
 * no estilo do "cinematic rendering" usado em radiologia.
 *
 * - Densidade (coeficiente de extinção, /mm) a partir das HU por uma função de transferência (pré-definições);
 *   multiplicada por uma máscara por etiqueta (camadas visíveis/opacidade, partes removidas pelas
 *   ferramentas cirúrgicas, via aérea) e pelos planos de corte.
 * - Cor: tom realista de cada tecido (pele, gordura, músculo, osso), interpolado entre voxels.
 * - Transporte de luz: voo livre por acumulação de profundidade ótica (ray marching estocástico) com salto
 *   de espaço vazio (grelha de ocupação), modelo híbrido superfície/volume conforme o gradiente
 *   (Kroes et al., Exposure Render), luz principal com sombras suaves e luz de ambiente por ressaltos.
 * - Progressivo: cada fotograma acrescenta 1 amostra por píxel; reinicia quando a câmara ou os dados mudam.
 * - Escreve a profundidade da primeira superfície, para as estruturas, placas, guias e anotações
 *   (malhas) aparecerem corretamente à frente/atrás do volume.
 */
import * as THREE from 'three';
import type { Vec3, Volume } from '../core/volume';

export type CinePreset = 'tecidos' | 'osso' | 'transparente';
const PRESET_CODE: Record<CinePreset, number> = { tecidos: 0, osso: 1, transparente: 2 };

/** Cores realistas (sRGB) por etiqueta. 0 e 5 (fora do corpo / ar) não têm densidade. */
const TISSUE_RGB: Record<number, [number, number, number]> = {
  1: [0.88, 0.66, 0.54],
  2: [0.95, 0.78, 0.4],
  3: [0.7, 0.22, 0.19],
  4: [0.93, 0.89, 0.8],
  6: [0.86, 0.6, 0.5],
};

const BLOCK = 8;

const VERT = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
uniform sampler3D uHU;
uniform sampler3D uMask;
uniform sampler3D uOcc;
uniform vec3 uDims, uSpacing, uOrigin, uOccDims;
uniform mat4 uRayMat;
uniform vec3 uCamPos;
uniform vec2 uRes;
uniform int uFrame, uPreset, uBounces, uClipN;
uniform vec4 uClip[3];
uniform vec3 uLightDir;
uniform float uLightI, uEnvI, uDensity, uStep, uSurf;
uniform vec3 uBg;
const float PI = 3.14159265;

uint seed;
uint pcg(uint v) { uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
float rnd() { seed = pcg(seed); return float(seed) * (1.0 / 4294967296.0); }

vec3 toTex(vec3 p) { return ((p - uOrigin) / uSpacing + 0.5) / uDims; }

float clipF(vec3 p) {
  float f = 1.0;
  for (int i = 0; i < 3; i++) {
    if (i >= uClipN) break;
    vec4 c = uClip[i];
    float d = c.z * (p[int(c.x)] - c.y);
    f *= 1.0 - smoothstep(-0.4, 0.4, d);
  }
  return f;
}

float tf(float hu) {
  if (uPreset == 1) return 4.0 * smoothstep(150.0, 400.0, hu);
  if (uPreset == 2) return 0.02 * smoothstep(-80.0, -10.0, hu) + 4.0 * smoothstep(180.0, 500.0, hu);
  return 0.35 * smoothstep(-400.0, -200.0, hu) + 0.85 * smoothstep(-80.0, -10.0, hu) + 2.8 * smoothstep(180.0, 500.0, hu);
}

float sigmaAt(vec3 p) {
  vec3 tc = toTex(p);
  return tf(texture(uHU, tc).r) * texture(uMask, tc).a * clipF(p) * uDensity;
}

void sampleAt(vec3 p, out float sigma, out vec3 albedo) {
  vec3 tc = toTex(p);
  float hu = texture(uHU, tc).r;
  vec4 m = texture(uMask, tc);
  sigma = tf(hu) * m.a * clipF(p) * uDensity;
  vec3 c = m.a > 0.004 ? m.rgb / m.a : vec3(0.8);
  c = pow(clamp(c, 0.0, 1.0), vec3(2.2));
  albedo = uPreset == 1 ? vec3(0.74, 0.68, 0.55) : mix(c, vec3(0.72, 0.65, 0.5), smoothstep(220.0, 700.0, hu));
}

vec3 gradAt(vec3 p) {
  float e = max(min(uSpacing.x, min(uSpacing.y, uSpacing.z)), 0.5);
  return vec3(
    sigmaAt(p + vec3(e, 0, 0)) - sigmaAt(p - vec3(e, 0, 0)),
    sigmaAt(p + vec3(0, e, 0)) - sigmaAt(p - vec3(0, e, 0)),
    sigmaAt(p + vec3(0, 0, e)) - sigmaAt(p - vec3(0, 0, e))) / (2.0 * e);
}

/* intervalo do raio dentro da caixa do volume e dos semi-espaços de corte */
bool interval(vec3 o, vec3 d, out float t0, out float t1) {
  vec3 lo = uOrigin - 0.5 * uSpacing, hi = uOrigin + (uDims - 0.5) * uSpacing;
  vec3 inv = 1.0 / d;
  vec3 a = (lo - o) * inv, b = (hi - o) * inv;
  vec3 mn = min(a, b), mx = max(a, b);
  t0 = max(max(mn.x, mn.y), max(mn.z, 0.0));
  t1 = min(min(mx.x, mx.y), mx.z);
  for (int i = 0; i < 3; i++) {
    if (i >= uClipN) break;
    vec4 c = uClip[i];
    int ax = int(c.x);
    float num = c.y - o[ax] + c.z * 0.5, den = d[ax];
    if (abs(den) < 1e-8) { if (c.z * (-num) > 0.0) return false; continue; }
    float tc = num / den;
    if (c.z * den > 0.0) t1 = min(t1, tc); else t0 = max(t0, tc);
  }
  return t1 > t0;
}

/* devolve o t de saída do bloco vazio em que p está, ou -1 se o bloco está ocupado */
float skipEmpty(vec3 p, vec3 d, float t) {
  vec3 v = (p - uOrigin) / uSpacing + 0.5;
  vec3 cell = floor(v / float(${BLOCK}));
  vec3 cc = clamp(cell, vec3(0.0), uOccDims - 1.0);
  if (texelFetch(uOcc, ivec3(cc), 0).r > 0.5) return -1.0;
  vec3 vd = d / uSpacing;
  vec3 nb = (cell + step(0.0, vd)) * float(${BLOCK});
  vec3 tt = (nb - v) / vd;
  tt = mix(tt, vec3(1e9), lessThan(abs(vd), vec3(1e-8)));
  return t + max(min(min(tt.x, tt.y), tt.z), 0.0) + 0.02;
}

bool freeFlight(vec3 o, vec3 d, float t0, float t1, out float tHit) {
  float target = -log(max(1.0 - rnd(), 1e-7));
  float tau = 0.0;
  float t = t0 + uStep * rnd();
  for (int i = 0; i < 3000; i++) {
    if (t >= t1) return false;
    vec3 p = o + d * t;
    float te = skipEmpty(p, d, t);
    if (te > 0.0) { t = te; continue; }
    float s = sigmaAt(p);
    float dt = s * uStep;
    if (tau + dt >= target) { tHit = t + (target - tau) / max(s, 1e-6); return true; }
    tau += dt;
    t += uStep;
  }
  return false;
}

float transmittance(vec3 o, vec3 d) {
  float t0, t1;
  if (!interval(o, d, t0, t1)) return 1.0;
  float st = uStep * 2.0;
  float t = t0 + st * rnd(), tau = 0.0;
  for (int i = 0; i < 1500; i++) {
    if (t >= t1 || tau > 6.0) break;
    vec3 p = o + d * t;
    float te = skipEmpty(p, d, t);
    if (te > 0.0) { t = te; continue; }
    tau += sigmaAt(p) * st;
    t += st;
  }
  return exp(-tau);
}

vec3 env(vec3 d) {
  // estúdio: luz suave de cima (superior = +z em LPS), chão escuro
  float up = d.z;
  return mix(vec3(0.06, 0.06, 0.07), vec3(0.95, 0.95, 1.0), smoothstep(-0.4, 1.0, up)) * uEnvI;
}

vec3 cosineDir(vec3 n) {
  float r1 = rnd(), r2 = rnd();
  float phi = 2.0 * PI * r1, r = sqrt(r2);
  vec3 t = normalize(abs(n.x) > 0.5 ? cross(n, vec3(0, 1, 0)) : cross(n, vec3(1, 0, 0)));
  vec3 b = cross(n, t);
  return normalize(t * cos(phi) * r + b * sin(phi) * r + n * sqrt(max(0.0, 1.0 - r2)));
}
vec3 sphereDir() {
  float z = 1.0 - 2.0 * rnd(), phi = 2.0 * PI * rnd(), r = sqrt(max(0.0, 1.0 - z * z));
  return vec3(r * cos(phi), r * sin(phi), z);
}

void primaryRay(out vec3 o, out vec3 d, vec2 jitter) {
  vec2 ndc = ((gl_FragCoord.xy + jitter) / uRes) * 2.0 - 1.0;
  vec4 a = uRayMat * vec4(ndc, -1.0, 1.0);
  vec4 b = uRayMat * vec4(ndc, 1.0, 1.0);
  o = uCamPos;
  d = normalize(b.xyz / b.w - a.xyz / a.w);
}
`;

const TRACE = /* glsl */ `
uniform sampler2D uPrev;
void main() {
  seed = pcg(uint(gl_FragCoord.x) * 1973u + uint(gl_FragCoord.y) * 9277u + uint(uFrame) * 26699u) | 1u;
  vec3 o, d;
  primaryRay(o, d, vec2(rnd(), rnd()) - 0.5);
  vec3 L = vec3(0.0), thr = vec3(1.0);
  for (int bounce = 0; bounce <= 6; bounce++) {
    if (bounce > uBounces) break;
    float t0, t1, th;
    if (!interval(o, d, t0, t1) || !freeFlight(o, d, t0, t1, th)) {
      L += thr * (bounce == 0 ? uBg : env(d));
      break;
    }
    vec3 p = o + d * th;
    float s; vec3 alb;
    sampleAt(p, s, alb);
    vec3 g = gradAt(p);
    float gm = length(g);
    vec3 n = gm > 1e-5 ? -g / gm : -d;
    bool surf = rnd() < 1.0 - exp(-gm * uSurf);
    vec3 Ld = uLightDir;
    if (surf) {
      if (dot(n, d) > 0.0) n = -n;
      float nl = max(dot(n, Ld), 0.0);
      if (nl > 0.0) {
        float T = transmittance(p + n * 0.4, Ld);
        vec3 h = normalize(Ld - d);
        float spec = pow(max(dot(n, h), 0.0), 48.0) * 0.18;
        L += thr * (alb / PI + spec) * nl * uLightI * T;
      }
      thr *= alb;
      o = p + n * 0.3;
      d = cosineDir(n);
    } else {
      float T = transmittance(p, Ld);
      L += thr * alb * (1.0 / (4.0 * PI)) * uLightI * T;
      thr *= alb;
      o = p;
      d = sphereDir();
    }
    if (bounce >= 1) {
      float q = clamp(max(thr.r, max(thr.g, thr.b)), 0.05, 1.0);
      if (rnd() > q) break;
      thr /= q;
    }
  }
  vec4 prev = texture(uPrev, vUv);
  outColor = (uFrame == 0 ? vec4(0.0) : prev) + vec4(L, 1.0);
}
`;

const DEPTH = /* glsl */ `
void main() {
  seed = 1u;
  vec3 o, d;
  primaryRay(o, d, vec2(0.0));
  float t0, t1;
  outColor = vec4(-1.0);
  if (!interval(o, d, t0, t1)) return;
  float tau = 0.0, t = t0;
  for (int i = 0; i < 3000; i++) {
    if (t >= t1) return;
    vec3 p = o + d * t;
    float te = skipEmpty(p, d, t);
    if (te > 0.0) { t = te; continue; }
    tau += sigmaAt(p) * uStep;
    if (tau > 0.7) { outColor = vec4(t); return; }
    t += uStep;
  }
}
`;

const DISPLAY = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uAcc;
uniform sampler2D uDepth;
uniform float uExposure;
uniform mat4 uRayMat, uLpsToClip;
uniform vec3 uCamPos;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec4 a = texture(uAcc, vUv);
  vec3 c = a.rgb / max(a.a, 1.0) * uExposure;
  c = pow(aces(c), vec3(1.0 / 2.2));
  outColor = vec4(c, 1.0);
  float t = texture(uDepth, vUv).r;
  if (t > 0.0) {
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 p0 = uRayMat * vec4(ndc, -1.0, 1.0), p1 = uRayMat * vec4(ndc, 1.0, 1.0);
    vec3 d = normalize(p1.xyz / p1.w - p0.xyz / p0.w);
    vec4 cp = uLpsToClip * vec4(uCamPos + d * t, 1.0);
    gl_FragDepth = clamp(0.5 * cp.z / cp.w + 0.5, 0.0, 1.0);
  } else gl_FragDepth = 1.0;
}
`;

export interface CineTissue {
  visible: boolean;
  opacity: number;
}

export class CinematicRenderer {
  preset: CinePreset = 'tecidos';
  exposure = 1.0;
  /** direção da luz em relação à câmara (graus) */
  lightAzimuth = -35;
  lightElevation = 40;
  bounces = 3;
  /** amostras por píxel até parar (poupa energia quando a imagem já está limpa) */
  maxSpp = 400;
  /** fração da resolução durante a rotação */
  interactiveScale = 0.35;
  spp = 0;

  private vol: Volume | null = null;
  private labels: Uint8Array | null = null;
  private tissues = new Map<number, CineTissue>();
  private huTex: THREE.Data3DTexture | null = null;
  private maskTex: THREE.Data3DTexture | null = null;
  private occTex: THREE.Data3DTexture | null = null;
  private huDirty = true;
  private maskDirty = true;
  private clip: { axis: number; value: number; keepBelow: boolean }[] = [];
  private acc: THREE.WebGLRenderTarget[] = [];
  private depthRT: THREE.WebGLRenderTarget | null = null;
  private quad: THREE.Mesh;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private traceMat: THREE.RawShaderMaterial;
  private depthMat: THREE.RawShaderMaterial;
  private dispMat: THREE.RawShaderMaterial;
  private key = '';
  private cur = 0;

  constructor(private renderer: THREE.WebGLRenderer) {
    const uniforms = () => ({
      uHU: { value: null }, uMask: { value: null }, uOcc: { value: null },
      uDims: { value: new THREE.Vector3() }, uSpacing: { value: new THREE.Vector3() }, uOrigin: { value: new THREE.Vector3() },
      uOccDims: { value: new THREE.Vector3() }, uRayMat: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
      uRes: { value: new THREE.Vector2() }, uFrame: { value: 0 }, uPreset: { value: 0 }, uBounces: { value: 3 },
      uClipN: { value: 0 }, uClip: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
      uLightDir: { value: new THREE.Vector3(0, 0, 1) }, uLightI: { value: 3.2 }, uEnvI: { value: 0.9 },
      uDensity: { value: 1 }, uStep: { value: 0.6 }, uSurf: { value: 4 }, uBg: { value: new THREE.Color(0x0b0d11) },
      uPrev: { value: null },
    });
    const mk = (frag: string) =>
      new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: COMMON + frag, uniforms: uniforms(), depthTest: false, depthWrite: false });
    this.traceMat = mk(TRACE);
    this.depthMat = mk(DEPTH);
    this.dispMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: DISPLAY,
      uniforms: { uAcc: { value: null }, uDepth: { value: null }, uExposure: { value: 1 }, uRayMat: { value: new THREE.Matrix4() }, uLpsToClip: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() } },
      depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.traceMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  get ready() {
    return !!this.vol && !!this.labels;
  }
  get done() {
    return this.spp >= this.maxSpp;
  }

  setSource(vol: Volume | null, labels: Uint8Array | null) {
    if (vol !== this.vol) this.huDirty = true;
    this.vol = vol;
    this.labels = labels;
    this.maskDirty = true;
    this.reset();
  }
  /** as etiquetas mudaram (incisão, ressecção, desfazer…) */
  labelsChanged(labels?: Uint8Array | null) {
    if (labels !== undefined) this.labels = labels;
    this.maskDirty = true;
    this.reset();
  }
  setTissue(id: number, t: CineTissue) {
    const o = this.tissues.get(id);
    if (o && o.visible === t.visible && o.opacity === t.opacity) return;
    this.tissues.set(id, { ...t });
    this.maskDirty = true;
    this.reset();
  }
  setClip(planes: { axis: number; value: number; keepBelow: boolean }[]) {
    this.clip = planes.slice(0, 3).map((p) => ({ ...p }));
    this.reset();
  }
  reset() {
    this.spp = 0;
    this.key = '';
  }

  private upload() {
    const v = this.vol!, [nx, ny, nz] = v.dims, n = nx * ny * nz;
    if (this.huDirty) {
      this.huTex?.dispose();
      const half = new Uint16Array(n);
      for (let i = 0; i < n; i++) half[i] = THREE.DataUtils.toHalfFloat(v.data[i]);
      const t = new THREE.Data3DTexture(half, nx, ny, nz);
      t.format = THREE.RedFormat;
      t.type = THREE.HalfFloatType;
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.unpackAlignment = 1;
      t.needsUpdate = true;
      this.huTex = t;
      this.huDirty = false;
    }
    if (this.maskDirty && this.labels) {
      // tabela etiqueta → cor (pré-multiplicada) e opacidade
      const lut = new Uint8Array(256 * 4);
      for (const [id, rgb] of Object.entries(TISSUE_RGB)) {
        const t = this.tissues.get(Number(id)) ?? { visible: true, opacity: 1 };
        const a = t.visible ? Math.max(0, Math.min(1, t.opacity)) : 0;
        const k = Number(id) * 4;
        lut[k] = Math.round(rgb[0] * a * 255);
        lut[k + 1] = Math.round(rgb[1] * a * 255);
        lut[k + 2] = Math.round(rgb[2] * a * 255);
        lut[k + 3] = Math.round(a * 255);
      }
      const L = this.labels, mask = new Uint8Array(n * 4);
      for (let i = 0; i < n; i++) {
        const k = L[i] * 4, j = i * 4;
        mask[j] = lut[k];
        mask[j + 1] = lut[k + 1];
        mask[j + 2] = lut[k + 2];
        mask[j + 3] = lut[k + 3];
      }
      if (!this.maskTex || this.maskTex.image.width !== nx || this.maskTex.image.height !== ny || this.maskTex.image.depth !== nz) {
        this.maskTex?.dispose();
        const t = new THREE.Data3DTexture(mask, nx, ny, nz);
        t.format = THREE.RGBAFormat;
        t.type = THREE.UnsignedByteType;
        t.minFilter = t.magFilter = THREE.LinearFilter;
        t.unpackAlignment = 1;
        this.maskTex = t;
      } else this.maskTex.image.data = mask;
      this.maskTex.needsUpdate = true;
      // grelha de ocupação (blocos de 8³, dilatada 1 bloco): onde pode haver densidade
      const bx = Math.ceil(nx / BLOCK), by = Math.ceil(ny / BLOCK), bz = Math.ceil(nz / BLOCK);
      const occ0 = new Uint8Array(bx * by * bz);
      for (let k = 0; k < nz; k++) {
        const kb = ((k / BLOCK) | 0) * bx * by;
        for (let j = 0; j < ny; j++) {
          const jb = kb + ((j / BLOCK) | 0) * bx;
          let i0 = nx * (j + ny * k);
          for (let i = 0; i < nx; i++, i0++) if (mask[i0 * 4 + 3] && v.data[i0] > -500) occ0[jb + ((i / BLOCK) | 0)] = 1;
        }
      }
      const occ = new Uint8Array(occ0.length);
      for (let k = 0; k < bz; k++)
        for (let j = 0; j < by; j++)
          for (let i = 0; i < bx; i++) {
            let o = 0;
            for (let dk = -1; dk <= 1 && !o; dk++)
              for (let dj = -1; dj <= 1 && !o; dj++)
                for (let di = -1; di <= 1 && !o; di++) {
                  const a = i + di, b = j + dj, c = k + dk;
                  if (a >= 0 && b >= 0 && c >= 0 && a < bx && b < by && c < bz && occ0[a + bx * (b + by * c)]) o = 255;
                }
            occ[i + bx * (j + by * k)] = o;
          }
      this.occTex?.dispose();
      const t = new THREE.Data3DTexture(occ, bx, by, bz);
      t.format = THREE.RedFormat;
      t.type = THREE.UnsignedByteType;
      t.minFilter = t.magFilter = THREE.NearestFilter;
      t.unpackAlignment = 1;
      t.needsUpdate = true;
      this.occTex = t;
      this.maskDirty = false;
    }
  }

  private targets(w: number, h: number) {
    if (this.acc[0]?.width === w && this.acc[0]?.height === h) return;
    for (const t of this.acc) t.dispose();
    this.depthRT?.dispose();
    const opt = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
    this.acc = [new THREE.WebGLRenderTarget(w, h, opt), new THREE.WebGLRenderTarget(w, h, opt)];
    this.depthRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
  }

  /**
   * Acrescenta uma amostra por píxel e mostra o resultado no ecrã (com profundidade).
   * patientMatrix: LPS → cena. Devolve false se não há dados.
   */
  render(camera: THREE.PerspectiveCamera, patientMatrix: THREE.Matrix4, interacting: boolean): boolean {
    if (!this.ready) return false;
    this.upload();
    const r = this.renderer;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const sc = interacting ? this.interactiveScale : 1;
    const w = Math.max(16, Math.round(size.x * sc)), h = Math.max(16, Math.round(size.y * sc));
    this.targets(w, h);

    camera.updateMatrixWorld();
    const invPatient = patientMatrix.clone().invert();
    // NDC → LPS
    const rayMat = new THREE.Matrix4().multiplyMatrices(invPatient, camera.matrixWorld).multiply(camera.projectionMatrixInverse);
    const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld).applyMatrix4(invPatient);
    const lpsToClip = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(patientMatrix);
    // luz: direção definida no referencial da câmara (acompanha a vista), convertida para LPS
    const az = (this.lightAzimuth * Math.PI) / 180, el = (this.lightElevation * Math.PI) / 180;
    const lCam = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const rot = new THREE.Matrix4().extractRotation(camera.matrixWorld);
    const lLps = lCam.applyMatrix4(rot).applyMatrix4(new THREE.Matrix4().extractRotation(invPatient)).normalize();

    const key = [w, h, this.preset, this.bounces, this.lightAzimuth, this.lightElevation, ...rayMat.elements.map((x) => x.toFixed(5))].join(',');
    if (key !== this.key) {
      this.key = key;
      this.spp = 0;
    }
    const v = this.vol!;
    const minSp = Math.min(...v.spacing);
    for (const m of [this.traceMat, this.depthMat]) {
      const u = m.uniforms;
      u.uHU.value = this.huTex;
      u.uMask.value = this.maskTex;
      u.uOcc.value = this.occTex;
      u.uDims.value.set(...v.dims);
      u.uSpacing.value.set(...v.spacing);
      u.uOrigin.value.set(...v.origin);
      u.uOccDims.value.set(Math.ceil(v.dims[0] / BLOCK), Math.ceil(v.dims[1] / BLOCK), Math.ceil(v.dims[2] / BLOCK));
      u.uRayMat.value.copy(rayMat);
      u.uCamPos.value.copy(camPos);
      u.uRes.value.set(w, h);
      u.uPreset.value = PRESET_CODE[this.preset];
      u.uBounces.value = interacting ? Math.min(1, this.bounces) : this.bounces;
      u.uClipN.value = this.clip.length;
      this.clip.forEach((c, i) => u.uClip.value[i].set(c.axis, c.value, c.keepBelow ? 1 : -1, 0));
      u.uLightDir.value.copy(lLps);
      u.uStep.value = Math.max(0.4, minSp * (interacting ? 1.2 : 0.6));
    }
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    r.autoClear = false;
    if (this.spp === 0) {
      // profundidade da primeira superfície (uma vez por vista)
      this.quad.material = this.depthMat;
      r.setRenderTarget(this.depthRT);
      r.render(this.quadScene, this.quadCam);
    }
    if (this.spp < this.maxSpp) {
      const src = this.acc[this.cur], dst = this.acc[1 - this.cur];
      this.traceMat.uniforms.uPrev.value = src.texture;
      this.traceMat.uniforms.uFrame.value = this.spp;
      this.quad.material = this.traceMat;
      r.setRenderTarget(dst);
      r.render(this.quadScene, this.quadCam);
      this.cur = 1 - this.cur;
      this.spp++;
    }
    // mostrar
    const du = this.dispMat.uniforms;
    du.uAcc.value = this.acc[this.cur].texture;
    du.uDepth.value = this.depthRT!.texture;
    du.uExposure.value = this.exposure;
    du.uRayMat.value.copy(rayMat);
    du.uLpsToClip.value.copy(lpsToClip);
    du.uCamPos.value.copy(camPos);
    this.quad.material = this.dispMat;
    r.setRenderTarget(prevTarget);
    r.clear(true, true, true);
    r.render(this.quadScene, this.quadCam);
    r.autoClear = prevAutoClear;
    return true;
  }

  dispose() {
    for (const t of this.acc) t.dispose();
    this.depthRT?.dispose();
    this.huTex?.dispose();
    this.maskTex?.dispose();
    this.occTex?.dispose();
  }
}

export type { Vec3 };
