#!/usr/bin/env bash
# Descarrega os pesos abertos do TotalSegmentator para cabeça e pescoço e exporta-os para ONNX
# (pesos em float16) com os nomes que o SurgiPlan espera. Depois, carregue os .onnx na aplicação
# ("Estruturas → Segmentação automática (IA) → Carregar modelos…") ou copie-os para public/models/.
#
# Requisitos: pip install TotalSegmentator onnx onnxruntime   (≈ 3 GB de downloads, ~15 min de CPU)
# Uso:        bash tools/export_all_models.sh [pasta_de_saída]
set -euo pipefail
OUT="${1:-models}"
WORK="${WORK:-.surgiplan-weights}"
HERE="$(cd "$(dirname "$0")" && pwd)"
BASE="https://github.com/wasserth/TotalSegmentator/releases/download"
mkdir -p "$OUT" "$WORK"

MODELS=(
  "craniofacial_structures v2.5.0-weights Dataset115_mandible"
  "head_glands_cavities v2.3.0-weights Dataset775_head_glands_cavities_492subj"
  "headneck_bones_vessels v2.3.0-weights Dataset776_headneck_bones_vessels_492subj"
  "head_muscles v2.3.0-weights Dataset777_head_muscles_492subj"
  "headneck_muscles_1 v2.3.0-weights Dataset778_headneck_muscles_part1_492subj"
  "headneck_muscles_2 v2.3.0-weights Dataset779_headneck_muscles_part2_492subj"
  "total_organs v2.0.0-weights Dataset291_TotalSegmentator_part1_organs_1559subj"
  "total_vertebrae v2.0.0-weights Dataset292_TotalSegmentator_part2_vertebrae_1532subj"
  "total_vessels v2.0.0-weights Dataset293_TotalSegmentator_part3_cardiac_1559subj"
  "total_bones_cord v2.0.0-weights Dataset294_TotalSegmentator_part4_muscles_1559subj"
  "teeth v2.5.0-weights Dataset113_ToothFairy3"
)

for spec in "${MODELS[@]}"; do
  read -r id ver folder <<<"$spec"
  if [ -f "$OUT/$id.onnx" ]; then echo "✓ $id (já existe)"; continue; fi
  if [ ! -d "$WORK/$folder" ]; then
    echo "↓ $folder"
    curl -fSL -o "$WORK/$folder.zip" "$BASE/$ver/$folder.zip"
    (cd "$WORK" && unzip -q -o "$folder.zip" && rm "$folder.zip")
  fi
  dir="$(ls -d "$WORK/$folder"/*/ | head -1)"
  echo "→ $id"
  python "$HERE/export_nnunet_onnx.py" "$dir" "$OUT/$id.onnx" --id "$id" --fp16-weights
done
echo "Modelos em $OUT/"
