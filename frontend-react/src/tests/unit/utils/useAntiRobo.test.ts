import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AntiRobo } from '../../../hooks/useAntiRobo';

/** O módulo lê a site key ao carregar: cada cenário importa de novo. */
async function carregar(siteKey: string) {
  vi.resetModules();
  vi.stubEnv('VITE_TURNSTILE_SITE_KEY', siteKey);
  return import('../../../hooks/useAntiRobo');
}

/** Monta o hook e, se ativo, entrega o <div> onde a tela desenharia o widget. */
function montar(useAntiRobo: (acao: string) => AntiRobo, acao: string) {
  const r = renderHook(() => useAntiRobo(acao));
  if (r.result.current.ativo) {
    act(() => r.result.current.ref(document.createElement('div')));
  }
  return { ...r, ar: () => r.result.current };
}

describe('useAntiRobo', () => {
  let opcoes: Record<string, unknown> | null;
  const turnstile = {
    render: vi.fn((_el: HTMLElement, o: Record<string, unknown>) => {
      opcoes = o;
      return 'w1';
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  };

  beforeEach(() => {
    opcoes = null;
    vi.clearAllMocks();
    window.turnstile = turnstile;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete window.turnstile;
  });

  it('sem site key não desenha nada e não segura o envio', async () => {
    const { useAntiRobo, cabecalhoAntiRobo } = await carregar('');
    const { ar } = montar(useAntiRobo, 'register');
    expect(ar().ativo).toBe(false);
    await expect(ar().aguardarToken()).resolves.toBeNull();
    expect(cabecalhoAntiRobo(null)).toEqual({});
    expect(turnstile.render).not.toHaveBeenCalled();
  });

  it('desenha com a ação do formulário e entrega o token a quem espera', async () => {
    const { useAntiRobo, cabecalhoAntiRobo } = await carregar('site-key-teste');
    const { ar } = montar(useAntiRobo, 'forgot_password');
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
    expect(opcoes).toMatchObject({
      sitekey: 'site-key-teste',
      action: 'forgot_password',
      appearance: 'interaction-only',
    });

    const pendente = ar().aguardarToken();
    act(() => (opcoes!.callback as (t: string) => void)('tok-1'));
    await expect(pendente).resolves.toBe('tok-1');
    expect(cabecalhoAntiRobo('tok-1')).toEqual({ 'X-Turnstile-Token': 'tok-1' });
  });

  it('o token é de uso único: resetar descarta e pede outro', async () => {
    const { useAntiRobo } = await carregar('site-key-teste');
    const { ar } = montar(useAntiRobo, 'register');
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalled());
    act(() => (opcoes!.callback as (t: string) => void)('tok-1'));
    await expect(ar().aguardarToken()).resolves.toBe('tok-1');

    ar().resetar();
    expect(turnstile.reset).toHaveBeenCalledWith('w1');
    await expect(ar().aguardarToken(20)).resolves.toBeNull();
  });

  it('remove o widget ao sair da tela', async () => {
    const { useAntiRobo } = await carregar('site-key-teste');
    const { unmount } = montar(useAntiRobo, 'register');
    await vi.waitFor(() => expect(turnstile.render).toHaveBeenCalled());
    unmount();
    expect(turnstile.remove).toHaveBeenCalledWith('w1');
  });
});
