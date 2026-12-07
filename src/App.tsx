import { useCallback, useEffect, useRef, useState } from 'react';
import { CORRIDORS, LANGUAGES } from './types/procurement';
import type {
  ActiveDrawer,
  ArchitectGuardrails,
  AuthUser,
  BookingCardData,
  CallerIdentityState,
  CallState,
  ChatMessage,
  CorridorId,
  DealChatCardData,
  DeliveryBooking,
  DeliverySlot,
  DemoSmsPreview,
  HandoffTicket,
  HubTab,
  InlineCardData,
  KhataInvoice,
  LanguageOption,
  MockScenario,
  PaymentOrderRecord,
  SavedSession,
  SessionVars,
  SosPollCardData,
  ToolTraceEntry,
  UserRole,
  VoiceSettings,
} from './types/procurement';
import {
  createSampleSosMessages,
  DEFAULT_GUARDRAILS,
  DEFAULT_SESSION_VARS,
  DEFAULT_VOICE_SETTINGS,
  INITIAL_QUICK_PROMPTS,
  INITIAL_TOOL_TRACES,
  SEEDED_HISTORY_SESSIONS,
} from './lib/initialSession';
import { MicPcmCapture16k, PcmPlayer24k, playWavBase64 } from './lib/audioEngine';
import {
  connectDirectLiveTransport,
  type LiveEventMessage,
  type LiveTransport,
} from './lib/directLiveClient';
import { TopHeader } from './components/TopHeader';
import { VoiceStage } from './components/VoiceStage';
import { ConversationPanel } from './components/ConversationPanel';
import { WorkspaceDrawers } from './components/WorkspaceDrawers';
import { ProcurementHub } from './components/ProcurementHub';
import { AuthModal } from './components/AuthModal';
import type { AuthModalMode } from './components/AuthModal';
import { RazorpayCheckoutModal } from './components/RazorpayCheckoutModal';
import type { PaymentCompletionPayload } from './components/RazorpayCheckoutModal';
import { DemoSmsBanner } from './components/DemoSmsBanner';
import { signOutGoogle } from './lib/googleAuth';

const HISTORY_STORAGE_KEY = 'restromart_ai_history_v1';

function loadSavedHistory(): SavedSession[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return SEEDED_HISTORY_SESSIONS;
    const parsed = JSON.parse(raw) as SavedSession[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : SEEDED_HISTORY_SESSIONS;
  } catch {
    return SEEDED_HISTORY_SESSIONS;
  }
}

function nowTimeStr(): string {
  return new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function nowTraceTime(): string {
  return new Date().toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export default function App() {
  const [view, setView] = useState<'assistant' | 'hub'>('hub');
  const [hubTab, setHubTab] = useState<HubTab>('overview');
  const [activeDrawer, setActiveDrawer] = useState<ActiveDrawer>(null);

  // Session bearer token and user profile kept strictly in memory (never web storage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authModal, setAuthModal] = useState<{
    open: boolean;
    mode: AuthModalMode;
    role?: UserRole;
  }>({ open: true, mode: 'signup' });

  const [paymentModal, setPaymentModal] = useState<{
    open: boolean;
    loading: boolean;
    order: PaymentOrderRecord | null;
    sourceMsgId: string | null;
  }>({ open: false, loading: false, order: null, sourceMsgId: null });
  const [paymentRefreshSeq, setPaymentRefreshSeq] = useState(0);

  const [sessionVars, setSessionVars] = useState<SessionVars>(DEFAULT_SESSION_VARS);
  const [identity, setIdentity] = useState<CallerIdentityState>({
    verified: false,
    buyerId: DEFAULT_SESSION_VARS.buyerId,
    businessName: DEFAULT_SESSION_VARS.businessName,
    phoneLast4Hint: '8842',
    pinHint: '••••',
  });
  const [language, setLanguage] = useState<LanguageOption>(LANGUAGES[0]);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [guardrails, setGuardrails] = useState<ArchitectGuardrails>(DEFAULT_GUARDRAILS);
  const [mockToolsOn, setMockToolsOn] = useState(false);
  const [mockScenario, setMockScenario] = useState<MockScenario>('default');

  const [callState, setCallState] = useState<CallState>('started_sample');
  const [isMuted, setIsMuted] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);

  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    createSampleSosMessages(DEFAULT_SESSION_VARS),
  );
  const [quickPrompts, setQuickPrompts] = useState<string[]>(INITIAL_QUICK_PROMPTS);
  const [composerValue, setComposerValue] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);

  const [liveInputDraft, setLiveInputDraft] = useState('');
  const [liveOutputDraft, setLiveOutputDraft] = useState('');

  const [traces, setTraces] = useState<ToolTraceEntry[]>(INITIAL_TOOL_TRACES);
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(loadSavedHistory);
  const [demoSms, setDemoSms] = useState<DemoSmsPreview | null>(null);

  // Refs for real-time audio / WebSocket / SSE / DOM orb animations
  const sessionIdRef = useRef<string>(
    `sess-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Date.now().toString(36)}`,
  );
  const orbRef = useRef<HTMLDivElement>(null);
  const orbGlowRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveTransportRef = useRef<LiveTransport | null>(null);
  const micRef = useRef<MicPcmCapture16k | null>(null);
  const playerRef = useRef<PcmPlayer24k | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const sseSourcesRef = useRef<Map<string, EventSource>>(new Map());
  const subscribeSosStreamRef = useRef<((msgId: string, pollId: string) => void) | null>(null);
  const liveInputAccRef = useRef('');
  const liveOutputAccRef = useRef('');
  const pendingLiveCardRef = useRef<InlineCardData | undefined>(undefined);
  const sessionVarsRef = useRef(sessionVars);
  const isMutedRef = useRef(isMuted);
  const voiceSettingsRef = useRef(voiceSettings);
  const callStateRef = useRef(callState);
  const speakingMsgIdRef = useRef(speakingMsgId);

  useEffect(() => {
    sessionVarsRef.current = sessionVars;
  }, [sessionVars]);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    voiceSettingsRef.current = voiceSettings;
  }, [voiceSettings]);

  useEffect(() => {
    callStateRef.current = callState;
  }, [callState]);

  useEffect(() => {
    speakingMsgIdRef.current = speakingMsgId;
  }, [speakingMsgId]);

  const refreshIdentity = useCallback(async (buyerIdOverride?: string) => {
    try {
      const qs = new URLSearchParams({
        sessionId: sessionIdRef.current,
        buyerId: buyerIdOverride || sessionVarsRef.current.buyerId,
      });
      const res = await fetch(`/api/identity?${qs.toString()}`);
      if (res.ok) {
        setIdentity((await res.json()) as CallerIdentityState);
      }
    } catch {
      // ignore transient startup failure
    }
  }, []);

  useEffect(() => {
    void refreshIdentity(sessionVars.buyerId);
  }, [sessionVars.buyerId, refreshIdentity]);

  // Sync light/dark theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (voiceSettings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [voiceSettings.theme]);

  // Persist history
  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(savedSessions.slice(0, 20)));
    } catch {
      // ignore storage quota
    }
  }, [savedSessions]);

  // Escape closes open drawers
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeDrawer) {
        setActiveDrawer(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeDrawer]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 3600);
  }, []);

  // Direct DOM compositor transform for 60fps acoustic orb response (no React re-render)
  const updateOrbAmplitude = useCallback((level: number) => {
    const clamped = Math.max(0, Math.min(1, level));
    if (orbRef.current) {
      const scale = 1 + clamped * 0.085;
      orbRef.current.style.transform = `scale(${scale.toFixed(4)})`;
    }
    if (orbGlowRef.current) {
      orbGlowRef.current.style.opacity = (clamped * 0.72).toFixed(3);
    }
  }, []);

  const resetOrbTransform = useCallback(() => {
    if (orbRef.current) orbRef.current.style.transform = '';
    if (orbGlowRef.current) orbGlowRef.current.style.opacity = '0';
  }, []);

  const refreshAudioDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setAudioDevices(devices.filter((d) => d.kind === 'audioinput'));
    } catch {
      // ignore permission constraints
    }
  }, []);

  const stopTtsAudio = useCallback(() => {
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
    }
    setSpeakingMsgId(null);
  }, []);

  // Immediate barge-in interruption (manual button or local RMS VAD speech-start)
  const handleBargeInInterrupt = useCallback(() => {
    const hadLiveAudio = callStateRef.current === 'live_speaking';
    const hadTts = Boolean(ttsAudioRef.current || speakingMsgIdRef.current);
    if (!hadLiveAudio && !hadTts) return;

    if (playerRef.current) {
      playerRef.current.interrupt();
    }
    stopTtsAudio();
    resetOrbTransform();

    if (hadLiveAudio) {
      setCallState('live_listening');
    }

    if (liveTransportRef.current) {
      liveTransportRef.current.sendBargeIn();
    } else {
      void fetch('/api/metrics/barge-in', { method: 'POST' }).catch(() => undefined);
    }
    showToast('Interrupted (barge-in) — listening');
  }, [stopTtsAudio, resetOrbTransform, showToast]);

  const speakMessage = useCallback(
    async (msgId: string, text: string) => {
      if (speakingMsgId === msgId) {
        stopTtsAudio();
        return;
      }
      stopTtsAudio();
      setSpeakingMsgId(msgId);
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            voiceName: voiceSettings.voiceName,
            languageLabel: language.label,
          }),
        });
        const data = (await res.json()) as { audioBase64?: string; error?: string };
        if (!res.ok || !data.audioBase64) {
          throw new Error(data.error || 'Could not generate TTS audio.');
        }
        const audio = await playWavBase64(
          data.audioBase64,
          () => updateOrbAmplitude(0.45),
          () => {
            setSpeakingMsgId(null);
            resetOrbTransform();
            ttsAudioRef.current = null;
          },
        );
        ttsAudioRef.current = audio;
      } catch (err) {
        setSpeakingMsgId(null);
        resetOrbTransform();
        showToast(err instanceof Error ? err.message : 'Unable to play voice audio.');
      }
    },
    [
      speakingMsgId,
      stopTtsAudio,
      voiceSettings.voiceName,
      language.label,
      updateOrbAmplitude,
      resetOrbTransform,
      showToast,
    ],
  );

  // Stop active Gemini Live session cleanly
  const stopLiveCall = useCallback(
    (nextState: CallState = 'paused') => {
      if (micRef.current) {
        micRef.current.stop();
        micRef.current = null;
      }
      if (playerRef.current) {
        playerRef.current.dispose();
        playerRef.current = null;
      }
      if (liveTransportRef.current) {
        try {
          liveTransportRef.current.close();
        } catch {
          // ignore
        }
        liveTransportRef.current = null;
      }
      liveInputAccRef.current = '';
      liveOutputAccRef.current = '';
      pendingLiveCardRef.current = undefined;
      setLiveInputDraft('');
      setLiveOutputDraft('');
      resetOrbTransform();
      setCallState(nextState);
    },
    [resetOrbTransform],
  );

  // Clean up on unmount
  useEffect(() => {
    const sources = sseSourcesRef.current;
    return () => {
      stopLiveCall('paused');
      stopTtsAudio();
      sources.forEach((es) => es.close());
      sources.clear();
    };
  }, [stopLiveCall, stopTtsAudio]);

  // Start real bidirectional Gemini Live API voice call (WebSocket locally, ephemeral-token direct on serverless/Vercel)
  const startLiveCall = useCallback(async () => {
    stopTtsAudio();
    setCallState('connecting');

    const player = new PcmPlayer24k({
      onLevel: (lvl) => {
        if (lvl > 0.02) updateOrbAmplitude(lvl);
      },
      onPlayingChange: (playing) => {
        setCallState((prev) => {
          if (prev === 'paused' || prev === 'error') return prev;
          return playing ? 'live_speaking' : 'live_listening';
        });
        if (!playing) resetOrbTransform();
      },
    });
    playerRef.current = player;

    const flushUserTranscript = () => {
      const text = liveInputAccRef.current.trim();
      if (!text) return;
      liveInputAccRef.current = '';
      setLiveInputDraft('');
      const vars = sessionVarsRef.current;
      setMessages((prev) => [
        ...prev,
        {
          id: `u-live-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          role: 'user',
          source: 'voice',
          metaLabel: `${vars.businessName} • ${vars.buyerId}`,
          timestamp: nowTimeStr(),
          text: `"${text}"`,
        },
      ]);
    };

    const flushAssistantTranscript = () => {
      const text = liveOutputAccRef.current.trim();
      const card = pendingLiveCardRef.current;
      if (!text && !card) return;
      liveOutputAccRef.current = '';
      pendingLiveCardRef.current = undefined;
      setLiveOutputDraft('');
      const msgId = `a-live-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      setMessages((prev) => [
        ...prev,
        {
          id: msgId,
          role: 'assistant',
          source: 'voice',
          timestamp: nowTimeStr(),
          text: text || 'Updated procurement details below.',
          card,
        },
      ]);
      if (card?.kind === 'sos' && card.status === 'live') {
        subscribeSosStreamRef.current?.(msgId, card.pollId);
      }
    };

    const handleLiveEvent = async (msg: LiveEventMessage) => {
      if (msg.type === 'ready') {
        try {
          const mic = new MicPcmCapture16k();
          await mic.start({
            deviceId: voiceSettings.inputDeviceId || undefined,
            noiseSuppression: voiceSettings.noiseSuppression,
            echoCancellation: voiceSettings.echoCancellation,
            onChunk: (base64Pcm) => {
              liveTransportRef.current?.sendAudio(base64Pcm);
            },
            onLevel: (lvl) => {
              if (!isMutedRef.current) {
                updateOrbAmplitude(lvl);
              }
            },
            onSpeechStart: () => {
              if (
                voiceSettingsRef.current.bargeInEnabled &&
                !isMutedRef.current &&
                (callStateRef.current === 'live_speaking' || Boolean(speakingMsgIdRef.current))
              ) {
                handleBargeInInterrupt();
              }
            },
          });
          mic.setMuted(isMutedRef.current);
          micRef.current = mic;
          setCallState('live_listening');
          void refreshAudioDevices();
          showToast(`Live voice connected (${language.shortLabel} • ${voiceSettings.voiceName})`);
        } catch {
          showToast('Microphone unavailable — connected in voice-reply mode. Type in chat below.');
          setCallState('live_listening');
        }
        return;
      }

      if (msg.type === 'audio' && msg.audio) {
        player.enqueue(msg.audio);
        return;
      }

      if (msg.type === 'input_transcript' && msg.text) {
        liveInputAccRef.current += msg.text;
        setLiveInputDraft(liveInputAccRef.current.trim());
        return;
      }

      if (msg.type === 'output_transcript' && msg.text) {
        flushUserTranscript();
        liveOutputAccRef.current += msg.text;
        setLiveOutputDraft(liveOutputAccRef.current.trim());
        return;
      }

      if (msg.type === 'tool_trace' && msg.trace) {
        setTraces((prev) => [msg.trace!, ...prev]);
        if (msg.card) {
          pendingLiveCardRef.current = msg.card;
          if (msg.card.kind === 'payment_otp') {
            if (msg.card.demoSmsPreview) {
              setDemoSms(msg.card.demoSmsPreview);
            }
            if (msg.card.step === 'paid') {
              setDemoSms(null);
              setPaymentRefreshSeq((n) => n + 1);
              showToast(
                `OTP verified · Paid ₹${msg.card.amountInr.toLocaleString('en-IN')} (${msg.card.utrRef || msg.card.razorpayPaymentId || 'Razorpay'})`,
              );
            }
          }
        }
        if (msg.suggestedPrompts?.length) {
          setQuickPrompts(msg.suggestedPrompts);
        }
        if (msg.trace.toolName === 'verify_caller_identity') {
          void refreshIdentity();
        }
        return;
      }

      if (msg.type === 'interrupted') {
        player.interrupt();
        resetOrbTransform();
        flushAssistantTranscript();
        return;
      }

      if (msg.type === 'turn_complete') {
        flushUserTranscript();
        flushAssistantTranscript();
        return;
      }

      if (msg.type === 'interaction_status') {
        if (msg.status === 'in_progress') {
          setCallState('thinking');
        } else if (msg.status === 'idle') {
          flushUserTranscript();
          flushAssistantTranscript();
          setCallState('live_listening');
        }
        return;
      }

      if (msg.type === 'error') {
        showToast(msg.message || 'Live voice session encountered an error.');
        stopLiveCall('error');
        return;
      }

      if (msg.type === 'closed') {
        flushUserTranscript();
        flushAssistantTranscript();
        stopLiveCall('paused');
      }
    };

    const startDirectSession = async () => {
      try {
        const transport = await connectDirectLiveTransport({
          sessionId: sessionIdRef.current,
          voiceName: voiceSettings.voiceName,
          languageLabel: language.label,
          liveThinking: voiceSettings.liveThinking,
          sessionVars,
          guardrails,
          mockToolsOn,
          mockScenario,
          onEvent: (ev) => {
            void handleLiveEvent(ev);
          },
        });
        liveTransportRef.current = transport;
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not start live voice session.');
        stopLiveCall('error');
      }
    };

    const configuredWs = (import.meta.env.VITE_LIVE_WS_URL as string | undefined)?.trim();
    const isLocalHost =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

    if (!configuredWs && !isLocalHost) {
      await startDirectSession();
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    let liveWsUrl = `${protocol}//${window.location.host}/api/live`;
    if (configuredWs) {
      try {
        const parsed = new URL(configuredWs);
        if (parsed.protocol === 'wss:' || parsed.protocol === 'ws:') {
          liveWsUrl = parsed.toString();
        }
      } catch {
        // Fall back to same-origin /api/live if invalid URL
      }
    }

    const ws = new WebSocket(liveWsUrl);
    let wsReady = false;
    let fellBack = false;

    const wsTransport: LiveTransport = {
      sendAudio: (base64Pcm) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'audio', audio: base64Pcm }));
        }
      },
      sendText: (text) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'text', text }));
        }
      },
      sendBargeIn: () => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'barge_in' }));
        }
      },
      sendContextUpdate: (patch) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'context_update', ...patch }));
        }
      },
      close: () => {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'stop' }));
          }
          ws.close();
        } catch {
          // ignore
        }
      },
    };
    liveTransportRef.current = wsTransport;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'start',
          sessionId: sessionIdRef.current,
          voiceName: voiceSettings.voiceName,
          languageLabel: language.label,
          liveThinking: voiceSettings.liveThinking,
          sessionVars,
          guardrails,
          mockToolsOn,
          mockScenario,
        }),
      );
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as LiveEventMessage;
        if (msg.type === 'ready') {
          wsReady = true;
        }
        void handleLiveEvent(msg);
      } catch {
        // ignore malformed frames
      }
    };

    ws.onerror = () => {
      if (!wsReady && !fellBack) {
        fellBack = true;
        liveTransportRef.current = null;
        void startDirectSession();
      } else if (!fellBack) {
        showToast('Could not connect to live voice socket. You can continue via text chat.');
        stopLiveCall('error');
      }
    };
  }, [
    stopTtsAudio,
    updateOrbAmplitude,
    resetOrbTransform,
    voiceSettings,
    language,
    sessionVars,
    guardrails,
    mockToolsOn,
    mockScenario,
    refreshAudioDevices,
    refreshIdentity,
    handleBargeInInterrupt,
    showToast,
    stopLiveCall,
  ]);

  const handleToggleCall = () => {
    const isLive =
      callState === 'live_listening' ||
      callState === 'live_speaking' ||
      callState === 'connecting' ||
      callState === 'thinking';
    if (isLive) {
      stopLiveCall('paused');
      showToast('Live voice call paused');
    } else {
      void startLiveCall();
    }
  };

  const handleToggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      micRef.current?.setMuted(next);
      showToast(next ? 'Microphone muted' : 'Microphone unmuted');
      return next;
    });
  };

  // Push mid-session context updates when a Gemini Live call is active
  const pushLiveContextUpdate = useCallback(
    (patch: {
      languageLabel?: string;
      sessionVars?: SessionVars;
      guardrails?: ArchitectGuardrails;
      mockToolsOn?: boolean;
      mockScenario?: MockScenario;
    }) => {
      liveTransportRef.current?.sendContextUpdate({
        languageLabel: patch.languageLabel ?? language.label,
        sessionVars: patch.sessionVars ?? sessionVars,
        guardrails: patch.guardrails ?? guardrails,
        mockToolsOn: patch.mockToolsOn ?? mockToolsOn,
        mockScenario: patch.mockScenario ?? mockScenario,
      });
    },
    [language.label, sessionVars, guardrails, mockToolsOn, mockScenario],
  );

  const handleSelectLanguage = (opt: LanguageOption) => {
    setLanguage(opt);
    pushLiveContextUpdate({ languageLabel: opt.label });
    showToast(`Voice & captions switched to ${opt.label}`);
  };

  const handleSelectCorridor = (corridorId: CorridorId) => {
    const cfg = CORRIDORS.find((c) => c.id === corridorId) || CORRIDORS[0];
    const nextVars: SessionVars = {
      ...sessionVars,
      corridor: cfg.id,
      locality: cfg.defaultLocality,
      role: cfg.defaultRole,
      radiusKm: cfg.radiusLabel.replace(/\s+/g, '').replace('–', '-'),
    };
    setSessionVars(nextVars);
    pushLiveContextUpdate({ sessionVars: nextVars });
    showToast(`Active Corridor: ${cfg.fullName} (${cfg.defaultRole === 'BUYER' ? 'Buyer' : 'Supplier'} Mode)`);
  };

  const handleToggleMockTools = () => {
    setMockToolsOn((prev) => {
      const next = !prev;
      pushLiveContextUpdate({ mockToolsOn: next });
      showToast(next ? `Mock tools enabled (${mockScenario.replace('_', ' ')})` : 'Mock tools disabled — using live sandbox');
      return next;
    });
  };

  // Subscribe to SSE live vendor bids for a broadcasted SOS poll
  const subscribeSosStream = useCallback(
    (msgId: string, pollId: string) => {
      const existing = sseSourcesRef.current.get(pollId);
      if (existing) existing.close();

      const es = new EventSource(`/api/sos/${encodeURIComponent(pollId)}/stream`);
      sseSourcesRef.current.set(pollId, es);

      es.onmessage = (ev) => {
        try {
          const payload = JSON.parse(ev.data) as {
            type: string;
            poll?: SosPollCardData;
            bid?: { vendorName: string; pricePerUnit: number };
          };
          if (payload.poll) {
            setMessages((prev) =>
              prev.map((m) => (m.id === msgId ? { ...m, card: payload.poll } : m)),
            );
          }
          if (payload.type === 'bid' && payload.bid) {
            showToast(`New SSE bid: ${payload.bid.vendorName} @ ₹${payload.bid.pricePerUnit.toFixed(2)}`);
          }
          if (payload.type === 'accepted') {
            es.close();
            sseSourcesRef.current.delete(pollId);
          }
        } catch {
          // ignore
        }
      };

      es.onerror = () => {
        es.close();
        sseSourcesRef.current.delete(pollId);
      };
    },
    [showToast],
  );

  useEffect(() => {
    subscribeSosStreamRef.current = subscribeSosStream;
  }, [subscribeSosStream]);

  // Send text chat message (real server-side Gemini function calling)
  const handleSubmitMessage = useCallback(
    async (
      rawText: string,
      opts?: { mockScenarioOverride?: MockScenario; mockToolsOverride?: boolean },
    ) => {
      const text = rawText.trim();
      if (!text || isSending) return;

      const effectiveMockOn =
        opts?.mockToolsOverride !== undefined ? opts.mockToolsOverride : mockToolsOn;
      const effectiveScenario = opts?.mockScenarioOverride ?? mockScenario;

      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        source: 'text',
        metaLabel:
          messages.length === 0
            ? `${sessionVars.businessName} • ${sessionVars.buyerId}`
            : undefined,
        timestamp: nowTimeStr(),
        text,
      };

      const nextHistory = [...messages, userMsg];
      setMessages(nextHistory);
      setComposerValue('');

      setIsSending(true);
      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sessionIdRef.current,
            messages: nextHistory.map((m) => ({ role: m.role, text: m.text })),
            sessionVars,
            languageLabel: language.label,
            guardrails,
            mockToolsOn: effectiveMockOn,
            mockScenario: effectiveScenario,
          }),
        });

        const data = (await res.json()) as {
          reply?: string;
          card?: InlineCardData;
          traces?: ToolTraceEntry[];
          suggestedPrompts?: string[];
          latencyMs?: number;
          verifiedReceiptId?: string;
          identity?: CallerIdentityState;
          error?: string;
        };

        if (!res.ok || data.error) {
          throw new Error(data.error || `Request failed (${res.status})`);
        }

        if (data.identity) {
          setIdentity(data.identity);
        }

        const assistantId = `a-${Date.now()}`;
        const replyText = data.reply || 'Done.';
        const assistantMsg: ChatMessage = {
          id: assistantId,
          role: 'assistant',
          source: 'text',
          timestamp: nowTimeStr(),
          text: replyText,
          card: data.card,
          latencyMs: data.latencyMs,
          verifiedReceiptId: data.verifiedReceiptId,
        };

        setMessages((prev) => [...prev, assistantMsg]);

        if (data.traces && data.traces.length > 0) {
          setTraces((prev) => [...data.traces!.reverse(), ...prev]);
        }
        if (data.suggestedPrompts && data.suggestedPrompts.length > 0) {
          setQuickPrompts(data.suggestedPrompts);
        }

        // If Architect gate was OFF and an SOS poll broadcasted immediately, open SSE stream
        if (data.card?.kind === 'sos' && data.card.status === 'live') {
          subscribeSosStream(assistantId, data.card.pollId);
        }

        // If chat tool dispatched a sandbox DEMO SMS OTP or completed an OTP payment
        if (data.card?.kind === 'payment_otp') {
          if (data.card.demoSmsPreview) {
            setDemoSms(data.card.demoSmsPreview);
          }
          if (data.card.step === 'paid') {
            setDemoSms(null);
            setPaymentRefreshSeq((n) => n + 1);
            showToast(
              `OTP verified · Paid ₹${data.card.amountInr.toLocaleString('en-IN')} (${data.card.utrRef || data.card.razorpayPaymentId || 'Razorpay'})`,
            );
          }
        }

        if (voiceSettings.autoSpeakReplies) {
          void speakMessage(assistantId, replyText);
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Unexpected Gemini API error.';
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            timestamp: nowTimeStr(),
            text: errMsg,
            isError: true,
          },
        ]);
        showToast(errMsg);
      } finally {
        setIsSending(false);
      }
    },
    [
      isSending,
      messages,
      sessionVars,
      language.label,
      guardrails,
      mockToolsOn,
      mockScenario,
      subscribeSosStream,
      voiceSettings.autoSpeakReplies,
      speakMessage,
      showToast,
    ],
  );

  // Save current conversation to history and reset to clean empty state
  const handleResetConversation = () => {
    stopTtsAudio();
    if (messages.length > 0) {
      const firstUser = messages.find((m) => m.role === 'user');
      const rawTitle = (firstUser?.text || 'Procurement session').replace(/^"|"$/g, '');
      const title = rawTitle.length > 48 ? `${rawTitle.slice(0, 48)}…` : rawTitle;
      const entry: SavedSession = {
        id: `sess-${Date.now()}`,
        title,
        updatedAt: `Today, ${nowTimeStr()}`,
        language: language.label,
        corridor: sessionVars.corridor,
        messageCount: messages.length,
        messages,
        quickPrompts,
      };
      setSavedSessions((prev) => [entry, ...prev.filter((s) => s.title !== title)].slice(0, 20));
    }
    setMessages([]);
    setQuickPrompts(INITIAL_QUICK_PROMPTS);
    if (callState === 'started_sample') {
      setCallState('ready');
    }
    showToast('Saved transcript to History • Ready for new conversation');
  };

  const handleLoadSampleSos = () => {
    setMessages(createSampleSosMessages(sessionVars));
    setQuickPrompts(INITIAL_QUICK_PROMPTS);
    if (callState === 'ready' || callState === 'paused') {
      setCallState('started_sample');
    }
  };

  // Inline card action handlers
  const handleUpdateCard = (msgId: string, updated: InlineCardData) => {
    setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, card: updated } : m)));
  };

  const handleBroadcastSos = async (msgId: string, poll: SosPollCardData) => {
    const started = Date.now();
    const res = await fetch('/api/sos/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pollId: poll.pollId,
        item: poll.item,
        quantity: poll.quantity,
        unit: poll.unit,
        targetPrice: poll.targetPrice,
        locality: poll.locality,
        radiusLabel: poll.radiusLabel,
        ttlMinutes: poll.ttlMinutes,
        mockToolsOn,
        mockScenario,
      }),
    });
    const data = (await res.json()) as { poll?: SosPollCardData; error?: string };
    if (!res.ok || !data.poll) {
      showToast(data.error || 'Failed to broadcast SOS poll.');
      return;
    }

    handleUpdateCard(msgId, data.poll);
    subscribeSosStream(msgId, data.poll.pollId);
    setTraces((prev) => [
      {
        id: `tr-act-${Date.now()}`,
        timestamp: nowTraceTime(),
        source: 'action',
        toolName: 'broadcast_sos_poll',
        args: {
          pollId: data.poll!.pollId,
          item: data.poll!.item,
          quantity: data.poll!.quantity,
          targetPrice: data.poll!.targetPrice,
          locality: data.poll!.locality,
        },
        result: {
          status: 'live',
          matchedVendors: data.poll!.matchedVendors,
          sseStream: `/api/sos/${data.poll!.pollId}/stream`,
        },
        durationMs: Math.max(8, Date.now() - started),
        mocked: mockToolsOn,
        status: 'ok',
      },
      ...prev,
    ]);
    showToast(`SOS Poll ${data.poll.pollId} live — streaming vendor bids`);
  };

  const handleAcceptSosBid = async (msgId: string, pollId: string, bidId: string) => {
    const res = await fetch(`/api/sos/${encodeURIComponent(pollId)}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bidId, buyerId: sessionVars.buyerId }),
    });
    const data = (await res.json()) as {
      poll?: SosPollCardData;
      order?: { orderId: string; pin: string; vendorName: string };
      error?: string;
    };
    if (!res.ok || !data.poll) {
      showToast(data.error || 'Could not accept bid.');
      return;
    }
    handleUpdateCard(msgId, data.poll);
    setQuickPrompts(['Verify handover PIN', 'Khata balance']);
    if (data.order) {
      showToast(`Locked ${data.order.orderId} with ${data.order.vendorName} • PIN ${data.order.pin}`);
    }
  };

  const setPayQueryParam = useCallback((orderId: string | null) => {
    try {
      const url = new URL(window.location.href);
      if (orderId) {
        url.searchParams.set('pay', orderId);
      } else {
        url.searchParams.delete('pay');
      }
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // Ignore history API restrictions inside sandboxed iframes
    }
  }, []);

  const handleOpenRazorpay = useCallback(
    async (opts?: {
      orderId?: string;
      invoiceId?: string;
      amountInr?: number;
      vendorName?: string;
      vendorUpi?: string;
      description?: string;
      msgId?: string | null;
      copyOnly?: boolean;
      forceDemo?: boolean;
    }): Promise<PaymentOrderRecord | null> => {
      const openModal = !opts?.copyOnly;
      if (openModal) {
        setPaymentModal({
          open: true,
          loading: true,
          order: null,
          sourceMsgId: opts?.msgId ?? null,
        });
      }
      try {
        let res: Response;
        if (opts?.orderId) {
          res = await fetch(`/api/payments/razorpay/order/${encodeURIComponent(opts.orderId)}`);
        } else {
          res = await fetch('/api/payments/razorpay/order', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              buyerId: sessionVarsRef.current.buyerId,
              invoiceId: opts?.invoiceId,
              amountInr: opts?.amountInr,
              vendorName: opts?.vendorName,
              vendorUpi: opts?.vendorUpi,
              description: opts?.description,
              customerName: authUser?.businessName || sessionVarsRef.current.businessName,
              customerEmail: authUser?.email || 'accounts@hotelroyalpalace.in',
              customerPhone: authUser?.phone || '+919820458842',
              forceDemo: opts?.forceDemo === true,
            }),
          });
        }
        const data = (await res.json().catch(() => null)) as {
          order?: PaymentOrderRecord;
          error?: string;
        } | null;
        if (!res.ok || !data?.order) {
          if (openModal) {
            setPaymentModal({ open: false, loading: false, order: null, sourceMsgId: null });
          }
          showToast(data?.error || 'Could not create Razorpay payment order.');
          return null;
        }
        if (openModal) {
          setPaymentModal({
            open: true,
            loading: false,
            order: data.order,
            sourceMsgId: opts?.msgId ?? null,
          });
          setPayQueryParam(data.order.orderId);
        }
        setPaymentRefreshSeq((n) => n + 1);
        return data.order;
      } catch {
        if (openModal) {
          setPaymentModal({ open: false, loading: false, order: null, sourceMsgId: null });
        }
        showToast('Network error starting Razorpay checkout.');
        return null;
      }
    },
    [authUser, setPayQueryParam, showToast],
  );

  const handlePaymentCaptured = useCallback(
    (payload: PaymentCompletionPayload) => {
      const { order, invoice, invoices, totalOutstandingInr } = payload;
      const msgId = paymentModal.sourceMsgId;

      if (msgId && invoices) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId && m.card?.kind === 'khata'
              ? {
                  ...m,
                  card: {
                    ...m.card,
                    totalOutstandingInr: totalOutstandingInr ?? 0,
                    pendingSettlementInvoiceId: undefined,
                    invoices,
                  },
                }
              : m,
          ),
        );
      }

      setTraces((prev) => [
        {
          id: `tr-rzp-${Date.now()}`,
          timestamp: nowTraceTime(),
          source: 'action',
          toolName: order.mode === 'demo' ? 'razorpay_demo_payment' : 'razorpay_verify_payment',
          args: {
            orderId: order.orderId,
            ...(order.invoiceId ? { invoiceId: order.invoiceId } : {}),
            method: order.method || 'upi',
          },
          result: {
            status: 'paid',
            signatureVerified: order.signatureVerified,
            razorpayPaymentId: order.razorpayPaymentId,
            amountInr: order.amountInr,
            utrRef: invoice?.utrRef || order.utrRef,
          },
          durationMs: 145,
          mocked: order.mode === 'demo',
          status: 'ok',
        },
        ...prev,
      ]);

      setDemoSms(null);
      setPaymentRefreshSeq((n) => n + 1);
      showToast(
        `Paid ₹${order.amountInr.toLocaleString('en-IN')} via Razorpay${order.mode === 'demo' ? ' (Demo)' : ''} · ${order.utrRef || order.razorpayPaymentId}`,
      );
    },
    [paymentModal.sourceMsgId, showToast],
  );

  // Auto-open Razorpay Checkout when visiting a shareable payment URL (/?pay=demo or /?pay=order_...)
  const payDeepLinkHandledRef = useRef(false);
  useEffect(() => {
    if (payDeepLinkHandledRef.current) return;
    const payParam = new URLSearchParams(window.location.search).get('pay')?.trim();
    if (!payParam) return;
    payDeepLinkHandledRef.current = true;
    if (payParam === 'demo') {
      void handleOpenRazorpay({
        amountInr: 4850,
        vendorName: 'Shree Ganesh Mandi',
        vendorUpi: 'ganeshmandi@okhdfcbank',
        description: 'Demo Wholesale Order · Fresh Produce & Malai Paneer (RestroMart AI)',
      });
    } else if (/^order_[A-Za-z0-9]{6,40}$/.test(payParam)) {
      void handleOpenRazorpay({ orderId: payParam });
    }
  }, [handleOpenRazorpay]);

  const handleSettleKhata = async (msgId: string | null, invoiceId: string) => {
    await handleOpenRazorpay({ invoiceId, msgId });
  };

  const handleVerifyPin = async (orderId: string, pin: string) => {
    const res = await fetch('/api/orders/verify-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, pin, buyerId: sessionVars.buyerId }),
    });
    const data = (await res.json()) as {
      verified: boolean;
      reason?: string;
      order?: { verifiedAt?: string };
    };
    if (data.verified) {
      showToast(`Handover PIN verified for ${orderId}`);
    }
    return {
      verified: data.verified,
      reason: data.reason,
      verifiedAt: data.order?.verifiedAt,
    };
  };

  const handleConfirmDealChat = async (msgId: string, deal: DealChatCardData) => {
    const res = await fetch('/api/deals/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(deal),
    });
    const data = (await res.json()) as { deal?: DealChatCardData; error?: string };
    if (!res.ok || !data.deal) {
      showToast(data.error || 'Could not open deal chat.');
      return;
    }
    handleUpdateCard(msgId, data.deal);
    showToast(`1-on-1 Deal Chat opened with ${data.deal.vendorName}`);
  };

  const handleVerifyIdentity = useCallback(
    async (code: string) => {
      const res = await fetch('/api/identity/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          buyerId: sessionVarsRef.current.buyerId,
          code,
        }),
      });
      const data = (await res.json()) as {
        verified: boolean;
        message?: string;
        state?: CallerIdentityState;
      };
      if (data.state) {
        setIdentity(data.state);
      } else {
        await refreshIdentity();
      }
      if (data.verified) {
        pushLiveContextUpdate({});
        showToast('Caller identity verified for this session');
      }
      return {
        verified: Boolean(data.verified),
        message: data.message || (data.verified ? 'Caller identity verified.' : 'Invalid PIN or mobile last-4.'),
        verifiedAt: data.state?.verifiedAt,
      };
    },
    [refreshIdentity, pushLiveContextUpdate, showToast],
  );

  const handleResetIdentity = useCallback(async () => {
    const res = await fetch('/api/identity/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: sessionIdRef.current,
        buyerId: sessionVarsRef.current.buyerId,
      }),
    });
    if (res.ok) {
      setIdentity((await res.json()) as CallerIdentityState);
      pushLiveContextUpdate({});
      showToast('Caller identity locked — PIN required for record mutations');
    }
  }, [pushLiveContextUpdate, showToast]);

  const handleBookSlotDirect = useCallback(
    async (params: {
      item: string;
      quantity: number;
      unit: string;
      slotId: string;
      locality: string;
    }): Promise<BookingCardData | null> => {
      const res = await fetch('/api/bookings/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          buyerId: sessionVarsRef.current.buyerId,
          requireIdentity: guardrails.requireIdentityForMutations,
          ...params,
        }),
      });
      const data = (await res.json()) as {
        confirmed?: boolean;
        booking?: DeliveryBooking;
        alternatives?: DeliverySlot[];
        message?: string;
      };
      if (!res.ok || !data.confirmed || !data.booking) {
        showToast(data.message || 'Slot unavailable — pick another window.');
        if (data.alternatives) {
          return {
            kind: 'booking',
            mode: 'slot_conflict',
            item: params.item,
            quantity: params.quantity,
            unit: params.unit,
            locality: params.locality,
            availableSlots: data.alternatives,
            message: data.message,
          };
        }
        return null;
      }
      showToast(`Confirmed ${data.booking.bookingId} · Receipt ${data.booking.receiptId}`);
      return {
        kind: 'booking',
        mode: 'confirmed',
        booking: data.booking,
        locality: data.booking.locality,
      };
    },
    [guardrails.requireIdentityForMutations, showToast],
  );

  const handleConfirmCancelBooking = useCallback(
    async (bookingId: string): Promise<BookingCardData | null> => {
      const res = await fetch('/api/bookings/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          buyerId: sessionVarsRef.current.buyerId,
          requireIdentity: guardrails.requireIdentityForMutations,
          bookingId,
          reason: 'Confirmed cancellation via inline safety gate',
        }),
      });
      const data = (await res.json()) as {
        confirmed?: boolean;
        booking?: DeliveryBooking;
        message?: string;
      };
      if (!res.ok || !data.confirmed || !data.booking) {
        showToast(data.message || 'Could not cancel booking.');
        return null;
      }
      showToast(`Cancelled ${data.booking.bookingId} · Receipt ${data.booking.receiptId}`);
      return {
        kind: 'booking',
        mode: 'cancelled',
        booking: data.booking,
        locality: data.booking.locality,
      };
    },
    [guardrails.requireIdentityForMutations, showToast],
  );

  const handleEscalateHuman = useCallback(
    async (reason: string, summary: string) => {
      const res = await fetch('/api/handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          buyerId: sessionVarsRef.current.buyerId,
          businessName: sessionVarsRef.current.businessName,
          reason,
          summary,
          urgency: 'high',
          simulateTransferFailure: mockToolsOn && mockScenario === 'transfer_failed',
        }),
      });
      const data = (await res.json()) as { ticket?: HandoffTicket };
      if (!res.ok || !data.ticket) {
        showToast('Could not create human handoff ticket.');
        return;
      }
      const tk = data.ticket;
      setMessages((prev) => [
        ...prev,
        {
          id: `a-handoff-${Date.now()}`,
          role: 'assistant',
          timestamp: nowTimeStr(),
          text:
            tk.status === 'transferred'
              ? `Connected you to ${tk.agentName || tk.queue} with your concise call summary (ticket ${tk.ticketId}).`
              : `Live desk is temporarily busy, so I scheduled a priority callback ticket (${tk.ticketId}, SLA ${tk.callbackSlaMins ?? 10} mins) with your summary attached.`,
          card: { kind: 'handoff', ticket: tk },
          verifiedReceiptId: tk.ticketId,
        },
      ]);
      showToast(
        tk.status === 'transferred'
          ? `Transferred to ${tk.agentName || tk.queue} (${tk.ticketId})`
          : `Callback scheduled (${tk.ticketId})`,
      );
    },
    [mockToolsOn, mockScenario, showToast],
  );

  const handleOpenHubTab = useCallback((tab: HubTab) => {
    setHubTab(tab);
    setView('hub');
    setActiveDrawer(null);
  }, []);

  const handleRunScenarioInAssistant = useCallback(
    (prompt: string, scenario?: MockScenario) => {
      const enableMock = Boolean(scenario && scenario !== 'default');
      if (scenario) {
        setMockScenario(scenario);
        setMockToolsOn(enableMock);
        pushLiveContextUpdate({ mockScenario: scenario, mockToolsOn: enableMock });
      }
      setView('assistant');
      void handleSubmitMessage(prompt, {
        mockScenarioOverride: scenario ?? mockScenario,
        mockToolsOverride: scenario ? enableMock : mockToolsOn,
      });
    },
    [handleSubmitMessage, mockScenario, mockToolsOn, pushLiveContextUpdate],
  );

  const handleOpenAuth = useCallback(
    (mode: AuthModalMode, role?: UserRole) => {
      setActiveDrawer(null);
      setAuthModal({ open: true, mode, role });
    },
    [],
  );

  const handleOpenVendors = useCallback(() => {
    setActiveDrawer(null);
    setHubTab('vendors');
    setView('hub');
  }, []);

  const syncSessionVarsFromUser = useCallback(
    (user: AuthUser) => {
      const next: SessionVars = {
        ...sessionVarsRef.current,
        role: user.role,
        businessName: user.businessName,
        buyerId: user.accountCode,
        phone: user.phone || sessionVarsRef.current.phone,
        locality: user.locality,
        corridor: user.corridor,
      };
      setSessionVars(next);
      pushLiveContextUpdate({ sessionVars: next });
      void refreshIdentity(next.buyerId);
    },
    [pushLiveContextUpdate, refreshIdentity],
  );

  const handleAuthSuccess = useCallback(
    (token: string, user: AuthUser, notice: string) => {
      setAuthToken(token);
      setAuthUser(user);
      setAuthModal((prev) => ({ ...prev, open: false }));
      syncSessionVarsFromUser(user);
      showToast(notice);
    },
    [showToast, syncSessionVarsFromUser],
  );

  const handleUserUpdated = useCallback(
    (user: AuthUser, notice?: string) => {
      setAuthUser(user);
      syncSessionVarsFromUser(user);
      if (notice) showToast(notice);
    },
    [showToast, syncSessionVarsFromUser],
  );

  const handleLogout = useCallback(async () => {
    const token = authToken;
    if (token) {
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Clear in-memory session even if network request fails
      }
    }
    stopLiveCall('paused');
    stopTtsAudio();
    await signOutGoogle();
    setAuthToken(null);
    setAuthUser(null);
    setAuthModal({ open: true, mode: 'signin' });
    setSessionVars(DEFAULT_SESSION_VARS);
    pushLiveContextUpdate({ sessionVars: DEFAULT_SESSION_VARS });
    void refreshIdentity(DEFAULT_SESSION_VARS.buyerId);
    showToast('Signed out.');
  }, [authToken, pushLiveContextUpdate, refreshIdentity, showToast, stopLiveCall, stopTtsAudio]);

  const architectActiveCount = Object.values(guardrails).filter(Boolean).length;
  const isSpeakingAudio = callState === 'live_speaking' || Boolean(speakingMsgId);

  return (
    <div className="min-h-[100dvh] lg:h-[100dvh] flex flex-col bg-light-background dark:bg-dark-background text-light-on-background dark:text-dark-on-background overflow-x-hidden">
      {!authUser ? (
        <>
          <header className="h-14 bg-light-surface dark:bg-dark-surface border-b border-light-outline-variant dark:border-dark-outline-variant px-4 lg:px-6 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full border-2 border-status-online inline-block shrink-0" aria-hidden="true" />
              <span className="font-headline text-title-sm text-light-on-surface dark:text-dark-on-surface truncate">
                RestroMart AI
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleOpenAuth('signin')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container font-label text-label-lg transition-colors cursor-pointer"
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => handleOpenAuth('signup')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 font-label text-label-lg transition-opacity cursor-pointer"
              >
                Sign up
              </button>
            </div>
          </header>

          <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
            <div className="w-full max-w-lg rounded-[16px] bg-light-surface dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-6 sm:p-8 shadow-sm text-center space-y-5">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-light-surface-container dark:bg-dark-surface-container font-mono text-[11px] uppercase tracking-wider text-light-on-surface-variant dark:text-dark-on-surface-variant">
                <span className="w-2 h-2 rounded-full bg-status-online" aria-hidden="true" />
                Account Required
              </div>
              <div className="space-y-2">
                <h1 className="font-headline text-headline-md sm:text-headline-lg text-light-on-surface dark:text-dark-on-surface">
                  RestroMart AI Procurement Desk
                </h1>
                <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  Sign up or sign in to access your restaurant procurement dashboard, verified wholesale vendors, Khata credit ledger, and multilingual Gemini voice assistant.
                </p>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => handleOpenAuth('signup')}
                  className="h-11 px-6 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-lg hover:opacity-90 transition-opacity cursor-pointer"
                >
                  Create Account (Sign Up)
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenAuth('signin')}
                  className="h-11 px-6 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface font-label text-label-lg hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors cursor-pointer"
                >
                  Sign In
                </button>
              </div>
            </div>
          </main>
        </>
      ) : (
        <>
          <TopHeader
            view={view}
            activeDrawer={activeDrawer}
            corridor={sessionVars.corridor}
            mockToolsOn={mockToolsOn}
            architectActiveCount={architectActiveCount}
            traceCount={traces.length}
            authUser={authUser}
            onBackClick={() => {
              setActiveDrawer(null);
              setView((v) => (v === 'assistant' ? 'hub' : 'assistant'));
            }}
            onToggleDrawer={(drawer) => {
              if (drawer === 'voice') void refreshAudioDevices();
              setActiveDrawer((curr) => (curr === drawer ? null : drawer));
            }}
            onSelectCorridor={handleSelectCorridor}
            onToggleMockTools={handleToggleMockTools}
            onOpenAuth={handleOpenAuth}
            onOpenVendors={handleOpenVendors}
            onLogout={handleLogout}
          />

          {view === 'hub' ? (
            <ProcurementHub
              activeTab={hubTab}
              onTabChange={setHubTab}
              sessionId={sessionIdRef.current}
              sessionVars={sessionVars}
              identity={identity}
              authUser={authUser}
              authToken={authToken}
              onOpenAuth={(mode, role) => handleOpenAuth(mode, role)}
              onVerifyIdentity={handleVerifyIdentity}
              onReturnToAssistant={(prefill) => {
                setView('assistant');
                if (prefill) {
                  void handleSubmitMessage(prefill);
                }
              }}
              onRunScenarioInAssistant={handleRunScenarioInAssistant}
              onSettleInvoice={(invoiceId) => handleSettleKhata(null, invoiceId)}
              onOpenRazorpay={handleOpenRazorpay}
              paymentRefreshSeq={paymentRefreshSeq}
              onNotify={showToast}
            />
          ) : (
            <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
              <VoiceStage
                callState={callState}
                isMuted={isMuted}
                isSpeakingAudio={isSpeakingAudio}
                language={language}
                toastMessage={toastMessage}
                voiceSettings={voiceSettings}
                audioDevices={audioDevices}
                orbRef={orbRef}
                orbGlowRef={orbGlowRef}
                onToggleCall={handleToggleCall}
                onToggleMute={handleToggleMute}
                onBargeInInterrupt={handleBargeInInterrupt}
                onSelectLanguage={handleSelectLanguage}
                onUpdateVoiceSettings={(patch) => {
                  setVoiceSettings((prev) => ({ ...prev, ...patch }));
                  if (patch.autoSpeakReplies !== undefined) {
                    showToast(
                      patch.autoSpeakReplies
                        ? 'Auto-speak replies enabled (Gemini TTS)'
                        : 'Auto-speak replies disabled',
                    );
                  }
                }}
                onRefreshDevices={() => void refreshAudioDevices()}
                onOpenFullVoiceSettings={() => setActiveDrawer('voice')}
              />

              <ConversationPanel
                callState={callState}
                messages={messages}
                liveInputDraft={liveInputDraft}
                liveOutputDraft={liveOutputDraft}
                quickPrompts={quickPrompts}
                composerValue={composerValue}
                isSending={isSending}
                speakingMsgId={speakingMsgId}
                language={language}
                onComposerChange={setComposerValue}
                onSubmitMessage={(text) => void handleSubmitMessage(text)}
                onResetConversation={handleResetConversation}
                onLoadSampleSos={handleLoadSampleSos}
                onSpeakMessage={(id, text) => void speakMessage(id, text)}
                onUpdateCard={handleUpdateCard}
                onBroadcastSos={handleBroadcastSos}
                onAcceptSosBid={handleAcceptSosBid}
                onSettleKhata={(msgId, invId) => handleSettleKhata(msgId, invId)}
                onVerifyPin={handleVerifyPin}
                onConfirmDealChat={handleConfirmDealChat}
                onVerifyIdentity={handleVerifyIdentity}
                onBookSlotDirect={handleBookSlotDirect}
                onConfirmCancelBooking={handleConfirmCancelBooking}
                onEscalateHuman={handleEscalateHuman}
                onSmsPreview={(sms) => setDemoSms(sms)}
                onOpenRazorpayOrder={(orderId) => {
                  void handleOpenRazorpay({ orderId });
                }}
                onPaymentOtpCaptured={handlePaymentCaptured}
                onNotify={showToast}
              />
            </main>
          )}
        </>
      )}

      <WorkspaceDrawers
        activeDrawer={activeDrawer}
        onClose={() => setActiveDrawer(null)}
        onOpenHubTab={handleOpenHubTab}
        identity={identity}
        onResetIdentity={() => void handleResetIdentity()}
        onQuickVerifyIdentity={() => {
          void handleVerifyIdentity('2408');
        }}
        sessions={savedSessions}
        onRestoreSession={(sess) => {
          setMessages(sess.messages);
          setQuickPrompts(sess.quickPrompts);
          setView('assistant');
          showToast(`Restored session: ${sess.title}`);
        }}
        onDeleteSession={(id) => {
          setSavedSessions((prev) => prev.filter((s) => s.id !== id));
        }}
        traces={traces}
        onClearTraces={() => setTraces([])}
        mockToolsOn={mockToolsOn}
        mockScenario={mockScenario}
        onToggleMockTools={handleToggleMockTools}
        onChangeMockScenario={(sc) => {
          setMockScenario(sc);
          setMockToolsOn(sc !== 'default');
          pushLiveContextUpdate({ mockScenario: sc, mockToolsOn: sc !== 'default' });
          showToast(`Tool scenario set: ${sc.replace('_', ' ')}`);
        }}
        sessionVars={sessionVars}
        onUpdateSessionVars={(next) => {
          setSessionVars(next);
          pushLiveContextUpdate({ sessionVars: next });
          showToast(`Session vars updated: ${next.businessName} • ${next.locality}`);
        }}
        voiceSettings={voiceSettings}
        audioDevices={audioDevices}
        onUpdateVoiceSettings={(patch) => setVoiceSettings((prev) => ({ ...prev, ...patch }))}
        onRefreshDevices={() => void refreshAudioDevices()}
        guardrails={guardrails}
        onUpdateGuardrails={(patch) => {
          const next = { ...guardrails, ...patch };
          setGuardrails(next);
          pushLiveContextUpdate({ guardrails: next });
        }}
        languageLabel={language.label}
      />

      <AuthModal
        open={authModal.open}
        initialMode={authModal.mode}
        initialRole={authModal.role}
        authUser={authUser}
        authToken={authToken}
        onClose={() => setAuthModal((prev) => ({ ...prev, open: false }))}
        onAuthSuccess={handleAuthSuccess}
        onUserUpdated={handleUserUpdated}
        onLogout={handleLogout}
        onOpenVendorsTab={() => {
          setAuthModal((prev) => ({ ...prev, open: false }));
          handleOpenVendors();
        }}
        onNotify={showToast}
      />

      <RazorpayCheckoutModal
        open={paymentModal.open}
        loading={paymentModal.loading}
        order={paymentModal.order}
        onClose={() => {
          setPaymentModal({ open: false, loading: false, order: null, sourceMsgId: null });
          setPayQueryParam(null);
        }}
        onOrderUpdated={(updated) => {
          setPaymentModal((prev) => ({ ...prev, order: updated }));
          setPaymentRefreshSeq((n) => n + 1);
        }}
        onPaymentCaptured={handlePaymentCaptured}
        onSmsPreview={(sms) => setDemoSms(sms)}
        onNotify={showToast}
      />

      <DemoSmsBanner
        sms={demoSms}
        onDismiss={() => setDemoSms(null)}
        onCopyOtp={(otp) => showToast(`Copied DEMO OTP ${otp}`)}
        canSendToChat={view === 'assistant' && !paymentModal.open && !isSending}
        onSendOtpToChat={(otp) => {
          setDemoSms(null);
          void handleSubmitMessage(`My OTP is ${otp}`);
        }}
      />
    </div>
  );
}
