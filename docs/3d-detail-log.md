# Registo: detalhe da reconstrução 3D

Melhorias iterativas das malhas geradas a partir da TAC. Cada iteração: medir → uma melhoria → testes → registo.

## Métricas usadas

- **Fantomas com volume parcial** (`tests/meshRefine.test.ts`): esfera (erro de superfície), placa de 2 mm e
  bastão de Ø 2,4 mm com voxel de 1,5 mm (espessura/raio recuperados), parede de ressecção (não pode ser puxada).
- **TAC reais** (`SURGIPLAN_HN_DICOM=… npx vitest run tests/calibration-real.test.ts -t sub-voxel`): mediana de
  |HU no vértice − limiar| (0 = vértice exatamente na fronteira), fração de vértices ajustados, tempo.

## Iteração 1 — desfoque restrito + projeção sub-voxel (2026-12-21)

Estado anterior: máscara binária → desfoque gaussiano (σ = «Suavização malha») → isosuperfície. O desfoque apagava
ossos finos (bastão de Ø 2,4 mm desaparecia) e engrossava lâminas (placa de 2 mm → 2,73 mm); vértices a ~½ voxel
da fronteira real.

Feito:
1. **Desfoque restrito** (`meshLabel`, ligado por omissão): voxels marcados ficam ≥ 0,52 e não marcados ≤ 0,48 no
   campo desfocado → a superfície fica a < ½ voxel da máscara; estruturas finas não desaparecem.
2. **Projeção na fronteira de intensidade** (`src/core/meshRefine.ts`, opção «Detalhe sub-voxel», só TAC): cada
   vértice do osso e da superfície do corpo desloca-se ao longo da normal (≤ 1,5 voxel) até ao cruzamento do limiar
   da segmentação na TAC (trilinear), com o deslocamento suavizado no anel de vizinhos. Sem cruzamento (paredes de
   ressecções simuladas) o vértice fica.

Resultados:

| Caso | Antes | Depois |
|---|---|---|
| Placa 2 mm (voxel 1,5 mm) | 2,73 mm | 1,95 mm |
| Bastão Ø 2,4 mm | desaparecia | raio 1,02 mm (real 1,2) |
| Esfera R 9,3 mm, erro médio | 0,05 mm | 0,06 mm (sem perda) |
| TAC 1, osso: mediana |HU−limiar| | 55 | 14 (167 ms, 235 k vértices) |
| TAC 1, corpo | 60 | 10 (256 ms) |
| TAC 2, osso | 35 | 8 (208 ms) |
| TAC 2, corpo | 27 | 6 (294 ms) |

Próximo passo (iteração 2): passar a projeção para o processo de malhas (hoje corre no processo principal,
0,2–0,3 s por malha) e aplicá-la também às estruturas com contraste (vasos) com limiar próprio; depois considerar
malha a meia resolução de voxel nas zonas finas (órbita, septo) e suavização que preserva arestas (cortes ósseos).
