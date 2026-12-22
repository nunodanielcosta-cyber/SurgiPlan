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

## Iteração 3 — projeção contra os cortes DICOM originais (2026-12-22)

Medição que motivou: com a qualidade «Normal»/«Rápida», uma TAC grande é reduzida (ex.: cortes de 0,6 mm no plano
→ grelha de 1,6–1,8 mm). A projeção da iteração 1 encostava os vértices à fronteira **da grelha reduzida**, mas
medida na resolução nativa ainda ficavam longe (|HU − limiar| 38–75).

Feito: o processo de malhas guarda os cortes originais; quando a grelha de trabalho é > 1,25× mais grosseira do que
os cortes, a procura ao longo da normal amostra os **cortes originais** (bilinear no corte, linear entre cortes; passo
¼ do pixel nativo, mín. 0,15 mm). O painel de desempenho indica «cortes originais».

Resultados (2 TAC reais reduzidas a 6 M voxels; mediana |HU − limiar| medida nos cortes originais):

| TAC (nativo → grelha) | Malha | Projeção na grelha | Projeção nos cortes originais | Tempo |
|---|---|---|---|---|
| 1 (0,64×2,0 → 1,83 mm), osso | 117 | 62 | **37** | 0,3 s |
| 1, corpo | 171 | 75 | **28** | 0,6 s |
| 2 (0,55×3,0 → 1,63 mm), osso | 82 | 38 | **19** | 0,4 s |
| 2, corpo | 150 | 62 | **40** | 0,7 s |

Próximo passo (iteração 4): a malha continua com a densidade de vértices da grelha reduzida (1 vértice por voxel
de 1,6–1,8 mm): subdividir as faces do osso onde a curvatura medida nos cortes originais é alta (órbita, dentes,
processos) e projetar os novos vértices — mais detalhe sem refazer a grelha toda.

## Iteração 4 — subdivisão adaptativa nas zonas curvas (2026-12-22)

Medição que motivou: depois da iteração 3 os vértices estão na fronteira, mas entre eles as faces são planas
(1 vértice por voxel da grelha de trabalho, 1,6–1,8 mm): nas zonas curvas o centro das faces fica fora da superfície.

Feito (`subdivideCurved`): divide ao meio as arestas cujas normais dos extremos fazem ≥ 25° (2.º nível: ≥ 15°) e com
≥ 0,6 voxel, triangulando cada face com 1, 2 ou 3 arestas divididas (malha continua fechada); os vértices novos são
projetados como os outros (nos cortes originais quando existem). Limite de +25 % de vértices por nível. Osso e vasos;
o corpo fica de fora (cores por vértice).

Resultados:

| Caso | Antes | Depois |
|---|---|---|
| Esfera R 2,8 mm (voxel 1,5 mm): excesso do erro de faceta sobre o dos vértices | 0,114 mm | 0,037 mm |
| Face plana | — | sem vértices novos |
| TAC 1, osso: |HU−limiar| nos centros das faces, mediana / p90 | 41 / 152 | 37 / 140 (+56 % vértices, 1,5 s) |
| TAC 2, osso | 21 / 78 | 16 / 65 (+56 % vértices, 1,9 s) |

Custo: 1,5–1,9 s no processo de malhas por cada nova malha do osso (não bloqueia a interface, mas atrasa a
atualização 3D depois de uma osteotomia).

Próximo passo (iteração 5): reduzir esse atraso — nas edições, gerar e refinar só a região alterada do osso e
reaproveitar o resto da malha anterior (hoje a malha do osso é refeita inteira a cada corte).

## Iteração 5 — procura grosso→fino na projeção (2026-12-22)

Medição (TAC 1, osso): malha 0,64 s; projeção + 2 níveis de subdivisão 1,57 s, dos quais 1,2 s a amostrar os cortes
originais ao longo da normal (~34 amostras por vértice, cada uma bilinear em 2 cortes).

Feito: quando há cortes originais, o cruzamento é primeiro procurado na grelha de trabalho (barata) e só depois
afinado nos cortes originais numa janela de ±½ voxel à volta; se a grelha não encontrar cruzamento (estrutura fina
que só existe na resolução nativa), faz a procura completa nos cortes originais.

Experimentado e rejeitado: fixar os vértices já projetados e só projetar os novos depois da subdivisão — mais
rápido (0,6 s), mas perde o ganho da subdivisão (p90 151 → 151), porque os vértices antigos também beneficiam
das normais novas.

Resultados (a fidelidade não muda):

| TAC | Projeção do osso | Subdivisão + projeção | p90 nos centros das faces |
|---|---|---|---|
| 1 | 0,30 → 0,22 s | 1,5 → 1,0 s | 140 (igual) |
| 2 | 0,39 → 0,24 s | 1,9 → 1,2 s | 64 (igual) |

Próximo passo (iteração 6): a subdivisão em si custa ~0,4 s (Map com chaves numéricas grandes, arrays JS);
reescrever com tabela de arestas em arrays tipados; depois, refazer só a região editada do osso nas osteotomias.

## Iteração 6 — subdivisão com tabelas tipadas (2026-12-22)

Medição (TAC 1, osso, após aquecimento): os 2 níveis de subdivisão custavam ~0,37 s (Map com chaves numéricas
grandes e arrays JS que crescem).

Feito: tabela de arestas em CSR (índice menor → vizinhos maiores) e vértices/faces escritos diretamente em arrays
tipados pré-dimensionados. Resultado idêntico (mesmas arestas, mesma ordem por ângulo, mesma triangulação).

Experimentado e rejeitado: janela de procura ±0,75 voxel nas projeções após a subdivisão (−0,15 s), mas o p90 nos
centros das faces piorou (140 → 155): alguns vértices precisam da janela completa.

| TAC 1, osso | Antes | Depois |
|---|---|---|
| 2 níveis de subdivisão | 0,37 s | 0,23 s |
| Subdivisão + projeções (total) | 1,02 s | 0,95 s |
| Fidelidade (mediana / p90 nos centros das faces) | 37 / 140 | 37 / 140 |

Próximo passo (iteração 7): o tempo restante está nas projeções (3 × ~0,3 s), por isso o ganho seguinte é não as
repetir: numa osteotomia/edição, refazer e projetar só a região alterada do osso e coser com a malha anterior.

## Iteração 7 — memória da procura sub-voxel nas edições (2026-12-22)

Medição: numa osteotomia, a malha do osso era refeita do zero: malha base ~0,65 s + 3 projeções e 2 subdivisões
~1,25 s (TAC 1), embora a edição só mude alguns centímetros cúbicos.

Feito (`RefineCache`): o processo de malhas guarda, por malha e nível de subdivisão, o cruzamento encontrado para
cada vértice, indexado pela posição e normal **exatas** (bits) antes da projeção. Longe da edição, a malha base sai
bit a bit igual (desfoque e Taubin são locais), por isso esses vértices reaproveitam o resultado sem voltar a amostrar
a imagem; perto do corte as posições mudam e há procura normal. Tabela de endereçamento aberto com comparação das 6
coordenadas (um primeiro ensaio com `Map` e hash de 52 bits tinha colisões). A memória é invalidada ao mudar de
imagem, de limiar ou de grelha.

Resultados:

| Caso | Antes | Depois |
|---|---|---|
| Fantoma, canto removido | — | resultado igual ao sem memória (< 1e-5 mm) |
| TAC 1: osteotomia (cubo de 2 cm), osso refeito | ~1,9 s | 1,05 s; 99 % dos vértices reaproveitados |
| TAC 2: idem | ~2,1 s | 1,3 s |
| Browser (fantoma): refazer o osso com a mesma imagem | — | 100 % reaproveitado |

Próximo passo (iteração 8): o que resta é a malha base (desfoque + surface nets, ~0,65 s): limitar o desfoque e a
extração à caixa da edição (dilatada 3σ) e reaproveitar o resto do campo; depois, voltar ao detalhe — arestas vivas
nas faces de corte das osteotomias.

## Iteração 8 — desfoque mais rápido na malha base (2026-12-22)

Medição (TAC 1, osso, volume 206×142×206): `meshLabel` 0,66 s = desfoque 0,40 s + surface nets 0,11–0,16 s +
Taubin 0,05 s. O desfoque convolvia todas as linhas, mas numa máscara binária a maioria é constante (tudo 0 ou 1).

Feito (`gaussianBlur3D`, usado por todas as malhas): linhas constantes copiadas sem convolução; no interior da linha
o núcleo é aplicado sem verificar limites (os bordos mantêm a replicação). Teste novo contra a convolução direta
(máscaras binárias e campo contínuo, σ 0,6–3): diferença < 1e-5.

| TAC | Desfoque | `meshLabel` (osso) | Osso refeito após osteotomia |
|---|---|---|---|
| 1 | 0,40 → 0,24 s | 0,66 → 0,52 s | 1,05 → 0,88 s |
| 2 | — | — | 1,31 → 1,07 s |

Próximo passo (iteração 9): voltar ao detalhe — nas faces de corte das osteotomias o desfoque arredonda a aresta
(o corte é plano e vivo); detetar os voxels removidos pela edição e não suavizar através deles (arestas vivas
nos guias de corte e nas ressecções).

## Iteração 9 — faces de corte vivas: medido e rejeitado (2026-12-22)

Hipótese: nas osteotomias simuladas a parede de corte (etiquetas removidas, imagem ainda com osso, logo sem
cruzamento na projeção) ficaria em escada e com a aresta arredondada pelo desfoque.

Medição (fantoma: bloco ósseo cortado por um plano oblíquo, voxel 1,25 mm) e ensaio de uma correção (plano local
por PCA dos vértices de parede, até 3 anéis, e projeção nesse plano):

| Suavização | Parede: distância ao plano (rms) | Aresta: erro ao sólido ideal (médio / p90) |
|---|---|---|
| 1,0 (por omissão) | 0,088 → 0,061 mm | 0,11 / 0,25 → 0,10 / 0,25 mm |
| 2,0 | 0,083 → 0,084 mm | 0,15 / 0,40 → 0,15 / 0,33 mm |
| 3,0 | 0,174 → 0,165 mm | 0,16 / 0,41 → 0,15 / 0,36 mm |

Conclusão: o desfoque restrito (iteração 1) já mantém a parede e a aresta a menos de ⅓ de voxel; a correção
ganharia ≤ 0,07 mm. Não foi incluída (código revertido).

Próximo passo (iteração 10): perceber os maus 10 % do osso nas TAC reais (p90 |HU − limiar| 64–140 nos centros
das faces): classificar onde estão (osso fino com as duas corticais a < 1,5 voxel, dentes/metal, cartilagem
calcificada) e atacar a maior fatia.

## Iteração 10 — suavizar só os deslocamentos discordantes (2026-12-22)

Medição: nas TAC reais, os piores 10 % das faces do osso (p90 |HU − limiar| 64–140) foram classificados pelo perfil
ao longo da normal: 69–81 % tinham um cruzamento perto e dentro da janela (osso fino 6–10 %, cruzamento fora da
janela 8–14 %, paredes 4–5 %, metal 0 %). Ou seja, a procura encontrava a fronteira, mas o vértice não ficava lá:
a média dos deslocamentos no anel 1 (contra ruído) puxava os vértices para fora da fronteira em zonas irregulares.

Feito: a média só substitui o deslocamento de um vértice quando ele discorda da média dos vizinhos por mais de
½ voxel (cruzamento espúrio); nos outros casos o vértice fica exatamente no cruzamento (`outlierVox`, por omissão 0,5).

| TAC | |HU − limiar| nos vértices (mediana) | Centros das faces (mediana / p90) | Rugosidade p90 |
|---|---|---|---|
| 1 | 37 → 0 | 37 / 140 → 24 / 125 | 0,664 → 0,630 mm |
| 2 | 19 → 0 | 16 / 64 → 11 / 50 | 0,394 → 0,388 mm |

(Também ensaiado: sem nenhuma suavização — fidelidade semelhante, mas rugosidade p90 +6–9 %; limiar de ¼ voxel —
pior nas duas.) Fantomas: sem regressões (esfera, placa, bastão, vaso, subdivisão).

Próximo passo (iteração 11): os cruzamentos fora da janela (8–14 % dos piores) — onde a segmentação está a > 1,5
voxels da fronteira real; alargar a janela só quando a procura falha, com verificação de que o cruzamento encontrado
pertence à mesma superfície (sentido do gradiente coerente com a normal).

## Iteração 11 — subdivisão adaptativa também na pele (2026-12-22)

Ponderado e adiado: alargar a janela de procura (±3 voxels) quando falha. Sem as etiquetas não se distingue
«segmentação curta» de «osso ressecado de propósito» (num corte estreito a parede saltaria para o outro lado), e
o ganho seria em ~1 % das faces.

Medição: a superfície do corpo (pele) ficava sem subdivisão por causa das cores por vértice; nos centros das faces
|HU − limiar| p90 255 (TAC 1) e 444 (TAC 2), mediana 13–29 — as zonas curvas (nariz, orelhas, lábios) ficavam
facetadas.

Feito: `subdivideCurved` propaga as etiquetas por vértice (o vértice novo herda a de um extremo da aresta); a pele
passa pelos mesmos 2 níveis de subdivisão e projeção que o osso, com a memória da iteração 7 (edições de retalhos
voltam a procurar só perto da zona alterada).

| TAC | Vértices da pele | Centros das faces (mediana / p90) | Custo (1.ª vez) |
|---|---|---|---|
| 1 | 200 k → 296 k | 13 / 255 → 12 / 138 | +1,4 s |
| 2 | 277 k → 424 k | 29 / 444 → 12 / 416 | +2,0 s |
| Fantoma da app | 179 k → 264 k | — | — |

Próximo passo (iteração 12): o p90 da pele na TAC 2 continua alto (416): ver se são a mesa/almofadas ou cavidades
aéreas (narinas, canal auditivo) onde o limiar −400 HU separa mal; possivelmente usar o limiar próprio da pele pelo
contraste local (como nos vasos) em vez do limiar global.

## Iteração 12 — a pele «má» eram as tampas do volume: métrica corrigida (2026-12-22)

Medição: os piores 10 % das faces da pele foram classificados. Na TAC 2, 54 % estavam nas tampas, onde o corpo é
cortado pelos limites da aquisição: início/fim dos cortes e, lateralmente, o campo de visão (ombros). Aí não há
pele, o centro da face está em tecido mole (≈ 0 HU, |HU − limiar| ≈ 400). Na TAC 1, 35 % estavam na região
posterior, junto ao apoio da cabeça.

Feito: o teste de calibração exclui as faces a < 3 voxels de qualquer limite da aquisição (caixa dos cortes e
círculo de reconstrução). A malha não muda.

| TAC | Pele, centros das faces (mediana / p90), sem tampas | Antes da subdivisão |
|---|---|---|
| 1 | 11 / 61 | 12 / 91 |
| 2 | 6 / 22 | 8 / 31 |

A pele real fica, portanto, a ~6–11 HU da fronteira na mediana (gradiente pele/ar ≈ 1000 HU/mm → centésimos de mm).

Próximo passo (iteração 13): o contacto com o apoio da cabeça (TAC 1, 35 % dos piores da pele): confirmar se a
segmentação do corpo inclui parte da almofada/mesa (HU > −400 encostado à pele) e, se sim, separar pelo perfil de
intensidade (espuma ≈ −900 a −600, plástico da mesa > 0, pele −100 a 50) antes de gerar a malha.

## Iteração 13 — o «contacto com o apoio da cabeça» também era corte do campo de visão (2026-12-22)

Medição: perfil de intensidade nas faces posteriores da pele com erro > 100 HU (2 036 na TAC 1, 9 120 na TAC 2):
> 99 % têm tecido por dentro e, a 1–3 mm por fora, o valor de preenchimento fora do círculo de reconstrução (−2048
na TAC 1, padding dos pixéis; −1024 na TAC 2). Não há almofada/mesa incluída na segmentação do corpo: é a nuca
cortada pelo campo de visão (outra «tampa»).

Feito: a exclusão das tampas no teste de calibração passa a reconhecer qualquer preenchimento ≤ −1024 (não só o do
amostrador). A malha não muda.

| TAC | Pele, centros das faces (mediana / p90), sem tampas |
|---|---|
| 1 | 10 / 41 (antes da subdivisão 11 / 49) |
| 2 | 6 / 22 (antes da subdivisão 8 / 31) |

Estado geral das malhas na resolução nativa (2 TAC reais): vértices de osso e pele na fronteira (mediana 0 HU);
centros das faces: osso 11–24 HU de mediana, pele 6–10 HU. Os erros restantes concentram-se em osso fino com as
duas corticais a < 3 voxels e em tampas (que não são anatomia).

Próximo passo (iteração 14): osso fino — medir a espessura das lâminas finas (pavimento da órbita, lâmina
papirácea, septo) na malha contra o perfil nativo e, se estiverem engrossadas, usar resolução de meio voxel na
extração só nessas zonas.
