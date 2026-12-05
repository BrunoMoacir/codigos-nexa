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

/* Identidade Dossiê, versão enxuta: cada ferramenta é uma ficha de papel
   numerada — sem faixa, sem moldura; a sombra dourada só aparece no toque. */
const css = `
  .ft { font-family: var(--f-texto); display: flex; flex-direction: column; min-height: 100vh; background: var(--ds-preto); color: var(--ds-papel); padding: 40px 40px 56px; gap: 36px; box-sizing: border-box; max-width: 1200px; }

  .ft-top { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; flex-wrap: wrap; }
  .ft-eyebrow { font-family: var(--f-mono); font-size: 0.72rem; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); margin-bottom: 12px; }
  .ft-title { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2.4rem, 5.5vw, 3.6rem); line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; color: var(--ds-papel); margin: 0; }
  .ft-title em { font-style: normal; display: inline-block; line-height: 1.02; background: var(--ds-ouro); color: var(--ds-preto); padding: 0 0.14em; }
  .ft-sub { font-family: var(--f-mono); font-size: 0.76rem; color: var(--ds-cinza); margin-top: 14px; max-width: 520px; line-height: 1.6; }
  .ft-sub strong { color: var(--ds-papel); font-weight: 600; }

  .ft-busca {
    width: 280px; max-width: 100%; box-sizing: border-box; padding: 11px 0; border-radius: 0;
    background: transparent; border: none; border-bottom: 2px solid var(--ds-papel); color: var(--ds-papel);
    font-family: var(--f-mono); font-size: 0.84rem; outline: none; transition: border-color 0.15s;
  }
  .ft-busca::placeholder { color: var(--ds-cinza); }
  .ft-busca:focus { border-bottom-color: var(--ds-ouro); }

  .ft-grupo { display: flex; flex-direction: column; gap: 14px; }
  .ft-grupo-titulo { margin: 0; font-family: var(--f-mono); font-size: 0.72rem; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); }
  .ft-grade { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }

  .ft-card {
    display: flex; flex-direction: column; gap: 6px; text-align: left; cursor: pointer;
    padding: 16px 16px 14px; background: var(--ds-papel); color: var(--ds-tinta);
    border: none; border-radius: 0; font-family: inherit;
    transition: transform 0.15s ease, box-shadow 0.15s ease;
  }
  @media (hover: hover) {
    .ft-card:hover { transform: translate(-3px, -3px); box-shadow: 5px 5px 0 var(--ds-ouro); }
    .ft-card:hover .ft-card-acao { text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 2px; }
  }
  .ft-card:active { transform: translate(0, 0); box-shadow: 2px 2px 0 var(--ds-ouro); }
  .ft-card:focus-visible { outline: 3px solid var(--ds-ouro); outline-offset: 3px; }
  .ft-card-num { font-family: var(--f-mono); font-size: 0.68rem; font-weight: 600; color: var(--ds-apagado); }
  .ft-card.defesa .ft-card-num { color: var(--ds-vermelho); }
  .ft-card-titulo { font-family: var(--f-titulo); font-weight: 400; font-size: 1.3rem; line-height: 1.1; text-transform: uppercase; letter-spacing: 0.01em; }
  .ft-card-desc { font-size: 0.82rem; color: var(--ds-apagado); line-height: 1.45; flex: 1; }
  .ft-card-acao { margin-top: 6px; font-family: var(--f-mono); font-size: 0.72rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }

  .ft-vazio { font-family: var(--f-mono); font-size: 0.84rem; color: var(--ds-cinza); }

  @media (prefers-reduced-motion: reduce) {
    .ft-card { transition: none; }
  }
  @media (max-width: 860px) {
    .ft { padding: 24px 16px 36px; gap: 28px; }
    .ft-busca { width: 100%; }
    .ft-grade { grid-template-columns: 1fr 1fr; gap: 10px; }
    .ft-card-titulo { font-size: 1.1rem; }
  }
  @media (max-width: 460px) {
    .ft-grade { grid-template-columns: 1fr; }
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
                  <span className="ft-card-acao">Perguntar →</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </AppShell>
  );
};
