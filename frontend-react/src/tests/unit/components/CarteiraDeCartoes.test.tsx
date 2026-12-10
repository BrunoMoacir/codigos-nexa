import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { CarteiraDeCartoes, type CartaoNaCarteira } from '../../../components/cartao/CarteiraDeCartoes';

const NUBANK: CartaoNaCarteira = {
  bank_name: 'Nubank', level: 'BLACK', brand: 'MASTERCARD', last4: '4821', nome: 'Nubank Ultravioleta',
  credit_limit: 18000, available_credit_limit: 15160,
  balance_close_date: '2026-12-03T03:00:00.000Z', balance_due_date: '2026-12-10T03:00:00.000Z',
};
const INTER: CartaoNaCarteira = {
  bank_name: 'Inter', level: 'GOLD', brand: 'MASTERCARD', last4: '7710', nome: 'Inter Mastercard Gold',
  credit_limit: 6500, available_credit_limit: 5320,
};

const botoes = () => within(screen.getByRole('list', { name: 'Seus cartões' })).getAllByRole('button');
const frente = () => screen.getByRole('button', { pressed: true });

describe('CarteiraDeCartoes', () => {
  it('empilha os cartões com o primeiro na frente e os números dele ao lado', () => {
    render(<CarteiraDeCartoes cartoes={[NUBANK, INTER]} />);
    expect(botoes()).toHaveLength(2);
    expect(frente().getAttribute('aria-label')).toBe('Nubank Ultravioleta, final 4821');
    // o da frente fica por último na pilha: é o que aparece inteiro
    expect(botoes()[1]).toBe(frente());

    expect(screen.getByText('Limite').parentElement?.textContent).toMatch(/R\$\s18\.000,00/);
    expect(screen.getByText('Disponível').parentElement?.textContent).toMatch(/R\$\s15\.160,00/);
    expect(screen.getByText('Usado').parentElement?.textContent).toMatch(/R\$\s2\.840,00 · 16%/);
    expect(screen.getByText('Fatura').parentElement?.textContent).toMatch(/fecha 03\/12 · vence 10\/12/);
    expect(screen.getByRole('img', { name: '16% do limite usado' })).toBeTruthy();
  });

  it('tocar num cartão de trás traz ele para a frente', () => {
    render(<CarteiraDeCartoes cartoes={[NUBANK, INTER]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Inter Mastercard Gold, final 7710' }));
    expect(frente().getAttribute('aria-label')).toBe('Inter Mastercard Gold, final 7710');
    expect(screen.getByText('Inter Mastercard Gold', { selector: '.cw-nome' })).toBeTruthy();
    expect(screen.getByText('Limite').parentElement?.textContent).toMatch(/R\$\s6\.500,00/);
    expect(screen.queryByText('Fatura')).toBeNull();   // sem datas, sem a linha
  });

  it('sem cartões, só o botão de adicionar', () => {
    const adicionar = vi.fn();
    render(<CarteiraDeCartoes cartoes={[]} onAdicionar={adicionar} />);
    expect(screen.queryByRole('list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '+ Adicionar cartão' }));
    expect(adicionar).toHaveBeenCalledTimes(1);
  });
});
