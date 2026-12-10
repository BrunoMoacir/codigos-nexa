import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CartaoVisual } from '../../../components/cartao/CartaoVisual';

describe('CartaoVisual', () => {
  it('cartão de carteira: cor do emissor, banco, linha, final, disponível e bandeira — e nada mais', () => {
    const { container } = render(
      <CartaoVisual bank_name="Nubank" level="Black" brand="Mastercard" last4="4821" rodape="Disponível R$ 15.160,00" />,
    );
    const cartao = container.querySelector('.cv')!;
    expect(cartao.getAttribute('data-tema')).toBe('nubank-ultravioleta');
    expect(cartao.classList.contains('cv-premium')).toBe(true);
    expect(screen.getByText('Nubank')).toBeTruthy();
    expect(screen.getByText('ULTRAVIOLETA')).toBeTruthy();
    expect(screen.getByText('4821')).toBeTruthy();
    expect(screen.getByText('Disponível R$ 15.160,00')).toBeTruthy();
    expect(screen.getByLabelText('Mastercard')).toBeTruthy();
    expect(screen.getByLabelText('Final 4821')).toBeTruthy();
    // visual minimalista: sem chip desenhado, sem símbolo de aproximação, sem número em relevo
    expect(container.querySelector('.cv-chip')).toBeNull();
    expect(screen.queryByLabelText('Pagamento por aproximação')).toBeNull();
    expect(container.querySelector('.cv-numero')).toBeNull();
  });

  it('cartão claro (Banco do Brasil) usa texto escuro e não é premium', () => {
    const { container } = render(<CartaoVisual bank_name="Banco do Brasil" level="Gold" brand="Elo" last4="1444" />);
    const cartao = container.querySelector('.cv') as HTMLElement;
    expect(cartao.classList.contains('cv-claro')).toBe(true);
    expect(cartao.classList.contains('cv-premium')).toBe(false);
    expect(cartao.style.getPropertyValue('--cc-texto')).toBe('#0B2A6F');
    expect(screen.getByText('OUROCARD')).toBeTruthy();
    expect(screen.getByText('elo')).toBeTruthy();
  });

  it('sem final informado mostra o marcador, sem quebrar', () => {
    render(<CartaoVisual bank_name="Banco Qualquer" level="Standard" brand="Visa" />);
    expect(screen.getByText('····')).toBeTruthy();
    expect(screen.getByText('VISA')).toBeTruthy();
  });
});
