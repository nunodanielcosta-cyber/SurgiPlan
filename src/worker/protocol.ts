import type { SegParams } from '../core/segmentation';
import type { MeshData } from '../core/surfaceNets';
import type { Volume } from '../core/volume';
import type { SeriesRefs, SeriesSummary } from '../core/dicom';

type Grid = { dims: Volume['dims']; spacing: Volume['spacing']; origin: Volume['origin'] };

export type WorkerRequest =
  | { id: number; type: 'phantom'; spacing: number }
  | { id: number; type: 'dicom'; files: ArrayBuffer[]; maxVoxels: number; seriesUID?: string }
  | { id: number; type: 'segment'; volume: Volume; params: SegParams }
  | ({
      id: number;
      type: 'mesh';
      /** 'tissue': labels = volume de tecidos; 'struct': labels = volume de estruturas */
      kind: 'tissue' | 'struct';
      labels: Uint8Array;
      ids: number[];
      smoothing: number;
      /** para colorir a superfície corporal com as estruturas expostas */
      structs?: Uint8Array;
      visibleStructs?: number[];
      /** para estruturas: volume de tecidos (voxels removidos não contam) */
      tissue?: Uint8Array;
    } & Grid)
  | ({
      id: number;
      type: 'nifti';
      files: { name: string; data: ArrayBuffer }[];
      structs: Uint8Array;
      nextId: number;
      maxStructures: number;
    } & Grid)
  | ({ id: number; type: 'critdist'; structs: Uint8Array; critical: number[]; maxMm: number } & Grid)
  | {
      id: number;
      type: 'aiInput';
      /** caixa LPS da região a segmentar */
      lo: Volume['origin'];
      hi: Volume['origin'];
      spacingZYX: [number, number, number];
      normalization: import('../ai/manifest').ModelManifest['normalization'];
      /** volume de trabalho (usado quando não há cortes DICOM originais, ex.: fantoma) */
      fallback?: Volume;
    };

export type WorkerResponse =
  | { id: number; type: 'progress'; message: string }
  | { id: number; type: 'error'; message: string }
  | {
      id: number;
      type: 'volume';
      volume: Volume;
      series: SeriesSummary[];
      selected: string;
      warnings: string[];
      structs?: Uint8Array;
      refs?: SeriesRefs;
    }
  | { id: number; type: 'segmented'; labels: Uint8Array; depth: Uint16Array }
  | { id: number; type: 'meshes'; kind: 'tissue' | 'struct'; meshes: { id: number; mesh: MeshData; vertexLabels?: Uint8Array }[] }
  | { id: number; type: 'nifti'; structs: Uint8Array; added: { id: number; rawName: string; voxels: number }[]; skipped: string[] }
  | { id: number; type: 'critdist'; dist: Float32Array; nearest: Uint8Array }
  | { id: number; type: 'aiInput'; input: Float32Array; grid: import('../ai/preprocess').ModelGrid; fromOriginal: boolean };
