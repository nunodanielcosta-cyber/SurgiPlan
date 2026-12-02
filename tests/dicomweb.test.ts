import { describe, expect, it } from 'vitest';
import * as dp from 'dicom-parser';
import { buildMultipart, parseMultipart, retrieveSeries, searchSeries, searchStudies, storeInstances } from '../src/core/dicomweb';
import { buildRTSTRUCT, writeDicomFile, newUID, type Item } from '../src/core/dicomExport';
import type { Volume } from '../src/core/volume';

const dicomParser: typeof dp = ((dp as any).default ?? dp) as typeof dp;

/** PACS falso em memória que fala DICOMweb. */
function fakePacs(opts: { multipartSeries: boolean }) {
  const store: Uint8Array[] = [];
  const studyUID = '1.2.826.1', seriesUID = '1.2.826.1.1';
  for (let i = 0; i < 3; i++) {
    const sop = `1.2.826.1.1.${i + 1}`;
    const ds: Item = [
      [0x00080016, 'UI', '1.2.840.10008.5.1.4.1.1.2'], [0x00080018, 'UI', sop], [0x0020000d, 'UI', studyUID], [0x0020000e, 'UI', seriesUID],
      [0x00100020, 'LO', 'P1'], [0x00080060, 'CS', 'CT'],
    ];
    store.push(writeDicomFile('1.2.840.10008.5.1.4.1.1.2', sop, ds));
  }
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const u = new URL(url);
    const auth = (init?.headers as Record<string, string>)?.Authorization;
    if (auth !== 'Bearer segredo') return new Response('', { status: 401, statusText: 'Unauthorized' });
    if (u.pathname.endsWith('/studies') && (!init?.method || init.method === 'GET')) {
      expect(u.searchParams.get('PatientID')).toBe('P1');
      return Response.json([{ '0020000D': { vr: 'UI', Value: [studyUID] }, '00100010': { vr: 'PN', Value: [{ Alphabetic: 'Silva^Ana' }] }, '00100020': { vr: 'LO', Value: ['P1'] }, '00080020': { vr: 'DA', Value: ['20260301'] }, '00080061': { vr: 'CS', Value: ['CT', 'SEG'] } }]);
    }
    if (u.pathname.endsWith(`/studies/${studyUID}/series`)) {
      return Response.json([{ '0020000E': { vr: 'UI', Value: [seriesUID] }, '00080060': { vr: 'CS', Value: ['CT'] }, '00201209': { vr: 'IS', Value: [3] } }]);
    }
    if (u.pathname.endsWith(`/series/${seriesUID}`)) {
      if (!opts.multipartSeries) return new Response('', { status: 406, statusText: 'Not Acceptable' });
      const { body, contentType } = buildMultipart(store.slice(0, 3));
      return new Response(body, { headers: { 'Content-Type': contentType } });
    }
    if (u.pathname.endsWith(`/series/${seriesUID}/instances`)) {
      return Response.json(store.slice(0, 3).map((_, i) => ({ '00080018': { vr: 'UI', Value: [`1.2.826.1.1.${i + 1}`] } })));
    }
    const mi = /\/instances\/([\d.]+)$/.exec(u.pathname);
    if (mi) {
      const { body, contentType } = buildMultipart([store[Number(mi[1].split('.').pop()) - 1]]);
      return new Response(body, { headers: { 'Content-Type': contentType } });
    }
    if (init?.method === 'POST') {
      const ct = (init.headers as Record<string, string>)['Content-Type'];
      const parts = parseMultipart(init.body as Uint8Array, ct);
      store.push(...parts);
      return Response.json({ '00081199': { vr: 'SQ', Value: parts.map(() => ({})) } });
    }
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;
  return { store, calls, fetchFn, studyUID, seriesUID };
}

describe('DICOMweb', () => {
  it('multipart: ida e volta', () => {
    const a = new Uint8Array([1, 2, 3, 13, 10]), b = new Uint8Array(1000).fill(7);
    const { body, contentType } = buildMultipart([a, b]);
    const parts = parseMultipart(body, contentType);
    expect(parts.length).toBe(2);
    expect([...parts[0]]).toEqual([...a]);
    expect(parts[1].length).toBe(1000);
  });

  for (const multipartSeries of [true, false]) {
    it(`QIDO + WADO (${multipartSeries ? 'série inteira' : 'instância a instância'}) + STOW`, async () => {
      const p = fakePacs({ multipartSeries });
      const c = { baseUrl: 'https://pacs.test/dicom-web/', auth: 'segredo', fetchFn: p.fetchFn };
      const st = await searchStudies(c, { patientID: 'P1' });
      expect(st).toEqual([{ studyUID: p.studyUID, patientName: 'Silva Ana', patientID: 'P1', date: '20260301', description: '', accession: '', modalities: 'CT\\SEG' }]);
      const se = await searchSeries(c, p.studyUID);
      expect(se[0].instances).toBe(3);
      const files = await retrieveSeries(c, p.studyUID, p.seriesUID);
      expect(files.length).toBe(3);
      const ds = dicomParser.parseDicom(new Uint8Array(files[2]));
      expect(ds.string('x00080018')).toBe('1.2.826.1.1.3');
      // STOW de um RTSTRUCT
      const dims: [number, number, number] = [8, 8, 4];
      const structs = new Uint8Array(256);
      structs[8 * 8 + 9] = 1;
      const rt = buildRTSTRUCT({ volume: { dims, spacing: [1, 1, 1], origin: [0, 0, 0], data: new Float32Array(256) } as unknown as Volume, structs, structures: [{ id: 1, name: 'X', color: '#ff0000' }], refs: null });
      const r = await storeInstances(c, [rt.bytes], p.studyUID);
      expect(r).toEqual({ stored: 1, failed: 0 });
      expect(p.store.length).toBe(4);
      expect(dicomParser.parseDicom(p.store[3]).string('x00080060')).toBe('RTSTRUCT');
      expect(newUID()).not.toBe(newUID());
    });
  }

  it('erros do PACS são explicados', async () => {
    const p = fakePacs({ multipartSeries: true });
    await expect(searchStudies({ baseUrl: 'https://pacs.test/dicom-web', auth: 'errado', fetchFn: p.fetchFn }, { patientID: 'P1' })).rejects.toThrow(/401/);
  });
});
