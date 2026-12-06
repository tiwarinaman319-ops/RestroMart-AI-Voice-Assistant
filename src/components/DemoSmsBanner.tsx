import { useEffect, useState } from 'react';
import type { DemoSmsPreview } from '../types/procurement';

interface DemoSmsBannerProps {
  sms: DemoSmsPreview | null;
  onDismiss: () => void;
  onCopyOtp: (otp: string) => void;
  onSendOtpToChat?: (otp: string) => void;
  canSendToChat?: boolean;
}

/**
 * Floating mobile SMS notification preview shown ONLY in Sandbox Demo mode
 * (when Twilio SMS credentials are not set in Settings -> Secrets).
 * Clearly labeled "DEMO SMS" so users can test the full voice/chat/UPI OTP flow honestly.
 */
export function DemoSmsBanner({
  sms,
  onDismiss,
  onCopyOtp,
  onSendOtpToChat,
  canSendToChat = false,
}: DemoSmsBannerProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [sms?.id]);

  if (!sms) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(sms.otp);
    } catch {
      // clipboard blocked inside sandboxed iframe — fallback toast still shows code
    }
    setCopied(true);
    onCopyOtp(sms.otp);
    window.setTimeout(() => setCopied(false), 2200);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Simulated incoming SMS OTP notification"
      className="fixed top-4 right-4 z-[70] w-[calc(100vw-2rem)] max-w-[360px] animate-toast-enter"
    >
      <div className="rounded-[16px] bg-[#0B192C]/95 backdrop-blur-md text-white border border-white/15 shadow-2xl overflow-hidden">
        {/* Notification header mimicking an incoming phone SMS */}
        <div className="px-3.5 py-2.5 bg-white/5 border-b border-white/10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-[8px] bg-[#16A34A] text-white flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                sms
              </span>
            </span>
            <div className="min-w-0 leading-tight">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[11px] font-semibold tracking-wide text-white truncate">
                  {sms.sender}
                </span>
                <span className="px-1.5 py-0.5 rounded-[4px] bg-amber-400/20 border border-amber-300/40 font-mono text-[9px] font-semibold text-amber-200 uppercase tracking-wider shrink-0">
                  DEMO SMS
                </span>
              </div>
              <p className="font-mono text-[10px] text-sky-200/90 truncate mt-0.5">
                To: {sms.toPhone} · now
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss SMS preview"
            className="p-1 rounded-[6px] text-white/65 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <span className="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>

        {/* Message body */}
        <div className="px-3.5 py-3 flex flex-col gap-2.5">
          <p className="font-body text-[12px] leading-relaxed text-white/90 text-pretty">
            <span className="font-mono font-bold text-sky-300 tracking-wider text-[13px]">
              {sms.otp}
            </span>{' '}
            is your OTP to authorize{' '}
            <span className="font-mono font-semibold text-white">
              ₹{sms.amountInr.toLocaleString('en-IN')}
            </span>{' '}
            {sms.method === 'upi' && sms.upiId ? `UPI (${sms.upiId})` : sms.method.toUpperCase()} payment on RestroMart AI. Valid for 5 mins. Do not share.
          </p>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="flex-1 h-8 rounded-[8px] bg-white/12 hover:bg-white/20 border border-white/15 font-label text-[11.5px] font-medium text-white inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                {copied ? 'check' : 'content_copy'}
              </span>
              <span>{copied ? 'Copied' : `Copy ${sms.otp}`}</span>
            </button>
            {canSendToChat && onSendOtpToChat && (
              <button
                type="button"
                onClick={() => onSendOtpToChat(sms.otp)}
                className="flex-1 h-8 rounded-[8px] bg-[#2563EB] hover:bg-[#1D4ED8] font-label text-[11.5px] font-medium text-white inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                  send
                </span>
                <span>Reply in chat</span>
              </button>
            )}
          </div>

          <p className="font-body text-[10px] text-white/55 leading-snug">
            Sandbox preview (no carrier charge). Add Twilio secrets in Settings to deliver live SMS to real handsets.
          </p>
        </div>
      </div>
    </div>
  );
}
