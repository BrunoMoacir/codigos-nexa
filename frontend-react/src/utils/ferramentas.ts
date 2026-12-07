/**
 * Catálogo da aba Ferramentas: cada funcionalidade do HIVE vira uma pergunta
 * pronta para o agente. Tocar no card abre o chat numa conversa nova e manda
 * a pergunta — o agente escolhe a ferramenta (a `ferramenta` daqui é a que ele
 * deve acionar) e responde com os dados do usuário.
 *
 * Toda ferramenta do agente (ROTULO_FERRAMENTA, em api/chat.ts) tem um card
 * aqui; o teste de unidade garante que nenhuma fica de fora.
 */

import type { ResumoExtrato } from '../api/painel';
import type { CreditCard, Goal } from '../api/types';

/** O que sabemos do usuário para escrever a pergunta com os números dele. */
export interface ContextoDoUsuario {
  bancos: string[];
  cartoes: { nome: string; bandeira: string | null; nivel: string | null; limite: number | null; disponivel: number | null }[];
  /** meses de extrato no resumo */
  meses: number;
  rendaMensal: number | null;
  gastoMensal: number | null;
  /** quanto sobra por mês (renda − gasto); negativo = gasta mais do que recebe */
  sobraMensal: number | null;
  /** gasto médio por mês nas categorias de CONSUMO, maiores primeiro */
  categorias: { nome: string; mensal: number }[];
  metas: { nome: string; alvo: number; atual: number; prazo: string | null }[];
}

export interface Ferramenta {
  /** nome da ferramenta do agente que a pergunta aciona */
  ferramenta: string;
  titulo: string;
  descricao: string;
  /** pergunta genérica — usada quando ainda não há dado do usuário */
  pergunta: string;
  /** a mesma pergunta escrita com os números do usuário */
  refinar?: (c: ContextoDoUsuario) => string;
}

// ── frases com os dados do usuário (vazias quando falta o dado) ─────────────

const normalizar = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Dinheiro que só muda de lugar não é consumo — não entra no "onde eu gasto". */
const NAO_E_CONSUMO = ['investimento', 'transferencia', 'renda', 'salario', 'receita', 'rendimento', 'outros', 'sem categoria'];

const reais = (v: number) => `R$ ${Math.round(v).toLocaleString('pt-BR')}`;
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const mesAno = (iso: string | null) => {
  const m = /^(\d{4})-(\d{2})/.exec(iso || '');
  return m ? `${MESES[Number(m[2]) - 1]}/${m[1]}` : '';
};
const lista = (itens: string[]) =>
  itens.length <= 1 ? itens.join('') : `${itens.slice(0, -1).join(', ')} e ${itens[itens.length - 1]}`;
const juntar = (...partes: string[]) => partes.filter(Boolean).join(' ');

const titulo = (s: string | null) => (s ? s.charAt(0) + s.slice(1).toLowerCase() : '');

export const frase = {
  bancos: (c: ContextoDoUsuario) => (c.bancos.length ? `Tenho conta em ${lista(c.bancos)}.` : ''),
  emQuaisBancos: (c: ContextoDoUsuario) => (c.bancos.length ? ` em ${lista(c.bancos)}` : ''),
  cartoes: (c: ContextoDoUsuario) => {
    if (!c.cartoes.length) return '';
    const itens = c.cartoes.map(k => {
      const detalhes = [
        [titulo(k.bandeira), titulo(k.nivel)].filter(Boolean).join(' '),
        k.limite ? `limite ${reais(k.limite)}` : '',
        k.disponivel != null ? `${reais(k.disponivel)} disponível` : '',
      ].filter(Boolean).join(', ');
      return detalhes ? `${k.nome} (${detalhes})` : k.nome;
    });
    return `Meus cartões: ${itens.join('; ')}.`;
  },
  nomesDosCartoes: (c: ContextoDoUsuario) => lista(c.cartoes.map(k => k.nome)),
  renda: (c: ContextoDoUsuario) => {
    if (c.rendaMensal == null || c.gastoMensal == null) return '';
    const sobra = c.sobraMensal ?? 0;
    const fim = sobra > 0
      ? `sobram cerca de ${reais(sobra)} por mês`
      : sobra < 0 ? `gasto ${reais(-sobra)} a mais do que recebo por mês` : 'não sobra nada no fim do mês';
    return `Nos últimos ${c.meses} meses recebi em média ${reais(c.rendaMensal)} e gastei ${reais(c.gastoMensal)} por mês — ${fim}.`;
  },
  gastos: (c: ContextoDoUsuario, n = 5) => {
    const top = c.categorias.slice(0, n);
    return top.length
      ? `Onde mais gasto por mês: ${lista(top.map(k => `${k.nome} (${reais(k.mensal)})`))}.`
      : '';
  },
  metas: (c: ContextoDoUsuario) => {
    if (!c.metas.length) return '';
    const itens = c.metas.map(m => {
      const prazo = mesAno(m.prazo);
      return `${m.nome} (${reais(m.atual)} de ${reais(m.alvo)}${prazo ? `, até ${prazo}` : ''})`;
    });
    return `Minhas metas: ${itens.join('; ')}.`;
  },
  periodo: (c: ContextoDoUsuario) => (c.meses ? `nos últimos ${c.meses} meses` : 'no meu extrato'),
};

/** Junta os dados das telas num contexto só. Tudo opcional: falta de dado vira frase vazia. */
export function montarContexto(fontes: {
  resumo?: ResumoExtrato | null;
  cartoes?: CreditCard[] | null;
  metas?: Goal[] | null;
  bancos?: (string | null | undefined)[] | null;
}): ContextoDoUsuario {
  const r = fontes.resumo;
  const meses = r?.months?.length || 0;
  const porMes = (v: number) => (meses ? v / meses : v);
  const temExtrato = !!r && meses > 0 && (r.totals.income > 0 || r.totals.expenses > 0);
  const rendaMensal = temExtrato ? porMes(r!.totals.income) : null;
  const gastoMensal = temExtrato ? porMes(r!.totals.expenses) : null;
  const categorias = (r?.by_category || [])
    .filter(k => k.total > 0 && !NAO_E_CONSUMO.some(x => normalizar(k.category).startsWith(x)))
    .map(k => ({ nome: k.category, mensal: porMes(k.total) }))
    .sort((a, b) => b.mensal - a.mensal);
  const bancos = [...new Set((fontes.bancos || []).filter((b): b is string => !!b))];
  return {
    bancos,
    cartoes: (fontes.cartoes || []).map(k => ({
      nome: k.marketing_name || [k.bank_name, titulo(k.level ?? null)].filter(Boolean).join(' ') || 'Cartão',
      bandeira: k.brand ?? null,
      nivel: k.level ?? null,
      limite: k.credit_limit ?? null,
      disponivel: k.available_credit_limit ?? null,
    })),
    meses,
    rendaMensal,
    gastoMensal,
    sobraMensal: rendaMensal != null && gastoMensal != null ? rendaMensal - gastoMensal : null,
    categorias,
    metas: (fontes.metas || [])
      .filter(m => m.target_amount > 0)
      .map(m => ({ nome: m.name, alvo: m.target_amount, atual: m.current_amount || 0, prazo: m.target_date })),
  };
}

/** A pergunta que vai para o agente: com os dados do usuário quando houver. */
export function montarPergunta(f: Ferramenta, c?: ContextoDoUsuario | null): string {
  if (!c || !f.refinar) return f.pergunta;
  const temDado = c.bancos.length || c.cartoes.length || c.rendaMensal != null || c.metas.length;
  if (!temDado) return f.pergunta;
  const texto = f.refinar(c).replace(/\s+/g, ' ').trim();
  return texto || f.pergunta;
}

export interface GrupoDeFerramentas {
  id: string;
  titulo: string;
  itens: Ferramenta[];
}

export const GRUPOS_DE_FERRAMENTAS: GrupoDeFerramentas[] = [
  {
    id: 'cartoes',
    titulo: 'Cartões e pontos',
    itens: [
      {
        ferramenta: 'get_card_optimization',
        titulo: 'Otimizar cartões',
        descricao: 'Qual cartão usar em cada tipo de compra para ganhar mais.',
        pergunta: 'Qual dos meus cartões devo usar em cada tipo de compra para ganhar mais cashback e pontos?',
        refinar: c => juntar(frase.cartoes(c), frase.gastos(c, 6),
          'Para cada uma dessas categorias, qual dos meus cartões devo usar para ganhar mais cashback ou pontos?',
          'Considere a anuidade e o limite disponível de cada um e diga quanto eu ganharia a mais por ano com essa divisão.'),
      },
      {
        ferramenta: 'get_expert_card_analysis',
        titulo: 'Análise dos cartões',
        descricao: 'Anuidade, benefícios e se vale manter cada cartão.',
        pergunta: 'Analise meus cartões: anuidade, benefícios e se vale a pena manter cada um.',
        refinar: c => juntar(frase.cartoes(c), c.gastoMensal != null ? `Gasto em média ${reais(c.gastoMensal)} por mês.` : '',
          'Analise cada cartão: quanto pago de anuidade, quais benefícios eu realmente aproveito com esse padrão de gasto e se vale manter, trocar ou cancelar.',
          'Comece pelo cartão que mais pesa no meu bolso.'),
      },
      {
        ferramenta: 'get_transfer_promotions',
        titulo: 'Promoções de pontos',
        descricao: 'Bônus de transferência para os seus programas.',
        pergunta: 'Tem alguma promoção boa de transferência de pontos para os meus programas agora?',
        refinar: c => juntar(c.cartoes.length ? `Acumulo pontos nos cartões ${frase.nomesDosCartoes(c)}.` : '',
          'Tem alguma promoção de transferência com bônus para Livelo, Esfera, Smiles, Latam Pass ou TudoAzul agora?',
          'Diga o bônus, até quando vale e se compensa transferir.'),
      },
    ],
  },
  {
    id: 'bancos',
    titulo: 'Bancos e tarifas',
    itens: [
      {
        ferramenta: 'get_bank_cost_analysis',
        titulo: 'Raio-X de custos',
        descricao: 'Quanto você paga ao banco em tarifas e juros.',
        pergunta: 'Quanto eu pago de tarifas e juros para o banco, e onde dá para cortar?',
        refinar: c => juntar(frase.bancos(c),
          `Quanto paguei de tarifas e juros em cada banco ${frase.periodo(c)}, quais dessas cobranças dava para evitar e quanto eu economizaria por ano cortando-as?`),
      },
      {
        ferramenta: 'get_best_bank',
        titulo: 'Melhor banco para você',
        descricao: 'O banco que combina com o seu uso e quanto economizaria.',
        pergunta: 'Qual banco combina mais com o meu perfil e quanto eu economizaria trocando?',
        refinar: c => juntar(frase.bancos(c), frase.renda(c),
          'Qual banco combina mais com o meu jeito de usar o dinheiro? Compare tarifas, rendimento da conta e cartão,',
          'e diga quanto eu economizaria por ano trocando — inclusive se o melhor for ficar onde estou.'),
      },
      {
        ferramenta: 'get_portability_analysis',
        titulo: 'Portabilidade',
        descricao: 'Levar dívida ou salário para onde sai mais barato.',
        pergunta: 'Vale a pena fazer portabilidade das minhas dívidas ou do meu salário?',
        refinar: c => juntar(frase.bancos(c), frase.cartoes(c),
          'Vale a pena fazer portabilidade de alguma dívida (rotativo, cheque especial, empréstimo) ou do meu salário para pagar menos?',
          'Mostre a economia em reais e o passo a passo para pedir.'),
      },
      {
        ferramenta: 'get_negotiation_script',
        titulo: 'Negociar com o banco',
        descricao: 'Roteiro pronto para pedir redução de tarifa e juros.',
        pergunta: 'Me dá um roteiro para negociar tarifas e juros com o meu banco.',
        refinar: c => juntar(frase.bancos(c),
          `Monte um roteiro para eu negociar tarifas e juros com o banco que mais me cobrou ${frase.periodo(c)}:`,
          'o que dizer, os números da minha conta para citar e as normas do Banco Central que me apoiam.'),
      },
    ],
  },
  {
    id: 'defesa',
    titulo: 'Defesa do consumidor',
    itens: [
      {
        ferramenta: 'detect_abusive_fees',
        titulo: 'Tarifas abusivas',
        descricao: 'Cobranças acima do que o banco pode cobrar.',
        pergunta: 'Estou pagando alguma tarifa abusiva?',
        refinar: c => juntar(`Verifique ${frase.periodo(c)} das minhas contas${frase.emQuaisBancos(c)} se paguei alguma tarifa abusiva ou acima da tabela do banco.`,
          'Para cada uma, diga o valor, a data e a base legal para pedir o dinheiro de volta.'),
      },
      {
        ferramenta: 'detect_abusive_interest',
        titulo: 'Juros abusivos',
        descricao: 'Juros acima da média do mercado.',
        pergunta: 'Os juros que estou pagando são abusivos?',
        refinar: c => juntar(`Compare os juros de rotativo, cheque especial e empréstimo que paguei${frase.emQuaisBancos(c)} ${frase.periodo(c)} com a taxa média do Banco Central.`,
          'Algum está abusivo? Quanto paguei a mais e o que posso fazer?'),
      },
      {
        ferramenta: 'detect_wrongful_charges',
        titulo: 'Cobranças indevidas',
        descricao: 'Venda casada, serviço não contratado, cobrança em dobro.',
        pergunta: 'Tem alguma cobrança indevida no meu extrato?',
        refinar: c => juntar(`Procure cobranças indevidas nas minhas contas${frase.emQuaisBancos(c)} ${frase.periodo(c)}:`,
          'venda casada (seguro, título de capitalização), serviço que não contratei e cobrança em dobro.',
          'Liste com valor e data e diga como contestar cada uma.'),
      },
      {
        ferramenta: 'get_defense_analysis',
        titulo: 'Análise completa',
        descricao: 'Tudo o que o banco cobrou e não devia.',
        pergunta: 'Faça uma análise completa de defesa do consumidor das minhas contas.',
        refinar: c => juntar(`Faça uma análise completa de defesa do consumidor das minhas contas${frase.emQuaisBancos(c)} ${frase.periodo(c)}: tarifas, juros e cobranças indevidas.`,
          'Termine com o total que posso recuperar e a ordem do que fazer primeiro.'),
      },
      {
        ferramenta: 'get_evidence_dossier',
        titulo: 'Dossiê de provas',
        descricao: 'As provas organizadas para reclamar ou pedir reembolso.',
        pergunta: 'Monte um dossiê de provas das cobranças irregulares para eu reclamar.',
        refinar: c => juntar(`Monte um dossiê com as cobranças irregulares das minhas contas${frase.emQuaisBancos(c)}:`,
          'datas, valores, base legal e um texto pronto para eu reclamar no banco e no Consumidor.gov.br.'),
      },
      {
        ferramenta: 'get_forgotten_rights',
        titulo: 'Direitos esquecidos',
        descricao: 'Dinheiro que é seu e você ainda não pediu.',
        pergunta: 'Tenho algum direito esquecido ou dinheiro a receber?',
        refinar: c => juntar(frase.bancos(c), frase.renda(c),
          'Tenho algum direito esquecido ou dinheiro a receber (valores a receber no Banco Central, restituição, PIS, FGTS, seguro)?',
          'Diga o valor estimado e como pedir cada um.'),
      },
    ],
  },
  {
    id: 'investir',
    titulo: 'Investimentos e crédito',
    itens: [
      {
        ferramenta: 'get_opportunities',
        titulo: 'Radar de oportunidades',
        descricao: 'Onde o dinheiro parado renderia mais.',
        pergunta: 'Onde o meu dinheiro parado renderia mais?',
        refinar: c => {
          const reserva = c.metas.find(m => normalizar(m.nome).includes('reserva'));
          return juntar(frase.renda(c),
            reserva ? `Minha meta de reserva de emergência é ${reais(reserva.alvo)} e já tenho ${reais(reserva.atual)}.` : '',
            'Separando uma reserva de emergência, quanto do meu dinheiro está parado e onde ele renderia mais com liquidez diária?',
            'Mostre o ganho em reais por mês e o passo a passo da troca.');
        },
      },
      {
        ferramenta: 'simulate_investment',
        titulo: 'Simular investimento',
        descricao: 'CDB, LCI e Tesouro lado a lado, já com imposto.',
        pergunta: 'Simule quanto rende investir R$ 10.000 por 12 meses em CDB, LCI e Tesouro.',
        refinar: c => {
          const sobra = c.sobraMensal ?? 0;
          return sobra > 50
            ? juntar(`Consigo guardar cerca de ${reais(sobra)} por mês.`,
                'Simule quanto esse aporte mensal renderia em 12 e 24 meses no CDB, na LCI, no Tesouro Selic e na poupança, já com imposto descontado, e diga qual vale mais para mim.')
            : juntar(frase.renda(c),
                'Simule quanto rendem R$ 10.000 por 12 meses no CDB, na LCI, no Tesouro Selic e na poupança, já com imposto descontado, e diga qual vale mais para mim.');
        },
      },
      {
        ferramenta: 'get_financing_simulation',
        titulo: 'Financiar ou juntar',
        descricao: 'Financiamento, consórcio ou investir o dinheiro.',
        pergunta: 'Vale mais a pena financiar, fazer consórcio ou juntar o dinheiro?',
        refinar: c => {
          const maior = [...c.metas].sort((a, b) => b.alvo - a.alvo)[0];
          return maior
            ? juntar(`Minha meta "${maior.nome}" é de ${reais(maior.alvo)}${mesAno(maior.prazo) ? ` até ${mesAno(maior.prazo)}` : ''} e já tenho ${reais(maior.atual)}.`,
                frase.renda(c),
                'Vale mais financiar, fazer consórcio ou continuar juntando? Compare o custo total e o prazo de cada caminho.')
            : juntar(frase.renda(c), 'Vale mais financiar, fazer consórcio ou juntar o dinheiro para um bem de R$ 50.000? Compare o custo total de cada caminho.');
        },
      },
      {
        ferramenta: 'get_leverage_simulation',
        titulo: 'Alavancagem',
        descricao: 'Se compensa usar crédito para investir.',
        pergunta: 'Vale a pena usar crédito para investir? Simule a alavancagem para mim.',
        refinar: c => juntar(frase.renda(c),
          'Vale a pena usar crédito para investir no meu caso? Simule a alavancagem e mostre o que acontece se os juros subirem ou o investimento render menos.'),
      },
    ],
  },
  {
    id: 'compras',
    titulo: 'Compras',
    itens: [
      {
        ferramenta: 'get_purchase_recommendation',
        titulo: 'Compra inteligente',
        descricao: 'À vista, parcelado ou no cartão: o que sai mais barato.',
        pergunta: 'Qual é a melhor forma de pagar uma compra de R$ 3.000: à vista, parcelado ou no cartão?',
        refinar: c => juntar(frase.cartoes(c), frase.renda(c),
          'Quero fazer uma compra de R$ 3.000. Qual é a forma mais barata de pagar: PIX à vista com desconto, parcelado sem juros ou no cartão que dá mais pontos?',
          'Considere o rendimento do dinheiro enquanto as parcelas não vencem.'),
      },
      {
        ferramenta: 'get_timing_scenarios',
        titulo: 'Melhor momento',
        descricao: 'Quando fazer uma compra grande sem apertar o caixa.',
        pergunta: 'Qual é o melhor momento para eu fazer uma compra grande?',
        refinar: c => juntar(frase.renda(c), frase.metas(c),
          'Qual é o melhor momento nos próximos meses para eu fazer uma compra grande sem apertar o caixa nem atrasar as metas?'),
      },
      {
        ferramenta: 'review_recent_purchases',
        titulo: 'Compras recentes',
        descricao: 'Se você pagou da forma mais barata.',
        pergunta: 'Revise minhas compras recentes: paguei da forma mais barata?',
        refinar: c => juntar(frase.cartoes(c),
          'Revise minhas compras dos últimos 30 dias: paguei da forma mais barata? Diga quanto teria economizado e com qual cartão ou forma de pagamento.'),
      },
    ],
  },
  {
    id: 'planejar',
    titulo: 'Orçamento e metas',
    itens: [
      {
        ferramenta: 'get_financial_forecast',
        titulo: 'Previsão de caixa',
        descricao: 'Como fica o saldo nos próximos 30 dias.',
        pergunta: 'Como vai ficar o meu saldo nos próximos 30 dias?',
        refinar: c => juntar(frase.renda(c),
          'Como fica o meu saldo nos próximos 30 dias? Quais contas grandes vêm aí e existe risco de eu ficar no negativo?'),
      },
      {
        ferramenta: 'get_budget_advice',
        titulo: 'Orçamento 50/30/20',
        descricao: 'Um orçamento a partir dos seus gastos reais.',
        pergunta: 'Monte um orçamento 50/30/20 com base nos meus gastos.',
        refinar: c => juntar(frase.renda(c), frase.gastos(c, 6),
          'Monte um orçamento 50/30/20 com esses números e diga onde cortar primeiro para chegar nele.'),
      },
      {
        ferramenta: 'get_spending_alerts',
        titulo: 'Alertas de gasto',
        descricao: 'Gastos fora do padrão e cobranças repetidas.',
        pergunta: 'Tem algum gasto fora do padrão que eu deva olhar?',
        refinar: c => juntar(frase.gastos(c, 4),
          'Tem algum gasto deste mês fora do meu padrão, cobrança repetida ou assinatura que ficou mais cara?'),
      },
      {
        ferramenta: 'get_goals_summary',
        titulo: 'Metas',
        descricao: 'Como estão as metas e o que falta para chegar.',
        pergunta: 'Como estão as minhas metas e o que eu faço para chegar nelas?',
        refinar: c => juntar(frase.metas(c),
          c.sobraMensal != null ? (c.sobraMensal > 0 ? `Hoje sobram cerca de ${reais(c.sobraMensal)} por mês.` : 'Hoje não está sobrando dinheiro no fim do mês.') : '',
          'Estou no ritmo de cada meta? Quanto preciso guardar por mês em cada uma para chegar no prazo e qual devo priorizar?'),
      },
      {
        ferramenta: 'manage_goals',
        titulo: 'Nova meta',
        descricao: 'Crie uma meta ou registre um aporte, direto pelo chat.',
        pergunta: 'Quero criar uma meta financeira. Me ajude a definir o valor e o prazo.',
        refinar: c => juntar(frase.renda(c), frase.metas(c),
          'Quero criar uma meta nova. Me pergunte o nome, o valor e o prazo, diga quanto preciso guardar por mês',
          'para chegar lá com o que sobra hoje e crie a meta depois que eu confirmar.'),
      },
      {
        ferramenta: 'get_monthly_challenges',
        titulo: 'Desafios do mês',
        descricao: 'Os desafios ativos e o seu progresso.',
        pergunta: 'Quais são os meus desafios do mês e como estou indo?',
        refinar: c => juntar(frase.gastos(c, 3),
          'Quais são os meus desafios do mês, quanto falta para completar cada um e qual dica prática me ajuda a fechar?'),
      },
    ],
  },
  {
    id: 'impostos',
    titulo: 'Impostos',
    itens: [
      {
        ferramenta: 'get_fiscal_report',
        titulo: 'Relatório fiscal',
        descricao: 'IR dos investimentos e como pagar menos.',
        pergunta: 'Quanto vou pagar de imposto nos meus investimentos e como posso reduzir?',
        refinar: c => juntar(frase.renda(c),
          'Quanto vou pagar de imposto de renda nos meus investimentos se resgatar hoje, quais posições pagam mais e como reduzir (prazo da tabela regressiva, LCI/LCA, come-cotas)?'),
      },
      {
        ferramenta: 'get_fiscal_calendar',
        titulo: 'Calendário fiscal',
        descricao: 'Prazos de IRPF, DAS, IPVA e 13º.',
        pergunta: 'Quais prazos fiscais estão chegando para mim?',
        refinar: c => juntar(frase.renda(c),
          'Quais prazos fiscais vêm nos próximos 60 dias para mim (IRPF, DAS, IPVA, IPTU, 13º) e quanto devo reservar para cada um?'),
      },
    ],
  },
  {
    id: 'voce',
    titulo: 'Você',
    itens: [
      {
        ferramenta: 'get_user_profile_context',
        titulo: 'Perfil financeiro',
        descricao: 'Como o HIVE enxerga o seu dinheiro.',
        pergunta: 'Qual é o meu perfil financeiro?',
        refinar: c => juntar(frase.renda(c), frase.gastos(c, 3),
          'Qual é o meu perfil financeiro? Diga meus pontos fortes, o que mais me prejudica e uma prioridade para este mês.'),
      },
      {
        ferramenta: 'get_peer_comparison',
        titulo: 'Comparar com parecidos',
        descricao: 'Seus gastos ao lado de pessoas com perfil igual.',
        pergunta: 'Como eu me comparo com pessoas parecidas comigo?',
        refinar: c => juntar(frase.renda(c), frase.gastos(c, 5),
          'Compare com pessoas de perfil parecido: em que categorias eu gasto acima e quanto isso representa por ano?'),
      },
      {
        ferramenta: 'get_annual_wrapped',
        titulo: 'Retrospectiva do ano',
        descricao: 'O seu ano financeiro em resumo.',
        pergunta: 'Me mostra a retrospectiva do meu ano financeiro.',
        refinar: c => juntar(`Me mostra a retrospectiva dos meus últimos ${c.meses || 12} meses:`,
          'quanto entrou, quanto saiu, onde mais gastei, o que melhorou e minhas maiores conquistas.'),
      },
      {
        ferramenta: 'get_plan_info',
        titulo: 'Seu plano',
        descricao: 'O que o plano inclui e o que o próximo libera.',
        pergunta: 'O que o meu plano inclui e o que eu ganharia com o próximo?',
        refinar: c => juntar(c.bancos.length ? `Tenho ${c.bancos.length} ${c.bancos.length === 1 ? 'banco conectado' : 'bancos conectados'}.` : '',
          'O que o meu plano inclui, o que eu já uso e o que eu ganharia com o próximo plano?'),
      },
    ],
  },
];

/** Busca sem acento e sem caixa, no título, na descrição e no grupo. */
export function filtrarFerramentas(busca: string, grupos = GRUPOS_DE_FERRAMENTAS): GrupoDeFerramentas[] {
  const normalizar = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const termo = normalizar(busca.trim());
  if (!termo) return grupos;
  return grupos
    .map(g => ({
      ...g,
      itens: g.itens.filter(f => normalizar(`${g.titulo} ${f.titulo} ${f.descricao}`).includes(termo)),
    }))
    .filter(g => g.itens.length > 0);
}
