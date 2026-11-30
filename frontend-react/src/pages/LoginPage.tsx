import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { destinoSeguro } from '../utils/destinoSeguro';
import toast from 'react-hot-toast';
import { API_BASE_URL } from '../api/client';

// ─── Slot-machine letter (ticker financeiro) ─────────────────────────────────
const SLOT_CHARS = ['$', '¥', '€', '%', '+', '#', '8', '4', '2', '1', '9', '6', '3', '7', '0', '5'];

const SlotLetter: React.FC<{ char: string; delay: number }> = ({ char, delay }) => {
  const outerRef = useRef<HTMLSpanElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const chars = [...SLOT_CHARS, char];

  useEffect(() => {
    const outer = outerRef.current;
    const track = trackRef.current;
    if (!outer || !track) return;
    // Começa invisible — nenhum char fica estático antes do spin
    outer.style.opacity = '0';
    const tid = setTimeout(() => {
      const h = outer.getBoundingClientRect().height;
      if (h > 0) {
        outer.style.transition = 'opacity 0.18s ease';
        outer.style.opacity = '1';
        track.style.transition = 'transform 1.1s cubic-bezier(0.16, 1, 0.3, 1)';
        track.style.transform = `translateY(-${(chars.length - 1) * h}px)`;
      }
    }, delay);
    return () => clearTimeout(tid);
  }, [chars.length, delay]);

  return (
    <span
      ref={outerRef}
      style={{ overflow: 'hidden', display: 'inline-block', height: '1em', verticalAlign: 'top', lineHeight: 1 }}
    >
      <div ref={trackRef} style={{ lineHeight: 1, willChange: 'transform' }}>
        {chars.map((c, i) => (
          <span key={i} style={{ display: 'block', height: '1em', lineHeight: 1, textAlign: 'center' }}>{c}</span>
        ))}
      </div>
    </span>
  );
};

// ─── Canvas de Colmeia — a tela começa toda preta; por onde o mouse passa a
// colmeia vai aparecendo em degradê e em camadas, e apaga devagar depois:
//   1. brilho dourado difuso sob o cursor;
//   2. contorno dos favos — aparece primeiro, já na borda do degradê;
//   3. preenchimento dourado — do meio do degradê para dentro;
//   4. núcleo — contorno forte, favos um pouco maiores e afastados do cursor.
// A marca d'água e o anel (.lp-camadas) são revelados pelo mesmo cursor, via
// as variáveis --hive-mx/--hive-my que este componente atualiza. ───
const HoneycombCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const DPR = Math.min(window.devicePixelRatio || 1, 2);
    const SIZE = 28;
    const GAP = 1.5;
    const SQRT3 = Math.sqrt(3);
    const R_REVELA = 300;  // raio do degradê que revela a colmeia
    const R_EMPURRA = 120; // raio do núcleo que afasta os favos
    const PUSH = 9;        // deslocamento máximo de um favo, em px
    const APAGA = 0.985;   // por quadro (~60/s): o rastro some em ~1,5 s
    // Quem pediu menos movimento no sistema vê a revelação, sem deslocamento.
    const semMovimento = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    type Hex = { cx: number; cy: number; phase: number; energia: number; ox: number; oy: number };
    let hexes: Hex[] = [];
    let mouse: { x: number; y: number } | null = null;
    const raiz = document.documentElement;

    // O canvas fica atrás do conteúdo (pointer-events: none), então o cursor
    // é lido na janela — funciona mesmo com o card de login por cima.
    const onMove = (e: PointerEvent) => {
      mouse = { x: e.clientX, y: e.clientY };
      raiz.style.setProperty('--hive-mx', `${e.clientX}px`);
      raiz.style.setProperty('--hive-my', `${e.clientY}px`);
      raiz.dataset.hiveMouse = '1';
    };
    const onLeave = () => {
      mouse = null;
      delete raiz.dataset.hiveMouse; // as camadas da marca d'água apagam por transição
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    raiz.addEventListener('mouseleave', onLeave);
    window.addEventListener('blur', onLeave);

    const build = () => {
      hexes = [];
      const W = window.innerWidth;
      const H = window.innerHeight;
      const cw = (SIZE + GAP) * 1.5;
      const rh = SQRT3 * (SIZE + GAP * 0.5);
      for (let c = -1; c <= Math.ceil(W / cw) + 1; c++) {
        for (let r = -1; r <= Math.ceil(H / rh) + 1; r++) {
          hexes.push({
            cx: c * cw + SIZE,
            cy: r * rh + (c % 2 !== 0 ? rh / 2 : 0) + SIZE,
            phase: Math.random() * Math.PI * 2,
            energia: 0, ox: 0, oy: 0,
          });
        }
      }
    };

    const resize = () => {
      canvas.width = window.innerWidth * DPR;
      canvas.height = window.innerHeight * DPR;
      ctx.scale(DPR, DPR);
      build();
    };

    resize();
    window.addEventListener('resize', resize);

    const drawHex = (cx: number, cy: number, r: number) => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const x = cx + r * Math.cos(a);
        const y = cy + r * Math.sin(a);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    const t0 = performance.now();

    const frame = (now: number) => {
      const t = (now - t0) / 1000;
      const W = window.innerWidth;
      const H = window.innerHeight;
      ctx.clearRect(0, 0, W, H);

      // Camada 1 — brilho difuso sob o cursor, por baixo dos favos.
      if (mouse) {
        const g = ctx.createRadialGradient(mouse.x, mouse.y, 0, mouse.x, mouse.y, R_REVELA * 1.25);
        g.addColorStop(0, 'rgba(212,168,32,0.10)');
        g.addColorStop(0.45, 'rgba(212,168,32,0.035)');
        g.addColorStop(1, 'rgba(212,168,32,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }

      for (const h of hexes) {
        let alvo = 0, px = 0, py = 0;
        if (mouse) {
          const dx = h.cx - mouse.x;
          const dy = h.cy - mouse.y;
          const d = Math.hypot(dx, dy);
          if (d < R_REVELA) {
            const k = 1 - d / R_REVELA;
            alvo = k * k * (3 - 2 * k); // smoothstep: borda do degradê bem suave
            if (!semMovimento && d < R_EMPURRA && d > 0.001) {
              const f = (1 - d / R_EMPURRA) ** 2;
              px = (dx / d) * PUSH * f;
              py = (dy / d) * PUSH * f;
            }
          }
        }
        // Acende rápido e apaga devagar: é o rastro que "vai aparecendo".
        h.energia = alvo > h.energia ? h.energia + (alvo - h.energia) * 0.35 : h.energia * APAGA;
        h.ox += (px - h.ox) * 0.14;
        h.oy += (py - h.oy) * 0.14;

        const e = h.energia;
        if (e < 0.012) continue; // apagado: ali o fundo continua preto

        const cintila = 0.85 + 0.15 * Math.sin(t * 1.4 + h.phase);
        const s = (SIZE - GAP * 0.5) * (1 + Math.max(0, e - 0.7) * 0.12);
        drawHex(h.cx + h.ox, h.cy + h.oy, s);

        // Camada 3 — preenchimento dourado, do meio do degradê para dentro.
        if (e > 0.3) {
          ctx.fillStyle = `rgba(212,168,32,${(e - 0.3) * 0.32 * cintila})`;
          ctx.fill();
        }
        // Camadas 2 e 4 — contorno: fraco na borda, forte e mais grosso no núcleo.
        ctx.strokeStyle = `rgba(212,168,32,${Math.min(1, e * 0.55 + Math.max(0, e - 0.65) * 1.2) * cintila})`;
        ctx.lineWidth = e > 0.65 ? 1.5 : 0.9;
        ctx.stroke();
      }

      rafRef.current = requestAnimationFrame(frame);
    };

    rafRef.current = requestAnimationFrame(frame);

    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      raiz.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('blur', onLeave);
      raiz.style.removeProperty('--hive-mx');
      raiz.style.removeProperty('--hive-my');
      delete raiz.dataset.hiveMouse;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      style={{ position: 'fixed', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0 }}
    />
  );
};

// ─── CSS ─────────────────────────────────────────────────────────────────────
const css = `
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  .lp-root {
    font-family: 'Satoshi', system-ui, sans-serif;
    min-height: 100vh;
    background: #000;
    color: #F3EFEA;
    position: relative;
    overflow: hidden;
  }

  /* ── Shimmer animation ── */
  @keyframes shimmer {
    0%   { background-position: 200% center; }
    100% { background-position: -200% center; }
  }
  @keyframes scramble-cursor {
    0%,100% { opacity: 1; }
    50%      { opacity: 0; }
  }
  @keyframes lp-fadeUp {
    from { opacity: 0; transform: translateY(22px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  @keyframes pulse-ring {
    0%,100% { opacity: 0.18; transform: translate(-50%,-50%) scale(1); }
    50%      { opacity: 0.07; transform: translate(-50%,-50%) scale(1.06); }
  }

  /* ── Camadas reveladas pelo cursor (marca d'água + anel) ──
     Começam invisíveis; a máscara radial segue o mouse (--hive-mx/--hive-my,
     atualizadas pelo HoneycombCanvas) e some por transição quando ele sai. */
  .lp-camadas {
    position: fixed; inset: 0; pointer-events: none; z-index: 1;
    opacity: 0; transition: opacity 1.4s ease;
    -webkit-mask-image: radial-gradient(circle 420px at var(--hive-mx, 50%) var(--hive-my, 50%), #000 0%, rgba(0,0,0,0.35) 45%, transparent 100%);
    mask-image: radial-gradient(circle 420px at var(--hive-mx, 50%) var(--hive-my, 50%), #000 0%, rgba(0,0,0,0.35) 45%, transparent 100%);
  }
  html[data-hive-mouse] .lp-camadas { opacity: 1; transition-duration: 0.5s; }

  /* ── Marca d'água HIVE enorme — une as duas colunas ── */
  .lp-wm {
    position: fixed;
    left: 50%; top: 50%;
    transform: translate(-50%, -50%);
    font-size: min(52vw, 520px);
    font-weight: 900;
    letter-spacing: -0.06em;
    color: transparent;
    -webkit-text-stroke: 1px rgba(212,168,32,0.16);
    pointer-events: none;
    z-index: 0;
    user-select: none;
    line-height: 1;
    white-space: nowrap;
  }

  /* ── Anel pulsante atrás do form ── */
  .lp-ring {
    position: fixed;
    width: 520px; height: 520px;
    border-radius: 50%;
    border: 1px solid rgba(212,168,32,0.1);
    left: 72%; top: 50%;
    transform: translate(-50%,-50%);
    pointer-events: none;
    z-index: 0;
    animation: pulse-ring 4s ease-in-out infinite;
  }
  .lp-ring::before {
    content: '';
    position: absolute;
    inset: 40px;
    border-radius: 50%;
    border: 1px solid rgba(212,168,32,0.06);
  }

  /* ── Layout ── */
  .lp-layout {
    position: relative;
    z-index: 2;
    display: grid;
    grid-template-columns: 1fr 400px;
    min-height: 100vh;
    padding: 52px 80px;
    gap: 0;
    align-items: center;
    max-width: 1280px;
    margin: 0 auto;
  }

  /* Linha vertical de conexão entre os dois lados */
  .lp-divider {
    position: absolute;
    left: calc(50% + 20px);
    top: 12%;
    height: 76%;
    width: 1px;
    background: linear-gradient(to bottom,
      transparent 0%,
      rgba(212,168,32,0.2) 25%,
      rgba(212,168,32,0.2) 75%,
      transparent 100%
    );
    z-index: 2;
    pointer-events: none;
  }
  /* Nó dourado no meio da linha */
  .lp-divider::after {
    content: '';
    position: absolute;
    left: 50%; top: 50%;
    transform: translate(-50%,-50%);
    width: 5px; height: 5px;
    border-radius: 50%;
    background: #D4A820;
    box-shadow: 0 0 10px rgba(212,168,32,0.6);
  }

  /* ── ESQUERDO ── */
  .lp-left {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: calc(100vh - 104px);
    padding-right: 32px;
    animation: lp-fadeUp 0.7s cubic-bezier(.16,1,.3,1) both;
  }

  /* Logo com shimmer */
  .lp-logo {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .lp-logo-word {
    font-size: 2.2rem;
    font-weight: 900;
    letter-spacing: 0.03em;
    color: #D4A820;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    display: inline-flex;
    align-items: flex-start;
    gap: 0;
  }

  .lp-hero { flex: 1; display: flex; flex-direction: column; justify-content: center; }

  .lp-headline {
    font-size: clamp(3.8rem, 6vw, 6.5rem);
    font-weight: 900;
    line-height: 0.9;
    letter-spacing: -0.05em;
    text-transform: uppercase;
    color: #F3EFEA;
    margin-bottom: 32px;
  }

  /* "FILTRO." com shimmer de ouro */
  .lp-headline em {
    font-style: normal;
    display: block;
    background: linear-gradient(100deg, #C89010 0%, #F8E060 30%, #D4A820 55%, #F8E060 78%, #C89010 100%);
    background-size: 400% auto;
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-clip: text;
    animation: shimmer 3.5s linear infinite;
    position: relative;
    width: fit-content;
  }

  .lp-sub {
    font-size: 0.95rem;
    font-weight: 400;
    line-height: 1.8;
    color: rgba(243,239,234,0.68);
    max-width: 340px;
  }

  .lp-tags {
    display: flex;
    gap: 8px;
    margin-top: 28px;
  }
  .lp-tag {
    font-size: 0.63rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: rgba(243,239,234,0.3);
    border: 1px solid rgba(243,239,234,0.1);
    border-radius: 20px;
    padding: 4px 10px;
  }

  .lp-footer {
    font-size: 0.72rem;
    color: rgba(243,239,234,0.48);
    letter-spacing: 0.04em;
  }

  /* ── DIREITO ── */
  .lp-right {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: center;
    animation: lp-fadeUp 0.7s cubic-bezier(.16,1,.3,1) 0.12s both;
  }
  .lp-right-inner {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .lp-help-row {
    display: flex;
    justify-content: flex-end;
    margin-bottom: 10px;
  }

  .lp-card {
    width: 100%;
    background: rgba(16, 13, 9, 0.94);
    border: 1px solid rgba(212,168,32,0.28);
    border-radius: 20px;
    padding: 28px 30px 26px;
    position: relative;
    overflow: hidden;
    box-shadow: 0 0 0 1px rgba(212,168,32,0.06), 0 8px 40px rgba(0,0,0,0.5), 0 0 60px rgba(212,168,32,0.04);
  }
  /* Linha dourada topo — mais visível */
  .lp-card::before {
    content: '';
    position: absolute;
    top: 0; left: 8%; right: 8%;
    height: 2px;
    background: linear-gradient(90deg, transparent, rgba(212,168,32,0.85), transparent);
    border-radius: 0 0 2px 2px;
  }

  .lp-card-title {
    font-size: 1.25rem;
    font-weight: 800;
    color: #F3EFEA;
    letter-spacing: -0.025em;
    margin-bottom: 4px;
  }
  .lp-card-sub {
    font-size: 0.78rem;
    color: rgba(243,239,234,0.45);
    margin-bottom: 18px;
    font-weight: 400;
  }

  .lp-fields { display: flex; flex-direction: column; gap: 14px; margin-bottom: 22px; }
  .lp-field-label {
    display: block;
    font-size: 0.65rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: rgba(243,239,234,0.5);
    margin-bottom: 7px;
  }
  .lp-input {
    width: 100%;
    padding: 12px 16px;
    background: rgba(243,239,234,0.04);
    color: #F3EFEA;
    border: 1px solid rgba(243,239,234,0.1);
    border-radius: 10px;
    font-family: inherit;
    font-size: 0.9rem;
    outline: none;
    transition: border-color 0.15s, background 0.15s;
  }
  .lp-input::placeholder { color: rgba(243,239,234,0.25); }
  .lp-input:focus { border-color: rgba(212,168,32,0.5); background: rgba(212,168,32,0.03); }
  .lp-input.err { border-color: rgba(240,122,100,0.55); background: rgba(240,122,100,0.04); }
  /* Navegador pinta autofill de branco por padrão — força manter o escuro */
  .lp-input:-webkit-autofill,
  .lp-input:-webkit-autofill:hover,
  .lp-input:-webkit-autofill:focus,
  .lp-input:-webkit-autofill:active {
    -webkit-box-shadow: 0 0 0 100px #171310 inset !important;
    -webkit-text-fill-color: #F3EFEA !important;
    caret-color: #F3EFEA;
    transition: background-color 9999s ease-in-out 0s;
  }
  .lp-field-err {
    font-size: 0.7rem;
    color: #F07A64;
    margin-top: 5px;
    font-weight: 500;
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .lp-field-err::before { content: none; }

  .lp-btn {
    width: 100%;
    padding: 14px;
    background: linear-gradient(135deg, #C89010, #D4A820, #E8C030);
    background-size: 200% auto;
    color: #0A0800;
    border: none;
    border-radius: 10px;
    font-family: inherit;
    font-size: 0.85rem;
    font-weight: 900;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    cursor: pointer;
    transition: background-position 0.3s, transform 0.12s, box-shadow 0.2s;
    margin-bottom: 14px;
    box-shadow: 0 4px 20px rgba(212,168,32,0.2);
  }
  .lp-btn:hover:not(:disabled) {
    background-position: right center;
    transform: translateY(-1px);
    box-shadow: 0 6px 28px rgba(212,168,32,0.35);
  }
  .lp-btn:active:not(:disabled) { transform: translateY(0); }
  .lp-btn:disabled { opacity: 0.4; cursor: not-allowed; }

  .lp-note {
    text-align: center;
    font-size: 0.75rem;
    color: rgba(243,239,234,0.45);
    line-height: 1.65;
  }
  .lp-separator { height: 1px; background: rgba(243,239,234,0.07); margin: 18px 0; }

  .lp-help-link {
    font-size: 0.82rem;
    color: rgba(243,239,234,0.7);
    text-decoration: none;
    font-weight: 600;
    transition: color 0.15s;
    white-space: nowrap;
  }
  .lp-help-link:hover { color: #D4A820; }

  .lp-btn-register {
    display: block;
    width: 100%;
    padding: 13px;
    background: transparent;
    color: #D4A820;
    border: 1px solid rgba(212,168,32,0.22);
    border-radius: 10px;
    font-family: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    letter-spacing: 0.02em;
    text-align: center;
    text-decoration: none;
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
  }
  .lp-btn-register:hover {
    border-color: rgba(212,168,32,0.5);
    background: rgba(212,168,32,0.06);
  }

  @media (max-width: 860px) {
    .lp-layout { grid-template-columns: 1fr; padding: 36px 24px 48px; gap: 44px; max-width: none; }
    .lp-left { min-height: auto; padding-right: 0; gap: 28px; justify-content: flex-start; }
    .lp-divider, .lp-ring { display: none; }
    .lp-headline { font-size: clamp(3rem, 12vw, 4.2rem); }
    .lp-right { justify-content: stretch; }
  }
`;

// ─── LoginPage ────────────────────────────────────────────────────────────────
export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [loginEmail, setLoginEmail]       = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loading, setLoading]             = useState(false);
  const [errs, setErrs]                   = useState({ email: false, password: false });

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const newErrs = { email: !loginEmail.trim(), password: !loginPassword.trim() };
    setErrs(newErrs);
    if (newErrs.email || newErrs.password) return;

    setLoading(true);
    try {
      const body = new URLSearchParams();
      body.append('username', loginEmail.trim());
      body.append('password', loginPassword);

      const res = await fetch(`${API_BASE_URL}/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (res.status === 429) {
          toast.error('Muitas tentativas. Aguarde alguns minutos.');
        } else {
          toast.error(data.detail || 'E-mail ou senha incorretos.');
        }
        return;
      }

      const data = await res.json();
      localStorage.setItem('jwt_token', data.access_token);
      if (data.user_id)      localStorage.setItem('user_id', data.user_id);
      if (data.refresh_token) localStorage.setItem('refresh_token', data.refresh_token);
      localStorage.setItem('user_name', data.full_name || loginEmail.split('@')[0]);
      localStorage.setItem('user_email', loginEmail.trim());
      // Cada login começa uma conversa nova — as anteriores continuam
      // salvas e acessíveis pela lista de conversas do chat.
      if (data.user_id) localStorage.removeItem(`hive-session:${data.user_id}`);
      // sessão expirada no meio do uso: volta para a tela em que a pessoa estava
      navigate(destinoSeguro(params.get('next')), { replace: true });
    } catch {
      toast.error('Erro de conexão. Verifique sua internet.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <style>{css}</style>
      <div className="lp-root">
        <HoneycombCanvas />

        <div className="lp-camadas" aria-hidden="true">
          <div className="lp-wm">HIVE</div>
          <div className="lp-ring" />
        </div>

        <div className="lp-layout">
          {/* ── ESQUERDO ── */}
          <div className="lp-left">
            <div className="lp-logo">
              <svg width="32" height="36" viewBox="0 0 180 200" fill="none">
                <polygon points="90,10 168,55 168,145 90,190 12,145 12,55" fill="#7A5002"/>
                <polygon points="90,10 12,55 12,145 90,190 105,181 105,19" fill="#D4A820"/>
                <polygon points="100,16 110,22 110,178 100,184" fill="#090500"/>
              </svg>
              <span className="lp-logo-word">
                {'HIVE'.split('').map((ch, i) => (
                  <SlotLetter key={i} char={ch} delay={400 + i * 130} />
                ))}
              </span>
            </div>

            <div className="lp-hero">
              <h1 className="lp-headline">
                Finanças<br />
                sem<br />
                <em>filtro.</em>
              </h1>
              <p className="lp-sub">
                Conecte suas contas e veja tudo que o banco não te conta sobre o seu próprio dinheiro.
              </p>
            </div>

            <div className="lp-footer">© 2025 HIVE · Todos os direitos reservados</div>
          </div>

          {/* ── DIREITO — form ── */}
          <div className="lp-right">
            <div className="lp-right-inner">
              <div className="lp-help-row">
                <Link to="/forgot-password" className="lp-help-link" style={{ marginRight: 16 }}>Esqueci minha senha</Link>
                <a href="/contact" className="lp-help-link">Precisa de ajuda?</a>
              </div>
              <div className="lp-card">
                <div className="lp-card-title">Acesso ao painel</div>
                <div className="lp-card-sub">Entre com seus dados para continuar.</div>

                <form onSubmit={handleLogin}>
                  <div className="lp-fields">
                    <div>
                      <label className="lp-field-label">E-mail</label>
                      <input
                        className={`lp-input${errs.email ? ' err' : ''}`}
                        type="email" placeholder="seu@email.com"
                        value={loginEmail}
                        onChange={e => { setLoginEmail(e.target.value); if (errs.email) setErrs(p => ({...p, email: false})); }}
                        autoComplete="email" autoFocus disabled={loading}
                      />
                      {errs.email && <div className="lp-field-err">Preencha o e-mail</div>}
                    </div>
                    <div>
                      <label className="lp-field-label">Senha</label>
                      <input
                        className={`lp-input${errs.password ? ' err' : ''}`}
                        type="password" placeholder="••••••••"
                        value={loginPassword}
                        onChange={e => { setLoginPassword(e.target.value); if (errs.password) setErrs(p => ({...p, password: false})); }}
                        autoComplete="current-password" disabled={loading}
                      />
                      {errs.password && <div className="lp-field-err">Preencha a senha</div>}
                    </div>
                  </div>
                  <button type="submit" className="lp-btn" disabled={loading}>
                    {loading ? 'Entrando…' : 'Acessar painel'}
                  </button>
                </form>

                <div className="lp-separator" />
                <Link to="/register" className="lp-btn-register">Criar uma conta</Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
