import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { nexaApi } from '../api/nexa';
import { isDemoMode } from '../utils/demoMode';
import { navegarComTransicao } from '../utils/transicao';
import { CarteiraDeCartoes } from '../components/cartao/CarteiraDeCartoes';
import type { Transaction, Goal, CreditCard } from '../api/types';

// ─── Gráfico de área — linha + gradiente, a versão original ──────────────────
interface BarPoint { key: string; label: string; value: number }

function AreaChart({ series, currentKey, onSelect, color = '#D4A820', currentColor = '#F0C840', h = 190 }: {
  series: BarPoint[]; currentKey?: string | null; onSelect?: (key: string) => void; color?: string; currentColor?: string; h?: number;
}) {
  if (!series.length) return null;
  const w = 400;
  const values = series.map(s => s.value);
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const pad = 8;
  const pts = series.map((s, i) => ({
    x: pad + (i / (series.length - 1 || 1)) * (w - pad * 2),
    y: h - pad - ((s.value - min) / range) * (h - pad * 2),
  }));
  const linePath = `M ${pts.map(p => `${p.x},${p.y}`).join(' L ')}`;
  const areaPath = `${linePath} L ${pts[pts.length - 1].x},${h - pad} L ${pts[0].x},${h - pad} Z`;

  return (
    <div className="op-line-wrap">
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: h, display: 'block' }} preserveAspectRatio="none">
        <defs>
          <linearGradient id="op-ag" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.14" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#op-ag)" />
        <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="miter" strokeLinecap="square" />
        {pts.map((p, i) => {
          const isCurrent = series[i].key === currentKey;
          return (
            <g key={series[i].key}>
              {/* ponto quadrado: o gráfico segue a régua reta do dossiê */}
              <rect x={p.x - (isCurrent ? 4.5 : 2.5)} y={p.y - (isCurrent ? 4.5 : 2.5)}
                width={isCurrent ? 9 : 5} height={isCurrent ? 9 : 5} fill={isCurrent ? currentColor : color} />
              {onSelect && (
                <circle cx={p.x} cy={p.y} r="11" fill="transparent" style={{ cursor: 'pointer' }} onClick={() => onSelect(series[i].key)} />
              )}
            </g>
          );
        })}
      </svg>
      <div className="op-chart-labels">
        {series.map(s => (
          <span key={s.key} className={`op-chart-label${s.key === currentKey ? ' current' : ''}`}>{s.label}</span>
        ))}
      </div>
    </div>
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
   caixas — cada bloco é uma seção com régua em cima e rótulo em mono; o
   número que importa em Anton. Os cartões continuam no visual do emissor. */
const css = `
  .op { font-family: var(--f-texto); display: flex; flex-direction: column; min-height: 100vh; background: var(--ds-preto); color: var(--ds-papel); padding: 40px 40px 56px; gap: 40px; box-sizing: border-box; max-width: 1200px; }

  .op-eyebrow { font-family: var(--f-mono); font-size: 0.72rem; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); margin-bottom: 12px; }
  .op-title { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2.4rem, 5.5vw, 3.6rem); line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; margin: 0; }
  .op-title em { font-style: normal; display: inline-block; line-height: 1.02; background: var(--ds-ouro); color: var(--ds-preto); padding: 0 0.14em; }

  /* Resumo — o saldo em Anton, receita e gastos em mono */
  .op-hero-stat { display: flex; flex-direction: column; gap: 8px; padding: 4px 0 26px; }
  .op-hero-val { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2.6rem, 6vw, 3.6rem); line-height: 0.95; font-variant-numeric: tabular-nums; color: var(--ds-papel); }
  .op-hero-val.gold  { color: var(--ds-ouro); }
  .op-hero-val.green { color: #2EC8A4; }
  .op-hero-val.red   { color: #F07A64; }
  .op-hero-val.dim   { color: var(--ds-cinza); }
  .op-hero-sub { font-family: var(--f-mono); font-size: 0.8rem; color: var(--ds-cinza); }
  .op-hero-sub .green { color: #2EC8A4; }
  .op-hero-sub .red   { color: #F07A64; }
  .op-hero-sep { margin: 0 10px; color: var(--ds-cinza); }

  /* Período — bloco dourado, como o menu */
  .op-period-tabs { display: flex; gap: 4px; }
  .op-period-tab {
    font-family: var(--f-mono); font-size: 0.7rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
    color: var(--ds-cinza); background: none; border: none; border-radius: 0;
    padding: 6px 10px; cursor: pointer; transition: color 0.15s, background 0.15s;
  }
  .op-period-tab.active { color: var(--ds-preto); background: var(--ds-ouro); }
  .op-period-tab:focus-visible, .op-back-btn:focus-visible, .op-week-arrow:focus-visible { outline: 3px solid var(--ds-ouro); outline-offset: 2px; }

  /* Voltar do drill-down diário */
  .op-back-btn { display: flex; align-items: center; gap: 8px; font-family: var(--f-mono); font-size: 0.74rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ds-papel); background: none; border: none; padding: 0; cursor: pointer; }
  .op-chart-hint { font-family: var(--f-mono); font-size: 0.68rem; color: var(--ds-cinza); margin-top: 12px; }

  /* Semana no drill-down diário */
  .op-week-nav { display: flex; align-items: center; justify-content: center; gap: 18px; margin-bottom: 20px; }
  .op-week-label { font-family: var(--f-mono); font-size: 0.9rem; font-weight: 600; min-width: 220px; text-align: center; font-variant-numeric: tabular-nums; }
  .op-week-arrow {
    width: 34px; height: 34px; border-radius: 0; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    background: none; border: 2px solid rgba(237,230,214,0.3); color: var(--ds-papel); cursor: pointer;
    transition: border-color 0.15s, color 0.15s;
  }
  .op-week-arrow:disabled { opacity: 0.25; cursor: default; }

  /* minmax(0, 1fr): com 1fr a coluna crescia até a largura mínima da fileira de
     cartões e a página ganhava rolagem horizontal; assim a fileira rola por dentro */
  .op-row { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 40px; align-items: start; }
  .op-row.full { grid-template-columns: minmax(0, 1fr); }

  /* Seção: régua em cima, sem caixa */
  .op-panel { border-top: 2px solid var(--ds-papel); padding-top: 14px; position: relative; min-width: 0; }
  .op-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; }
  .op-panel-title { font-family: var(--f-mono); font-size: 0.72rem; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); }

  /* Vazio */
  .op-empty { display: flex; flex-direction: column; align-items: flex-start; padding: 8px 0; gap: 6px; }
  .op-empty-icon { display: none; }
  .op-empty-title { font-family: var(--f-titulo); font-size: 1.2rem; text-transform: uppercase; }
  .op-empty-sub { font-family: var(--f-mono); font-size: 0.74rem; color: var(--ds-cinza); max-width: 320px; line-height: 1.6; }

  /* Gráfico */
  .op-line-wrap { display: flex; flex-direction: column; }
  .op-chart-labels { display: flex; justify-content: space-between; margin-top: 8px; }
  .op-chart-label { font-family: var(--f-mono); font-size: 0.62rem; color: var(--ds-cinza); font-variant-numeric: tabular-nums; text-transform: uppercase; }
  .op-chart-label.current { color: var(--ds-ouro); font-weight: 600; }

  /* Categorias */
  .op-cats { display: flex; flex-wrap: wrap; column-gap: 24px; row-gap: 10px; padding-top: 14px; margin-top: 4px; border-top: 1px dashed rgba(237,230,214,0.2); }
  .op-cat-chip { display: flex; align-items: center; gap: 8px; }
  .op-cat-dot { width: 8px; height: 8px; border-radius: 0; flex-shrink: 0; }
  .op-cat-name { font-family: var(--f-mono); font-size: 0.74rem; color: var(--ds-cinza); }
  .op-cat-val  { font-family: var(--f-mono); font-size: 0.74rem; font-weight: 600; color: var(--ds-papel); font-variant-numeric: tabular-nums; }

  /* Metas */
  .op-goals { display: flex; flex-direction: column; gap: 18px; }
  .op-goal-row { display: flex; flex-direction: column; gap: 7px; }
  .op-goal-top { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
  .op-goal-name { font-size: 0.9rem; font-weight: 600; }
  .op-goal-pct  { font-family: var(--f-mono); font-size: 0.74rem; font-weight: 600; color: var(--ds-ouro); }
  .op-goal-track { height: 8px; background: rgba(237,230,214,0.1); border-radius: 0; overflow: hidden; }
  .op-goal-fill  { height: 100%; border-radius: 0; background: var(--ds-ouro); transition: width 0.6s ease; }
  .op-goal-sub   { font-family: var(--f-mono); font-size: 0.68rem; color: var(--ds-cinza); font-variant-numeric: tabular-nums; }

  /* Movimentações */
  .op-txn-list { display: flex; flex-direction: column; }
  .op-txn-row { display: flex; align-items: center; gap: 14px; padding: 12px 0; border-bottom: 1px solid rgba(237,230,214,0.1); }
  .op-txn-row:last-child { border-bottom: none; }
  .op-txn-arrow { flex-shrink: 0; display: flex; }
  .op-txn-arrow.in  { color: #2EC8A4; }
  .op-txn-arrow.out { color: var(--ds-cinza); }
  .op-txn-info { flex: 1; min-width: 0; }
  .op-txn-desc { font-size: 0.88rem; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .op-txn-date { font-family: var(--f-mono); font-size: 0.66rem; color: var(--ds-cinza); margin-top: 2px; }
  .op-txn-val  { font-family: var(--f-mono); font-size: 0.86rem; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .op-txn-val.in  { color: #2EC8A4; }
  .op-txn-val.out { color: var(--ds-papel); }

  /* Cartões: a carteira (CarteiraDeCartoes) traz o próprio visual */

  @media (hover: hover) {
    .op-period-tab:not(.active):hover, .op-back-btn:hover { color: var(--ds-papel); }
    .op-week-arrow:hover:not(:disabled) { border-color: var(--ds-ouro); color: var(--ds-ouro); }
    .op-cta-btn:hover { background: var(--ds-papel); }
  }

  /* Conectar banco */
  .op-cta { display: flex; align-items: center; justify-content: space-between; gap: 20px; border-top: 2px solid var(--ds-papel); padding-top: 18px; }
  .op-cta-text { font-family: var(--f-titulo); font-size: 1.2rem; text-transform: uppercase; letter-spacing: 0.03em; }
  .op-cta-sub  { font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); margin-top: 4px; }
  .op-cta-btn  { padding: 11px 18px; background: var(--ds-ouro); color: var(--ds-preto); border: none; border-radius: 0; font-family: var(--f-mono); font-size: 0.78rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; cursor: pointer; white-space: nowrap; transition: background 0.15s; flex-shrink: 0; }

  /* Carregando */
  .op-skel { background: rgba(237,230,214,0.06); border-radius: 0; animation: op-pulse 1.2s ease-in-out infinite; }
  @keyframes op-pulse { 0%,100%{opacity:0.5} 50%{opacity:1} }

  @media (max-width: 1024px) {
    .op-row  { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 600px) {
    .op { padding: 24px 16px 36px; gap: 32px; }
    .op-cta { flex-direction: column; align-items: flex-start; }
    .op-cta-btn { width: 100%; }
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
  return `R$ ${Math.abs(n).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`;
}

function fmtDate(d: string) {
  try { return new Date(d).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }); }
  catch { return d; }
}

function buildCats(txns: Transaction[]) {
  const map: Record<string, number> = {};
  for (const t of txns) {
    if (t.amount < 0 || t.type === 'expense') {
      const k = t.category || 'Outros';
      map[k] = (map[k] || 0) + Math.abs(t.amount);
    }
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

// Agrupa por mês-calendário real (YYYY-MM) — ordenado cronologicamente, não
// pela ordem de chegada da API, pra bater com o mês que o usuário clicar.
function buildMonthlySeries(txns: Transaction[], isMatch: (t: Transaction) => boolean): BarPoint[] {
  const map: Record<string, number> = {};
  for (const t of txns) {
    if (!isMatch(t)) continue;
    const m = t.date?.slice(0, 7) || '';
    if (!m) continue;
    map[m] = (map[m] || 0) + Math.abs(t.amount);
  }
  return Object.entries(map)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, value]) => ({ key, label: monthKeyLabel(key), value }))
    .slice(-12);
}

const PERIODS = [
  { key: '1a', label: '1 Ano',   months: 12 },
  { key: '6m', label: '6 Meses', months: 6  },
];

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export const OrganizarPage: React.FC = () => {
  const navigate = useNavigate();
  const userId = localStorage.getItem('user_id') || '';
  const demo = isDemoMode(userId);
  const [period, setPeriod] = useState('1a');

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


  const monthSeries: BarPoint[] = hasReal
    ? buildMonthlySeries(txns, t => t.amount < 0 || t.type === 'expense')
    : showDemo ? DEMO_SPEND.map((v, i) => ({ key: `demo-${i}`, label: DEMO_MONTHS[i], value: v })) : [];
  const periodMonths = PERIODS.find(p => p.key === period)?.months ?? 12;
  const chartSeries = monthSeries.slice(-Math.min(periodMonths, monthSeries.length));
  const currentMonthKey = monthSeries.length ? monthSeries[monthSeries.length - 1].key : null;

  // As categorias seguem o período do gráfico (1 ano / 6 meses), não a amostra baixada.
  const mesesDoGrafico = new Set(chartSeries.map(m => m.key));
  const cats: { name: string; color: string; pct: number; val: string }[] =
    hasReal ? buildCats(txns.filter(t => mesesDoGrafico.has(t.date?.slice(0, 7) || ''))) : showDemo ? DEMO_CATS : [];

  const [drillKey, setDrillKey] = useState<string | null>(null);
  const [weekIdx, setWeekIdx] = useState(0);
  // a semana volta para a primeira sempre que o mês detalhado muda
  const selecionarMes = (key: string | null) => { setDrillKey(key); setWeekIdx(0); };
  const drillPoint = drillKey ? monthSeries.find(m => m.key === drillKey) || null : null;

  let monthDaily: number[] = [];
  let weekdayOf: (day: number) => number = () => 0;
  if (drillPoint) {
    if (hasReal) {
      const [yStr, mStr] = drillPoint.key.split('-');
      const year = parseInt(yStr, 10);
      const month = parseInt(mStr, 10);
      const daysInMonth = new Date(year, month, 0).getDate();
      monthDaily = new Array(daysInMonth).fill(0);
      for (const t of txns) {
        if ((t.amount < 0 || t.type === 'expense') && t.date?.slice(0, 7) === drillPoint.key) {
          const day = parseInt(t.date.slice(8, 10), 10);
          if (day >= 1 && day <= daysInMonth) monthDaily[day - 1] += Math.abs(t.amount);
        }
      }
      weekdayOf = (day) => new Date(year, month - 1, day).getDay();
    } else {
      const seed = parseInt(drillPoint.key.replace('demo-', ''), 10) || 0;
      monthDaily = demoDailySeries(drillPoint.value, seed, 30);
      weekdayOf = (day) => (day - 1) % 7;
    }
  }

  const weeks: number[][] = [];
  for (let i = 0; i < monthDaily.length; i += 7) weeks.push(monthDaily.slice(i, i + 7));
  const currentWeekDays = weeks[weekIdx] || [];
  const weekSeries: BarPoint[] = currentWeekDays.map((v, i) => {
    const day = weekIdx * 7 + i + 1;
    return { key: `d-${day}`, label: WEEKDAYS[weekdayOf(day)], value: v };
  });
  const weekStart = weekIdx * 7 + 1;
  const weekEnd = weekIdx * 7 + currentWeekDays.length;

  const displayGoals = hasRealGoals ? goals : (!hasRealGoals && demo ? DEMO_GOALS : []);
  const displayCards: { bank_name?: string | null; brand?: string | null; level?: string | null; last4?: string | null; credit_limit?: number | null; available_credit_limit?: number | null; marketing_name?: string | null; primary_color?: string | null; balance_close_date?: string | null; balance_due_date?: string | null }[] =
    hasRealCards ? realCards : (!hasRealCards && demo ? DEMO_CARDS : []);

  // "Resumo do mês" = o mês clicado no gráfico, ou o mais recente do extrato
  const mesDoResumo = drillPoint?.key ?? currentMonthKey;
  const txnsDoMes = txns.filter(t => t.date?.slice(0, 7) === mesDoResumo);
  const totalIn  = txnsDoMes.filter(t => t.amount > 0 || t.type === 'income').reduce((s, t) => s + Math.abs(t.amount), 0);
  const totalOut = txnsDoMes.filter(t => t.amount < 0 || t.type === 'expense').reduce((s, t) => s + Math.abs(t.amount), 0);
  const saldo    = totalIn - totalOut;

  const displayTxns = hasReal
    ? txns.slice(0, 8).map(t => ({
        desc: t.description,
        date: fmtDate(t.date),
        type: t.amount > 0 || t.type === 'income' ? 'in' : 'out',
        val:  (t.amount > 0 || t.type === 'income' ? '+' : '') + fmtBRL(t.amount),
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

        {/* ── Resumo + finanças por mês (um painel só) ── */}
        {loading ? (
          <div className="op-panel"><div className="op-skel" style={{ height: 240 }} /></div>
        ) : (
          <div className="op-panel">
            <div className="op-panel-head">
              {drillPoint ? (
                <button type="button" className="op-back-btn" onClick={() => selecionarMes(null)}>
                  <svg width="13" height="13" viewBox="0 0 14 14" fill="none"><path d="M9 2.5 3.5 7 9 11.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  Gastos em {drillPoint.label}
                </button>
              ) : (
                <span className="op-panel-title">Resumo do mês</span>
              )}
              {!drillPoint && (hasReal || showDemo) && (
                <div className="op-period-tabs">
                  {PERIODS.map(p => (
                    <button key={p.key} type="button" className={`op-period-tab${period === p.key ? ' active' : ''}`} onClick={() => setPeriod(p.key)}>
                      {p.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="op-hero-stat">
              <span className={`op-hero-val ${hasReal ? (saldo >= 0 ? 'green' : 'red') : showDemo ? 'gold' : 'dim'}`}>
                {hasReal ? fmtBRL(saldo) : showDemo ? 'R$ 3.000' : '—'}
              </span>
              <span className="op-hero-sub">
                <span className="green">Receita {hasReal ? fmtBRL(totalIn) : showDemo ? 'R$ 7.000' : '—'}</span>
                <span className="op-hero-sep">·</span>
                <span className="red">Gastos {hasReal ? fmtBRL(totalOut) : showDemo ? 'R$ 4.000' : '—'}</span>
              </span>
            </div>

            {drillPoint ? (
              <>
                <div className="op-week-nav">
                  <button type="button" className="op-week-arrow" onClick={() => setWeekIdx(i => i - 1)} disabled={weekIdx === 0}>
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M9 2.5 3.5 7 9 11.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  </button>
                  <span className="op-week-label">Semana {weekIdx + 1} · dia {weekStart} a {weekEnd}</span>
                  <button type="button" className="op-week-arrow" onClick={() => setWeekIdx(i => i + 1)} disabled={weekIdx >= weeks.length - 1}>
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M5 2.5 10.5 7 5 11.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  </button>
                </div>
                <AreaChart series={weekSeries} h={220} />
              </>
            ) : monthSeries.length > 0 ? (
              <>
                <AreaChart
                  series={chartSeries}
                  currentKey={currentMonthKey}
                  onSelect={selecionarMes}
                  h={190}
                />
                <p className="op-chart-hint">Clique num mês pra ver o gasto por semana.</p>
                {cats.length > 0 && (
                  <div className="op-cats">
                    {cats.map(c => (
                      <div key={c.name} className="op-cat-chip">
                        <div className="op-cat-dot" style={{ background: c.color }} />
                        <span className="op-cat-name">{c.name}</span>
                        <span className="op-cat-val">{c.val}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <EmptyPanel icon="📈" title="Nenhum gasto registrado ainda" sub="Conecte seu banco pra ver a evolução dos seus gastos mês a mês." />
            )}
          </div>
        )}

        {/* ── Transações + Metas ── */}
        {!loading && (
          <div className="op-row">
            <div className="op-panel">
              <div className="op-panel-head">
                <span className="op-panel-title">Movimentações recentes</span>
              </div>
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
            </div>

            <div className="op-panel">
              <div className="op-panel-head">
                <span className="op-panel-title">Metas</span>
              </div>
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
                <EmptyPanel icon="🎯" title="Nenhuma meta ainda" sub="Crie sua primeira meta financeira e acompanhe o progresso por aqui." />
              )}
            </div>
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
