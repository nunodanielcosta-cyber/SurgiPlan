import { ENDO_REGIONS, type EndoMap } from '../core/larynxPlus';

/**
 * Esquema da laringe em vista de laringoscopia (anterior em cima; lado direito do doente à esquerda
 * do ecrã, como na laringoscopia direta). Cada região tem data-r = id de ENDO_REGIONS.
 */
const SHAPES: Record<string, string> = {
  bot: '<path d="M20 6 Q120 -6 220 6 L214 26 Q120 16 26 26 Z"/>',
  val: '<path d="M44 30 Q82 24 108 34 L104 44 Q78 38 50 42 Z"/><path d="M196 30 Q158 24 132 34 L136 44 Q162 38 190 42 Z"/>',
  'epi-s': '<path d="M58 46 Q120 30 182 46 L176 58 Q120 44 64 58 Z"/>',
  'epi-i': '<path d="M66 61 Q120 48 174 61 Q160 74 120 78 Q80 74 66 61 Z"/>',
  'ae-r': '<path d="M62 64 L74 70 Q72 120 92 168 L80 174 Q56 120 62 64 Z"/>',
  'ae-l': '<path d="M178 64 L166 70 Q168 120 148 168 L160 174 Q184 120 178 64 Z"/>',
  'fc-r': '<path d="M78 82 L94 86 Q92 120 102 158 L92 162 Q78 124 78 82 Z"/>',
  'fc-l': '<path d="M162 82 L146 86 Q148 120 138 158 L148 162 Q162 124 162 82 Z"/>',
  'vc-r': '<path d="M117 86 L111 89 Q102 126 102 160 L109 161 Q110 126 117 86 Z"/>',
  'vc-l': '<path d="M123 86 L129 89 Q138 126 138 160 L131 161 Q130 126 123 86 Z"/>',
  ac: '<circle cx="120" cy="84" r="5"/>',
  'sg-r': '<path d="M118 96 Q112 128 112 156 L119 156 L119 96 Z"/>',
  'sg-l': '<path d="M122 96 Q128 128 128 156 L121 156 L121 96 Z"/>',
  'ary-r': '<ellipse cx="98" cy="176" rx="15" ry="10"/>',
  'ary-l': '<ellipse cx="142" cy="176" rx="15" ry="10"/>',
  pc: '<path d="M110 166 Q120 162 130 166 L132 178 Q120 182 108 178 Z"/>',
  'pir-r': '<path d="M30 92 Q50 84 60 96 Q64 150 84 186 Q60 200 40 186 Q24 140 30 92 Z"/>',
  'pir-l': '<path d="M210 92 Q190 84 180 96 Q176 150 156 186 Q180 200 200 186 Q216 140 210 92 Z"/>',
  pcr: '<path d="M84 190 Q120 200 156 190 L150 204 Q120 212 90 204 Z"/>',
  pw: '<path d="M30 208 Q120 224 210 208 L214 226 Q120 240 26 226 Z"/>',
};

export function endoMapSVG(map: EndoMap, ctSubsites: Set<string> = new Set(), interactive = true, ctSide?: 'direito' | 'esquerdo' | 'bilateral'): string {
  const parts = ENDO_REGIONS.map((r) => {
    const on = !!map[r.id];
    const ct = !on && ctSubsites.has(r.subsite) && (!r.side || !ctSide || ctSide === 'bilateral' || r.side === ctSide);
    const cls = on ? 'on' : ct ? 'ct' : '';
    const fill = on ? '#a855f7' : ct ? '#f59e0b' : r.subsite === 'glote' && r.id.startsWith('vc') ? '#f1f5f9' : '#e7a3a3';
    const op = on ? 0.9 : ct ? 0.55 : 0.55;
    return `<g class="lxm-r ${cls}" data-r="${r.id}" fill="${fill}" fill-opacity="${op}" stroke="#7f1d1d" stroke-opacity=".35" stroke-width=".8"${interactive ? ' tabindex="0" role="button"' : ''}><title>${r.label}</title>${SHAPES[r.id]}</g>`;
  });
  return `<svg class="lxm" viewBox="0 0 240 240" xmlns="http://www.w3.org/2000/svg" aria-label="Esquema endoscópico da laringe">
<rect x="0" y="0" width="240" height="240" rx="10" fill="#2a1416" fill-opacity="${interactive ? 0.18 : 0}"/>
<path d="M120 90 Q104 126 104 158 L136 158 Q136 126 120 90 Z" fill="#111" fill-opacity=".55"/>
${parts.join('')}
<text x="10" y="236" font-size="9" fill="currentColor" opacity=".7" font-family="system-ui,sans-serif">dto.</text>
<text x="230" y="236" font-size="9" fill="currentColor" opacity=".7" text-anchor="end" font-family="system-ui,sans-serif">esq.</text>
</svg>`;
}
