import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { FeedPage } from '../../../pages/FeedPage';

vi.mock('../../../api/nexa', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/nexa')>();
  return { ...actual, nexaApi: { ...actual.nexaApi, getAlerts: vi.fn() } };
});
vi.mock('../../../api/feed', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/feed')>();
  return { ...actual, feedApi: { ...actual.feedApi, notificacoes: vi.fn(), evento: vi.fn() } };
});
vi.mock('../../../api/estrategias', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/estrategias')>();
  return { ...actual, estrategiasApi: { ...actual.estrategiasApi, raioX: vi.fn() } };
});
vi.mock('../../../api/painel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/painel')>();
  return { ...actual, painelApi: { ...actual.painelApi, conexoes: vi.fn() } };
});

const { nexaApi } = await import('../../../api/nexa');
const { feedApi } = await import('../../../api/feed');
const { estrategiasApi } = await import('../../../api/estrategias');
const { painelApi } = await import('../../../api/painel');
const getAlerts = nexaApi.getAlerts as unknown as ReturnType<typeof vi.fn>;
const notificacoes = feedApi.notificacoes as unknown as ReturnType<typeof vi.fn>;
const evento = feedApi.evento as unknown as ReturnType<typeof vi.fn>;
const raioX = estrategiasApi.raioX as unknown as ReturnType<typeof vi.fn>;
const conexoes = painelApi.conexoes as unknown as ReturnType<typeof vi.fn>;

const ALERTA_DUPLICADO = {
  id: 'a1', type: 'SPENDING_ANOMALY', level: 'CRITICAL', title: 'Possível cobrança em dobro',
  message: "Possível cobrança duplicada: 'ifood *pedido' R$ 98,70 — transação similar há 1 dia",
  due_date: '2026-11-30T12:00:00Z', action_url: null,
  amount: 98.7, context: 'Ifood · repetida em 1 dia', tag: 'DUPLICADA',
};

const POUPANCA = {
  id: 'fp1', fingerprint: 'fp1', type: 'SAVINGS_BELOW_CDI', priority: 'INFO',
  title: '🐷 Sua poupança está perdendo R$ 704/ano',
  message: 'Hoje a poupança rende 8,01% a.a. contra 13,65% a.a. do CDI.',
  action_hint: 'Veja no Radar alternativas com liquidez diária.', action_route: '/feed', seen: false,
  metadata: {},
  feed: {
    kind: 'oportunidade', title: 'Sua poupança está perdendo R$ 704/ano',
    context: 'Sua poupança rende 8,01% a.a. · CDI 13,65% a.a.', amount: 704.49, period: 'ano',
    tag: 'RENDE MENOS', annual_impact: 704.49, impact: 'ganho',
  },
};

const ORCAMENTO = {
  id: 'fp2', fingerprint: 'fp2', type: 'BURN_RATE_HIGH', priority: 'CRITICAL',
  title: '⛔ Orçamento de Outros estourado', message: 'Você gastou R$ 6.836 em Outros.',
  action_hint: 'Evite gastos em Outros pelo resto do mês.', action_route: '/organizar', seen: false,
  metadata: {},
  feed: {
    kind: 'alerta', title: 'Orçamento de Outros estourado', context: 'R$ 6.836 gastos · média de R$ 2.737/mês',
    amount: 4098.75, period: null, tag: 'ESTOURADO', annual_impact: null, impact: null,
  },
};

const RAIO_X = {
  analysis_months: 12, period_start: '2025-12-01', period_end: '2026-11-30',
  total_paid: 5630.28, monthly_avg: 469.19, annual_projection: 5630.28, savings_opportunity: 430.69,
  by_bank: [], by_fee_type: { JUROS_ROTATIVO: 3905.88, ANUIDADE_CARTAO: 480 }, warnings: [],
};

function renderFeed() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/feed']}><FeedPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

const valorDe = (rotulo: string) => screen.getByText(rotulo).parentElement?.textContent ?? '';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('user_id', 'u1');
  getAlerts.mockResolvedValue({ alerts: [] });
  notificacoes.mockResolvedValue({ total: 0, by_priority: {}, notifications: [] });
  raioX.mockRejectedValue(Object.assign(new Error('402'), { response: { status: 402 } }));
  conexoes.mockResolvedValue({ pluggy_configured: false, total: 2, data_source: 'open_finance', connections: [] });
});

describe('FeedPage — alertas', () => {
  it('mostra título, contexto curto, valor e selo — e a frase completa só ao tocar', async () => {
    getAlerts.mockResolvedValue({ alerts: [ALERTA_DUPLICADO] });
    renderFeed();
    expect(await screen.findByText('Possível cobrança em dobro')).toBeTruthy();
    expect(screen.getByText('Ifood · repetida em 1 dia')).toBeTruthy();
    expect(screen.getByText(/R\$\s98,70/)).toBeTruthy();
    expect(screen.getByText('DUPLICADA')).toBeTruthy();
    expect(screen.queryByText(/transação similar há 1 dia/)).toBeNull();

    const card = screen.getByRole('button', { expanded: false });
    fireEvent.click(card);
    expect(screen.getByText(/transação similar há 1 dia/)).toBeTruthy();
    expect(card.getAttribute('aria-expanded')).toBe('true');
  });

  it('o valor de uma anomalia de gasto não entra no "Identificado este mês"', async () => {
    getAlerts.mockResolvedValue({ alerts: [ALERTA_DUPLICADO] });
    renderFeed();
    await screen.findByText('Possível cobrança em dobro');
    expect(valorDe('Identificado este mês')).toMatch(/R\$\s0,00/);
  });

  it('alerta sem os campos novos (API antiga) continua legível pela frase', async () => {
    const { amount: _a, context: _c, tag: _t, ...antigo } = ALERTA_DUPLICADO;
    void _a; void _c; void _t;
    getAlerts.mockResolvedValue({ alerts: [antigo] });
    renderFeed();
    expect(await screen.findByText(/Possível cobrança duplicada: 'ifood \*pedido'/)).toBeTruthy();
    expect(screen.queryByRole('button', { expanded: false })).toBeNull();
  });
});

describe('FeedPage — motor de notificações e Raio-X', () => {
  it('oportunidade da poupança aparece com valor por ano e soma no cabeçalho', async () => {
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [POUPANCA] });
    renderFeed();
    expect(await screen.findByText('Sua poupança está perdendo R$ 704/ano')).toBeTruthy();
    expect(screen.getByText('R$ 704,49/ano')).toBeTruthy();
    expect(screen.getByText('RENDE MENOS')).toBeTruthy();
    expect(valorDe('Oportunidades disponíveis')).toMatch(/R\$\s704,49/);
    expect(valorDe('Identificado este mês')).toMatch(/R\$\s704,49/);
  });

  it('Raio-X vira o "Perdido em tarifas" e um card nos alertas', async () => {
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [POUPANCA] });
    raioX.mockResolvedValue(RAIO_X);
    renderFeed();
    // Com oportunidade na tela, os alertas ficam recolhidos atrás da setinha.
    fireEvent.click(await screen.findByRole('button', { name: /Alertas/ }));
    expect(await screen.findByText('Tarifas e juros pagos ao banco')).toBeTruthy();
    expect(screen.getByText(/mais pesado: juros do rotativo/)).toBeTruthy();
    expect(valorDe('Perdido em tarifas')).toMatch(/R\$\s5\.630,28/);
    expect(valorDe('Identificado este mês')).toMatch(/R\$\s6\.334,77/);
  });

  it('sem plano Pro o Raio-X falha em silêncio e o resto do feed aparece', async () => {
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [ORCAMENTO] });
    renderFeed();
    expect(await screen.findByText('Orçamento de Outros estourado')).toBeTruthy();
    expect(screen.queryByText('Tarifas e juros pagos ao banco')).toBeNull();
    expect(valorDe('Perdido em tarifas')).toMatch(/R\$\s0,00/);   // ritmo de gasto não é dinheiro perdido
  });

  it('tocar no card registra o evento e oferece a tela de ação', async () => {
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [ORCAMENTO] });
    renderFeed();
    fireEvent.click(await screen.findByText('Orçamento de Outros estourado'));
    expect(evento).toHaveBeenCalledWith('u1', { fingerprint: 'fp2', type: 'BURN_RATE_HIGH' }, 'tapped');
    expect(screen.getByText('Ver detalhes →')).toBeTruthy();
  });

  it('anomalia do motor não duplica a que o /alerts já mostra', async () => {
    getAlerts.mockResolvedValue({ alerts: [ALERTA_DUPLICADO] });
    notificacoes.mockResolvedValue({
      total: 1, by_priority: {},
      notifications: [{ ...ORCAMENTO, fingerprint: 'fp3', type: 'ANOMALY_DETECTED', title: '🔍 Gasto incomum em Ifood', feed: null }],
    });
    renderFeed();
    await screen.findByText('Possível cobrança em dobro');
    expect(screen.queryByText(/Gasto incomum em Ifood/)).toBeNull();
  });
});

describe('FeedPage — chamada para conectar banco', () => {
  it('some para quem já tem banco conectado', async () => {
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [POUPANCA] });
    renderFeed();
    await screen.findByText('Sua poupança está perdendo R$ 704/ano');
    await waitFor(() => expect(conexoes).toHaveBeenCalled());
    expect(screen.queryByText('Conecte seu banco para alertas reais')).toBeNull();
  });

  it('aparece para quem ainda não conectou nenhum', async () => {
    conexoes.mockResolvedValue({ pluggy_configured: false, total: 0, data_source: 'none', connections: [] });
    renderFeed();
    expect(await screen.findByText('Conecte seu banco para alertas reais')).toBeTruthy();
  });
});

describe('FeedPage — oportunidades em destaque, alertas recolhidos', () => {
  it('com oportunidades, os alertas começam fechados e a setinha abre e fecha', async () => {
    getAlerts.mockResolvedValue({ alerts: [ALERTA_DUPLICADO] });
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [POUPANCA] });
    renderFeed();
    expect(await screen.findByText('Sua poupança está perdendo R$ 704/ano')).toBeTruthy();

    const setinha = screen.getByRole('button', { name: /Alertas/ });
    expect(setinha.getAttribute('aria-expanded')).toBe('false');
    expect(setinha.textContent).toContain('1');
    expect(screen.queryByText('Possível cobrança em dobro')).toBeNull();

    fireEvent.click(setinha);
    expect(setinha.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Possível cobrança em dobro')).toBeTruthy();

    fireEvent.click(setinha);
    expect(screen.queryByText('Possível cobrança em dobro')).toBeNull();
  });

  it('as oportunidades vêm antes dos alertas', async () => {
    getAlerts.mockResolvedValue({ alerts: [ALERTA_DUPLICADO] });
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [POUPANCA] });
    renderFeed();
    const titulo = await screen.findByRole('heading', { name: 'Oportunidades' });
    const setinha = screen.getByRole('button', { name: /Alertas/ });
    expect(titulo.compareDocumentPosition(setinha) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sem oportunidade nenhuma, os alertas já aparecem abertos', async () => {
    getAlerts.mockResolvedValue({ alerts: [ALERTA_DUPLICADO] });
    renderFeed();
    expect(await screen.findByText('Possível cobrança em dobro')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Alertas/ }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('heading', { name: 'Oportunidades' })).toBeNull();
  });
});

const CONEXAO_REVOGADA = {
  id: 'conexao_revogada_it-1', type: 'CONNECTION_LOST', level: 'CRITICAL',
  title: 'Autorização de Itaú revogada',
  message: 'A autorização dada a Itaú foi revogada no banco. Os dados param em 20/11/2026. Até você reconectar, saldos, alertas e respostas do HIVE sobre essa conta ficam parados.',
  due_date: '2026-12-08T12:00:00Z', action_url: '/connections',
  amount: null, context: 'Itaú · Open Finance', tag: 'RECONECTAR',
};

describe('FeedPage — conexão que parou de atualizar', () => {
  it('fica no topo, visível, mesmo com os alertas recolhidos', async () => {
    getAlerts.mockResolvedValue({ alerts: [CONEXAO_REVOGADA, ALERTA_DUPLICADO] });
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [POUPANCA] });
    renderFeed();

    const aviso = await screen.findByRole('region', { name: 'Conexões que pararam de atualizar' });
    expect(aviso.textContent).toContain('Autorização de Itaú revogada');
    expect(aviso.textContent).toContain('Os dados param em 20/11/2026');
    expect(screen.getByRole('button', { name: /Alertas/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('não se repete dentro dos alertas recolhidos', async () => {
    getAlerts.mockResolvedValue({ alerts: [CONEXAO_REVOGADA, ALERTA_DUPLICADO] });
    notificacoes.mockResolvedValue({ total: 1, by_priority: {}, notifications: [POUPANCA] });
    renderFeed();
    await screen.findByRole('region', { name: 'Conexões que pararam de atualizar' });

    const setinha = screen.getByRole('button', { name: /Alertas/ });
    expect(setinha.textContent).toContain('1');
    fireEvent.click(setinha);
    expect(screen.getAllByText('Autorização de Itaú revogada')).toHaveLength(1);
  });

  it('só com a conexão perdida o feed não diz que está vazio', async () => {
    getAlerts.mockResolvedValue({ alerts: [CONEXAO_REVOGADA] });
    renderFeed();
    expect(await screen.findByText('Autorização de Itaú revogada')).toBeTruthy();
    expect(screen.queryByText('Nenhum alerta ou oportunidade ainda')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reconectar →' })).toBeTruthy();
  });

  it('vencimento ainda distante (WARNING) continua entre os alertas', async () => {
    getAlerts.mockResolvedValue({ alerts: [{ ...CONEXAO_REVOGADA, id: 'v30', type: 'TOKEN_EXPIRY', level: 'WARNING', title: 'Conexão com Itaú vence em 20 dias' }] });
    renderFeed();
    expect(await screen.findByText('Conexão com Itaú vence em 20 dias')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Conexões que pararam de atualizar' })).toBeNull();
  });
});
