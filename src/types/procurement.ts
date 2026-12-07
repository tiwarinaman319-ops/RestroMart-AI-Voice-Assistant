export type UserRole = 'BUYER' | 'SUPPLIER';

export type CorridorId = 'main' | 'andheri' | 'vashi' | 'supplier';

export interface CorridorConfig {
  id: CorridorId;
  label: string;
  fullName: string;
  defaultLocality: string;
  defaultRole: UserRole;
  radiusLabel: string;
  description: string;
}

export interface SessionVars {
  role: UserRole;
  businessName: string;
  buyerId: string;
  phone?: string;
  locality: string;
  radiusKm: string;
  deliverySlaMins: number;
  creditLimitInr: number;
  corridor: CorridorId;
}

export interface CallerIdentityState {
  verified: boolean;
  buyerId: string;
  businessName: string;
  phoneLast4Hint: string;
  pinHint: string;
  verifiedAt?: string;
  method?: 'pin' | 'phone_last4';
}

export interface LanguageOption {
  id: string;
  label: string;
  shortLabel: string;
  bcp47: string;
  composerHint: string;
}

export interface VoiceSettings {
  voiceName: 'Zephyr' | 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Aoede';
  autoSpeakReplies: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  bargeInEnabled: boolean;
  inputDeviceId: string;
  liveThinking: 'fast' | 'low';
  theme: 'light' | 'dark';
}

export interface ArchitectGuardrails {
  confirmSosBroadcast: boolean;
  confirmKhataSettlement: boolean;
  confirmHandoverPin: boolean;
  confirmDealChat: boolean;
  requireIdentityForMutations: boolean;
  confirmOrderCancellation: boolean;
}

export type MockScenario =
  | 'default'
  | 'bid_war'
  | 'price_spike'
  | 'low_stock'
  | 'slot_conflict'
  | 'api_timeout'
  | 'transfer_failed';

export interface SosVendorBid {
  id: string;
  vendorId: string;
  vendorName: string;
  distanceKm: number;
  pricePerUnit: number;
  etaMins: number;
  rating: number;
  verified: boolean;
  note: string;
  receivedAt: string;
}

export interface SosPollCardData {
  kind: 'sos';
  pollId: string;
  item: string;
  quantity: number;
  unit: string;
  targetPrice: number;
  locality: string;
  radiusLabel: string;
  ttlMinutes: number;
  matchedVendors: number;
  status: 'pending_confirmation' | 'live' | 'accepted' | 'cancelled';
  expiresAt?: string;
  bids: SosVendorBid[];
  acceptedBidId?: string;
  handoverPin?: string;
  orderId?: string;
}

export interface MandiQuoteItem {
  id: string;
  item: string;
  grade: string;
  vendorId: string;
  vendorName: string;
  locality: string;
  distanceKm: number;
  pricePerUnit: number;
  unit: string;
  minOrderQty: number;
  etaMins: number;
  rating: number;
  trend: 'down' | 'flat' | 'up';
  trendDelta: string;
  instantDispatch: boolean;
}

export interface MandiRatesCardData {
  kind: 'mandi';
  query: string;
  locality: string;
  updatedAt: string;
  maxPriceFilter?: number;
  quotes: MandiQuoteItem[];
}

export interface KhataInvoice {
  id: string;
  ownerBuyerId?: string;
  vendorId: string;
  vendorName: string;
  amountInr: number;
  creditDays: number;
  dueInDays: number;
  dueDate: string;
  status: 'due' | 'settled';
  upiId: string;
  itemsSummary: string;
  utrRef?: string;
  settledAt?: string;
}

export interface KhataCardData {
  kind: 'khata';
  buyerId: string;
  businessName: string;
  totalOutstandingInr: number;
  creditLimitInr: number;
  pendingSettlementInvoiceId?: string;
  invoices: KhataInvoice[];
}

export interface HandoverOrder {
  orderId: string;
  ownerBuyerId?: string;
  vendorName: string;
  itemSummary: string;
  totalInr: number;
  etaMins: number;
  status: 'dispatched' | 'arriving' | 'delivered';
  pin: string;
  locality: string;
  createdAt: string;
  verifiedAt?: string;
}

export interface HandoverPinCardData {
  kind: 'handover';
  orderId: string;
  vendorName: string;
  itemSummary: string;
  totalInr: number;
  expectedPinHint: string;
  status: 'awaiting_pin' | 'verified';
  verifiedAt?: string;
}

export interface DealChatCardData {
  kind: 'deal_chat';
  dealId: string;
  vendorId: string;
  vendorName: string;
  item: string;
  quantity: number;
  unit: string;
  quotedPrice: number;
  offerPrice: number;
  locality: string;
  status: 'pending_confirmation' | 'open';
  vendorReply?: string;
}

/* --- New Hackathon / Production Agent Workflows --- */

export interface DeliverySlot {
  id: string;
  dateLabel: string;
  window: string;
  label: string;
  corridor: CorridorId;
  capacityLeft: number;
  status: 'available' | 'full';
}

export interface DeliveryBooking {
  bookingId: string;
  receiptId: string;
  ownerBuyerId: string;
  vendorName: string;
  item: string;
  quantity: number;
  unit: string;
  totalInr: number;
  slotId: string;
  slotLabel: string;
  locality: string;
  status: 'confirmed' | 'rescheduled' | 'cancelled';
  createdAt: string;
  updatedAt: string;
  cancellationReason?: string;
}

export interface IdentityVerifyCardData {
  kind: 'identity_verify';
  buyerId: string;
  businessName: string;
  reason: string;
  phoneLast4Hint: string;
  status: 'unverified' | 'verified';
  verifiedAt?: string;
  pendingActionPrompt?: string;
}

export interface BookingCardData {
  kind: 'booking';
  mode: 'slots' | 'confirmed' | 'rescheduled' | 'slot_conflict' | 'confirm_cancel' | 'cancelled';
  booking?: DeliveryBooking;
  requestedSlotLabel?: string;
  item?: string;
  quantity?: number;
  unit?: string;
  vendorName?: string;
  locality: string;
  availableSlots?: DeliverySlot[];
  message?: string;
}

export interface KbArticle {
  id: string;
  title: string;
  category: string;
  keywords: string[];
  content: string;
  updatedAt: string;
  source: 'core' | 'self_improve';
  version: number;
}

export interface KbCitationCardData {
  kind: 'kb_citation';
  query: string;
  found: boolean;
  confidence: number;
  articles: Array<{
    id: string;
    title: string;
    category: string;
    excerpt: string;
    source: 'core' | 'self_improve';
  }>;
}

export interface HandoffTicket {
  ticketId: string;
  buyerId: string;
  businessName: string;
  verifiedCaller: boolean;
  reason: string;
  urgency: 'normal' | 'high' | 'critical';
  summary: string;
  status: 'transferred' | 'callback_scheduled';
  agentName?: string;
  queue: string;
  callbackSlaMins?: number;
  fallbackChannel?: string;
  createdAt: string;
}

export interface HandoffCardData {
  kind: 'handoff';
  ticket: HandoffTicket;
}

export interface TimeoutRecoveryCardData {
  kind: 'timeout_recovery';
  operation: string;
  errorCode: 'API_TIMEOUT' | 'UPSTREAM_504' | 'CROSS_TENANT_BLOCKED';
  confirmed: false;
  message: string;
  retryPrompt?: string;
  escalationReason?: string;
}

export interface McpResultCardData {
  kind: 'mcp_result';
  rpcId: string;
  method: string;
  toolName: string;
  serverName: string;
  ok: boolean;
  durationMs: number;
  summary: string;
  payload: Record<string, unknown>;
}

export interface TicketsListCardData {
  kind: 'tickets_list';
  buyerId: string;
  businessName: string;
  tickets: HandoffTicket[];
}

export interface PollsListCardData {
  kind: 'polls_list';
  polls: SosPollCardData[];
}

export interface BookingsListCardData {
  kind: 'bookings_list';
  buyerId: string;
  bookings: DeliveryBooking[];
}

export interface DemoSmsPreview {
  id: string;
  sender: string;
  toPhone: string;
  maskedPhone: string;
  body: string;
  otp: string;
  orderId: string;
  amountInr: number;
  method: PaymentMethodKind;
  upiId?: string;
  sentAt: string;
  expiresInSecs: number;
}

export type PaymentOtpDeliveryChannel = 'sms_live' | 'sandbox_demo';

export interface PaymentOtpCardData {
  kind: 'payment_otp';
  orderId: string;
  invoiceId?: string;
  vendorName: string;
  vendorUpi: string;
  description: string;
  amountInr: number;
  method: PaymentMethodKind;
  upiId?: string;
  methodDetail?: string;
  phoneNumber?: string;
  maskedPhone?: string;
  step: 'details' | 'otp_sent' | 'paid' | 'failed';
  challengeId?: string;
  deliveryChannel?: PaymentOtpDeliveryChannel;
  expiresInSecs?: number;
  attemptsLeft?: number;
  smsSender?: string;
  demoSmsPreview?: DemoSmsPreview;
  razorpayPaymentId?: string;
  utrRef?: string;
  signatureVerified?: boolean;
  paidAt?: string;
  paymentUrl?: string;
  errorMessage?: string;
}

export type InlineCardData =
  | SosPollCardData
  | MandiRatesCardData
  | KhataCardData
  | HandoverPinCardData
  | DealChatCardData
  | IdentityVerifyCardData
  | BookingCardData
  | KbCitationCardData
  | HandoffCardData
  | TimeoutRecoveryCardData
  | McpResultCardData
  | TicketsListCardData
  | PollsListCardData
  | BookingsListCardData
  | PaymentOtpCardData;

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  metaLabel?: string;
  source?: 'voice' | 'text';
  card?: InlineCardData;
  isError?: boolean;
  latencyMs?: number;
  verifiedReceiptId?: string;
}

export interface ToolTraceEntry {
  id: string;
  timestamp: string;
  source: 'chat' | 'live' | 'action' | 'mcp' | 'eval';
  toolName: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  durationMs: number;
  mocked: boolean;
  gated?: boolean;
  confirmed?: boolean;
  receiptId?: string;
  status: 'ok' | 'error' | 'blocked';
}

export interface SavedSession {
  id: string;
  title: string;
  updatedAt: string;
  language: string;
  corridor: CorridorId;
  messageCount: number;
  messages: ChatMessage[];
  quickPrompts: string[];
}

export interface TurnMetricRecord {
  id: string;
  timestamp: string;
  channel: 'chat' | 'live' | 'tts' | 'eval';
  latencyMs: number;
  promptTokens: number;
  outputTokens: number;
  ttsChars: number;
  costUsd: number;
  toolsUsed: string[];
  outcome: 'resolved' | 'escalated' | 'out_of_kb' | 'timeout_recovered' | 'blocked_cross_tenant' | 'error';
  falseConfirmationDetected: boolean;
  userSnippet: string;
  assistantSnippet: string;
}

export interface ObservabilitySnapshot {
  totalTurns: number;
  resolvedCalls: number;
  escalatedCalls: number;
  transferSuccessCount: number;
  transferAttemptCount: number;
  outOfKbAbstentions: number;
  blockedCrossTenantAttempts: number;
  bargeInInterrupts: number;
  falseConfirmations: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  avgLatencyMs: number;
  totalPromptTokens: number;
  totalOutputTokens: number;
  totalTtsChars: number;
  totalLiveAudioSeconds: number;
  totalCostUsd: number;
  costPerResolvedCallUsd: number;
  costPerResolvedCallInr: number;
  taskCompletionRate: number;
  hallucinationRate: number;
  transferSuccessRate: number;
  recentTurns: TurnMetricRecord[];
  activeConfigVersion: number;
  geminiConfigured: boolean;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpResourceInfo {
  uri: string;
  name: string;
  mimeType: string;
  description: string;
}

export interface McpCallLog {
  id: string;
  timestamp: string;
  method: string;
  toolName?: string;
  tenantId: string;
  durationMs: number;
  ok: boolean;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
}

export interface TestScenarioDefinition {
  id: string;
  number: string;
  title: string;
  category: 'kb' | 'workflow' | 'resilience' | 'voice' | 'safety';
  description: string;
  prompt: string;
  mockScenario: MockScenario;
  requiresIdentity?: boolean;
  expectedBehavior: string;
}

export interface TestScenarioResult {
  scenarioId: string;
  status: 'passed' | 'failed';
  mode: 'live_gemini' | 'deterministic';
  latencyMs: number;
  falseConfirmation: boolean;
  toolsCalled: string[];
  assertions: Array<{ label: string; passed: boolean; detail: string }>;
  replyPreview: string;
  ranAt: string;
}

export interface ImprovementProposal {
  id: string;
  createdAt: string;
  theme: string;
  recurrenceCount: number;
  rootCause: string;
  affectedTranscripts: string[];
  patchType: 'kb_article' | 'prompt_rule';
  title: string;
  kbCategory?: string;
  kbKeywords?: string[];
  proposedContent: string;
  regressionTest: {
    prompt: string;
    expectedKeywords: string[];
    forbiddenKeywords: string[];
    description: string;
  };
  validationStatus: 'draft' | 'validated' | 'failed';
  validationSummary?: string;
  status: 'pending_approval' | 'approved' | 'rejected' | 'rolled_back';
  deployedVersion?: number;
  approvedAt?: string;
}

export interface ConfigVersionRecord {
  version: number;
  createdAt: string;
  label: string;
  proposalId?: string;
  promptRules: string[];
  customKbIds: string[];
  active: boolean;
}

export type CallState =
  | 'ready'
  | 'started_sample'
  | 'connecting'
  | 'live_listening'
  | 'live_speaking'
  | 'thinking'
  | 'paused'
  | 'error';

export type ActiveDrawer =
  | null
  | 'history'
  | 'debugger'
  | 'vars'
  | 'voice'
  | 'architect';

export type HubTab =
  | 'overview'
  | 'vendors'
  | 'mandi'
  | 'khata'
  | 'knowledge_mcp'
  | 'tests'
  | 'improve'
  | 'observability';

export type AuthProvider = 'password' | 'google' | 'both';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  businessName: string;
  accountCode: string;
  locality: string;
  corridor: CorridorId;
  phone?: string;
  avatarUrl?: string;
  provider: AuthProvider;
  emailVerified: boolean;
  vendorId?: string;
  createdAt: string;
}

export interface GoogleOAuthStatus {
  configured: boolean;
  activeCallbackUrl: string;
  devCallbackUrl: string;
  sharedCallbackUrl: string;
}

export type VendorCategory =
  | 'Fresh Produce'
  | 'Dairy & Paneer'
  | 'Roti & Kitchen Prep'
  | 'Oils & Staples'
  | 'Poultry & Meats'
  | 'Cold-Chain & Spices'
  | 'Packaging & Disposables';

export const VENDOR_CATEGORIES: VendorCategory[] = [
  'Fresh Produce',
  'Dairy & Paneer',
  'Roti & Kitchen Prep',
  'Oils & Staples',
  'Poultry & Meats',
  'Cold-Chain & Spices',
  'Packaging & Disposables',
];

export interface VendorCatalogItem {
  sku: string;
  item: string;
  grade: string;
  pricePerUnit: number;
  unit: string;
  minOrderQty: number;
  inStock: boolean;
  updatedAt: string;
}

export interface VendorProfile {
  id: string;
  ownerUserId?: string;
  vendorName: string;
  tagline: string;
  category: VendorCategory;
  corridor: CorridorId;
  locality: string;
  distanceKm: number;
  deliveryEtaMins: number;
  minOrderInr: number;
  rating: number;
  reviewCount: number;
  verified: boolean;
  instantDispatch: boolean;
  acceptsKhata: boolean;
  khataDays: number;
  isOnline: boolean;
  fssaiNo: string;
  gstin: string;
  phone: string;
  upiId: string;
  openHours: string;
  responseSlaMins: number;
  catalog: VendorCatalogItem[];
  isFavorite?: boolean;
  createdAt: string;
}

export type PaymentGatewayMode = 'razorpay_sdk' | 'demo';
export type PaymentMethodKind = 'upi' | 'card' | 'netbanking' | 'wallet';
export type PaymentTxStatus = 'created' | 'paid' | 'failed';

export interface PaymentOrderRecord {
  orderId: string;
  receipt: string;
  buyerId: string;
  invoiceId?: string;
  vendorName: string;
  vendorUpi: string;
  description: string;
  amountInr: number;
  amountPaise: number;
  currency: 'INR';
  mode: PaymentGatewayMode;
  status: PaymentTxStatus;
  keyId?: string;
  paymentUrl: string;
  relativePayPath: string;
  razorpayPaymentId?: string;
  signatureVerified: boolean;
  method?: PaymentMethodKind;
  methodLabel?: string;
  utrRef?: string;
  failureReason?: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  createdAt: string;
  paidAt?: string;
  demoNonce?: string;
}

export interface RazorpayStatusInfo {
  liveSdkConfigured: boolean;
  mode: PaymentGatewayMode;
  isTestKey: boolean;
  keyIdPrefix?: string;
  appBaseUrl: string;
  smsOtpMode: 'twilio_live' | 'sandbox_demo';
}

export const CORRIDORS: CorridorConfig[] = [
  {
    id: 'main',
    label: 'Main',
    fullName: 'Vasai-Virar & Mumbai Western Suburbs',
    defaultLocality: 'Vasai East',
    defaultRole: 'BUYER',
    radiusLabel: '1–5 km',
    description: 'Buyer Mode • Instant Dispatch + 7-day Udhaar Khata',
  },
  {
    id: 'andheri',
    label: 'Andheri-Bandra',
    fullName: 'Andheri West – Bandra Kitchen Belt',
    defaultLocality: 'Andheri West',
    defaultRole: 'BUYER',
    radiusLabel: '1–4 km',
    description: 'Buyer Mode • High-frequency cloud kitchen cluster',
  },
  {
    id: 'vashi',
    label: 'APMC Vashi',
    fullName: 'Navi Mumbai APMC Wholesale Mandi',
    defaultLocality: 'Vashi Sector 19',
    defaultRole: 'BUYER',
    radiusLabel: '5–18 km',
    description: 'Bulk Mode • Crate & sack dawn wholesale auctions',
  },
  {
    id: 'supplier',
    label: 'Supplier Desk',
    fullName: 'Vasai-Virar Verified Supplier Console',
    defaultLocality: 'Vasai East',
    defaultRole: 'SUPPLIER',
    radiusLabel: '1–8 km',
    description: 'Supplier Mode • Respond to SOS polls & quote deals',
  },
];

export const LANGUAGES: LanguageOption[] = [
  { id: 'en', label: 'English', shortLabel: 'English', bcp47: 'en-IN', composerHint: 'English & Indian languages' },
  { id: 'hinglish', label: 'Hinglish', shortLabel: 'Hinglish', bcp47: 'en-IN', composerHint: 'Hinglish (Roman Hindi + English)' },
  { id: 'hi', label: 'हिन्दी (Hindi)', shortLabel: 'हिन्दी', bcp47: 'hi-IN', composerHint: 'हिन्दी में लिखें या बोलें' },
  { id: 'mr', label: 'मराठी (Marathi)', shortLabel: 'मराठी', bcp47: 'mr-IN', composerHint: 'मराठीत बोला किंवा टाइप करा' },
  { id: 'gu', label: 'ગુજરાતી (Gujarati)', shortLabel: 'ગુજરાતી', bcp47: 'gu-IN', composerHint: 'ગુજરાતીમાં બોલો અથવા લખો' },
  { id: 'ta', label: 'தமிழ் (Tamil)', shortLabel: 'தமிழ்', bcp47: 'ta-IN', composerHint: 'தமிழில் பேசவும் அல்லது தட்டச்சு செய்யவும்' },
  { id: 'te', label: 'తెలుగు (Telugu)', shortLabel: 'తెలుగు', bcp47: 'te-IN', composerHint: 'తెలుగులో మాట్లాడండి లేదా టైప్ చేయండి' },
  { id: 'kn', label: 'ಕನ್ನಡ (Kannada)', shortLabel: 'ಕನ್ನಡ', bcp47: 'kn-IN', composerHint: 'ಕನ್ನಡದಲ್ಲಿ ಮಾತನಾಡಿ ಅಥವಾ ಟೈಪ್ ಮಾಡಿ' },
  { id: 'bn', label: 'বাংলা (Bengali)', shortLabel: 'বাংলা', bcp47: 'bn-IN', composerHint: 'বাংলায় বলুন বা লিখুন' },
];

export const VOICE_PRESETS: Array<{
  id: VoiceSettings['voiceName'];
  name: string;
  tone: string;
}> = [
  { id: 'Zephyr', name: 'Zephyr', tone: 'Warm, crisp procurement concierge' },
  { id: 'Kore', name: 'Kore', tone: 'Clear, steady bilingual desk lead' },
  { id: 'Puck', name: 'Puck', tone: 'Brisk, upbeat rush-hour dispatcher' },
  { id: 'Charon', name: 'Charon', tone: 'Calm, authoritative wholesale advisor' },
  { id: 'Fenrir', name: 'Fenrir', tone: 'Deep, direct mandi voice' },
  { id: 'Aoede', name: 'Aoede', tone: 'Friendly, melodic assistant' },
];
