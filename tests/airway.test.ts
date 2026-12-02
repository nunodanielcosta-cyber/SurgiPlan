import { describe, expect, it } from 'vitest';
import { makePhantomWithStructures, PHANTOM_STRUCTURES } from '../src/core/phantom';
import { defaultSegParams, segment } from '../src/core/segmentation';
import { airwayFeatures, airwayReport } from '../src/core/airway';

describe('relatório de via aérea (fantoma)', () => {
  const { volume: vol, structs } = makePhantomWithStructures(1.2);
  const seg = segment(vol, defaultSegParams(vol));
  const names = new Map(PHANTOM_STRUCTURES.map((s, i) => [i + 1, s.name]));
  const r = airwayReport(vol, seg.labels, structs, names, 0);

  it('perfil de área e estenose no local do tumor', () => {
    expect(r.profile.length).toBeGreaterThan(50);
    // traqueia (raio 8 mm) ≈ 200 mm²
    expect(r.referenceAreaMm2!).toBeGreaterThan(150);
    expect(r.referenceAreaMm2!).toBeLessThan(260);
    // área mínima junto ao tumor (z ≈ −100) e com estenose relevante
    expect(Math.abs(r.minArea!.z + 100)).toBeLessThan(8);
    expect(r.minArea!.tumorAdjacent).toBe(true);
    expect(r.stenosisPct!).toBeGreaterThan(40);
    expect(r.tumorToAirwayMm![0].mm).toBeLessThan(2);
  });

  it('membrana cricotiroideia, subglote e traqueotomia', () => {
    expect(r.cricothyroid).toBeTruthy();
    expect(Math.abs(r.cricothyroid!.heightMm - 6)).toBeLessThan(2.5);
    expect(r.cricothyroid!.skinDepthMm).toBeGreaterThan(5);
    expect(r.subglottic!.transverseMm).toBeGreaterThan(12);
    expect(r.subglottic!.transverseMm).toBeLessThan(20);
    const t = r.tracheostomy!;
    expect(t.isthmusMm).toBeGreaterThan(3); // istmo da tiroide à frente da traqueia
    expect(t.bct!.high).toBe(true); // tronco braquiocefálico sobe até z −148
    expect(r.alerts.some((a) => a.includes('Tronco braquiocefálico alto'))).toBe(true);
  });

  it('distâncias hio- e tiromentonianas plausíveis', () => {
    expect(r.hyomentalMm!).toBeGreaterThan(25);
    expect(r.hyomentalMm!).toBeLessThan(70);
    expect(r.thyromentalMm!).toBeGreaterThan(r.hyomentalMm!);
    const f = airwayFeatures(r);
    expect(Object.values(f).filter((v) => v !== null).length).toBeGreaterThan(10);
  });
});
