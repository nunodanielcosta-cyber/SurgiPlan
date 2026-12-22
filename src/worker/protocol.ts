import type { SegParams } from '../core/segmentation';
import type { MeshData } from '../core/surfaceNets';
import type { Volume } from '../core/volume';
import type { SeriesRefs, SeriesSummary } from '../core/dicom';

type Grid = { dims: Volume['dims']; spacing: Volume['spacing']; origin: Volume['origin'] };

export type WorkerRequest =
  | { id: number; type: 'config'; threads: number }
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
      /**
       * detalhe sub-voxel: limiar por id (tecidos) e ids com limiar automático por contraste (vasos).
       * As intensidades vão só uma vez por volume (key); o processo guarda-as.
       */
      refine?: { key: number; hu?: Float32Array; iso?: Record<number, number>; auto?: number[] };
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
    }
  /** série secundária (RM/PET/TAC) e RTDOSE; ficam guardados no worker */
  | { id: number; type: 'secondary'; files: ArrayBuffer[]; maxVoxels: number; seriesUID?: string; excludeSeries?: string; slot?: 'postop' }
  /** TAC/angio-TC da perna: lê e analisa o perónio (não fica guardada) */
  | { id: number; type: 'leg'; files: ArrayBuffer[]; side?: import('../core/fibulaCT').LegSide; excludeSeries?: string }
  | { id: number; type: 'register'; primary: Volume; init: import('../core/fusion').RigidParams; autoInit?: boolean; slot?: 'postop' }
  | ({ id: number; type: 'resample'; params: import('../core/fusion').RigidParams; center: Volume['origin']; slot?: 'postop'; deformable?: boolean } & Grid)
  /** registo deformável da 2.ª série (depois do rígido); o campo fica guardado no worker */
  | { id: number; type: 'deform'; primary: Volume; params: import('../core/fusion').RigidParams; center: Volume['origin'] }
  | ({ id: number; type: 'doseGrid'; index: number; params?: import('../core/fusion').RigidParams; center?: Volume['origin'] } & Grid);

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
  | { id: number; type: 'config'; threads: number; shared: boolean }
  | { id: number; type: 'segmented'; labels: Uint8Array; depth: Uint16Array }
  | { id: number; type: 'meshes'; kind: 'tissue' | 'struct'; meshes: { id: number; mesh: MeshData; vertexLabels?: Uint8Array; subvox?: { iso: number; native?: boolean; added?: number; reused?: number; moved: number; total: number; meanShiftMm: number } }[]; refined?: boolean }
  | { id: number; type: 'nifti'; structs: Uint8Array; added: { id: number; rawName: string; voxels: number }[]; skipped: string[] }
  | { id: number; type: 'critdist'; dist: Float32Array; nearest: Uint8Array }
  | {
      id: number;
      type: 'secondary';
      series: SeriesSummary[];
      selected: string;
      info: { modality: string; description: string; frameOfReferenceUID: string; dims: Volume['dims']; spacing: Volume['spacing']; suv: boolean; suvNote: string } | null;
      doses: { index: number; description: string; frameOfReferenceUID: string; maxDose: number; units: string; type: string; summation: string; dims: [number, number, number] }[];
      warnings: string[];
    }
  | { id: number; type: 'leg'; result: import('../core/fibulaCT').LegFibulaResult; description: string }
  | { id: number; type: 'deformed'; simBefore: number; simAfter: number; maxDispMm: number; meanDispMm: number }
  | { id: number; type: 'registered'; params: import('../core/fusion').RigidParams; nmi: number; nmiStart: number }
  | { id: number; type: 'resampled'; data: Float32Array; lo: number; hi: number; max: number }
  | { id: number; type: 'aiInput'; input: Float32Array; grid: import('../ai/preprocess').ModelGrid; fromOriginal: boolean };
