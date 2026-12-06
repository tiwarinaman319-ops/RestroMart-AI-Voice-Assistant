import { useEffect, useMemo, useState } from 'react';
import type {
  DemoSmsPreview,
  KhataInvoice,
  PaymentMethodKind,
  PaymentOrderRecord,
  PaymentOtpDeliveryChannel,
} from '../types/procurement';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, cb: (resp: { error?: { description?: string } }) => void) => void;
    };
  }
}

export interface PaymentCompletionPayload {
  order: PaymentOrderRecord;
  invoice?: KhataInvoice;
  invoices?: KhataInvoice[];
  totalOutstandingInr?: number;
}

interface RazorpayCheckoutModalProps {
  open: boolean;
  order: PaymentOrderRecord | null;
  loading?: boolean;
  onClose: () => void;
  onOrderUpdated: (order: PaymentOrderRecord) => void;
  onPaymentCaptured: (payload: PaymentCompletionPayload) => void;
  onSmsPreview?: (sms: DemoSmsPreview) => void;
  onNotify: (msg: string) => void;
}

const UPI_APPS = [
  { id: 'gpay', label: 'Google Pay', handle: 'success@razorpay' },
  { id: 'phonepe', label: 'PhonePe', handle: 'phonepe.demo@razorpay' },
  { id: 'paytm', label: 'Paytm UPI', handle: 'paytm.demo@razorpay' },
  { id: 'bhim', label: 'BHIM', handle: 'bhim.demo@razorpay' },
];

const BANKS = [
  'HDFC Bank',
  'ICICI Bank',
  'State Bank of India',
  'Axis Bank',
  'Kotak Mahindra',
  'Yes Bank',
];

const WALLETS = ['Amazon Pay', 'Mobikwik', 'Freecharge', 'PhonePe Wallet'];

function loadRazorpaySdk(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)));
      existing.addEventListener('error', () => resolve(false));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    const text = await res.text();
    if (!text) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/**
 * Deterministic visual QR matrix for Razorpay Demo Checkout (zero external network requests).
 */
function DemoUpiQr({ seed }: { seed: string }) {
  const cells = useMemo(() => {
    const size = 19;
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const grid: boolean[][] = [];
    for (let r = 0; r < size; r++) {
      const row: boolean[] = [];
      for (let c = 0; c < size; c++) {
        const inFinder =
          (r < 6 && c < 6) ||
          (r < 6 && c >= size - 6) ||
          (r >= size - 6 && c < 6);
        if (inFinder) {
          const lr = r >= size - 6 ? r - (size - 6) : r;
          const lc = c >= size - 6 ? c - (size - 6) : c;
          const border = lr === 0 || lr === 5 || lc === 0 || lc === 5;
          const inner = lr >= 2 && lr <= 3 && lc >= 2 && lc <= 3;
          row.push(border || inner);
        } else {
          h ^= (r * 31 + c * 17) & 0xff;
          h = Math.imul(h, 16777619);
          row.push(((h >>> 24) & 1) === 1);
        }
      }
      grid.push(row);
    }
    return grid;
  }, [seed]);

  return (
    <svg
      viewBox="0 0 19 19"
      className="w-28 h-28 rounded-[6px] bg-white p-2 border border-[#d6e0f0] shrink-0"
      aria-label="Demo UPI QR Code"
    >
      {cells.map((row, r) =>
        row.map((on, c) =>
          on ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#072654" /> : null,
        ),
      )}
    </svg>
  );
}

function RazorpayMark() {
  return (
    <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
      <path fill="#3395FF" d="M14.6 3L9.8 18.8H14L19.4 3h-4.8z" />
      <path fill="#FFFFFF" d="M12.2 10.2L4.6 15.1L6.1 21h4.1l3.6-10.8h-1.6z" />
    </svg>
  );
}

export function RazorpayCheckoutModal({
  open,
  order,
  loading = false,
  onClose,
  onOrderUpdated,
  onPaymentCaptured,
  onSmsPreview,
  onNotify,
}: RazorpayCheckoutModalProps) {
  const [method, setMethod] = useState<PaymentMethodKind>('upi');
  const [upiId, setUpiId] = useState('success@razorpay');
  const [phoneNumber, setPhoneNumber] = useState('+91 98204 58842');
  const [cardBrand, setCardBrand] = useState<'Visa' | 'Mastercard' | 'RuPay'>('Visa');
  const [cardLast4, setCardLast4] = useState('1111');
  const [cardExpiry, setCardExpiry] = useState('12/29');
  const [cardHolder, setCardHolder] = useState('Hotel Royal Palace');
  const [bank, setBank] = useState('HDFC Bank');
  const [wallet, setWallet] = useState('Amazon Pay');

  const [step, setStep] = useState<'select' | 'otp' | 'processing' | 'success' | 'failed'>('select');
  const [processingText, setProcessingText] = useState('Connecting to Razorpay gateway…');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sdkLaunching, setSdkLaunching] = useState(false);

  const [otpChallengeId, setOtpChallengeId] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [otpTargetPhone, setOtpTargetPhone] = useState('');
  const [otpChannel, setOtpChannel] = useState<PaymentOtpDeliveryChannel>('sandbox_demo');
  const [otpCountdown, setOtpCountdown] = useState(300);
  const [otpBusy, setOtpBusy] = useState(false);
  const [lastSmsPreview, setLastSmsPreview] = useState<DemoSmsPreview | null>(null);

  useEffect(() => {
    if (!open || !order) return;
    setErrorMsg(null);
    setCardHolder(order.customerName || 'Hotel Royal Palace');
    if (order.customerPhone) setPhoneNumber(order.customerPhone);
    setOtpCode('');
    setOtpChallengeId(null);
    setLastSmsPreview(null);
    if (order.status === 'paid') {
      setStep('success');
    } else if (order.status === 'failed') {
      setStep('failed');
      setErrorMsg(order.failureReason || 'Payment failed.');
    } else {
      setStep('select');
    }
  }, [open, order?.orderId]);

  useEffect(() => {
    if (step !== 'otp' || otpCountdown <= 0) return;
    const id = window.setInterval(() => {
      setOtpCountdown((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [step, otpCountdown]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && step !== 'processing') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, step, onClose]);

  if (!open) return null;

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onNotify(`Copied ${label}`);
    } catch {
      onNotify(value);
    }
  };

  const shareUrl = order
    ? `${window.location.origin}/?pay=${encodeURIComponent(order.orderId)}`
    : '';

  const getMethodDetail = (): string => {
    if (method === 'upi') return upiId.trim() || 'success@razorpay';
    if (method === 'card') return `${cardBrand} ${cardLast4.replace(/\D/g, '').slice(-4) || '1111'}`;
    if (method === 'netbanking') return bank;
    return wallet;
  };

  const handleLaunchLiveSdk = async () => {
    if (!order || order.mode !== 'razorpay_sdk' || !order.keyId) return;
    setSdkLaunching(true);
    setErrorMsg(null);
    const loaded = await loadRazorpaySdk();
    if (!loaded || !window.Razorpay) {
      setSdkLaunching(false);
      setErrorMsg('Could not load Razorpay Checkout script. Check network/ad-blocker and retry.');
      return;
    }

    const rzp = new window.Razorpay({
      key: order.keyId,
      amount: order.amountPaise,
      currency: order.currency,
      name: 'RestroMart AI',
      description: order.description,
      order_id: order.orderId,
      prefill: {
        name: order.customerName,
        email: order.customerEmail,
        contact: order.customerPhone,
      },
      theme: { color: '#0B5ED7' },
      handler: async (resp: {
        razorpay_order_id?: string;
        razorpay_payment_id?: string;
        razorpay_signature?: string;
      }) => {
        setStep('processing');
        setProcessingText('Verifying HMAC-SHA256 payment signature…');
        try {
          const verifyRes = await fetch('/api/payments/razorpay/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature,
              method: 'upi',
            }),
          });
          const data = await readJsonSafe<{
            confirmed?: boolean;
            order?: PaymentOrderRecord;
            invoice?: KhataInvoice;
            invoices?: KhataInvoice[];
            totalOutstandingInr?: number;
            error?: string;
          }>(verifyRes);
          if (!verifyRes.ok || !data?.confirmed || !data?.order) {
            setStep('failed');
            setErrorMsg(data?.error || 'Signature verification failed on server.');
            return;
          }
          onOrderUpdated(data.order);
          onPaymentCaptured({
            order: data.order,
            invoice: data.invoice,
            invoices: data.invoices,
            totalOutstandingInr: data.totalOutstandingInr,
          });
          setStep('success');
        } catch {
          setStep('failed');
          setErrorMsg('Network error while verifying Razorpay signature.');
        } finally {
          setSdkLaunching(false);
        }
      },
      modal: {
        ondismiss: () => setSdkLaunching(false),
      },
    });
    rzp.on('payment.failed', (resp) => {
      setSdkLaunching(false);
      setStep('failed');
      setErrorMsg(resp?.error?.description || 'Razorpay payment failed.');
    });
    rzp.open();
  };

  const handleSendOtp = async () => {
    if (!order) return;
    const cleanPhone = phoneNumber.trim();
    if (!cleanPhone) {
      setErrorMsg('Please enter the mobile number where the 6-digit OTP should be sent.');
      return;
    }
    setOtpBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/payments/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: order.orderId,
          phoneNumber: cleanPhone,
          method,
          upiId: method === 'upi' ? upiId.trim() || undefined : undefined,
          methodDetail: getMethodDetail(),
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        challengeId?: string;
        order?: PaymentOrderRecord;
        toPhone?: string;
        maskedPhone?: string;
        deliveryChannel?: PaymentOtpDeliveryChannel;
        expiresInSecs?: number;
        demoSmsPreview?: DemoSmsPreview;
        error?: string;
      }>(res);
      if (!res.ok || !data?.ok || !data.challengeId) {
        setErrorMsg(data?.error || 'Could not send OTP to that phone number.');
        return;
      }
      if (data.order) onOrderUpdated(data.order);
      setOtpChallengeId(data.challengeId);
      setOtpTargetPhone(data.toPhone || cleanPhone);
      setOtpChannel(data.deliveryChannel || 'sandbox_demo');
      setOtpCountdown(data.expiresInSecs ?? 300);
      setOtpCode('');
      setLastSmsPreview(data.demoSmsPreview || null);
      if (data.demoSmsPreview) {
        onSmsPreview?.(data.demoSmsPreview);
      }
      setStep('otp');
      onNotify(
        data.deliveryChannel === 'sms_live'
          ? `Live SMS OTP sent to ${data.toPhone || cleanPhone}`
          : `DEMO SMS OTP sent to ${data.toPhone || cleanPhone}`,
      );
    } catch {
      setErrorMsg('Network error sending OTP.');
    } finally {
      setOtpBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (!order) return;
    const cleanOtp = otpCode.replace(/\D/g, '').slice(0, 6);
    if (cleanOtp.length !== 6) {
      setErrorMsg('Please enter the exact 6-digit numeric OTP.');
      return;
    }
    setOtpBusy(true);
    setErrorMsg(null);
    setStep('processing');
    setProcessingText('Verifying 6-digit mobile OTP & HMAC-SHA256 signature…');

    try {
      const res = await fetch('/api/payments/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: order.orderId,
          challengeId: otpChallengeId || undefined,
          otp: cleanOtp,
        }),
      });
      const data = await readJsonSafe<{
        confirmed?: boolean;
        order?: PaymentOrderRecord;
        invoice?: KhataInvoice;
        invoices?: KhataInvoice[];
        totalOutstandingInr?: number;
        locked?: boolean;
        error?: string;
      }>(res);
      if (!res.ok || !data?.order) {
        setErrorMsg(data?.error || 'Incorrect OTP. Please try again.');
        setStep(data?.locked ? 'select' : 'otp');
        return;
      }
      onOrderUpdated(data.order);
      if (data.confirmed && data.order.status === 'paid') {
        onPaymentCaptured({
          order: data.order,
          invoice: data.invoice,
          invoices: data.invoices,
          totalOutstandingInr: data.totalOutstandingInr,
        });
        setStep('success');
      } else {
        setErrorMsg(data.order.failureReason || 'Simulated bank decline after OTP check.');
        setStep('failed');
      }
    } catch {
      setErrorMsg('Network error verifying OTP.');
      setStep('otp');
    } finally {
      setOtpBusy(false);
    }
  };

  const handleDemoPay = async (outcome: 'success' | 'failed') => {
    if (!order) return;
    if (!order.demoNonce) {
      // Refresh order to obtain a fresh nonce
      const refresh = await fetch(`/api/payments/razorpay/order/${encodeURIComponent(order.orderId)}`);
      const refreshed = await readJsonSafe<{ order?: PaymentOrderRecord }>(refresh);
      if (refreshed?.order) {
        onOrderUpdated(refreshed.order);
      }
      setErrorMsg('Checkout session refreshed. Click Pay again to continue.');
      return;
    }

    const effectiveOutcome: 'success' | 'failed' =
      outcome === 'failed' || (method === 'upi' && upiId.trim().toLowerCase() === 'failure@razorpay')
        ? 'failed'
        : 'success';

    setErrorMsg(null);
    setStep('processing');
    setProcessingText(
      method === 'upi'
        ? 'Authorizing UPI intent on Razorpay sandbox…'
        : method === 'card'
        ? 'Completing 3DS demo authentication…'
        : method === 'netbanking'
        ? `Confirming ${bank} test debit…`
        : `Authorizing ${wallet} test checkout…`,
    );

    await new Promise((r) => setTimeout(r, 650));
    setProcessingText('Verifying HMAC-SHA256 signature on server…');

    try {
      const res = await fetch('/api/payments/razorpay/demo-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: order.orderId,
          demoNonce: order.demoNonce,
          method,
          methodDetail: getMethodDetail(),
          outcome: effectiveOutcome,
          failureReason:
            effectiveOutcome === 'failed'
              ? 'Simulated bank decline (Razorpay Test Mode). No invoice settled and zero amount charged.'
              : undefined,
        }),
      });
      const data = await readJsonSafe<{
        confirmed?: boolean;
        order?: PaymentOrderRecord;
        invoice?: KhataInvoice;
        invoices?: KhataInvoice[];
        totalOutstandingInr?: number;
        error?: string;
      }>(res);

      if (!res.ok || !data?.order) {
        setStep('failed');
        setErrorMsg(data?.error || 'Could not process demo payment.');
        return;
      }

      onOrderUpdated(data.order);
      if (data.confirmed && data.order.status === 'paid') {
        onPaymentCaptured({
          order: data.order,
          invoice: data.invoice,
          invoices: data.invoices,
          totalOutstandingInr: data.totalOutstandingInr,
        });
        setStep('success');
      } else {
        setErrorMsg(data.order.failureReason || 'Simulated payment failure.');
        setStep('failed');
      }
    } catch {
      setStep('failed');
      setErrorMsg('Network error reaching payment server.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/50 backdrop-blur-[2px] p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Razorpay Demo Checkout"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && step !== 'processing') onClose();
      }}
    >
      <div className="w-full max-w-[460px] max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col rounded-[14px] bg-white dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant shadow-2xl overflow-hidden">
        {/* Authentic Razorpay Navy Brand Header */}
        <div className="bg-[#072654] text-white px-5 py-4 shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-[8px] bg-[#133A73] border border-white/15 flex items-center justify-center font-headline text-[16px] font-bold tracking-tight shrink-0">
                RM
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="font-headline text-[15px] font-semibold truncate">
                    RestroMart AI
                  </h2>
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] bg-[#F59E0B]/20 border border-[#F59E0B]/50 font-mono text-[10px] font-semibold text-[#FDE68A] uppercase tracking-wider shrink-0">
                    {order?.mode === 'razorpay_sdk' ? 'Razorpay Live SDK' : 'Test Mode · Demo'}
                  </span>
                </div>
                <p className="font-body text-[12px] text-white/75 truncate mt-0.5">
                  {order ? `Paying ${order.vendorName}` : 'Loading checkout…'}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={step === 'processing'}
              onClick={onClose}
              aria-label="Close Razorpay checkout"
              className="p-1 rounded-[6px] text-white/75 hover:text-white hover:bg-white/10 disabled:opacity-40 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>

          {order && (
            <div className="mt-3.5 pt-3 border-t border-white/15 flex items-end justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[10px] uppercase tracking-wider text-white/60">
                  Order · {order.orderId}
                </p>
                <p className="font-body text-[12px] text-white/90 truncate mt-0.5">
                  {order.description}
                </p>
              </div>
              <div className="text-right shrink-0">
                <span className="font-mono text-[22px] font-semibold tabular-nums leading-none">
                  ₹{order.amountInr.toLocaleString('en-IN')}
                </span>
                <p className="font-mono text-[10px] text-white/60 mt-0.5">INR · 0% fee</p>
              </div>
            </div>
          )}
        </div>

        {/* Shareable Payment URL Strip */}
        {order && (
          <div className="px-5 py-2 bg-[#F1F5FA] dark:bg-dark-surface-container border-b border-light-outline-variant dark:border-dark-outline-variant flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="material-symbols-outlined text-[15px] text-[#0B5ED7] shrink-0" aria-hidden="true">
                link
              </span>
              <span className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
                {shareUrl}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void copyText(shareUrl, 'payment URL')}
              className="px-2 py-0.5 rounded-[5px] border border-light-outline-variant dark:border-dark-outline-variant bg-white dark:bg-dark-surface font-label text-[11px] text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container cursor-pointer shrink-0"
            >
              Copy URL
            </button>
          </div>
        )}

        {/* Body */}
        <div className="px-5 py-4 flex-1 min-h-0 overflow-y-auto thin-scroll flex flex-col gap-4">
          {loading || !order ? (
            <div className="py-10 text-center flex flex-col items-center gap-3">
              <span className="w-8 h-8 rounded-full border-2 border-[#0B5ED7] border-t-transparent animate-spin" />
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Creating Razorpay checkout order…
              </p>
            </div>
          ) : step === 'otp' ? (
            <div className="py-2 flex flex-col gap-4">
              <div className="rounded-[10px] border border-[#0B5ED7]/30 bg-[#0B5ED7]/6 p-3.5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px] text-[#0B5ED7]" aria-hidden="true">
                      sms
                    </span>
                    <span className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-[#0B5ED7]">
                      {otpChannel === 'sms_live' ? 'Live SMS OTP Sent' : 'Demo SMS OTP Sent'}
                    </span>
                  </div>
                  <p className="font-body text-[12.5px] text-light-on-surface dark:text-dark-on-surface mt-1">
                    Enter the 6-digit OTP sent to{' '}
                    <strong className="font-mono">{otpTargetPhone}</strong>
                  </p>
                  <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant mt-0.5 truncate">
                    {method === 'upi' ? `UPI · ${upiId.trim() || 'auto'}` : getMethodDetail()} · Expires in{' '}
                    {String(Math.floor(otpCountdown / 60)).padStart(2, '0')}:
                    {String(otpCountdown % 60).padStart(2, '0')}
                  </p>
                </div>
                {lastSmsPreview && onSmsPreview && (
                  <button
                    type="button"
                    onClick={() => onSmsPreview(lastSmsPreview)}
                    className="px-2.5 py-1 rounded-[6px] border border-[#0B5ED7]/35 bg-white dark:bg-dark-surface font-label text-[11px] text-[#0B5ED7] hover:bg-[#0B5ED7]/10 cursor-pointer shrink-0"
                  >
                    Show SMS
                  </button>
                )}
              </div>

              {errorMsg && (
                <div className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-300">
                  {errorMsg}
                </div>
              )}

              <label className="flex flex-col gap-1.5">
                <span className="font-label text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  6-Digit Authorization OTP
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoFocus
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && otpCode.length === 6 && !otpBusy) {
                      void handleVerifyOtp();
                    }
                  }}
                  placeholder="• • • • • •"
                  className="w-full h-12 rounded-[10px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-4 font-mono text-[22px] tracking-[0.45em] text-center text-light-on-surface dark:text-dark-on-surface focus:outline-none focus:ring-2 focus:ring-[#0B5ED7]/45"
                />
              </label>

              <button
                type="button"
                disabled={otpBusy || otpCode.length !== 6}
                onClick={() => void handleVerifyOtp()}
                className="w-full h-10 rounded-[8px] bg-[#0B5ED7] hover:bg-[#094DB2] disabled:opacity-55 text-white font-label text-label-lg flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <RazorpayMark />
                <span>
                  {otpBusy
                    ? 'Verifying OTP…'
                    : `Verify OTP & Pay ₹${order.amountInr.toLocaleString('en-IN')}`}
                </span>
              </button>

              <div className="flex items-center justify-between text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                <button
                  type="button"
                  disabled={otpBusy}
                  onClick={() => void handleSendOtp()}
                  className="font-label text-[#0B5ED7] hover:underline disabled:opacity-50 cursor-pointer"
                >
                  Resend OTP
                </button>
                <button
                  type="button"
                  disabled={otpBusy}
                  onClick={() => {
                    setErrorMsg(null);
                    setStep('select');
                  }}
                  className="font-label hover:underline cursor-pointer"
                >
                  Change mobile number
                </button>
              </div>
            </div>
          ) : step === 'processing' ? (
            <div className="py-12 text-center flex flex-col items-center gap-3">
              <div className="w-12 h-12 rounded-[10px] bg-[#072654] text-white flex items-center justify-center">
                <span className="w-6 h-6 rounded-full border-2 border-[#3395FF] border-t-transparent animate-spin" />
              </div>
              <p className="font-title text-body-md font-medium text-light-on-surface dark:text-dark-on-surface">
                {processingText}
              </p>
              <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline">
                Do not close this window · {order.orderId}
              </p>
            </div>
          ) : step === 'success' ? (
            <div className="py-2 flex flex-col gap-4">
              <div className="rounded-[10px] border border-emerald-500/35 bg-emerald-500/10 p-4 flex items-start gap-3">
                <span className="material-symbols-outlined text-[26px] text-emerald-600 dark:text-emerald-400 shrink-0">
                  verified
                </span>
                <div className="min-w-0">
                  <p className="font-title text-body-md font-semibold text-light-on-surface dark:text-dark-on-surface">
                    Payment Successful {order.mode === 'demo' ? '(Demo)' : ''}
                  </p>
                  <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant mt-0.5">
                    {order.invoiceId
                      ? `Invoice ${order.invoiceId} settled and verified via HMAC-SHA256.`
                      : 'Demo payment captured and verified via HMAC-SHA256.'}
                  </p>
                </div>
              </div>

              <dl className="rounded-[10px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface divide-y divide-light-outline-variant dark:divide-dark-outline-variant text-[12px]">
                <div className="px-3.5 py-2 flex items-center justify-between gap-2">
                  <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Amount paid</dt>
                  <dd className="font-mono font-semibold text-light-on-surface dark:text-dark-on-surface tabular-nums">
                    ₹{order.amountInr.toLocaleString('en-IN')}.00
                  </dd>
                </div>
                <div className="px-3.5 py-2 flex items-center justify-between gap-2">
                  <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Payment ID</dt>
                  <dd className="font-mono text-light-on-surface dark:text-dark-on-surface">
                    {order.razorpayPaymentId || '—'}
                  </dd>
                </div>
                <div className="px-3.5 py-2 flex items-center justify-between gap-2">
                  <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Order ID</dt>
                  <dd className="font-mono text-light-on-surface dark:text-dark-on-surface">{order.orderId}</dd>
                </div>
                <div className="px-3.5 py-2 flex items-center justify-between gap-2">
                  <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">UTR Reference</dt>
                  <dd className="font-mono text-light-on-surface dark:text-dark-on-surface">
                    {order.utrRef || '—'}
                  </dd>
                </div>
                <div className="px-3.5 py-2 flex items-center justify-between gap-2">
                  <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Method</dt>
                  <dd className="font-body text-light-on-surface dark:text-dark-on-surface">
                    {order.methodLabel || 'UPI'}
                  </dd>
                </div>
                <div className="px-3.5 py-2 flex items-center justify-between gap-2">
                  <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Signature check</dt>
                  <dd className="font-mono text-emerald-700 dark:text-emerald-400">
                    HMAC-SHA256 Verified
                  </dd>
                </div>
              </dl>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      `RestroMart Razorpay Receipt (${order.mode === 'demo' ? 'DEMO' : 'TEST'})\nAmount: ₹${order.amountInr}\nVendor: ${order.vendorName}\nPayment ID: ${order.razorpayPaymentId}\nOrder ID: ${order.orderId}\nUTR: ${order.utrRef}`,
                      'payment receipt',
                    )
                  }
                  className="flex-1 h-9 rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container cursor-pointer"
                >
                  Copy receipt
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 h-9 rounded-[8px] bg-[#072654] text-white font-label text-label-sm hover:bg-[#0B3472] cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          ) : step === 'failed' ? (
            <div className="py-2 flex flex-col gap-4">
              <div className="rounded-[10px] border border-red-500/35 bg-red-500/10 p-4 flex items-start gap-3">
                <span className="material-symbols-outlined text-[24px] text-red-600 dark:text-red-400 shrink-0">
                  error
                </span>
                <div className="min-w-0">
                  <p className="font-title text-body-md font-semibold text-light-on-surface dark:text-dark-on-surface">
                    Payment Failed — Not Charged
                  </p>
                  <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant mt-0.5">
                    {errorMsg || 'Bank declined this simulated payment. Invoice remains due.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 h-9 rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setStep('select');
                  }}
                  className="flex-1 h-9 rounded-[8px] bg-[#0B5ED7] text-white font-label text-label-sm hover:opacity-95 cursor-pointer"
                >
                  Retry payment
                </button>
              </div>
            </div>
          ) : order.mode === 'razorpay_sdk' ? (
            <div className="py-2 flex flex-col gap-4">
              {errorMsg && (
                <div className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-300">
                  {errorMsg}
                </div>
              )}
              <div className="rounded-[10px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface p-4 text-[13px] flex flex-col gap-1.5">
                <p className="font-title font-medium text-light-on-surface dark:text-dark-on-surface">
                  Razorpay API Keys Connected
                </p>
                <p className="font-body text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  Order <code className="font-mono text-[11px]">{order.orderId}</code> is created on Razorpay. Click below to open the official Razorpay Checkout widget.
                </p>
              </div>
              <button
                type="button"
                disabled={sdkLaunching}
                onClick={() => void handleLaunchLiveSdk()}
                className="w-full h-10 rounded-[8px] bg-[#0B5ED7] text-white font-label text-label-lg hover:opacity-95 disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
              >
                <RazorpayMark />
                <span>
                  {sdkLaunching
                    ? 'Opening Razorpay…'
                    : `Pay ₹${order.amountInr.toLocaleString('en-IN')} via Razorpay`}
                </span>
              </button>
            </div>
          ) : (
            <>
              <div className="rounded-[8px] border border-[#0B5ED7]/25 bg-[#0B5ED7]/6 px-3 py-2 text-[11.5px] font-body text-light-on-surface-variant dark:text-dark-on-surface-variant">
                <strong className="text-light-on-surface dark:text-dark-on-surface">Demo showcase checkout:</strong>{' '}
                No real money is charged. Use any method below to simulate a verified Razorpay payment or decline.
              </div>

              {errorMsg && (
                <div className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-300">
                  {errorMsg}
                </div>
              )}

              {/* Payment Method Selector */}
              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    { id: 'upi', label: 'UPI / QR', icon: 'qr_code_2' },
                    { id: 'card', label: 'Card', icon: 'credit_card' },
                    { id: 'netbanking', label: 'Bank', icon: 'account_balance' },
                    { id: 'wallet', label: 'Wallet', icon: 'account_balance_wallet' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMethod(m.id)}
                    className={`py-2 px-1 rounded-[8px] border flex flex-col items-center gap-1 transition-colors cursor-pointer ${
                      method === m.id
                        ? 'border-[#0B5ED7] bg-[#0B5ED7]/8 text-[#072654] dark:text-[#7BB4FF]'
                        : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                      {m.icon}
                    </span>
                    <span className="font-label text-[11px]">{m.label}</span>
                  </button>
                ))}
              </div>

              {/* Method Panel: UPI / QR */}
              {method === 'upi' && (
                <div className="flex flex-col gap-3">
                  <div className="rounded-[10px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface p-3 flex items-center gap-3.5">
                    <DemoUpiQr seed={`${order.orderId}:${order.vendorUpi}:${order.amountInr}`} />
                    <div className="min-w-0 flex flex-col gap-1">
                      <span className="font-label text-[11px] uppercase tracking-wider text-[#0B5ED7]">
                        Scan Demo QR
                      </span>
                      <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        Payable to <strong className="text-light-on-surface dark:text-dark-on-surface">{order.vendorName}</strong>
                      </p>
                      <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline truncate">
                        {order.vendorUpi}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {UPI_APPS.map((app) => (
                      <button
                        key={app.id}
                        type="button"
                        onClick={() => setUpiId(app.handle)}
                        className={`px-3 py-2 rounded-[8px] border text-left font-label text-[12px] transition-colors cursor-pointer ${
                          upiId === app.handle
                            ? 'border-[#0B5ED7] bg-[#0B5ED7]/8 text-light-on-surface dark:text-dark-on-surface'
                            : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low'
                        }`}
                      >
                        {app.label}
                      </button>
                    ))}
                  </div>

                  <label className="flex flex-col gap-1">
                    <span className="font-label text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      UPI ID / VPA (use <code className="font-mono">success@razorpay</code> or <code className="font-mono">failure@razorpay</code>)
                    </span>
                    <input
                      type="text"
                      value={upiId}
                      onChange={(e) => setUpiId(e.target.value)}
                      placeholder="success@razorpay"
                      className="w-full rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-3 py-2 font-mono text-[12px] text-light-on-surface dark:text-dark-on-surface focus:outline-none focus:ring-2 focus:ring-[#0B5ED7]/35"
                    />
                  </label>
                </div>
              )}

              {/* Method Panel: Test Card (Never accepts or transmits real PAN/CVV) */}
              {method === 'card' && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        { brand: 'Visa', last4: '1111' },
                        { brand: 'Mastercard', last4: '5454' },
                        { brand: 'RuPay', last4: '9001' },
                      ] as const
                    ).map((preset) => (
                      <button
                        key={preset.brand}
                        type="button"
                        onClick={() => {
                          setCardBrand(preset.brand);
                          setCardLast4(preset.last4);
                        }}
                        className={`flex-1 py-1.5 px-2 rounded-[7px] border font-label text-[11px] cursor-pointer ${
                          cardBrand === preset.brand
                            ? 'border-[#0B5ED7] bg-[#0B5ED7]/8 text-light-on-surface dark:text-dark-on-surface'
                            : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant'
                        }`}
                      >
                        {preset.brand} · {preset.last4}
                      </button>
                    ))}
                  </div>
                  <div className="rounded-[10px] border border-light-outline-variant dark:border-dark-outline-variant bg-[#0B2D63] text-white p-3.5 flex flex-col gap-2">
                    <div className="flex items-center justify-between text-[11px] font-mono text-white/75">
                      <span>RAZORPAY TEST CARD</span>
                      <span>{cardBrand.toUpperCase()}</span>
                    </div>
                    <p className="font-mono text-[16px] tracking-widest">
                      {cardBrand === 'Visa' ? '4111' : cardBrand === 'Mastercard' ? '5555' : '6070'} •••• •••• {cardLast4}
                    </p>
                    <div className="flex items-center justify-between text-[11px] font-mono text-white/80">
                      <span className="truncate max-w-[200px]">{cardHolder.toUpperCase()}</span>
                      <span>EXP {cardExpiry}</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="font-label text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        Cardholder label
                      </span>
                      <input
                        type="text"
                        value={cardHolder}
                        onChange={(e) => setCardHolder(e.target.value)}
                        className="rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-2.5 py-1.5 text-[12px] text-light-on-surface dark:text-dark-on-surface"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="font-label text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        Test expiry
                      </span>
                      <input
                        type="text"
                        value={cardExpiry}
                        onChange={(e) => setCardExpiry(e.target.value.slice(0, 5))}
                        className="rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-2.5 py-1.5 font-mono text-[12px] text-light-on-surface dark:text-dark-on-surface"
                      />
                    </label>
                  </div>
                  <p className="font-body text-[11px] text-light-outline dark:text-dark-outline">
                    Do not enter real card details—this sandbox uses preset test cards only.
                  </p>
                </div>
              )}

              {/* Method Panel: Netbanking */}
              {method === 'netbanking' && (
                <div className="grid grid-cols-2 gap-2">
                  {BANKS.map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBank(b)}
                      className={`px-3 py-2.5 rounded-[8px] border text-left font-label text-[12px] cursor-pointer ${
                        bank === b
                          ? 'border-[#0B5ED7] bg-[#0B5ED7]/8 text-light-on-surface dark:text-dark-on-surface'
                          : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low'
                      }`}
                    >
                      {b}
                    </button>
                  ))}
                </div>
              )}

              {/* Method Panel: Wallets */}
              {method === 'wallet' && (
                <div className="grid grid-cols-2 gap-2">
                  {WALLETS.map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setWallet(w)}
                      className={`px-3 py-2.5 rounded-[8px] border text-left font-label text-[12px] cursor-pointer ${
                        wallet === w
                          ? 'border-[#0B5ED7] bg-[#0B5ED7]/8 text-light-on-surface dark:text-dark-on-surface'
                          : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              )}

              {/* Linked Mobile Number for 6-Digit SMS OTP */}
              <label className="flex flex-col gap-1 pt-1 border-t border-light-outline-variant dark:border-dark-outline-variant">
                <span className="font-label text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant flex items-center justify-between">
                  <span>Mobile number for OTP verification *</span>
                  <span className="font-mono text-[10px] text-[#0B5ED7]">6-digit SMS OTP</span>
                </span>
                <input
                  type="tel"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-3 py-2 font-mono text-[12.5px] text-light-on-surface dark:text-dark-on-surface focus:outline-none focus:ring-2 focus:ring-[#0B5ED7]/35"
                />
              </label>

              {/* Primary OTP Pay & Demo Failure Buttons */}
              <div className="flex flex-col gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={otpBusy}
                  onClick={() => void handleSendOtp()}
                  className="w-full h-10 rounded-[8px] bg-[#0B5ED7] hover:bg-[#094DB2] disabled:opacity-60 text-white font-label text-label-lg flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <RazorpayMark />
                  <span>
                    {otpBusy
                      ? 'Sending OTP…'
                      : `Send OTP & Pay ₹${order.amountInr.toLocaleString('en-IN')}`}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={otpBusy}
                  onClick={() => void handleDemoPay('failed')}
                  className="w-full h-8 rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container font-label text-[11.5px] cursor-pointer"
                >
                  Simulate Bank Failure (Demo Recovery)
                </button>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-2.5 border-t border-light-outline-variant dark:border-dark-outline-variant bg-[#F8FAFC] dark:bg-dark-surface flex items-center justify-between text-[11px] text-light-outline dark:text-dark-outline shrink-0">
          <span className="inline-flex items-center gap-1.5 font-label">
            <span className="material-symbols-outlined text-[14px] text-[#0B5ED7]" aria-hidden="true">
              lock
            </span>
            Secured by <strong className="text-[#072654] dark:text-dark-on-surface">Razorpay</strong>
          </span>
          <span className="font-mono text-[10px]">
            {order?.mode === 'razorpay_sdk' ? 'PCI-DSS · Live SDK' : 'SANDBOX DEMO'}
          </span>
        </div>
      </div>
    </div>
  );
}
