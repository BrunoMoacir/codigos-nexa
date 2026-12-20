import { useEffect, useRef, useState } from 'react';

type GoogleCredentialResponse = {
  credential?: string;
};

type GoogleButtonOptions = {
  theme: 'outline';
  size: 'large';
  text: 'signin_with' | 'signup_with' | 'continue_with';
  shape: 'rectangular';
  width: number;
};

type GoogleIdentity = {
  initialize: (options: {
    client_id: string;
    callback: (response: GoogleCredentialResponse) => void;
    auto_select: false;
  }) => void;
  renderButton: (element: HTMLElement, options: GoogleButtonOptions) => void;
};

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdentity } };
  }
}

let scriptPromise: Promise<GoogleIdentity> | null = null;

function loadGoogleIdentity(): Promise<GoogleIdentity> {
  const identity = window.google?.accounts?.id;
  if (identity) return Promise.resolve(identity);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      const loadedIdentity = window.google?.accounts?.id;
      if (loadedIdentity) resolve(loadedIdentity);
      else {
        scriptPromise = null;
        reject(new Error('Google Identity Services did not initialize.'));
      }
    };
    script.onerror = () => {
      script.remove();
      scriptPromise = null;
      reject(new Error('Google Identity Services could not be loaded.'));
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

interface GoogleSignInButtonProps {
  clientId: string;
  text: 'signin_with' | 'signup_with' | 'continue_with';
  onCredential: (credential: string) => Promise<void> | void;
  className?: string;
}

export function GoogleSignInButton({
  clientId,
  text,
  onCredential,
  className,
}: GoogleSignInButtonProps) {
  const buttonRef = useRef<HTMLDivElement>(null);
  const callbackRef = useRef(onCredential);
  const busyRef = useRef(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    callbackRef.current = onCredential;
  }, [onCredential]);

  useEffect(() => {
    let active = true;
    const container = buttonRef.current;

    if (!clientId.trim()) return () => { active = false; };
    loadGoogleIdentity().then((identity) => {
      if (!active || !container) return;
      identity.initialize({
        client_id: clientId,
        auto_select: false,
        callback: (response) => {
          const credential = response.credential;
          if (!credential || busyRef.current) return;
          busyRef.current = true;
          setBusy(true);
          setMessage('');
          Promise.resolve()
            .then(() => callbackRef.current(credential))
            .catch(() => {
              setMessage('Não foi possível concluir a autenticação. Tente novamente.');
            })
            .finally(() => {
              busyRef.current = false;
              setBusy(false);
            });
        },
      });
      identity.renderButton(container, {
        theme: 'outline',
        size: 'large',
        text,
        shape: 'rectangular',
        width: Math.min(Math.max(container.clientWidth, 200), 400),
      });
      setLoaded(true);
      setMessage('');
    }).catch(() => {
      if (active) setMessage('Não foi possível carregar o login do Google. Recarregue a página e tente novamente.');
    });

    return () => { active = false; };
  }, [clientId, text]);

  return (
    <div className={className} aria-busy={busy || (Boolean(clientId.trim()) && !loaded && !message)}>
      <div ref={buttonRef} />
      {!clientId.trim() && <div role="status">Login com Google indisponível: falta configurar o Client ID.</div>}
      {clientId.trim() && !loaded && !message && <div role="status">Carregando Google…</div>}
      {message && <div role="status">{message}</div>}
      {busy && <div role="status">Conectando com Google…</div>}
    </div>
  );
}
