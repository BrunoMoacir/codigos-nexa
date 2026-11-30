/**
 * Tema visual do cartão de crédito pelo emissor e pela linha do produto.
 *
 * Os cartões mais usados no Brasil, em versão ESTILIZADA: a cor e o degradê do
 * cartão de verdade, o contraste certo do texto e o nome da linha (Ultravioleta,
 * Personnalité…). Não copia arte nem logo de banco — o nome do banco continua
 * escrito em texto, como já era.
 *
 * O casamento é feito no texto "banco + nível + nome comercial", sem acento e
 * sem caixa, e a primeira regra que bate vence (as linhas premium vêm antes do
 * banco). Banco fora da lista cai num tema pelo nível (Black, Platinum, Gold)
 * ou no grafite neutro de antes.
 *
 * As cores são aproximações das cores institucionais; quando a Pluggy devolver
 * a cor do conector, ela pode substituir a daqui.
 */

export interface TemaCartao {
  /** identificador estável do tema (útil em teste e depuração) */
  id: string;
  /** valor de `background` do cartão */
  fundo: string;
  /** cor do texto principal (banco, número, bandeira) */
  texto: string;
  /** cor do texto secundário (linha, disponível, ícone de aproximação) */
  textoSuave: string;
  /** nome da linha do produto, mostrado no lugar do nível quando conhecido */
  rotulo: string | null;
  /** linha premium (Black, Ultravioleta, Personnalité…): ganha acabamento metálico escovado */
  premium: boolean;
}

export interface DadosDoCartao {
  bank_name?: string | null;
  level?: string | null;
  brand?: string | null;
  /** nome comercial do produto, quando a origem informar (ex.: Pluggy marketingName) */
  nome?: string | null;
  /** cor institucional do banco, "#RRGGBB" (Pluggy connector.primaryColor) */
  cor?: string | null;
}

// Reflexo de luz no canto superior — o mesmo de antes, em todos os temas.
const BRILHO = 'radial-gradient(120% 140% at 15% 0%, rgba(255,255,255,0.10), transparent 55%)';

const CLARO = '#F7F4EF';
const CLARO_SUAVE = 'rgba(247,244,239,0.74)';

const fundo = (...camadas: string[]) => [BRILHO, ...camadas].join(', ');
const degrade = (a: string, b: string, c: string) => `linear-gradient(135deg, ${a} 0%, ${b} 50%, ${c} 100%)`;

function tema(id: string, camadas: string[], rotulo: string | null = null,
  texto = CLARO, textoSuave = CLARO_SUAVE): TemaCartao {
  return { id, fundo: fundo(...camadas), texto, textoSuave, rotulo, premium: PREMIUM.test(id) };
}

const PREMIUM = /black|ultravioleta|personnalite|the-one|uniclass|aeternum|prime|unique|select|estilo|win|carbon|^xp$/;

const PRETO = degrade('#2F2F32', '#161618', '#050506');

interface Regra {
  banco: RegExp;
  linha?: RegExp;
  criar: () => TemaCartao;
}

// Ordem importa: linha específica antes do banco genérico.
const REGRAS: Regra[] = [
  // ── Nubank ────────────────────────────────────────────────────────────
  { banco: /\bnubank\b|\bnu pagamentos\b/, linha: /ultravioleta|black|infinite/,
    criar: () => tema('nubank-ultravioleta', [
      'radial-gradient(90% 120% at 90% 100%, rgba(130,10,209,0.45), transparent 60%)', PRETO], 'Ultravioleta') },
  { banco: /\bnubank\b|\bnu pagamentos\b/,
    criar: () => tema('nubank', [degrade('#A033E8', '#820AD1', '#560890')]) },

  // ── Itaú ──────────────────────────────────────────────────────────────
  { banco: /\bitau\b/, linha: /personnalit/,
    criar: () => tema('itau-personnalite', [degrade('#24365C', '#14223F', '#080F20')], 'Personnalité') },
  { banco: /\bitau\b/, linha: /the one/,
    criar: () => tema('itau-the-one', [PRETO], 'The One') },
  { banco: /\bitau\b/, linha: /black|infinite/,
    criar: () => tema('itau-black', [PRETO], 'Black') },
  { banco: /\bitau\b/, linha: /uniclass/,
    criar: () => tema('itau-uniclass', [degrade('#3A4D63', '#24344A', '#141F2E')], 'Uniclass') },
  { banco: /\bitau\b/,
    criar: () => tema('itau', [degrade('#F68A1F', '#EC7000', '#B35200')]) },

  // ── Bradesco e Next ───────────────────────────────────────────────────
  { banco: /\bbradesco\b/, linha: /aeternum/,
    criar: () => tema('bradesco-aeternum', [
      'radial-gradient(80% 110% at 100% 100%, rgba(201,168,92,0.28), transparent 60%)', PRETO], 'Aeternum') },
  { banco: /\bbradesco\b/, linha: /black|infinite/,
    criar: () => tema('bradesco-black', [PRETO], 'Black') },
  { banco: /\bbradesco\b/, linha: /prime/,
    criar: () => tema('bradesco-prime', [degrade('#34404F', '#1E2733', '#0E141B')], 'Prime') },
  { banco: /\bbradesco\b/,
    criar: () => tema('bradesco', [degrade('#E8213F', '#CC092F', '#8A0520')]) },
  { banco: /\bnext\b/,
    criar: () => tema('next', [
      'radial-gradient(90% 120% at 100% 0%, rgba(0,255,95,0.30), transparent 55%)', degrade('#1C1C1C', '#111111', '#050505')]) },

  // ── Santander ─────────────────────────────────────────────────────────
  { banco: /\bsantander\b/, linha: /unique|black|infinite/,
    criar: () => tema('santander-unique', [PRETO], 'Unique') },
  { banco: /\bsantander\b/, linha: /select/,
    criar: () => tema('santander-select', [
      'radial-gradient(90% 120% at 100% 100%, rgba(236,0,0,0.30), transparent 60%)', degrade('#3A3A3D', '#232325', '#111112')], 'Select') },
  { banco: /\bsantander\b/,
    criar: () => tema('santander', [degrade('#FF3B30', '#EC0000', '#A30000')]) },

  // ── Banco do Brasil (Ourocard) ────────────────────────────────────────
  { banco: /\bbanco do brasil\b|\bbb\b|\bourocard\b/, linha: /estilo/,
    criar: () => tema('bb-estilo', [degrade('#1E3B73', '#122A57', '#071737')], 'Estilo') },
  { banco: /\bbanco do brasil\b|\bbb\b|\bourocard\b/, linha: /black|infinite/,
    criar: () => tema('bb-black', [PRETO], 'Black') },
  { banco: /\bbanco do brasil\b|\bbb\b|\bourocard\b/,
    criar: () => tema('bb', [degrade('#FFE94D', '#FCD900', '#E0B400')], 'Ourocard', '#0B2A6F', 'rgba(11,42,111,0.66)') },

  // ── Caixa ─────────────────────────────────────────────────────────────
  { banco: /\bcaixa\b/,
    criar: () => tema('caixa', [
      'radial-gradient(70% 90% at 100% 100%, rgba(243,146,0,0.42), transparent 60%)', degrade('#2283D4', '#005CA9', '#003B6F')]) },

  // ── Inter ─────────────────────────────────────────────────────────────
  { banco: /\binter\b/, linha: /\bwin\b/,
    criar: () => tema('inter-win', [PRETO], 'Win') },
  { banco: /\binter\b/, linha: /black|infinite/,
    criar: () => tema('inter-black', [
      'radial-gradient(80% 110% at 100% 100%, rgba(255,122,0,0.25), transparent 60%)', PRETO], 'Black') },
  { banco: /\binter\b/,
    criar: () => tema('inter', [degrade('#FF9A3C', '#FF7A00', '#CC5A00')]) },

  // ── Digitais e investimento ───────────────────────────────────────────
  { banco: /\bc6\b/, linha: /carbon/,
    criar: () => tema('c6-carbon', [
      'repeating-linear-gradient(45deg, rgba(255,255,255,0.035) 0 2px, transparent 2px 5px)', degrade('#242424', '#141414', '#070707')], 'Carbon') },
  { banco: /\bc6\b/,
    criar: () => tema('c6', [degrade('#55565B', '#36373B', '#1E1F22')]) },
  { banco: /\bbtg\b/, linha: /black|infinite/,
    criar: () => tema('btg-black', [PRETO], 'Black') },
  { banco: /\bbtg\b/,
    criar: () => tema('btg', [degrade('#123A73', '#0B2A57', '#041735')]) },
  { banco: /\bxp\b/,
    criar: () => tema('xp', [degrade('#262626', '#121212', '#000000')]) },
  { banco: /\bmercado ?pago\b/,
    criar: () => tema('mercado-pago', [degrade('#33C3F0', '#00A6E0', '#0077B5')]) },
  { banco: /\bpicpay\b/,
    criar: () => tema('picpay', [degrade('#3FE07E', '#21C25E', '#139447')]) },
  { banco: /\bneon\b/,
    criar: () => tema('neon', [degrade('#35D6F5', '#00A8E1', '#0074B3')]) },
  { banco: /\bwill\b/,
    criar: () => tema('will-bank', [degrade('#FFEB3B', '#FFD500', '#E6B800')], null, '#141414', 'rgba(20,20,20,0.62)') },

  // ── Cooperativas e regionais ──────────────────────────────────────────
  { banco: /\bsicredi\b/,
    criar: () => tema('sicredi', [degrade('#5BBF2A', '#3FA110', '#2A7507')]) },
  { banco: /\bsicoob\b/,
    criar: () => tema('sicoob', [
      'radial-gradient(80% 110% at 100% 100%, rgba(0,174,157,0.45), transparent 60%)', degrade('#0A4B57', '#003641', '#00222A')]) },
  { banco: /\boriginal\b/,
    criar: () => tema('original', [degrade('#25C26E', '#00A859', '#007A40')]) },
  { banco: /\bbanrisul\b/,
    criar: () => tema('banrisul', [degrade('#1F73C2', '#0059A8', '#003A73')]) },
];

// Banco fora da lista: o nível ainda diz muito do visual.
const POR_NIVEL: { linha: RegExp; criar: () => TemaCartao }[] = [
  { linha: /black|infinite|signature|unique/, criar: () => tema('nivel-black', [PRETO]) },
  { linha: /platinum/, criar: () => tema('nivel-platinum', [degrade('#9A9DA3', '#6C6F75', '#45474C')]) },
  { linha: /gold/, criar: () => tema('nivel-gold', [degrade('#C49A3F', '#9A7428', '#664A14')]) },
];

// O grafite de antes — cartão sem banco reconhecido nem nível marcante.
const NEUTRO = (): TemaCartao => tema('neutro', [degrade('#45484D', '#2A2C30', '#17181B')]);

export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// ── Cor vinda do banco (Pluggy) ─────────────────────────────────────────────

/** "#RRGGBB" ou null. Revalida aqui: a cor vai para o `background` do cartão. */
export function corValida(cor?: string | null): string | null {
  return typeof cor === 'string' && /^#[0-9A-Fa-f]{6}$/.test(cor.trim()) ? cor.trim().toUpperCase() : null;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const paraHex = (c: number[]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
/** mistura a cor com branco (t > 0) ou preto (t < 0) */
const misturar = (hex: string, t: number) =>
  paraHex(rgb(hex).map((v) => (t >= 0 ? v + (255 - v) * t : v * (1 + t))));
/** luminância relativa (WCAG) — decide texto claro ou escuro */
function luminancia(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function temaDaCor(cor: string, id: string, rotulo: string | null = null): TemaCartao {
  const claro = luminancia(cor) > 0.45;
  return {
    id,
    fundo: fundo(degrade(misturar(cor, 0.16), cor, misturar(cor, -0.34))),
    texto: claro ? '#141414' : CLARO,
    textoSuave: claro ? 'rgba(20,20,20,0.66)' : CLARO_SUAVE,
    rotulo,
    premium: false,
  };
}

/**
 * Ordem de decisão:
 *  1. linha premium conhecida (Black, Personnalité…): o visual curado daqui;
 *  2. banco conhecido, linha comum: a cor oficial da Pluggy, quando houver
 *     (acompanha rebranding), senão a cor daqui;
 *  3. banco desconhecido com cartão Black/Infinite: preto, como é na vida real;
 *  4. banco desconhecido com cor da Pluggy: a cor do banco;
 *  5. nível (Platinum, Gold) ou o grafite neutro.
 */
export function temaDoCartao(cartao: DadosDoCartao): TemaCartao {
  const banco = normalizar(cartao.bank_name || '');
  const linha = normalizar(`${cartao.bank_name || ''} ${cartao.level || ''} ${cartao.nome || ''}`);
  const cor = corValida(cartao.cor);
  for (const regra of REGRAS) {
    if (regra.banco.test(banco) && (!regra.linha || regra.linha.test(linha))) {
      const curado = regra.criar();
      return cor && !curado.premium ? temaDaCor(cor, curado.id, curado.rotulo) : curado;
    }
  }
  const [black, ...outrosNiveis] = POR_NIVEL;
  if (black.linha.test(linha)) return black.criar();
  if (cor) return temaDaCor(cor, 'cor-do-banco');
  for (const nivel of outrosNiveis) {
    if (nivel.linha.test(linha)) return nivel.criar();
  }
  return NEUTRO();
}
