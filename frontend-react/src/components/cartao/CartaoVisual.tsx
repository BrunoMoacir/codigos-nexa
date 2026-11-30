import React, { useId } from 'react';
import { temaDoCartao, type DadosDoCartao } from '../../utils/temaCartao';
import { BandeiraCartao } from './BandeiraCartao';
import './cartao.css';

/**
 * O cartão de crédito desenhado como o de verdade, na versão estilizada:
 * cor e degradê do emissor, nome da linha, chip EMV com os contatos, símbolo
 * de aproximação, número em relevo e a bandeira. As linhas premium ganham
 * acabamento metálico escovado.
 *
 * Tudo é dimensionado pela LARGURA do cartão (unidades de contêiner): o mesmo
 * componente serve à fileira de Organização (~300 px) e à pré-visualização do
 * cadastro (~240 px) com as mesmas proporções. Quem usa só define a largura.
 *
 * Layout da referência da Beatriz: nome + linha em cima à esquerda, aproximação
 * em cima à direita, chip, número grande, rodapé + bandeira embaixo.
 */
export interface CartaoVisualProps extends DadosDoCartao {
  last4?: string | null;
  /** texto do canto inferior esquerdo (ex.: "Disponível R$ 4.180,00") */
  rodape?: string | null;
}

const Chip: React.FC = () => {
  const id = useId().replace(/:/g, '');
  return (
    <svg className="cv-chip" viewBox="0 0 50 38" aria-hidden="true">
      <defs>
        <linearGradient id={`ouro${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F6E7AE" />
          <stop offset="0.42" stopColor="#D9B565" />
          <stop offset="0.7" stopColor="#C29A48" />
          <stop offset="1" stopColor="#9C7A33" />
        </linearGradient>
      </defs>
      <rect x="0.6" y="0.6" width="48.8" height="36.8" rx="7" fill={`url(#ouro${id})`} stroke="rgba(60,40,5,0.35)" strokeWidth="0.8" />
      <g fill="none" stroke="rgba(92,64,14,0.5)" strokeWidth="1.1" strokeLinecap="round">
        <path d="M1 13h14M1 25h14M35 13h14M35 25h14" />
        <path d="M15 7.5v23M35 7.5v23" />
        <path d="M15 7.5h20M15 30.5h20" />
        <path d="M25 1v6.5M25 30.5V37" />
      </g>
      <rect x="0.6" y="0.6" width="48.8" height="18" rx="7" fill="rgba(255,255,255,0.18)" />
    </svg>
  );
};

const Aproximacao: React.FC = () => (
  <svg className="cv-nfc" viewBox="0 0 24 24" aria-label="Pagamento por aproximação" role="img">
    <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M7.2 8.6a5 5 0 0 1 0 6.8" />
      <path d="M10.4 6.2a8.6 8.6 0 0 1 0 11.6" />
      <path d="M13.6 3.8a12.2 12.2 0 0 1 0 16.4" />
      <path d="M16.8 1.6a15.6 15.6 0 0 1 0 20.8" />
    </g>
  </svg>
);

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
          <Aproximacao />
        </div>

        <Chip />

        <div className="cv-numero" aria-label={`Final ${last4 || 'não informado'}`}>
          <span>••••</span><span>••••</span><span>••••</span><span>{last4 || '····'}</span>
        </div>

        <div className="cv-base">
          <span className="cv-rodape">{rodape || ''}</span>
          <span className="cv-bandeira"><BandeiraCartao brand={brand} cor={tema.texto} /></span>
        </div>
      </div>
    </div>
  );
};
