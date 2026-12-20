import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GoogleSignInButton } from '../../../components/GoogleSignInButton';

describe('GoogleSignInButton', () => {
  it('informa quando o Client ID não está configurado', () => {
    render(<GoogleSignInButton clientId="" text="signin_with" onCredential={vi.fn()} />);

    expect(screen.getByRole('status')).toHaveTextContent('falta configurar o Client ID');
    expect(document.querySelector('script[src="https://accounts.google.com/gsi/client"]')).toBeNull();
  });

  it('renderiza o botão GIS e entrega a credencial ao callback', async () => {
    const initialize = vi.fn();
    const renderButton = vi.fn();
    const onCredential = vi.fn();
    window.google = undefined;

    render(<GoogleSignInButton clientId="public-client-id" text="signin_with" onCredential={onCredential} />);

    const script = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
    expect(script).not.toBeNull();
    if (!script) throw new Error('Google Identity Services script was not added.');
    window.google = { accounts: { id: { initialize, renderButton } } };
    fireEvent.load(script);

    await waitFor(() => expect(renderButton).toHaveBeenCalledOnce());
    const options = initialize.mock.calls[0][0];
    options.callback({ credential: 'google-id-token' });

    await waitFor(() => expect(onCredential).toHaveBeenCalledWith('google-id-token'));
    expect(renderButton.mock.calls[0][1]).toMatchObject({
      theme: 'outline',
      text: 'signin_with',
    });
  });
});
