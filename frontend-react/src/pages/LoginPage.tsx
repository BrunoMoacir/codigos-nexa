import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { destinoSeguro } from '../utils/destinoSeguro';
import toast from 'react-hot-toast';
import { API_BASE_URL } from '../api/client';
import { authenticateWithGoogle, googleAuthErrorMessage } from '../api/auth';
import { GoogleSignInButton } from '../components/GoogleSignInButton';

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
    // A coluna assume a largura do símbolo mais largo que passa por ela ("%"
    // na Anton é bem mais largo que "I") e o logo ficava "H  I  V  E". Fixa a
    // largura na letra final — de novo quando a fonte terminar de carregar.
    const ajustarLargura = () => {
      const final = track.lastElementChild;
      if (!final || typeof document.createRange !== 'function') return;
      const faixa = document.createRange();
      faixa.selectNodeContents(final);
      const largura = typeof faixa.getBoundingClientRect === 'function' ? faixa.getBoundingClientRect().width : 0;
      if (largura > 0) outer.style.width = `${Math.ceil(largura)}px`;
    };
    ajustarLargura();
    document.fonts?.ready.then(ajustarLargura).catch(() => {});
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
/* Identidade Dossiê (tokens em styles/globals.css). O fundo fica como
   estava — a colmeia revelada pelo mouse, a marca d'água e o anel em
   camadas; o que muda é a frente: títulos em Anton, o formulário numa ficha
   de papel com sombra dura, campos retos e rótulos em monoespaçada. */
const css = `
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  .lp-root {
    font-family: var(--f-texto);
    min-height: 100vh;
    background: #000;
    color: var(--ds-papel);
    position: relative;
    overflow: hidden;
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

  /* Marca d'água HIVE enorme, em Anton vazado */
  .lp-wm {
    position: fixed;
    left: 50%; top: 50%;
    transform: translate(-50%, -50%);
    font-family: var(--f-titulo);
    font-size: min(56vw, 600px);
    font-weight: 400;
    letter-spacing: 0.02em;
    color: transparent;
    -webkit-text-stroke: 1px rgba(212,168,32,0.18);
    pointer-events: none;
    z-index: 0;
    user-select: none;
    line-height: 1;
    white-space: nowrap;
  }

  /* Anel pulsante atrás do formulário */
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

  /* ── ESQUERDO ── */
  .lp-left {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: calc(100vh - 104px);
    padding-right: 32px;
    animation: lp-fadeUp 0.7s cubic-bezier(.16,1,.3,1) both;
  }

  .lp-logo { display: flex; align-items: center; gap: 14px; }
  .lp-logo-word {
    font-family: var(--f-titulo);
    font-size: 1.9rem;
    font-weight: 400;
    letter-spacing: 0;
    color: var(--ds-papel);
    font-variant-numeric: tabular-nums;
    line-height: 1;
    display: inline-flex;
    align-items: flex-start;
    gap: 0.06em;
  }

  .lp-hero { flex: 1; display: flex; flex-direction: column; justify-content: center; }

  .lp-headline {
    font-family: var(--f-titulo);
    font-size: clamp(3.2rem, 5.6vw, 5.4rem);
    font-weight: 400;
    line-height: 0.95;
    letter-spacing: 0.01em;
    text-transform: uppercase;
    color: var(--ds-papel);
    margin-bottom: 28px;
  }
  /* "FILTRO." em dourado, como "CONTA." no feed */
  .lp-headline em { font-style: normal; color: var(--ds-ouro); }

  .lp-sub {
    font-family: var(--f-mono);
    font-size: 0.84rem;
    line-height: 1.75;
    color: var(--ds-cinza);
    max-width: 380px;
  }

  .lp-footer {
    font-family: var(--f-mono);
    font-size: 0.68rem;
    color: var(--ds-cinza);
    letter-spacing: 0.04em;
  }

  /* ── DIREITO — o acesso: painel escuro, fio fino, um botão dourado ── */
  .lp-right {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: center;
    animation: lp-fadeUp 0.7s cubic-bezier(.16,1,.3,1) 0.12s both;
  }
  .lp-right-inner { width: 100%; display: flex; flex-direction: column; align-items: stretch; }
  .lp-help-row { display: flex; justify-content: flex-end; margin-bottom: 12px; }

  .lp-card {
    width: 100%;
    background: rgba(0,0,0,0.88);
    border: 1px solid rgba(237,230,214,0.14);
    padding: 32px 30px 26px;
  }

  .lp-card-title {
    font-family: var(--f-titulo);
    font-size: 1.4rem;
    font-weight: 400;
    line-height: 1;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    color: var(--ds-papel);
    margin-bottom: 8px;
  }
  .lp-card-sub { font-family: var(--f-mono); font-size: 0.72rem; color: var(--ds-cinza); margin-bottom: 26px; }

  .lp-fields { display: flex; flex-direction: column; gap: 18px; margin-bottom: 26px; }
  .lp-field-label {
    display: block;
    font-family: var(--f-mono);
    font-size: 0.64rem;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ds-cinza);
    margin-bottom: 8px;
  }
  .lp-input {
    width: 100%;
    padding: 12px 14px;
    background: transparent;
    color: var(--ds-papel);
    border: 1px solid rgba(237,230,214,0.22);
    border-radius: 0;
    font-family: var(--f-mono);
    font-size: 0.86rem;
    outline: none;
    transition: border-color 0.15s;
  }
  .lp-input::placeholder { color: rgba(168,160,145,0.7); }
  .lp-input:focus { border-color: var(--ds-ouro); }
  .lp-input.err { border-color: #F07A64; }
  /* Autofill do navegador pintava o campo de branco/azul — fica no preto */
  .lp-input:-webkit-autofill,
  .lp-input:-webkit-autofill:hover,
  .lp-input:-webkit-autofill:focus,
  .lp-input:-webkit-autofill:active {
    -webkit-box-shadow: 0 0 0 100px #0B0A08 inset !important;
    -webkit-text-fill-color: var(--ds-papel) !important;
    caret-color: var(--ds-papel);
    transition: background-color 9999s ease-in-out 0s;
  }
  .lp-field-err { font-family: var(--f-mono); font-size: 0.66rem; color: #F07A64; margin-top: 6px; }

  .lp-btn {
    width: 100%;
    padding: 14px;
    background: var(--ds-ouro);
    color: var(--ds-preto);
    border: none;
    border-radius: 0;
    font-family: var(--f-mono);
    font-size: 0.78rem;
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    cursor: pointer;
    transition: opacity 0.15s;
  }
  .lp-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .lp-btn:focus-visible, .lp-btn-register:focus-visible, .lp-help-link:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 3px; }

  .lp-separator { border-top: 1px solid rgba(237,230,214,0.1); margin: 22px 0 16px; }
  .lp-google-slot { width: 100%; min-height: 40px; margin-top: 16px; }
  .lp-google-slot [role="status"] { margin-top: 8px; color: var(--ds-cinza); font-size: 0.72rem; text-align: center; }
  .lp-google-label { margin-top: 14px; color: var(--ds-cinza); font-family: var(--f-mono); font-size: 0.65rem; text-align: center; }

  .lp-help-link {
    font-family: var(--f-mono);
    font-size: 0.72rem;
    color: var(--ds-cinza);
    text-decoration: none;
    transition: color 0.15s;
    white-space: nowrap;
  }

  .lp-btn-register {
    display: block;
    text-align: center;
    font-family: var(--f-mono);
    font-size: 0.74rem;
    letter-spacing: 0.04em;
    color: var(--ds-papel);
    text-decoration: none;
    transition: color 0.15s;
  }

  @media (hover: hover) {
    .lp-btn:hover:not(:disabled) { opacity: 0.88; }
    .lp-help-link:hover, .lp-btn-register:hover { color: var(--ds-ouro); }
  }

  @media (max-width: 860px) {
    .lp-layout { grid-template-columns: 1fr; padding: 36px 20px 48px; gap: 40px; max-width: none; }
    .lp-left { min-height: auto; padding-right: 0; gap: 28px; justify-content: flex-start; }
    .lp-ring { display: none; }
    .lp-headline { font-size: clamp(2.8rem, 13vw, 4rem); }
    .lp-card { padding: 26px 22px 22px; }
    .lp-right { justify-content: stretch; }
    .lp-help-row { justify-content: flex-start; }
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
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';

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

  const handleGoogleCredential = async (credential: string) => {
    try {
      const data = await authenticateWithGoogle(credential);
      if (data.user_id) localStorage.removeItem(`hive-session:${data.user_id}`);
      navigate(destinoSeguro(params.get('next')), { replace: true });
    } catch (error) {
      toast.error(googleAuthErrorMessage(error));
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
                <h2 className="lp-card-title">Acesso ao painel</h2>
                <div className="lp-card-sub">Entre com seus dados para continuar.</div>

                <form onSubmit={handleLogin}>
                  <div className="lp-fields">
                    <div>
                      <label className="lp-field-label" htmlFor="lp-email">E-mail</label>
                      <input
                        id="lp-email"
                        className={`lp-input${errs.email ? ' err' : ''}`}
                        type="email" placeholder="seu@email.com"
                        value={loginEmail}
                        onChange={e => { setLoginEmail(e.target.value); if (errs.email) setErrs(p => ({...p, email: false})); }}
                        autoComplete="email" autoFocus disabled={loading}
                      />
                      {errs.email && <div className="lp-field-err">Preencha o e-mail</div>}
                    </div>
                    <div>
                      <label className="lp-field-label" htmlFor="lp-senha">Senha</label>
                      <input
                        id="lp-senha"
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

                <div className="lp-google-label">ou entre com</div>
                <GoogleSignInButton
                  className="lp-google-slot"
                  clientId={googleClientId}
                  text="signin_with"
                  onCredential={handleGoogleCredential}
                />
                <div className="lp-separator" />
                <Link to="/register" className="lp-btn-register">Criar uma conta →</Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
