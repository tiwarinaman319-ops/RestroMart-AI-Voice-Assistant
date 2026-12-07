import { useEffect, useRef } from 'react';
import type {
  BookingCardData,
  CallState,
  ChatMessage,
  DealChatCardData,
  DemoSmsPreview,
  InlineCardData,
  KhataInvoice,
  LanguageOption,
  PaymentOrderRecord,
  SosPollCardData,
} from '../types/procurement';
import { ActionCard } from './ActionCards';

interface ConversationPanelProps {
  callState: CallState;
  messages: ChatMessage[];
  liveInputDraft: string;
  liveOutputDraft: string;
  quickPrompts: string[];
  composerValue: string;
  isSending: boolean;
  speakingMsgId: string | null;
  language: LanguageOption;
  onComposerChange: (val: string) => void;
  onSubmitMessage: (text: string) => void;
  onResetConversation: () => void;
  onLoadSampleSos: () => void;
  onSpeakMessage: (msgId: string, text: string) => void;
  onUpdateCard: (msgId: string, updated: InlineCardData) => void;
  onBroadcastSos: (msgId: string, poll: SosPollCardData) => Promise<void>;
  onAcceptSosBid: (msgId: string, pollId: string, bidId: string) => Promise<void>;
  onSettleKhata: (msgId: string, invoiceId: string) => Promise<void>;
  onVerifyPin: (orderId: string, pin: string) => Promise<{ verified: boolean; reason?: string; verifiedAt?: string }>;
  onConfirmDealChat: (msgId: string, deal: DealChatCardData) => Promise<void>;
  onVerifyIdentity: (code: string) => Promise<{ verified: boolean; message: string; verifiedAt?: string }>;
  onBookSlotDirect: (params: {
    item: string;
    quantity: number;
    unit: string;
    slotId: string;
    locality: string;
  }) => Promise<BookingCardData | null>;
  onConfirmCancelBooking: (bookingId: string) => Promise<BookingCardData | null>;
  onEscalateHuman: (reason: string, summary: string) => Promise<void>;
  onSmsPreview?: (sms: DemoSmsPreview) => void;
  onOpenRazorpayOrder?: (orderId: string) => void;
  onPaymentOtpCaptured?: (payload: {
    order: PaymentOrderRecord;
    invoice?: KhataInvoice;
    invoices?: KhataInvoice[];
    totalOutstandingInr?: number;
  }) => void;
  onNotify: (msg: string) => void;
}

function getStatusLabel(callState: CallState, isSending: boolean): string {
  if (isSending) return 'Checking procurement tools…';
  switch (callState) {
    case 'started_sample':
      return 'Call started';
    case 'connecting':
      return 'Connecting live voice…';
    case 'live_listening':
      return 'Live • Listening';
    case 'live_speaking':
      return 'Live • Speaking';
    case 'thinking':
      return 'Reasoning…';
    case 'paused':
      return 'Call paused';
    case 'error':
      return 'Connection interrupted';
    case 'ready':
    default:
      return 'Ready for voice or text';
  }
}

/**
 * Formats inline numeric procurement tokens (₹ rates, km, mins, counts)
 * with Red Hat Mono tabular figures matching the Stitch transcript aesthetic.
 */
function FormattedProse({ text }: { text: string }) {
  const tokenRegex = /(₹[\d,]+(?:\.\d+)?(?:\/[a-zA-Z]+)?|\b\d+(?:\.\d+)?\s?(?:km|mins?|kg|pcs?|d|%)?\b)/g;
  const parts = text.split(tokenRegex);

  return (
    <>
      {parts.map((part, idx) => {
        if (!part) return null;
        const isNumericToken =
          /^₹[\d,]+/.test(part) ||
          /^\d+(?:\.\d+)?(?:\s?(?:km|mins?|kg|pcs?|d|%))?$/.test(part);
        if (isNumericToken) {
          return (
            <span key={idx} className="font-mono text-mono-sm tabular-nums">
              {part}
            </span>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </>
  );
}

export function ConversationPanel({
  callState,
  messages,
  liveInputDraft,
  liveOutputDraft,
  quickPrompts,
  composerValue,
  isSending,
  speakingMsgId,
  language,
  onComposerChange,
  onSubmitMessage,
  onResetConversation,
  onLoadSampleSos,
  onSpeakMessage,
  onUpdateCard,
  onBroadcastSos,
  onAcceptSosBid,
  onSettleKhata,
  onVerifyPin,
  onConfirmDealChat,
  onVerifyIdentity,
  onBookSlotDirect,
  onConfirmCancelBooking,
  onEscalateHuman,
  onSmsPreview,
  onOpenRazorpayOrder,
  onPaymentOtpCaptured,
  onNotify,
}: ConversationPanelProps) {
  const feedEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, liveInputDraft, liveOutputDraft, isSending]);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = composerValue.trim();
    if (!trimmed || isSending) return;
    onSubmitMessage(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const trimmed = composerValue.trim();
      if (!trimmed || isSending) return;
      onSubmitMessage(trimmed);
    }
  };

  const isEmpty = messages.length === 0 && !liveInputDraft && !liveOutputDraft;
  const isInitialCompact = messages.length <= 2 && !liveInputDraft && !liveOutputDraft;

  return (
    <aside
      aria-label="Conversation and Agent Actions"
      className="lg:col-span-5 bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest border-t lg:border-t-0 lg:border-l border-light-outline-variant dark:border-dark-outline-variant flex flex-col justify-between p-4 sm:p-6 min-h-[420px] sm:min-h-[520px] lg:min-h-0 lg:h-[calc(100dvh-3.5rem)]"
    >
      {/* Top Call Status */}
      <div className="flex items-center justify-center pb-4 shrink-0">
        <span className="font-label text-label-sm text-light-outline dark:text-dark-outline tabular-nums">
          {getStatusLabel(callState, isSending)}
        </span>
      </div>

      {/* Middle Scrollable Transcript & Inline Action Area */}
      <div className="flex-1 overflow-y-auto thin-scroll -mx-2 px-2 flex flex-col">
        <div
          className={`flex flex-col gap-4 max-w-md w-full mx-auto py-4 ${
            isInitialCompact || isEmpty ? 'my-auto' : ''
          }`}
        >
          {isEmpty ? (
            <div className="flex flex-col items-center text-center gap-4 py-8">
              <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant max-w-xs text-pretty">
                Ask RestroMart AI in English or any Indian language to check mandi rates, book or reschedule delivery slots, verify policy docs, or launch an Urgent SOS Poll.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={onLoadSampleSos}
                  className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                    add
                  </span>
                  <span className="font-label text-label-sm">Load sample SOS flow</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                {[
                  'What are your business hours?',
                  'Check Vasai East onion rates under ₹38/kg',
                  'Pay my invoice via UPI with OTP',
                  'Book 25 kg tomatoes for tomorrow 7 AM',
                  'Speak to a human specialist',
                ].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => onSubmitMessage(prompt)}
                    className="inline-flex items-center px-3 py-1 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors font-label text-label-sm cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex flex-col items-end gap-1">
                      {msg.metaLabel && (
                        <span className="font-mono text-mono-sm text-light-outline dark:text-dark-outline tabular-nums">
                          {msg.metaLabel}
                        </span>
                      )}
                      <div className="rounded-lg bg-light-surface-container dark:bg-dark-surface-container px-4 py-2 text-light-on-surface dark:text-dark-on-surface max-w-[95%]">
                        <p className="font-body text-body-md text-pretty">{msg.text}</p>
                      </div>
                    </div>
                  );
                }

                const isSpeakingThis = speakingMsgId === msg.id;
                return (
                  <div key={msg.id} className="flex flex-col gap-3">
                    <div className="group flex flex-col items-start gap-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-label text-label-sm text-light-outline dark:text-dark-outline">
                          RestroMart AI
                        </span>
                        {msg.latencyMs !== undefined && (
                          <span className="font-mono text-[11px] text-light-outline/80 dark:text-dark-outline/80 tabular-nums">
                            · {msg.latencyMs}ms
                          </span>
                        )}
                        {msg.verifiedReceiptId && (
                          <span className="font-mono text-[11px] text-status-online tabular-nums">
                            · {msg.verifiedReceiptId}
                          </span>
                        )}
                        {!msg.isError && (
                          <button
                            type="button"
                            onClick={() => onSpeakMessage(msg.id, msg.text)}
                            aria-label={isSpeakingThis ? 'Playing response audio' : 'Read response aloud'}
                            title="Play voice via Gemini TTS"
                            className={`inline-flex items-center gap-0.5 text-[11px] font-label transition-opacity cursor-pointer ${
                              isSpeakingThis
                                ? 'opacity-100 text-accent dark:text-dark-primary'
                                : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-light-outline dark:text-dark-outline hover:text-light-on-surface dark:hover:text-dark-on-surface'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
                              {isSpeakingThis ? 'stop_circle' : 'volume_up'}
                            </span>
                            <span>{isSpeakingThis ? 'Stop' : 'Speak'}</span>
                          </button>
                        )}
                      </div>
                      <p
                        className={`font-body text-body-md text-pretty ${
                          msg.isError
                            ? 'text-light-error dark:text-dark-error'
                            : 'text-light-on-surface dark:text-dark-on-surface'
                        }`}
                      >
                        {msg.isError ? msg.text : <FormattedProse text={msg.text} />}
                      </p>
                    </div>

                    {msg.card && (
                      <ActionCard
                        card={msg.card}
                        onUpdateCard={(updated) => onUpdateCard(msg.id, updated)}
                        onBroadcastSos={(poll) => onBroadcastSos(msg.id, poll)}
                        onAcceptSosBid={(pollId, bidId) => onAcceptSosBid(msg.id, pollId, bidId)}
                        onSettleKhata={(invoiceId) => onSettleKhata(msg.id, invoiceId)}
                        onVerifyPin={onVerifyPin}
                        onConfirmDealChat={(deal) => onConfirmDealChat(msg.id, deal)}
                        onVerifyIdentity={onVerifyIdentity}
                        onBookSlotDirect={onBookSlotDirect}
                        onConfirmCancelBooking={onConfirmCancelBooking}
                        onEscalateHuman={onEscalateHuman}
                        onSmsPreview={onSmsPreview}
                        onOpenRazorpayOrder={onOpenRazorpayOrder}
                        onPaymentOtpCaptured={onPaymentOtpCaptured}
                        onQuickPrompt={(p) => onSubmitMessage(p)}
                        onNotify={onNotify}
                      />
                    )}
                  </div>
                );
              })}

              {/* Streaming Live Input Transcription Draft */}
              {liveInputDraft && (
                <div className="flex flex-col items-end gap-1 opacity-80">
                  <div className="rounded-lg bg-light-surface-container dark:bg-dark-surface-container px-4 py-2 text-light-on-surface dark:text-dark-on-surface">
                    <p className="font-body text-body-md italic text-pretty">{liveInputDraft}…</p>
                  </div>
                </div>
              )}

              {/* Streaming Live Output Transcription Draft */}
              {liveOutputDraft && (
                <div className="flex flex-col items-start gap-1">
                  <span className="font-label text-label-sm text-light-outline dark:text-dark-outline">
                    RestroMart AI
                  </span>
                  <p className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface text-pretty">
                    <FormattedProse text={liveOutputDraft} />
                  </p>
                </div>
              )}

              {/* Pending response indicator */}
              {isSending && (
                <div className="flex flex-col items-start gap-1">
                  <span className="font-label text-label-sm text-light-outline dark:text-dark-outline">
                    RestroMart AI
                  </span>
                  <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                    Querying verified corridor suppliers…
                  </p>
                </div>
              )}

              {/* Proactive Quick-Action Chips + New Conversation (faithful Stitch layout) */}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {quickPrompts.slice(0, 2).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={isSending}
                    onClick={() => {
                      const expanded =
                        chip === 'Vasai East onion rates'
                          ? 'Check Vasai East onion rates under ₹38/kg'
                          : chip === 'Khata balance'
                          ? 'Check my Khata ledger balance'
                          : chip;
                      onSubmitMessage(expanded);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-50 transition-colors duration-120 ease-out cursor-pointer"
                  >
                    <span className="font-label text-label-sm whitespace-nowrap">{chip}</span>
                  </button>
                ))}

                <button
                  type="button"
                  onClick={onResetConversation}
                  className="inline-flex items-center justify-center gap-1 px-4 py-1 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity duration-120 ease-out cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                    add
                  </span>
                  <span className="font-label text-label-sm whitespace-nowrap">
                    New conversation
                  </span>
                </button>
              </div>
            </>
          )}
          <div ref={feedEndRef} />
        </div>
      </div>

      {/* Bottom Chat Composer */}
      <div className="pt-4 w-full shrink-0">
        <form
          onSubmit={handleFormSubmit}
          className="rounded-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low p-4 shadow-sm flex flex-col justify-between min-h-[104px] focus-within:border-light-outline dark:focus-within:border-dark-outline transition-colors"
        >
          <label htmlFor="chat-input" className="sr-only">
            Send a message to start a chat
          </label>
          <textarea
            ref={textareaRef}
            id="chat-input"
            rows={2}
            value={composerValue}
            onChange={(e) => onComposerChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Send a message to start a chat"
            className="w-full resize-none border-0 bg-transparent p-0 font-body text-body-md text-light-on-surface dark:text-dark-on-surface placeholder:text-light-outline dark:placeholder:text-dark-outline focus:outline-none focus:ring-0"
          />
          <div className="flex items-center justify-between pt-2">
            <span className="font-label text-label-sm text-light-outline dark:text-dark-outline truncate pr-2">
              {language.composerHint}
            </span>
            <button
              type="submit"
              disabled={isSending || !composerValue.trim()}
              aria-label="Send message"
              className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary transition-opacity duration-120 ease-out cursor-pointer shrink-0"
            >
              <span
                className={`material-symbols-outlined material-symbols-filled text-[16px] ${
                  isSending ? 'animate-spin' : ''
                }`}
              >
                {isSending ? 'progress_activity' : 'play_arrow'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </aside>
  );
}
