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

/* Identidade Dossiê, versão enxuta (tokens em styles/globals.css): fichas de
   papel sobre o preto, números em monoespaçada, um título forte. A sombra
   dourada fica só no extrato e no toque — repetida em tudo, vira ruído. */
const css = `
  .fp { font-family: var(--f-texto); display: flex; flex-direction: column; min-height: 100vh; background: var(--ds-preto); color: var(--ds-papel); padding: 40px 40px 56px; gap: 36px; box-sizing: border-box; max-width: 1200px; }

  /* Topo */
  .fp-eyebrow { font-family: var(--f-mono); font-size: 0.72rem; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); margin-bottom: 12px; }
  .fp-title { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2.4rem, 5.5vw, 3.6rem); line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; color: var(--ds-papel); margin: 0; }
  /* inline-block: o fundo dourado ocupa a própria linha e não sobe por cima da anterior */
  .fp-title em { font-style: normal; display: inline-block; line-height: 1.02; background: var(--ds-ouro); color: var(--ds-preto); padding: 0 0.14em; }

  /* Extrato: o único bloco com sombra fixa */
  .fp-extrato { position: relative; background: var(--ds-papel); color: var(--ds-tinta); box-shadow: var(--ds-sombra); padding: 26px 28px 22px; display: flex; flex-direction: column; gap: 12px; max-width: 760px; box-sizing: border-box; }
  .fp-linha { display: flex; align-items: flex-end; gap: 12px; min-width: 0; }
  .fp-linha-rotulo { font-family: var(--f-mono); font-size: 0.82rem; }
  .fp-linha.total .fp-linha-rotulo { font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
  .fp-pontos { flex: 1; min-width: 16px; border-bottom: 2px dotted #A39B8C; margin-bottom: 5px; }
  .fp-linha.total .fp-pontos { margin-bottom: 10px; }
  .fp-linha-valor { font-family: var(--f-mono); font-size: 1.05rem; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .fp-linha.total .fp-linha-valor { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2.4rem, 5.5vw, 3.4rem); line-height: 0.9; }
  .fp-linha-valor.perda { color: var(--ds-vermelho); }
  .fp-linha-valor.ganho { color: var(--ds-verde); }
  .fp-corte { border-top: 2px dashed var(--ds-tinta); margin: 4px 0; }
  /* nota e carimbo dividem a última linha: o carimbo nunca cobre um número */
  .fp-rodape-linha { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; margin-top: 2px; }
  .fp-rodape { font-family: var(--f-mono); font-size: 0.72rem; color: var(--ds-apagado); flex: 1 1 260px; }
  .fp-carimbo-grande {
    flex-shrink: 0; margin-left: auto; transform: rotate(-7deg);
    border: 2px solid var(--ds-vermelho); color: var(--ds-vermelho); padding: 2px 10px;
    font-family: var(--f-titulo); font-size: 1.05rem; letter-spacing: 0.12em; text-transform: uppercase; opacity: 0.9; pointer-events: none;
    animation: fp-carimba 0.45s cubic-bezier(0.2, 0.9, 0.3, 1.3) 0.3s backwards;
  }
  @keyframes fp-carimba { from { opacity: 0; transform: rotate(-7deg) scale(1.7); } }

  /* Colunas */
  .fp-columns { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 32px; align-items: start; }
  .fp-columns.single { grid-template-columns: minmax(0, 720px); }
  .fp-column { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
  .fp-section-label { font-family: var(--f-mono); font-size: 0.72rem; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); }
  .fp-grid { display: flex; flex-direction: column; gap: 12px; }

  /* Ficha */
  .fp-card {
    background: var(--ds-papel); color: var(--ds-tinta);
    padding: 16px 18px; display: flex; flex-direction: column; gap: 6px;
    text-align: left; width: 100%; box-sizing: border-box; font-family: inherit;
    transition: transform 0.15s ease, box-shadow 0.15s ease;
  }
  .fp-card.expansivel { cursor: pointer; }
  @media (hover: hover) {
    .fp-card.expansivel:hover { transform: translate(-3px, -3px); box-shadow: 5px 5px 0 var(--ds-ouro); }
    .fp-cta-btn:hover { background: var(--ds-papel); }
  }
  .fp-card:focus-visible { outline: 3px solid var(--ds-ouro); outline-offset: 3px; }
  .fp-card.aberto { transform: translate(-3px, -3px); box-shadow: 5px 5px 0 var(--ds-ouro); }

  .fp-card-linha { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; min-width: 0; }
  .fp-card-title { font-size: 0.98rem; font-weight: 600; line-height: 1.3; min-width: 0; }
  .fp-card-amount { font-family: var(--f-mono); font-size: 1.05rem; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .fp-card-desc { font-family: var(--f-mono); font-size: 0.74rem; line-height: 1.45; color: var(--ds-apagado); min-width: 0; }
  .fp-card-tag { font-family: var(--f-mono); font-size: 0.66rem; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; white-space: nowrap; }
  .fp-card-detalhe { font-size: 0.84rem; line-height: 1.55; color: var(--ds-tinta); margin-top: 6px; padding-top: 10px; border-top: 2px dashed var(--ds-tinta); }
  .fp-card-acao {
    display: inline-block; margin-left: 6px; padding: 0; border: none; background: none; cursor: pointer;
    font-family: var(--f-mono); font-size: 0.76rem; font-weight: 600; color: var(--ds-tinta);
    text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 2px;
  }
  .fp-card-acao:focus-visible { outline: 3px solid var(--ds-ouro); outline-offset: 2px; }

  /* tom da ficha: só no valor e na etiqueta */
  .fp-card.alert .fp-card-amount, .fp-card.alert .fp-card-tag { color: var(--ds-vermelho); }
  .fp-card.warn  .fp-card-amount, .fp-card.warn  .fp-card-tag { color: var(--ds-ambar); }
  .fp-card.good  .fp-card-amount, .fp-card.good  .fp-card-tag { color: var(--ds-verde); }
  .fp-card.gold  .fp-card-amount, .fp-card.gold  .fp-card-tag { color: var(--ds-ambar); }
  .fp-card.info  .fp-card-amount, .fp-card.info  .fp-card-tag { color: var(--ds-azul); }

  /* Demonstração, vazio, carregando */
  .fp-demo { font-family: var(--f-mono); font-size: 0.72rem; color: var(--ds-cinza); }
  .fp-empty { background: var(--ds-papel); color: var(--ds-tinta); padding: 32px 28px; display: flex; flex-direction: column; gap: 8px; max-width: 600px; }
  .fp-empty-title { font-family: var(--f-titulo); font-size: 1.5rem; line-height: 1.05; text-transform: uppercase; }
  .fp-empty-sub { font-family: var(--f-mono); font-size: 0.78rem; color: var(--ds-apagado); line-height: 1.6; }
  .fp-skel { background: rgba(237,230,214,0.06); animation: fp-pulse 1.2s ease-in-out infinite; }
  @keyframes fp-pulse { 0%,100%{opacity:0.5} 50%{opacity:1} }

  /* Conectar banco */
  .fp-cta { display: flex; align-items: center; justify-content: space-between; gap: 20px; border-top: 2px solid var(--ds-papel); padding-top: 18px; max-width: 760px; }
  .fp-cta-text { font-family: var(--f-titulo); font-size: 1.2rem; text-transform: uppercase; letter-spacing: 0.03em; }
  .fp-cta-sub  { font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); margin-top: 4px; }
  .fp-cta-btn  { padding: 11px 18px; background: var(--ds-ouro); color: var(--ds-preto); border: none; border-radius: 0; font-family: var(--f-mono); font-size: 0.78rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; cursor: pointer; white-space: nowrap; transition: background 0.15s; flex-shrink: 0; }
  .fp-cta-btn:focus-visible { outline: 3px solid var(--ds-papel); outline-offset: 3px; }

  @media (prefers-reduced-motion: reduce) {
    .fp-carimbo-grande { animation: none; }
    .fp-card { transition: none; }
  }

  @media (max-width: 860px) {
    .fp { padding: 24px 16px 36px; gap: 28px; }
    .fp-extrato { padding: 20px 18px 18px; }
    .fp-linha.total { flex-direction: column; align-items: flex-start; gap: 6px; }
    .fp-linha.total .fp-pontos { display: none; }
    .fp-linha.total .fp-linha-valor { font-size: clamp(2.2rem, 11vw, 3rem); }
    .fp-columns { grid-template-columns: minmax(0, 1fr); }
    .fp-cta { flex-direction: column; align-items: flex-start; }
    .fp-cta-btn { width: 100%; text-align: center; }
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

function FeedCardView({ card, onAbrir }: { card: FeedCard; onAbrir?: (card: FeedCard) => void }) {
  const navigate = useNavigate();
  const [aberto, setAberto] = useState(false);
  const expansivel = !!card.detalhe;
  // A tela de ação só aparece se for outra: o card de poupança aponta para o próprio feed.
  const rota = card.rota && card.rota !== '/feed' ? card.rota : null;
  const conteudo = (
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
      {aberto && card.detalhe && (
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
      )}
    </>
  );
  if (!expansivel) return <article className={`fp-card ${card.type}`}>{conteudo}</article>;
  const alternar = () => setAberto(v => {
    if (!v) onAbrir?.(card);
    return !v;
  });
  return (
    <div role="button" tabIndex={0} aria-expanded={aberto}
      className={`fp-card expansivel ${card.type}${aberto ? ' aberto' : ''}`}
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
  const hasReal = real.alertas.length + real.oportunidades.length > 0;
  const showDemo = !hasReal && demo;
  const showEmpty = !hasReal && !demo;

  const alerts = hasReal ? real.alertas : showDemo ? DEMO_ALERTS : [];
  const opps   = hasReal ? real.oportunidades : showDemo ? DEMO_OPP : [];

  const { perdido: alertsTotal, oportunidades: oppsTotal, total } = totaisDoFeed([...alerts, ...opps]);
  // Só chama para conectar quem ainda não conectou nenhum banco.
  const semBanco = conexoesQ.isSuccess && conexoesQ.data.total === 0;
  const mes = MESES[new Date().getMonth()];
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

        {!loading && !showEmpty && (
          <section className="fp-extrato" aria-label="Resumo do que você perde">
            <div className="fp-linha total">
              <span className="fp-linha-rotulo">Identificado este mês</span>
              <span className="fp-pontos" aria-hidden="true" />
              <span className="fp-linha-valor">{fmtBRL(total)}</span>
            </div>
            <div className="fp-corte" />
            <div className="fp-linha">
              <span className="fp-linha-rotulo">Perdido em tarifas</span>
              <span className="fp-pontos" aria-hidden="true" />
              <span className="fp-linha-valor perda">{fmtBRL(alertsTotal)}</span>
            </div>
            <div className="fp-linha">
              <span className="fp-linha-rotulo">Oportunidades disponíveis</span>
              <span className="fp-pontos" aria-hidden="true" />
              <span className="fp-linha-valor ganho">{fmtBRL(oppsTotal)}</span>
            </div>
            <div className="fp-rodape-linha">
              <span className="fp-rodape">por ano, entre tarifas que você paga e oportunidades que ainda não aproveitou.</span>
              {total > 0 && <span className="fp-carimbo-grande" aria-hidden="true">Exposto</span>}
            </div>
          </section>
        )}

        {showDemo && !loading && (
          <div className="fp-demo">Modo demonstração — desative em Perfil para ver o estado real.</div>
        )}

        {loading ? (
          <div className="fp-grid" aria-busy="true" aria-label="Carregando">
            {[1, 2, 3, 4].map(i => <div key={i} className="fp-skel" style={{ height: 76 }} />)}
          </div>
        ) : showEmpty ? (
          <div className="fp-empty">
            <div className="fp-empty-title">Nenhum alerta ou oportunidade ainda</div>
            <div className="fp-empty-sub">Conecte seu banco pra o HIVE analisar suas tarifas, assinaturas e oportunidades reais.</div>
          </div>
        ) : (
          <div className={`fp-columns${alerts.length > 0 && opps.length > 0 ? '' : ' single'}`}>
            {alerts.length > 0 && (
              <section className="fp-column" aria-label="Alertas">
                <div className="fp-section-label">Alertas · {alerts.length}</div>
                <div className="fp-grid">
                  {alerts.map((o) => (
                    <FeedCardView key={o.key} card={o} onAbrir={registrarToque} />
                  ))}
                </div>
              </section>
            )}

            {opps.length > 0 && (
              <section className="fp-column" aria-label="Oportunidades">
                <div className="fp-section-label">Oportunidades · {opps.length}</div>
                <div className="fp-grid">
                  {opps.map((o) => (
                    <FeedCardView key={o.key} card={o} onAbrir={registrarToque} />
                  ))}
                </div>
              </section>
            )}
          </div>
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
