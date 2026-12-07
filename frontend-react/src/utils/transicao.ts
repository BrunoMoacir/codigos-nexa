import { flushSync } from 'react-dom';
import type { NavigateFunction, NavigateOptions, To } from 'react-router-dom';

type DocumentoComTransicao = Document & {
  startViewTransition?: (atualizar: () => void) => { finished?: Promise<unknown> } | undefined;
};

/** Quem pediu menos movimento no sistema não ganha animação de saída. */
export function preferePoucoMovimento(): boolean {
  try {
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Navega com a transição de página do Dossiê: a folha atual sobe e some
 * (View Transitions API) enquanto a nova é impressa por baixo (animação de
 * entrada do AppShell). Sem a API — Safari antigo, testes — navega direto e
 * só a entrada anima.
 *
 * O `flushSync` é o que a API exige: o DOM novo precisa estar pronto quando o
 * callback volta, senão a captura da página nova sai vazia.
 */
export function navegarComTransicao(navigate: NavigateFunction, destino: To, opcoes?: NavigateOptions): void {
  const doc = document as DocumentoComTransicao;
  // Folha nova começa do topo: o roteador não volta a rolagem sozinho, e a
  // tela abria na altura em que a anterior estava.
  const irAoTopo = () => {
    try { window.scrollTo({ top: 0, left: 0 }); } catch { /* ambiente sem rolagem (testes) */ }
  };
  if (typeof doc.startViewTransition !== 'function' || preferePoucoMovimento()) {
    navigate(destino, opcoes);
    irAoTopo();
    return;
  }
  doc.startViewTransition(() => {
    flushSync(() => navigate(destino, opcoes));
    irAoTopo();
  });
}

/**
 * Atualiza o estado dentro de uma View Transition marcada com um tipo
 * (`<html data-transicao="tipo">`), para o CSS animar essa troca do seu
 * jeito — a carteira de cartões usa "carteira": a página fica parada e só os
 * cartões deslizam. Sem a API, ou com movimento reduzido, atualiza direto.
 */
export function atualizarComTransicao(tipo: string, atualizar: () => void): void {
  const doc = document as DocumentoComTransicao;
  if (typeof doc.startViewTransition !== 'function' || preferePoucoMovimento()) {
    atualizar();
    return;
  }
  const raiz = document.documentElement;
  const limpar = () => { delete raiz.dataset.transicao; };
  raiz.dataset.transicao = tipo;
  try {
    const transicao = doc.startViewTransition(() => flushSync(atualizar));
    if (transicao?.finished) transicao.finished.then(limpar, limpar);
    else limpar();
  } catch {
    limpar();
    atualizar();
  }
}
