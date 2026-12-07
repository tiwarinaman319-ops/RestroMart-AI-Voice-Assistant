import { GoogleGenAI, InteractionStatus, Modality, ThinkingLevel } from '@google/genai';
import type { FunctionDeclaration, LiveServerMessage } from '@google/genai';
import type {
  ArchitectGuardrails,
  InlineCardData,
  MockScenario,
  SessionVars,
  ToolTraceEntry,
} from '../types/procurement';

export interface LiveEventMessage {
  type:
    | 'ready'
    | 'audio'
    | 'input_transcript'
    | 'output_transcript'
    | 'tool_trace'
    | 'interrupted'
    | 'turn_complete'
    | 'interaction_status'
    | 'error'
    | 'closed';
  audio?: string;
  text?: string;
  message?: string;
  status?: string;
  trace?: ToolTraceEntry;
  card?: InlineCardData;
  suggestedPrompts?: string[];
}

export interface LiveTransport {
  sendAudio: (base64Pcm: string) => void;
  sendText: (text: string) => void;
  sendBargeIn: () => void;
  sendContextUpdate: (patch: {
    languageLabel?: string;
    sessionVars?: SessionVars;
    guardrails?: ArchitectGuardrails;
    mockToolsOn?: boolean;
    mockScenario?: MockScenario;
  }) => void;
  close: () => void;
}

export interface DirectLiveConnectOptions {
  sessionId: string;
  voiceName: string;
  languageLabel: string;
  liveThinking: 'fast' | 'low';
  sessionVars: SessionVars;
  guardrails: ArchitectGuardrails;
  mockToolsOn: boolean;
  mockScenario: MockScenario;
  onEvent: (msg: LiveEventMessage) => void;
}

interface LiveTokenResponse {
  token?: string;
  model?: string;
  voiceName?: string;
  useLowThinking?: boolean;
  systemInstruction?: string;
  functionDeclarations?: FunctionDeclaration[];
  error?: string;
}

interface LiveToolResponse {
  trace?: ToolTraceEntry;
  card?: InlineCardData;
  suggestedPrompts?: string[];
  response?: Record<string, unknown>;
  error?: string;
}

export async function connectDirectLiveTransport(
  opts: DirectLiveConnectOptions,
): Promise<LiveTransport> {
  const tokenRes = await fetch('/api/live-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: opts.sessionId,
      voiceName: opts.voiceName,
      languageLabel: opts.languageLabel,
      liveThinking: opts.liveThinking,
      sessionVars: opts.sessionVars,
      guardrails: opts.guardrails,
    }),
  });

  const tokenData = (await tokenRes.json().catch(() => ({}))) as LiveTokenResponse;
  if (!tokenRes.ok || !tokenData.token) {
    throw new Error(tokenData.error || 'Could not initialize live voice token.');
  }

  let currentVars = opts.sessionVars;
  let currentGuardrails = opts.guardrails;
  let currentLanguage = opts.languageLabel;
  let currentMockOn = opts.mockToolsOn;
  let currentMockScenario = opts.mockScenario;
  let isClosed = false;

  const clientAi = new GoogleGenAI({
    apiKey: tokenData.token,
    apiVersion: 'v1alpha',
  });

  const liveSession = await clientAi.live.connect({
    model: tokenData.model || 'gemini-4-live',
    config: {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      ...(tokenData.useLowThinking
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: tokenData.voiceName || opts.voiceName || 'Zephyr',
          },
        },
      },
      tools: tokenData.functionDeclarations?.length
        ? [{ functionDeclarations: tokenData.functionDeclarations }]
        : undefined,
      systemInstruction: tokenData.systemInstruction,
    },
    callbacks: {
      onopen: () => {
        if (!isClosed) {
          opts.onEvent({ type: 'ready' });
        }
      },
      onmessage: (liveMsg: LiveServerMessage) => {
        if (isClosed) return;
        const sc = liveMsg.serverContent;
        if (sc?.inputTranscription?.text) {
          opts.onEvent({ type: 'input_transcript', text: sc.inputTranscription.text });
        }
        if (sc?.outputTranscription?.text) {
          opts.onEvent({ type: 'output_transcript', text: sc.outputTranscription.text });
        }
        if (sc?.interrupted) {
          opts.onEvent({ type: 'interrupted' });
        }
        for (const part of sc?.modelTurn?.parts ?? []) {
          if (part.inlineData?.data) {
            opts.onEvent({ type: 'audio', audio: part.inlineData.data });
          }
        }
        if (sc?.turnComplete) {
          opts.onEvent({ type: 'turn_complete' });
        }
        if (sc?.interactionStatus === InteractionStatus.IN_PROGRESS) {
          opts.onEvent({ type: 'interaction_status', status: 'in_progress' });
        } else if (sc?.interactionStatus === InteractionStatus.IDLE) {
          opts.onEvent({ type: 'interaction_status', status: 'idle' });
        }

        const calls = liveMsg.toolCall?.functionCalls ?? [];
        if (calls.length > 0) {
          void Promise.all(
            calls.map(async (call) => {
              const res = await fetch('/api/live-tool', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  name: call.name || '',
                  args: call.args ?? {},
                  sessionId: opts.sessionId,
                  sessionVars: currentVars,
                  guardrails: currentGuardrails,
                  mockToolsOn: currentMockOn,
                  mockScenario: currentMockScenario,
                }),
              });
              const out = (await res.json().catch(() => ({}))) as LiveToolResponse;
              if (!res.ok) {
                return {
                  id: call.id,
                  name: call.name || 'unknown',
                  response: { error: out.error || 'Tool execution failed.' },
                };
              }
              if (out.trace && !isClosed) {
                opts.onEvent({
                  type: 'tool_trace',
                  trace: out.trace,
                  card: out.card,
                  suggestedPrompts: out.suggestedPrompts,
                });
              }
              return {
                id: call.id,
                name: call.name || 'unknown',
                response: out.response ?? { ok: true },
              };
            }),
          )
            .then((responses) => {
              if (!isClosed) {
                liveSession.sendToolResponse({ functionResponses: responses });
              }
            })
            .catch((toolErr) => {
              console.error('[directLiveClient] Tool execution error:', toolErr);
            });
        }
      },
      onerror: (ev: unknown) => {
        if (!isClosed) {
          const message =
            ev instanceof Error
              ? ev.message
              : 'Live voice session encountered a connection error.';
          opts.onEvent({ type: 'error', message });
        }
      },
      onclose: () => {
        if (!isClosed) {
          isClosed = true;
          opts.onEvent({ type: 'closed' });
        }
      },
    },
  });

  return {
    sendAudio: (base64Pcm: string) => {
      if (isClosed) return;
      liveSession.sendRealtimeInput({
        audio: { data: base64Pcm, mimeType: 'audio/pcm;rate=16000' },
      });
    },
    sendText: (text: string) => {
      if (isClosed) return;
      liveSession.sendRealtimeInput({ text });
    },
    sendBargeIn: () => {
      // Gemini Live handles VAD interruption natively when audio streams in
    },
    sendContextUpdate: (patch) => {
      if (patch.sessionVars) currentVars = patch.sessionVars;
      if (patch.guardrails) currentGuardrails = patch.guardrails;
      if (patch.languageLabel) currentLanguage = patch.languageLabel;
      if (typeof patch.mockToolsOn === 'boolean') currentMockOn = patch.mockToolsOn;
      if (patch.mockScenario) currentMockScenario = patch.mockScenario;

      if (!isClosed) {
        liveSession.sendRealtimeInput({
          text: `[Context update: respond in ${currentLanguage}; buyer ${currentVars.businessName} (${currentVars.buyerId}), corridor ${currentVars.corridor} (${currentVars.locality}), role ${currentVars.role}.]`,
        });
      }
    },
    close: () => {
      if (isClosed) return;
      isClosed = true;
      try {
        liveSession.close();
      } catch {
        // ignore
      }
    },
  };
}
