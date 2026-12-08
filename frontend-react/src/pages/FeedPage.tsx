import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { nexaApi } from '../api/nexa';
import { feedApi } from '../api/feed';
import { estrategiasApi } from '../api/estrategias';
import { painelApi } from '../api/painel';
import { isDemoMode } from '../utils/demoMode';
import { navegarComTransicao } from '../utils/transicao';
import { fmtBRL, montarFeed, totaisDoFeed, type FeedCard } from '../utils/montarFeed';

/* Identidade Dossiê, versão mínima (tokens em styles/globals.css). O feed é das
   oportunidades: verde, em caixas de canto reto com um fio de cor no topo. Os
   alertas ficam embaixo, em vermelho, recolhidos atrás de uma setinha; abertos,
   cada um é uma linha separada por um fio. Verde e vermelho aqui são os tons
   claros, legíveis sobre o preto (os --ds-verde/--ds-vermelho são para o papel). */
const css = `
  .fp { --fp-verde: #2EC8A4; --fp-vermelho: #F07A64; font-family: var(--f-texto); display: flex; flex-direction: column; min-height: 100vh; background: var(--ds-preto); color: var(--ds-papel); padding: 48px 48px 64px; gap: 48px; box-sizing: border-box; max-width: 1120px; }

  .fp-eyebrow { font-family: var(--f-mono); font-size: 0.7rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); margin-bottom: 14px; }
  .fp-title { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2rem, 4.2vw, 2.8rem); line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; color: var(--ds-papel); margin: 0; }
  .fp-title em { font-style: normal; color: var(--ds-ouro); }

  /* Resumo: o total grande e duas linhas */
  .fp-resumo { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px 48px; align-items: end; padding-bottom: 28px; border-bottom: 1px solid rgba(237,230,214,0.12); }
  .fp-total { display: flex; flex-direction: column; gap: 10px; }
  .fp-total-rotulo, .fp-linha-rotulo { font-family: var(--f-mono); font-size: 0.72rem; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ds-cinza); }
  .fp-total-valor { font-family: var(--f-titulo); font-size: clamp(2.8rem, 6vw, 4.2rem); line-height: 0.9; font-variant-numeric: tabular-nums; }
  .fp-linhas { display: flex; flex-direction: column; }
  .fp-linha { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding: 10px 0; border-top: 1px solid rgba(237,230,214,0.08); }
  .fp-linha:first-child { border-top: none; }
  .fp-linha-valor { font-family: var(--f-mono); font-size: 0.95rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .fp-linha-valor.perda { color: var(--fp-vermelho); }
  .fp-linha-valor.ganho { color: var(--fp-verde); }
  .fp-rodape { grid-column: 1 / -1; font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); margin: 0; }

  /* Oportunidades: o conteúdo principal */
  .fp-opps { display: flex; flex-direction: column; gap: 18px; }
  .fp-opps-head { display: flex; align-items: baseline; gap: 12px; }
  .fp-opps-titulo { font-family: var(--f-titulo); font-weight: 400; font-size: 1.6rem; line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; color: var(--fp-verde); margin: 0; }
  .fp-contagem { font-family: var(--f-mono); font-size: 0.72rem; color: var(--ds-cinza); font-variant-numeric: tabular-nums; }
  .fp-opps-grade { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 14px; }

  .fp-opp {
    display: flex; flex-direction: column; gap: 10px; min-width: 0; box-sizing: border-box; width: 100%;
    padding: 22px 22px 20px; text-align: left; font-family: inherit; color: inherit;
    background: rgba(237,230,214,0.025); border: 1px solid rgba(237,230,214,0.10); border-top: 2px solid var(--fp-verde);
    transition: border-color 0.18s, background 0.18s;
  }
  .fp-opp.expansivel { cursor: pointer; }
  /* aberta, a caixa cresce para baixo; as vizinhas mantêm a altura delas */
  .fp-opps-grade:has(> .aberto) { align-items: start; }
  .fp-opp.aberto { border-color: rgba(46,200,164,0.45); border-top-color: var(--fp-verde); background: rgba(46,200,164,0.04); }
  .fp-opp:focus-visible { outline: 2px solid var(--fp-verde); outline-offset: 3px; }
  .fp-opp-tag { font-family: var(--f-mono); font-size: 0.62rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--fp-verde); }
  .fp-opp-valor { font-family: var(--f-titulo); font-size: clamp(1.7rem, 3vw, 2.1rem); line-height: 1; color: var(--ds-papel); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .fp-opp-titulo { font-size: 0.98rem; font-weight: 500; line-height: 1.35; }
  .fp-opp-desc { font-family: var(--f-mono); font-size: 0.72rem; line-height: 1.5; color: var(--ds-cinza); }
  .fp-opp-mais { margin-top: auto; padding-top: 6px; font-family: var(--f-mono); font-size: 0.68rem; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ds-cinza); transition: color 0.15s; }
  .fp-opp .fp-card-detalhe { margin-top: 0; max-width: 640px; }
  .fp-opp .fp-card-acao { color: var(--fp-verde); }

  /* Alertas: recolhidos embaixo */
  .fp-alertas { display: flex; flex-direction: column; border-top: 1px solid rgba(237,230,214,0.12); }
  .fp-alertas-toggle {
    display: flex; align-items: center; gap: 12px; width: 100%; padding: 18px 0; background: none; border: none; cursor: pointer;
    font-family: var(--f-mono); font-size: 0.74rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--fp-vermelho); text-align: left;
  }
  .fp-alertas-toggle:focus-visible { outline: 2px solid var(--fp-vermelho); outline-offset: 3px; }
  .fp-alertas-toggle .fp-contagem { letter-spacing: 0; }
  .fp-seta { margin-left: auto; display: flex; transition: transform 0.22s ease; }
  .fp-alertas-toggle[aria-expanded="true"] .fp-seta { transform: rotate(180deg); }
  .fp-alertas-lista { display: flex; flex-direction: column; border-top: 1px solid rgba(237,230,214,0.08); animation: fp-abre 0.24s ease; }
  @keyframes fp-abre { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }

  /* Alerta = uma linha */
  .fp-card {
    padding: 16px 0; display: flex; flex-direction: column; gap: 5px;
    border-bottom: 1px solid rgba(237,230,214,0.08);
    text-align: left; width: 100%; box-sizing: border-box; font-family: inherit; color: inherit; background: none;
  }
  .fp-card.expansivel { cursor: pointer; }
  .fp-card:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 4px; }
  .fp-card-linha { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; min-width: 0; }
  .fp-card-title { font-size: 0.95rem; font-weight: 500; line-height: 1.35; min-width: 0; transition: color 0.15s; }
  .fp-card-amount { font-family: var(--f-mono); font-size: 0.95rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .fp-card-desc { font-family: var(--f-mono); font-size: 0.72rem; line-height: 1.5; color: var(--ds-cinza); min-width: 0; }
  .fp-card-tag { font-family: var(--f-mono); font-size: 0.62rem; letter-spacing: 0.1em; text-transform: uppercase; white-space: nowrap; }
  .fp-card.alert .fp-card-tag { color: var(--fp-vermelho); }
  .fp-card.warn  .fp-card-tag { color: #ECB040; }
  .fp-card.good  .fp-card-tag { color: var(--fp-verde); }
  .fp-card.gold  .fp-card-tag { color: var(--ds-ouro); }
  .fp-card.info  .fp-card-tag { color: #60B0F2; }
  .fp-card-detalhe { font-size: 0.82rem; line-height: 1.6; color: var(--ds-cinza); margin-top: 6px; }
  .fp-card-acao {
    display: inline-block; margin-left: 6px; padding: 0; border: none; background: none; cursor: pointer;
    font-family: var(--f-mono); font-size: 0.74rem; color: var(--ds-ouro);
  }
  .fp-card-acao:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 2px; }
  .fp-card.aberto .fp-card-title { color: var(--ds-ouro); }
  @media (hover: hover) {
    .fp-card.expansivel:hover .fp-card-title { color: var(--ds-ouro); }
    .fp-opp.expansivel:hover { border-color: rgba(46,200,164,0.45); border-top-color: var(--fp-verde); }
    .fp-opp.expansivel:hover .fp-opp-mais { color: var(--fp-verde); }
    .fp-alertas-toggle:hover .fp-alertas-rotulo { text-decoration: underline; text-underline-offset: 4px; }
    .fp-card-acao:hover, .fp-cta-btn:hover { text-decoration: underline; text-underline-offset: 3px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .fp-alertas-lista { animation: none; }
    .fp-seta, .fp-opp { transition: none; }
  }

  /* Conexão perdida: fica no topo, sempre visível — sem ela o resto está parado */
  .fp-conexao { display: flex; flex-direction: column; border: 1px solid rgba(240,122,100,0.30); border-left: 2px solid var(--fp-vermelho); background: rgba(240,122,100,0.05); }
  .fp-conexao-item { display: flex; justify-content: space-between; align-items: center; gap: 20px; padding: 16px 20px; }
  .fp-conexao-item + .fp-conexao-item { border-top: 1px solid rgba(240,122,100,0.18); }
  .fp-conexao-tag { font-family: var(--f-mono); font-size: 0.62rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--fp-vermelho); }
  .fp-conexao-titulo { font-size: 0.95rem; font-weight: 500; line-height: 1.35; margin-top: 6px; }
  .fp-conexao-texto { font-family: var(--f-mono); font-size: 0.72rem; line-height: 1.5; color: var(--ds-cinza); margin-top: 4px; max-width: 640px; }
  .fp-conexao-btn { padding: 0; background: none; border: none; color: var(--fp-vermelho); font-family: var(--f-mono); font-size: 0.78rem; letter-spacing: 0.04em; cursor: pointer; white-space: nowrap; }
  .fp-conexao-btn:focus-visible { outline: 2px solid var(--fp-vermelho); outline-offset: 3px; }
  @media (hover: hover) { .fp-conexao-btn:hover { text-decoration: underline; text-underline-offset: 3px; } }

  /* Demonstração, vazio, carregando */
  .fp-demo { font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); }
  .fp-empty { display: flex; flex-direction: column; gap: 8px; max-width: 560px; }
  .fp-empty-title { font-family: var(--f-titulo); font-size: 1.3rem; text-transform: uppercase; }
  .fp-empty-sub { font-family: var(--f-mono); font-size: 0.76rem; color: var(--ds-cinza); line-height: 1.6; }
  .fp-skel { background: rgba(237,230,214,0.05); animation: fp-pulse 1.2s ease-in-out infinite; }
  @keyframes fp-pulse { 0%,100%{opacity:0.5} 50%{opacity:1} }

  /* Conectar banco */
  .fp-cta { display: flex; align-items: baseline; justify-content: space-between; gap: 20px; padding-top: 20px; border-top: 1px solid rgba(237,230,214,0.12); }
  .fp-cta-text { font-size: 0.95rem; font-weight: 500; }
  .fp-cta-sub  { font-family: var(--f-mono); font-size: 0.68rem; color: var(--ds-cinza); margin-top: 4px; }
  .fp-cta-btn  { padding: 0; background: none; border: none; color: var(--ds-ouro); font-family: var(--f-mono); font-size: 0.78rem; letter-spacing: 0.04em; cursor: pointer; white-space: nowrap; }
  .fp-cta-btn:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 3px; }

  @media (max-width: 860px) {
    .fp { padding: 28px 18px 40px; gap: 36px; }
    .fp-resumo { grid-template-columns: minmax(0, 1fr); }
    .fp-opp { padding: 18px 18px 16px; }
    .fp-cta { flex-direction: column; align-items: flex-start; gap: 10px; }
    .fp-conexao-item { flex-direction: column; align-items: flex-start; gap: 10px; padding: 14px 16px; }
  }
`;

// Demonstração: impacto em R$ por ano, como os cards reais.
const DEMO_ALERTS: FeedCard[] = [
  { key: 'd1', coluna: 'alertas', type: 'alert', title: 'Tarifa de manutenção cobrada',   desc: 'Nubank · Conta corrente · ago/25',      amount: '−R$ 35,00',   tag: 'RECORRENTE', impacto: 'perda', impactoAnual: 420 },
  { key: 'd2', coluna: 'alertas', type: 'alert', title: 'Tarifa de TED avulso',           desc: 'Itaú · 3 transferências este mês',        amount: '−R$ 21,90',   tag: 'EVITÁVEL',   impacto: 'perda', impactoAnual: 262.8 },
  { key: 'd3', coluna: 'alertas', type: 'warn',  title: 'Anuidade de cartão se aproxima', desc: 'Itaú Personnalité · próximo vencimento',   amount:  'R$ 580,00',   tag: 'EM 18 DIAS', impacto: 'perda', impactoAnual: 580 },
  { key: 'd4', coluna: 'alertas', type: 'warn',  title: 'Rendimento abaixo do CDI',       desc: 'Poupança Bradesco · saldo médio R$ 4.200', amount: '−R$ 142/mês',  tag: 'OPORTUNIDADE', impacto: 'ganho', impactoAnual: 1704 },
];

const DEMO_OPP: FeedCard[] = [
  { key: 'd5', coluna: 'oportunidades', type: 'gold', title: 'Cashback disponível não resgatado', desc: 'Cartão Inter · Programa Duo Gourmet',  amount:  'R$ 78,00',  tag: 'DISPONÍVEL',  impacto: 'ganho', impactoAnual: 78 },
  { key: 'd6', coluna: 'oportunidades', type: 'good', title: 'CDB prefixado disponível',          desc: 'Nubank · venc. 3 meses · 14,5% a.a.', amount: '+R$ 210/ano', tag: 'RECOMENDADO', impacto: 'ganho', impactoAnual: 210 },
  { key: 'd7', coluna: 'oportunidades', type: 'gold', title: 'Portabilidade de crédito',          desc: '3,2% a.m. atual → oferta 1,9% a.m.',  amount: '−R$ 380/mês', tag: 'NOVA OFERTA', impacto: 'ganho', impactoAnual: 4560 },
];

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** Alerta vira uma linha; oportunidade vira uma caixa. Os dois abrem a frase
 *  completa ao toque, quando ela existe. */
function FeedCardView({ card, variante, onAbrir }: {
  card: FeedCard; variante: 'linha' | 'caixa'; onAbrir?: (card: FeedCard) => void;
}) {
  const navigate = useNavigate();
  const [aberto, setAberto] = useState(false);
  const expansivel = !!card.detalhe;
  // A tela de ação só aparece se for outra: o card de poupança aponta para o próprio feed.
  const rota = card.rota && card.rota !== '/feed' ? card.rota : null;
  const detalhe = aberto && card.detalhe && (
    <div className="fp-card-detalhe">
      {card.detalhe}
      {rota && (
        <button type="button" className="fp-card-acao"
          onClick={(e) => { e.stopPropagation(); navegarComTransicao(navigate, rota); }}
          onKeyDown={(e) => e.stopPropagation()}>
          Ver detalhes →
        </button>
      )}
    </div>
  );
  const conteudo = variante === 'caixa' ? (
    <>
      {card.tag && <span className="fp-opp-tag">{card.tag}</span>}
      {card.amount && <div className="fp-opp-valor">{card.amount}</div>}
      <div className="fp-opp-titulo">{card.title}</div>
      {card.desc && <div className="fp-opp-desc">{card.desc}</div>}
      {detalhe}
      {expansivel && !aberto && <span className="fp-opp-mais" aria-hidden="true">Ver mais ↓</span>}
    </>
  ) : (
    <>
      <div className="fp-card-linha">
        <div className="fp-card-title">{card.title}</div>
        {card.amount && <div className="fp-card-amount">{card.amount}</div>}
      </div>
      {(card.desc || card.tag) && (
        <div className="fp-card-linha">
          <div className="fp-card-desc">{card.desc}</div>
          {card.tag && <span className="fp-card-tag">{card.tag}</span>}
        </div>
      )}
      {detalhe}
    </>
  );
  const classe = variante === 'caixa' ? 'fp-opp' : `fp-card ${card.type}`;
  if (!expansivel) return <article className={classe}>{conteudo}</article>;
  const alternar = () => setAberto(v => {
    if (!v) onAbrir?.(card);
    return !v;
  });
  return (
    <div role="button" tabIndex={0} aria-expanded={aberto}
      className={`${classe} expansivel${aberto ? ' aberto' : ''}`}
      onClick={alternar}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); alternar(); } }}>
      {conteudo}
    </div>
  );
}

export const FeedPage: React.FC = () => {
  const navigate = useNavigate();
  const userId = localStorage.getItem('user_id') || '';

  const alertsQ = useQuery({
    queryKey: ['alerts', userId],
    queryFn: () => nexaApi.getAlerts(userId),
    enabled: !!userId, retry: 1, staleTime: 2 * 60 * 1000,
  });
  // Poupança abaixo do CDI, dinheiro parado, tarifa que subiu, orçamento, calendário fiscal…
  const notificacoesQ = useQuery({
    queryKey: ['feed', 'notificacoes', userId],
    queryFn: () => feedApi.notificacoes(userId),
    enabled: !!userId, retry: 1, staleTime: 2 * 60 * 1000,
  });
  // Tarifas e juros cobrados — plano Pro; sem ele (402) o feed segue sem o card.
  const raioXQ = useQuery({
    queryKey: ['feed', 'raio-x', userId],
    queryFn: () => estrategiasApi.raioX(userId),
    enabled: !!userId, retry: false, staleTime: 10 * 60 * 1000,
  });
  const conexoesQ = useQuery({
    queryKey: ['feed', 'conexoes', userId],
    queryFn: painelApi.conexoes,
    enabled: !!userId, retry: false, staleTime: 5 * 60 * 1000,
  });

  const demo = isDemoMode(userId);
  const loading = alertsQ.isLoading || notificacoesQ.isLoading || raioXQ.isLoading;
  const real = montarFeed(alertsQ.data?.alerts || [], notificacoesQ.data?.notifications || [], raioXQ.data);
  const hasReal = real.alertas.length + real.oportunidades.length + real.conexao.length > 0;
  const showDemo = !hasReal && demo;
  const showEmpty = !hasReal && !demo;

  const alerts = hasReal ? real.alertas : showDemo ? DEMO_ALERTS : [];
  const opps   = hasReal ? real.oportunidades : showDemo ? DEMO_OPP : [];

  const { perdido: alertsTotal, oportunidades: oppsTotal, total } = totaisDoFeed([...alerts, ...opps]);
  // Só chama para conectar quem ainda não conectou nenhum banco.
  const semBanco = conexoesQ.isSuccess && conexoesQ.data.total === 0;
  const mes = MESES[new Date().getMonth()];
  // Alertas começam recolhidos; só abrem sozinhos quando não há oportunidade para mostrar.
  const [alertasAbertos, setAlertasAbertos] = useState<boolean | null>(null);
  const mostrarAlertas = alertasAbertos ?? opps.length === 0;
  const registrarToque = (card: FeedCard) => {
    if (card.notificacao) void feedApi.evento(userId, card.notificacao, 'tapped');
  };

  return (
    <AppShell current="feed">
      <style>{css}</style>
      <div className="fp">

        <header>
          <div className="fp-eyebrow">Dossiê de {mes}</div>
          <h1 className="fp-title">O que o banco não te <em>conta.</em></h1>
        </header>

        {real.conexao.length > 0 && (
          <section className="fp-conexao" aria-label="Conexões que pararam de atualizar">
            {real.conexao.map(c => (
              <div key={c.key} className="fp-conexao-item">
                <div>
                  <span className="fp-conexao-tag">Dados parados</span>
                  <div className="fp-conexao-titulo">{c.title}</div>
                  <div className="fp-conexao-texto">{c.detalhe || c.desc}</div>
                </div>
                <button type="button" className="fp-conexao-btn"
                  onClick={() => navegarComTransicao(navigate, c.rota || '/connections')}>
                  Reconectar →
                </button>
              </div>
            ))}
          </section>
        )}

        {!loading && !showEmpty && (
          <section className="fp-resumo" aria-label="Resumo do que você perde">
            <div className="fp-total">
              <span className="fp-total-rotulo">Identificado este mês</span>
              <span className="fp-total-valor">{fmtBRL(total)}</span>
            </div>
            <div className="fp-linhas">
              <div className="fp-linha">
                <span className="fp-linha-rotulo">Perdido em tarifas</span>
                <span className="fp-linha-valor perda">{fmtBRL(alertsTotal)}</span>
              </div>
              <div className="fp-linha">
                <span className="fp-linha-rotulo">Oportunidades disponíveis</span>
                <span className="fp-linha-valor ganho">{fmtBRL(oppsTotal)}</span>
              </div>
            </div>
            <p className="fp-rodape">por ano, entre tarifas que você paga e oportunidades que ainda não aproveitou.</p>
          </section>
        )}

        {showDemo && !loading && (
          <div className="fp-demo">Modo demonstração — desative em Perfil para ver o estado real.</div>
        )}

        {loading ? (
          <div className="fp-opps-grade" aria-busy="true" aria-label="Carregando">
            {[1, 2, 3, 4].map(i => <div key={i} className="fp-skel" style={{ height: 150 }} />)}
          </div>
        ) : showEmpty ? (
          <div className="fp-empty">
            <div className="fp-empty-title">Nenhum alerta ou oportunidade ainda</div>
            <div className="fp-empty-sub">Conecte seu banco pra o HIVE analisar suas tarifas, assinaturas e oportunidades reais.</div>
          </div>
        ) : (
          <>
            {opps.length > 0 && (
              <section className="fp-opps" aria-labelledby="fp-opps-titulo">
                <div className="fp-opps-head">
                  <h2 id="fp-opps-titulo" className="fp-opps-titulo">Oportunidades</h2>
                  <span className="fp-contagem">{opps.length}</span>
                </div>
                <div className="fp-opps-grade">
                  {opps.map((o) => (
                    <FeedCardView key={o.key} card={o} variante="caixa" onAbrir={registrarToque} />
                  ))}
                </div>
              </section>
            )}

            {alerts.length > 0 && (
              <section className="fp-alertas" aria-label="Alertas">
                <button type="button" className="fp-alertas-toggle"
                  aria-expanded={mostrarAlertas} aria-controls="fp-alertas-lista"
                  onClick={() => setAlertasAbertos(!mostrarAlertas)}>
                  <span className="fp-alertas-rotulo">Alertas</span>
                  <span className="fp-contagem">{alerts.length}</span>
                  <span className="fp-seta" aria-hidden="true">
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3 5l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" /></svg>
                  </span>
                </button>
                {mostrarAlertas && (
                  <div id="fp-alertas-lista" className="fp-alertas-lista">
                    {alerts.map((o) => (
                      <FeedCardView key={o.key} card={o} variante="linha" onAbrir={registrarToque} />
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {semBanco && (
          <div className="fp-cta">
            <div>
              <div className="fp-cta-text">Conecte seu banco para alertas reais</div>
              <div className="fp-cta-sub">Open Finance · leitura apenas · criptografado</div>
            </div>
            <button type="button" className="fp-cta-btn" onClick={() => navegarComTransicao(navigate, '/connections')}>Conectar banco →</button>
          </div>
        )}
      </div>
    </AppShell>
  );
};
