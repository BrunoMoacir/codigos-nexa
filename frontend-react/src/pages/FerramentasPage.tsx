import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { nexaApi } from '../api/nexa';
import { painelApi } from '../api/painel';
import type { CreditCard, Goal } from '../api/types';
import { filtrarFerramentas, montarContexto, montarPergunta, type Ferramenta } from '../utils/ferramentas';

const css = `
  .ft { font-family: 'Satoshi', system-ui, sans-serif; display: flex; flex-direction: column; min-height: 100vh; background: #0A0806; padding: 28px 28px 40px; gap: 22px; }

  .ft-top { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; flex-wrap: wrap; }
  .ft-eyebrow { font-size: 0.62rem; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: #D4A820; margin-bottom: 6px; }
  .ft-title { font-size: 1.6rem; font-weight: 900; color: #F3EFEA; letter-spacing: -0.04em; line-height: 1; }
  .ft-title em { font-style: normal; color: #D4A820; }
  .ft-sub { font-size: 0.8rem; color: rgba(243,239,234,0.42); margin-top: 8px; max-width: 460px; line-height: 1.5; }
  .ft-sub strong { color: rgba(243,239,234,0.7); font-weight: 700; }

  .ft-busca {
    width: 280px; max-width: 100%; padding: 11px 14px; border-radius: 12px;
    background: #100E0B; border: 1px solid rgba(243,239,234,0.1); color: #F3EFEA;
    font-family: inherit; font-size: 0.85rem; outline: none; transition: border-color 0.15s;
  }
  .ft-busca::placeholder { color: rgba(243,239,234,0.3); }
  .ft-busca:focus { border-color: rgba(212,168,32,0.5); }

  .ft-grupo { display: flex; flex-direction: column; gap: 10px; }
  .ft-grupo-titulo { font-size: 0.68rem; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; color: rgba(243,239,234,0.4); }
  .ft-grade { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }

  .ft-card {
    display: flex; flex-direction: column; gap: 6px; text-align: left; cursor: pointer;
    background: #100E0B; border: 1px solid rgba(243,239,234,0.07); border-radius: 14px;
    padding: 16px; font-family: inherit; color: inherit; min-height: 116px;
    transition: transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
  }
  .ft-card:hover { transform: translateY(-1px); border-color: rgba(212,168,32,0.35); background: #13110D; box-shadow: 0 10px 24px rgba(0,0,0,0.32); }
  .ft-card:focus-visible { outline: 2px solid rgba(212,168,32,0.6); outline-offset: 2px; }
  .ft-card-titulo { font-size: 0.92rem; font-weight: 700; color: #F3EFEA; line-height: 1.3; }
  .ft-card-desc { font-size: 0.76rem; color: rgba(243,239,234,0.5); line-height: 1.45; flex: 1; }
  .ft-card-acao { font-size: 0.72rem; font-weight: 800; letter-spacing: 0.02em; color: #D4A820; }

  .ft-vazio { padding: 40px 16px; text-align: center; color: rgba(243,239,234,0.4); font-size: 0.85rem; background: #100E0B; border: 1px solid rgba(243,239,234,0.07); border-radius: 14px; }

  @media (max-width: 860px) {
    .ft { padding: 16px 14px 32px; }
    .ft-busca { width: 100%; }
    .ft-grade { grid-template-columns: 1fr 1fr; }
    .ft-card { min-height: 0; padding: 14px; }
  }
  @media (max-width: 420px) {
    .ft-grade { grid-template-columns: 1fr; }
  }
`;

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
    navigate('/chat', { state: estado });
  };

  return (
    <AppShell current="ferramentas">
      <style>{css}</style>
      <div className="ft">
        <div className="ft-top">
          <div>
            <div className="ft-eyebrow">Ferramentas</div>
            <div className="ft-title">Pergunte ao <em>HIVE</em>.</div>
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
            <div className="ft-grupo-titulo">{g.titulo}</div>
            <div className="ft-grade">
              {g.itens.map(f => (
                <button key={f.ferramenta} type="button" className="ft-card" onClick={() => perguntar(f)}>
                  <span className="ft-card-titulo">{f.titulo}</span>
                  <span className="ft-card-desc">{f.descricao}</span>
                  <span className="ft-card-acao">Perguntar ao agente →</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </AppShell>
  );
};
