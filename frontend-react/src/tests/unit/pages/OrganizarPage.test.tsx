import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { OrganizarPage } from '../../../pages/OrganizarPage';

vi.mock('../../../api/nexa', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/nexa')>();
  return {
    ...actual,
    nexaApi: { ...actual.nexaApi, getTransactionsWindow: vi.fn(), getGoals: vi.fn(), getCards: vi.fn() },
  };
});

const { nexaApi } = await import('../../../api/nexa');
const getTransactionsWindow = nexaApi.getTransactionsWindow as unknown as ReturnType<typeof vi.fn>;
const getGoals = nexaApi.getGoals as unknown as ReturnType<typeof vi.fn>;
const getCards = nexaApi.getCards as unknown as ReturnType<typeof vi.fn>;

const t = (id: string, date: string, amount: number, category: string, description = category, account_id = 'cc') => ({
  id, date, amount, category, description, account_id, type: amount < 0 ? 'expense' : 'income',
});

// Mais recentes primeiro, como a API devolve.
const TRANSACOES = [
  t('n3', '2026-11-20', -300, 'Alimentação', 'Mercado do mês'),
  t('n2', '2026-11-10', -200, 'Transporte', 'Posto'),
  t('n1', '2026-11-05', 5000, 'Salário', 'Salário'),
  t('o1', '2026-10-15', -900, 'Moradia', 'Aluguel'),
];

function renderPagina() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/organizar']}><OrganizarPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-06T12:00:00'));
  localStorage.clear();
  localStorage.setItem('user_id', 'u1');
  getTransactionsWindow.mockResolvedValue({ transactions: TRANSACOES, total: TRANSACOES.length });
  getGoals.mockResolvedValue({ goals: [{ id: 'g1', name: 'Reserva de emergência', current_amount: 3000, target_amount: 10000 }] });
  getCards.mockResolvedValue([]);
});

afterEach(() => { vi.useRealTimers(); });

describe('OrganizarPage — gráfico', () => {
  it('abre no Mês, no mês mais recente do extrato, com o saldo desse mês', async () => {
    renderPagina();
    expect(await screen.findByText('novembro de 2026')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mês' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(/Receita R\$\s5\.000,00/)).toBeTruthy();
    expect(screen.getByText(/Gastos R\$\s500,00/)).toBeTruthy();
    // gasto por dia: o ponto do dia 10 carrega o valor do dia
    expect(screen.getByRole('img', { name: '10 de novembro: R$ 200,00' })).toBeTruthy();
  });

  it('as setas trocam o mês, e o resumo acompanha', async () => {
    renderPagina();
    await screen.findByText('novembro de 2026');
    expect((screen.getByRole('button', { name: 'Próximo mês' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Mês anterior' }));
    expect(screen.getByText('outubro de 2026')).toBeTruthy();
    expect(screen.getByText(/Gastos R\$\s900,00/)).toBeTruthy();
  });

  it('em 6 meses cada coluna é um mês; o mouse mostra o total na leitura e o clique abre o mês', async () => {
    renderPagina();
    await screen.findByText('novembro de 2026');
    fireEvent.click(screen.getByRole('button', { name: '6 meses' }));
    expect(screen.getByText('Últimos 6 meses')).toBeTruthy();
    expect(screen.getByText(/Gastos R\$\s1\.400,00/)).toBeTruthy();
    // sem mouse em cima, a leitura mostra a média dos meses do gráfico
    expect(screen.getByText('média por mês')).toBeTruthy();
    expect(screen.getByText('R$ 700,00')).toBeTruthy();   // (900 + 500) / 2 meses com gasto

    const outubro = screen.getByRole('button', { name: 'Total de outubro de 2026: R$ 900,00' });
    fireEvent.mouseEnter(outubro);
    expect(screen.getByText('Total de outubro de 2026')).toBeTruthy();
    expect(screen.getByText('R$ 900,00')).toBeTruthy();
    fireEvent.mouseLeave(outubro.parentElement!);
    expect(screen.getByText('média por mês')).toBeTruthy();

    fireEvent.click(outubro);
    expect(screen.getByRole('button', { name: 'Mês' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('outubro de 2026')).toBeTruthy();
  });

  it('o mês corrente para em hoje', async () => {
    getTransactionsWindow.mockResolvedValue({
      transactions: [t('d1', '2026-12-03', -50, 'Alimentação'), ...TRANSACOES], total: 5,
    });
    renderPagina();
    expect(await screen.findByText('dezembro de 2026')).toBeTruthy();
    expect(screen.getAllByRole('img', { name: /de dezembro:/ })).toHaveLength(6);
  });

  it('saldo negativo aparece com sinal', async () => {
    getTransactionsWindow.mockResolvedValue({ transactions: [t('x', '2026-11-02', -80, 'Lazer')], total: 1 });
    renderPagina();
    expect(await screen.findByText('−R$ 80,00')).toBeTruthy();
  });
});

describe('OrganizarPage — categorias, movimentações e metas', () => {
  it('começam fechadas e abrem ao clicar', async () => {
    renderPagina();
    await screen.findByText('novembro de 2026');
    expect(screen.queryByText('Mercado do mês')).toBeNull();
    expect(screen.queryByText('Reserva de emergência')).toBeNull();

    const categorias = screen.getByRole('button', { name: /Categorias/ });
    expect(categorias.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(categorias);
    expect(categorias.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Alimentação')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Movimentações recentes/ }));
    expect(screen.getByText('Mercado do mês')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Metas/ }));
    expect(screen.getByText('Reserva de emergência')).toBeTruthy();
    expect(screen.getByText('30%')).toBeTruthy();

    fireEvent.click(categorias);
    expect(screen.queryByText('Alimentação')).toBeNull();
  });

  it('as categorias seguem o período do gráfico', async () => {
    renderPagina();
    await screen.findByText('novembro de 2026');
    const categorias = screen.getByRole('button', { name: /Categorias/ });
    expect(categorias.textContent).toContain('em novembro');
    fireEvent.click(categorias);
    expect(screen.queryByText('Moradia')).toBeNull();   // aluguel é de outubro

    fireEvent.click(screen.getByRole('button', { name: '6 meses' }));
    expect(categorias.textContent).toContain('últimos 6 meses');
    expect(screen.getByText('Moradia')).toBeTruthy();
  });
});

describe('OrganizarPage — o que conta como gasto', () => {
  const CARTAO = { account_id: 'cartao-1', bank_name: 'Nubank', brand: 'Mastercard', level: 'GOLD', last4: '1234', credit_limit: 1000, available_credit_limit: 500 };

  it('aplicação em investimento fica fora dos gastos e aparece como investido', async () => {
    getTransactionsWindow.mockResolvedValue({
      transactions: [
        t('a', '2026-11-20', -300, 'Alimentação'),
        t('i', '2026-11-06', -1200, 'Investimentos', 'aplicacao cdb liquidez diaria'),
        t('s', '2026-11-05', 5000, 'Outros', 'credito salario'),
      ], total: 3,
    });
    renderPagina();
    expect(await screen.findByText(/Gastos R\$\s300,00/)).toBeTruthy();
    expect(screen.getByText('R$ 4.700,00')).toBeTruthy();   // saldo = receita − gastos
    expect(screen.getByText(/Investido R\$\s1\.200,00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Categorias/ }));
    expect(screen.queryByText('Investimentos')).toBeNull();
  });

  it('com as compras do cartão no extrato, o pagamento da fatura não as soma de novo', async () => {
    getCards.mockResolvedValue([CARTAO]);
    getTransactionsWindow.mockResolvedValue({
      transactions: [
        t('c', '2026-11-20', -300, 'Alimentação', 'ifood *pedido', 'cartao-1'),
        t('f', '2026-11-25', -484.85, 'Outros', 'cartao credito pagamento minimo'),
      ], total: 2,
    });
    renderPagina();
    expect(await screen.findByText(/Gastos R\$\s300,00/)).toBeTruthy();
  });

  it('cartão conectado sem compras no extrato: a fatura é o único sinal e conta', async () => {
    getCards.mockResolvedValue([CARTAO]);
    getTransactionsWindow.mockResolvedValue({
      transactions: [
        t('c', '2026-11-20', -300, 'Alimentação', 'ifood *pedido'),
        t('f', '2026-11-25', -484.85, 'Outros', 'cartao credito pagamento minimo'),
      ], total: 2,
    });
    renderPagina();
    expect(await screen.findByText(/Gastos R\$\s784,85/)).toBeTruthy();
  });

  it('sem cartão conectado, o pagamento da fatura é o único sinal desses gastos e conta', async () => {
    getTransactionsWindow.mockResolvedValue({
      transactions: [
        t('c', '2026-11-20', -300, 'Alimentação', 'ifood *pedido'),
        t('f', '2026-11-25', -484.85, 'Outros', 'cartao credito pagamento minimo'),
      ], total: 2,
    });
    renderPagina();
    expect(await screen.findByText(/Gastos R\$\s784,85/)).toBeTruthy();
  });

  it('mês sem gasto entra no gráfico com zero, sem pular no eixo', async () => {
    getTransactionsWindow.mockResolvedValue({
      transactions: [t('n', '2026-11-10', -200, 'Transporte'), t('g', '2026-08-10', -100, 'Lazer')], total: 2,
    });
    renderPagina();
    await screen.findByText('novembro de 2026');
    fireEvent.click(screen.getByRole('button', { name: '6 meses' }));
    expect(screen.getByRole('button', { name: 'Total de setembro de 2026: R$ 0,00' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Total de outubro de 2026: R$ 0,00' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Total de / })).toHaveLength(4);   // ago, set, out, nov
  });

  it('a leitura mostra a média com duas casas', async () => {
    getTransactionsWindow.mockResolvedValue({ transactions: [t('x', '2026-11-02', -100, 'Lazer')], total: 1 });
    renderPagina();
    await screen.findByText('novembro de 2026');
    expect(screen.getByText('R$ 3,33')).toBeTruthy();   // 100 / 30 dias
  });

  it('movimentações mostram o dia do lançamento, sem atraso de fuso', async () => {
    vi.stubEnv('TZ', 'America/Sao_Paulo');   // meia-noite UTC ainda é o dia anterior aqui
    try {
      getTransactionsWindow.mockResolvedValue({ transactions: [t('x', '2026-11-29', -49.68, 'Alimentação', 'ifood *hamburgueria')], total: 1 });
      renderPagina();
      await screen.findByText('novembro de 2026');
      fireEvent.click(screen.getByRole('button', { name: /Movimentações recentes/ }));
      expect(screen.getByText(/^29 de nov/)).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
