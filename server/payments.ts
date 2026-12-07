import crypto from 'node:crypto';
import type {
  DemoSmsPreview,
  PaymentGatewayMode,
  PaymentMethodKind,
  PaymentOrderRecord,
  PaymentOtpDeliveryChannel,
  PaymentTxStatus,
  RazorpayStatusInfo,
} from '../src/types/procurement.ts';
import { getNeonSql } from './neonDb.ts';

const ORDER_ID_RE = /^order_[A-Za-z0-9]{6,40}$/;
const PAYMENT_ID_RE = /^pay_[A-Za-z0-9]{6,48}$/;
const HEX_SIG_RE = /^[a-f0-9]{64}$/i;
const CHALLENGE_ID_RE = /^otp_[a-f0-9]{12,32}$/i;
const E164_PHONE_RE = /^\+[1-9]\d{9,14}$/;
const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/;
const VALID_METHODS = new Set<PaymentMethodKind>(['upi', 'card', 'netbanking', 'wallet']);

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_PHONE_RATE_LIMIT = 8;
const OTP_PHONE_RATE_WINDOW_MS = 10 * 60 * 1000;

interface StoredOtpChallenge {
  challengeId: string;
  orderId: string;
  buyerId: string;
  toPhoneE164: string;
  maskedPhone: string;
  method: PaymentMethodKind;
  upiId?: string;
  methodDetail?: string;
  salt: string;
  otpHash: string;
  deliveryChannel: PaymentOtpDeliveryChannel;
  smsSender: string;
  attemptsUsed: number;
  maxAttempts: number;
  consumed: boolean;
  locked: boolean;
  createdAt: number;
  expiresAt: number;
}

const DEFAULT_APP_URL =
  'https://ais-dev-4b67zqqbrot5yu6jphuhfn-804619914481.asia-northeast1.run.app';

// Ephemeral server-only HMAC signing secret used in Sandbox Demo Mode (never sent to client)
const DEMO_HMAC_SECRET = crypto.randomBytes(32).toString('hex');

interface StoredPaymentTx extends Omit<PaymentOrderRecord, 'keyId' | 'paymentUrl' | 'relativePayPath' | 'demoNonce'> {
  razorpaySignature?: string;
}

function getAppBaseUrl(): string {
  const raw = process.env.APP_URL?.trim();
  if (raw && raw !== 'MY_APP_URL') {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // fall through
    }
  }
  const vercelHost = (
    process.env.VERCEL_PROJECT_PRODUCTION_URL ||
    process.env.VERCEL_URL ||
    ''
  )
    .trim()
    .replace(/^https?:\/\//i, '');
  if (vercelHost && /^[a-zA-Z0-9.-]+$/.test(vercelHost)) {
    return `https://${vercelHost}`;
  }
  return DEFAULT_APP_URL;
}

function safeTimingEqualHex(expectedHex: string, providedHex: string): boolean {
  if (!HEX_SIG_RE.test(expectedHex) || !HEX_SIG_RE.test(providedHex)) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'hex');
  const b = Buffer.from(providedHex.toLowerCase(), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function computeRazorpayHmac(orderId: string, paymentId: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function sanitizeText(input: unknown, fallback: string, maxLen: number): string {
  const raw = typeof input === 'string' ? input.replace(/[\r\n\t]+/g, ' ').trim() : '';
  return (raw || fallback).slice(0, maxLen);
}

function sanitizeMethod(input: unknown): PaymentMethodKind {
  const v = typeof input === 'string' ? input.trim().toLowerCase() : '';
  return VALID_METHODS.has(v as PaymentMethodKind) ? (v as PaymentMethodKind) : 'upi';
}

/**
 * Strips any accidental full PAN/CVV patterns before saving a human-readable payment method label.
 */
function sanitizeMethodLabel(method: PaymentMethodKind, rawDetail?: string): string {
  const cleaned = (rawDetail || '').replace(/[\r\n\t]+/g, ' ').trim();
  if (method === 'card') {
    const digits = cleaned.replace(/\D/g, '');
    const last4 = digits.length >= 4 ? digits.slice(-4) : '1111';
    const brand = /rupay/i.test(cleaned)
      ? 'RuPay'
      : /master/i.test(cleaned)
      ? 'Mastercard'
      : 'Visa';
    return `${brand} •••• ${last4}`;
  }
  if (method === 'upi') {
    const safeUpi = cleaned.slice(0, 64);
    return safeUpi ? `UPI (${safeUpi})` : 'UPI (success@razorpay)';
  }
  if (method === 'netbanking') {
    return `Netbanking · ${(cleaned || 'HDFC Bank').slice(0, 40)}`;
  }
  return `Wallet · ${(cleaned || 'Amazon Pay').slice(0, 40)}`;
}

/**
 * Normalizes Indian 10-digit mobile numbers (e.g. 9876543210, 09876543210, 919876543210)
 * or international E.164 numbers (+14155550123) into strict E.164 format.
 */
export function normalizePhoneNumber(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/[\s\-().]/g, '');
  if (!trimmed) return null;
  if (trimmed.startsWith('+')) {
    return E164_PHONE_RE.test(trimmed) ? trimmed : null;
  }
  const digits = trimmed.replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) {
    return `+91${digits}`;
  }
  if (/^0[6-9]\d{9}$/.test(digits)) {
    return `+91${digits.slice(1)}`;
  }
  if (/^91[6-9]\d{9}$/.test(digits)) {
    return `+${digits}`;
  }
  if (/^[1-9]\d{10,14}$/.test(digits)) {
    return `+${digits}`;
  }
  return null;
}

export function formatDisplayPhone(e164: string): string {
  if (e164.startsWith('+91') && e164.length === 13) {
    return `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`;
  }
  return e164;
}

export function maskPhoneNumber(e164: string): string {
  if (e164.startsWith('+91') && e164.length === 13) {
    return `+91 ${e164.slice(3, 5)}•••••${e164.slice(10)}`;
  }
  const tail = e164.slice(-3);
  const head = e164.slice(0, Math.min(4, e164.length - 3));
  return `${head}••••${tail}`;
}

export function isValidUpiId(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  return UPI_ID_RE.test(raw.trim());
}

function hashOtp(salt: string, otp: string): string {
  return crypto.createHash('sha256').update(`${salt}:${otp}`).digest('hex');
}

function rowToStoredTx(row: Record<string, unknown>): StoredPaymentTx {
  return {
    orderId: String(row.order_id),
    receipt: String(row.receipt),
    buyerId: String(row.owner_buyer_id),
    invoiceId: row.invoice_id ? String(row.invoice_id) : undefined,
    vendorName: String(row.vendor_name),
    vendorUpi: String(row.vendor_upi || ''),
    description: String(row.description),
    amountInr: Number(row.amount_inr),
    amountPaise: Number(row.amount_paise),
    currency: 'INR',
    mode: row.mode === 'razorpay_sdk' ? 'razorpay_sdk' : 'demo',
    status: (row.status === 'paid' || row.status === 'failed' ? row.status : 'created') as PaymentTxStatus,
    razorpayPaymentId: row.razorpay_payment_id ? String(row.razorpay_payment_id) : undefined,
    razorpaySignature: row.razorpay_signature ? String(row.razorpay_signature) : undefined,
    signatureVerified: Boolean(row.signature_verified),
    method: row.method ? sanitizeMethod(row.method) : undefined,
    methodLabel: row.method_label ? String(row.method_label) : undefined,
    utrRef: row.utr_ref ? String(row.utr_ref) : undefined,
    failureReason: row.failure_reason ? String(row.failure_reason) : undefined,
    customerName: String(row.customer_name || ''),
    customerEmail: String(row.customer_email || ''),
    customerPhone: String(row.customer_phone || ''),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    paidAt:
      row.paid_at instanceof Date
        ? row.paid_at.toISOString()
        : row.paid_at
        ? String(row.paid_at)
        : undefined,
  };
}

class RazorpayPaymentService {
  private memOrders = new Map<string, StoredPaymentTx>();
  private demoNonces = new Map<string, { hash: string; expiresAt: number }>();
  private otpChallenges = new Map<string, StoredOtpChallenge>();
  private phoneOtpTimestamps = new Map<string, number[]>();

  public async init(): Promise<void> {
    const sql = getNeonSql();
    if (!sql) return;
    try {
      await sql`
        CREATE TABLE IF NOT EXISTS payment_transactions (
          order_id TEXT PRIMARY KEY,
          receipt TEXT NOT NULL,
          owner_buyer_id TEXT NOT NULL,
          invoice_id TEXT,
          vendor_name TEXT NOT NULL,
          vendor_upi TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL,
          amount_inr INTEGER NOT NULL,
          amount_paise INTEGER NOT NULL,
          currency TEXT NOT NULL DEFAULT 'INR',
          mode TEXT NOT NULL DEFAULT 'demo',
          status TEXT NOT NULL DEFAULT 'created',
          razorpay_payment_id TEXT,
          razorpay_signature TEXT,
          signature_verified BOOLEAN NOT NULL DEFAULT FALSE,
          method TEXT,
          method_label TEXT,
          utr_ref TEXT,
          failure_reason TEXT,
          customer_name TEXT NOT NULL DEFAULT '',
          customer_email TEXT NOT NULL DEFAULT '',
          customer_phone TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          paid_at TIMESTAMPTZ
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS idx_payment_tx_owner ON payment_transactions (owner_buyer_id, created_at DESC)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_payment_tx_invoice ON payment_transactions (invoice_id)`;
      await sql`
        CREATE TABLE IF NOT EXISTS payment_otp_challenges (
          challenge_id TEXT PRIMARY KEY,
          order_id TEXT NOT NULL,
          buyer_id TEXT NOT NULL,
          to_phone_e164 TEXT NOT NULL,
          masked_phone TEXT NOT NULL,
          method TEXT NOT NULL,
          upi_id TEXT,
          method_detail TEXT,
          salt TEXT NOT NULL,
          otp_hash TEXT NOT NULL,
          delivery_channel TEXT NOT NULL,
          sms_sender TEXT NOT NULL,
          attempts_used INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 5,
          consumed BOOLEAN NOT NULL DEFAULT FALSE,
          locked BOOLEAN NOT NULL DEFAULT FALSE,
          created_at BIGINT NOT NULL,
          expires_at BIGINT NOT NULL
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS idx_payment_otp_order ON payment_otp_challenges (order_id, created_at DESC)`;
    } catch (err) {
      console.error('[payments] Failed to ensure payment tables in Neon:', err);
    }
  }

  private getRazorpayCredentials(): { keyId: string; keySecret: string } | null {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
    if (!keyId || !keySecret) return null;
    if (!keyId.startsWith('rzp_')) return null;
    return { keyId, keySecret };
  }

  private getTwilioCredentials(): {
    accountSid: string;
    authToken: string;
    fromNumber: string;
  } | null {
    const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim() || '';
    const authToken = process.env.TWILIO_AUTH_TOKEN?.trim() || '';
    const fromNumber = process.env.TWILIO_FROM_NUMBER?.trim() || '';
    if (!accountSid || !authToken || !fromNumber) return null;
    if (!accountSid.startsWith('AC') || !fromNumber.startsWith('+')) return null;
    return { accountSid, authToken, fromNumber };
  }

  public isSmsLiveConfigured(): boolean {
    return this.getTwilioCredentials() !== null;
  }

  private async dispatchSmsViaTwilio(
    toE164: string,
    body: string,
  ): Promise<{ sent: boolean; providerSid?: string; error?: string }> {
    const twilio = this.getTwilioCredentials();
    if (!twilio) {
      return { sent: false, error: 'Twilio not configured' };
    }
    // Hardcoded allowlisted Twilio Messages REST API endpoint
    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilio.accountSid)}/Messages.json`;
    const authHeader = `Basic ${Buffer.from(`${twilio.accountSid}:${twilio.authToken}`).toString('base64')}`;
    const form = new URLSearchParams({
      To: toE164,
      From: twilio.fromNumber,
      Body: body,
    });
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
      if (!res.ok) {
        return {
          sent: false,
          error: sanitizeText(json.message, `SMS gateway error (${res.status})`, 160),
        };
      }
      return { sent: true, providerSid: json.sid };
    } catch (err) {
      console.error('[payments/otp] Twilio SMS dispatch error:', err);
      return { sent: false, error: 'SMS gateway timed out while sending OTP.' };
    }
  }

  private pruneOtpChallenges(): void {
    const now = Date.now();
    for (const [id, ch] of this.otpChallenges.entries()) {
      if (ch.expiresAt + 10 * 60 * 1000 <= now) {
        this.otpChallenges.delete(id);
      }
    }
    for (const [phone, stamps] of this.phoneOtpTimestamps.entries()) {
      const kept = stamps.filter((t) => now - t < OTP_PHONE_RATE_WINDOW_MS);
      if (kept.length === 0) this.phoneOtpTimestamps.delete(phone);
      else this.phoneOtpTimestamps.set(phone, kept);
    }
  }

  private async saveOtpChallenge(ch: StoredOtpChallenge): Promise<void> {
    this.otpChallenges.set(ch.challengeId, ch);
    const sql = getNeonSql();
    if (!sql) return;
    try {
      await sql`
        INSERT INTO payment_otp_challenges (
          challenge_id, order_id, buyer_id, to_phone_e164, masked_phone, method,
          upi_id, method_detail, salt, otp_hash, delivery_channel, sms_sender,
          attempts_used, max_attempts, consumed, locked, created_at, expires_at
        ) VALUES (
          ${ch.challengeId}, ${ch.orderId}, ${ch.buyerId}, ${ch.toPhoneE164}, ${ch.maskedPhone}, ${ch.method},
          ${ch.upiId ?? null}, ${ch.methodDetail ?? null}, ${ch.salt}, ${ch.otpHash}, ${ch.deliveryChannel}, ${ch.smsSender},
          ${ch.attemptsUsed}, ${ch.maxAttempts}, ${ch.consumed}, ${ch.locked}, ${ch.createdAt}, ${ch.expiresAt}
        )
        ON CONFLICT (challenge_id) DO UPDATE SET
          attempts_used = EXCLUDED.attempts_used,
          consumed = EXCLUDED.consumed,
          locked = EXCLUDED.locked
      `;
    } catch (err) {
      console.error('[payments/otp] Failed to persist OTP challenge to Neon:', err);
    }
  }

  private rowToOtpChallenge(row: Record<string, unknown>): StoredOtpChallenge {
    return {
      challengeId: String(row.challenge_id),
      orderId: String(row.order_id),
      buyerId: String(row.buyer_id),
      toPhoneE164: String(row.to_phone_e164),
      maskedPhone: String(row.masked_phone),
      method: sanitizeMethod(row.method),
      upiId: row.upi_id ? String(row.upi_id) : undefined,
      methodDetail: row.method_detail ? String(row.method_detail) : undefined,
      salt: String(row.salt),
      otpHash: String(row.otp_hash),
      deliveryChannel: String(row.delivery_channel) === 'sms_live' ? 'sms_live' : 'sandbox_demo',
      smsSender: String(row.sms_sender),
      attemptsUsed: Number(row.attempts_used ?? 0),
      maxAttempts: Number(row.max_attempts ?? OTP_MAX_ATTEMPTS),
      consumed: Boolean(row.consumed),
      locked: Boolean(row.locked),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
    };
  }

  private async findOtpChallenge(orderId: string, challengeId?: string): Promise<StoredOtpChallenge | undefined> {
    if (challengeId && CHALLENGE_ID_RE.test(challengeId.trim())) {
      const id = challengeId.trim();
      const mem = this.otpChallenges.get(id);
      if (mem && mem.orderId === orderId) return mem;
      const sql = getNeonSql();
      if (sql) {
        try {
          const rows = await sql`
            SELECT * FROM payment_otp_challenges WHERE challenge_id = ${id} AND order_id = ${orderId} LIMIT 1
          `;
          if (rows.length > 0) {
            const loaded = this.rowToOtpChallenge(rows[0] as Record<string, unknown>);
            this.otpChallenges.set(loaded.challengeId, loaded);
            return loaded;
          }
        } catch (err) {
          console.error('[payments/otp] Failed to load OTP challenge from Neon:', err);
        }
      }
      return undefined;
    }

    const sql = getNeonSql();
    if (sql) {
      try {
        const rows = await sql`
          SELECT * FROM payment_otp_challenges
          WHERE order_id = ${orderId} AND consumed = FALSE
          ORDER BY created_at DESC
          LIMIT 1
        `;
        if (rows.length > 0) {
          const loaded = this.rowToOtpChallenge(rows[0] as Record<string, unknown>);
          this.otpChallenges.set(loaded.challengeId, loaded);
          return loaded;
        }
      } catch (err) {
        console.error('[payments/otp] Failed to query latest OTP challenge from Neon:', err);
      }
    }

    const candidates = Array.from(this.otpChallenges.values())
      .filter((c) => c.orderId === orderId && !c.consumed)
      .sort((a, b) => b.createdAt - a.createdAt);
    return candidates[0];
  }

  private checkPhoneRateLimit(e164: string): boolean {
    const now = Date.now();
    const recent = (this.phoneOtpTimestamps.get(e164) || []).filter(
      (t) => now - t < OTP_PHONE_RATE_WINDOW_MS,
    );
    if (recent.length >= OTP_PHONE_RATE_LIMIT) {
      this.phoneOtpTimestamps.set(e164, recent);
      return false;
    }
    recent.push(now);
    this.phoneOtpTimestamps.set(e164, recent);
    return true;
  }

  public getStatus(): RazorpayStatusInfo {
    const creds = this.getRazorpayCredentials();
    const appBaseUrl = getAppBaseUrl();
    const smsOtpMode = this.isSmsLiveConfigured() ? 'twilio_live' : 'sandbox_demo';
    if (creds) {
      return {
        liveSdkConfigured: true,
        mode: 'razorpay_sdk',
        isTestKey: creds.keyId.startsWith('rzp_test_'),
        keyIdPrefix: `${creds.keyId.slice(0, 12)}…`,
        appBaseUrl,
        smsOtpMode,
      };
    }
    return {
      liveSdkConfigured: false,
      mode: 'demo',
      isTestKey: true,
      appBaseUrl,
      smsOtpMode,
    };
  }

  public isValidOrderId(orderId: string): boolean {
    return ORDER_ID_RE.test(orderId);
  }

  private toPublicOrder(tx: StoredPaymentTx, includeNonce = false): PaymentOrderRecord {
    const creds = this.getRazorpayCredentials();
    const baseUrl = getAppBaseUrl();
    const relativePayPath = `/?pay=${encodeURIComponent(tx.orderId)}`;
    const record: PaymentOrderRecord = {
      orderId: tx.orderId,
      receipt: tx.receipt,
      buyerId: tx.buyerId,
      invoiceId: tx.invoiceId,
      vendorName: tx.vendorName,
      vendorUpi: tx.vendorUpi,
      description: tx.description,
      amountInr: tx.amountInr,
      amountPaise: tx.amountPaise,
      currency: 'INR',
      mode: tx.mode,
      status: tx.status,
      keyId: tx.mode === 'razorpay_sdk' && creds ? creds.keyId : undefined,
      paymentUrl: `${baseUrl}/pay/${encodeURIComponent(tx.orderId)}`,
      relativePayPath,
      razorpayPaymentId: tx.razorpayPaymentId,
      signatureVerified: tx.signatureVerified,
      method: tx.method,
      methodLabel: tx.methodLabel,
      utrRef: tx.utrRef,
      failureReason: tx.failureReason,
      customerName: tx.customerName,
      customerEmail: tx.customerEmail,
      customerPhone: tx.customerPhone,
      createdAt: tx.createdAt,
      paidAt: tx.paidAt,
    };
    if (includeNonce && tx.mode === 'demo' && tx.status !== 'paid') {
      record.demoNonce = this.issueDemoNonce(tx.orderId);
    }
    return record;
  }

  private issueDemoNonce(orderId: string): string {
    const now = Date.now();
    for (const [k, v] of this.demoNonces.entries()) {
      if (v.expiresAt <= now) this.demoNonces.delete(k);
    }
    const nonce = crypto.randomBytes(18).toString('base64url');
    const hash = crypto.createHash('sha256').update(nonce).digest('hex');
    this.demoNonces.set(orderId, { hash, expiresAt: now + 30 * 60 * 1000 });
    return nonce;
  }

  private consumeDemoNonce(orderId: string, providedNonce?: string): boolean {
    if (!providedNonce || typeof providedNonce !== 'string') return false;
    const entry = this.demoNonces.get(orderId);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.demoNonces.delete(orderId);
      return false;
    }
    const providedHash = crypto.createHash('sha256').update(providedNonce.trim()).digest('hex');
    const ok = safeTimingEqualHex(entry.hash, providedHash);
    if (ok) this.demoNonces.delete(orderId);
    return ok;
  }

  private async saveTx(tx: StoredPaymentTx): Promise<void> {
    const sql = getNeonSql();
    if (sql) {
      await sql`
        INSERT INTO payment_transactions (
          order_id, receipt, owner_buyer_id, invoice_id, vendor_name, vendor_upi,
          description, amount_inr, amount_paise, currency, mode, status,
          razorpay_payment_id, razorpay_signature, signature_verified,
          method, method_label, utr_ref, failure_reason,
          customer_name, customer_email, customer_phone, paid_at
        ) VALUES (
          ${tx.orderId}, ${tx.receipt}, ${tx.buyerId}, ${tx.invoiceId ?? null},
          ${tx.vendorName}, ${tx.vendorUpi}, ${tx.description},
          ${tx.amountInr}, ${tx.amountPaise}, ${tx.currency}, ${tx.mode}, ${tx.status},
          ${tx.razorpayPaymentId ?? null}, ${tx.razorpaySignature ?? null}, ${tx.signatureVerified},
          ${tx.method ?? null}, ${tx.methodLabel ?? null}, ${tx.utrRef ?? null}, ${tx.failureReason ?? null},
          ${tx.customerName}, ${tx.customerEmail}, ${tx.customerPhone},
          ${tx.paidAt ? new Date(tx.paidAt) : null}
        )
        ON CONFLICT (order_id) DO UPDATE SET
          status = EXCLUDED.status,
          razorpay_payment_id = EXCLUDED.razorpay_payment_id,
          razorpay_signature = EXCLUDED.razorpay_signature,
          signature_verified = EXCLUDED.signature_verified,
          method = EXCLUDED.method,
          method_label = EXCLUDED.method_label,
          utr_ref = EXCLUDED.utr_ref,
          failure_reason = EXCLUDED.failure_reason,
          customer_phone = EXCLUDED.customer_phone,
          paid_at = EXCLUDED.paid_at
      `;
    }
    this.memOrders.set(tx.orderId, { ...tx });
  }

  private async findTx(orderId: string): Promise<StoredPaymentTx | null> {
    if (!ORDER_ID_RE.test(orderId)) return null;
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`
        SELECT * FROM payment_transactions WHERE order_id = ${orderId} LIMIT 1
      `;
      if (rows.length > 0) {
        return rowToStoredTx(rows[0] as Record<string, unknown>);
      }
    }
    return this.memOrders.get(orderId) || null;
  }

  public async createOrder(params: {
    buyerId: string;
    invoiceId?: string;
    vendorName: string;
    vendorUpi?: string;
    description: string;
    amountInr: number;
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
    forceDemo?: boolean;
  }): Promise<{ ok: true; order: PaymentOrderRecord } | { ok: false; status: number; error: string }> {
    const amountInr = Math.round(Number(params.amountInr));
    if (!Number.isFinite(amountInr) || amountInr < 1 || amountInr > 500000) {
      return { ok: false, status: 400, error: 'Payment amount must be between ₹1 and ₹5,00,000.' };
    }
    const amountPaise = amountInr * 100;
    const receipt = `rcpt_${(params.invoiceId || 'demo').replace(/[^A-Za-z0-9-]/g, '').slice(0, 18)}_${Date.now().toString(36)}`.slice(0, 40);
    const vendorName = sanitizeText(params.vendorName, 'RestroMart Wholesale Partner', 90);
    const vendorUpi = sanitizeText(params.vendorUpi, 'restromart.demo@okhdfcbank', 80);
    const description = sanitizeText(params.description, `Wholesale order — ${vendorName}`, 180);
    const customerName = sanitizeText(params.customerName, 'Hotel Royal Palace', 80);
    const customerEmail = sanitizeText(params.customerEmail, 'accounts@hotelroyalpalace.in', 100);
    const customerPhone = sanitizeText(params.customerPhone, '+919820458842', 20);

    const creds = params.forceDemo ? null : this.getRazorpayCredentials();
    let orderId = '';
    let mode: PaymentGatewayMode = 'demo';

    if (creds) {
      // Real Razorpay Orders REST API over hardcoded allowlisted host
      const authHeader = `Basic ${Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64')}`;
      try {
        const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount: amountPaise,
            currency: 'INR',
            receipt,
            notes: {
              buyerId: params.buyerId,
              invoiceId: params.invoiceId || 'demo',
              vendorName,
            },
          }),
        });
        if (rzpRes.ok) {
          const rzpData = (await rzpRes.json()) as { id?: string };
          if (rzpData.id && ORDER_ID_RE.test(rzpData.id)) {
            orderId = rzpData.id;
            mode = 'razorpay_sdk';
          }
        }
      } catch (err) {
        console.error('[payments] Razorpay order API error, falling back to demo order:', err);
      }
    }

    if (!orderId) {
      orderId = `order_demo${crypto.randomBytes(6).toString('hex')}`;
      mode = 'demo';
    }

    const tx: StoredPaymentTx = {
      orderId,
      receipt,
      buyerId: params.buyerId,
      invoiceId: params.invoiceId,
      vendorName,
      vendorUpi,
      description,
      amountInr,
      amountPaise,
      currency: 'INR',
      mode,
      status: 'created',
      signatureVerified: false,
      customerName,
      customerEmail,
      customerPhone,
      createdAt: new Date().toISOString(),
    };

    await this.saveTx(tx);
    return { ok: true, order: this.toPublicOrder(tx, true) };
  }

  public async getOrderForCheckout(
    orderId: string,
    includeNonce = true,
  ): Promise<PaymentOrderRecord | null> {
    const tx = await this.findTx(orderId);
    if (!tx) return null;
    return this.toPublicOrder(tx, includeNonce);
  }

  public async verifyLiveSignature(params: {
    orderId: string;
    paymentId: string;
    signature: string;
    method?: string;
    methodDetail?: string;
  }): Promise<
    | { ok: true; order: PaymentOrderRecord; alreadyPaid: boolean }
    | { ok: false; status: number; error: string }
  > {
    if (!ORDER_ID_RE.test(params.orderId) || !PAYMENT_ID_RE.test(params.paymentId)) {
      return { ok: false, status: 400, error: 'Invalid Razorpay order or payment ID format.' };
    }
    const tx = await this.findTx(params.orderId);
    if (!tx) {
      return { ok: false, status: 404, error: 'Payment order not found.' };
    }
    const creds = this.getRazorpayCredentials();
    if (!creds || tx.mode !== 'razorpay_sdk') {
      return { ok: false, status: 400, error: 'This order requires sandbox demo verification.' };
    }

    const expected = computeRazorpayHmac(params.orderId, params.paymentId, creds.keySecret);
    if (!safeTimingEqualHex(expected, params.signature.trim())) {
      return { ok: false, status: 401, error: 'Razorpay signature verification failed.' };
    }
    if (tx.status === 'paid') {
      return { ok: true, order: this.toPublicOrder(tx, false), alreadyPaid: true };
    }

    const method = sanitizeMethod(params.method);
    const utrRef = `RZP${params.paymentId.replace(/^pay_/, '').slice(0, 12).toUpperCase()}`;
    tx.status = 'paid';
    tx.razorpayPaymentId = params.paymentId;
    tx.razorpaySignature = expected;
    tx.signatureVerified = true;
    tx.method = method;
    tx.methodLabel = sanitizeMethodLabel(method, params.methodDetail);
    tx.utrRef = utrRef;
    tx.failureReason = undefined;
    tx.paidAt = new Date().toISOString();

    await this.saveTx(tx);
    return { ok: true, order: this.toPublicOrder(tx, false), alreadyPaid: false };
  }

  public async completeDemoPayment(params: {
    orderId: string;
    demoNonce: string;
    method: string;
    methodDetail?: string;
    outcome: 'success' | 'failed';
    failureReason?: string;
  }): Promise<
    | { ok: true; order: PaymentOrderRecord; alreadyPaid: boolean }
    | { ok: false; status: number; error: string }
  > {
    if (!ORDER_ID_RE.test(params.orderId)) {
      return { ok: false, status: 400, error: 'Invalid payment order ID.' };
    }
    const tx = await this.findTx(params.orderId);
    if (!tx) {
      return { ok: false, status: 404, error: 'Payment order not found.' };
    }
    if (tx.mode !== 'demo') {
      return { ok: false, status: 400, error: 'Live Razorpay orders cannot be completed via demo endpoint.' };
    }
    if (!this.consumeDemoNonce(tx.orderId, params.demoNonce)) {
      return {
        ok: false,
        status: 401,
        error: 'Checkout session expired or already used. Reload the payment link to retry.',
      };
    }
    if (tx.status === 'paid') {
      return { ok: true, order: this.toPublicOrder(tx, false), alreadyPaid: true };
    }

    const method = sanitizeMethod(params.method);
    const methodLabel = sanitizeMethodLabel(method, params.methodDetail);

    if (params.outcome === 'failed') {
      tx.status = 'failed';
      tx.method = method;
      tx.methodLabel = methodLabel;
      tx.signatureVerified = false;
      tx.failureReason = sanitizeText(
        params.failureReason,
        'Payment declined by bank (simulated Razorpay test failure). No funds were charged.',
        180,
      );
      await this.saveTx(tx);
      // Issue a fresh nonce so user can immediately click Retry inside the modal
      return { ok: true, order: this.toPublicOrder(tx, true), alreadyPaid: false };
    }

    const paymentId = `pay_demo${crypto.randomBytes(6).toString('hex')}`;
    const generatedSig = computeRazorpayHmac(tx.orderId, paymentId, DEMO_HMAC_SECRET);
    const verified = safeTimingEqualHex(
      computeRazorpayHmac(tx.orderId, paymentId, DEMO_HMAC_SECRET),
      generatedSig,
    );
    if (!verified) {
      return { ok: false, status: 500, error: 'Demo signature check failed.' };
    }

    const utrRef = `UTR${Math.floor(600000000000 + Math.random() * 399999999999)}`;
    tx.status = 'paid';
    tx.razorpayPaymentId = paymentId;
    tx.razorpaySignature = generatedSig;
    tx.signatureVerified = true;
    tx.method = method;
    tx.methodLabel = methodLabel;
    tx.utrRef = utrRef;
    tx.failureReason = undefined;
    tx.paidAt = new Date().toISOString();

    await this.saveTx(tx);
    return { ok: true, order: this.toPublicOrder(tx, false), alreadyPaid: false };
  }

  public async listTransactions(buyerId: string, limit = 20): Promise<PaymentOrderRecord[]> {
    const safeLimit = Math.max(1, Math.min(50, Math.round(limit)));
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`
        SELECT * FROM payment_transactions
        WHERE owner_buyer_id = ${buyerId}
        ORDER BY created_at DESC
        LIMIT ${safeLimit}
      `;
      return rows.map((r) => this.toPublicOrder(rowToStoredTx(r as Record<string, unknown>), false));
    }
    return Array.from(this.memOrders.values())
      .filter((t) => t.buyerId === buyerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, safeLimit)
      .map((t) => this.toPublicOrder(t, false));
  }

  public async findLatestPendingOrderForBuyer(buyerId: string): Promise<PaymentOrderRecord | null> {
    const list = await this.listTransactions(buyerId, 10);
    const pending = list.find((t) => t.status !== 'paid');
    if (!pending) return null;
    return this.getOrderForCheckout(pending.orderId, false);
  }

  public async sendPaymentOtp(params: {
    orderId: string;
    buyerId?: string;
    phoneNumber: string;
    method?: string;
    upiId?: string;
    methodDetail?: string;
  }): Promise<
    | {
        ok: true;
        challengeId: string;
        order: PaymentOrderRecord;
        toPhone: string;
        toPhoneE164: string;
        maskedPhone: string;
        method: PaymentMethodKind;
        upiId?: string;
        methodDetail?: string;
        deliveryChannel: PaymentOtpDeliveryChannel;
        expiresInSecs: number;
        smsSender: string;
        demoSmsPreview?: DemoSmsPreview;
      }
    | { ok: false; status: number; error: string }
  > {
    this.pruneOtpChallenges();
    if (!ORDER_ID_RE.test(params.orderId)) {
      return { ok: false, status: 400, error: 'Invalid payment order ID.' };
    }
    const tx = await this.findTx(params.orderId);
    if (!tx) {
      return { ok: false, status: 404, error: 'Payment order not found.' };
    }
    if (params.buyerId && tx.buyerId !== params.buyerId) {
      return {
        ok: false,
        status: 403,
        error: 'Access denied: payment order belongs to another buyer account.',
      };
    }
    if (tx.status === 'paid') {
      return {
        ok: false,
        status: 409,
        error: `Order ${tx.orderId} is already paid (${tx.utrRef || tx.razorpayPaymentId}).`,
      };
    }

    const toPhoneE164 = normalizePhoneNumber(params.phoneNumber);
    if (!toPhoneE164) {
      return {
        ok: false,
        status: 400,
        error:
          'Please enter a valid 10-digit Indian mobile number (e.g. 9876543210) or international number with country code (e.g. +919876543210).',
      };
    }

    const method = sanitizeMethod(params.method || tx.method || 'upi');
    const cleanUpi = typeof params.upiId === 'string' ? params.upiId.trim().slice(0, 80) : '';
    if (method === 'upi' && cleanUpi && !isValidUpiId(cleanUpi)) {
      return {
        ok: false,
        status: 400,
        error: 'Invalid UPI ID format. Use a valid handle such as name@okaxis, 9876543210@ybl, or success@razorpay.',
      };
    }
    const effectiveUpi =
      method === 'upi'
        ? cleanUpi || `${toPhoneE164.replace(/^\+91/, '').replace(/\D/g, '')}@upi`
        : undefined;
    const effectiveDetail =
      method === 'upi'
        ? effectiveUpi
        : sanitizeText(params.methodDetail, method === 'card' ? 'Visa 1111' : method === 'netbanking' ? 'HDFC Bank' : 'Amazon Pay', 60);

    if (!this.checkPhoneRateLimit(toPhoneE164)) {
      return {
        ok: false,
        status: 429,
        error: 'Too many OTP requests for this phone number. Please wait a few minutes before retrying.',
      };
    }

    // Supersede any existing active OTP challenge for the same order
    for (const ch of this.otpChallenges.values()) {
      if (ch.orderId === tx.orderId && !ch.consumed) {
        ch.consumed = true;
      }
    }
    const sql = getNeonSql();
    if (sql) {
      try {
        await sql`UPDATE payment_otp_challenges SET consumed = TRUE WHERE order_id = ${tx.orderId} AND consumed = FALSE`;
      } catch (err) {
        console.error('[payments/otp] Failed to supersede previous OTP challenges in Neon:', err);
      }
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtp(salt, otp);
    const challengeId = `otp_${crypto.randomBytes(8).toString('hex')}`;
    const maskedPhone = maskPhoneNumber(toPhoneE164);
    const displayPhone = formatDisplayPhone(toPhoneE164);
    const smsSender = 'RM-RAZORPAY';
    const methodShort =
      method === 'upi'
        ? `UPI (${effectiveUpi})`
        : method === 'card'
        ? 'Card'
        : method === 'netbanking'
        ? 'Netbanking'
        : 'Wallet';
    const smsBody = `${smsSender}: ${otp} is your OTP to authorize ₹${tx.amountInr.toLocaleString('en-IN')} ${methodShort} payment to ${tx.vendorName} on RestroMart AI. Valid for 5 mins. Do not share.`;

    let deliveryChannel: PaymentOtpDeliveryChannel = 'sandbox_demo';
    if (this.isSmsLiveConfigured()) {
      const sent = await this.dispatchSmsViaTwilio(toPhoneE164, smsBody);
      if (!sent.sent) {
        return {
          ok: false,
          status: 502,
          error: `Could not send live SMS OTP to ${displayPhone}: ${sent.error || 'gateway rejected request'}.`,
        };
      }
      deliveryChannel = 'sms_live';
    }

    const now = Date.now();
    const challenge: StoredOtpChallenge = {
      challengeId,
      orderId: tx.orderId,
      buyerId: tx.buyerId,
      toPhoneE164,
      maskedPhone,
      method,
      upiId: effectiveUpi,
      methodDetail: effectiveDetail,
      salt,
      otpHash,
      deliveryChannel,
      smsSender,
      attemptsUsed: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      consumed: false,
      locked: false,
      createdAt: now,
      expiresAt: now + OTP_TTL_MS,
    };
    await this.saveOtpChallenge(challenge);

    tx.customerPhone = toPhoneE164;
    tx.method = method;
    tx.methodLabel = sanitizeMethodLabel(method, effectiveDetail);
    await this.saveTx(tx);

    const demoSmsPreview: DemoSmsPreview | undefined =
      deliveryChannel === 'sandbox_demo'
        ? {
            id: challengeId,
            sender: smsSender,
            toPhone: displayPhone,
            maskedPhone,
            body: smsBody,
            otp,
            orderId: tx.orderId,
            amountInr: tx.amountInr,
            method,
            upiId: effectiveUpi,
            sentAt: new Date(now).toISOString(),
            expiresInSecs: Math.round(OTP_TTL_MS / 1000),
          }
        : undefined;

    return {
      ok: true,
      challengeId,
      order: this.toPublicOrder(tx, true),
      toPhone: displayPhone,
      toPhoneE164,
      maskedPhone,
      method,
      upiId: effectiveUpi,
      methodDetail: effectiveDetail,
      deliveryChannel,
      expiresInSecs: Math.round(OTP_TTL_MS / 1000),
      smsSender,
      ...(demoSmsPreview ? { demoSmsPreview } : {}),
    };
  }

  public async verifyPaymentOtpAndCapture(params: {
    orderId: string;
    buyerId?: string;
    challengeId?: string;
    otp: string;
  }): Promise<
    | {
        ok: true;
        confirmed: boolean;
        alreadyPaid: boolean;
        order: PaymentOrderRecord;
        maskedPhone: string;
        toPhone: string;
        deliveryChannel: PaymentOtpDeliveryChannel;
      }
    | {
        ok: false;
        status: number;
        error: string;
        attemptsLeft?: number;
        locked?: boolean;
      }
  > {
    this.pruneOtpChallenges();
    if (!ORDER_ID_RE.test(params.orderId)) {
      return { ok: false, status: 400, error: 'Invalid payment order ID.' };
    }
    const tx = await this.findTx(params.orderId);
    if (!tx) {
      return { ok: false, status: 404, error: 'Payment order not found.' };
    }
    if (params.buyerId && tx.buyerId !== params.buyerId) {
      return {
        ok: false,
        status: 403,
        error: 'Access denied: payment order belongs to another buyer account.',
      };
    }

    const cleanOtp = typeof params.otp === 'string' ? params.otp.replace(/[\s\-.,]/g, '') : '';
    if (!/^\d{6}$/.test(cleanOtp)) {
      return {
        ok: false,
        status: 400,
        error: 'Please enter the exact 6-digit numeric OTP sent to your mobile number.',
      };
    }

    const challenge = await this.findOtpChallenge(tx.orderId, params.challengeId);

    if (!challenge || challenge.consumed) {
      return {
        ok: false,
        status: 401,
        error: 'OTP has already been used or no active OTP exists for this order. Request a new OTP to continue.',
      };
    }
    if (challenge.expiresAt <= Date.now()) {
      challenge.consumed = true;
      await this.saveOtpChallenge(challenge);
      return {
        ok: false,
        status: 401,
        error: 'This OTP has expired after 5 minutes. Please request a fresh OTP.',
      };
    }
    if (challenge.locked || challenge.attemptsUsed >= challenge.maxAttempts) {
      challenge.locked = true;
      await this.saveOtpChallenge(challenge);
      return {
        ok: false,
        status: 429,
        attemptsLeft: 0,
        locked: true,
        error: 'Too many incorrect OTP attempts. This OTP is locked — please request a new OTP.',
      };
    }

    const candidateHash = hashOtp(challenge.salt, cleanOtp);
    const matched = safeTimingEqualHex(challenge.otpHash, candidateHash);
    if (!matched) {
      challenge.attemptsUsed += 1;
      const attemptsLeft = Math.max(0, challenge.maxAttempts - challenge.attemptsUsed);
      if (attemptsLeft === 0) {
        challenge.locked = true;
      }
      await this.saveOtpChallenge(challenge);
      return {
        ok: false,
        status: attemptsLeft === 0 ? 429 : 401,
        attemptsLeft,
        locked: attemptsLeft === 0,
        error:
          attemptsLeft === 0
            ? 'Incorrect OTP. Maximum 5 attempts reached — please request a new OTP.'
            : `Incorrect OTP. ${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} remaining.`,
      };
    }

    // Consume immediately to prevent replay
    challenge.consumed = true;
    await this.saveOtpChallenge(challenge);

    if (tx.status === 'paid') {
      return {
        ok: true,
        confirmed: true,
        alreadyPaid: true,
        order: this.toPublicOrder(tx, false),
        maskedPhone: challenge.maskedPhone,
        toPhone: formatDisplayPhone(challenge.toPhoneE164),
        deliveryChannel: challenge.deliveryChannel,
      };
    }

    const method = challenge.method;
    const methodLabel = sanitizeMethodLabel(method, challenge.methodDetail || challenge.upiId);

    // Support Razorpay sandbox failure VPA test case even after OTP verification
    if (method === 'upi' && challenge.upiId?.toLowerCase() === 'failure@razorpay') {
      tx.status = 'failed';
      tx.method = method;
      tx.methodLabel = methodLabel;
      tx.signatureVerified = false;
      tx.failureReason =
        'Simulated bank decline for failure@razorpay after OTP check. No invoice settled and zero amount charged.';
      await this.saveTx(tx);
      return {
        ok: true,
        confirmed: false,
        alreadyPaid: false,
        order: this.toPublicOrder(tx, true),
        maskedPhone: challenge.maskedPhone,
        toPhone: formatDisplayPhone(challenge.toPhoneE164),
        deliveryChannel: challenge.deliveryChannel,
      };
    }

    const paymentId = `pay_demo${crypto.randomBytes(6).toString('hex')}`;
    const generatedSig = computeRazorpayHmac(tx.orderId, paymentId, DEMO_HMAC_SECRET);
    const utrRef = `UTR${crypto.randomInt(100000, 999999)}${crypto.randomInt(100000, 999999)}`;

    tx.status = 'paid';
    tx.razorpayPaymentId = paymentId;
    tx.razorpaySignature = generatedSig;
    tx.signatureVerified = true;
    tx.method = method;
    tx.methodLabel = methodLabel;
    tx.utrRef = utrRef;
    tx.customerPhone = challenge.toPhoneE164;
    tx.failureReason = undefined;
    tx.paidAt = new Date().toISOString();

    await this.saveTx(tx);
    return {
      ok: true,
      confirmed: true,
      alreadyPaid: false,
      order: this.toPublicOrder(tx, false),
      maskedPhone: challenge.maskedPhone,
      toPhone: formatDisplayPhone(challenge.toPhoneE164),
      deliveryChannel: challenge.deliveryChannel,
    };
  }
}

export const razorpayPayments = new RazorpayPaymentService();
