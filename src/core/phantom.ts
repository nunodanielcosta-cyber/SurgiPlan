import type { Vec3, Volume } from './volume';

/**
 * Fantoma sintético de cabeça e pescoço em unidades Hounsfield.
 * Referencial LPS: x → esquerda do doente, y → posterior (face em −y), z → superior.
 * NÃO é anatomia real: serve apenas para demonstrar e testar o fluxo.
 */

type SDF = (x: number, y: number, z: number) => number;

const len3 = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);

function ellipsoid(c: Vec3, r: Vec3): SDF {
  const m = Math.min(r[0], r[1], r[2]);
  return (x, y, z) => (len3((x - c[0]) / r[0], (y - c[1]) / r[1], (z - c[2]) / r[2]) - 1) * m;
}

function capsule(a: Vec3, b: Vec3, r: number): SDF {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const bb = bax * bax + bay * bay + baz * baz;
  return (x, y, z) => {
    const pax = x - a[0], pay = y - a[1], paz = z - a[2];
    let h = (pax * bax + pay * bay + paz * baz) / bb;
    h = h < 0 ? 0 : h > 1 ? 1 : h;
    return len3(pax - bax * h, pay - bay * h, paz - baz * h) - r;
  };
}

/** Polilinha de cápsulas (tubo). */
function tube(pts: Vec3[], r: number | number[]): SDF {
  const caps = pts.slice(1).map((p, i) => capsule(pts[i], p, Array.isArray(r) ? r[i] : r));
  return (x, y, z) => {
    let d = Infinity;
    for (const c of caps) d = Math.min(d, c(x, y, z));
    return d;
  };
}

function cylinderZ(cx: number, cy: number, rx: number, ry: number, z0: number, z1: number): SDF {
  const m = Math.min(rx, ry);
  return (x, y, z) => {
    const dr = (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * m;
    const dz = Math.max(z0 - z, z - z1);
    return Math.max(dr, dz);
  };
}

function smin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}

function hash3(i: number, j: number, k: number) {
  let h = (i * 374761393 + j * 668265263 + k * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Estruturas nomeadas do fantoma (id = índice + 1). */
export const PHANTOM_STRUCTURES: { name: string; critical: boolean }[] = [
  { name: 'Artéria carótida esq.', critical: true },
  { name: 'Artéria carótida dta.', critical: true },
  { name: 'Veia jugular interna esq.', critical: true },
  { name: 'Veia jugular interna dta.', critical: true },
  { name: 'Glândula parótida esq.', critical: false },
  { name: 'Glândula parótida dta.', critical: false },
  { name: 'Glândula tiroide', critical: false },
  { name: 'Glândula submandibular esq.', critical: false },
  { name: 'Glândula submandibular dta.', critical: false },
  { name: 'Nervo facial esq. (trajeto estimado)', critical: true },
  { name: 'Nervo facial dta. (trajeto estimado)', critical: true },
  { name: 'Músculo esternocleidomastoideu esq.', critical: false },
  { name: 'Músculo esternocleidomastoideu dta.', critical: false },
  { name: 'Osso hioide', critical: false },
  { name: 'Cartilagem cricoide', critical: false },
  { name: 'Mandíbula', critical: false },
  { name: 'Cartilagem tiroide', critical: false },
  { name: 'Tumor (fantoma)', critical: false },
  { name: 'Tronco braquiocefálico', critical: true },
  { name: 'Esófago', critical: false },
];

/**
 * Gânglios linfáticos sintéticos (centro LPS, raios) — NÃO são estruturas conhecidas da aplicação:
 * servem para testar a deteção assistida de adenopatias. Nível esperado entre parênteses.
 */
export const PHANTOM_NODES: { c: Vec3; r: Vec3; level: string }[] = [
  { c: [-30, -22, -72], r: [6, 6, 7], level: 'II' }, // dta., eixo curto ~12 mm
  { c: [24, -34, -100], r: [5, 4.5, 6], level: 'III' }, // esq., ~9 mm
  { c: [-12, -18, -156], r: [4.5, 4.5, 5], level: 'VI' }, // paratraqueal dta.
  { c: [42, 18, -105], r: [5, 5, 6], level: 'V' }, // esq., posterior ao ECM
];

export function makePhantom(spacing = 1.2): Volume {
  return makePhantomWithStructures(spacing).volume;
}

export function makePhantomWithStructures(spacing = 1.2): { volume: Volume; structs: Uint8Array } {
  const xmin = -100, xmax = 100, ymin = -125, ymax = 115, zmin = -165, zmax = 140;
  const nx = Math.round((xmax - xmin) / spacing) + 1;
  const ny = Math.round((ymax - ymin) / spacing) + 1;
  const nz = Math.round((zmax - zmin) / spacing) + 1;
  const data = new Float32Array(nx * ny * nz);
  const structs = new Uint8Array(nx * ny * nz);

  // ---------- Superfície corporal ----------
  const head = ellipsoid([0, 0, 35], [74, 94, 100]);
  const neck = cylinderZ(0, 6, 54, 58, -200, -20);
  const submental = ellipsoid([0, -46, -58], [44, 34, 24]);
  const nose = capsule([0, -88, 28], [0, -104, 2], 9);
  const noseBase = ellipsoid([0, -96, 4], [16, 10, 8]);
  const chin = ellipsoid([0, -72, -48], [38, 26, 22]);
  const cheekL = ellipsoid([42, -62, 0], [26, 24, 30]);
  const cheekR = ellipsoid([-42, -62, 0], [26, 24, 30]);
  const earL = ellipsoid([76, 8, 18], [7, 15, 26]);
  const earR = ellipsoid([-76, 8, 18], [7, 15, 26]);
  const shoulders = ellipsoid([0, 18, -205], [150, 60, 55]);
  const nostrilL = ellipsoid([7, -100, -2], [3.5, 6, 3]);
  const nostrilR = ellipsoid([-7, -100, -2], [3.5, 6, 3]);
  const mouthSlit = ellipsoid([0, -92, -22], [20, 10, 1.6]);
  const bodySDF: SDF = (x, y, z) => {
    let d = smin(head(x, y, z), neck(x, y, z), 28);
    d = smin(d, chin(x, y, z), 14);
    d = smin(d, submental(x, y, z), 18);
    d = smin(d, cheekL(x, y, z), 12);
    d = smin(d, cheekR(x, y, z), 12);
    d = smin(d, nose(x, y, z), 10);
    d = smin(d, noseBase(x, y, z), 6);
    d = smin(d, earL(x, y, z), 4);
    d = smin(d, earR(x, y, z), 4);
    d = smin(d, shoulders(x, y, z), 30);
    d = Math.max(d, -nostrilL(x, y, z), -nostrilR(x, y, z), -mouthSlit(x, y, z));
    return d;
  };

  // ---------- Osso ----------
  const skullOuter = ellipsoid([0, 8, 42], [68, 86, 88]);
  const skullInner = ellipsoid([0, 8, 42], [61, 79, 81]);
  const orbitL = ellipsoid([31, -70, 22], [17, 22, 16]);
  const orbitR = ellipsoid([-31, -70, 22], [17, 22, 16]);
  const globeL = ellipsoid([31, -74, 22], [12, 12, 12]);
  const globeR = ellipsoid([-31, -74, 22], [12, 12, 12]);
  const maxilla = ellipsoid([0, -62, -6], [36, 30, 19]);
  const maxSinusL = ellipsoid([21, -60, -2], [12, 15, 13]);
  const maxSinusR = ellipsoid([-21, -60, -2], [12, 15, 13]);
  const zygL = capsule([46, -62, 6], [64, -10, 8], 5);
  const zygR = capsule([-46, -62, 6], [-64, -10, 8], 5);
  const nasalBone = capsule([0, -84, 34], [0, -94, 18], 4);
  // Mandíbula: corpo em U + ramos
  const mandPts: Vec3[] = [];
  for (let t = -1; t <= 1.0001; t += 0.125) mandPts.push([46 * t, -80 + 58 * t * t, -46 - 3 * (1 - t * t)]);
  const mandBody = tube(mandPts, 8.5);
  const ramusL = capsule([46, -22, -46], [50, -10, -4], 7.5);
  const ramusR = capsule([-46, -22, -46], [-50, -10, -4], 7.5);
  const condL = ellipsoid([52, -6, 0], [8, 6, 5]);
  const condR = ellipsoid([-52, -6, 0], [8, 6, 5]);
  const mandMarrow = tube(mandPts, 4.5);
  const hyoidPts: Vec3[] = [];
  for (let t = -1; t <= 1.0001; t += 0.25) hyoidPts.push([20 * t, -42 + 16 * t * t, -78]);
  const hyoid = tube(hyoidPts, 3);
  // Dentes
  const teeth: SDF[] = [];
  for (let t = -0.9; t <= 0.91; t += 0.15) {
    teeth.push(capsule([44 * t, -82 + 54 * t * t, -38], [44 * t, -82 + 54 * t * t, -31], 3.4)); // inferiores
    teeth.push(capsule([44 * t, -84 + 54 * t * t, -27], [44 * t, -84 + 54 * t * t, -19], 3.4)); // superiores
  }
  // Coluna cervical
  const vertebrae: SDF[] = [];
  for (let z = -160; z <= -22; z += 19) {
    vertebrae.push(cylinderZ(0, 32, 15, 13, z, z + 14));
    vertebrae.push(capsule([-14, 48, z + 7], [14, 48, z + 7], 4)); // arco posterior
    vertebrae.push(capsule([0, 50, z + 7], [0, 68, z + 2], 3.5)); // apófise espinhosa
  }
  const canal = cylinderZ(0, 48, 8, 7, -200, -10);

  // ---------- Vias aéreas ----------
  const nasalCav = tube([[0, -98, 2], [0, -70, 6], [0, -30, 4], [0, -14, -4]], [5, 7, 7]);
  const airway = tube([[0, -14, -4], [0, -12, -40], [0, -22, -80], [0, -26, -120], [0, -26, -200]], [8, 7, 7, 8]);
  const oral = ellipsoid([0, -58, -22], [20, 15, 2.5]);
  const frontalSinus = ellipsoid([0, -72, 52], [14, 7, 9]);

  // ---------- Partes moles / músculos ----------
  const brain = ellipsoid([0, 8, 42], [59, 77, 79]);
  const scmL = capsule([60, 15, -12], [16, -48, -165], 9);
  const scmR = capsule([-60, 15, -12], [-16, -48, -165], 9);
  const paraL = ellipsoid([22, 62, -95], [18, 18, 80]);
  const paraR = ellipsoid([-22, 62, -95], [18, 18, 80]);
  const strapL = capsule([10, -40, -82], [10, -38, -165], 5);
  const strapR = capsule([-10, -40, -82], [-10, -38, -165], 5);
  const thyroidL = ellipsoid([17, -30, -128], [10, 9, 22]);
  const thyroidR = ellipsoid([-17, -30, -128], [10, 9, 22]);
  const larynx = ellipsoid([0, -30, -100], [17, 15, 18]);
  // parede da hipofaringe (constritores) atrás da laringe e esófago cervical (com pouco ar no lúmen)
  const hypopharynx = ellipsoid([0, -4, -102], [17, 9, 24]);
  const esophagus = capsule([0, -9, -200], [0, -9, -122], 6);
  const esoLumen = capsule([0, -9, -200], [0, -9, -130], 1.8);
  const submandL = ellipsoid([34, -42, -62], [14, 12, 10]);
  const submandR = ellipsoid([-34, -42, -62], [14, 12, 10]);
  const parotidL = ellipsoid([54, -4, -18], [11, 20, 24]);
  const parotidR = ellipsoid([-54, -4, -18], [11, 20, 24]);
  const masseterL = ellipsoid([55, -34, -24], [8, 16, 26]);
  const masseterR = ellipsoid([-55, -34, -24], [8, 16, 26]);
  const tongue = ellipsoid([0, -50, -38], [24, 30, 14]);
  const carotidL = capsule([24, -8, -200], [26, -6, -25], 4);
  const carotidR = capsule([-24, -8, -200], [-26, -6, -25], 4);
  const jugularL = capsule([36, 2, -200], [38, 4, -25], 5);
  const jugularR = capsule([-36, 2, -200], [-38, 4, -25], 5);
  // Nervo facial (não visível na TAC): do buraco estilomastoideu, atravessa a parótida e ramifica
  const facialPts = (sx: number): Vec3[][] => [
    [[sx * 50, 10, -8], [sx * 55, -8, -18], [sx * 58, -34, -6]],
    [[sx * 55, -8, -18], [sx * 57, -36, -32]],
  ];
 // cartilagem tiroide: lâminas anteriores à volta da laringe (z −114 a −88); membrana cricotiroideia −120 a −114
  const thyroidCart = (x: number, y: number, z: number) =>
    Math.max(Math.hypot(x / 16, (y + 30) / 14) * 14 - 14, 12 - Math.hypot(x / 16, (y + 30) / 14) * 14, y + 26, Math.abs(z + 101) - 13);
  // tumor que estreita a via aérea laríngea pela direita
  const tumorSDF = ellipsoid([-5, -24, -100], [6, 6, 8]);
  // istmo da tiroide e tronco braquiocefálico alto (sobe até z −148, à frente da traqueia)
  const isthmus = capsule([-12, -38, -134], [12, -38, -134], 4);
  const bct = capsule([-2, -40, -200], [-14, -38, -148], 5);
 const cricoid = (x: number, y: number, z: number) => Math.max(Math.hypot(x, y + 26) - 12.5, 9 - Math.hypot(x, y + 26), Math.abs(z + 123) - 3);
  const nodeSDFs = PHANTOM_NODES.map((n) => ellipsoid(n.c, n.r));
  const facialL = ((a, b) => (x: number, y: number, z: number) => Math.min(a(x, y, z), b(x, y, z)))(tube(facialPts(1)[0], 1.6), tube(facialPts(1)[1], 1.4));
  const facialR = ((a, b) => (x: number, y: number, z: number) => Math.min(a(x, y, z), b(x, y, z)))(tube(facialPts(-1)[0], 1.6), tube(facialPts(-1)[1], 1.4));

  const minOf = (fs: SDF[], x: number, y: number, z: number) => {
    let d = Infinity;
    for (const f of fs) {
      const v = f(x, y, z);
      if (v < d) d = v;
    }
    return d;
  };

  let p = 0;
  for (let k = 0; k < nz; k++) {
    const z = zmin + k * spacing;
    for (let j = 0; j < ny; j++) {
      const y = ymin + j * spacing;
      for (let i = 0; i < nx; i++, p++) {
        const x = xmin + i * spacing;
        const noise = (hash3(i, j, k) - 0.5) * 24;
        const db = bodySDF(x, y, z);
        if (db > 0) {
          data[p] = -1000 + noise;
          continue;
        }
        const inNeck = z < -55;
        // Base: partes moles na face/crânio; gordura entre planos no pescoço
        let hu = inNeck ? -85 : 35;
        // Gordura subcutânea (mais espessa no pescoço/face, fina no couro cabeludo)
        const subq = z > 60 ? 3.5 : 8;
        if (db > -subq && db < -1.5) hu = -95;

        // Músculos e órgãos
        if (scmL(x, y, z) < 0 || scmR(x, y, z) < 0) hu = 55;
        if (paraL(x, y, z) < 0 || paraR(x, y, z) < 0) hu = 52;
        if (strapL(x, y, z) < 0 || strapR(x, y, z) < 0) hu = 50;
        if (larynx(x, y, z) < 0) hu = 45;
        if (hypopharynx(x, y, z) < 0) hu = 45;
        if (esophagus(x, y, z) < 0) {
          hu = 42;
          if (structs[p] === 0) structs[p] = 20;
        }
        if (thyroidL(x, y, z) < 0 || thyroidR(x, y, z) < 0) hu = 85;
        if (submandL(x, y, z) < 0 || submandR(x, y, z) < 0) hu = 48;
        if (parotidL(x, y, z) < 0 || parotidR(x, y, z) < 0) hu = 20;
        if (masseterL(x, y, z) < 0 || masseterR(x, y, z) < 0) hu = 55;
        if (tongue(x, y, z) < 0) hu = 50;
        // vasos com contraste iodado (fase arterial tardia)
        if (jugularL(x, y, z) < 0) { hu = 160; structs[p] = 3; }
        if (jugularR(x, y, z) < 0) { hu = 160; structs[p] = 4; }
        if (carotidL(x, y, z) < 0) { hu = 210; structs[p] = 1; }
        if (carotidR(x, y, z) < 0) { hu = 210; structs[p] = 2; }
        if (structs[p] === 0) {
          if (parotidL(x, y, z) < 0) structs[p] = 5;
          else if (parotidR(x, y, z) < 0) structs[p] = 6;
          else if (thyroidL(x, y, z) < 0 || thyroidR(x, y, z) < 0) structs[p] = 7;
          else if (submandL(x, y, z) < 0) structs[p] = 8;
          else if (submandR(x, y, z) < 0) structs[p] = 9;
        }
        if (scmL(x, y, z) < 0) structs[p] = 12;
        if (scmR(x, y, z) < 0) structs[p] = 13;
        if (cricoid(x, y, z) < 0 && hu < 100) {
          hu = 170;
          structs[p] = 15;
        }
        if (thyroidCart(x, y, z) < 0) {
          hu = 170;
          structs[p] = 17;
        }
        if (isthmus(x, y, z) < 0) {
          hu = 85;
          structs[p] = 7;
        }
        if (bct(x, y, z) < 0) {
          hu = 210;
          structs[p] = 19;
        }
        for (const nd of nodeSDFs) if (nd(x, y, z) < 0) hu = 48 + (hash3(k, j, i) - 0.5) * 6;
        if (facialL(x, y, z) < 0) structs[p] = 10;
        if (facialR(x, y, z) < 0) structs[p] = 11;
        if (brain(x, y, z) < 0) hu = 33;

        // Órbitas: gordura orbitária + globo
        const inOrbit = orbitL(x, y, z) < 0 || orbitR(x, y, z) < 0;
        if (inOrbit) hu = -80;
        if (globeL(x, y, z) < 0 || globeR(x, y, z) < 0) hu = 12;

        // Osso
        const dSkull = Math.max(skullOuter(x, y, z), -skullInner(x, y, z));
        if (dSkull < 0 && z > 2 && !inOrbit) hu = Math.abs(dSkull) > 2 ? 650 : 1250;
        if (zygL(x, y, z) < 0 || zygR(x, y, z) < 0 || nasalBone(x, y, z) < 0) hu = 1100;
        if (maxilla(x, y, z) < 0 && !inOrbit) {
          const dm = maxilla(x, y, z);
          hu = dm > -3 ? 1150 : 450;
        }
        const dMand = Math.min(mandBody(x, y, z), ramusL(x, y, z), ramusR(x, y, z), condL(x, y, z), condR(x, y, z));
        if (dMand < 0) {
          hu = mandMarrow(x, y, z) < 0 ? 380 : 1300;
          structs[p] = 16;
        }
        if (hyoid(x, y, z) < 0) {
          hu = 900;
          structs[p] = 14;
        }
        if (minOf(teeth, x, y, z) < 0) hu = 2200;
        if (minOf(vertebrae, x, y, z) < 0) hu = 700;
        if (canal(x, y, z) < 0) hu = 15;

        // Ar
        if (
          maxSinusL(x, y, z) < 0 || maxSinusR(x, y, z) < 0 || frontalSinus(x, y, z) < 0 ||
          nasalCav(x, y, z) < 0 || airway(x, y, z) < 0 || oral(x, y, z) < 0 || esoLumen(x, y, z) < 0
        ) hu = -990;
        if (tumorSDF(x, y, z) < 0) {
          hu = 62;
          structs[p] = 18;
        }

        data[p] = hu + noise;
      }
    }
  }

  return {
    volume: {
      dims: [nx, ny, nz],
      spacing: [spacing, spacing, spacing],
      origin: [xmin, ymin, zmin],
      data,
      modality: 'CT',
      description: 'Fantoma sintético de cabeça e pescoço (demonstração)',
    },
    structs,
  };
}
