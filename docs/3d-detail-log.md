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

## Iteração 2 — sub-voxel no processo de malhas + vasos com limiar próprio (2026-12-21)

Estado anterior: a projeção corria no processo principal (0,2–0,3 s por malha, a interface parava) e só no osso e
no corpo; os vasos segmentados pela IA ficavam com a fronteira da segmentação (tipicamente 1 voxel larga).

Feito:
1. As intensidades da TAC vão **uma vez por volume** para o processo de malhas (guardadas lá); a projeção corre
   depois de gerar as malhas, também no caminho multi-núcleo. Se o processo não as tiver (reiniciado), a app ajusta
   no processo principal e reenvia-as no pedido seguinte.
2. **Vasos** (artérias, veias, carótidas, jugulares, aorta, subclávias, vertebrais): limiar próprio = ponto médio
   entre a média dentro do vaso (sem a orla) e numa casca de 1–2 voxels à volta (`contrastIso`); só com contraste
   ≥ 100 HU — sem contraste fica a fronteira da segmentação.
3. Painel de desempenho mostra, por malha, vértices ajustados, desvio médio e limiar usado.

Resultados:

| Caso | Antes | Depois |
|---|---|---|
| Vaso Ø 6 mm a 350 HU, segmentação 1 voxel larga | raio 3,98 mm | 3,06 mm (real 3,0); limiar automático 176 HU |
| Fantoma da app (browser) | — | osso 99 % dos vértices (0,38 mm), corpo 93 % (0,13 mm), carótidas/jugulares 94–95 % (limiar 55–74 HU) |
| Processo principal durante as malhas | +0,2–0,3 s por malha | 0 (tudo no processo de malhas) |

Próximo passo (iteração 3): suavização que preserva arestas nos cortes ósseos (osteotomias planeadas ficam
arredondadas pelo desfoque) — detetar as faces de corte das edições e não as desfocar; depois resolução de malha
a meio voxel em zonas finas.
