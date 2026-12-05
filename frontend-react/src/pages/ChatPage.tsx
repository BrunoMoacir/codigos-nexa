import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { nexaApi } from '../api/nexa';
import type { ChatHistoryItem, ChatSessionItem } from '../api/types';
import { describeError } from '../api/errors';

type Message = { role: 'user' | 'assistant'; content: string; ts: string; image?: string; id?: number };

function mapHistoryItem(item: ChatHistoryItem): Message {
  return { role: item.role === 'assistant' ? 'assistant' : 'user', content: item.content, ts: item.created_at || new Date().toISOString(), id: item.id };
}

const HiveGlyph = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size * 1.11} viewBox="0 0 180 200" fill="none">
    <polygon points="90,10 168,55 168,145 90,190 12,145 12,55" fill="#7A5002"/>
    <polygon points="90,10 12,55 12,145 90,190 105,181 105,19" fill="#D4A820"/>
    <polygon points="100,16 110,22 110,178 100,184" fill="#0A0800"/>
  </svg>
);

function newSessionId() {
  return globalThis.crypto?.randomUUID?.() || `chat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function lerCopiaLocal(storageKey: string): Message[] {
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) as Message[] : null;
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [];
  } catch {
    return [];
  }
}

function relativeTime(iso: string): string {
  // O backend serializa '2026-10-05 20:15:10.123456+00:00' (espaço e microssegundos),
  // que o Safari não lê: normaliza para ISO antes de criar a data.
  const limpo = iso.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const then = new Date(/Z|[+-]\d{2}:?\d{2}$/.test(limpo) ? limpo : `${limpo}Z`).getTime();
  if (Number.isNaN(then)) return '';
  const diffMin = Math.max(0, Math.round((Date.now() - then) / 60000));
  if (diffMin < 1) return 'Agora';
  if (diffMin < 60) return `Há ${diffMin} min`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `Há ${diffH}h`;
  const diffD = Math.round(diffH / 24);
  if (diffD === 1) return 'Ontem';
  if (diffD < 7) return `Há ${diffD} dias`;
  return new Date(then).toLocaleDateString('pt-BR');
}

// Web Speech API type declarations
declare global {
  interface Window {
    SpeechRecognition: new () => SpeechRecognition;
    webkitSpeechRecognition: new () => SpeechRecognition;
  }
}

interface SpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onend: (() => void) | null;
}

interface SpeechRecognitionEvent extends Event {
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionResultList {
  readonly length: number;
  item(index: number): SpeechRecognitionResult;
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  item(index: number): SpeechRecognitionAlternative;
  [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence: number;
}

/* Identidade Dossiê, versão enxuta (tokens em styles/globals.css): a
   pergunta é uma ficha de papel; a resposta do HIVE é texto limpo sobre o
   preto. Sem cantos arredondados, sem brilho. */
const css = `
  .cp { font-family: var(--f-texto); display: flex; flex-direction: column; height: 100vh; background: var(--ds-preto); color: var(--ds-papel); position: relative; }

  /* Cabeçalho */
  .cp-header { flex-shrink: 0; display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; padding: 28px 40px 14px; border-bottom: 1px solid rgba(237,230,214,0.12); }
  .cp-header-left { position: relative; }
  .cp-title-row { display: flex; align-items: center; gap: 8px; position: relative; }
  .cp-title { font-family: var(--f-titulo); font-size: 1.7rem; line-height: 1; letter-spacing: 0.02em; text-transform: uppercase; color: var(--ds-papel); }
  .cp-subtitle { font-family: var(--f-mono); font-size: 0.7rem; color: var(--ds-cinza); margin-top: 6px; }
  .cp-clear { display: flex; align-items: center; gap: 8px; padding: 9px 14px; background: none; border: 2px solid rgba(237,230,214,0.35); border-radius: 0; color: var(--ds-papel); font-family: var(--f-mono); font-size: 0.7rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; cursor: pointer; transition: border-color 0.15s, color 0.15s; }
  .cp-clear:disabled { opacity: 0.4; cursor: not-allowed; }
  .cp-clear:focus-visible, .cp-sessions-trigger:focus-visible, .cp-card:focus-visible, .cp-icon-btn:focus-visible, .cp-send:focus-visible { outline: 3px solid var(--ds-ouro); outline-offset: 2px; }

  /* Conversas anteriores */
  .cp-sessions-trigger { width: 24px; height: 24px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; background: transparent; border: none; border-radius: 0; color: var(--ds-cinza); cursor: pointer; transition: color 0.15s, background 0.15s; }
  .cp-sessions-trigger.open { background: var(--ds-ouro); color: var(--ds-preto); }
  .cp-sessions-trigger.open svg { transform: rotate(180deg); }
  .cp-sessions-trigger svg { transition: transform 0.15s; }
  .cp-sessions-panel {
    position: absolute; top: calc(100% + 12px); left: 0;
    width: 320px; max-height: 380px; overflow-y: auto;
    background: var(--ds-papel); color: var(--ds-tinta); border-radius: 0;
    box-shadow: var(--ds-sombra); padding: 8px; z-index: 20;
    animation: menu-in 0.12s ease;
  }
  .cp-sessions-heading { font-family: var(--f-mono); font-size: 0.64rem; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--ds-apagado); padding: 6px 10px 8px; }
  .cp-sessions-empty { padding: 14px 10px; font-family: var(--f-mono); font-size: 0.76rem; color: var(--ds-apagado); }
  .cp-session-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; padding: 10px; border-radius: 0; border: none; background: transparent; cursor: pointer; text-align: left; font-family: inherit; color: var(--ds-tinta); transition: background 0.12s; }
  .cp-session-item.active { background: var(--ds-ouro); }
  .cp-session-title { font-size: 0.84rem; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .cp-session-time { font-family: var(--f-mono); font-size: 0.66rem; color: var(--ds-apagado); flex-shrink: 0; }

  /* Boas-vindas */
  .cp-welcome { flex: 1; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; padding: 32px 40px; gap: 20px; max-width: 900px; margin: 0 auto; width: 100%; box-sizing: border-box; }
  .cp-welcome-icon { display: none; }
  .cp-welcome-title { font-family: var(--f-titulo); font-size: clamp(2.2rem, 5vw, 3.2rem); line-height: 1; text-transform: uppercase; letter-spacing: 0.01em; }
  .cp-welcome-title span { display: inline-block; line-height: 1.02; background: var(--ds-ouro); color: var(--ds-preto); padding: 0 0.14em; }
  .cp-welcome-sub { font-family: var(--f-mono); font-size: 0.8rem; color: var(--ds-cinza); margin-top: -6px; }
  .cp-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; width: 100%; margin-top: 10px; }
  .cp-card {
    display: flex; flex-direction: column; gap: 6px; text-align: left;
    background: var(--ds-papel); color: var(--ds-tinta); border: none; border-radius: 0;
    padding: 16px 16px 14px; cursor: pointer; font-family: inherit;
    transition: transform 0.15s ease, box-shadow 0.15s ease;
  }
  .cp-card-icon { display: none; }
  .cp-card-title { font-family: var(--f-titulo); font-size: 1.2rem; line-height: 1.1; text-transform: uppercase; }
  .cp-card-desc { font-size: 0.8rem; color: var(--ds-apagado); line-height: 1.45; flex: 1; }
  .cp-card-btn { margin-top: 4px; font-family: var(--f-mono); font-size: 0.7rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
  .cp-card-btn::after { content: ' →'; }

  /* Mensagens */
  .cp-messages { flex: 1; min-height: 0; overflow-y: auto; padding: 24px 40px 8px; scrollbar-width: thin; scrollbar-color: rgba(237,230,214,0.15) transparent; display: flex; flex-direction: column; gap: 22px; }
  .cp-messages::-webkit-scrollbar { width: 4px; }
  .cp-messages::-webkit-scrollbar-thumb { background: rgba(237,230,214,0.15); }

  .cp-msg { display: flex; flex-direction: column; gap: 8px; max-width: 720px; }
  .cp-msg.user { align-self: flex-end; }
  .cp-msg.assistant { align-self: flex-start; max-width: 700px; }
  .cp-msg-mark { opacity: 0.9; }

  .cp-bubble { font-size: 0.92rem; line-height: 1.65; white-space: pre-wrap; max-width: 560px; border-radius: 0; }
  .cp-msg.assistant .cp-bubble { background: transparent; padding: 0; color: var(--ds-papel); max-width: none; }
  .cp-msg.user .cp-bubble { background: var(--ds-papel); color: var(--ds-tinta); padding: 12px 16px; }
  .cp-bubble img { max-width: 240px; border-radius: 0; display: block; margin-top: 8px; }

  .cp-typing { display: flex; gap: 5px; align-items: center; padding: 6px 0; }
  .cp-typing span { width: 6px; height: 6px; border-radius: 0; background: var(--ds-ouro); animation: typing-dot 1.2s ease-in-out infinite; }
  .cp-typing span:nth-child(2) { animation-delay: 0.2s; }
  .cp-typing span:nth-child(3) { animation-delay: 0.4s; }
  @keyframes typing-dot { 0%,80%,100%{opacity:0.25} 40%{opacity:1} }

  /* Entrada */
  .cp-footer { flex-shrink: 0; padding: 10px 40px 28px; }

  .cp-attach-menu {
    position: absolute; bottom: calc(100% + 10px); left: 0;
    background: var(--ds-papel); color: var(--ds-tinta); border-radius: 0;
    overflow: hidden; min-width: 200px; box-shadow: var(--ds-sombra);
    animation: menu-in 0.12s ease;
  }
  @keyframes menu-in { from{opacity:0;transform:translateY(6px)} to{opacity:1;transform:translateY(0)} }
  .cp-attach-item { display: flex; align-items: center; gap: 12px; padding: 13px 16px; cursor: pointer; transition: background 0.12s; font-family: var(--f-mono); font-size: 0.78rem; color: var(--ds-tinta); }
  .cp-attach-item-icon { font-size: 1rem; width: 20px; text-align: center; }
  .cp-attach-divider { height: 1px; background: rgba(20,17,12,0.15); margin: 0; }

  .cp-input-wrap { position: relative; max-width: 760px; margin: 0 auto; width: 100%; }
  .cp-input-box { display: flex; align-items: flex-end; gap: 8px; background: transparent; border: 2px solid rgba(237,230,214,0.4); border-radius: 0; padding: 8px 8px 8px 16px; transition: border-color 0.15s; }
  .cp-input-box:focus-within { border-color: var(--ds-ouro); }

  .cp-icon-btn { width: 36px; height: 36px; flex-shrink: 0; border-radius: 0; border: none; background: transparent; color: var(--ds-cinza); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: color 0.15s, background 0.15s; }
  .cp-icon-btn.active { background: rgba(240,122,100,0.15); color: #F07A64; }
  .cp-icon-btn.recording { background: var(--ds-ouro); color: var(--ds-preto); }
  @keyframes rec-pulse { 0%,100%{opacity:1} 50%{opacity:0.5} }

  .cp-textarea { flex: 1; background: transparent; border: none; outline: none; color: var(--ds-papel); font-family: var(--f-texto); font-size: 0.9rem; line-height: 1.5; resize: none; min-height: 22px; max-height: 140px; overflow-y: auto; padding: 7px 0; }
  .cp-textarea::placeholder { color: var(--ds-cinza); }

  .cp-send { width: 38px; height: 38px; flex-shrink: 0; border-radius: 0; border: none; background: var(--ds-ouro); color: var(--ds-preto); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: background 0.15s, opacity 0.15s; }
  .cp-send:disabled { opacity: 0.3; cursor: not-allowed; }

  @media (hover: hover) {
    .cp-clear:hover:not(:disabled) { border-color: var(--ds-ouro); color: var(--ds-ouro); }
    .cp-sessions-trigger:hover { color: var(--ds-ouro); }
    .cp-session-item:not(.active):hover { background: rgba(20,17,12,0.07); }
    .cp-card:hover { transform: translate(-3px, -3px); box-shadow: 5px 5px 0 var(--ds-ouro); }
    .cp-card:hover .cp-card-btn { text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 2px; }
    .cp-attach-item:hover { background: rgba(20,17,12,0.07); }
    .cp-icon-btn:not(.active):not(.recording):hover { color: var(--ds-papel); }
    .cp-send:hover:not(:disabled) { background: var(--ds-papel); }
  }

  /* Imagem anexada */
  .cp-img-preview { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; padding: 8px 10px; border: 2px dashed rgba(237,230,214,0.3); border-radius: 0; }
  .cp-img-thumb { width: 40px; height: 40px; border-radius: 0; object-fit: cover; }
  .cp-img-name { font-family: var(--f-mono); font-size: 0.72rem; color: var(--ds-cinza); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cp-img-remove { background: none; border: none; color: var(--ds-cinza); cursor: pointer; font-size: 1rem; padding: 0; transition: color 0.12s; }
  .cp-img-remove:hover { color: #F07A64; }

  .cp-hint { text-align: center; margin-bottom: 10px; font-family: var(--f-mono); font-size: 0.68rem; color: var(--ds-cinza); }

  .cp-mic-bar { display: flex; align-items: center; gap: 14px; padding: 12px 16px; border: 2px solid var(--ds-ouro); border-radius: 0; margin-bottom: 10px; }
  .cp-mic-label { font-family: var(--f-mono); font-size: 0.78rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ds-ouro); flex-shrink: 0; white-space: nowrap; }
  .cp-wave { display: flex; align-items: center; gap: 3px; height: 30px; flex: 1; }
  .cp-wave-bar { width: 3px; border-radius: 0; background: var(--ds-ouro); min-height: 3px; transition: height 0.08s ease-out; }

  @media (prefers-reduced-motion: reduce) {
    .cp-card { transition: none; }
  }
  @media (max-width: 860px) {
    .cp { height: auto; min-height: calc(100vh - 70px); }
    .cp-messages, .cp-header, .cp-footer { padding-left: 16px; padding-right: 16px; }
    .cp-header { padding-top: 20px; }
    .cp-welcome { padding: 24px 16px; }
    .cp-cards { grid-template-columns: 1fr; }
    .cp-bubble { max-width: 90vw; }
  }
`;

const SUGGESTION_CARDS = [
  {
    icon: <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2 14V8M7 14V2M12 14v-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>,
    title: 'Como estão meus gastos?',
    desc: 'Um raio-x rápido de pra onde seu dinheiro foi esse mês.',
    prompt: 'Analise meus gastos do mês e me diga onde posso economizar.',
    action: 'Ver resumo',
  },
  {
    icon: <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.6"/><path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>,
    title: 'Tem tarifa escondida?',
    desc: 'Encontre cobranças que você nem sabia que estava pagando.',
    prompt: 'Quais tarifas estou pagando e quais dá pra cortar?',
    action: 'Analisar tarifas',
  },
  {
    icon: <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.6"/><circle cx="8" cy="8" r="2" fill="currentColor"/></svg>,
    title: 'Financiar ou investir?',
    desc: 'Simule financiamento, consórcio ou investir o dinheiro.',
    prompt: 'Vale mais a pena financiar, fazer consórcio ou investir o dinheiro?',
    action: 'Simular',
  },
];

function greetingNow() {
  const h = new Date().getHours();
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

export const ChatPage: React.FC = () => {
  const userId = localStorage.getItem('user_id') || '';
  const userName = localStorage.getItem('user_name') || localStorage.getItem('user_email') || 'U';
  const firstName = userName.includes('@') ? userName.split('@')[0] : userName.split(' ')[0];

  const sessionKey = useMemo(() => `hive-session:${userId || 'anon'}`, [userId]);
  const location = useLocation();
  const navigate = useNavigate();
  // Pergunta vinda da aba Ferramentas: abre conversa nova e manda ao agente.
  const perguntaDaFerramenta = (location.state as { pergunta?: unknown } | null)?.pergunta;
  const perguntaInicial = typeof perguntaDaFerramenta === 'string' && perguntaDaFerramenta.trim()
    ? perguntaDaFerramenta.trim() : null;
  const perguntaEnviadaRef = useRef(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const waveRafRef = useRef<number | undefined>(undefined);

  const WAVE_BARS = 26;

  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [imagePreview, setImagePreview] = useState<{ dataUrl: string; name: string } | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [waveLevels, setWaveLevels] = useState<number[]>(() => Array(WAVE_BARS).fill(0.08));
  const [showSessions, setShowSessions] = useState(false);
  const [sessionId, setSessionId] = useState(() => {
    if (perguntaInicial) return newSessionId();
    try { return localStorage.getItem(sessionKey) || newSessionId(); }
    catch { return newSessionId(); }
  });

  const storageKey = useMemo(() => `hive-chat:${userId || 'anon'}:${sessionId}`, [userId, sessionId]);

  const hasSpeech = typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);

  const historyQuery = useQuery<ChatHistoryItem[]>({
    queryKey: ['chat-history', userId, sessionId],
    queryFn: () => nexaApi.getChatHistory(userId, 100, sessionId),
    enabled: !!userId,
  });

  const sessionsQuery = useQuery<ChatSessionItem[]>({
    queryKey: ['chat-sessions', userId],
    queryFn: () => nexaApi.getChatSessions(userId),
    enabled: !!userId,
  });

  // Trocou de conversa: mostra a cópia local na hora, enquanto o histórico chega.
  // E quando o histórico do servidor chega, ele vira a verdade. Ajuste de estado
  // durante a renderização (padrão do React para "estado que segue uma prop"),
  // em vez de setState dentro de efeito, que renderizava tudo duas vezes.
  const [chaveCarregada, setChaveCarregada] = useState<string | null>(null);
  if (chaveCarregada !== storageKey) {
    setChaveCarregada(storageKey);
    setMessages(lerCopiaLocal(storageKey));
  }
  const [historicoAplicado, setHistoricoAplicado] = useState<ChatHistoryItem[] | undefined>(undefined);
  if (historyQuery.data !== undefined && historyQuery.data !== historicoAplicado) {
    setHistoricoAplicado(historyQuery.data);
    setMessages(historyQuery.data
      .map(mapHistoryItem)
      .filter(m => m.content.trim())
      .sort((a, b) => (a.id ?? 0) - (b.id ?? 0)));
  }

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(messages)); } catch { /* storage cheio ou bloqueado: a conversa segue só na tela */ }
  }, [messages, storageKey]);

  useEffect(() => {
    try { localStorage.setItem(sessionKey, sessionId); } catch { /* sem storage: a conversa vale só nesta aba */ }
  }, [sessionId, sessionKey]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  const chatMutation = useMutation({
    mutationFn: (msg: string) => nexaApi.sendChatMessage(userId, msg, sessionId),
    onSuccess: (data) => {
      const content = data?.response || data?.answer || data?.message || 'Recebi, mas não obtive resposta do servidor.';
      setMessages(prev => [...prev, { role: 'assistant', content: String(content), ts: new Date().toISOString() }]);
      void historyQuery.refetch();
      void sessionsQuery.refetch();
    },
    onError: (err) => {
      // Antes toda falha dizia "verifique se o backend está ativo" — inclusive a
      // cota do plano Free esgotada (402) e o limite de requisições (429).
      const info = describeError(err, 'Não consegui responder agora. Tente de novo em instantes.');
      const content = info.kind === 'upgrade_required'
        ? `${info.message} Veja os planos em Perfil → Planos.`
        : info.message;
      setMessages(prev => [...prev, { role: 'assistant', content, ts: new Date().toISOString() }]);
    },
  });

  // "Nova conversa": só abre uma sessão nova e vazia — as conversas
  // anteriores continuam existindo e acessíveis pela lista de sessões.
  const clearChat = () => {
    const sid = newSessionId();
    setSessionId(sid);
    setMessages([]);
    setImagePreview(null);
    setShowSessions(false);
    try { localStorage.setItem(sessionKey, sid); } catch { /* sem storage: a conversa vale só nesta aba */ }
  };

  const switchSession = (sid: string) => {
    setShowSessions(false);
    if (sid === sessionId) return;
    setSessionId(sid);
  };

  const send = useCallback((text?: string, img?: string) => {
    const msg = (text || input).trim();
    if (!msg && !img) return;
    if (chatMutation.isPending) return;
    setMessages(prev => [...prev, { role: 'user', content: msg, image: img || imagePreview?.dataUrl, ts: new Date().toISOString() }]);
    setInput('');
    setImagePreview(null);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    if (msg) chatMutation.mutate(msg);
  }, [input, imagePreview, chatMutation]);

  // Manda a pergunta da ferramenta depois que o histórico (vazio) da conversa
  // nova chegou — antes, a resposta do servidor apagaria a mensagem da tela.
  // O estado da navegação é limpo na hora: recarregar a página não reenvia.
  useEffect(() => {
    if (!perguntaInicial || perguntaEnviadaRef.current) return;
    if (userId && !historyQuery.isFetched) return;
    const envio = window.setTimeout(() => {
      if (perguntaEnviadaRef.current) return;
      perguntaEnviadaRef.current = true;
      navigate(location.pathname, { replace: true, state: null });
      send(perguntaInicial);
    }, 0);
    return () => window.clearTimeout(envio);
  }, [perguntaInicial, userId, historyQuery.isFetched, navigate, location.pathname, send]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  };

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    e.target.style.height = 'auto';
    e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      setImagePreview({ dataUrl: ev.target?.result as string, name: file.name });
    };
    reader.readAsDataURL(file);
    e.target.value = '';
    setShowAttachMenu(false);
  };

  const stopWave = useCallback(() => {
    if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current);
    waveRafRef.current = undefined;
    micStreamRef.current?.getTracks().forEach(t => t.stop());
    micStreamRef.current = null;
    if (audioCtxRef.current) { audioCtxRef.current.close().catch(() => {}); audioCtxRef.current = null; }
    analyserRef.current = null;
    setWaveLevels(Array(WAVE_BARS).fill(0.08));
  }, []);

  const startWave = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.75;
      source.connect(analyser);
      analyserRef.current = analyser;

      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const bucketSize = Math.max(1, Math.floor(freqData.length / WAVE_BARS));

      const tick = () => {
        analyser.getByteFrequencyData(freqData);
        const bars: number[] = [];
        for (let i = 0; i < WAVE_BARS; i++) {
          let sum = 0;
          const start = i * bucketSize;
          for (let j = 0; j < bucketSize; j++) sum += freqData[start + j] || 0;
          const avg = sum / bucketSize / 255; // 0..1
          bars.push(Math.max(0.08, Math.min(1, avg * 1.6)));
        }
        setWaveLevels(bars);
        waveRafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // Sem permissão de mic para o visualizador — a transcrição por voz ainda funciona.
    }
  }, []);

  useEffect(() => () => stopWave(), [stopWave]);

  const toggleRecording = useCallback(() => {
    if (!hasSpeech) return;
    if (isRecording) {
      recognitionRef.current?.stop();
      setIsRecording(false);
      stopWave();
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = 'pt-BR';
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (event: SpeechRecognitionEvent) => {
      const transcript = event.results[0]?.[0]?.transcript || '';
      if (transcript) {
        setInput(prev => prev ? `${prev} ${transcript}` : transcript);
      }
    };
    rec.onerror = () => { setIsRecording(false); stopWave(); };
    rec.onend = () => { setIsRecording(false); stopWave(); };
    recognitionRef.current = rec;
    rec.start();
    setIsRecording(true);
    void startWave();
  }, [hasSpeech, isRecording, startWave, stopWave]);

  const showWelcome = messages.length === 0 && !chatMutation.isPending;

  return (
    <AppShell current="chat">
      <style>{css}</style>
      <div className="cp" onClick={() => { setShowAttachMenu(false); setShowSessions(false); }}>

        {/* Header */}
        <div className="cp-header">
          <div className="cp-header-left">
            <div className="cp-title-row">
              <div className="cp-title">Chat IA</div>
              <button
                className={`cp-sessions-trigger${showSessions ? ' open' : ''}`}
                onClick={e => { e.stopPropagation(); setShowSessions(v => !v); }}
                title="Conversas"
              >
                <svg width="10" height="6" viewBox="0 0 10 6" fill="none"><path d="M1 1l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </button>

              {showSessions && (
                <div className="cp-sessions-panel" onClick={e => e.stopPropagation()}>
                  <div className="cp-sessions-heading">Conversas</div>
                  {sessionsQuery.isLoading && <div className="cp-sessions-empty">Carregando…</div>}
                  {!sessionsQuery.isLoading && (sessionsQuery.data || []).length === 0 && (
                    <div className="cp-sessions-empty">Suas conversas vão aparecer aqui</div>
                  )}
                  {(sessionsQuery.data || []).map(s => (
                    <button
                      key={s.session_id}
                      className={`cp-session-item${s.session_id === sessionId ? ' active' : ''}`}
                      onClick={() => switchSession(s.session_id)}
                    >
                      <span className="cp-session-title">{s.title}</span>
                      <span className="cp-session-time">{relativeTime(s.last_message_at)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="cp-subtitle">Agente HIVE — Inteligência Financeira</div>
          </div>
          <button className="cp-clear" onClick={clearChat} disabled={historyQuery.isLoading}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
            Nova conversa
          </button>
        </div>

        {/* Welcome or Messages */}
        {showWelcome ? (
          <div className="cp-welcome">
            <div className="cp-welcome-icon">
              <svg width="24" height="27" viewBox="0 0 180 200" fill="none">
                <polygon points="90,10 168,55 168,145 90,190 12,145 12,55" fill="#7A5002"/>
                <polygon points="90,10 12,55 12,145 90,190 105,181 105,19" fill="#D4A820"/>
                <polygon points="100,16 110,22 110,178 100,184" fill="#0A0800"/>
              </svg>
            </div>
            <div className="cp-welcome-title">
              {greetingNow()}, <span>{firstName || 'você'}</span>
            </div>
            <div className="cp-welcome-sub">O que você quer entender sobre o seu dinheiro hoje?</div>
            <div className="cp-cards">
              {SUGGESTION_CARDS.map((c, i) => (
                <button key={i} className="cp-card" onClick={() => send(c.prompt)}>
                  <div className="cp-card-icon">{c.icon}</div>
                  <div className="cp-card-title">{c.title}</div>
                  <div className="cp-card-desc">{c.desc}</div>
                  <div className="cp-card-btn">{c.action}</div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="cp-messages">
            {messages.map((m, i) => (
              <div key={`${m.ts}-${i}`} className={`cp-msg ${m.role}`}>
                {m.role === 'assistant' && <div className="cp-msg-mark"><HiveGlyph size={18} /></div>}
                <div className="cp-bubble">
                  {m.content}
                  {m.image && <img src={m.image} alt="anexo" />}
                </div>
              </div>
            ))}
            {chatMutation.isPending && (
              <div className="cp-msg assistant">
                <div className="cp-msg-mark"><HiveGlyph size={18} /></div>
                <div className="cp-bubble">
                  <div className="cp-typing">
                    <span/><span/><span/>
                  </div>
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}

        {/* Footer */}
        <div className="cp-footer">
          {isRecording && (
            <div className="cp-mic-bar">
              <span className="cp-mic-label">Ouvindo...</span>
              <div className="cp-wave">
                {waveLevels.map((lvl, i) => (
                  <div key={i} className="cp-wave-bar" style={{ height: `${Math.max(3, Math.round(lvl * 30))}px` }} />
                ))}
              </div>
            </div>
          )}
          {imagePreview && (
            <div className="cp-img-preview">
              <img src={imagePreview.dataUrl} alt="preview" className="cp-img-thumb" />
              <span className="cp-img-name">{imagePreview.name}</span>
              <button className="cp-img-remove" onClick={() => setImagePreview(null)}>✕</button>
            </div>
          )}
          <div className="cp-hint">HIVE IA pode cometer erros — verifique informações importantes.</div>
          <div className="cp-input-wrap">
            {showAttachMenu && (
              <div className="cp-attach-menu" onClick={e => e.stopPropagation()}>
                <div className="cp-attach-item" onClick={() => fileInputRef.current?.click()}>
                  <span className="cp-attach-item-icon">🖼</span>
                  Adicionar imagem
                </div>
                <div className="cp-attach-divider" />
                <div className="cp-attach-item" style={{ opacity: 0.4, cursor: 'not-allowed' }}>
                  <span className="cp-attach-item-icon">📎</span>
                  Adicionar arquivo <span style={{ fontSize: '0.65rem', marginLeft: 4 }}>(em breve)</span>
                </div>
              </div>
            )}
            <div className="cp-input-box">
              {/* Attach button */}
              <button
                className="cp-icon-btn"
                title="Anexar"
                onClick={e => { e.stopPropagation(); setShowAttachMenu(v => !v); }}
              >
                <svg width="15" height="15" viewBox="0 0 15 15" fill="none">
                  <path d="M7.5 1v13M1 7.5h13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
                </svg>
              </button>

              <textarea
                ref={textareaRef}
                className="cp-textarea"
                placeholder="Pergunte sobre seus gastos, tarifas, investimentos..."
                value={input}
                onChange={handleInput}
                onKeyDown={handleKeyDown}
                rows={1}
              />

              {/* Mic button */}
              {hasSpeech && (
                <button
                  className={`cp-icon-btn${isRecording ? ' recording' : ''}`}
                  title={isRecording ? 'Parar gravação' : 'Falar'}
                  onClick={toggleRecording}
                >
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                    <rect x="4" y="1" width="6" height="8" rx="3" stroke="currentColor" strokeWidth="1.4"/>
                    <path d="M2 7c0 2.76 2.24 5 5 5s5-2.24 5-5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
                    <line x1="7" y1="12" x2="7" y2="13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
                  </svg>
                </button>
              )}

              {/* Send button */}
              <button
                className="cp-send"
                disabled={(!input.trim() && !imagePreview) || chatMutation.isPending}
                onClick={() => send()}
              >
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                  <path d="M13 1L1 5.5l5 1.5L8.5 13 13 1z" fill="currentColor"/>
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
      </div>
    </AppShell>
  );
};
