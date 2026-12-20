import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it } from 'vitest';
import { googleAuthErrorMessage } from '../../../api/auth';

describe('googleAuthErrorMessage', () => {
  it('orienta a criar uma conta quando o backend pede aceite no fluxo de login', () => {
    const response = {
      status: 400,
      statusText: 'Bad Request',
      data: { detail: 'Aceite os termos de uso e a política de privacidade para criar sua conta.' },
      headers: new AxiosHeaders(),
      config: { headers: new AxiosHeaders() },
    };
    const error = new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, response);

    expect(googleAuthErrorMessage(error)).toBe(
      'Essa conta ainda não está cadastrada. Crie sua conta antes de entrar com o Google.',
    );
  });
});
