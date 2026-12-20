import apiClient from './client';
import { session } from './session';
import type { GoogleAuthResponse, LoginResponse, RegisterRequest, RegisterResponse } from './types';
import { cabecalhoAntiRobo } from '../hooks/useAntiRobo';
import { isAxiosError } from 'axios';

/**
 * Autenticação real contra o backend.
 *
 * O LoginPage não chamava nada disto: validava campo vazio, pedia um código
 * de 6 dígitos que nenhum servidor emitia, aceitava qualquer um e navegava.
 * Nenhum JWT era salvo, e toda tela rodava em demonstração.
 */

/** E-mail como o backend o guarda: sem espaços e em minúsculas. */
export function normalizarEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Login OAuth2 password flow (form-urlencoded, como o FastAPI exige). */
export async function login(email: string, password: string): Promise<LoginResponse> {
  const form = new URLSearchParams();
  const usuario = normalizarEmail(email);
  form.append('username', usuario);
  form.append('password', password);
  const { data } = await apiClient.post<LoginResponse>('/auth/token', form, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  session.save(data, usuario);
  return data;
}

/**
 * Troca a credencial recebida do Google por uma sessão Nexa validada pelo backend.
 * A credencial Google nunca é persistida no navegador.
 */
export async function authenticateWithGoogle(
  credential: string,
  acceptedTerms = false,
): Promise<GoogleAuthResponse> {
  const { data } = await apiClient.post<GoogleAuthResponse>('/auth/google', {
    credential,
    accepted_terms: acceptedTerms,
  });
  session.save({
    ...data,
    full_name: data.full_name || data.email.split('@')[0],
  }, data.email);
  return data;
}

export function googleAuthErrorMessage(error: unknown): string {
  if (isAxiosError<{ detail?: unknown }>(error)) {
    if (error.response?.status === 404) {
      return 'Login Google ainda não está habilitado no backend.';
    }
    const detail = error.response?.data?.detail;
    if (
      error.response?.status === 400
      && typeof detail === 'string'
      && detail.toLowerCase().includes('aceite os termos')
    ) {
      return 'Essa conta ainda não está cadastrada. Crie sua conta antes de entrar com o Google.';
    }
    if (typeof detail === 'string' && detail.trim()) return detail;
  }
  return 'Não foi possível autenticar com Google. Verifique sua conexão e tente novamente.';
}

/** Cria a conta e já entra nela — o /register não devolve tokens. */
export async function register(payload: RegisterRequest, tokenAntiRobo: string | null = null): Promise<RegisterResponse> {
  const corpo = { ...payload, email: normalizarEmail(payload.email) };
  const { data } = await apiClient.post<RegisterResponse>('/auth/register', corpo, {
    headers: cabecalhoAntiRobo(tokenAntiRobo),
  });
  await login(corpo.email, payload.password);
  return data;
}

/**
 * Sai de verdade: revoga no servidor o access E o refresh desta sessão.
 * O logout antigo só limpava o navegador — o token seguia válido até expirar,
 * e o refresh de 14 dias ainda gerava sessão nova.
 */
/**
 * Sem cancelar o push, o próximo usuário do mesmo navegador continuava
 * recebendo os alertas financeiros de quem saiu. Melhor esforço: não segura
 * o logout se o navegador ou o servidor falharem.
 */
async function cancelarPush(): Promise<void> {
  try {
    const { unsubscribeFromPush } = await import('../pwa/push');
    await Promise.race([unsubscribeFromPush(), new Promise((r) => setTimeout(r, 3000))]);
  } catch {
    /* sem suporte a push ou sem inscrição */
  }
}

async function limparWidget(): Promise<void> {
  try {
    const { limparWidgetNativo } = await import('../native/widgetNativo');
    await limparWidgetNativo(session.userId);
  } catch {
    /* fora do app nativo ou plugin indisponível */
  }
}

export async function logout(): Promise<void> {
  const refresh = session.refreshToken;
  await cancelarPush();
  await limparWidget();
  try {
    if (session.accessToken) {
      await apiClient.post('/auth/logout', refresh ? { refresh_token: refresh } : {});
    }
  } catch {
    /* sessão já inválida no servidor: limpar o navegador basta */
  } finally {
    session.clear();
  }
}

/** Encerra a sessão em TODOS os aparelhos (troca de senha não é exigida). */
export async function logoutAll(): Promise<void> {
  await cancelarPush();
  await limparWidget();
  try {
    await apiClient.post('/auth/logout-all');
  } finally {
    session.clear();
  }
}

export async function forgotPassword(email: string, tokenAntiRobo: string | null = null): Promise<void> {
  await apiClient.post('/auth/forgot-password', { email: normalizarEmail(email) }, {
    headers: cabecalhoAntiRobo(tokenAntiRobo),
  });
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  await apiClient.post('/auth/reset-password', { token, new_password: newPassword });
}

export async function verifyEmail(token: string): Promise<void> {
  await apiClient.post('/auth/verify-email', { token });
}

export async function resendVerification(email: string, tokenAntiRobo: string | null = null): Promise<void> {
  await apiClient.post('/auth/resend-verification', { email: normalizarEmail(email) }, {
    headers: cabecalhoAntiRobo(tokenAntiRobo),
  });
}

export const isAuthenticated = (): boolean => session.isActive;

export const getUserId = (): string | null => session.userId || null;
