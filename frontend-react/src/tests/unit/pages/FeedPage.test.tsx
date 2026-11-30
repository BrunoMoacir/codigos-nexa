import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { FeedPage } from '../../../pages/FeedPage';

vi.mock('../../../api/nexa', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/nexa')>();
  return { ...actual, nexaApi: { ...actual.nexaApi, getAlerts: vi.fn() } };
});

const { nexaApi } = await import('../../../api/nexa');
const getAlerts = nexaApi.getAlerts as unknown as ReturnType<typeof vi.fn>;

const ALERTA_DUPLICADO = {
  id: 'a1', type: 'SPENDING_ANOMALY', level: 'CRITICAL', title: 'Possível cobrança em dobro',
  message: "Possível cobrança duplicada: 'ifood *pedido' R$ 98,70 — transação similar há 1 dia",
  due_date: '2026-11-30T12:00:00Z', action_url: null,
  amount: 98.7, context: 'Ifood · repetida em 1 dia', tag: 'DUPLICADA',
};

function renderFeed() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/feed']}><FeedPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('user_id', 'u1');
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
    expect(screen.getByText('Identificado este mês').parentElement?.textContent).toMatch(/R\$\s0,00/);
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
