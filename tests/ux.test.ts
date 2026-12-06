import { describe, expect, it } from 'vitest';
import { normalize, score, search } from '../src/core/search';
import { evaluateChecklist, progress, type PlanFacts } from '../src/core/checklist';

describe('pesquisa da paleta de comandos', () => {
  const items = [
    { label: 'Implantes dentários', context: 'Reconstrução' },
    { label: 'Colocar implante', context: 'Reconstrução › Implantes dentários' },
    { label: 'Planeamento de fíbula', context: 'Cirurgia' },
    { label: 'Panorâmica da mandíbula', context: 'Anatomia' },
    { label: 'Relatório', context: 'Barra superior' },
  ];
  it('ignora acentos e maiúsculas', () => {
    expect(normalize('Fíbula PANORÂMICA')).toBe('fibula panoramica');
    expect(search('fibula', items)[0].label).toBe('Planeamento de fíbula');
  });
  it('prefixos e várias palavras', () => {
    expect(search('impl', items).map((i) => i.label).sort()).toEqual(['Colocar implante', 'Implantes dentários']);
    expect(search('colocar impl', items)[0].label).toBe('Colocar implante');
    expect(search('implante xyz', items)).toEqual([]);
  });
  it('sinónimos clínicos', () => {
    expect(search('opg', items)[0].label).toBe('Panorâmica da mandíbula');
    expect(search('pdf', items)[0].label).toBe('Relatório');
  });
  it('rótulo vale mais do que o contexto', () => {
    expect(score('implante', items[1])).toBeGreaterThan(score('reconstrucao', items[1]));
  });
});

describe('lista de verificação', () => {
  const base: PlanFacts = {
    exam: 'dicom', segmented: true, steps: 3, criticalDefined: ['Nervo alveolar inf.'], criticalHit: [], tumor: false, marginMm: null,
    boneRemovedCm3: 0, reconstruction: [], implants: { total: 0, warn: 0 }, airwayAnalysed: false, savedToFile: true, reportOpened: true,
  };
  const get = (f: Partial<PlanFacts>, m: Record<string, boolean> = {}) => Object.fromEntries(evaluateChecklist({ ...base, ...f }, m).map((i) => [i.id, i.status]));
  it('itens só aplicáveis quando fazem sentido', () => {
    const s = get({});
    expect(s.margin).toBeUndefined();
    expect(s.recon).toBeUndefined();
    expect(s.implants).toBeUndefined();
    expect(s.airway).toBeUndefined();
    expect(s.spare).toBe('ok');
  });
  it('alertas clínicos', () => {
    expect(get({ exam: 'demo' }).exam).toBe('warn');
    expect(get({ criticalHit: [{ name: 'Nervo', cm3: 0.2 }] }).spare).toBe('warn');
    expect(get({ tumor: true, marginMm: 3 }).margin).toBe('warn');
    expect(get({ tumor: true, marginMm: 10 }).margin).toBe('ok');
    expect(get({ boneRemovedCm3: 12 }).recon).toBe('warn');
    expect(get({ boneRemovedCm3: 12, reconstruction: ['fíbula'] }).recon).toBe('ok');
    expect(get({ implants: { total: 2, warn: 1 } }).implants).toBe('warn');
    expect(get({ tumor: true }).airway).toBe('todo');
  });
  it('itens confirmados pela equipa e progresso', () => {
    const items = evaluateChecklist(base, { mdt: true, consent: true });
    const p = progress(items);
    expect(items.filter((i) => i.manual && i.status === 'ok').length).toBe(2);
    expect(p.total).toBe(items.length);
    expect(p.done).toBe(items.filter((i) => i.status === 'ok').length);
  });
});
