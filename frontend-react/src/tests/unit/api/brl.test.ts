import { describe, expect, it } from 'vitest';
import { brl } from '../../../api/painel';

// Intl separa "R$" do número com espaço não separável; o teste compara sem ele.
const norm = (s: string) => s.replace(/\s/g, ' ');

describe('brl', () => {
  it('zero negativo não vira "-R$ 0,00"', () => {
    expect(norm(brl(-0))).toBe('R$ 0,00');
    expect(norm(brl(-0.001))).toBe('R$ 0,00');
    expect(norm(brl(-0.004, 2))).toBe('R$ 0,00');
  });

  it('valores negativos de verdade continuam com sinal', () => {
    expect(norm(brl(-0.01))).toBe('-R$ 0,01');
    expect(norm(brl(-1234.5))).toBe('-R$ 1.234,50');
  });

  it('respeita as casas pedidas', () => {
    expect(norm(brl(9361.67, 0))).toBe('R$ 9.362');
    expect(norm(brl(-0.4, 0))).toBe('R$ 0');
  });
});
