import { afterEach, describe, expect, it, vi } from 'vitest';
import { atualizarComTransicao, navegarComTransicao } from '../../../utils/transicao';

// O DOM tipa startViewTransition com um ViewTransition completo; o dublê só
// precisa do que o código usa (chamar o callback e, às vezes, `finished`).
type Doc = { startViewTransition?: unknown };

afterEach(() => {
  delete (document as unknown as Doc).startViewTransition;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function movimentoReduzido(reduz: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduz && q.includes('reduce'), media: q }));
}

describe('navegarComTransicao', () => {
  it('sem a View Transitions API, navega direto', () => {
    const navigate = vi.fn();
    navegarComTransicao(navigate, '/feed');
    expect(navigate).toHaveBeenCalledWith('/feed', undefined);
  });

  it('com a API, a navegação acontece dentro da transição — e leva o estado junto', () => {
    movimentoReduzido(false);
    const navigate = vi.fn();
    const transicao = vi.fn((cb: () => void) => cb());
    (document as unknown as Doc).startViewTransition = transicao;

    navegarComTransicao(navigate, '/chat', { state: { pergunta: 'oi' } });

    expect(transicao).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/chat', { state: { pergunta: 'oi' } });
  });

  it('quem pediu menos movimento no sistema não ganha animação de saída', () => {
    movimentoReduzido(true);
    const navigate = vi.fn();
    const transicao = vi.fn();
    (document as unknown as Doc).startViewTransition = transicao;

    navegarComTransicao(navigate, '/feed');

    expect(transicao).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/feed', undefined);
  });
});

describe('atualizarComTransicao', () => {
  it('marca o tipo no <html> durante a transição e limpa quando ela termina', async () => {
    movimentoReduzido(false);
    let durante: string | undefined;
    let terminar!: () => void;
    const finished = new Promise<void>(r => { terminar = r; });
    (document as unknown as Doc).startViewTransition = vi.fn((cb: () => void) => { durante = document.documentElement.dataset.transicao; cb(); return { finished }; });
    const atualizar = vi.fn();

    atualizarComTransicao('carteira', atualizar);

    expect(durante).toBe('carteira');
    expect(atualizar).toHaveBeenCalledTimes(1);
    terminar();
    await finished;
    await Promise.resolve();
    expect(document.documentElement.dataset.transicao).toBeUndefined();
  });

  it('sem a API, atualiza direto e não marca nada', () => {
    const atualizar = vi.fn();
    atualizarComTransicao('carteira', atualizar);
    expect(atualizar).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.transicao).toBeUndefined();
  });
});
