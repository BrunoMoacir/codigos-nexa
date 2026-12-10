import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ProfilePage } from '../../../pages/ProfilePage';

vi.mock('../../../api/conta', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/conta')>();
  return {
    ...actual,
    contaApi: {
      ...actual.contaApi,
      assinatura: vi.fn().mockResolvedValue({ plan: 'total' }),
      preferencias: vi.fn().mockResolvedValue({
        notification_channels: ['in_app'], notification_frequency: 'daily', digest_time: '07:00',
      }),
      excluirDados: vi.fn().mockResolvedValue({}),
    },
  };
});
vi.mock('../../../api/painel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/painel')>();
  return { ...actual, painelApi: { ...actual.painelApi, conexoes: vi.fn().mockResolvedValue({ data_source: 'open_finance', total: 2 }) } };
});
vi.mock('../../../pwa/push', () => ({
  getPushState: vi.fn().mockResolvedValue('unsupported'),
  subscribeToPush: vi.fn(), unsubscribeFromPush: vi.fn(),
}));

const { contaApi, FRASE_DE_EXCLUSAO } = await import('../../../api/conta');

function renderPagina() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/profile']}><ProfilePage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('user_id', 'u1');
  localStorage.setItem('user_email', 'ana@exemplo.com');
});

describe('ProfilePage — excluir conta', () => {
  it('fica recolhido até pedir, e só exclui com a frase digitada', async () => {
    renderPagina();
    expect(await screen.findByText('total')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Excluir definitivamente' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Excluir…' }));
    const excluir = screen.getByRole('button', { name: 'Excluir definitivamente' }) as HTMLButtonElement;
    expect(excluir.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Frase de confirmação'), { target: { value: 'excluir' } });
    expect(excluir.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Frase de confirmação'), { target: { value: FRASE_DE_EXCLUSAO } });
    expect(excluir.disabled).toBe(false);
    fireEvent.click(excluir);
    await waitFor(() => expect(contaApi.excluirDados).toHaveBeenCalledWith('u1', FRASE_DE_EXCLUSAO));
  });

  it('cancelar recolhe a confirmação', async () => {
    renderPagina();
    fireEvent.click(await screen.findByRole('button', { name: 'Excluir…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByLabelText('Frase de confirmação')).toBeNull();
  });
});

describe('ProfilePage — modo demonstração', () => {
  it('a chave liga e desliga, com o estado anunciado', async () => {
    renderPagina();
    const chave = await screen.findByRole('switch', { name: 'Modo demonstração' });
    expect(chave.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(chave);
    expect(chave.getAttribute('aria-checked')).toBe('true');
  });
});
