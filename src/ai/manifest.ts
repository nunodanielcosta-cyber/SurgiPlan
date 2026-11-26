import { GENERATED_MODELS } from './builtinModels';
/**
 * Descrição de um modelo de segmentação (exportado do nnU-Net v2 / TotalSegmentator para ONNX).
 * Convenções nnU-Net: imagem reorientada para RAS canónico e transposta para (z, y, x).
 */
export interface ModelManifest {
  id: string;
  name: string;
  description: string;
  /** ficheiro ONNX (relativo ao manifesto, URL ou nome do ficheiro escolhido pelo utilizador) */
  onnx: string;
  inputName: string;
  outputName: string;
  /** espaçamento alvo (mm) na ordem (z, y, x) */
  spacing: [number, number, number];
  /** tamanho do patch (z, y, x) */
  patchSize: [number, number, number];
  /** fração do patch entre janelas consecutivas (nnU-Net: 0,5) */
  stepFraction: number;
  /** eixos (0 = z, 1 = y, 2 = x) espelhados na inferência (TTA), como no treino do nnU-Net */
  mirrorAxes?: number[];
  /** classes a manter (por omissão todas) */
  keepClasses?: number[];
  /** renomeia/agrupa classes: classes com o mesmo nome de saída formam uma só estrutura */
  rename?: Record<number, string>;
  /** região anatómica para que o modelo foi treinado (informativo) */
  region?: 'cabeça' | 'pescoço' | 'cabeça e pescoço';
  normalization:
    | { type: 'ct'; clip: [number, number]; mean: number; std: number }
    | { type: 'zscore' };
  /** valor da etiqueta → nome (convenção TotalSegmentator) */
  classes: Record<number, string>;
  modality: 'CT' | 'MR';
  license: string;
  source: string;
}

/** Modelos de cabeça e pescoço suportados (ficheiros ONNX gerados com tools/export_all_models.sh). */
export const BUILTIN_MODELS: ModelManifest[] = GENERATED_MODELS;

/** Conjuntos de modelos pré-definidos. */
export const MODEL_PRESETS: { name: string; ids: string[] }[] = [
  { name: 'Essencial: mandíbula, ossos e vasos', ids: ['craniofacial_structures', 'headneck_bones_vessels'] },
  {
    name: 'Marcos para níveis ganglionares',
    ids: ['headneck_bones_vessels', 'head_glands_cavities', 'head_muscles', 'headneck_muscles_1', 'headneck_muscles_2', 'total_organs', 'total_vessels', 'total_bones_cord'],
  },
  { name: 'Mandíbula e dentes', ids: ['craniofacial_structures', 'teeth'] },
  {
    name: 'Cabeça e pescoço completo',
    ids: [
      'craniofacial_structures', 'headneck_bones_vessels', 'head_glands_cavities', 'head_muscles', 'headneck_muscles_1',
      'headneck_muscles_2', 'total_organs', 'total_vertebrae', 'total_vessels', 'total_bones_cord', 'teeth',
    ],
  },
];
