import { describe, expect, it } from 'vitest';
import { adaptSegParams, greyToValue, naturalCompare, rgbaToGrey, stackToSlices, type GreyImage, type StackParams } from '../src/core/imageStack';
import { buildVolumeFromSlices } from '../src/core/dicom';
import { defaultSegParams } from '../src/core/segmentation';

const P: StackParams = { pixelMm: 1, sliceMm: 2, plane: 'axial', firstIsStart: true, modality: 'CT', wl: 40, ww: 400, invert: false };

function stack(n = 5, w = 20, h = 16): GreyImage[] {
  return Array.from({ length: n }, (_, k) => {
    const grey = new Uint8Array(w * h);
    // marcador na 1.ª imagem: canto superior esquerdo (direita do doente, anterior)
    if (k === 0) grey[0] = 255;
    return { name: `corte${k + 1}.jpg`, width: w, height: h, grey };
  });
}

describe('importação de imagens', () => {
  it('ordena nomes de forma natural', () => {
    expect(['corte10.jpg', 'corte2.jpg', 'corte1.jpg'].sort(naturalCompare)).toEqual(['corte1.jpg', 'corte2.jpg', 'corte10.jpg']);
  });

  it('converte cinzento em HU pela janela (e negativo)', () => {
    expect(greyToValue(0, P)).toBeCloseTo(-160);
    expect(greyToValue(255, P)).toBeCloseTo(240);
    expect(greyToValue(255, { ...P, invert: true })).toBeCloseTo(-160);
  });

  it('luminância e deteção de cor', () => {
    const r = rgbaToGrey(new Uint8Array([255, 255, 255, 255, 255, 0, 0, 255]));
    expect(r.grey[0]).toBe(255);
    expect(r.colourFraction).toBeCloseTo(0.5);
  });

  it('geometria axial: 1.ª imagem superior, colunas → esquerda, linhas → posterior', () => {
    const { slices } = stackToSlices(stack(), P);
    const v = buildVolumeFromSlices(slices, 1e7);
    expect(v.spacing[0]).toBeCloseTo(1);
    // extensão em z = (n − 1) × 2 mm
    expect((v.dims[2] - 1) * v.spacing[2]).toBeCloseTo(8, 0);
    // o marcador (1.ª imagem, píxel 0,0) fica no topo (z máximo), em x e y mínimos
    const [nx, ny, nz] = v.dims;
    let best = -1e9, at = [0, 0, 0];
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = v.data[i + nx * (j + ny * k)];
      if (x > best) { best = x; at = [i, j, k]; }
    }
    expect(at).toEqual([0, 0, nz - 1]);
  });

  it('rejeita parâmetros inválidos e ignora imagens de tamanho diferente', () => {
    expect(() => stackToSlices(stack(1), P)).toThrow();
    expect(() => stackToSlices(stack(), { ...P, pixelMm: 0 })).toThrow();
    const imgs = stack();
    imgs.push({ name: 'x.jpg', width: 10, height: 10, grey: new Uint8Array(100) });
    const r = stackToSlices(imgs, P);
    expect(r.slices.length).toBe(5);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it('adapta os limiares à janela de exportação', () => {
    const base = defaultSegParams({ modality: 'CT', data: new Float32Array(1) } as any);
    const soft = adaptSegParams(base, 40, 400).params;
    expect(soft.bodyThreshold).toBeGreaterThan(-160);
    expect(soft.boneThreshold).toBeLessThan(240);
    expect(soft.fatLow).toBeLessThan(soft.fatHigh);
    const bone = adaptSegParams(base, 500, 2000).params;
    expect(bone.boneThreshold).toBe(base.boneThreshold);
    expect(bone.bodyThreshold).toBeGreaterThan(-500);
  });
});
