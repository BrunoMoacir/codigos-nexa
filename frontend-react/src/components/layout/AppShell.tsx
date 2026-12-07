import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { navegarComTransicao } from '../../utils/transicao';
import { logout } from '../../api/auth';

export type HiveTab = 'chat' | 'feed' | 'organizar' | 'ferramentas' | 'connections' | 'goals' | 'home' | 'profile' | 'strategies'
  // telas de ferramentas acessadas pelo Perfil
  | 'defesa' | 'direitos' | 'impostos' | 'wrapped' | 'planos' | 'widget';

interface AppShellProps {
  current: HiveTab;
  children: ReactNode;
  /** Opcional: cabeçalho padrão para as telas de ferramentas (as abas do HIVE desenham o próprio). */
  title?: string;
  subtitle?: string;
}

const css = `

  .hs {
    font-family: var(--f-texto);
    min-height: 100vh;
    background: var(--ds-preto);
    color: var(--ds-papel);
    display: flex;
  }

  /* ── MENU: dossiê numerado, sem pílulas ── */
  .hs-sidebar {
    width: 220px;
    flex-shrink: 0;
    background: var(--ds-preto);
    border-right: 1px solid rgba(237,230,214,0.12);
    display: flex;
    flex-direction: column;
    padding: 28px 16px 22px;
    position: fixed;
    top: 0;
    left: 0;
    height: 100vh;
    box-sizing: border-box;
    z-index: 50;
    /* fica parado durante a transição de página */
    view-transition-name: hs-menu;
  }

  .hs-logo { display: flex; align-items: center; gap: 10px; padding: 0 6px; margin-bottom: 38px; }
  .hs-logo-word { font-family: var(--f-titulo); font-size: 1.7rem; line-height: 1; letter-spacing: 0.08em; color: var(--ds-papel); }

  .hs-nav { display: flex; flex-direction: column; gap: 2px; flex: 1; }

  .hs-nav-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--ds-cinza);
    font-family: var(--f-mono);
    font-size: 0.78rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
    text-align: left;
    transition: color 0.15s, background 0.15s, box-shadow 0.15s, transform 0.15s;
  }
  @media (hover: hover) {
    .hs-nav-item:hover { color: var(--ds-papel); }
  }
  .hs-nav-item:focus-visible { outline: 3px solid var(--ds-ouro); outline-offset: 2px; }
  /* ativo: texto claro e um quadradinho dourado — nada de bloco */
  .hs-nav-item::before { content: ''; width: 6px; height: 6px; flex-shrink: 0; background: transparent; }
  .hs-nav-item.on { color: var(--ds-papel); }
  .hs-nav-item.on::before { background: var(--ds-ouro); }
  .hs-nav-icon { display: none; width: 20px; height: 20px; align-items: center; justify-content: center; flex-shrink: 0; }

  .hs-divider { border-top: 1px solid rgba(237,230,214,0.12); margin: 14px 0; }

  .hs-bottom { display: flex; flex-direction: column; gap: 6px; }

  .hs-user {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    cursor: pointer;
    width: 100%;
    background: none;
    border: 2px solid transparent;
    border-radius: 0;
    font-family: inherit;
    text-align: left;
    transition: border-color 0.15s;
  }
  .hs-user.on .hs-user-name { color: var(--ds-ouro); }
  .hs-user:focus-visible { outline: 3px solid var(--ds-ouro); outline-offset: 2px; }
  .hs-avatar {
    width: 30px;
    height: 30px;
    background: var(--ds-ouro);
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--f-titulo);
    font-size: 0.95rem;
    letter-spacing: 0.04em;
    color: var(--ds-preto);
    flex-shrink: 0;
  }
  .hs-user-name {
    font-family: var(--f-mono);
    font-size: 0.76rem;
    font-weight: 600;
    color: var(--ds-papel);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hs-action {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--ds-cinza);
    font-family: var(--f-mono);
    font-size: 0.72rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    cursor: pointer;
    text-align: left;
    transition: color 0.15s;
  }
  .hs-action:hover { color: var(--ds-vermelho-claro, #F07A64); }
  .hs-action:focus-visible { outline: 3px solid var(--ds-ouro); outline-offset: 2px; }

  /* ── PÁGINA ── */
  .hs-main {
    margin-left: 220px;
    flex: 1;
    min-width: 0;
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    /* Paleta escura nas variáveis de tema: as telas de ferramentas usam
       var(--bg-surface) etc. e, no modo claro, saíam com card branco e texto
       herdado do shell — invisível. As abas do HIVE têm cores próprias. */
    color: #F3EFEA;
    --bg-main: #0A0806;
    --bg-surface: #100E0B;
    --bg-hover: #181512;
    --bg-active: #201C17;
    --text-primary: #F3EFEA;
    --text-secondary: rgba(243,239,234,0.72);
    --text-muted: rgba(243,239,234,0.45);
    --border-color: rgba(243,239,234,0.10);
    --accent-color: #D4A820;
  }
  .hs-main input, .hs-main select, .hs-main textarea { color: inherit; background-color: transparent; }
  .hs-main select option { color: #111; }

  /* a folha de cada tela entra "impressa" de cima para baixo */
  .hs-folha {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    animation: ds-imprime 0.42s cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
  }
  /* e uma faixa dourada corre no topo, como a cabeça da impressora */
  .hs-faixa {
    position: fixed;
    top: 0;
    left: 220px;
    right: 0;
    height: 3px;
    background: var(--ds-ouro);
    transform-origin: 0 50%;
    z-index: 60;
    pointer-events: none;
    animation: ds-faixa 0.55s cubic-bezier(0.2, 0.8, 0.2, 1) forwards;
  }

  .hs-page-head { padding: 28px 32px 0; }
  .hs-page-title { font-family: var(--f-titulo); font-weight: 400; font-size: 2rem; line-height: 1; letter-spacing: 0.02em; text-transform: uppercase; margin: 0; color: var(--ds-papel); }
  .hs-page-sub { font-family: var(--f-mono); font-size: 0.78rem; color: var(--ds-cinza); margin: 8px 0 0; }
  .hs-page-body { padding: 16px 32px 40px; }

  @media (prefers-reduced-motion: reduce) {
    .hs-folha, .hs-faixa { animation: none; }
    .hs-faixa { display: none; }
  }

  /* ── CELULAR: o menu vira a barra de baixo ── */
  @media (max-width: 860px) {
    .hs { flex-direction: column; }
    .hs-sidebar {
      position: fixed;
      bottom: 0;
      top: auto;
      left: 0;
      right: 0;
      width: 100%;
      height: auto;
      flex-direction: row;
      padding: 8px 8px env(safe-area-inset-bottom);
      border-right: none;
      border-top: 1px solid rgba(237,230,214,0.12);
      align-items: center;
      gap: 0;
    }
    .hs-logo { display: none; }
    .hs-nav { flex-direction: row; flex: 1; min-width: 0; justify-content: space-around; gap: 2px; }
    /* quatro rótulos em mono num telefone de 360 px: o item encolhe junto */
    .hs-nav-item {
      flex: 1 1 0;
      min-width: 0;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      padding: 7px 2px;
      font-size: 0.52rem;
      letter-spacing: 0;
      text-align: center;
    }
    .hs-nav-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .hs-nav-item::before { display: none; }
    .hs-nav-item.on .hs-nav-icon { color: var(--ds-ouro); }
    .hs-nav-icon { display: flex; }
    .hs-divider { display: none; }
    .hs-bottom { display: none; }
    .hs-main { margin-left: 0; padding-bottom: 70px; }
    .hs-faixa { left: 0; }
  }
`;

const IconChat = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path d="M2 3C2 2.45 2.45 2 3 2h10c.55 0 1 .45 1 1v7c0 .55-.45 1-1 1H5l-3 3V3z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/>
  </svg>
);

const IconFeed = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path d="M2 4h12M2 8h8M2 12h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
    <circle cx="13" cy="8" r="1.5" fill="currentColor"/>
  </svg>
);

const IconOrganizar = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path d="M2 12 L5 7 L8 9 L11 5 L14 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M2 14h12" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.4"/>
  </svg>
);

const IconFerramentas = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
    <rect x="2" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4"/>
    <rect x="9" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4"/>
    <rect x="2" y="9" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.4"/>
    <path d="M11.5 9v5M9 11.5h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
  </svg>
);

const IconLogout = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
    <path d="M5 2H3C2.45 2 2 2.45 2 3v8c0 .55.45 1 1 1h2M9 10l3-3-3-3M12 7H5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

const navItems = [
  { key: 'chat'      as HiveTab, label: 'Chat IA',      icon: <IconChat />,      path: '/chat'      },
  { key: 'feed'      as HiveTab, label: 'Oportunidades',icon: <IconFeed />,      path: '/feed'      },
  { key: 'organizar' as HiveTab, label: 'Organização',  icon: <IconOrganizar />, path: '/organizar' },
  { key: 'ferramentas' as HiveTab, label: 'Ferramentas', icon: <IconFerramentas />, path: '/ferramentas' },
];

export const AppShell: React.FC<AppShellProps> = ({ current, children, title, subtitle }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const irPara = (caminho: string) => {
    if (caminho === location.pathname) return;
    navegarComTransicao(navigate, caminho);
  };
  const [, forceUpdate] = useState(0);

  const userName = localStorage.getItem('user_name') || '';
  const userEmail = localStorage.getItem('user_email') || '';
  const displayName = userName || (userEmail ? userEmail.split('@')[0] : 'Usuário');
  const initials = displayName.slice(0, 2).toUpperCase();

  // Revoga a sessão no servidor (o token seguia válido) e cancela o push
  // antes de limpar o navegador; falha de rede não impede a saída.
  const handleLogout = async () => {
    try {
      await logout();
    } finally {
      ['jwt_token','user_id','user_name','user_email','nexa_data_origin','nexa_data_origin_updated_at'].forEach(k => localStorage.removeItem(k));
      window.location.href = '/login';
    }
  };

  useEffect(() => { forceUpdate(n => n + 1); }, []);

  return (
    <>
      <style>{css}</style>
      <div className="hs">
        <aside className="hs-sidebar">
          <div className="hs-logo">
            <svg width="20" height="22" viewBox="0 0 180 200" fill="none">
              <polygon points="90,10 168,55 168,145 90,190 12,145 12,55" fill="#7A5002"/>
              <polygon points="90,10 12,55 12,145 90,190 105,181 105,19" fill="#D4A820"/>
              <polygon points="100,16 110,22 110,178 100,184" fill="#090500"/>
            </svg>
            <span className="hs-logo-word">HIVE</span>
          </div>

          <nav className="hs-nav">
            {navItems.map(item => (
              <button
                key={item.key}
                type="button"
                aria-current={current === item.key ? 'page' : undefined}
                className={`hs-nav-item${current === item.key ? ' on' : ''}`}
                onClick={() => irPara(item.path)}
              >
                <span className="hs-nav-icon" aria-hidden="true">{item.icon}</span>
                <span className="hs-nav-label">{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="hs-divider" />

          <div className="hs-bottom">
            <button type="button" className={`hs-user${current === 'profile' ? ' on' : ''}`} onClick={() => irPara('/profile')}>
              <div className="hs-avatar">{initials}</div>
              <span className="hs-user-name">{displayName}</span>
            </button>
            <button type="button" className="hs-action" onClick={handleLogout}>
              <IconLogout />
              Sair
            </button>
          </div>
        </aside>

        <main className="hs-main">
          <span className="hs-faixa" aria-hidden="true" key={`faixa-${location.pathname}`} />
          <div className="hs-folha" key={location.pathname}>
            {title ? (
              <>
                <header className="hs-page-head">
                  <h1 className="hs-page-title">{title}</h1>
                  {subtitle && <p className="hs-page-sub">{subtitle}</p>}
                </header>
                <div className="hs-page-body">{children}</div>
              </>
            ) : children}
          </div>
        </main>
      </div>
    </>
  );
};
