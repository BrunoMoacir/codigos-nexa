import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { nexaApi } from '../api/nexa';
import { isDemoMode } from '../utils/demoMode';
import { navegarComTransicao } from '../utils/transicao';
import { CarteiraDeCartoes } from '../components/cartao/CarteiraDeCartoes';
import type { Transaction, Goal, CreditCard } from '../api/types';

// ─── Gráfico de colunas ──────────────────────────────────────────────────────
/** Um ponto do gráfico: `rotulo` vai no eixo; `dica` aparece na leitura. */
interface Ponto { key: string; rotulo: string; dica: string; valor: number }

/* Uma coluna reta por dia ou por mês, em creme apagado; a do mês em foco em
   dourado; a linha tracejada é a média. Em cima, a leitura: mostra a média e,
   ao passar o mouse (ou tocar) numa coluna, o valor dela — sem balão flutuante. */
function GraficoDeColunas({ serie, destaque, onSelect, mostrarRotulo = () => true, unidade, h = 170 }: {
  serie: Ponto[];
  destaque?: string | null;
  onSelect?: (key: string) => void;
  mostrarRotulo?: (i: number, total: number) => boolean;
  /** 'dia' ou 'mês': vai no rótulo da média */
  unidade: string;
  h?: number;
}) {
  const [ativo, setAtivo] = useState<number | null>(null);
  if (!serie.length) return null;
  const max = Math.max(...serie.map(s => s.valor), 1);
  const media = serie.reduce((t, s) => t + s.valor, 0) / serie.length;
  const lido = ativo !== null ? serie[ativo] : null;
  const denso = serie.length > 16;
  // no mês, o dia lido ganha rótulo e os vizinhos saem, para os números não encostarem
  const temRotulo = (i: number) => i === ativo
    || (mostrarRotulo(i, serie.length) && !(denso && ativo !== null && Math.abs(i - ativo) <= 2));

  return (
    <div className="op-graf">
      <div className={`op-leitura${lido ? ' ativa' : ''}`}>
        <span className="op-leitura-valor">{fmtBRL(lido ? lido.valor : media)}</span>
        <span className="op-leitura-rotulo">{lido ? lido.dica : `média por ${unidade}`}</span>
      </div>
      <div className="op-colunas" style={{ height: h }} onMouseLeave={() => setAtivo(null)}>
        {serie.map((s, i) => {
          const classe = `op-coluna${s.key === destaque ? ' foco' : ''}${i === ativo ? ' ativa' : ''}`;
          const barra = <i style={{ height: `${(s.valor / max) * 100}%` }} />;
          const nome = `${s.dica}: ${fmtBRL(s.valor)}`;
          return onSelect ? (
            <button key={s.key} type="button" className={classe} aria-label={nome}
              onMouseEnter={() => setAtivo(i)} onFocus={() => setAtivo(i)} onBlur={() => setAtivo(null)}
              onClick={() => onSelect(s.key)}>{barra}</button>
          ) : (
            <span key={s.key} className={classe} role="img" aria-label={nome}
              onMouseEnter={() => setAtivo(i)}>{barra}</span>
          );
        })}
        <span className="op-media" style={{ bottom: `${(media / max) * 100}%` }} aria-hidden="true"><span>média</span></span>
      </div>
      <div className="op-eixo" aria-hidden="true">
        {serie.map((s, i) => (
          <span key={s.key} className={s.key === destaque || i === ativo ? 'foco' : ''}>
            {temRotulo(i) ? s.rotulo : ''}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Total de gasto de um mês-calendário ('AAAA-MM'). */
interface BarPoint { key: string; label: string; value: number }

// ─── Seção que abre e fecha ──────────────────────────────────────────────────
function Gaveta({ id, titulo, resumo, children }: { id: string; titulo: string; resumo?: string; children: ReactNode }) {
  const [aberta, setAberta] = useState(false);
  return (
    <section className="op-gaveta">
      <h2 className="op-gaveta-h">
        <button type="button" className="op-gaveta-toggle" aria-expanded={aberta} aria-controls={id}
          onClick={() => setAberta(v => !v)}>
          <span className="op-gaveta-titulo">{titulo}</span>
          {resumo && <span className="op-gaveta-resumo">{resumo}</span>}
          <span className="op-seta" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3 5l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" /></svg>
          </span>
        </button>
      </h2>
      {aberta && <div id={id} className="op-gaveta-corpo">{children}</div>}
    </section>
  );
}

// ─── Série diária sintética pro modo demo (soma ≈ total do mês) ──────────────
function demoDailySeries(total: number, seed: number, days = 30): number[] {
  const base = total / days;
  const raw = Array.from({ length: days }, (_, d) => {
    const wave = Math.sin((d + seed * 7) * 0.9) * 0.4 + Math.sin((d + seed) * 0.35) * 0.3;
    return Math.max(0, base * (1 + wave));
  });
  const sum = raw.reduce((s, v) => s + v, 0) || 1;
  return raw.map(v => Math.round(v * (total / sum)));
}

// ─── Empty state (honesto — sem banco conectado, sem modo demo) ──────────────
function EmptyPanel({ icon, title, sub }: { icon: string; title: string; sub: string }) {
  return (
    <div className="op-empty">
      <div className="op-empty-icon">{icon}</div>
      <div className="op-empty-title">{title}</div>
      <div className="op-empty-sub">{sub}</div>
    </div>
  );
}

/* Identidade Dossiê, versão enxuta (tokens em styles/globals.css): sem
   caixas — a carteira de cartões, o gráfico do mês e, embaixo, três seções
   que abrem ao clicar (categorias, movimentações, metas). O número que importa
   em Anton; o resto em mono. */
const css = `
  .op { font-family: var(--f-texto); display: flex; flex-direction: column; min-height: 100vh; background: var(--ds-preto); color: var(--ds-papel); padding: 48px 48px 64px; gap: 48px; box-sizing: border-box; max-width: 1120px; }

  .op-eyebrow { font-family: var(--f-mono); font-size: 0.7rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); margin-bottom: 14px; }
  .op-title { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2rem, 4.2vw, 2.8rem); line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; margin: 0; }
  .op-title em { font-style: normal; color: var(--ds-ouro); }

  /* Resumo — o saldo em Anton, receita e gastos em mono */
  .op-hero-stat { display: flex; flex-direction: column; gap: 8px; padding: 4px 0 26px; }
  .op-hero-rotulo { font-family: var(--f-mono); font-size: 0.66rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); }
  .op-hero-val { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2.6rem, 5.5vw, 3.6rem); line-height: 0.95; font-variant-numeric: tabular-nums; color: var(--ds-papel); }
  .op-hero-val.gold  { color: var(--ds-ouro); }
  .op-hero-val.dim   { color: var(--ds-cinza); }
  .op-hero-sub { font-family: var(--f-mono); font-size: 0.8rem; color: var(--ds-cinza); }
  .op-hero-sep { margin: 0 10px; color: var(--ds-cinza); }
  .op-hero-nota { font-family: var(--f-mono); font-size: 0.7rem; color: rgba(237,230,214,0.45); }

  /* Período: Mês · 6 meses · 1 ano */
  .op-period-tabs { display: flex; gap: 4px; }
  .op-period-tab {
    font-family: var(--f-mono); font-size: 0.7rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
    color: var(--ds-cinza); background: none; border: none; border-radius: 0;
    padding: 6px 10px; cursor: pointer; transition: color 0.15s, background 0.15s;
  }
  .op-period-tab.active { color: var(--ds-papel); box-shadow: inset 0 -1px 0 var(--ds-ouro); }
  .op-period-tab:focus-visible, .op-mes-seta:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 2px; }

  /* Mês em foco, com setas */
  .op-mes-nav { display: flex; align-items: center; gap: 6px; margin-left: -8px; }
  .op-mes-seta { width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; padding: 0; background: none; border: none; color: var(--ds-cinza); cursor: pointer; transition: color 0.15s; }
  .op-mes-seta:disabled { opacity: 0.25; cursor: default; }
  .op-mes-nome { font-family: var(--f-mono); font-size: 0.72rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-papel); min-width: 0; }

  /* Seção: régua em cima, sem caixa */
  .op-panel { border-top: 1px solid rgba(237,230,214,0.12); padding-top: 16px; position: relative; min-width: 0; }
  .op-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; }
  .op-panel-title { font-family: var(--f-mono); font-size: 0.7rem; font-weight: 400; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); }

  /* Vazio */
  .op-empty { display: flex; flex-direction: column; align-items: flex-start; padding: 8px 0; gap: 6px; }
  .op-empty-icon { display: none; }
  .op-empty-title { font-family: var(--f-titulo); font-size: 1.2rem; text-transform: uppercase; }
  .op-empty-sub { font-family: var(--f-mono); font-size: 0.74rem; color: var(--ds-cinza); max-width: 320px; line-height: 1.6; }

  /* Gráfico de colunas, com a leitura em cima */
  .op-leitura { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; margin-bottom: 18px; min-height: 1.7rem; }
  .op-leitura-valor { font-family: var(--f-titulo); font-size: 1.6rem; line-height: 1; font-variant-numeric: tabular-nums; transition: color 0.12s; }
  .op-leitura-rotulo { font-family: var(--f-mono); font-size: 0.66rem; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ds-cinza); }
  .op-leitura.ativa .op-leitura-valor { color: var(--ds-ouro); }
  /* a margem da direita guarda o rótulo da média, fora das colunas */
  .op-colunas { position: relative; display: flex; align-items: flex-end; gap: 4px; padding-right: 48px; border-bottom: 1px solid rgba(237,230,214,0.12); }
  .op-coluna { flex: 1; min-width: 0; height: 100%; display: flex; align-items: flex-end; justify-content: center; padding: 0; margin: 0; border: none; background: none; }
  button.op-coluna { cursor: pointer; }
  .op-coluna:focus-visible { outline: 1px solid var(--ds-ouro); outline-offset: 2px; }
  .op-coluna i { display: block; width: 100%; background: rgba(237,230,214,0.17); transition: background 0.12s; }
  .op-coluna.foco i { background: var(--ds-ouro); }
  .op-coluna.ativa i { background: var(--ds-papel); }
  .op-media { position: absolute; left: 0; right: 0; border-top: 1px dashed rgba(212,168,32,0.55); pointer-events: none; }
  .op-media::after { content: ''; position: absolute; right: 0; top: -1px; width: 48px; border-top: 1px solid var(--ds-preto); }
  .op-media span { position: absolute; right: 0; top: 0; transform: translateY(-50%); font-family: var(--f-mono); font-size: 0.56rem; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ds-ouro); }
  .op-eixo { display: flex; gap: 4px; margin-top: 8px; padding-right: 48px; }
  .op-eixo span { flex: 1; min-width: 0; text-align: center; white-space: nowrap; font-family: var(--f-mono); font-size: 0.6rem; color: rgba(237,230,214,0.4); text-transform: uppercase; font-variant-numeric: tabular-nums; }
  .op-eixo span.foco { color: var(--ds-papel); }

  /* Seções que abrem ao clicar */
  .op-gavetas { display: flex; flex-direction: column; border-bottom: 1px solid rgba(237,230,214,0.12); }
  .op-gaveta { border-top: 1px solid rgba(237,230,214,0.12); }
  .op-gaveta-h { margin: 0; font: inherit; }
  .op-gaveta-toggle { display: flex; align-items: baseline; gap: 14px; width: 100%; padding: 22px 0; background: none; border: none; cursor: pointer; color: var(--ds-papel); text-align: left; }
  .op-gaveta-toggle:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 3px; }
  .op-gaveta-titulo { font-family: var(--f-titulo); font-size: 1.3rem; line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; transition: color 0.15s; }
  .op-gaveta-resumo { font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); }
  .op-seta { margin-left: auto; align-self: center; display: flex; color: var(--ds-cinza); transition: transform 0.22s ease, color 0.15s; }
  .op-gaveta-toggle[aria-expanded="true"] .op-seta { transform: rotate(180deg); color: var(--ds-ouro); }
  .op-gaveta-corpo { padding: 0 0 26px; animation: op-abre 0.24s ease; }
  @keyframes op-abre { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }

  /* Categorias: nome, parte do total e uma barra fina */
  .op-cats { display: flex; flex-direction: column; }
  .op-cat { display: grid; grid-template-columns: 6px minmax(0, 1fr) auto auto; align-items: center; column-gap: 12px; padding: 12px 0; border-bottom: 1px solid rgba(237,230,214,0.06); }
  .op-cat:last-child { border-bottom: none; }
  .op-cat-dot { width: 6px; height: 6px; }
  .op-cat-name { font-size: 0.9rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .op-cat-pct { font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); font-variant-numeric: tabular-nums; }
  .op-cat-val { font-family: var(--f-mono); font-size: 0.86rem; font-variant-numeric: tabular-nums; text-align: right; min-width: 104px; white-space: nowrap; }
  .op-cat-barra { grid-column: 2 / -1; height: 2px; margin-top: 10px; background: rgba(237,230,214,0.08); }
  .op-cat-barra > span { display: block; height: 100%; }

  /* Metas */
  .op-goals { display: flex; flex-direction: column; gap: 18px; }
  .op-goal-row { display: flex; flex-direction: column; gap: 7px; }
  .op-goal-top { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
  .op-goal-name { font-size: 0.9rem; font-weight: 500; }
  .op-goal-pct  { font-family: var(--f-mono); font-size: 0.74rem; font-weight: 600; color: var(--ds-ouro); }
  .op-goal-track { height: 3px; background: rgba(237,230,214,0.1); border-radius: 0; overflow: hidden; }
  .op-goal-fill  { height: 100%; border-radius: 0; background: var(--ds-ouro); transition: width 0.6s ease; }
  .op-goal-sub   { font-family: var(--f-mono); font-size: 0.68rem; color: var(--ds-cinza); font-variant-numeric: tabular-nums; }

  /* Movimentações */
  .op-txn-list { display: flex; flex-direction: column; }
  .op-txn-row { display: flex; align-items: center; gap: 14px; padding: 12px 0; border-bottom: 1px solid rgba(237,230,214,0.08); }
  .op-txn-row:last-child { border-bottom: none; }
  .op-txn-arrow { flex-shrink: 0; display: flex; }
  .op-txn-arrow.in  { color: var(--ds-ouro); }
  .op-txn-arrow.out { color: var(--ds-cinza); }
  .op-txn-info { flex: 1; min-width: 0; }
  .op-txn-desc { font-size: 0.88rem; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .op-txn-date { font-family: var(--f-mono); font-size: 0.66rem; color: var(--ds-cinza); margin-top: 2px; }
  .op-txn-val  { font-family: var(--f-mono); font-size: 0.86rem; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .op-txn-val.in  { color: var(--ds-papel); }
  .op-txn-val.out { color: var(--ds-papel); }

  /* Cartões: a carteira (CarteiraDeCartoes) traz o próprio visual */

  @media (hover: hover) {
    .op-period-tab:not(.active):hover { color: var(--ds-papel); }
    .op-mes-seta:hover:not(:disabled) { color: var(--ds-ouro); }
    .op-gaveta-toggle:hover .op-gaveta-titulo, .op-gaveta-toggle:hover .op-seta { color: var(--ds-ouro); }
    .op-cta-btn:hover { text-decoration: underline; text-underline-offset: 3px; }
  }

  /* Conectar banco */
  .op-cta { display: flex; align-items: baseline; justify-content: space-between; gap: 20px; border-top: 1px solid rgba(237,230,214,0.12); padding-top: 20px; }
  .op-cta-text { font-size: 0.95rem; font-weight: 500; }
  .op-cta-sub  { font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); margin-top: 4px; }
  .op-cta-btn  { padding: 0; background: none; color: var(--ds-ouro); border: none; border-radius: 0; font-family: var(--f-mono); font-size: 0.78rem; letter-spacing: 0.04em; cursor: pointer; white-space: nowrap; flex-shrink: 0; }

  /* Carregando */
  .op-skel { background: rgba(237,230,214,0.06); border-radius: 0; animation: op-pulse 1.2s ease-in-out infinite; }
  @keyframes op-pulse { 0%,100%{opacity:0.5} 50%{opacity:1} }

  @media (prefers-reduced-motion: reduce) {
    .op-gaveta-corpo { animation: none; }
    .op-seta, .op-coluna i, .op-leitura-valor { transition: none; }
  }
  @media (max-width: 600px) {
    .op { padding: 28px 18px 40px; gap: 36px; }
    .op-cta { flex-direction: column; align-items: flex-start; }
    .op-cta-btn { text-align: left; }
    .op-panel-head { flex-wrap: wrap; }
    .op-cat-val { min-width: 0; }
  }
`;

const CAT_COLORS = ['#D4A820','#2EC8A4','#60B0F2','#F07A64','#ECB040','#B088E0'];

const DEMO_SPEND  = [3200, 2800, 3600, 3100, 4200, 3800, 4000, 3500, 3900, 4100, 3700, 4000];
const DEMO_MONTHS = ['Set','Out','Nov','Dez','Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago'];
const MONTH_NAMES = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];

const DEMO_CATS = [
  { name: 'Moradia',     color: '#D4A820', pct: 38, val: 'R$ 1.520' },
  { name: 'Alimentação', color: '#2EC8A4', pct: 22, val: 'R$  880' },
  { name: 'Transporte',  color: '#60B0F2', pct: 14, val: 'R$  560' },
  { name: 'Saúde',       color: '#F07A64', pct: 10, val: 'R$  400' },
  { name: 'Lazer',       color: '#ECB040', pct:  9, val: 'R$  360' },
  { name: 'Outros',      color: '#B088E0', pct:  7, val: 'R$  280' },
];

const DEMO_GOALS = [
  { name: 'Reserva de emergência', curr: 8400,  total: 15000 },
  { name: 'Viagem Europa',         curr: 3200,  total: 12000 },
  { name: 'Notebook novo',         curr: 1800,  total: 2500  },
];

const DEMO_TXNS = [
  { desc: 'Salário',       date: 'Hoje',   type: 'in',  val: '+R$ 6.200,00' },
  { desc: 'Aluguel',       date: 'Ontem',  type: 'out', val:  'R$ 1.400,00' },
  { desc: 'iFood',         date: '26 ago', type: 'out', val:    'R$  87,50' },
  { desc: 'Supermercado',  date: '25 ago', type: 'out', val:   'R$  312,00' },
  { desc: 'Freelance',     date: '24 ago', type: 'in',  val:  '+R$  800,00' },
  { desc: 'Netflix',       date: '22 ago', type: 'out', val:    'R$   55,90' },
  { desc: 'Farmácia',      date: '21 ago', type: 'out', val:    'R$   43,20' },
  { desc: 'Combustível',   date: '20 ago', type: 'out', val:   'R$  180,00' },
];

const DEMO_CARDS = [
  { bank_name: 'Nubank', brand: 'Mastercard', level: 'Platinum', last4: '4532', credit_limit: 8500, available_credit_limit: 3180 },
  { bank_name: 'Itaú',   brand: 'Visa',        level: 'Gold',     last4: '1187', credit_limit: 5000, available_credit_limit: 4260 },
];

function fmtBRL(n: number) {
  // sem o máximo, médias saíam com três casas (R$ 682,472)
  return `R$ ${Math.abs(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(d: string) {
  // 'AAAA-MM-DD' vira data local: new Date('2026-11-29') é meia-noite em UTC,
  // e no horário de Brasília isso ainda é dia 28 — a lista saía um dia atrasada.
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
  try {
    const data = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(d);
    return data.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
  }
  catch { return d; }
}

/** Recebe só os gastos (ver `natureza`). */
function buildCats(gastos: Transaction[]) {
  const map: Record<string, number> = {};
  for (const t of gastos) {
    const k = t.category || 'Outros';
    map[k] = (map[k] || 0) + Math.abs(t.amount);
  }
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const total = entries.reduce((s, [, v]) => s + v, 0) || 1;
  return entries.map(([name, val], i) => ({
    name, color: CAT_COLORS[i] || '#947060',
    pct: Math.round((val / total) * 100), val: fmtBRL(val),
  }));
}

function monthKeyLabel(key: string): string {
  const idx = parseInt(key.slice(5, 7), 10) - 1;
  return MONTH_NAMES[idx] ?? key;
}

/** 'AAAA-MM' do mês seguinte. */
function proximoMes(key: string): string {
  const ano = parseInt(key.slice(0, 4), 10), mes = parseInt(key.slice(5, 7), 10);
  return mes === 12 ? `${ano + 1}-01` : `${ano}-${String(mes + 1).padStart(2, '0')}`;
}

// Agrupa por mês-calendário real (YYYY-MM), em ordem, do primeiro ao último mês
// do extrato. Mês sem gasto entra com zero: sem ele, "6 meses" pulava o mês
// vazio e o eixo mostrava jun, jul, set como se fossem vizinhos.
function buildMonthlySeries(txns: Transaction[], isMatch: (t: Transaction) => boolean): BarPoint[] {
  const map: Record<string, number> = {};
  for (const t of txns) {
    if (!isMatch(t)) continue;
    const m = t.date?.slice(0, 7) || '';
    if (!m) continue;
    map[m] = (map[m] || 0) + Math.abs(t.amount);
  }
  const chaves = Object.keys(map).sort();
  if (!chaves.length) return [];
  const serie: BarPoint[] = [];
  for (let k = chaves[0]; k <= chaves[chaves.length - 1]; k = proximoMes(k)) {
    serie.push({ key: k, label: monthKeyLabel(k), value: map[k] || 0 });
  }
  return serie.slice(-12);
}

const MESES_LONGOS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** 'AAAA-MM' (ou 'demo-N') → índice 0–11 do mês. */
function indiceDoMes(key: string): number {
  if (key.startsWith('demo-')) return MONTH_NAMES.indexOf(DEMO_MONTHS[parseInt(key.slice(5), 10)] ?? '');
  return parseInt(key.slice(5, 7), 10) - 1;
}
/** 'novembro de 2026' — o modo demonstração não tem ano. */
function nomeDoMes(key: string): string {
  const nome = MESES_LONGOS[indiceDoMes(key)] ?? key;
  return key.startsWith('demo-') ? nome : `${nome} de ${key.slice(0, 4)}`;
}

type Visao = 'mes' | '6m' | '1a';
const VISOES: { key: Visao; label: string; meses: number }[] = [
  { key: 'mes', label: 'Mês',     meses: 1  },
  { key: '6m',  label: '6 meses', meses: 6  },
  { key: '1a',  label: '1 ano',   meses: 12 },
];

/** No mês, o eixo mostra o dia 1, os múltiplos de 5 e o último, sem encostar nele. */
const rotuloDoDia = (i: number, total: number) =>
  i === 0 || i === total - 1 || ((i + 1) % 5 === 0 && total - 1 - i >= 3);

const ehReceita = (t: Transaction) => t.amount > 0 || t.type === 'income';
const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const PAGAMENTO_DE_FATURA = /\bfatura\b.*\b(pag|pagto|pgto|pagamento)\b|\b(pag|pagto|pgto|pagamento)\b.*\bfatura\b|cartao\s+(de\s+)?credito\s+pagamento|pagamento\s+(minimo|de\s+cartao)/;

/**
 * O que cada lançamento é para o resumo e o gráfico:
 *  - investimento: aplicação ou resgate — dinheiro guardado, não gasto (o
 *    backend, no 50/30/20, conta investimento como poupança);
 *  - fatura: pagamento da fatura do cartão. Quando as compras do cartão estão
 *    no extrato (lançamento numa conta de cartão), contar o pagamento também
 *    dobraria o gasto. Sem elas — cartão não conectado, ou conectado sem
 *    compras sincronizadas — o pagamento é o único sinal desses gastos e
 *    continua contando;
 *  - gasto / receita: o resto, pelo sinal.
 * A mesma regra está no backend (app/forecast/natureza.py), que monta o resumo.
 */
type Natureza = 'gasto' | 'receita' | 'investimento' | 'fatura';
function natureza(t: Transaction, comprasDoCartaoNoExtrato: boolean): Natureza {
  if (/^(investiment|aplicac)/.test(semAcento(t.category || ''))) return 'investimento';
  const saida = !ehReceita(t);
  if (saida && comprasDoCartaoNoExtrato && PAGAMENTO_DE_FATURA.test(semAcento(t.description || ''))) return 'fatura';
  return saida ? 'gasto' : 'receita';
}

export const OrganizarPage: React.FC = () => {
  const navigate = useNavigate();
  const userId = localStorage.getItem('user_id') || '';
  const demo = isDemoMode(userId);
  const [visao, setVisao] = useState<Visao>('mes');
  const [mesEscolhido, setMesEscolhido] = useState<string | null>(null);

  const txnsQ = useQuery({
    queryKey: ['transactions', userId, '12m'],
    queryFn: () => nexaApi.getTransactionsWindow(userId, 12),
    enabled: !!userId,
    retry: 1, staleTime: 2 * 60 * 1000,
  });

  const goalsQ = useQuery({
    queryKey: ['goals', userId],
    queryFn: () => nexaApi.getGoals(userId),
    enabled: !!userId,
    retry: 1, staleTime: 2 * 60 * 1000,
  });

  const cardsQ = useQuery({
    queryKey: ['cards', userId],
    queryFn: () => nexaApi.getCards(),
    enabled: !!userId,
    retry: 1, staleTime: 2 * 60 * 1000,
  });

  const loading = txnsQ.isLoading || goalsQ.isLoading || cardsQ.isLoading;
  const txns: Transaction[] = txnsQ.data?.transactions || [];
  const goals: Goal[] = goalsQ.data?.goals || [];
  const realCards: CreditCard[] = cardsQ.data || [];

  // "Real" aqui = banco conectado com transações sincronizadas. Metas e
  // cartões têm suas próprias fontes (goals é manual; cards vem do sync do
  // Pluggy) — cada seção decide sozinha entre real / demo / vazio honesto.
  const hasReal = txns.length > 0;
  const hasRealGoals = goals.length > 0;
  const hasRealCards = realCards.length > 0;
  const showDemo = !hasReal && demo;
  const showEmpty = !hasReal && !demo;

  const contasDeCartao = new Set(realCards.map(c => c.account_id).filter(Boolean));
  const comprasDoCartao = txns.some(t => !!t.account_id && contasDeCartao.has(t.account_id));
  const ehGasto = (t: Transaction) => natureza(t, comprasDoCartao) === 'gasto';
  const monthSeries: BarPoint[] = hasReal
    ? buildMonthlySeries(txns, ehGasto)
    : showDemo ? DEMO_SPEND.map((v, i) => ({ key: `demo-${i}`, label: DEMO_MONTHS[i], value: v })) : [];

  // Mês em foco: o escolhido (setas ou clique no gráfico) ou o mais recente do extrato.
  const ultimoMes = monthSeries.length ? monthSeries[monthSeries.length - 1].key : null;
  const mesAtual = mesEscolhido && monthSeries.some(m => m.key === mesEscolhido) ? mesEscolhido : ultimoMes;
  const idxMes = monthSeries.findIndex(m => m.key === mesAtual);
  const abrirMes = (key: string) => { setMesEscolhido(key); setVisao('mes'); };

  const mesesDaVisao = VISOES.find(v => v.key === visao)?.meses ?? 1;
  const serieMensal = monthSeries.slice(-Math.min(mesesDaVisao, monthSeries.length));

  // Gasto por dia do mês em foco; o mês corrente para em hoje.
  let serieDiaria: Ponto[] = [];
  if (mesAtual) {
    const nomeCurto = MESES_LONGOS[indiceDoMes(mesAtual)] ?? '';
    let valores: number[];
    if (hasReal) {
      const [ano, mes] = mesAtual.split('-').map(n => parseInt(n, 10));
      const hoje = new Date();
      const diasNoMes = new Date(ano, mes, 0).getDate();
      const ultimoDia = ano === hoje.getFullYear() && mes === hoje.getMonth() + 1
        ? Math.min(hoje.getDate(), diasNoMes) : diasNoMes;
      valores = new Array(ultimoDia).fill(0);
      for (const t of txns) {
        if (!ehGasto(t) || t.date?.slice(0, 7) !== mesAtual) continue;
        const dia = parseInt(t.date.slice(8, 10), 10);
        if (dia >= 1 && dia <= ultimoDia) valores[dia - 1] += Math.abs(t.amount);
      }
    } else {
      const ponto = monthSeries[idxMes];
      valores = demoDailySeries(ponto?.value ?? 0, idxMes, 30);
    }
    serieDiaria = valores.map((v, i) => ({ key: `d-${i + 1}`, rotulo: String(i + 1), dica: `${i + 1} de ${nomeCurto}`, valor: v }));
  }
  const pontosMensais: Ponto[] = serieMensal.map(m => ({
    key: m.key, rotulo: m.label, dica: `Total de ${nomeDoMes(m.key)}`, valor: m.value,
  }));

  // Resumo e categorias seguem a visão: o mês em foco, ou os meses do gráfico.
  const mesesDoPeriodo = new Set(visao === 'mes' ? (mesAtual ? [mesAtual] : []) : serieMensal.map(m => m.key));
  const txnsDoPeriodo = txns.filter(t => mesesDoPeriodo.has(t.date?.slice(0, 7) || ''));
  const soma = (n: Natureza) => txnsDoPeriodo.filter(t => natureza(t, comprasDoCartao) === n);
  const totalIn  = soma('receita').reduce((s, t) => s + Math.abs(t.amount), 0);
  const gastosDoPeriodo = soma('gasto');
  const totalOut = gastosDoPeriodo.reduce((s, t) => s + Math.abs(t.amount), 0);
  // aplicações menos resgates: positivo = guardou; negativo = tirou do investimento
  const investido = soma('investimento').reduce((s, t) => s - t.amount, 0);
  const saldo    = totalIn - totalOut;

  const cats: { name: string; color: string; pct: number; val: string }[] =
    hasReal ? buildCats(gastosDoPeriodo) : showDemo ? DEMO_CATS : [];
  const periodoDasCategorias = visao === 'mes'
    ? (mesAtual ? `em ${MESES_LONGOS[indiceDoMes(mesAtual)]}` : undefined)
    : visao === '6m' ? 'últimos 6 meses' : 'último ano';

  const displayGoals = hasRealGoals ? goals : (!hasRealGoals && demo ? DEMO_GOALS : []);
  const displayCards: { bank_name?: string | null; brand?: string | null; level?: string | null; last4?: string | null; credit_limit?: number | null; available_credit_limit?: number | null; marketing_name?: string | null; primary_color?: string | null; balance_close_date?: string | null; balance_due_date?: string | null }[] =
    hasRealCards ? realCards : (!hasRealCards && demo ? DEMO_CARDS : []);

  const displayTxns = hasReal
    ? txns.slice(0, 8).map(t => ({
        desc: t.description,
        date: fmtDate(t.date),
        type: ehReceita(t) ? 'in' : 'out',
        val:  (ehReceita(t) ? '+' : '') + fmtBRL(t.amount),
      }))
    : showDemo ? DEMO_TXNS : [];

  return (
    <AppShell current="organizar">
      <style>{css}</style>
      <div className="op">
        <header>
          <div className="op-eyebrow">Organização</div>
          <h1 className="op-title">Seu dinheiro, <em>em ordem.</em></h1>
        </header>

        {/* ── Cartões ── */}
        {!loading && (
          <div className="op-panel">
            <div className="op-panel-head">
              <span className="op-panel-title">Cartões</span>
            </div>
            {displayCards.length === 0 && (
              <div className="op-empty" style={{ paddingBottom: 14 }}>
                <div className="op-empty-title">Nenhum cartão ainda</div>
                <div className="op-empty-sub">Conecte seu banco ou cadastre um cartão na mão.</div>
              </div>
            )}
            <CarteiraDeCartoes
              cartoes={displayCards.map(c => ({ ...c, nome: c.marketing_name, cor: c.primary_color }))}
              onAdicionar={() => navegarComTransicao(navigate, '/organizar/cartao/novo')}
            />
          </div>
        )}

        {/* ── Resumo + gráfico ── */}
        {loading ? (
          <div className="op-panel"><div className="op-skel" style={{ height: 240 }} /></div>
        ) : (
          <div className="op-panel">
            <div className="op-panel-head">
              {visao === 'mes' && mesAtual ? (
                <div className="op-mes-nav">
                  <button type="button" className="op-mes-seta" aria-label="Mês anterior"
                    disabled={idxMes <= 0} onClick={() => setMesEscolhido(monthSeries[idxMes - 1].key)}>
                    <svg width="12" height="12" viewBox="0 0 14 14" fill="none"><path d="M9 2.5 3.5 7 9 11.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" /></svg>
                  </button>
                  <span className="op-mes-nome">{nomeDoMes(mesAtual)}</span>
                  <button type="button" className="op-mes-seta" aria-label="Próximo mês"
                    disabled={idxMes >= monthSeries.length - 1} onClick={() => setMesEscolhido(monthSeries[idxMes + 1].key)}>
                    <svg width="12" height="12" viewBox="0 0 14 14" fill="none"><path d="M5 2.5 10.5 7 5 11.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" /></svg>
                  </button>
                </div>
              ) : (
                <span className="op-panel-title">{visao === '6m' ? 'Últimos 6 meses' : visao === '1a' ? 'Último ano' : 'Resumo do mês'}</span>
              )}
              {monthSeries.length > 0 && (
                <div className="op-period-tabs" role="group" aria-label="Período do gráfico">
                  {VISOES.map(v => (
                    <button key={v.key} type="button" aria-pressed={visao === v.key}
                      className={`op-period-tab${visao === v.key ? ' active' : ''}`} onClick={() => setVisao(v.key)}>
                      {v.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="op-hero-stat">
              <span className="op-hero-rotulo">Saldo</span>
              <span className={`op-hero-val ${hasReal ? '' : showDemo ? 'gold' : 'dim'}`}>
                {hasReal ? `${saldo < 0 ? '−' : ''}${fmtBRL(saldo)}` : showDemo ? 'R$ 3.000' : '—'}
              </span>
              <span className="op-hero-sub">
                <span>Receita {hasReal ? fmtBRL(totalIn) : showDemo ? 'R$ 7.000' : '—'}</span>
                <span className="op-hero-sep">·</span>
                <span>Gastos {hasReal ? fmtBRL(totalOut) : showDemo ? 'R$ 4.000' : '—'}</span>
              </span>
              {hasReal && Math.abs(investido) >= 0.01 && (
                <span className="op-hero-nota">
                  {investido > 0
                    ? `Investido ${fmtBRL(investido)} — guardado, fora dos gastos`
                    : `Resgatado ${fmtBRL(investido)} — veio do investimento, fora da receita`}
                </span>
              )}
            </div>

            {monthSeries.length > 0 ? (
              <>
                {/* a chave zera a coluna lida quando a visão ou o mês mudam */}
                {visao === 'mes'
                  ? <GraficoDeColunas key={`mes-${mesAtual}`} serie={serieDiaria} mostrarRotulo={rotuloDoDia} unidade="dia" />
                  : <GraficoDeColunas key={visao} serie={pontosMensais} destaque={mesAtual} onSelect={abrirMes} unidade="mês" />}
              </>
            ) : (
              <EmptyPanel icon="📈" title="Nenhum gasto registrado ainda" sub="Conecte seu banco pra ver a evolução dos seus gastos mês a mês." />
            )}
          </div>
        )}

        {/* ── Categorias, movimentações e metas: abrem ao clicar ── */}
        {!loading && (
          <div className="op-gavetas">
            <Gaveta id="op-categorias" titulo="Categorias" resumo={periodoDasCategorias}>
              {cats.length > 0 ? (
                <div className="op-cats">
                  {cats.map(c => (
                    <div key={c.name} className="op-cat">
                      <span className="op-cat-dot" style={{ background: c.color }} />
                      <span className="op-cat-name">{c.name}</span>
                      <span className="op-cat-pct">{c.pct}%</span>
                      <span className="op-cat-val">{c.val}</span>
                      <span className="op-cat-barra" aria-hidden="true"><span style={{ width: `${c.pct}%`, background: c.color }} /></span>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyPanel icon="◧" title="Sem gastos no período" sub="Quando houver gastos, eles aparecem aqui separados por categoria." />
              )}
            </Gaveta>

            <Gaveta id="op-movimentacoes" titulo="Movimentações recentes" resumo={displayTxns.length ? `últimas ${displayTxns.length}` : undefined}>
              {displayTxns.length > 0 ? (
                <div className="op-txn-list">
                  {displayTxns.map((t, i) => (
                    <div key={i} className="op-txn-row">
                      <svg className={`op-txn-arrow ${t.type}`} width="14" height="14" viewBox="0 0 14 14" fill="none">
                        {t.type === 'in'
                          ? <path d="M7 11V3M3.5 6.5 7 3l3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
                          : <path d="M7 3v8M3.5 7.5 7 11l3.5-3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>}
                      </svg>
                      <div className="op-txn-info">
                        <div className="op-txn-desc">{t.desc}</div>
                        <div className="op-txn-date">{t.date}</div>
                      </div>
                      <div className={`op-txn-val ${t.type}`}>{t.val}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyPanel icon="↔" title="Nenhuma movimentação ainda" sub="Suas transações aparecem aqui assim que você conectar uma conta." />
              )}
            </Gaveta>

            <Gaveta id="op-metas" titulo="Metas" resumo={displayGoals.length ? `${displayGoals.length} ${displayGoals.length === 1 ? 'meta' : 'metas'}` : undefined}>
              {displayGoals.length > 0 ? (
                <div className="op-goals">
                  {displayGoals.map((g: Goal | typeof DEMO_GOALS[0]) => {
                    const curr  = 'current_amount' in g ? g.current_amount : (g as { curr: number }).curr;
                    const total = 'target_amount'  in g ? g.target_amount  : (g as { total: number }).total;
                    const pct   = Math.min(100, Math.round((curr / total) * 100));
                    return (
                      <div key={g.name} className="op-goal-row">
                        <div className="op-goal-top">
                          <span className="op-goal-name">{g.name}</span>
                          <span className="op-goal-pct">{pct}%</span>
                        </div>
                        <div className="op-goal-track">
                          <div className="op-goal-fill" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="op-goal-sub">{fmtBRL(curr)} de {fmtBRL(total)}</div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyPanel icon="🎯" title="Nenhuma meta ainda" sub="Peça ao Chat IA para criar sua primeira meta e acompanhe o progresso por aqui." />
              )}
            </Gaveta>
          </div>
        )}

        {/* ── CTA banco ── */}
        {showEmpty && !loading && (
          <div className="op-cta">
            <div>
              <div className="op-cta-text">Conecte seu banco para dados reais</div>
              <div className="op-cta-sub">Open Finance · leitura apenas · criptografado</div>
            </div>
            <button className="op-cta-btn" onClick={() => navigate('/connections')}>Conectar banco →</button>
          </div>
        )}
      </div>
    </AppShell>
  );
};
