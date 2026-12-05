import React from 'react';
import { temaDoCartao, type DadosDoCartao } from '../../utils/temaCartao';
import { BandeiraCartao } from './BandeiraCartao';
import './cartao.css';

/**
 * O cartão de crédito no visual de carteira digital: a cor do emissor ocupa
 * o cartão inteiro e quase nada mais — banco e linha em cima à esquerda, o
 * final em cima à direita, o disponível e a bandeira embaixo. Sem chip
 * desenhado, sem número em relevo, sem enfeite.
 *
 * A faixa de cima (banco + final) é tudo o que aparece quando o cartão está
 * atrás de outro na pilha da carteira (CarteiraDeCartoes) — por isso ela é
 * autossuficiente.
 *
 * Tudo é dimensionado pela LARGURA do cartão (unidades de contêiner): o mesmo
 * componente serve à carteira (~340 px) e à pré-visualização do cadastro
 * (~240 px) com as mesmas proporções.
 */
export interface CartaoVisualProps extends DadosDoCartao {
  last4?: string | null;
  /** texto do canto inferior esquerdo (ex.: "Disponível R$ 4.180,00") */
  rodape?: string | null;
}

export const CartaoVisual: React.FC<CartaoVisualProps> = ({ bank_name, level, brand, nome, cor, last4, rodape }) => {
  const tema = temaDoCartao({ bank_name, level, brand, nome, cor });
  const estilo = { background: tema.fundo, '--cc-texto': tema.texto, '--cc-suave': tema.textoSuave } as React.CSSProperties;
  const claro = tema.texto !== '#F7F4EF';
  return (
    <div className="cv-caixa">
      <div className={`cv${tema.premium ? ' cv-premium' : ''}${claro ? ' cv-claro' : ''}`} style={estilo} data-tema={tema.id}>
        <div className="cv-topo">
          <div className="cv-emissor">
            <span className="cv-banco">{bank_name || 'Banco'}</span>
            <span className="cv-linha">{(tema.rotulo || level || 'Crédito').toUpperCase()}</span>
          </div>
          <span className="cv-final" aria-label={`Final ${last4 || 'não informado'}`}>
            <span aria-hidden="true">•••• </span><span>{last4 || '····'}</span>
          </span>
        </div>

        <div className="cv-base">
          <span className="cv-rodape">{rodape || ''}</span>
          <span className="cv-bandeira"><BandeiraCartao brand={brand} cor={tema.texto} /></span>
        </div>
      </div>
    </div>
  );
};
