import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AppShell } from '../components/layout/AppShell';
import { contaApi, FRASE_DE_EXCLUSAO } from '../api/conta';
import type { Canal, Frequencia, Preferencias } from '../api/conta';
import { painelApi, ROTULO_ORIGEM } from '../api/painel';
import { logout, logoutAll } from '../api/auth';
import { getErrorMessage } from '../api/errors';
import { session } from '../api/session';
import { getPushState, subscribeToPush, unsubscribeFromPush } from '../pwa/push';
import { isDemoMode, setDemoMode } from '../utils/demoMode';
import type { PushState } from '../pwa/push';

/* Identidade Dossiê, versão mínima: sem caixas — seções separadas por fios,
   rótulo à esquerda e valor/ação à direita, como o extrato do cartão. */
const css = `
  .pf { --pf-fio: rgba(237,230,214,0.08); --pf-vermelho: #F07A64; color-scheme: dark;
    font-family: var(--f-texto); color: var(--ds-papel); background: var(--ds-preto);
    display: flex; flex-direction: column; gap: 44px; padding: 48px 48px 64px; max-width: 880px; box-sizing: border-box; min-height: 100vh; }
  .pf-eyebrow { font-family: var(--f-mono); font-size: 0.7rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); margin-bottom: 14px; }
  .pf-titulo { font-family: var(--f-titulo); font-weight: 400; font-size: clamp(2rem, 4.2vw, 2.8rem); line-height: 1; letter-spacing: 0.01em; text-transform: uppercase; margin: 0; }
  .pf-titulo em { font-style: normal; color: var(--ds-ouro); }
  .pf-sub { font-family: var(--f-mono); font-size: 0.74rem; color: var(--ds-cinza); margin: 14px 0 0; line-height: 1.6; max-width: 520px; }

  .pf-quem { display: flex; align-items: center; gap: 16px; }
  .pf-avatar { width: 52px; height: 52px; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
    background: var(--ds-ouro); color: var(--ds-preto); font-family: var(--f-titulo); font-size: 1.5rem; }
  .pf-nome { font-size: 1.2rem; font-weight: 500; line-height: 1.3; }
  .pf-email { font-family: var(--f-mono); font-size: 0.76rem; color: var(--ds-cinza); margin-top: 2px; overflow-wrap: anywhere; }

  .pf-secao-titulo { margin: 0; padding-bottom: 12px; border-bottom: 1px solid rgba(237,230,214,0.12);
    font-family: var(--f-mono); font-size: 0.7rem; font-weight: 400; letter-spacing: 0.14em; text-transform: uppercase; color: var(--ds-cinza); }
  .pf-linhas { margin: 0; }
  .pf-linha { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px 24px;
    padding: 16px 0; border-bottom: 1px solid var(--pf-fio); }
  .pf-linha dt { font-size: 0.92rem; font-weight: 500; min-width: 0; }
  .pf-linha dt small { display: block; margin-top: 4px; font-family: var(--f-mono); font-size: 0.7rem; font-weight: 400; color: var(--ds-cinza); line-height: 1.5; }
  .pf-linha dd { margin: 0; display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 6px 16px;
    font-family: var(--f-mono); font-size: 0.78rem; color: var(--ds-cinza); text-align: right; }
  .pf-valor { color: var(--ds-papel); }
  .pf-perigo dt { color: var(--pf-vermelho); }

  .pf-acao { background: none; border: none; padding: 0; cursor: pointer; text-decoration: none;
    font-family: var(--f-mono); font-size: 0.72rem; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ds-papel); transition: color 0.15s; }
  .pf-acao:disabled { opacity: 0.45; cursor: default; }
  .pf-acao.perigo { color: var(--pf-vermelho); }
  .pf-acao:focus-visible, .pf-switch:focus-visible, .pf-campo:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 4px; }
  @media (hover: hover) {
    .pf-acao:not(:disabled):hover { color: var(--ds-ouro); }
    .pf-acao.perigo:not(:disabled):hover { color: var(--ds-papel); }
    .pf-atalho:hover { color: var(--ds-ouro); }
    .pf-atalho:hover span { transform: translateX(3px); }
  }

  .pf-switch { width: 38px; height: 20px; flex-shrink: 0; position: relative; cursor: pointer; padding: 0;
    background: transparent; border: 1px solid rgba(237,230,214,0.3); border-radius: 0; transition: background 0.15s, border-color 0.15s; }
  .pf-switch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 12px; height: 12px; background: var(--ds-cinza); transition: left 0.15s, background 0.15s; }
  .pf-switch[aria-checked="true"] { background: var(--ds-ouro); border-color: var(--ds-ouro); }
  .pf-switch[aria-checked="true"]::after { left: 21px; background: var(--ds-preto); }

  .pf-atalhos { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); column-gap: 32px; }
  .pf-atalho { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 14px 0;
    border-bottom: 1px solid var(--pf-fio); color: var(--ds-papel); text-decoration: none; font-size: 0.9rem; transition: color 0.15s; }
  .pf-atalho span { font-family: var(--f-mono); color: var(--ds-cinza); transition: transform 0.15s; }

  .pf-checks { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px 18px; }
  .pf-check { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; color: var(--ds-papel); }
  .pf-check input { appearance: none; margin: 0; width: 13px; height: 13px; border: 1px solid rgba(237,230,214,0.4); border-radius: 0; cursor: pointer; display: grid; place-content: center; }
  .pf-check input:checked { background: var(--ds-ouro); border-color: var(--ds-ouro); }
  .pf-check input:checked::after { content: ''; width: 5px; height: 8px; border: solid var(--ds-preto); border-width: 0 2px 2px 0; transform: translateY(-1px) rotate(45deg); }
  .pf-check input:focus-visible { outline: 2px solid var(--ds-ouro); outline-offset: 3px; }
  .pf-campo { background: transparent; color: var(--ds-papel); border: none; border-bottom: 1px solid rgba(237,230,214,0.3); border-radius: 0;
    padding: 6px 2px; font-family: var(--f-mono); font-size: 0.78rem; outline: none; }
  .pf-campo:focus { border-bottom-color: var(--ds-ouro); }
  .pf-campo option { background: var(--ds-preto); color: var(--ds-papel); }
  .pf-campo::placeholder { color: rgba(168,160,145,0.6); }

  .pf-nota { font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); line-height: 1.6; margin: 12px 0 0; }
  .pf-erro { font-family: var(--f-mono); font-size: 0.72rem; color: var(--pf-vermelho); margin: 8px 0 0; }
  .pf-confirmar { padding: 16px 0; border-bottom: 1px solid var(--pf-fio); display: flex; flex-direction: column; gap: 12px; }
  .pf-confirmar .pf-nota { margin: 0; }
  .pf-confirmar strong { color: var(--ds-papel); font-weight: 500; }
  .pf-confirmar-linha { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; }
  .pf-confirmar .pf-campo { min-width: 220px; }

  @media (max-width: 860px) {
    .pf { padding: 28px 18px 40px; gap: 36px; }
    .pf-linha { grid-template-columns: minmax(0, 1fr); }
    .pf-linha dd { justify-content: flex-start; text-align: left; }
    .pf-checks { justify-content: flex-start; }
    .pf-confirmar .pf-campo { min-width: 0; width: 100%; }
  }
  @media (prefers-reduced-motion: reduce) {
    .pf-switch, .pf-switch::after, .pf-atalho, .pf-atalho span, .pf-acao { transition: none; }
  }
`;

const CANAIS: [Canal, string][] = [['in_app', 'No app'], ['email', 'E-mail'], ['push', 'Notificação no celular/navegador']];
const FREQUENCIAS: [Frequencia, string][] = [['realtime', 'Na hora'], ['daily', 'Resumo diário'], ['weekly', 'Resumo semanal'], ['off', 'Desligado']];
const ROTULO_PUSH: Record<PushState, string> = {
  unsupported: 'Este navegador não recebe notificações push.',
  'not-configured': 'Alertas push ainda não estão configurados no servidor.',
  denied: 'Notificações bloqueadas nas configurações do navegador.',
  subscribed: 'Ativados neste aparelho.',
  unsubscribed: 'Desativados neste aparelho.',
};

// O Perfil dizia "Logado" se houvesse qualquer texto em jwt_token (mesmo
// vencido) e "Dados reais" por uma flag local; não havia como mexer nas
// preferências, exportar ou apagar os dados, nem sair de outros aparelhos.
export const ProfilePage: React.FC = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const userId = session.userId;
  const email = session.userEmail;
  const nome = session.userName || (email.includes('@') ? email.split('@')[0] : 'Usuário');

  // Modo demonstração por conta (da Beatriz): dados fictícios em Organização,
  // Oportunidades e Cartões, nunca ligado por padrão.
  const [demoMode, setDemoModeState] = useState(() => isDemoMode(userId));
  const toggleDemoMode = () => {
    const next = !demoMode;
    setDemoMode(userId, next);
    setDemoModeState(next);
  };

  const conexoesQ = useQuery({ queryKey: ['pluggy', 'conexoes'], queryFn: painelApi.conexoes, enabled: !!userId });
  const assinaturaQ = useQuery({ queryKey: ['billing', 'assinatura', userId], queryFn: () => contaApi.assinatura(userId), enabled: !!userId });
  const prefsQ = useQuery({ queryKey: ['settings', userId], queryFn: () => contaApi.preferencias(userId), enabled: !!userId });

  const [prefs, setPrefs] = useState<Preferencias | null>(null);
  useEffect(() => { if (prefsQ.data) setPrefs(prefsQ.data); }, [prefsQ.data]);
  const salvarM = useMutation({
    mutationFn: (p: Preferencias) => contaApi.salvarPreferencias(userId, {
      notification_channels: p.notification_channels,
      notification_frequency: p.notification_frequency,
      digest_time: p.digest_time,
    }),
    onSuccess: (p) => { queryClient.setQueryData(['settings', userId], p); toast.success('Preferências salvas.'); },
  });

  const [push, setPush] = useState<PushState>('unsupported');
  const [pushBusy, setPushBusy] = useState(false);
  useEffect(() => { getPushState().then(setPush).catch(() => setPush('unsupported')); }, []);
  const alternarPush = async () => {
    setPushBusy(true);
    try {
      setPush(push === 'subscribed' ? await unsubscribeFromPush() : await subscribeToPush());
    } catch (err) {
      toast.error(getErrorMessage(err, 'Não foi possível mudar os alertas push.'));
    } finally {
      setPushBusy(false);
    }
  };

  const exportarM = useMutation({
    mutationFn: () => contaApi.exportarDados(userId),
    onSuccess: () => toast.success('Arquivo com seus dados baixado.'),
  });
  const [frase, setFrase] = useState('');
  const [confirmandoExclusao, setConfirmandoExclusao] = useState(false);
  const excluirM = useMutation({
    mutationFn: () => contaApi.excluirDados(userId, frase.trim()),
    onSuccess: () => {
      session.clear();
      queryClient.clear();
      toast.success('Sua conta e seus dados foram apagados.');
      navigate('/login', { replace: true });
    },
  });
  const sairM = useMutation({
    mutationFn: (todos: boolean) => (todos ? logoutAll() : logout()),
    onSettled: () => { queryClient.clear(); navigate('/login', { replace: true }); },
  });

  const alternarCanal = (c: Canal) => prefs && setPrefs({
    ...prefs,
    notification_channels: prefs.notification_channels.includes(c)
      ? prefs.notification_channels.filter(x => x !== c)
      : [...prefs.notification_channels, c],
  });

  const plano = assinaturaQ.data?.plan;
  const ATALHOS = [
    ['/strategies', 'Estratégias'], ['/goals', 'Metas'], ['/defesa', 'Defesa do consumidor'],
    ['/direitos', 'Direitos esquecidos'], ['/impostos', 'Impostos'], ['/wrapped', 'Seu ano (Wrapped)'],
    ['/connections', 'Conexões bancárias'], ['/widget', 'Margem do dia e alertas'], ['/planos', 'Planos'],
  ] as const;

  return (
    <AppShell current="profile">
      <style>{css}</style>
      <div className="pf">
        <header>
          <div className="pf-eyebrow">Ajustes</div>
          <h1 className="pf-titulo">Perfil e <em>privacidade.</em></h1>
          <p className="pf-sub">Sua conta, como o HIVE fala com você e o que fazer com seus dados.</p>
        </header>

        <div className="pf-quem">
          <div className="pf-avatar" aria-hidden="true">{nome[0]?.toUpperCase() || 'U'}</div>
          <div>
            <div className="pf-nome">{nome}</div>
            <div className="pf-email">{email || '—'}</div>
          </div>
        </div>

        <section aria-labelledby="pf-conta">
          <h2 id="pf-conta" className="pf-secao-titulo">Conta</h2>
          <dl className="pf-linhas">
            <div className="pf-linha">
              <dt>Plano</dt>
              <dd>
                {plano
                  ? <><span className="pf-valor" style={{ textTransform: 'capitalize' }}>{plano}</span><Link className="pf-acao" to="/planos">Planos e uso →</Link></>
                  : assinaturaQ.isError ? getErrorMessage(assinaturaQ.error) : 'Carregando…'}
              </dd>
            </div>
            <div className="pf-linha">
              <dt>Origem dos dados</dt>
              <dd>
                {conexoesQ.data
                  ? <><span className="pf-valor">{ROTULO_ORIGEM[conexoesQ.data.data_source]}</span>
                      <span>{conexoesQ.data.total} {conexoesQ.data.total === 1 ? 'banco' : 'bancos'}</span>
                      <Link className="pf-acao" to="/connections">Gerenciar →</Link></>
                  : conexoesQ.isError ? getErrorMessage(conexoesQ.error) : 'Carregando…'}
              </dd>
            </div>
            <div className="pf-linha">
              <dt>Alertas push<small>{ROTULO_PUSH[push]}</small></dt>
              <dd>
                {(push === 'subscribed' || push === 'unsubscribed') && (
                  <button type="button" className="pf-acao" disabled={pushBusy} onClick={alternarPush}>
                    {pushBusy ? '…' : push === 'subscribed' ? 'Desativar neste aparelho' : 'Ativar neste aparelho'}
                  </button>
                )}
              </dd>
            </div>
            <div className="pf-linha">
              <dt>
                Modo demonstração
                <small>
                  Dados fictícios em Organização, Oportunidades e Cartões, só nesta conta.{' '}
                  {demoMode ? 'Ativado.' : 'Desativado: mostrando o estado real.'}
                </small>
              </dt>
              <dd>
                <button type="button" role="switch" aria-checked={demoMode} aria-label="Modo demonstração"
                  className="pf-switch" onClick={toggleDemoMode} />
              </dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="pf-avisos">
          <h2 id="pf-avisos" className="pf-secao-titulo">Como o HIVE avisa você</h2>
          {prefsQ.isError && <p className="pf-erro">{getErrorMessage(prefsQ.error, 'Não foi possível carregar as preferências.')}</p>}
          {prefs && (
            <dl className="pf-linhas">
              <div className="pf-linha">
                <dt>Canais</dt>
                <dd>
                  <div className="pf-checks">
                    {CANAIS.map(([c, rot]) => (
                      <label key={c} className="pf-check">
                        <input type="checkbox" checked={prefs.notification_channels.includes(c)} onChange={() => alternarCanal(c)} /> {rot}
                      </label>
                    ))}
                  </div>
                </dd>
              </div>
              <div className="pf-linha">
                <dt>
                  Frequência
                  {prefs.notification_channels.includes('push') && push !== 'subscribed' && (
                    <small>Para receber push, ative também os alertas neste aparelho.</small>
                  )}
                </dt>
                <dd>
                  <select className="pf-campo" value={prefs.notification_frequency} aria-label="Frequência"
                    onChange={e => setPrefs({ ...prefs, notification_frequency: e.target.value as Frequencia })}>
                    {FREQUENCIAS.map(([f, rot]) => <option key={f} value={f}>{rot}</option>)}
                  </select>
                  {(prefs.notification_frequency === 'daily' || prefs.notification_frequency === 'weekly') && (
                    <label>às{' '}
                      <input className="pf-campo" type="time" value={prefs.digest_time} aria-label="Horário do resumo"
                        onChange={e => setPrefs({ ...prefs, digest_time: e.target.value })} />
                    </label>
                  )}
                  <button type="button" className="pf-acao" disabled={salvarM.isPending} onClick={() => salvarM.mutate(prefs)}>
                    {salvarM.isPending ? 'Salvando…' : 'Salvar'}
                  </button>
                </dd>
              </div>
            </dl>
          )}
          {salvarM.isError && <p className="pf-erro">{getErrorMessage(salvarM.error, 'Não foi possível salvar.')}</p>}
        </section>

        {/* As ferramentas não estão no menu principal: a entrada é aqui. */}
        <section aria-labelledby="pf-atalhos">
          <h2 id="pf-atalhos" className="pf-secao-titulo">Atalhos</h2>
          <nav className="pf-atalhos" aria-label="Atalhos">
            {ATALHOS.map(([rota, rotulo]) => (
              <Link key={rota} to={rota} className="pf-atalho">{rotulo}<span aria-hidden="true">→</span></Link>
            ))}
          </nav>
        </section>

        <section aria-labelledby="pf-sessoes">
          <h2 id="pf-sessoes" className="pf-secao-titulo">Sessões</h2>
          <dl className="pf-linhas">
            <div className="pf-linha">
              <dt>Este aparelho</dt>
              <dd><button type="button" className="pf-acao" disabled={sairM.isPending} onClick={() => sairM.mutate(false)}>Sair</button></dd>
            </div>
            <div className="pf-linha">
              <dt>Todos os aparelhos<small>Encerra também as sessões abertas em outros celulares e navegadores.</small></dt>
              <dd><button type="button" className="pf-acao" disabled={sairM.isPending} onClick={() => sairM.mutate(true)}>Sair de todos</button></dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="pf-dados">
          <h2 id="pf-dados" className="pf-secao-titulo">Seus dados (LGPD)</h2>
          <dl className="pf-linhas">
            <div className="pf-linha">
              <dt>Exportar<small>Um arquivo JSON com tudo o que o HIVE guarda sobre você.</small></dt>
              <dd>
                <button type="button" className="pf-acao" disabled={exportarM.isPending} onClick={() => exportarM.mutate()}>
                  {exportarM.isPending ? 'Preparando…' : 'Baixar meus dados'}
                </button>
              </dd>
            </div>
            <div className="pf-linha pf-perigo">
              <dt>Excluir conta e dados<small>Apaga para sempre a conta, os lançamentos, as metas, as conversas e as conexões bancárias.</small></dt>
              <dd>
                <button type="button" className="pf-acao perigo" aria-expanded={confirmandoExclusao} aria-controls="pf-excluir"
                  onClick={() => setConfirmandoExclusao(v => !v)}>
                  {confirmandoExclusao ? 'Cancelar' : 'Excluir…'}
                </button>
              </dd>
            </div>
          </dl>
          {confirmandoExclusao && (
            <div id="pf-excluir" className="pf-confirmar">
              <p className="pf-nota">Não dá para desfazer. Para confirmar, digite <strong>{FRASE_DE_EXCLUSAO}</strong>.</p>
              <div className="pf-confirmar-linha">
                <input className="pf-campo" value={frase} onChange={e => setFrase(e.target.value)}
                  placeholder={FRASE_DE_EXCLUSAO} aria-label="Frase de confirmação" />
                <button type="button" className="pf-acao perigo" disabled={frase.trim() !== FRASE_DE_EXCLUSAO || excluirM.isPending}
                  onClick={() => excluirM.mutate()}>
                  {excluirM.isPending ? 'Apagando…' : 'Excluir definitivamente'}
                </button>
              </div>
            </div>
          )}
          {exportarM.isError && <p className="pf-erro">{getErrorMessage(exportarM.error, 'Não foi possível exportar.')}</p>}
          {excluirM.isError && <p className="pf-erro">{getErrorMessage(excluirM.error, 'Não foi possível excluir.')}</p>}
        </section>
      </div>
    </AppShell>
  );
};
