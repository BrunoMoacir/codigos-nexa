import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { FerramentasPage } from '../../../pages/FerramentasPage';
import { ChatPage } from '../../../pages/ChatPage';
import { ROTULO_FERRAMENTA } from '../../../api/chat';
import {
  GRUPOS_DE_FERRAMENTAS, filtrarFerramentas, montarContexto, montarPergunta, type ContextoDoUsuario,
} from '../../../utils/ferramentas';
import type { ResumoExtrato } from '../../../api/painel';

vi.mock('../../../api/nexa', () => ({
  nexaApi: {
    getChatHistory: vi.fn(),
    getChatSessions: vi.fn(),
    sendChatMessage: vi.fn(),
    getCards: vi.fn(),
    getGoals: vi.fn(),
  },
}));
vi.mock('../../../api/painel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/painel')>();
  return { ...actual, painelApi: { ...actual.painelApi, resumo: vi.fn(), conexoes: vi.fn() } };
});

const { nexaApi } = await import('../../../api/nexa');
const { painelApi } = await import('../../../api/painel');
const mock = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

const USER = 'u-ferramentas';
const PERGUNTA_CARTOES = 'Qual dos meus cartões devo usar em cada tipo de compra para ganhar mais cashback e pontos?';

const RESUMO: ResumoExtrato = {
  user_id: USER, period: { start: '2025-12-01', end: '2026-11-30' }, n_transactions: 700,
  months: Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, '0')}`, income: 0, expenses: 0, net: 0 })),
  totals: { income: 120000, expenses: 96000, net: 24000, savings_rate_pct: 20 },
  by_category: [
    { category: 'Alimentação', total: 36000, count: 300, pct: 37.5 },
    { category: 'Transferências', total: 30000, count: 20, pct: 31 },
    { category: 'Moradia', total: 24000, count: 12, pct: 25 },
    { category: 'Transporte', total: 6000, count: 90, pct: 6.5 },
  ],
  data_as_of: '2026-11-30',
};
const CARTAO = {
  account_id: 'a1', bank_name: 'Nubank', brand: 'MASTERCARD', level: 'BLACK', last4: '4821',
  credit_limit: 18000, available_credit_limit: 15160, marketing_name: 'Nubank Ultravioleta',
  currency: 'BRL', captured_at: '2026-11-30',
};
const META = {
  goal_id: 'g1', user_id: USER, name: 'Reserva de emergência', goal_type: 'emergencia', target_amount: 30000,
  current_amount: 19600, target_date: '2027-06-30', status: 'ACTIVE', created_at: '2026-01-01',
};

function renderApp(inicio: string | { pathname: string; state: unknown } = '/ferramentas') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[inicio]}>
        <Routes>
          <Route path="/ferramentas" element={<FerramentasPage />} />
          <Route path="/chat" element={<ChatPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('user_id', USER);
  localStorage.setItem(`hive-session:${USER}`, 'conversa-antiga');
  mock(nexaApi.getChatHistory).mockResolvedValue([]);
  mock(nexaApi.getChatSessions).mockResolvedValue([]);
  mock(nexaApi.sendChatMessage).mockResolvedValue({ response: 'Use o Inter no mercado e o Nubank no resto.' });
  mock(nexaApi.getCards).mockResolvedValue([]);
  mock(nexaApi.getGoals).mockResolvedValue({ goals: [] });
  mock(painelApi.resumo).mockResolvedValue({ ...RESUMO, months: [], by_category: [], totals: { income: 0, expenses: 0, net: 0, savings_rate_pct: 0 } });
  mock(painelApi.conexoes).mockResolvedValue({ pluggy_configured: true, total: 0, data_source: 'none', connections: [] });
});

function contexto(): ContextoDoUsuario {
  return montarContexto({ resumo: RESUMO, cartoes: [CARTAO], metas: [META as never], bancos: ['Nubank', 'Itaú', 'Nubank'] });
}

describe('catálogo de ferramentas', () => {
  const todas = GRUPOS_DE_FERRAMENTAS.flatMap(g => g.itens);

  it('toda ferramenta do agente tem um card — e nenhum card aponta para ferramenta que não existe', () => {
    const noCatalogo = new Set(todas.map(f => f.ferramenta));
    expect([...Object.keys(ROTULO_FERRAMENTA)].filter(t => !noCatalogo.has(t))).toEqual([]);
    expect([...noCatalogo].filter(t => !(t in ROTULO_FERRAMENTA))).toEqual([]);
    expect(noCatalogo.size).toBe(todas.length);   // sem card repetido
  });

  it('toda pergunta é uma frase pronta para o agente', () => {
    for (const f of todas) expect(f.pergunta.length).toBeGreaterThan(15);
  });

  it('busca sem acento e sem caixa', () => {
    const achados = filtrarFerramentas('cartoes').flatMap(g => g.itens.map(f => f.ferramenta));
    expect(achados).toContain('get_card_optimization');
    expect(filtrarFerramentas('IMPOSTO').map(g => g.id)).toContain('impostos');
    expect(filtrarFerramentas('zzz')).toEqual([]);
  });
});

describe('pergunta com os dados do usuário', () => {
  const todas = GRUPOS_DE_FERRAMENTAS.flatMap(g => g.itens);

  it('o contexto tira média por mês e deixa transferência fora do consumo', () => {
    const c = contexto();
    expect(c.rendaMensal).toBe(10000);
    expect(c.gastoMensal).toBe(8000);
    expect(c.sobraMensal).toBe(2000);
    expect(c.categorias.map(k => k.nome)).toEqual(['Alimentação', 'Moradia', 'Transporte']);
    expect(c.bancos).toEqual(['Nubank', 'Itaú']);
  });

  it('otimizar cartões leva os cartões e os gastos por categoria', () => {
    const f = todas.find(x => x.ferramenta === 'get_card_optimization')!;
    const p = montarPergunta(f, contexto());
    expect(p).toContain('Nubank Ultravioleta (Mastercard Black, limite R$ 18.000, R$ 15.160 disponível)');
    expect(p).toContain('Alimentação (R$ 3.000)');
    expect(p).not.toContain('Transferências');
    expect(p).toMatch(/quanto eu ganharia a mais por ano/);
  });

  it('metas e sobra do mês entram onde importam', () => {
    const metas = montarPergunta(todas.find(x => x.ferramenta === 'get_goals_summary')!, contexto());
    expect(metas).toContain('Reserva de emergência (R$ 19.600 de R$ 30.000, até jun/2027)');
    expect(metas).toContain('sobram cerca de R$ 2.000 por mês');
    const simular = montarPergunta(todas.find(x => x.ferramenta === 'simulate_investment')!, contexto());
    expect(simular).toContain('Consigo guardar cerca de R$ 2.000 por mês');
  });

  it('nenhuma pergunta sai com buraco de dado, com ou sem contexto', () => {
    const vazio = montarContexto({});
    const soBanco = montarContexto({ bancos: ['Inter'] });
    for (const f of todas) {
      for (const c of [contexto(), vazio, soBanco, null]) {
        const p = montarPergunta(f, c);
        expect(p).not.toMatch(/undefined|NaN|null|R\$ —|\(\)|\s{2}/);
        expect(p.length).toBeGreaterThan(15);
      }
    }
  });

  it('sem nenhum dado, vale a pergunta genérica', () => {
    const f = todas.find(x => x.ferramenta === 'get_card_optimization')!;
    expect(montarPergunta(f, montarContexto({}))).toBe(PERGUNTA_CARTOES);
  });
});

describe('aba Ferramentas', () => {
  it('tocar numa ferramenta abre o chat e manda a pergunta ao agente', async () => {
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: /Otimizar cartões/ }));

    await waitFor(() => expect(nexaApi.sendChatMessage).toHaveBeenCalledTimes(1));
    const [usuario, mensagem, sessao] = mock(nexaApi.sendChatMessage).mock.calls[0];
    expect([usuario, mensagem]).toEqual([USER, PERGUNTA_CARTOES]);
    expect(sessao).not.toBe('conversa-antiga');                 // conversa nova
    expect(await screen.findByText('Use o Inter no mercado e o Nubank no resto.')).toBeTruthy();
    expect(screen.getByText(PERGUNTA_CARTOES)).toBeTruthy();    // a pergunta aparece como mensagem do usuário
  });

  it('com dados carregados, a pergunta enviada já leva os cartões e os gastos do usuário', async () => {
    mock(painelApi.resumo).mockResolvedValue(RESUMO);
    mock(nexaApi.getCards).mockResolvedValue([CARTAO]);
    mock(painelApi.conexoes).mockResolvedValue({ pluggy_configured: true, total: 1, data_source: 'open_finance',
      connections: [{ item_id: 'i', connector_name: 'Nubank', connected_at: null, consent_expires_estimate: null, source: 'open_finance' }] });
    renderApp();
    expect(await screen.findByText(/12 meses de extrato, 1 cartão, 1 banco/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Otimizar cartões/ }));

    await waitFor(() => expect(nexaApi.sendChatMessage).toHaveBeenCalledTimes(1));
    const mensagem = mock(nexaApi.sendChatMessage).mock.calls[0][1] as string;
    expect(mensagem).toContain('Nubank Ultravioleta');
    expect(mensagem).toContain('Alimentação (R$ 3.000)');
  });

  it('a busca filtra os cards', () => {
    renderApp();
    fireEvent.change(screen.getByLabelText('Buscar ferramenta'), { target: { value: 'juros' } });
    expect(screen.getByRole('button', { name: /Juros abusivos/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Otimizar cartões/ })).toBeNull();
  });
});

describe('chat aberto sem pergunta', () => {
  it('continua a conversa salva e não manda nada sozinho', async () => {
    renderApp('/chat');
    await waitFor(() => expect(nexaApi.getChatHistory).toHaveBeenCalled());
    expect(mock(nexaApi.getChatHistory).mock.calls[0][2]).toBe('conversa-antiga');
    await new Promise(r => setTimeout(r, 30));
    expect(nexaApi.sendChatMessage).not.toHaveBeenCalled();
  });
});
