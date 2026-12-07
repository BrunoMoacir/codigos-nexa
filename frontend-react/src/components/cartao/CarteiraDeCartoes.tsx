import React, { useState } from 'react';
import type { DadosDoCartao } from '../../utils/temaCartao';
import { atualizarComTransicao } from '../../utils/transicao';
import { CartaoVisual } from './CartaoVisual';
import './cartao.css';

/**
 * Os cartões empilhados como numa carteira digital: o da frente aparece
 * inteiro, os de trás só pela faixa de cima (banco + final). Tocar numa faixa
 * traz aquele cartão para a frente — com a View Transitions API, ele desliza
 * para o lugar; sem ela, a troca é instantânea. Ao lado, os números do cartão
 * da frente.
 */
export interface CartaoNaCarteira extends DadosDoCartao {
  last4?: string | null;
  credit_limit?: number | null;
  available_credit_limit?: number | null;
  balance_close_date?: string | null;
  balance_due_date?: string | null;
}

interface Props {
  cartoes: CartaoNaCarteira[];
  onAdicionar?: () => void;
}

const reais = (v: number) => `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function diaMes(iso?: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}` : '';
}

const nomeDoCartao = (c: CartaoNaCarteira) =>
  c.nome || [c.bank_name, c.level ? c.level.charAt(0) + c.level.slice(1).toLowerCase() : ''].filter(Boolean).join(' ') || 'Cartão';

export const CarteiraDeCartoes: React.FC<Props> = ({ cartoes, onAdicionar }) => {
  const [escolhido, setEscolhido] = useState(0);
  const frente = Math.min(escolhido, Math.max(cartoes.length - 1, 0));

  // A troca é marcada como "carteira" para o CSS: a página fica parada e só
  // os cartões deslizam (styles/globals.css).
  const trazerParaFrente = (i: number) => {
    if (i === frente) return;
    atualizarComTransicao('carteira', () => setEscolhido(i));
  };

  // Os de trás na ordem original; o da frente por último, inteiro.
  const ordem = cartoes.map((_, i) => i).filter(i => i !== frente);
  if (cartoes.length) ordem.push(frente);
  const atual = cartoes[frente];

  const limite = atual?.credit_limit ?? null;
  const disponivel = atual?.available_credit_limit ?? null;
  const usado = limite != null && disponivel != null ? Math.max(limite - disponivel, 0) : null;
  const pctUsado = usado != null && limite ? Math.min(Math.round((usado / limite) * 100), 100) : null;
  const fecha = diaMes(atual?.balance_close_date);
  const vence = diaMes(atual?.balance_due_date);

  return (
    <div className="cw">
      <div className="cw-coluna">
        {cartoes.length > 0 && (
          <ul className="cw-pilha" aria-label="Seus cartões">
            {ordem.map(i => {
              const c = cartoes[i];
              const naFrente = i === frente;
              return (
                <li key={i} className={`cw-item${naFrente ? ' frente' : ''}`}
                  style={{ viewTransitionName: `cw-cartao-${i}` } as React.CSSProperties}>
                  <button type="button" className="cw-botao" aria-pressed={naFrente}
                    aria-label={`${nomeDoCartao(c)}, final ${c.last4 || 'não informado'}`}
                    onClick={() => trazerParaFrente(i)}>
                    <CartaoVisual bank_name={c.bank_name} level={c.level} brand={c.brand} nome={c.nome} cor={c.cor}
                      last4={c.last4} rodape={disponivel != null && naFrente ? `Disponível ${reais(disponivel)}` : ''} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {onAdicionar && (
          <button type="button" className="cw-adicionar" onClick={onAdicionar}>+ Adicionar cartão</button>
        )}
      </div>

      {atual && (
        <div className="cw-detalhe" aria-live="polite">
          <div className="cw-nome">{nomeDoCartao(atual)}</div>
          <dl className="cw-linhas">
            {limite != null && <div className="cw-linha"><dt>Limite</dt><dd>{reais(limite)}</dd></div>}
            {disponivel != null && <div className="cw-linha"><dt>Disponível</dt><dd>{reais(disponivel)}</dd></div>}
            {usado != null && (
              <div className="cw-linha"><dt>Usado</dt><dd>{reais(usado)}{pctUsado != null ? ` · ${pctUsado}%` : ''}</dd></div>
            )}
            {(fecha || vence) && (
              <div className="cw-linha"><dt>Fatura</dt>
                <dd>{[fecha && `fecha ${fecha}`, vence && `vence ${vence}`].filter(Boolean).join(' · ')}</dd></div>
            )}
          </dl>
          {pctUsado != null && (
            <div className="cw-uso" role="img" aria-label={`${pctUsado}% do limite usado`}><span style={{ width: `${pctUsado}%` }} /></div>
          )}
        </div>
      )}
    </div>
  );
};
