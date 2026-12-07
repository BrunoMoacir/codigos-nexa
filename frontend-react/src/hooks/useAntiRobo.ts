import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Desafio anti-robô (Cloudflare Turnstile) dos formulários públicos que criam
 * conta ou mandam e-mail. O servidor confere o token (app/core/antibot.py);
 * aqui só se obtém um.
 *
 * Desligado sem VITE_TURNSTILE_SITE_KEY: não carrega script nem desenha nada.
 * Ligue junto com TURNSTILE_SECRET_KEY no backend — um sem o outro recusa
 * todo cadastro.
 *
 * `interaction-only`: o widget só aparece quando a Cloudflare quer que a
 * pessoa clique; no caso comum o token chega sozinho, sem mudar a tela.
 */
const SITE_KEY = ((import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) ?? '').trim();
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
export const HEADER_ANTI_ROBO = 'X-Turnstile-Token';

const ERRO_CARREGAR = 'Não foi possível carregar a verificação anti-robô. Confira a conexão e recarregue a página.';
const ERRO_DESAFIO = 'A verificação anti-robô falhou. Recarregue a página e tente de novo.';

interface TurnstileApi {
  render(el: HTMLElement, opcoes: Record<string, unknown>): string | undefined;
  reset(id?: string): void;
  remove(id?: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let carregando: Promise<TurnstileApi> | null = null;

function carregarTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!carregando) {
    carregando = new Promise<TurnstileApi>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SCRIPT_URL;
      s.async = true;
      s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile ausente')));
      s.onerror = () => {
        carregando = null;
        s.remove();
        reject(new Error('falha ao carregar o turnstile'));
      };
      document.head.appendChild(s);
    });
  }
  return carregando;
}

/** Header a mandar junto da requisição protegida (vazio se não houver token). */
export function cabecalhoAntiRobo(token: string | null): Record<string, string> {
  return token ? { [HEADER_ANTI_ROBO]: token } : {};
}

export interface AntiRobo {
  /** false sem site key: os formulários seguem como antes. */
  ativo: boolean;
  /** Ref do <div> onde o widget é desenhado. */
  ref: (el: HTMLDivElement | null) => void;
  /** Token atual ou o próximo que chegar; null se desligado ou no tempo-limite. */
  aguardarToken: (ms?: number) => Promise<string | null>;
  /** O token é de uso único: chame depois de cada envio. */
  resetar: () => void;
  erro: string;
}

/** `acao` vira o data-action do widget e precisa bater com a do servidor. */
export function useAntiRobo(acao: string): AntiRobo {
  const ativo = SITE_KEY !== '';
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [erro, setErro] = useState('');
  const idRef = useRef<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const esperando = useRef<Array<(t: string | null) => void>>([]);

  useEffect(() => {
    if (!ativo || !el) return;
    let cancelado = false;
    carregarTurnstile()
      .then((ts) => {
        if (cancelado) return;
        idRef.current = ts.render(el, {
          sitekey: SITE_KEY,
          action: acao,
          appearance: 'interaction-only',
          language: 'pt-br',
          callback: (token: string) => {
            setErro('');
            tokenRef.current = token;
            const fila = esperando.current;
            esperando.current = [];
            fila.forEach((r) => r(token));
          },
          'expired-callback': () => {
            tokenRef.current = null;
            ts.reset(idRef.current ?? undefined);
          },
          'error-callback': () => {
            tokenRef.current = null;
            setErro(ERRO_DESAFIO);
          },
        }) ?? null;
      })
      .catch(() => {
        if (!cancelado) setErro(ERRO_CARREGAR);
      });
    return () => {
      cancelado = true;
      if (idRef.current && window.turnstile) window.turnstile.remove(idRef.current);
      idRef.current = null;
      tokenRef.current = null;
    };
  }, [ativo, el, acao]);

  const aguardarToken = useCallback(
    (ms = 15000): Promise<string | null> => {
      if (!ativo) return Promise.resolve(null);
      if (tokenRef.current) return Promise.resolve(tokenRef.current);
      return new Promise((resolve) => {
        const fim = (token: string | null) => {
          clearTimeout(limite);
          resolve(token);
        };
        const limite = setTimeout(() => {
          esperando.current = esperando.current.filter((r) => r !== fim);
          resolve(null);
        }, ms);
        esperando.current.push(fim);
      });
    },
    [ativo],
  );

  const resetar = useCallback(() => {
    tokenRef.current = null;
    if (idRef.current && window.turnstile) window.turnstile.reset(idRef.current);
  }, []);

  return { ativo, ref: setEl, aguardarToken, resetar, erro };
}
