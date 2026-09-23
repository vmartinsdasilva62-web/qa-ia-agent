const { isMeaningful } = require('../agents/parser');
const { onlyTitleAndDevSources } = require('./bdd-ambiente');
const { formatDateTimeBr } = require('./datetime-br');
const { limparTexto } = require('./bdd-gherkin');

/** @typedef {'FALTA_INFO'|'SISTEMA'|'REVISAO_QA'|'SUCESSO'} BddStatusTipo */

const STATUS_MARKER = '[STATUS IA]';

const FIELD_DEFS = [
  { key: 'titulo', label: 'Título' },
  { key: 'cenariosTesteDev', label: 'Cenários de Teste (Dev)' },
  { key: 'descricao', label: 'Descrição do ocorrido' },
  { key: 'passos', label: 'Passos para reproduzir' },
  { key: 'resultadoEsperado', label: 'Resultado esperado' },
  { key: 'resultadoObtido', label: 'Resultado obtido' },
  { key: 'comentariosTarefa', label: 'Comentários / timeline da tarefa' },
  { key: 'evidenceResumo', label: 'Evidências (print/vídeo analisados)' },
  { key: 'observacoesTriagem', label: 'Observações da triagem de qualidade' },
];

function statusPushEnabled() {
  return process.env.BITRIX_PUSH_BDD_STATUS !== '0';
}

function successStatusPushEnabled() {
  return process.env.BITRIX_PUSH_BDD_SUCCESS_STATUS === '1';
}

/**
 * @param {string|null|undefined} text
 */
function isIaStatusMessage(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (t.includes(STATUS_MARKER)) return true;
  if (/BDD N[AÃ]O GERADO/i.test(t)) return true;
  if (/TIPO:\s*(FALTA_INFO|SISTEMA|REVISAO_QA|SUCESSO)/i.test(t)) return true;
  if (/^#\s*Não foi possível gerar BDD/i.test(t)) return true;
  if (/^#\s*Erro ao gerar BDD/i.test(t)) return true;
  return false;
}

/**
 * Campo só com stubs "erro ao gerar" (sem cenário útil).
 * @param {string|null|undefined} text
 */
function fieldHasGenerationErrorScenarios(text) {
  const t = String(text || '');
  if (!/cen[aá]rio\s*(?:\d+\s*)?:\s*erro ao gerar/i.test(t)) return false;
  const useful = t.match(/^Cen[aá]rio\s*(?:\d+\s*)?:(?!\s*erro ao gerar)/gim);
  return !useful || useful.length === 0;
}

function valorCampo(ctx, key) {
  if (key === 'evidenceResumo') {
    return limparTexto(ctx.evidenceResumoFiltrado || ctx.evidenceResumo || '');
  }
  return limparTexto(ctx[key] || '');
}

/**
 * Lista campos vazios e se há mínimo para gerar BDD.
 * @param {object} ctx
 * @returns {{ ok: boolean, missing: { key: string, label: string }[], filled: { key: string, label: string }[], mode: string }}
 */
function diagnoseInputSufficiency(ctx) {
  const filled = [];
  const missing = [];
  for (const def of FIELD_DEFS) {
    const v = valorCampo(ctx, def.key);
    if (isMeaningful(v)) filled.push({ ...def });
    else missing.push({ ...def });
  }

  const titleOk = isMeaningful(valorCampo(ctx, 'titulo'));
  const devOk = isMeaningful(valorCampo(ctx, 'cenariosTesteDev'));
  const descOk = isMeaningful(valorCampo(ctx, 'descricao'));
  const passosOk = isMeaningful(valorCampo(ctx, 'passos'));
  const evidOk = isMeaningful(valorCampo(ctx, 'evidenceResumo'));
  const comOk = isMeaningful(valorCampo(ctx, 'comentariosTarefa'));

  let ok;
  let mode;
  if (onlyTitleAndDevSources()) {
    ok = titleOk || devOk;
    mode = 'title_dev_only';
  } else {
    ok = titleOk || devOk || descOk || passosOk || evidOk || comOk;
    mode = 'assertive';
  }

  return { ok, missing, filled, mode };
}

/**
 * Avalia blocos Dev que não geram cenário QA.
 * @param {object} ctx
 * @param {{ title?: string }} [opts]
 * @returns {{ index: number, title: string, tipo: 'REVISAO_QA', motivo: string }[]}
 */
function analyzeDevScenarioGenerationErrors(ctx, opts = {}) {
  const { parseCenariosDevBlocos, cenariosQaAPartirDoDev, nomeFuncionalidadeCurto } =
    require('./bdd-gherkin');
  const blocos = parseCenariosDevBlocos(ctx.cenariosTesteDev || '');
  if (!blocos.length) return [];

  const nome = nomeFuncionalidadeCurto(ctx.titulo || opts.title || 'chamado');
  /** @type {{ index: number, title: string, tipo: 'REVISAO_QA', motivo: string }[]} */
  const errors = [];

  blocos.forEach((bloco, i) => {
    const partes = cenariosQaAPartirDoDev(bloco, ctx, nome);
    if (partes.length > 0) return;
    const title = limparTexto(bloco.title) || `bloco Dev ${i + 1}`;
    errors.push({
      index: i + 1,
      title,
      tipo: 'REVISAO_QA',
      motivo: 'bloco sem passos ou Então verificáveis — revisar Cenários de Teste (Dev)',
    });
  });

  return errors;
}

/**
 * @param {{
 *   tipo: BddStatusTipo,
 *   itemId?: string|number,
 *   title?: string,
 *   missing?: { key: string, label: string }[],
 *   filled?: { key: string, label: string }[],
 *   detail?: string,
 *   scenarioErrors?: { index: number, title: string, tipo?: string, motivo?: string }[],
 *   scenarioCount?: number,
 *   field?: string,
 * }} opts
 */
function formatStatusMessage(opts) {
  const {
    tipo,
    itemId,
    title,
    missing = [],
    filled = [],
    detail = '',
    scenarioErrors = [],
    scenarioCount,
    field,
  } = opts;

  const linhas = [
    `${STATUS_MARKER} ${statusHeadline(tipo)}`,
    `Tipo: ${tipo}`,
    `Data: ${formatDateTimeBr()}`,
  ];

  if (itemId != null && itemId !== '') linhas.push(`Card: #${itemId}`);
  if (title) linhas.push(`Título: ${String(title).trim().slice(0, 180)}`);
  if (field) linhas.push(`Campo: ${field}`);

  if (tipo === 'FALTA_INFO') {
    linhas.push('');
    linhas.push(
      'O agente não gerou BDD porque faltam informações mínimas no card (ou nos cards vinculados).'
    );
    if (missing.length) {
      linhas.push('');
      linhas.push('Campos ausentes ou insuficientes:');
      for (const m of missing) {
        linhas.push(`- ${m.label}`);
      }
    }
    if (filled.length) {
      linhas.push('');
      linhas.push('Campos com conteúdo:');
      for (const f of filled) {
        linhas.push(`- ${f.label}`);
      }
    }
    linhas.push('');
    linhas.push(
      'Preencha Cenários de Teste (Dev) e/ou descrição, passos, resultado esperado/obtido e evidências; em seguida mantenha o card em Novo Teste para nova tentativa.'
    );
  }

  if (tipo === 'SISTEMA') {
    linhas.push('');
    linhas.push('Falha de sistema ao gerar ou gravar o BDD (API, timeout, LLM ou Bitrix).');
    if (detail) {
      linhas.push('');
      linhas.push(`Detalhe: ${String(detail).trim().slice(0, 500)}`);
    }
    linhas.push('');
    linhas.push('Ação sugerida: aguardar e reprocessar o card (poll ou bdd:item).');
  }

  if (tipo === 'REVISAO_QA') {
    linhas.push('');
    linhas.push(
      'A geração não produziu cenários válidos ou parte dos blocos Dev precisa de revisão humana.'
    );
    if (detail) {
      linhas.push('');
      linhas.push(`Detalhe: ${String(detail).trim().slice(0, 500)}`);
    }
    if (scenarioErrors.length) {
      linhas.push('');
      linhas.push('Erros por cenário:');
      for (const e of scenarioErrors) {
        linhas.push(
          `Cenário ${e.index}: erro ao gerar — ${e.title}${e.motivo ? ` (${e.motivo})` : ''}`
        );
      }
    }
    linhas.push('');
    linhas.push(
      'Ação sugerida: revisar Cenários Dev / passos / resultados e evidências; depois reprocessar.'
    );
  }

  if (tipo === 'SUCESSO') {
    linhas.push('');
    linhas.push(
      scenarioCount != null
        ? `BDD gerado e gravado com sucesso (${scenarioCount} cenário(s)).`
        : 'BDD gerado e gravado com sucesso.'
    );
    if (detail) linhas.push(`Detalhe: ${String(detail).trim().slice(0, 300)}`);
    linhas.push('');
    linhas.push('Próximo passo: smoke do ambiente → execução dos cenários → aprovação do QA.');
  }

  if (scenarioErrors.length && tipo !== 'REVISAO_QA') {
    linhas.push('');
    linhas.push('Erros por cenário:');
    for (const e of scenarioErrors) {
      linhas.push(`Cenário ${e.index}: erro ao gerar — ${e.title}`);
    }
  }

  return `${linhas.join('\n').trim()}\n`;
}

/** @param {BddStatusTipo} tipo */
function statusHeadline(tipo) {
  switch (tipo) {
    case 'FALTA_INFO':
      return 'BDD NÃO GERADO — FALTA DE INFORMAÇÃO';
    case 'SISTEMA':
      return 'ERRO AO GERAR — FALHA DE SISTEMA';
    case 'REVISAO_QA':
      return 'ERRO AO GERAR — REVISÃO DO QA';
    case 'SUCESSO':
      return 'SUCESSO — BDD GRAVADO';
    default:
      return 'STATUS';
  }
}

/**
 * Linhas Gherkin de stub quando um bloco Dev não vira cenário.
 * @param {{ index: number, title: string, motivo?: string }} err
 * @param {object} ctx
 */
function linhasCenarioErroAoGerar(err, ctx) {
  const { montarDadosIniciais } = require('./bdd-gherkin');
  const titulo = limparTexto(err.title) || `bloco Dev ${err.index}`;
  return [
    `Cenário: erro ao gerar — ${titulo}`,
    ...montarDadosIniciais(ctx),
    '  Quando o QA revisa o Cenário de Teste (Dev) correspondente',
    `  Então a geração automática falhou (REVISAO_QA): ${err.motivo || 'bloco sem passos ou Então verificáveis'}`,
  ];
}

/**
 * Conta cenários numerados / linhas Cenário: no feature.
 * @param {string} feature
 */
function countScenariosInFeature(feature) {
  const t = String(feature || '');
  const m = t.match(/^Cen[aá]rio\s*(?:\d+\s*)?:/gim);
  return m ? m.length : 0;
}

/**
 * Conta stubs de erro no feature.
 * @param {string} feature
 */
function countErrorScenariosInFeature(feature) {
  const t = String(feature || '');
  const m = t.match(/^Cen[aá]rio\s*(?:\d+\s*)?:\s*erro ao gerar/gim);
  return m ? m.length : 0;
}

module.exports = {
  STATUS_MARKER,
  statusPushEnabled,
  successStatusPushEnabled,
  isIaStatusMessage,
  fieldHasGenerationErrorScenarios,
  diagnoseInputSufficiency,
  analyzeDevScenarioGenerationErrors,
  formatStatusMessage,
  linhasCenarioErroAoGerar,
  countScenariosInFeature,
  countErrorScenariosInFeature,
};
