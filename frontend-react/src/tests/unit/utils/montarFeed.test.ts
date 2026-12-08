import { describe, expect, it } from 'vitest';
import type { Alerta, Notificacao } from '../../../api/feed';
import type { RaioX } from '../../../api/estrategias';
import { cardDaNotificacao, cardDoRaioX, montarFeed, totaisDoFeed, valorComPeriodo } from '../../../utils/montarFeed';

function nota(tipo: string, feed: Partial<NonNullable<Notificacao['feed']>> | null, extra: Partial<Notificacao> = {}): Notificacao {
  return {
    id: tipo, fingerprint: `fp-${tipo}`, type: tipo, priority: 'INFO', title: '💡 Título do push',
    message: 'Frase completa.', seen: false, metadata: {},
    feed: feed && {
      kind: 'oportunidade', title: 'Título', context: null, amount: null, period: null,
      tag: null, annual_impact: null, impact: null, ...feed,
    },
    ...extra,
  };
}

const RAIO_X: RaioX = {
  analysis_months: 12, period_start: '', period_end: '', total_paid: 1200, monthly_avg: 100,
  annual_projection: 1200, savings_opportunity: 60, by_bank: [], by_fee_type: { TARIFA_MANUTENCAO: 700, IOF: 500 }, warnings: [],
};

describe('valorComPeriodo', () => {
  it('formata em pt-BR com o período', () => {
    expect(valorComPeriodo(704.49, 'ano')).toMatch(/^R\$\s704,49\/ano$/);
    expect(valorComPeriodo(42, 'mes')).toMatch(/^R\$\s42,00\/mês$/);
    expect(valorComPeriodo(4250)).toMatch(/^R\$\s4\.250,00$/);
  });
});

describe('cardDaNotificacao', () => {
  it('ganho realizável vai para oportunidades em verde, com impacto', () => {
    const c = cardDaNotificacao(nota('IDLE_MONEY_DETECTED', { amount: 195.5, period: 'mes', annual_impact: 2346, impact: 'ganho', context: 'R$ 20.000 parados' }))!;
    expect(c.coluna).toBe('oportunidades');
    expect(c.type).toBe('good');
    expect(c.amount).toMatch(/195,50\/mês/);
    expect(c.impactoAnual).toBe(2346);
    expect(c.detalhe).toContain('Frase completa.');
  });

  it('oportunidade sem valor do usuário fica dourada e não soma', () => {
    const c = cardDaNotificacao(nota('PURCHASE_FOLLOWUP', { amount: 87.3, tag: 'PRÓXIMA COMPRA' }))!;
    expect(c.type).toBe('gold');
    expect(c.impactoAnual).toBeUndefined();
  });

  it('alerta crítico fica vermelho; info vai para a coluna da direita', () => {
    expect(cardDaNotificacao(nota('BURN_RATE_HIGH', { kind: 'alerta' }, { priority: 'CRITICAL' }))!.type).toBe('alert');
    const info = cardDaNotificacao(nota('FISCAL_SEASON', { kind: 'info' }))!;
    expect([info.type, info.coluna]).toEqual(['info', 'oportunidades']);
  });

  it('resposta antiga, sem o bloco feed, usa o título sem emoji e a frase', () => {
    const c = cardDaNotificacao(nota('TIPO_ANTIGO', null, { priority: 'WARNING' }))!;
    expect(c.title).toBe('Título do push');
    expect(c.desc).toBe('Frase completa.');
    expect(c.coluna).toBe('alertas');
  });

  it('anomalia fica de fora: o /alerts já mostra', () => {
    expect(cardDaNotificacao(nota('ANOMALY_DETECTED', { kind: 'alerta' }))).toBeNull();
  });
});

describe('cardDoRaioX', () => {
  it('mostra o custo anual e a tarifa mais pesada', () => {
    const c = cardDoRaioX(RAIO_X)!;
    expect(c.amount).toMatch(/1\.200,00\/ano/);
    expect(c.desc).toMatch(/100,00\/mês em média · mais pesado: manutenção de conta/);
    expect(c.detalhe).toMatch(/Nos últimos 12 meses/);
    expect(c.detalhe).toMatch(/60,00 a menos por mês/);
  });

  it('sem custo, sem card', () => {
    expect(cardDoRaioX({ ...RAIO_X, annual_projection: 0 })).toBeNull();
    expect(cardDoRaioX(undefined)).toBeNull();
  });
});

describe('montarFeed e totais', () => {
  const tarifaSubiu = nota('TARIFA_AUMENTO_UNILATERAL', { kind: 'alerta', amount: 60, period: 'ano', annual_impact: 60, impact: 'perda' }, { priority: 'WARNING' });
  const poupanca = nota('SAVINGS_BELOW_CDI', { annual_impact: 704.49, impact: 'ganho', amount: 704.49, period: 'ano' });
  const parado = nota('IDLE_MONEY_DETECTED', { annual_impact: 2346, impact: 'ganho', amount: 195.5, period: 'mes' });

  it('soma perda e ganho por ano', () => {
    const { alertas, oportunidades } = montarFeed([], [tarifaSubiu, poupanca, parado]);
    const t = totaisDoFeed([...alertas, ...oportunidades]);
    expect(t.perdido).toBe(60);
    expect(t.oportunidades).toBeCloseTo(3050.49);
    expect(t.total).toBeCloseTo(3110.49);
  });

  it('com o Raio-X, a tarifa que subiu não conta duas vezes', () => {
    const { alertas, oportunidades } = montarFeed([], [tarifaSubiu], RAIO_X);
    expect(totaisDoFeed([...alertas, ...oportunidades]).perdido).toBe(1200);
  });

  it('maior ganho primeiro; Raio-X logo depois dos críticos', () => {
    const critico = nota('SAFE_TO_SPEND_LOW', { kind: 'alerta' }, { priority: 'CRITICAL' });
    const { alertas, oportunidades } = montarFeed([], [tarifaSubiu, critico, poupanca, parado], RAIO_X);
    expect(alertas.map(c => c.origem)).toEqual(['SAFE_TO_SPEND_LOW', 'RAIO_X', 'TARIFA_AUMENTO_UNILATERAL']);
    expect(oportunidades.map(c => c.origem)).toEqual(['IDLE_MONEY_DETECTED', 'SAVINGS_BELOW_CDI']);
  });
});

describe('montarFeed — conexão perdida', () => {
  const conexao: Alerta = {
    id: 'c1', type: 'CONNECTION_LOST', level: 'CRITICAL', title: 'Consentimento de Nubank venceu',
    message: 'O consentimento de Nubank venceu.', due_date: '2026-12-08T00:00:00Z',
    action_url: '/connections', context: 'Nubank · Open Finance', tag: 'RECONECTAR',
  };

  it('sai dos alertas e vai para a lista própria', () => {
    const { alertas, conexao: lista } = montarFeed([conexao], []);
    expect(lista.map(c => c.title)).toEqual(['Consentimento de Nubank venceu']);
    expect(alertas).toEqual([]);
  });

  it('crítico de outro tipo continua nos alertas', () => {
    const { alertas, conexao: lista } = montarFeed([{ ...conexao, tag: 'DUPLICADA' }], []);
    expect(lista).toEqual([]);
    expect(alertas).toHaveLength(1);
  });
});
