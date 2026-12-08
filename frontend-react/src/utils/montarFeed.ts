import type { Alerta, Notificacao } from '../api/feed';
import { ROTULO_TARIFA, type RaioX } from '../api/estrategias';

/**
 * Monta o Feed de Oportunidades a partir de três fontes:
 *   - /alerts         — saldo, conexão, cobrança em dobro, gasto fora do padrão
 *   - /notifications  — poupança abaixo do CDI, dinheiro parado, tarifa que
 *                       subiu, orçamento, calendário fiscal, metas…
 *   - /costs/raio-x   — tarifas e juros que o banco cobrou (plano Pro)
 *
 * O cabeçalho soma só valores estruturados, em R$ por ano. Antes ele tirava o
 * número do texto do card, e como só o /alerts era lido, ficava em R$ 0,00.
 */

export type CardType = 'alert' | 'warn' | 'good' | 'gold' | 'info';

export interface FeedCard {
  key: string;
  type: CardType;
  title: string;
  desc: string;
  amount: string;
  tag: string;
  /** frase completa, mostrada ao tocar no card */
  detalhe?: string;
  coluna: 'alertas' | 'oportunidades';
  /** R$ por ano que entra no cabeçalho; ausente = mostra, mas não soma */
  impactoAnual?: number;
  impacto?: 'perda' | 'ganho';
  /** de onde veio: tipo da notificação, 'RAIO_X' ou 'ALERTA' */
  origem?: string;
  /** tela do app para agir */
  rota?: string | null;
  /** para o evento de interação (calibra o motor de notificações) */
  notificacao?: Pick<Notificacao, 'fingerprint' | 'type'>;
}

export function fmtBRL(n: number): string {
  return `R$ ${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const SUFIXO = { dia: '/dia', mes: '/mês', ano: '/ano' } as const;

export function valorComPeriodo(valor: number, periodo?: keyof typeof SUFIXO | null): string {
  return fmtBRL(valor) + (periodo ? SUFIXO[periodo] : '');
}

function semEmoji(titulo: string): string {
  return (titulo || '').replace(/^[^\p{L}\p{N}("'“]+/u, '').trim();
}

/** /alerts — severidade em `level`; valor de anomalia não é dinheiro perdido. */
export function cardDoAlerta(a: Alerta, i = 0): FeedCard {
  const nivel = String(a.level || '').toUpperCase();
  const type: CardType = nivel === 'CRITICAL' ? 'alert' : nivel === 'WARNING' ? 'warn' : 'info';
  const contexto = typeof a.context === 'string' ? a.context : '';
  return {
    key: `alerta-${a.id || i}`,
    type,
    title: a.title || a.message,
    desc: contexto || a.message || '',
    amount: typeof a.amount === 'number' ? fmtBRL(a.amount) : '',
    tag: typeof a.tag === 'string' ? a.tag : '',
    detalhe: contexto && a.message ? a.message : undefined,
    coluna: type === 'info' ? 'oportunidades' : 'alertas',
    origem: 'ALERTA',
    rota: a.action_url ?? null,
  };
}

/** O /alerts já mostra as anomalias de gasto, com mais contexto. */
const TIPOS_QUE_O_ALERTS_JA_MOSTRA = new Set(['ANOMALY_DETECTED']);

export function cardDaNotificacao(n: Notificacao): FeedCard | null {
  if (TIPOS_QUE_O_ALERTS_JA_MOSTRA.has(n.type)) return null;
  const f = n.feed ?? null;
  const kind = f?.kind ?? (n.priority === 'INFO' ? 'info' : 'alerta');
  const type: CardType =
    kind === 'alerta' ? (n.priority === 'CRITICAL' ? 'alert' : 'warn')
    : kind === 'oportunidade' ? (f?.impact === 'ganho' ? 'good' : 'gold')
    : 'info';
  const contexto = f?.context || '';
  const detalhe = [contexto ? n.message : '', n.action_hint || ''].filter(Boolean).join(' ');
  const impacto = f?.annual_impact != null && f.annual_impact > 0 && f.impact ? f.impact : undefined;
  return {
    key: `notif-${n.fingerprint || n.id}`,
    type,
    title: f?.title || semEmoji(n.title),
    desc: contexto || n.message || '',
    amount: f?.amount != null && f.amount > 0 ? valorComPeriodo(f.amount, f.period) : '',
    tag: f?.tag || '',
    detalhe: detalhe || undefined,
    coluna: kind === 'alerta' ? 'alertas' : 'oportunidades',
    impactoAnual: impacto ? f!.annual_impact! : undefined,
    impacto,
    origem: n.type,
    rota: n.action_route ?? null,
    notificacao: { fingerprint: n.fingerprint, type: n.type },
  };
}

/** Raio-X de custos: o que o banco cobrou em tarifas e juros, por ano. */
export function cardDoRaioX(r: RaioX | null | undefined): FeedCard | null {
  if (!r || !(r.annual_projection > 0)) return null;
  const [maior] = Object.entries(r.by_fee_type || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const media = r.monthly_avg > 0 ? `${valorComPeriodo(r.monthly_avg, 'mes')} em média` : '';
  const pesado = maior ? `mais pesado: ${(ROTULO_TARIFA[maior[0]] || maior[0]).toLowerCase()}` : '';
  const meses = r.analysis_months > 0 ? `Nos últimos ${r.analysis_months} ${r.analysis_months === 1 ? 'mês' : 'meses'}` : 'No período';
  const economia = r.savings_opportunity > 0
    ? ` Num banco mais barato, seriam ${fmtBRL(r.savings_opportunity)} a menos por mês.`
    : '';
  return {
    key: 'raio-x',
    type: 'alert',
    title: 'Tarifas e juros pagos ao banco',
    desc: [media, pesado].filter(Boolean).join(' · '),
    amount: valorComPeriodo(r.annual_projection, 'ano'),
    tag: 'RAIO-X',
    detalhe: `${meses}, você pagou ${fmtBRL(r.total_paid)} em tarifas e juros.${economia}`,
    coluna: 'alertas',
    impactoAnual: r.annual_projection,
    impacto: 'perda',
    origem: 'RAIO_X',
    rota: '/strategies',
  };
}

const PESO: Record<CardType, number> = { alert: 0, warn: 1, good: 2, gold: 3, info: 4 };

/** Junta as fontes e separa as colunas: urgente primeiro, maior ganho primeiro. */
/**
 * Conexão com o banco que parou de mandar dados (consentimento vencido,
 * revogado, erro) — o /alerts marca com CRITICAL + RECONECTAR. Não pode ficar
 * recolhida entre os alertas: sem ela, o resto do feed está desatualizado.
 */
export function ehAlertaDeConexao(c: FeedCard): boolean {
  return c.origem === 'ALERTA' && c.type === 'alert' && c.tag === 'RECONECTAR';
}

export function montarFeed(alertas: Alerta[], notificacoes: Notificacao[], raioX?: RaioX | null) {
  const todos: FeedCard[] = [
    ...alertas.map(cardDoAlerta),
    ...notificacoes.map(cardDaNotificacao).filter((c): c is FeedCard => c !== null),
  ];
  const conexao = todos.filter(ehAlertaDeConexao);
  const cards = todos.filter(c => !ehAlertaDeConexao(c));
  const raio = cardDoRaioX(raioX);
  // O Raio-X entra logo depois dos críticos: é o número do "Perdido em tarifas".
  const criticos = cards.filter(c => c.coluna === 'alertas' && c.type === 'alert');
  const demais = cards.filter(c => c.coluna === 'alertas' && c.type !== 'alert').sort((a, b) => PESO[a.type] - PESO[b.type]);
  const alertas_ = [...criticos, ...(raio ? [raio] : []), ...demais];
  const oportunidades = cards
    .filter(c => c.coluna === 'oportunidades')
    .sort((a, b) => PESO[a.type] - PESO[b.type] || (b.impactoAnual ?? 0) - (a.impactoAnual ?? 0));
  return { alertas: alertas_, oportunidades, conexao };
}

/**
 * Totais do cabeçalho, em R$ por ano. Com o Raio-X na tela, a tarifa que
 * subiu já está dentro do que ele somou do extrato — não conta duas vezes.
 */
export function totaisDoFeed(cards: FeedCard[]) {
  const temRaioX = cards.some(c => c.origem === 'RAIO_X');
  const conta = (c: FeedCard) =>
    c.impactoAnual != null && c.impactoAnual > 0 && !(temRaioX && c.origem === 'TARIFA_AUMENTO_UNILATERAL');
  const soma = (impacto: 'perda' | 'ganho') =>
    cards.filter(c => c.impacto === impacto && conta(c)).reduce((s, c) => s + (c.impactoAnual ?? 0), 0);
  const perdido = soma('perda');
  const oportunidades = soma('ganho');
  return { perdido, oportunidades, total: perdido + oportunidades };
}
