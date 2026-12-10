import React from 'react';
import { normalizar } from '../../utils/temaCartao';

/**
 * A bandeira no canto do cartão. Mastercard pelo símbolo dos dois círculos;
 * as demais pelo nome, no estilo em que aparecem impressas no cartão.
 *
 * Os tamanhos são em `em`: quem usa define o `font-size` do contêiner e a
 * bandeira acompanha (o CartaoVisual escala tudo pela largura do cartão).
 * `cor` é a cor do texto do tema (escura nos cartões claros).
 */
export const BandeiraCartao: React.FC<{ brand?: string | null; cor: string }> = ({ brand, cor }) => {
  const b = normalizar(brand || '');
  const base: React.CSSProperties = { color: cor, lineHeight: 1, whiteSpace: 'nowrap', fontFamily: 'inherit', display: 'block' };

  if (b.includes('master')) {
    return (
      <svg style={{ width: '2.55em', height: '1.58em', display: 'block' }} viewBox="0 0 66 41" aria-label="Mastercard" role="img">
        <circle cx="20.5" cy="20.5" r="20" fill="#EB001B" />
        <circle cx="45.5" cy="20.5" r="20" fill="#F79E1B" />
        <path d="M33 4.9a20 20 0 0 1 0 31.2 20 20 0 0 1 0-31.2z" fill="#FF5F00" />
      </svg>
    );
  }
  if (b.includes('visa')) {
    return <span style={{ ...base, fontSize: '1.32em', fontWeight: 900, fontStyle: 'italic', letterSpacing: '0.01em' }}>VISA</span>;
  }
  if (b === 'elo' || b.startsWith('elo ')) {
    return <span style={{ ...base, fontSize: '1.42em', fontWeight: 900, letterSpacing: '-0.03em' }}>elo</span>;
  }
  if (b.includes('american') || b.includes('amex')) {
    return (
      <span style={{ ...base, fontSize: '0.5em', fontWeight: 800, letterSpacing: '0.08em', textAlign: 'center',
        border: `0.16em solid ${cor}`, borderRadius: '0.35em', padding: '0.35em 0.45em' }}>
        AMERICAN<br />EXPRESS
      </span>
    );
  }
  if (b.includes('hiper')) {
    return <span style={{ ...base, fontSize: '1.02em', fontWeight: 800, fontStyle: 'italic' }}>Hipercard</span>;
  }
  return <span style={{ ...base, fontSize: '1em', fontWeight: 800, fontStyle: 'italic', letterSpacing: '0.02em' }}>
    {(brand || 'Cartão').toUpperCase()}
  </span>;
};
