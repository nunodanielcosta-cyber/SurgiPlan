/**
 * Lista de verificação do plano antes do bloco: itens verificados automaticamente a partir do plano
 * e itens confirmados pela equipa.
 */

export type CheckStatus = 'ok' | 'warn' | 'todo' | 'na';

export interface CheckItem {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** confirmado à mão pela equipa (em vez de calculado) */
  manual?: boolean;
}

export interface PlanFacts {
  exam: 'none' | 'demo' | 'nondicom' | 'dicom' | 'plan';
  segmented: boolean;
  steps: number;
  criticalDefined: string[];
  /** estruturas críticas tocadas pelas remoções do plano (cm³) */
  criticalHit: { name: string; cm3: number }[];
  tumor: boolean;
  /** margem mínima ao tumor (mm), se calculada */
  marginMm: number | null;
  boneRemovedCm3: number;
  reconstruction: string[];
  implants: { total: number; warn: number };
  airwayAnalysed: boolean;
  savedToFile: boolean;
  reportOpened: boolean;
  /** plano de via aérea (tiroide/orofaringe/cavidade oral): risco de intubação difícil e traqueotomia */
  airwayRisk?: { difficulty: 'baixo' | 'moderado' | 'alto'; intubation: string; tracheostomy: string; reasons: string[] } | null;
}

export const MANUAL_ITEMS: { id: string; label: string }[] = [
  { id: 'id', label: 'Identidade do doente, lado e exame confirmados' },
  { id: 'mdt', label: 'Plano discutido em reunião multidisciplinar' },
  { id: 'consent', label: 'Cirurgia explicada ao doente / consentimento' },
  { id: 'anaesthesia', label: 'Via aérea discutida com a anestesia' },
  { id: 'guides', label: 'Guias, placa e modelos impressos e esterilizados' },
];

const f1 = (x: number) => x.toLocaleString('pt-PT', { maximumFractionDigits: 1 });

export function evaluateChecklist(f: PlanFacts, manual: Record<string, boolean>): CheckItem[] {
  const it: CheckItem[] = [];
  it.push(
    f.exam === 'none'
      ? { id: 'exam', label: 'Exame do doente aberto', status: 'todo', detail: 'Abra a TAC ou a RM do doente.' }
      : f.exam === 'demo'
        ? { id: 'exam', label: 'Exame do doente aberto', status: 'warn', detail: 'Está a usar o fantoma de demonstração.' }
        : f.exam === 'nondicom'
          ? { id: 'exam', label: 'Exame do doente aberto', status: 'warn', detail: 'Imagem sem DICOM: confirme a escala e a orientação.' }
          : { id: 'exam', label: 'Exame do doente aberto', status: 'ok', detail: f.exam === 'plan' ? 'Plano aberto com a imagem.' : 'Série DICOM.' },
  );
  it.push({ id: 'seg', label: 'Tecidos segmentados', status: f.segmented ? 'ok' : 'todo', detail: f.segmented ? 'Pele, gordura, músculo, osso e via aérea.' : 'Execute a segmentação.' });
  it.push(
    f.criticalDefined.length
      ? { id: 'crit', label: 'Estruturas críticas marcadas', status: 'ok', detail: f.criticalDefined.slice(0, 6).join(', ') + (f.criticalDefined.length > 6 ? '…' : '') }
      : { id: 'crit', label: 'Estruturas críticas marcadas', status: 'warn', detail: 'Nenhum nervo ou vaso marcado como crítico (IA ou manual).' },
  );
  it.push({ id: 'steps', label: 'Passos cirúrgicos planeados', status: f.steps ? 'ok' : 'todo', detail: f.steps ? `${f.steps} passo(s) no plano.` : 'Ainda não há passos.' });
  if (f.criticalDefined.length && f.steps)
    it.push(
      f.criticalHit.length
        ? { id: 'spare', label: 'Estruturas críticas poupadas', status: 'warn', detail: 'Atingidas: ' + f.criticalHit.map((h) => `${h.name} (${f1(h.cm3)} cm³)`).join(', ') + '. Confirme que é intencional.' }
        : { id: 'spare', label: 'Estruturas críticas poupadas', status: 'ok', detail: 'Nenhuma estrutura crítica é removida pelo plano.' },
    );
  if (f.tumor)
    it.push(
      f.marginMm == null
        ? { id: 'margin', label: 'Margem de ressecção ao tumor', status: 'todo', detail: 'Calcule as margens da ressecção (Oncologia).' }
        : f.marginMm < 5
          ? { id: 'margin', label: 'Margem de ressecção ao tumor', status: 'warn', detail: `Margem planeada de ${f1(f.marginMm)} mm (< 5 mm).` }
          : { id: 'margin', label: 'Margem de ressecção ao tumor', status: 'ok', detail: `Margem planeada de ${f1(f.marginMm)} mm.` },
    );
  if (f.boneRemovedCm3 >= 1)
    it.push(
      f.reconstruction.length
        ? { id: 'recon', label: 'Reconstrução do defeito ósseo', status: 'ok', detail: f.reconstruction.join(', ') + '.' }
        : { id: 'recon', label: 'Reconstrução do defeito ósseo', status: 'warn', detail: `${f1(f.boneRemovedCm3)} cm³ de osso removido sem reconstrução planeada.` },
    );
  if (f.implants.total)
    it.push({
      id: 'implants',
      label: 'Implantes verificados',
      status: f.implants.warn ? 'warn' : 'ok',
      detail: f.implants.warn ? `${f.implants.warn} de ${f.implants.total} com alertas.` : `${f.implants.total} sem alertas.`,
    });
  if (f.tumor || f.boneRemovedCm3 >= 1)
    it.push({ id: 'airway', label: 'Via aérea avaliada', status: f.airwayAnalysed ? 'ok' : 'todo', detail: f.airwayAnalysed ? 'Relatório de via aérea feito.' : 'Avalie a via aérea / necessidade de traqueotomia.' });
  if (f.airwayRisk)
    it.push({
      id: 'difficult-airway',
      label: 'Risco de intubação difícil comunicado',
      status: f.airwayRisk.difficulty === 'baixo' ? 'ok' : 'warn',
      detail: `Risco ${f.airwayRisk.difficulty}: ${f.airwayRisk.intubation}; traqueotomia ${f.airwayRisk.tracheostomy}.` + (f.airwayRisk.reasons.length ? ' ' + f.airwayRisk.reasons.slice(0, 3).join(' ') : ''),
    });
  it.push({ id: 'save', label: 'Plano guardado em ficheiro', status: f.savedToFile ? 'ok' : 'todo', detail: f.savedToFile ? 'Ficheiro .surgiplan guardado.' : 'A gravação automática fica só neste navegador.' });
  it.push({ id: 'report', label: 'Relatório gerado', status: f.reportOpened ? 'ok' : 'todo', detail: f.reportOpened ? 'Relatório aberto para imprimir/PDF.' : 'Gere o relatório para o processo.' });
  for (const m of MANUAL_ITEMS) it.push({ id: m.id, label: m.label, status: manual[m.id] ? 'ok' : 'todo', detail: '', manual: true });
  return it;
}

/** progresso: itens resolvidos (ok) sobre os aplicáveis */
export function progress(items: CheckItem[]): { done: number; total: number; warn: number } {
  const app = items.filter((i) => i.status !== 'na');
  return { done: app.filter((i) => i.status === 'ok').length, total: app.length, warn: app.filter((i) => i.status === 'warn').length };
}
