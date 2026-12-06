import { useEffect, useState } from 'react';
import type {
  BookingCardData,
  BookingsListCardData,
  DealChatCardData,
  DemoSmsPreview,
  HandoverPinCardData,
  HandoffCardData,
  IdentityVerifyCardData,
  InlineCardData,
  KbCitationCardData,
  KhataCardData,
  KhataInvoice,
  MandiQuoteItem,
  MandiRatesCardData,
  McpResultCardData,
  PaymentMethodKind,
  PaymentOrderRecord,
  PaymentOtpCardData,
  PollsListCardData,
  SosPollCardData,
  TicketsListCardData,
  TimeoutRecoveryCardData,
} from '../types/procurement';

export interface ActionCardProps {
  card: InlineCardData;
  onUpdateCard: (updated: InlineCardData) => void;
  onBroadcastSos: (poll: SosPollCardData) => Promise<void>;
  onAcceptSosBid: (pollId: string, bidId: string) => Promise<void>;
  onSettleKhata: (invoiceId: string) => Promise<void>;
  onVerifyPin: (orderId: string, pin: string) => Promise<{ verified: boolean; reason?: string; verifiedAt?: string }>;
  onConfirmDealChat: (deal: DealChatCardData) => Promise<void>;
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
  onQuickPrompt: (prompt: string) => void;
  onNotify: (msg: string) => void;
}

function formatCountdown(expiresAt?: string, fallbackMins = 30): string {
  if (!expiresAt) return `${String(fallbackMins).padStart(2, '0')}:00`;
  const diffSec = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function SosPollCard({
  card,
  onUpdateCard,
  onBroadcastSos,
  onAcceptSosBid,
  onNotify,
}: {
  card: SosPollCardData;
  onUpdateCard: (updated: SosPollCardData) => void;
  onBroadcastSos: (poll: SosPollCardData) => Promise<void>;
  onAcceptSosBid: (pollId: string, bidId: string) => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [editQty, setEditQty] = useState(String(card.quantity));
  const [editPrice, setEditPrice] = useState(card.targetPrice.toFixed(2));
  const [isBusy, setIsBusy] = useState(false);
  const [acceptingBidId, setAcceptingBidId] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(() => formatCountdown(card.expiresAt, card.ttlMinutes));

  useEffect(() => {
    setEditQty(String(card.quantity));
    setEditPrice(card.targetPrice.toFixed(2));
  }, [card.quantity, card.targetPrice]);

  useEffect(() => {
    if (card.status !== 'live') return;
    setRemaining(formatCountdown(card.expiresAt, card.ttlMinutes));
    const interval = setInterval(() => {
      setRemaining(formatCountdown(card.expiresAt, card.ttlMinutes));
    }, 1000);
    return () => clearInterval(interval);
  }, [card.status, card.expiresAt, card.ttlMinutes]);

  const handleSaveEdit = () => {
    const qty = Math.max(1, Math.round(Number(editQty) || card.quantity));
    const price = Math.max(0.5, Math.round((Number(editPrice) || card.targetPrice) * 100) / 100);
    onUpdateCard({ ...card, quantity: qty, targetPrice: price });
    setIsEditing(false);
    onNotify(`Updated SOS target: ${qty} ${card.unit} ${card.item} at ₹${price.toFixed(2)}/${card.unit}`);
  };

  if (card.status === 'accepted') {
    const winningBid = card.bids.find((b) => b.id === card.acceptedBidId) || card.bids[0];
    const totalInr = winningBid ? Math.round(winningBid.pricePerUnit * card.quantity) : 0;
    return (
      <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
        <header className="flex items-start justify-between gap-2 mb-2">
          <div>
            <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
              Dispatch Confirmed
            </h3>
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
              {card.orderId} · {winningBid?.vendorName} · ETA {winningBid?.etaMins} mins
            </p>
          </div>
          <span className="px-2 py-0.5 rounded-full bg-light-surface-container dark:bg-dark-surface-container text-status-online font-label text-label-sm shrink-0">
            Dispatched
          </span>
        </header>
        <div className="flex items-center justify-between gap-3 pt-2 border-t border-light-outline-variant dark:border-dark-outline-variant">
          <div className="text-body-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
            {card.quantity} {card.unit} {card.item} ·{' '}
            <span className="font-mono text-mono-sm font-medium">₹{totalInr.toLocaleString('en-IN')}</span>
          </div>
          <div className="text-right">
            <span className="block font-label text-[11px] text-light-outline dark:text-dark-outline">
              Handover PIN
            </span>
            <span className="font-mono text-title-sm tracking-widest text-light-on-surface dark:text-dark-on-surface tabular-nums">
              {card.handoverPin}
            </span>
          </div>
        </div>
      </article>
    );
  }

  if (card.status === 'live') {
    return (
      <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
        <header className="flex items-center justify-between gap-2 mb-1">
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            Urgent SOS Poll Live
          </h3>
          <span className="px-2 py-0.5 rounded-full bg-light-surface-container dark:bg-dark-surface-container text-status-online font-label text-label-sm shrink-0">
            Active
          </span>
        </header>
        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
          Broadcasted to {card.matchedVendors} Instant Dispatch vendors in {card.locality}.{' '}
          {card.bids.length === 0
            ? 'Awaiting SSE bids'
            : `${card.bids.length} live quote${card.bids.length > 1 ? 's' : ''} received`}{' '}
          ({remaining} remaining).
        </p>

        {card.bids.length > 0 && (
          <div className="mt-3 pt-3 border-t border-light-outline-variant dark:border-dark-outline-variant flex flex-col gap-2">
            {card.bids.map((bid) => (
              <div key={bid.id} className="flex items-center justify-between gap-3 py-1.5">
                <div className="min-w-0">
                  <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface truncate">
                    {bid.vendorName}
                  </p>
                  <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                    ₹{bid.pricePerUnit.toFixed(2)}/{card.unit} · {bid.distanceKm} km · {bid.etaMins} min ETA
                  </p>
                </div>
                <button
                  type="button"
                  disabled={acceptingBidId !== null}
                  onClick={async () => {
                    setAcceptingBidId(bid.id);
                    try {
                      await onAcceptSosBid(card.pollId, bid.id);
                    } finally {
                      setAcceptingBidId(null);
                    }
                  }}
                  className="shrink-0 px-3 py-1 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
                >
                  {acceptingBidId === bid.id ? 'Locking…' : 'Accept bid'}
                </button>
              </div>
            ))}
          </div>
        )}
      </article>
    );
  }

  return (
    <article
      id="sos-confirm-card"
      className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4"
    >
      <header className="flex items-start justify-between gap-2 mb-1">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            Confirm Urgent SOS Poll
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.radiusLabel} {card.locality} • {card.ttlMinutes} min TTL
          </p>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container font-label text-label-sm shrink-0">
          SOS
        </span>
      </header>

      {isEditing ? (
        <div className="my-3 grid grid-cols-2 gap-2.5">
          <label className="flex flex-col gap-1">
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Quantity ({card.unit})
            </span>
            <input
              type="number"
              min={1}
              value={editQty}
              onChange={(e) => setEditQty(e.target.value)}
              className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-2.5 py-1.5 font-mono text-body-sm text-light-on-surface dark:text-dark-on-surface tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Target (₹/{card.unit})
            </span>
            <input
              type="number"
              min={0.5}
              step={0.1}
              value={editPrice}
              onChange={(e) => setEditPrice(e.target.value)}
              className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-2.5 py-1.5 font-mono text-body-sm text-light-on-surface dark:text-dark-on-surface tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
          </label>
        </div>
      ) : (
        <div className="mb-4">
          <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface text-pretty tabular-nums">
            Broadcast requirement for {card.quantity} {card.item} (₹{card.targetPrice.toFixed(2)}/{card.unit} target) to Instant Dispatch suppliers.
          </p>
        </div>
      )}

      <footer className="flex flex-wrap items-center gap-2">
        {isEditing ? (
          <>
            <button
              type="button"
              onClick={handleSaveEdit}
              className="inline-flex items-center justify-center px-4 py-1.5 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-opacity cursor-pointer"
            >
              <span className="font-label text-label-sm">Save qty</span>
            </button>
            <button
              type="button"
              onClick={() => setIsEditing(false)}
              className="inline-flex items-center justify-center px-4 py-1.5 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors cursor-pointer"
            >
              <span className="font-label text-label-sm">Cancel</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={isBusy}
              onClick={async () => {
                setIsBusy(true);
                try {
                  await onBroadcastSos(card);
                } finally {
                  setIsBusy(false);
                }
              }}
              className="inline-flex items-center justify-center px-4 py-1.5 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-60 transition-opacity cursor-pointer"
            >
              <span className="font-label text-label-sm">
                {isBusy ? 'Broadcasting…' : 'Broadcast SOS'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setIsEditing(true)}
              className="inline-flex items-center justify-center px-4 py-1.5 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors cursor-pointer"
            >
              <span className="font-label text-label-sm">Edit qty</span>
            </button>
          </>
        )}
      </footer>
    </article>
  );
}

function IdentityVerifyCard({
  card,
  onUpdateCard,
  onVerifyIdentity,
  onQuickPrompt,
}: {
  card: IdentityVerifyCardData;
  onUpdateCard: (updated: IdentityVerifyCardData) => void;
  onVerifyIdentity: (code: string) => Promise<{ verified: boolean; message: string; verifiedAt?: string }>;
  onQuickPrompt: (prompt: string) => void;
}) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submitCode = async (val: string) => {
    if (val.length !== 4) {
      setErr('Enter 4-digit account PIN (2408) or mobile last-4 (8842).');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await onVerifyIdentity(val);
      if (res.verified) {
        onUpdateCard({ ...card, status: 'verified', verifiedAt: res.verifiedAt || 'Just now' });
        if (card.pendingActionPrompt) {
          onQuickPrompt(card.pendingActionPrompt);
        }
      } else {
        setErr(res.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-1.5">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            Caller Identity Verification
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.buyerId} · Mobile {card.phoneLast4Hint}
          </p>
        </div>
        <span
          className={`font-label text-label-sm shrink-0 ${
            card.status === 'verified' ? 'text-status-online' : 'text-architect-blue'
          }`}
        >
          {card.status === 'verified' ? 'Verified' : 'Required'}
        </span>
      </header>
      <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface mb-3">
        {card.reason}
      </p>

      {card.status === 'verified' ? (
        <p className="font-mono text-mono-sm text-status-online tabular-nums">
          Identity verified at {card.verifiedAt} · Record mutations unlocked for this session.
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitCode(code);
          }}
          className="flex flex-col gap-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="PIN or last-4"
              aria-label="4-digit verification code"
              className="w-32 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-3 py-1.5 font-mono text-body-sm tracking-widest text-light-on-surface dark:text-dark-on-surface tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {busy ? 'Checking…' : 'Verify'}
            </button>
          </div>
          <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline tabular-nums">
            Sandbox PIN: 2408 or mobile last-4: 8842
          </p>
          {err && <p className="font-body text-[12px] text-light-error dark:text-dark-error">{err}</p>}
        </form>
      )}
    </article>
  );
}

function BookingCard({
  card,
  onUpdateCard,
  onBookSlotDirect,
  onConfirmCancelBooking,
  onQuickPrompt,
}: {
  card: BookingCardData;
  onUpdateCard: (updated: BookingCardData) => void;
  onBookSlotDirect: ActionCardProps['onBookSlotDirect'];
  onConfirmCancelBooking: ActionCardProps['onConfirmCancelBooking'];
  onQuickPrompt: (prompt: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);

  if (card.mode === 'confirmed' || card.mode === 'rescheduled' || card.mode === 'cancelled') {
    const b = card.booking;
    if (!b) return null;
    const isCancelled = card.mode === 'cancelled';
    return (
      <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
        <header className="flex items-start justify-between gap-2 mb-1.5">
          <div>
            <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
              {card.mode === 'confirmed'
                ? 'Delivery Booking Confirmed'
                : card.mode === 'rescheduled'
                ? 'Booking Rescheduled'
                : 'Booking Cancelled'}
            </h3>
            <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
              {b.bookingId} · Receipt {b.receiptId}
            </p>
          </div>
          <span
            className={`font-label text-label-sm shrink-0 ${
              isCancelled ? 'text-light-error dark:text-dark-error' : 'text-status-online'
            }`}
          >
            {isCancelled ? 'Cancelled' : 'DB Verified'}
          </span>
        </header>
        <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
          {b.quantity} {b.unit} {b.item} · {b.vendorName} · ₹{b.totalInr.toLocaleString('en-IN')}
        </p>
        <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant mt-0.5 tabular-nums">
          {card.message || b.slotLabel}
        </p>
        {!isCancelled && (
          <footer className="flex flex-wrap items-center gap-2 mt-3 pt-2.5 border-t border-light-outline-variant dark:border-dark-outline-variant">
            <button
              type="button"
              onClick={() => onQuickPrompt(`Reschedule ${b.bookingId} to tomorrow 10 AM`)}
              className="px-3 py-1 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
            >
              Reschedule
            </button>
            <button
              type="button"
              onClick={() => onQuickPrompt(`Cancel booking ${b.bookingId}`)}
              className="px-3 py-1 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-label text-label-sm text-light-error dark:text-dark-error hover:bg-light-error-container/30 cursor-pointer"
            >
              Cancel order
            </button>
          </footer>
        )}
      </article>
    );
  }

  if (card.mode === 'confirm_cancel' && card.booking) {
    const b = card.booking;
    return (
      <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
        <header className="flex items-start justify-between gap-2 mb-1">
          <div>
            <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
              Confirm Order Cancellation
            </h3>
            <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
              {b.bookingId} · {b.slotLabel}
            </p>
          </div>
          <span className="font-label text-label-sm text-light-error dark:text-dark-error shrink-0">
            Not cancelled yet
          </span>
        </header>
        <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface mb-3 tabular-nums">
          Cancel {b.quantity} {b.unit} {b.item} (₹{b.totalInr.toLocaleString('en-IN')}) with {b.vendorName}? Slot bay will be released immediately.
        </p>
        <footer className="flex items-center gap-2">
          <button
            type="button"
            disabled={busyId !== null}
            onClick={async () => {
              setBusyId(b.bookingId);
              try {
                const updated = await onConfirmCancelBooking(b.bookingId);
                if (updated) onUpdateCard(updated);
              } finally {
                setBusyId(null);
              }
            }}
            className="px-4 py-1.5 rounded-full bg-light-error text-light-on-error font-label text-label-sm hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {busyId ? 'Cancelling…' : 'Confirm cancel'}
          </button>
          <button
            type="button"
            onClick={() => onUpdateCard({ ...card, mode: 'confirmed', message: 'Kept active booking.' })}
            className="px-4 py-1.5 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-label text-label-sm text-light-on-surface dark:text-dark-on-surface cursor-pointer"
          >
            Keep booking
          </button>
        </footer>
      </article>
    );
  }

  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-1.5">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            {card.mode === 'slot_conflict' ? 'Slot Unavailable — Pick Alternate' : `Delivery Slots · ${card.locality}`}
          </h3>
          {card.requestedSlotLabel && (
            <p className="font-body text-[12px] text-light-error dark:text-dark-error">
              {card.requestedSlotLabel} filled before commit · Not confirmed
            </p>
          )}
        </div>
        {card.mode === 'slot_conflict' && (
          <span className="font-label text-label-sm text-accent shrink-0">Conflict</span>
        )}
      </header>
      {card.message && (
        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant mb-2.5">
          {card.message}
        </p>
      )}
      <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
        {(card.availableSlots || []).map((slot) => (
          <div key={slot.id} className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-2">
            <div>
              <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                {slot.label}
              </p>
              <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline tabular-nums">
                {slot.id} · {slot.status === 'available' ? `${slot.capacityLeft} bays open` : 'Full'}
              </p>
            </div>
            {slot.status === 'available' ? (
              <button
                type="button"
                disabled={busyId !== null}
                onClick={async () => {
                  if (card.item && card.quantity) {
                    setBusyId(slot.id);
                    try {
                      const booked = await onBookSlotDirect({
                        item: card.item,
                        quantity: card.quantity,
                        unit: card.unit || 'kg',
                        slotId: slot.id,
                        locality: card.locality,
                      });
                      if (booked) onUpdateCard(booked);
                    } finally {
                      setBusyId(null);
                    }
                  } else {
                    onQuickPrompt(`Book 25 kg Hybrid Tomatoes for ${slot.id}`);
                  }
                }}
                className="px-3 py-1 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
              >
                {busyId === slot.id ? 'Booking…' : 'Book slot'}
              </button>
            ) : (
              <span className="font-label text-label-sm text-light-outline dark:text-dark-outline">Full</span>
            )}
          </div>
        ))}
      </div>
    </article>
  );
}

function KbCitationCard({
  card,
  onEscalateHuman,
}: {
  card: KbCitationCardData;
  onEscalateHuman: (reason: string, summary: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-1.5">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            {card.found ? 'Grounded Knowledge Base Source' : 'Outside Approved Knowledge Base'}
          </h3>
          <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.found
              ? `${card.articles.length} verified citation${card.articles.length > 1 ? 's' : ''} · ${Math.round(card.confidence * 100)}% match`
              : 'No approved policy covers this query · Abstained safely'}
          </p>
        </div>
        <span
          className={`font-label text-label-sm shrink-0 ${
            card.found ? 'text-light-tertiary dark:text-dark-tertiary' : 'text-accent'
          }`}
        >
          {card.found ? 'Grounded' : 'Unverified'}
        </span>
      </header>

      {card.found ? (
        <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant mt-2">
          {card.articles.map((art) => (
            <div key={art.id} className="py-2 first:pt-0 last:pb-0">
              <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline">
                {art.id} · {art.category}
                {art.source === 'self_improve' ? ' · Operator-approved patch' : ''}
              </p>
              <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface">
                {art.title}
              </p>
              <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant mt-0.5 leading-relaxed">
                {art.excerpt}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onEscalateHuman(
                  'Out-of-KB question',
                  `Caller asked a question outside approved KB: "${card.query}"`,
                );
              } finally {
                setBusy(false);
              }
            }}
            className="px-3.5 py-1.5 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
          >
            {busy ? 'Transferring…' : 'Escalate to human specialist'}
          </button>
        </div>
      )}
    </article>
  );
}

function HandoffCard({ card }: { card: HandoffCardData }) {
  const { ticket } = card;
  const isCallback = ticket.status === 'callback_scheduled';
  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-1.5">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            {isCallback ? 'Fallback Callback Scheduled' : 'Transferred to Human Desk'}
          </h3>
          <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {ticket.ticketId} · {ticket.queue} · {ticket.createdAt}
          </p>
        </div>
        <span
          className={`font-label text-label-sm shrink-0 ${
            isCallback ? 'text-accent' : 'text-status-online'
          }`}
        >
          {isCallback ? `SLA ${ticket.callbackSlaMins}m` : 'Connected'}
        </span>
      </header>
      <p className="font-body text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface">
        {ticket.reason}
      </p>
      <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant mt-0.5">
        {isCallback
          ? `Fallback callback queued via ${ticket.fallbackChannel}.`
          : `Assigned specialist: ${ticket.agentName}`}
      </p>
      <div className="mt-2.5 pt-2.5 border-t border-light-outline-variant dark:border-dark-outline-variant text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
        <span className="font-mono text-[11px] block text-light-outline dark:text-dark-outline mb-0.5">
          Ticket Summary · Caller {ticket.verifiedCaller ? 'Verified' : 'Unverified'} · {ticket.urgency} urgency
        </span>
        <p className="font-body text-pretty">{ticket.summary}</p>
      </div>
    </article>
  );
}

function TicketsListCard({
  card,
  onQuickPrompt,
}: {
  card: TicketsListCardData;
  onQuickPrompt: (prompt: string) => void;
}) {
  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-2.5">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            Support & Handoff Tickets
          </h3>
          <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.buyerId} · {card.tickets.length} ticket{card.tickets.length === 1 ? '' : 's'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onQuickPrompt('Raise a high priority support ticket for a delivery issue')}
          className="font-label text-label-sm text-accent dark:text-dark-primary hover:underline cursor-pointer shrink-0"
        >
          Raise ticket
        </button>
      </header>
      {card.tickets.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant py-1">
          No support tickets logged yet for {card.businessName}.
        </p>
      ) : (
        <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
          {card.tickets.slice(0, 6).map((tk) => {
            const isCallback = tk.status === 'callback_scheduled';
            return (
              <div key={tk.ticketId} className="py-2.5 first:pt-0 last:pb-0 flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface truncate">
                    <span className="font-mono text-[11px] text-light-outline dark:text-dark-outline mr-1.5 tabular-nums">
                      {tk.ticketId}
                    </span>
                    {tk.reason}
                  </p>
                  <span
                    className={`font-mono text-[11px] shrink-0 tabular-nums ${
                      isCallback ? 'text-accent' : 'text-status-online'
                    }`}
                  >
                    {isCallback ? `Callback ${tk.callbackSlaMins ?? 12}m` : 'Assigned'}
                  </span>
                </div>
                <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant line-clamp-2">
                  {tk.summary}
                </p>
                <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline tabular-nums">
                  {tk.urgency} urgency · {tk.agentName || tk.queue} · {tk.createdAt}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}

function PollsListCard({
  card,
  onBroadcastSos,
  onAcceptSosBid,
  onQuickPrompt,
}: {
  card: PollsListCardData;
  onBroadcastSos: (poll: SosPollCardData) => Promise<void>;
  onAcceptSosBid: (pollId: string, bidId: string) => Promise<void>;
  onQuickPrompt: (prompt: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);

  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-2.5">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            Urgent SOS Polls
          </h3>
          <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.polls.length} saved poll{card.polls.length === 1 ? '' : 's'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onQuickPrompt('Create and broadcast an urgent SOS poll for 20 kg fresh paneer')}
          className="font-label text-label-sm text-accent dark:text-dark-primary hover:underline cursor-pointer shrink-0"
        >
          New SOS poll
        </button>
      </header>
      {card.polls.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant py-1">
          No SOS polls created yet. Ask to create a poll for any urgent kitchen item.
        </p>
      ) : (
        <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
          {card.polls.slice(0, 6).map((poll) => {
            const lowestBid =
              poll.bids.length > 0
                ? [...poll.bids].sort((a, b) => a.pricePerUnit - b.pricePerUnit)[0]
                : undefined;
            return (
              <div key={poll.pollId} className="py-2.5 first:pt-0 last:pb-0 flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface truncate tabular-nums">
                      <span className="font-mono text-[11px] text-light-outline dark:text-dark-outline mr-1.5">
                        {poll.pollId}
                      </span>
                      {poll.quantity} {poll.unit} {poll.item}
                    </p>
                    <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                      Target ₹{poll.targetPrice.toFixed(2)}/{poll.unit} · {poll.locality} · {poll.bids.length} bid(s)
                      {poll.status === 'accepted' && poll.handoverPin ? ` · PIN ${poll.handoverPin}` : ''}
                    </p>
                  </div>
                  <span
                    className={`font-label text-label-sm capitalize shrink-0 ${
                      poll.status === 'live' || poll.status === 'accepted'
                        ? 'text-status-online'
                        : 'text-accent'
                    }`}
                  >
                    {poll.status.replace('_', ' ')}
                  </span>
                </div>
                {poll.status === 'pending_confirmation' && (
                  <div>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={async () => {
                        setBusyId(poll.pollId);
                        try {
                          await onBroadcastSos(poll);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="px-3 py-1 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {busyId === poll.pollId ? 'Broadcasting…' : 'Broadcast SOS'}
                    </button>
                  </div>
                )}
                {poll.status === 'live' && lowestBid && (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="font-mono text-[11px] text-light-on-surface dark:text-dark-on-surface tabular-nums truncate">
                      Best bid: {lowestBid.vendorName} · ₹{lowestBid.pricePerUnit.toFixed(2)}/{poll.unit} · {lowestBid.etaMins}m ETA
                    </span>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={async () => {
                        setBusyId(lowestBid.id);
                        try {
                          await onAcceptSosBid(poll.pollId, lowestBid.id);
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="shrink-0 px-3 py-1 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {busyId === lowestBid.id ? 'Locking…' : 'Accept bid'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}

function BookingsListCard({
  card,
  onQuickPrompt,
}: {
  card: BookingsListCardData;
  onQuickPrompt: (prompt: string) => void;
}) {
  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-2.5">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            Scheduled Delivery Bookings
          </h3>
          <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.buyerId} · {card.bookings.length} booking{card.bookings.length === 1 ? '' : 's'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onQuickPrompt('Check available delivery slots')}
          className="font-label text-label-sm text-accent dark:text-dark-primary hover:underline cursor-pointer shrink-0"
        >
          View slots
        </button>
      </header>
      {card.bookings.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant py-1">
          No active delivery bookings found for your account.
        </p>
      ) : (
        <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
          {card.bookings.slice(0, 6).map((b) => (
            <div key={b.bookingId} className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface truncate tabular-nums">
                  {b.quantity} {b.unit} {b.item}
                </p>
                <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums truncate">
                  {b.bookingId} · {b.slotLabel} · ₹{b.totalInr.toLocaleString('en-IN')}
                </p>
              </div>
              <span
                className={`font-label text-label-sm capitalize shrink-0 ${
                  b.status === 'cancelled' ? 'text-light-error dark:text-dark-error' : 'text-status-online'
                }`}
              >
                {b.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

function TimeoutRecoveryCard({
  card,
  onQuickPrompt,
  onEscalateHuman,
}: {
  card: TimeoutRecoveryCardData;
  onQuickPrompt: (prompt: string) => void;
  onEscalateHuman: (reason: string, summary: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const isBlocked = card.errorCode === 'CROSS_TENANT_BLOCKED';
  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-1">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            {isBlocked ? 'Access Restricted · Tenant Guard' : 'Not Confirmed · API Timeout'}
          </h3>
          <p className="font-mono text-[11px] text-light-error dark:text-dark-error">
            {card.errorCode} · {card.operation}
          </p>
        </div>
        <span className="font-label text-label-sm text-light-error dark:text-dark-error shrink-0">
          {isBlocked ? '403 Blocked' : 'Unconfirmed'}
        </span>
      </header>
      <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface text-pretty">
        {card.message}
      </p>
      {!isBlocked && (
        <footer className="flex flex-wrap items-center gap-2 mt-3">
          {card.retryPrompt && (
            <button
              type="button"
              onClick={() => onQuickPrompt(card.retryPrompt!)}
              className="px-3.5 py-1.5 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 cursor-pointer"
            >
              Retry request
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onEscalateHuman(
                  card.escalationReason || 'API timeout recovery',
                  `Automated escalation after ${card.errorCode} during ${card.operation}. Zero records committed.`,
                );
              } finally {
                setBusy(false);
              }
            }}
            className="px-3.5 py-1.5 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-label text-label-sm text-light-on-surface dark:text-dark-on-surface cursor-pointer"
          >
            {busy ? 'Creating ticket…' : 'Request human callback'}
          </button>
        </footer>
      )}
    </article>
  );
}

function McpResultCard({ card }: { card: McpResultCardData }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-1">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            MCP · {card.toolName}
          </h3>
          <p className="font-mono text-[11px] text-light-outline dark:text-dark-outline tabular-nums">
            JSON-RPC 2.0 · {card.rpcId} · {card.durationMs}ms
          </p>
        </div>
        <span
          className={`font-label text-label-sm shrink-0 ${
            card.ok ? 'text-status-online' : 'text-light-error dark:text-dark-error'
          }`}
        >
          {card.ok ? 'OK' : 'Error'}
        </span>
      </header>
      <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface">
        {card.summary}
      </p>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="mt-2 font-mono text-[11px] text-accent dark:text-dark-primary hover:underline cursor-pointer"
      >
        {expanded ? 'Hide MCP payload' : 'Inspect MCP payload'}
      </button>
      {expanded && (
        <pre className="mt-2 rounded-[6px] bg-light-surface-container dark:bg-dark-surface-container p-2.5 font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant overflow-x-auto max-h-44">
          {JSON.stringify(card.payload, null, 2)}
        </pre>
      )}
    </article>
  );
}

function MandiRatesCard({
  card,
  onQuickPrompt,
}: {
  card: MandiRatesCardData;
  onQuickPrompt: (prompt: string) => void;
}) {
  const handleDeal = (q: MandiQuoteItem) => {
    onQuickPrompt(`Open deal chat with ${q.vendorName} for ${q.minOrderQty} ${q.unit} ${q.item}`);
  };

  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-3">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            Mandi Rates · {card.query}
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.locality} · {card.updatedAt}
          </p>
        </div>
        {card.maxPriceFilter ? (
          <span className="font-mono text-mono-sm text-light-tertiary dark:text-dark-tertiary tabular-nums shrink-0">
            ≤ ₹{card.maxPriceFilter}
          </span>
        ) : null}
      </header>

      {card.quotes.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant py-2">
          No matching suppliers available right now in {card.locality}. Try broadcasting an SOS poll to widen the radius.
        </p>
      ) : (
        <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
          {card.quotes.map((q) => (
            <div key={q.id} className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface truncate">
                  {q.vendorName}
                </p>
                <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums truncate">
                  {q.grade} · {q.distanceKm} km · {q.etaMins} min
                </p>
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <div className="text-right tabular-nums">
                  <span className="block font-mono text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface">
                    ₹{q.pricePerUnit}/{q.unit}
                  </span>
                  <span
                    className={`block font-mono text-[11px] ${
                      q.trend === 'down'
                        ? 'text-status-online'
                        : q.trend === 'up'
                        ? 'text-light-error dark:text-dark-error'
                        : 'text-light-outline dark:text-dark-outline'
                    }`}
                  >
                    {q.trendDelta}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeal(q)}
                  className="px-2.5 py-1 rounded-full border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface font-label text-label-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors cursor-pointer"
                >
                  Quote
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

function KhataCard({
  card,
  onSettleKhata,
}: {
  card: KhataCardData;
  onSettleKhata: (invoiceId: string) => Promise<void>;
}) {
  const [settlingId, setSettlingId] = useState<string | null>(null);
  const dueInvoices = card.invoices.filter((i) => i.status === 'due');
  const utilizationPct = Math.min(
    100,
    Math.round((card.totalOutstandingInr / Math.max(1, card.creditLimitInr)) * 100),
  );

  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-2">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            7-Day Udhaar Khata
          </h3>
          <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.buyerId} · Limit ₹{card.creditLimitInr.toLocaleString('en-IN')} ({utilizationPct}% used)
          </p>
        </div>
        <span className="font-mono text-title-sm text-light-on-surface dark:text-dark-on-surface tabular-nums shrink-0">
          ₹{card.totalOutstandingInr.toLocaleString('en-IN')}
        </span>
      </header>

      <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant mt-2">
        {dueInvoices.length === 0 ? (
          <p className="font-body text-body-sm text-status-online py-2">
            All invoices settled. Full credit line available.
          </p>
        ) : (
          dueInvoices.map((inv) => {
            const isHighlighted = card.pendingSettlementInvoiceId === inv.id;
            return (
              <div key={inv.id} className="py-2.5 first:pt-1 last:pb-0 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-title text-body-sm font-medium text-light-on-surface dark:text-dark-on-surface truncate">
                    {inv.vendorName}
                  </p>
                  <p className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                    {inv.id} · Due in {inv.dueInDays}d ({inv.dueDate})
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-body-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                    ₹{inv.amountInr.toLocaleString('en-IN')}
                  </span>
                  <button
                    type="button"
                    disabled={settlingId !== null}
                    onClick={async () => {
                      setSettlingId(inv.id);
                      try {
                        await onSettleKhata(inv.id);
                      } finally {
                        setSettlingId(null);
                      }
                    }}
                    className={`px-3 py-1 rounded-full font-label text-label-sm transition-opacity cursor-pointer disabled:opacity-50 ${
                      isHighlighted
                        ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90'
                        : 'border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
                    }`}
                  >
                    {settlingId === inv.id ? 'Opening…' : isHighlighted ? 'Pay via Razorpay' : 'Pay Razorpay'}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </article>
  );
}

function HandoverPinCard({
  card,
  onUpdateCard,
  onVerifyPin,
}: {
  card: HandoverPinCardData;
  onUpdateCard: (updated: HandoverPinCardData) => void;
  onVerifyPin: (orderId: string, pin: string) => Promise<{ verified: boolean; reason?: string; verifiedAt?: string }>;
}) {
  const [pinInput, setPinInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pinInput.trim().length !== 4) {
      setErrorMsg('Enter the 4-digit delivery handover PIN.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await onVerifyPin(card.orderId, pinInput.trim());
      if (res.verified) {
        onUpdateCard({ ...card, status: 'verified', verifiedAt: res.verifiedAt || 'Just now' });
      } else {
        setErrorMsg(res.reason || 'Incorrect PIN.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-1">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            Handover PIN · {card.orderId}
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {card.vendorName} · ₹{card.totalInr.toLocaleString('en-IN')}
          </p>
        </div>
        <span
          className={`font-label text-label-sm shrink-0 ${
            card.status === 'verified' ? 'text-status-online' : 'text-accent'
          }`}
        >
          {card.status === 'verified' ? 'Verified' : 'Awaiting PIN'}
        </span>
      </header>
      <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface mb-3">
        {card.itemSummary}
      </p>

      {card.status === 'verified' ? (
        <p className="font-mono text-mono-sm text-status-online tabular-nums">
          Delivery acknowledged at {card.verifiedAt} · Invoice posted to 7-day Khata.
        </p>
      ) : (
        <form onSubmit={handleSubmit} className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              maxLength={4}
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder={`PIN (${card.expectedPinHint})`}
              aria-label="4-digit handover PIN"
              className="w-36 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-3 py-1.5 font-mono text-body-sm tracking-widest text-light-on-surface dark:text-dark-on-surface tabular-nums focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {busy ? 'Checking…' : 'Verify PIN'}
            </button>
          </div>
          {errorMsg && (
            <p className="font-body text-[12px] text-light-error dark:text-dark-error">{errorMsg}</p>
          )}
        </form>
      )}
    </article>
  );
}

function DealChatCard({
  card,
  onUpdateCard,
  onConfirmDealChat,
}: {
  card: DealChatCardData;
  onUpdateCard: (updated: DealChatCardData) => void;
  onConfirmDealChat: (deal: DealChatCardData) => Promise<void>;
}) {
  const [offer, setOffer] = useState(String(card.offerPrice));
  const [busy, setBusy] = useState(false);

  return (
    <article className="rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-4">
      <header className="flex items-start justify-between gap-2 mb-1">
        <div>
          <h3 className="font-title text-title-sm text-light-on-surface dark:text-dark-on-surface">
            1-on-1 Deal Chat · {card.vendorName}
          </h3>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {card.quantity} {card.unit} {card.item} · Listed ₹{card.quotedPrice}/{card.unit}
          </p>
        </div>
        <span className="font-label text-label-sm text-light-tertiary dark:text-dark-tertiary shrink-0">
          {card.status === 'open' ? 'Open' : 'Draft'}
        </span>
      </header>

      {card.status === 'open' ? (
        <div className="mt-2 pt-2 border-t border-light-outline-variant dark:border-dark-outline-variant">
          <p className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
            <span className="font-medium">{card.vendorName}:</span> {card.vendorReply}
          </p>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            <span>Offer ₹</span>
            <input
              type="number"
              step={0.5}
              value={offer}
              onChange={(e) => setOffer(e.target.value)}
              className="w-20 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-2 py-1 font-mono text-body-sm text-light-on-surface dark:text-dark-on-surface tabular-nums"
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const nextOffer = Math.max(1, Number(offer) || card.offerPrice);
                const updated = { ...card, offerPrice: nextOffer };
                onUpdateCard(updated);
                await onConfirmDealChat(updated);
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-1.5 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Sending…' : 'Send offer'}
          </button>
        </div>
      )}
    </article>
  );
}

export function ActionCard(props: ActionCardProps) {
  const { card } = props;
  switch (card.kind) {
    case 'sos':
      return (
        <SosPollCard
          card={card}
          onUpdateCard={props.onUpdateCard}
          onBroadcastSos={props.onBroadcastSos}
          onAcceptSosBid={props.onAcceptSosBid}
          onNotify={props.onNotify}
        />
      );
    case 'identity_verify':
      return (
        <IdentityVerifyCard
          card={card}
          onUpdateCard={props.onUpdateCard}
          onVerifyIdentity={props.onVerifyIdentity}
          onQuickPrompt={props.onQuickPrompt}
        />
      );
    case 'booking':
      return (
        <BookingCard
          card={card}
          onUpdateCard={props.onUpdateCard}
          onBookSlotDirect={props.onBookSlotDirect}
          onConfirmCancelBooking={props.onConfirmCancelBooking}
          onQuickPrompt={props.onQuickPrompt}
        />
      );
    case 'kb_citation':
      return <KbCitationCard card={card} onEscalateHuman={props.onEscalateHuman} />;
    case 'handoff':
      return <HandoffCard card={card} />;
    case 'timeout_recovery':
      return (
        <TimeoutRecoveryCard
          card={card}
          onQuickPrompt={props.onQuickPrompt}
          onEscalateHuman={props.onEscalateHuman}
        />
      );
    case 'mcp_result':
      return <McpResultCard card={card} />;
    case 'mandi':
      return <MandiRatesCard card={card} onQuickPrompt={props.onQuickPrompt} />;
    case 'khata':
      return <KhataCard card={card} onSettleKhata={props.onSettleKhata} />;
    case 'handover':
      return (
        <HandoverPinCard
          card={card}
          onUpdateCard={props.onUpdateCard}
          onVerifyPin={props.onVerifyPin}
        />
      );
    case 'deal_chat':
      return (
        <DealChatCard
          card={card}
          onUpdateCard={props.onUpdateCard}
          onConfirmDealChat={props.onConfirmDealChat}
        />
      );
    case 'tickets_list':
      return <TicketsListCard card={card} onQuickPrompt={props.onQuickPrompt} />;
    case 'polls_list':
      return (
        <PollsListCard
          card={card}
          onBroadcastSos={props.onBroadcastSos}
          onAcceptSosBid={props.onAcceptSosBid}
          onQuickPrompt={props.onQuickPrompt}
        />
      );
    case 'bookings_list':
      return <BookingsListCard card={card} onQuickPrompt={props.onQuickPrompt} />;
    case 'payment_otp':
      return (
        <PaymentOtpCard
          card={card}
          onUpdateCard={props.onUpdateCard}
          onSmsPreview={props.onSmsPreview}
          onOpenRazorpayOrder={props.onOpenRazorpayOrder}
          onPaymentOtpCaptured={props.onPaymentOtpCaptured}
          onNotify={props.onNotify}
        />
      );
    default:
      return null;
  }
}

function PaymentOtpCard({
  card,
  onUpdateCard,
  onSmsPreview,
  onOpenRazorpayOrder,
  onPaymentOtpCaptured,
  onNotify,
}: {
  card: PaymentOtpCardData;
  onUpdateCard: (updated: PaymentOtpCardData) => void;
  onSmsPreview?: (sms: DemoSmsPreview) => void;
  onOpenRazorpayOrder?: (orderId: string) => void;
  onPaymentOtpCaptured?: (payload: {
    order: PaymentOrderRecord;
    invoice?: KhataInvoice;
    invoices?: KhataInvoice[];
    totalOutstandingInr?: number;
  }) => void;
  onNotify: (msg: string) => void;
}) {
  const [method, setMethod] = useState<PaymentMethodKind>(card.method || 'upi');
  const [upiId, setUpiId] = useState(card.upiId || '');
  const [phoneNumber, setPhoneNumber] = useState(card.phoneNumber || '');
  const [methodDetail, setMethodDetail] = useState(card.methodDetail || '');
  const [otpInput, setOtpInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(card.errorMessage || null);
  const [secondsLeft, setSecondsLeft] = useState<number>(card.expiresInSecs ?? 300);

  useEffect(() => {
    setMethod(card.method || 'upi');
    if (card.upiId) setUpiId(card.upiId);
    if (card.phoneNumber) setPhoneNumber(card.phoneNumber);
    if (card.methodDetail) setMethodDetail(card.methodDetail);
    setLocalError(card.errorMessage || null);
    if (card.step === 'otp_sent') {
      setSecondsLeft(card.expiresInSecs ?? 300);
    }
  }, [
    card.method,
    card.upiId,
    card.phoneNumber,
    card.methodDetail,
    card.errorMessage,
    card.step,
    card.challengeId,
    card.expiresInSecs,
  ]);

  useEffect(() => {
    if (card.step !== 'otp_sent' || secondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [card.step, secondsLeft]);

  const formatTimer = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  const handleSendOtp = async () => {
    const cleanPhone = phoneNumber.trim();
    if (!cleanPhone) {
      setLocalError('Enter the mobile number where the 6-digit OTP should be sent.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      const res = await fetch('/api/payments/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: card.orderId,
          phoneNumber: cleanPhone,
          method,
          upiId: method === 'upi' ? upiId.trim() || undefined : undefined,
          methodDetail: method !== 'upi' ? methodDetail.trim() || undefined : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        challengeId?: string;
        toPhone?: string;
        maskedPhone?: string;
        method?: PaymentMethodKind;
        upiId?: string;
        methodDetail?: string;
        deliveryChannel?: 'sms_live' | 'sandbox_demo';
        expiresInSecs?: number;
        smsSender?: string;
        demoSmsPreview?: DemoSmsPreview;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.challengeId) {
        setLocalError(data.error || 'Could not send OTP. Please check the phone number.');
        return;
      }
      setOtpInput('');
      setSecondsLeft(data.expiresInSecs ?? 300);
      if (data.demoSmsPreview && onSmsPreview) {
        onSmsPreview(data.demoSmsPreview);
      }
      onUpdateCard({
        ...card,
        method: data.method || method,
        upiId: data.upiId || upiId.trim() || undefined,
        methodDetail: data.methodDetail || methodDetail.trim() || undefined,
        phoneNumber: data.toPhone || cleanPhone,
        maskedPhone: data.maskedPhone,
        step: 'otp_sent',
        challengeId: data.challengeId,
        deliveryChannel: data.deliveryChannel,
        expiresInSecs: data.expiresInSecs ?? 300,
        attemptsLeft: 5,
        smsSender: data.smsSender,
        demoSmsPreview: data.demoSmsPreview,
        errorMessage: undefined,
      });
      onNotify(
        data.deliveryChannel === 'sms_live'
          ? `Live SMS OTP sent to ${data.toPhone}`
          : `DEMO SMS OTP sent to ${data.toPhone}`,
      );
    } catch {
      setLocalError('Network error while sending OTP.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    const cleanOtp = otpInput.replace(/\D/g, '').slice(0, 6);
    if (cleanOtp.length !== 6) {
      setLocalError('Enter all 6 digits of the OTP.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      const res = await fetch('/api/payments/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: card.orderId,
          challengeId: card.challengeId,
          otp: cleanOtp,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        confirmed?: boolean;
        order?: PaymentOrderRecord;
        invoice?: KhataInvoice;
        invoices?: KhataInvoice[];
        totalOutstandingInr?: number;
        toPhone?: string;
        maskedPhone?: string;
        deliveryChannel?: 'sms_live' | 'sandbox_demo';
        attemptsLeft?: number;
        locked?: boolean;
        error?: string;
      };
      if (!res.ok || !data.order) {
        setLocalError(data.error || 'OTP verification failed.');
        onUpdateCard({
          ...card,
          step: data.locked ? 'details' : 'otp_sent',
          attemptsLeft: data.attemptsLeft,
          errorMessage: data.error,
        });
        return;
      }

      if (data.confirmed && data.order.status === 'paid') {
        onUpdateCard({
          ...card,
          step: 'paid',
          method: data.order.method || method,
          methodDetail: data.order.methodLabel,
          phoneNumber: data.toPhone || card.phoneNumber,
          maskedPhone: data.maskedPhone || card.maskedPhone,
          razorpayPaymentId: data.order.razorpayPaymentId,
          utrRef: data.order.utrRef,
          signatureVerified: data.order.signatureVerified,
          paidAt: data.order.paidAt,
          demoSmsPreview: undefined,
          errorMessage: undefined,
        });
        onPaymentOtpCaptured?.({
          order: data.order,
          invoice: data.invoice,
          invoices: data.invoices,
          totalOutstandingInr: data.totalOutstandingInr,
        });
      } else {
        setLocalError(data.order.failureReason || 'Bank declined this payment.');
        onUpdateCard({
          ...card,
          step: 'failed',
          errorMessage: data.order.failureReason || 'Bank declined this payment.',
          demoSmsPreview: undefined,
        });
      }
    } catch {
      setLocalError('Network error while verifying OTP.');
    } finally {
      setBusy(false);
    }
  };

  const copyReceipt = async () => {
    const txt = `RestroMart Razorpay Receipt\nOrder: ${card.orderId}\nAmount: ₹${card.amountInr}\nVendor: ${card.vendorName}\nPayment ID: ${card.razorpayPaymentId || '—'}\nUTR: ${card.utrRef || '—'}\nPhone: ${card.maskedPhone || '—'}`;
    try {
      await navigator.clipboard.writeText(txt);
      onNotify('Copied payment receipt');
    } catch {
      onNotify(card.utrRef || card.orderId);
    }
  };

  return (
    <div className="rounded-[12px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-low overflow-hidden shadow-xs">
      {/* Header */}
      <div className="px-4 py-3 bg-[#072654] text-white flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[15px] text-sky-300" aria-hidden="true">
              verified_user
            </span>
            <span className="font-mono text-[10px] uppercase tracking-wider text-sky-200">
              Razorpay · Mobile OTP
            </span>
          </div>
          <p className="font-title text-[13px] font-semibold truncate mt-0.5">
            {card.vendorName}
          </p>
          <p className="font-mono text-[10px] text-white/65 truncate">
            {card.orderId}
            {card.invoiceId ? ` · ${card.invoiceId}` : ''}
          </p>
        </div>
        <div className="text-right shrink-0">
          <p className="font-mono text-[18px] font-semibold tabular-nums leading-none">
            ₹{card.amountInr.toLocaleString('en-IN')}
          </p>
          <span className="inline-block mt-1 px-1.5 py-0.5 rounded-[4px] bg-white/12 font-mono text-[9.5px] uppercase tracking-wider text-sky-100">
            {card.step === 'paid'
              ? 'Paid'
              : card.step === 'otp_sent'
              ? 'OTP Sent'
              : card.step === 'failed'
              ? 'Failed'
              : 'Pending'}
          </span>
        </div>
      </div>

      {/* Body */}
      <div className="p-3.5 flex flex-col gap-3">
        {localError && card.step !== 'paid' && (
          <div className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-2.5 py-2 text-[11.5px] text-red-700 dark:text-red-300">
            {localError}
          </div>
        )}

        {card.step === 'details' && (
          <>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  { id: 'upi', label: 'UPI', icon: 'qr_code_2' },
                  { id: 'card', label: 'Card', icon: 'credit_card' },
                  { id: 'netbanking', label: 'Bank', icon: 'account_balance' },
                  { id: 'wallet', label: 'Wallet', icon: 'account_balance_wallet' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMethod(m.id)}
                  className={`py-1.5 px-1 rounded-[7px] border flex flex-col items-center gap-0.5 text-[10.5px] font-label cursor-pointer transition-colors ${
                    method === m.id
                      ? 'border-[#0B5ED7] bg-[#0B5ED7]/10 text-[#072654] dark:text-sky-300'
                      : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-low'
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                    {m.icon}
                  </span>
                  <span>{m.label}</span>
                </button>
              ))}
            </div>

            {method === 'upi' && (
              <label className="flex flex-col gap-1">
                <span className="font-label text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  UPI ID / VPA
                </span>
                <input
                  type="text"
                  value={upiId}
                  onChange={(e) => setUpiId(e.target.value)}
                  placeholder="yourname@okaxis or success@razorpay"
                  className="w-full rounded-[7px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-2.5 py-1.5 font-mono text-[12px] text-light-on-surface dark:text-dark-on-surface focus:outline-none focus:ring-2 focus:ring-[#0B5ED7]/35"
                />
              </label>
            )}

            {method === 'card' && (
              <div className="flex gap-1">
                {['Visa 1111', 'Mastercard 5454', 'RuPay 9001'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setMethodDetail(preset)}
                    className={`flex-1 py-1 px-1.5 rounded-[6px] border font-mono text-[10.5px] cursor-pointer ${
                      (methodDetail || 'Visa 1111') === preset
                        ? 'border-[#0B5ED7] bg-[#0B5ED7]/10 text-[#072654] dark:text-sky-300'
                        : 'border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            )}

            {method === 'netbanking' && (
              <select
                value={methodDetail || 'HDFC Bank'}
                onChange={(e) => setMethodDetail(e.target.value)}
                aria-label="Select bank"
                className="w-full rounded-[7px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-2.5 py-1.5 font-body text-[12px] text-light-on-surface dark:text-dark-on-surface"
              >
                {['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Kotak Mahindra'].map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            )}

            {method === 'wallet' && (
              <select
                value={methodDetail || 'Amazon Pay'}
                onChange={(e) => setMethodDetail(e.target.value)}
                aria-label="Select wallet"
                className="w-full rounded-[7px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-2.5 py-1.5 font-body text-[12px] text-light-on-surface dark:text-dark-on-surface"
              >
                {['Amazon Pay', 'Mobikwik', 'Freecharge', 'PhonePe Wallet'].map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            )}

            <label className="flex flex-col gap-1">
              <span className="font-label text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Mobile number for 6-digit OTP *
              </span>
              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="+91 98765 43210"
                className="w-full rounded-[7px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-2.5 py-1.5 font-mono text-[12px] text-light-on-surface dark:text-dark-on-surface focus:outline-none focus:ring-2 focus:ring-[#0B5ED7]/35"
              />
            </label>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSendOtp()}
              className="w-full h-9 rounded-[8px] bg-[#0B5ED7] hover:bg-[#094DB2] disabled:opacity-55 text-white font-label text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                sms
              </span>
              <span>{busy ? 'Sending OTP…' : 'Send 6-Digit OTP'}</span>
            </button>
          </>
        )}

        {card.step === 'otp_sent' && (
          <>
            <div className="rounded-[8px] border border-[#0B5ED7]/25 bg-[#0B5ED7]/6 px-3 py-2 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#0B5ED7]">
                    {card.deliveryChannel === 'sms_live' ? 'LIVE SMS SENT' : 'DEMO SMS SENT'}
                  </span>
                  <span className="font-mono text-[10px] text-light-outline dark:text-dark-outline tabular-nums">
                    · {formatTimer(secondsLeft)}
                  </span>
                </div>
                <p className="font-body text-[12px] text-light-on-surface dark:text-dark-on-surface mt-0.5">
                  OTP sent to <span className="font-mono font-semibold">{card.phoneNumber || card.maskedPhone}</span>
                </p>
                {card.method === 'upi' && card.upiId && (
                  <p className="font-mono text-[10.5px] text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
                    UPI: {card.upiId}
                  </p>
                )}
              </div>
              {card.demoSmsPreview && onSmsPreview && (
                <button
                  type="button"
                  onClick={() => onSmsPreview(card.demoSmsPreview!)}
                  className="px-2 py-1 rounded-[6px] border border-[#0B5ED7]/30 bg-white dark:bg-dark-surface font-label text-[10.5px] text-[#0B5ED7] hover:bg-[#0B5ED7]/10 cursor-pointer shrink-0"
                >
                  View SMS
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={otpInput}
                onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && otpInput.length === 6 && !busy) {
                    void handleVerifyOtp();
                  }
                }}
                placeholder="• • • • • •"
                aria-label="Enter 6-digit OTP"
                className="flex-1 h-10 rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface px-3 font-mono text-[16px] tracking-[0.35em] text-center text-light-on-surface dark:text-dark-on-surface focus:outline-none focus:ring-2 focus:ring-[#0B5ED7]/40"
              />
              <button
                type="button"
                disabled={busy || otpInput.length !== 6}
                onClick={() => void handleVerifyOtp()}
                className="h-10 px-4 rounded-[8px] bg-[#0B5ED7] hover:bg-[#094DB2] disabled:opacity-50 text-white font-label text-[12px] font-medium cursor-pointer shrink-0 transition-colors"
              >
                {busy ? 'Verifying…' : `Verify & Pay`}
              </button>
            </div>

            <div className="flex items-center justify-between text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSendOtp()}
                className="font-label text-[#0B5ED7] hover:underline disabled:opacity-50 cursor-pointer"
              >
                Resend OTP
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setLocalError(null);
                  onUpdateCard({ ...card, step: 'details', errorMessage: undefined });
                }}
                className="font-label hover:underline cursor-pointer"
              >
                Change number
              </button>
            </div>

            <p className="font-body text-[10.5px] text-light-outline dark:text-dark-outline">
              You can also speak the 6-digit OTP aloud or type it directly in chat.
            </p>
          </>
        )}

        {card.step === 'paid' && (
          <>
            <div className="rounded-[8px] border border-emerald-500/35 bg-emerald-500/10 px-3 py-2.5 flex items-center gap-2.5">
              <span className="material-symbols-outlined text-[22px] text-emerald-600 dark:text-emerald-400 shrink-0">
                verified
              </span>
              <div className="min-w-0">
                <p className="font-title text-[12.5px] font-semibold text-light-on-surface dark:text-dark-on-surface">
                  OTP Verified · Payment Successful
                </p>
                <p className="font-body text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  Authorized via {card.maskedPhone || card.phoneNumber} · HMAC-SHA256 checked
                </p>
              </div>
            </div>
            <dl className="text-[11px] divide-y divide-light-outline-variant dark:divide-dark-outline-variant rounded-[8px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface">
              <div className="px-3 py-1.5 flex justify-between gap-2">
                <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Payment ID</dt>
                <dd className="font-mono text-light-on-surface dark:text-dark-on-surface">{card.razorpayPaymentId || '—'}</dd>
              </div>
              <div className="px-3 py-1.5 flex justify-between gap-2">
                <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">UTR Ref</dt>
                <dd className="font-mono text-light-on-surface dark:text-dark-on-surface">{card.utrRef || '—'}</dd>
              </div>
              <div className="px-3 py-1.5 flex justify-between gap-2">
                <dt className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Method</dt>
                <dd className="font-body text-light-on-surface dark:text-dark-on-surface truncate">
                  {card.methodDetail || card.method.toUpperCase()}
                </dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => void copyReceipt()}
              className="w-full h-8 rounded-[7px] border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11.5px] text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container cursor-pointer"
            >
              Copy payment receipt
            </button>
          </>
        )}

        {card.step === 'failed' && (
          <div className="flex flex-col gap-2">
            <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
              No invoice was settled and zero amount was charged.
            </p>
            <button
              type="button"
              onClick={() => {
                setLocalError(null);
                onUpdateCard({ ...card, step: 'details', errorMessage: undefined });
              }}
              className="w-full h-8 rounded-[7px] bg-[#0B5ED7] text-white font-label text-[12px] cursor-pointer"
            >
              Retry with another UPI / method
            </button>
          </div>
        )}

        {onOpenRazorpayOrder && card.step !== 'paid' && (
          <button
            type="button"
            onClick={() => onOpenRazorpayOrder(card.orderId)}
            className="w-full pt-1.5 border-t border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-[#0B5ED7] inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[13px]" aria-hidden="true">
              open_in_new
            </span>
            <span>Open full Razorpay QR &amp; checkout URL</span>
          </button>
        )}
      </div>
    </div>
  );
}
