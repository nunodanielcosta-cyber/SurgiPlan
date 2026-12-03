/**
 * Aspeto realista dos tecidos (modo "Realista" do visualizador 3D).
 *
 * As malhas vêm da TAC e não têm coordenadas de textura: as texturas são procedimentais,
 * calculadas no shader a partir da posição em mm (referencial LPS do doente), por isso ficam
 * "presas" à anatomia e continuam coerentes nos cortes. Cada tecido tem cor, relevo (bump),
 * rugosidade e verniz (aspeto húmido) próprios; a pele tem ainda uma aproximação de dispersão
 * sob a superfície.
 *
 * Códigos de tecido (iguais às etiquetas): 0 estrutura genérica, 1 pele, 2 gordura,
 * 3 músculo/partes moles, 4 osso, 5 mucosa (via aérea), 6 reconstrução (pele de retalho).
 */
import type * as THREE from 'three';

/** Uniform partilhado por todos os materiais: 0 = atlas (cores por tecido), 1 = realista. */
export const realUniform = { value: 0 };

export interface PatchOptions {
  /** aproximação das faces traseiras à câmara (mm) — ver patchBackfaceBias */
  biasMm?: number;
  frontBiasMm?: number;
  /** código de tecido constante da malha; 'vertex' = atributo `tissue` por vértice */
  tissue?: number | 'vertex';
}

const NOISE = /* glsl */ `
float sp_hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
vec3 sp_hash3(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453123);
}
float sp_noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sp_hash(i), sp_hash(i + vec3(1, 0, 0)), f.x), mix(sp_hash(i + vec3(0, 1, 0)), sp_hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(sp_hash(i + vec3(0, 0, 1)), sp_hash(i + vec3(1, 0, 1)), f.x), mix(sp_hash(i + vec3(0, 1, 1)), sp_hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float sp_fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * sp_noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s / 0.9375;
}
/* Worley: x = distância à célula mais próxima, y = à segunda */
vec2 sp_worley(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(float(x), float(y), float(z));
    vec3 o = sp_hash3(i + g);
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return vec2(d1, d2);
}
int sp_pick(vec3 a, vec3 b, vec3 p) {
  float j = 0.22 * (sp_noise(p * 0.8) - 0.5);
  float w[6] = float[6](a.x, a.y, a.z, b.x, b.y, b.z);
  int best = 0; float bw = -1.0;
  for (int i = 0; i < 6; i++) {
    float v = w[i] + (i == 0 ? 0.0 : j * float(i % 2 == 0 ? 1 : -1));
    if (v > bw) { bw = v; best = i + 1; }
  }
  return best;
}
/* Relevo a partir de uma altura h (mm) — formulação de Mikkelsen, independente da escala do ecrã */
vec3 sp_bump(vec3 pos, vec3 n, float h, float faceDir) {
  vec3 dpx = dFdx(pos), dpy = dFdy(pos);
  vec3 r1 = cross(dpy, n), r2 = cross(n, dpx);
  float det = dot(dpx, r1) * faceDir;
  vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * n - grad);
}
`;

/**
 * Para cada tecido: cor base (linear), altura do relevo h (mm), rugosidade, verniz e dispersão.
 * px = tamanho do píxel em mm (para atenuar o detalhe fino quando está longe — evita cintilação).
 */
const TISSUE = /* glsl */ `
struct SpLook { vec3 color; float h; float rough; float coat; float sss; };
SpLook sp_look(int t, vec3 p, vec3 baseColor, float px) {
  SpLook L;
  L.color = baseColor; L.h = 0.0; L.rough = 0.5; L.coat = 0.2; L.sss = 0.0;
  float fine = 1.0 - smoothstep(0.25, 0.9, px);      // poros, fibras finas
  float mid = 1.0 - smoothstep(0.8, 2.5, px);        // lóbulos, trabéculas
  if (t == 1 || t == 6) {
    // pele: manchas de pigmentação suaves, rubor, poros e microrrelevo
    float m = sp_fbm(p * 0.06);
    float r = sp_fbm(p * 0.025 + 7.0);
    vec3 light = vec3(0.88, 0.66, 0.54), deep = vec3(0.78, 0.54, 0.44);
    if (t == 6) { light = vec3(0.86, 0.60, 0.50); deep = vec3(0.76, 0.48, 0.40); }
    L.color = mix(light, deep, m);
    L.color = mix(L.color, vec3(0.84, 0.50, 0.44), smoothstep(0.55, 0.85, r) * 0.35);
    vec2 w = sp_worley(p * 1.1);
    float pore = 1.0 - smoothstep(0.04, 0.22, w.x);
    float micro = sp_noise(p * 2.7);
    L.h = (-0.06 * pore + 0.025 * micro) * fine + 0.12 * sp_fbm(p * 0.35) * mid;
    L.color *= 1.0 - 0.10 * pore * fine;
    L.rough = 0.48 + 0.12 * micro;
    L.coat = 0.12;
    L.sss = 1.0;
  } else if (t == 2) {
    // gordura: lóbulos amarelos brilhantes separados por septos fibrosos esbranquiçados
    vec2 w = sp_worley(p * 0.32);
    float edge = 1.0 - smoothstep(0.0, 0.12, w.y - w.x);
    float v = sp_fbm(p * 0.15);
    L.color = mix(vec3(0.96, 0.80, 0.42), vec3(0.88, 0.68, 0.30), v);
    L.color = mix(L.color, vec3(0.92, 0.86, 0.76), edge * 0.7 * mid);
    L.h = (0.35 * (1.0 - w.x) - 0.25 * edge) * mid;
    L.rough = 0.28;
    L.coat = 0.7;
    L.sss = 0.4;
  } else if (t == 3) {
    // músculo: fibras (sobretudo crânio-caudais no pescoço), estrias e perimísio
    vec3 q = vec3(p.x * 1.4, p.y * 1.4, p.z * 0.07);
    float fib = sp_fbm(q);
    float bundle = sp_fbm(vec3(p.x * 0.25, p.y * 0.25, p.z * 0.03));
    L.color = mix(vec3(0.62, 0.17, 0.15), vec3(0.76, 0.28, 0.24), fib);
    L.color = mix(L.color, vec3(0.48, 0.12, 0.11), smoothstep(0.6, 0.8, bundle) * 0.5);
    L.h = (0.10 * fib) * fine + 0.15 * bundle * mid;
    L.rough = 0.32 + 0.1 * fib;
    L.coat = 0.85;
    L.sss = 0.2;
  } else if (t == 4) {
    // osso: cortical marfim com poros vasculares e manchas; trabéculas visíveis nos cortes
    vec2 w = sp_worley(p * 0.55);
    float pit = 1.0 - smoothstep(0.03, 0.18, w.x);
    float v = sp_fbm(p * 0.09);
    L.color = mix(vec3(0.93, 0.89, 0.80), vec3(0.84, 0.78, 0.64), v);
    L.color *= 1.0 - 0.25 * pit * mid;
    L.h = (-0.12 * pit) * mid + 0.04 * sp_noise(p * 2.0) * fine;
    L.rough = 0.72;
    L.coat = 0.05;
  } else if (t == 5) {
    // mucosa: rosada, húmida, com pregas suaves
    float f = sp_fbm(p * 0.2);
    L.color = mix(vec3(0.88, 0.52, 0.52), vec3(0.78, 0.40, 0.42), f);
    L.h = 0.2 * f * mid + 0.02 * sp_noise(p * 2.2) * fine;
    L.rough = 0.22;
    L.coat = 1.0;
    L.sss = 0.5;
  } else {
    // estruturas segmentadas: mantêm a cor escolhida, com ligeira variação e brilho húmido
    float f = sp_fbm(p * 0.18);
    L.color = baseColor * (0.88 + 0.24 * f);
    L.h = 0.08 * f * mid;
    L.rough = 0.4;
    L.coat = 0.5;
    L.sss = 0.2;
  }
  // as cores acima estão em sRGB (mais fáceis de afinar); o shader trabalha em espaço linear
  if (t != 0) L.color = pow(L.color, vec3(2.2));
  return L;
}
`;

/**
 * Combina, num só onBeforeCompile, a correção de profundidade das faces traseiras
 * (cortes sem z-fighting) e o aspeto realista dos tecidos.
 */
export function patchTissueMaterial(mat: THREE.Material, o: PatchOptions = {}) {
  const bias = o.biasMm ?? 0.35, front = o.frontBiasMm ?? 0;
  const tissue = o.tissue ?? 0;
  mat.customProgramCacheKey = () => `sp:${bias}:${front}:${tissue}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uReal = realUniform;
    const perVertex = tissue === 'vertex';
    shader.vertexShader =
      `varying vec3 vSpPos;\n${perVertex ? 'attribute vec3 tissueA;\nattribute vec3 tissueB;\nvarying vec3 vSpTA;\nvarying vec3 vSpTB;\n' : ''}` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vSpPos = position;
        ${perVertex ? 'vSpTA = tissueA; vSpTB = tissueB;' : ''}`,
      );
    let fs = shader.fragmentShader;
    fs =
      `uniform mat4 projectionMatrix;\nuniform float uReal;\nvarying vec3 vSpPos;\n${perVertex ? 'varying vec3 vSpTA;\nvarying vec3 vSpTB;\n' : ''}` +
      NOISE +
      TISSUE +
      fs;
    // por vértice: pesos (one-hot interpolados) dos 6 tecidos; escolhe o dominante com uma fronteira
    // irregular (ruído), em vez de um tecido por triângulo (que dá serrilhado nas fronteiras)
    const tExpr = perVertex ? 'sp_pick(vSpTA, vSpTB, vSpPos)' : String(tissue);
    // calcula o aspeto depois da cor (vertex colors) e antes da rugosidade
    fs = fs.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      SpLook spL;
      spL.color = diffuseColor.rgb; spL.h = 0.0; spL.rough = 0.5; spL.coat = 0.0; spL.sss = 0.0;
      if (uReal > 0.5) {
        float spPx = max(length(dFdx(vSpPos)), length(dFdy(vSpPos)));
        spL = sp_look(${tExpr}, vSpPos, diffuseColor.rgb, spPx);
        diffuseColor.rgb = spL.color;
      }`,
    );
    fs = fs.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
      if (uReal > 0.5) roughnessFactor = spL.rough;`,
    );
    fs = fs.replace(
      '#include <normal_fragment_maps>',
      `#include <normal_fragment_maps>
      if (uReal > 0.5 && spL.h != 0.0) normal = sp_bump(-vViewPosition, normal, spL.h, faceDirection);`,
    );
    fs = fs.replace(
      '#include <lights_physical_fragment>',
      `#include <lights_physical_fragment>
      #ifdef USE_CLEARCOAT
        material.clearcoat = uReal > 0.5 ? spL.coat : 0.0;
      #endif`,
    );
    // dispersão sob a superfície (aproximação): luz que "atravessa" a pele nos contornos e zonas finas
    fs = fs.replace(
      '#include <opaque_fragment>',
      `if (uReal > 0.5 && spL.sss > 0.0) {
        vec3 V = normalize(vViewPosition);
        float rim = pow(1.0 - abs(dot(normal, V)), 2.0);
        vec3 scatter = vec3(0.85, 0.22, 0.12) * spL.color;
        outgoingLight += scatter * spL.sss * (0.10 + 0.35 * rim);
      }
      #include <opaque_fragment>`,
    );
    fs = fs.replace(
      '#include <dithering_fragment>',
      `#include <dithering_fragment>
      {
        vec3 vp = -vViewPosition;
        float b = gl_FrontFacing ? ${front.toFixed(3)} : ${bias.toFixed(3)};
        vp *= max(0.0, 1.0 - b / max(length(vp), 1e-3));
        vec4 cp = projectionMatrix * vec4(vp, 1.0);
        gl_FragDepth = 0.5 * (cp.z / cp.w) + 0.5;
      }`,
    );
    shader.fragmentShader = fs;
  };
}
