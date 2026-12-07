import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { navegarComTransicao } from '../utils/transicao';
import { AppShell } from '../components/layout/AppShell';
import { nexaApi } from '../api/nexa';
import { painelApi } from '../api/painel';
import type { CreditCard, Goal } from '../api/types';
import {
  GRUPOS_DE_FERRAMENTAS, filtrarFerramentas, montarContexto, montarPergunta, type Ferramenta,
} from '../utils/ferramentas';

/* Identidade Dossiê, versão mínima: cada ferramenta é uma linha numerada,
   separada por um fio — sem caixa, sem sombra; o título acende em dourado no
   toque. */
const css = `
  .ft { font-family: var(--f-texto); display: flex; flex-direction: column; min-height: 100vh; background: var(--ds-preto); color: var(--ds-papel); padding: 48px 48px 64px; gap: 44px; box-sizing: border-box; max-width: 1120px; }

  .ft-top { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; flex-wrap: wrap; }
  .ft-eyebrow { font-family: var(--f-mono); font-size: 0.7rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); margin-bottom: 14px; }
  .ft-title { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2rem, 4.2vw, 2.8rem); line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; color: var(--ds-papel); margin: 0; }
  .ft-title em { font-style: normal; color: var(--ds-ouro); }
  .ft-sub { font-family: var(--f-mono); font-size: 0.74rem; color: var(--ds-cinza); margin-top: 14px; max-width: 520px; line-height: 1.6; }
  .ft-sub strong { color: var(--ds-papel); font-weight: 500; }

  .ft-busca {
    width: 260px; max-width: 100%; box-sizing: border-box; padding: 10px 0; border-radius: 0;
    background: transparent; border: none; border-bottom: 1px solid rgba(237,230,214,0.3); color: var(--ds-papel);
    font-family: var(--f-mono); font-size: 0.82rem; outline: none; transition: border-color 0.15s;
  }
  .ft-busca::placeholder { color: var(--ds-cinza); }
  .ft-busca:focus { border-bottom-color: var(--ds-ouro); }

  .ft-grupo { display: flex; flex-direction: column; }
  .ft-grupo-titulo { margin: 0; font-family: var(--f-mono); font-size: 0.7rem; font-weight: 400; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); padding-bottom: 12px; border-bottom: 1px solid rgba(237,230,214,0.12); }
  .ft-grade { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); column-gap: 40px; }

  .ft-card {
    display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; column-gap: 12px; row-gap: 3px; align-items: baseline;
    text-align: left; cursor: pointer; padding: 15px 0; background: none; color: var(--ds-papel);
    border: none; border-bottom: 1px solid rgba(237,230,214,0.08); border-radius: 0; font-family: inherit;
  }
  .ft-card:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 4px; }
  .ft-card-num { grid-row: 1 / span 2; font-family: var(--f-mono); font-size: 0.66rem; color: var(--ds-cinza); }
  .ft-card.defesa .ft-card-num { color: #F07A64; }
  .ft-card-titulo { font-size: 0.95rem; font-weight: 500; line-height: 1.35; transition: color 0.15s; }
  .ft-card-desc { grid-column: 2; font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); line-height: 1.5; }
  .ft-card-acao { grid-column: 3; grid-row: 1 / span 2; align-self: center; font-family: var(--f-mono); font-size: 0.8rem; color: var(--ds-cinza); transition: color 0.15s, transform 0.15s; }
  @media (hover: hover) {
    .ft-card:hover .ft-card-titulo, .ft-card:hover .ft-card-acao { color: var(--ds-ouro); }
    .ft-card:hover .ft-card-acao { transform: translateX(3px); }
  }

  .ft-vazio { font-family: var(--f-mono); font-size: 0.8rem; color: var(--ds-cinza); }

  @media (prefers-reduced-motion: reduce) {
    .ft-card-acao { transition: none; }
  }
  @media (max-width: 860px) {
    .ft { padding: 28px 18px 40px; gap: 36px; }
    .ft-busca { width: 100%; }
    .ft-grade { grid-template-columns: minmax(0, 1fr); }
  }
`;

/** Número fixo de cada ficha no arquivo — não muda quando a busca filtra. */
const NUMERO_DA_FICHA: Record<string, string> = Object.fromEntries(
  GRUPOS_DE_FERRAMENTAS.flatMap(g => g.itens).map((f, i) => [f.ferramenta, String(i + 1).padStart(2, '0')]),
);

/** Estado de navegação que o chat lê para mandar a pergunta ao agente. */
export interface PerguntaParaOChat {
  pergunta: string;
  ferramenta: string;
}

export const FerramentasPage: React.FC = () => {
  const navigate = useNavigate();
  const userId = localStorage.getItem('user_id') || '';
  const [busca, setBusca] = useState('');
  const grupos = filtrarFerramentas(busca);

  // Os dados que viram contexto da pergunta — mesmas chaves das outras telas,
  // então quem já passou por Organizar/Feed chega aqui com o cache pronto.
  const opcoes = { enabled: !!userId, retry: 1, staleTime: 5 * 60 * 1000 } as const;
  const resumoQ = useQuery({ queryKey: ['ferramentas', 'resumo', userId], queryFn: () => painelApi.resumo(userId, 12), ...opcoes });
  const cartoesQ = useQuery({ queryKey: ['cards', userId], queryFn: () => nexaApi.getCards(), ...opcoes });
  const metasQ = useQuery({ queryKey: ['goals', userId], queryFn: () => nexaApi.getGoals(userId), ...opcoes });
  const conexoesQ = useQuery({ queryKey: ['feed', 'conexoes', userId], queryFn: painelApi.conexoes, ...opcoes });

  const contexto = useMemo(() => montarContexto({
    resumo: resumoQ.data,
    cartoes: (cartoesQ.data as CreditCard[] | undefined) ?? [],
    metas: ((metasQ.data as { goals?: Goal[] } | undefined)?.goals) ?? [],
    bancos: conexoesQ.data?.connections.map(c => c.connector_name) ?? [],
  }), [resumoQ.data, cartoesQ.data, metasQ.data, conexoesQ.data]);

  const resumoDosDados = [
    contexto.meses ? `${contexto.meses} meses de extrato` : '',
    contexto.cartoes.length ? `${contexto.cartoes.length} ${contexto.cartoes.length === 1 ? 'cartão' : 'cartões'}` : '',
    contexto.bancos.length ? `${contexto.bancos.length} ${contexto.bancos.length === 1 ? 'banco' : 'bancos'}` : '',
    contexto.metas.length ? `${contexto.metas.length} ${contexto.metas.length === 1 ? 'meta' : 'metas'}` : '',
  ].filter(Boolean);

  const perguntar = (f: Ferramenta) => {
    const estado: PerguntaParaOChat = { pergunta: montarPergunta(f, contexto), ferramenta: f.ferramenta };
    navegarComTransicao(navigate, '/chat', { state: estado });
  };

  return (
    <AppShell current="ferramentas">
      <style>{css}</style>
      <div className="ft">
        <div className="ft-top">
          <div>
            <div className="ft-eyebrow">{Object.keys(NUMERO_DA_FICHA).length} ferramentas</div>
            <h1 className="ft-title">Pergunte ao <em>HIVE.</em></h1>
            <div className="ft-sub">
              Toque numa ferramenta e o agente responde com os seus dados.
              {resumoDosDados.length > 0 && <> A pergunta já leva <strong>{resumoDosDados.join(', ')}</strong>.</>}
            </div>
          </div>
          <input
            className="ft-busca"
            type="search"
            placeholder="Buscar ferramenta"
            aria-label="Buscar ferramenta"
            value={busca}
            onChange={e => setBusca(e.target.value)}
          />
        </div>

        {grupos.length === 0 ? (
          <div className="ft-vazio">Nenhuma ferramenta com “{busca}”.</div>
        ) : grupos.map(g => (
          <section key={g.id} className="ft-grupo" aria-label={g.titulo}>
            <h2 className="ft-grupo-titulo">{g.titulo} · {g.itens.length}</h2>
            <div className="ft-grade">
              {g.itens.map(f => (
                <button key={f.ferramenta} type="button" className={`ft-card ${g.id}`} onClick={() => perguntar(f)}>
                  <span className="ft-card-num" aria-hidden="true">{NUMERO_DA_FICHA[f.ferramenta]}</span>
                  <span className="ft-card-titulo">{f.titulo}</span>
                  <span className="ft-card-desc">{f.descricao}</span>
                  <span className="ft-card-acao" aria-hidden="true">→</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </AppShell>
  );
};
