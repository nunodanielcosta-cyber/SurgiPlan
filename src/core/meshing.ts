import { surfaceNets, taubinSmooth, type MeshData } from './surfaceNets';
import { LABEL_BONE, LABEL_FAT, LABEL_RECON, LABEL_SKIN, LABEL_SOFT } from './labels';
import { gaussianBlur3D, labelBBox, type Dims, type Vec3 } from './volume';
import { STRUCT_CODE_OFFSET } from './structures';

/**
 * Gera a malha de um tecido: máscara binária → desfoque gaussiano → isosuperfície 0.5.
 * Só processa a caixa envolvente da label (com margem), por eficiência.
 */
export function meshLabel(
  labels: Uint8Array,
  dims: Dims,
  spacing: Vec3,
  origin: Vec3,
  ids: number[],
  smoothing: number,
  /** se dado, só conta voxels onde mask != 0 (ex.: estruturas sem a parte ressecada) */
  mask?: Uint8Array,
  /** desfoque restrito à máscara (preserva estruturas finas); por omissão ligado */
  constrained = true,
): MeshData {
  // caixa envolvente combinada
  let bb: { min: Vec3; max: Vec3 } | null = null;
  for (const id of ids) {
    const b = labelBBox(labels, dims, id);
    if (!b) continue;
    if (!bb) bb = { min: [...b.min] as Vec3, max: [...b.max] as Vec3 };
    else
      for (let a = 0; a < 3; a++) {
        bb.min[a] = Math.min(bb.min[a], b.min[a]);
        bb.max[a] = Math.max(bb.max[a], b.max[a]);
      }
  }
  if (!bb) return { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) };

  const pad = Math.ceil(smoothing * 2.5) + 2;
  const [nx, ny] = dims;
  const sx = bb.min[0] - pad, sy = bb.min[1] - pad, sz = bb.min[2] - pad;
  const sub: Dims = [bb.max[0] - bb.min[0] + 1 + 2 * pad, bb.max[1] - bb.min[1] + 1 + 2 * pad, bb.max[2] - bb.min[2] + 1 + 2 * pad];
  const field = new Float32Array(sub[0] * sub[1] * sub[2]);
  const idSet = new Uint8Array(256);
  for (const id of ids) idSet[id] = 1;
  let q = 0;
  for (let k = 0; k < sub[2]; k++) {
    const gk = sz + k;
    for (let j = 0; j < sub[1]; j++) {
      const gj = sy + j;
      for (let i = 0; i < sub[0]; i++, q++) {
        const gi = sx + i;
        if (gi < 0 || gj < 0 || gk < 0 || gi >= nx || gj >= ny || gk >= dims[2]) continue;
        const gidx = gi + nx * (gj + ny * gk);
        if (idSet[labels[gidx]] && (!mask || mask[gidx])) field[q] = 1;
      }
    }
  }
  const f = smoothing > 0 ? gaussianBlur3D(field, sub, smoothing) : field;
  if (smoothing > 0 && constrained) {
    // desfoque restrito: cada voxel marcado fica dentro (≥ 0,52) e cada voxel não marcado fica fora (≤ 0,48).
    // A superfície continua suave (posição interpolada pelo campo desfocado) mas fica a menos de meio voxel da
    // máscara: ossos finos (pavimento da órbita, septo, estiloide, lâminas) já não desaparecem nem engrossam.
    for (let q2 = 0; q2 < f.length; q2++) {
      if (field[q2]) {
        if (f[q2] < 0.52) f[q2] = 0.52;
      } else if (f[q2] > 0.48) f[q2] = 0.48;
    }
  }
  const o: Vec3 = [origin[0] + sx * spacing[0], origin[1] + sy * spacing[1], origin[2] + sz * spacing[2]];
  return taubinSmooth(surfaceNets(f, sub, 0.5, o, spacing), smoothing > 0 ? 6 : 0);
}

/** Tecidos que formam o "corpo" sólido (superfície cutânea e paredes das feridas). */
export const BODY_LABELS = [LABEL_SKIN, LABEL_FAT, LABEL_SOFT, LABEL_BONE, LABEL_RECON];

/**
 * Superfície corporal contínua, com o tecido de cada vértice amostrado logo abaixo da superfície:
 * na pele intacta dá "pele"; nas paredes de incisões/ressecções dá gordura, músculo, osso…
 */
export function meshBody(
  labels: Uint8Array,
  dims: Dims,
  spacing: Vec3,
  origin: Vec3,
  smoothing: number,
  /** estruturas visíveis: um voxel exposto de uma estrutura pinta o vértice com a cor dela */
  structs?: Uint8Array,
  visibleStructs?: Set<number>,
): { mesh: MeshData; vertexLabels: Uint8Array } {
  const mesh = meshLabel(labels, dims, spacing, origin, BODY_LABELS, smoothing);
  const nv = mesh.positions.length / 3;
  const vl = new Uint8Array(nv);
  const isBody = new Uint8Array(256);
  for (const id of BODY_LABELS) isBody[id] = 1;
  const [nx, ny, nz] = dims;
  const h = Math.min(spacing[0], spacing[1], spacing[2]);
  for (let v = 0; v < nv; v++) {
    const px = mesh.positions[v * 3], py = mesh.positions[v * 3 + 1], pz = mesh.positions[v * 3 + 2];
    const qx = mesh.normals[v * 3], qy = mesh.normals[v * 3 + 1], qz = mesh.normals[v * 3 + 2];
    let found = LABEL_SKIN;
    for (const t of [0.6, 1.1, 1.7, 2.5, 3.5]) {
      const i = Math.round((px - qx * t * h - origin[0]) / spacing[0]);
      const j = Math.round((py - qy * t * h - origin[1]) / spacing[1]);
      const k = Math.round((pz - qz * t * h - origin[2]) / spacing[2]);
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) continue;
      const idx = i + nx * (j + ny * k);
      const l = labels[idx];
      if (isBody[l]) {
        const sid = structs ? structs[idx] : 0;
        // a pele intacta nunca é pintada com a cor de uma estrutura
        found = sid && l !== LABEL_SKIN && visibleStructs?.has(sid) ? STRUCT_CODE_OFFSET + sid : l;
        break;
      }
    }
    vl[v] = found;
  }
  return { mesh, vertexLabels: vl };
}
