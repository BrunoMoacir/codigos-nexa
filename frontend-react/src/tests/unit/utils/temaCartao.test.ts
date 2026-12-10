import { describe, expect, it } from 'vitest';
import { corValida, temaDoCartao } from '../../../utils/temaCartao';

const id = (bank_name: string, level?: string, nome?: string) => temaDoCartao({ bank_name, level, nome }).id;

describe('temaDoCartao', () => {
  it('reconhece os emissores mais usados', () => {
    expect(id('Nubank')).toBe('nubank');
    expect(id('Itaú')).toBe('itau');
    expect(id('ITAU UNIBANCO S.A.')).toBe('itau');
    expect(id('Bradesco')).toBe('bradesco');
    expect(id('Santander')).toBe('santander');
    expect(id('Banco do Brasil')).toBe('bb');
    expect(id('Caixa Econômica')).toBe('caixa');
    expect(id('Banco Inter')).toBe('inter');
    expect(id('C6 Bank')).toBe('c6');
    expect(id('Mercado Pago')).toBe('mercado-pago');
    expect(id('PicPay')).toBe('picpay');
    expect(id('BTG Pactual')).toBe('btg');
    expect(id('XP Investimentos')).toBe('xp');
  });

  it('linha premium vence o banco', () => {
    expect(id('Nubank', 'Black')).toBe('nubank-ultravioleta');
    expect(id('Nubank', 'Platinum', 'Nubank Ultravioleta')).toBe('nubank-ultravioleta');
    expect(id('Itaú Personnalité', 'Infinite')).toBe('itau-personnalite');
    expect(id('Itaú', 'Black')).toBe('itau-black');
    expect(id('Itaú', 'Infinite', 'The One')).toBe('itau-the-one');
    expect(id('Bradesco', 'Infinite', 'Aeternum')).toBe('bradesco-aeternum');
    expect(id('Bradesco Prime')).toBe('bradesco-prime');
    expect(id('Santander', 'Platinum', 'Santander Select')).toBe('santander-select');
    expect(id('Banco Inter', 'Black')).toBe('inter-black');
    expect(id('C6 Bank', 'Carbon')).toBe('c6-carbon');
  });

  it('mostra o nome da linha quando conhecido', () => {
    expect(temaDoCartao({ bank_name: 'Nubank', level: 'BLACK' }).rotulo).toBe('Ultravioleta');
    expect(temaDoCartao({ bank_name: 'Itaú Personnalité' }).rotulo).toBe('Personnalité');
    expect(temaDoCartao({ bank_name: 'Nubank', level: 'Gold' }).rotulo).toBeNull();
  });

  it('cartão claro usa texto escuro', () => {
    const bb = temaDoCartao({ bank_name: 'Banco do Brasil', level: 'Gold' });
    expect(bb.texto).toBe('#0B2A6F');
    expect(temaDoCartao({ bank_name: 'Will Bank' }).texto).toBe('#141414');
    expect(temaDoCartao({ bank_name: 'Nubank' }).texto).not.toBe('#0B2A6F');
  });

  it('não confunde nomes parecidos', () => {
    expect(id('Intermedium Corretora')).not.toBe('inter');
    expect(id('Nuvem Pagamentos')).not.toBe('nubank');
    expect(id('Caixinha Cooperativa')).not.toBe('caixa');
  });

  it('banco fora da lista cai no tema do nível, ou no grafite de antes', () => {
    expect(id('Banco Qualquer', 'Black')).toBe('nivel-black');
    expect(id('Banco Qualquer', 'Platinum')).toBe('nivel-platinum');
    expect(id('Banco Qualquer', 'Gold')).toBe('nivel-gold');
    expect(id('Banco Qualquer', 'Standard')).toBe('neutro');
    expect(temaDoCartao({}).id).toBe('neutro');
  });
});

describe('cor do banco e nome comercial vindos da Pluggy', () => {
  it('banco desconhecido usa a cor do banco', () => {
    const t = temaDoCartao({ bank_name: 'Banco Novo', level: 'Gold', cor: '#1A7F5A' });
    expect(t.id).toBe('cor-do-banco');
    expect(t.fundo).toContain('#1A7F5A');
  });

  it('cor clara ganha texto escuro; cor escura, texto claro', () => {
    expect(temaDoCartao({ bank_name: 'Banco Novo', cor: '#FFE600' }).texto).toBe('#141414');
    expect(temaDoCartao({ bank_name: 'Banco Novo', cor: '#0A2A6B' }).texto).not.toBe('#141414');
  });

  it('banco conhecido em linha comum segue a cor oficial; linha premium mantém o visual curado', () => {
    const itau = temaDoCartao({ bank_name: 'Itaú', level: 'Gold', cor: '#EC7001' });
    expect(itau.id).toBe('itau');
    expect(itau.fundo).toContain('#EC7001');
    const ultra = temaDoCartao({ bank_name: 'Nubank', level: 'Black', cor: '#820AD1' });
    expect(ultra.id).toBe('nubank-ultravioleta');
    expect(ultra.fundo).not.toContain('#820AD1');
  });

  it('cartão Black de banco desconhecido continua preto, mesmo com cor', () => {
    expect(temaDoCartao({ bank_name: 'Banco Novo', level: 'Black', cor: '#1A7F5A' }).id).toBe('nivel-black');
  });

  it('o nome comercial revela a linha mesmo com o banco genérico', () => {
    expect(temaDoCartao({ bank_name: 'Itaú', level: 'Infinite', nome: 'Itaú Personnalité Visa Infinite', cor: '#EC7000' }).id)
      .toBe('itau-personnalite');
  });

  it('cor inválida é ignorada e nunca vira CSS', () => {
    const t = temaDoCartao({ bank_name: 'Banco Novo', level: 'Standard', cor: 'red; background: url(https://evil.example/x)' });
    expect(t.id).toBe('neutro');
    expect(t.fundo).not.toContain('url(');
    expect(corValida('#12345')).toBeNull();
    expect(corValida('#abcdef')).toBe('#ABCDEF');
  });
});
