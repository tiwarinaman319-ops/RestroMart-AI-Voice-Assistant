import { neon } from '@neondatabase/serverless';
import type { NeonQueryFunction } from '@neondatabase/serverless';
import type {
  ConfigVersionRecord,
  CorridorId,
  DealChatCardData,
  DeliveryBooking,
  DeliverySlot,
  HandoverOrder,
  HandoffTicket,
  ImprovementProposal,
  KbArticle,
  KhataInvoice,
  SosPollCardData,
  SosVendorBid,
} from '../src/types/procurement.ts';

export interface NeonPersistedSnapshot {
  invoices: KhataInvoice[];
  orders: HandoverOrder[];
  slots: DeliverySlot[];
  bookings: DeliveryBooking[];
  handoffs: HandoffTicket[];
  customKbArticles: KbArticle[];
  activePromptRules: string[];
  proposals: ImprovementProposal[];
  configVersions: ConfigVersionRecord[];
  polls: SosPollCardData[];
  deals: DealChatCardData[];
}

type SqlClient = NeonQueryFunction<false, false>;

let sqlClient: SqlClient | null = null;
let connected = false;
let pendingSnapshot: NeonPersistedSnapshot | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushInFlight: Promise<void> | null = null;

function sanitizeDbError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Scrub any embedded PostgreSQL URI credentials before logging
  return raw.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[redacted]');
}

function parseValidatedDatabaseUrl(): string | null {
  const raw = (process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
  if (!raw || raw === 'MY_NEON_DATABASE_URL' || raw.includes('<password>')) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
      return null;
    }
    if (!parsed.hostname) return null;
    return raw;
  } catch {
    return null;
  }
}

export function isNeonConfigured(): boolean {
  return parseValidatedDatabaseUrl() !== null;
}

export function isNeonConnected(): boolean {
  return connected && sqlClient !== null;
}

export function getNeonSql(): SqlClient | null {
  return connected && sqlClient ? sqlClient : null;
}

function getOrCreateClient(): SqlClient | null {
  if (sqlClient) return sqlClient;
  const url = parseValidatedDatabaseUrl();
  if (!url) return null;
  sqlClient = neon(url);
  return sqlClient;
}

async function ensureSchema(sql: SqlClient): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS khata_invoices (
      id TEXT PRIMARY KEY,
      owner_buyer_id TEXT NOT NULL,
      vendor_id TEXT NOT NULL,
      vendor_name TEXT NOT NULL,
      amount_inr DOUBLE PRECISION NOT NULL,
      credit_days INTEGER NOT NULL,
      due_in_days INTEGER NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL,
      upi_id TEXT NOT NULL,
      items_summary TEXT NOT NULL,
      utr_ref TEXT,
      settled_at TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_khata_invoices_owner ON khata_invoices (owner_buyer_id)`;

  await sql`
    CREATE TABLE IF NOT EXISTS handover_orders (
      order_id TEXT PRIMARY KEY,
      owner_buyer_id TEXT NOT NULL,
      vendor_name TEXT NOT NULL,
      item_summary TEXT NOT NULL,
      total_inr DOUBLE PRECISION NOT NULL,
      eta_mins INTEGER NOT NULL,
      status TEXT NOT NULL,
      pin TEXT NOT NULL,
      locality TEXT NOT NULL,
      created_at TEXT NOT NULL,
      verified_at TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_handover_orders_owner ON handover_orders (owner_buyer_id)`;

  await sql`
    CREATE TABLE IF NOT EXISTS delivery_slots (
      id TEXT PRIMARY KEY,
      date_label TEXT NOT NULL,
      window_label TEXT NOT NULL,
      label TEXT NOT NULL,
      corridor TEXT NOT NULL,
      capacity_left INTEGER NOT NULL,
      status TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS delivery_bookings (
      booking_id TEXT PRIMARY KEY,
      receipt_id TEXT NOT NULL,
      owner_buyer_id TEXT NOT NULL,
      vendor_name TEXT NOT NULL,
      item TEXT NOT NULL,
      quantity DOUBLE PRECISION NOT NULL,
      unit TEXT NOT NULL,
      total_inr DOUBLE PRECISION NOT NULL,
      slot_id TEXT NOT NULL,
      slot_label TEXT NOT NULL,
      locality TEXT NOT NULL,
      status TEXT NOT NULL,
      cancellation_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_delivery_bookings_owner ON delivery_bookings (owner_buyer_id)`;

  await sql`
    CREATE TABLE IF NOT EXISTS handoff_tickets (
      ticket_id TEXT PRIMARY KEY,
      buyer_id TEXT NOT NULL,
      business_name TEXT NOT NULL,
      verified_caller BOOLEAN NOT NULL DEFAULT FALSE,
      reason TEXT NOT NULL,
      urgency TEXT NOT NULL,
      summary TEXT NOT NULL,
      status TEXT NOT NULL,
      agent_name TEXT,
      queue TEXT NOT NULL,
      callback_sla_mins INTEGER,
      fallback_channel TEXT,
      created_at TEXT NOT NULL
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_handoff_tickets_buyer ON handoff_tickets (buyer_id)`;

  await sql`
    CREATE TABLE IF NOT EXISTS kb_articles (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
      content TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      source TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS improvement_proposals (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      theme TEXT NOT NULL,
      recurrence_count INTEGER NOT NULL DEFAULT 1,
      root_cause TEXT NOT NULL,
      affected_transcripts JSONB NOT NULL DEFAULT '[]'::jsonb,
      patch_type TEXT NOT NULL,
      title TEXT NOT NULL,
      kb_category TEXT,
      kb_keywords JSONB,
      proposed_content TEXT NOT NULL,
      regression_test JSONB NOT NULL,
      validation_status TEXT NOT NULL,
      validation_summary TEXT,
      status TEXT NOT NULL,
      deployed_version INTEGER,
      approved_at TEXT
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS config_versions (
      version INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      label TEXT NOT NULL,
      proposal_id TEXT,
      prompt_rules JSONB NOT NULL DEFAULT '[]'::jsonb,
      custom_kb_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      active BOOLEAN NOT NULL DEFAULT FALSE
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS sos_polls (
      poll_id TEXT PRIMARY KEY,
      item TEXT NOT NULL,
      quantity DOUBLE PRECISION NOT NULL,
      unit TEXT NOT NULL,
      target_price DOUBLE PRECISION NOT NULL,
      locality TEXT NOT NULL,
      radius_label TEXT NOT NULL,
      ttl_minutes INTEGER NOT NULL,
      matched_vendors INTEGER NOT NULL,
      status TEXT NOT NULL,
      expires_at TEXT,
      bids JSONB NOT NULL DEFAULT '[]'::jsonb,
      accepted_bid_id TEXT,
      handover_pin TEXT,
      order_id TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS deal_chats (
      deal_id TEXT PRIMARY KEY,
      vendor_id TEXT NOT NULL,
      vendor_name TEXT NOT NULL,
      item TEXT NOT NULL,
      quantity DOUBLE PRECISION NOT NULL,
      unit TEXT NOT NULL,
      quoted_price DOUBLE PRECISION NOT NULL,
      offer_price DOUBLE PRECISION NOT NULL,
      locality TEXT NOT NULL,
      status TEXT NOT NULL,
      vendor_reply TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
}

function asArray<T>(val: unknown): T[] {
  if (Array.isArray(val)) return val as T[];
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function asObject<T>(val: unknown, fallback: T): T {
  if (val && typeof val === 'object' && !Array.isArray(val)) return val as T;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

async function readSnapshotFromNeon(sql: SqlClient): Promise<Partial<NeonPersistedSnapshot> | null> {
  const [
    invoiceRows,
    orderRows,
    slotRows,
    bookingRows,
    handoffRows,
    kbRows,
    proposalRows,
    versionRows,
    pollRows,
    dealRows,
  ] = await Promise.all([
    sql`SELECT * FROM khata_invoices ORDER BY id ASC`,
    sql`SELECT * FROM handover_orders ORDER BY order_id ASC`,
    sql`SELECT * FROM delivery_slots ORDER BY id ASC`,
    sql`SELECT * FROM delivery_bookings ORDER BY booking_id DESC`,
    sql`SELECT * FROM handoff_tickets ORDER BY created_at DESC LIMIT 50`,
    sql`SELECT * FROM kb_articles ORDER BY id ASC`,
    sql`SELECT * FROM improvement_proposals ORDER BY id DESC`,
    sql`SELECT * FROM config_versions ORDER BY version ASC`,
    sql`SELECT * FROM sos_polls ORDER BY updated_at ASC LIMIT 50`,
    sql`SELECT * FROM deal_chats ORDER BY updated_at ASC LIMIT 50`,
  ]);

  const hasAnySeed =
    invoiceRows.length > 0 ||
    slotRows.length > 0 ||
    bookingRows.length > 0 ||
    versionRows.length > 0;
  if (!hasAnySeed) return null;

  const configVersions: ConfigVersionRecord[] = versionRows.map((r) => ({
    version: Number(r.version),
    createdAt: String(r.created_at),
    label: String(r.label),
    proposalId: r.proposal_id ? String(r.proposal_id) : undefined,
    promptRules: asArray<string>(r.prompt_rules),
    customKbIds: asArray<string>(r.custom_kb_ids),
    active: Boolean(r.active),
  }));

  const activeVer = configVersions.find((v) => v.active) || configVersions[configVersions.length - 1];

  return {
    invoices: invoiceRows.map((r) => ({
      id: String(r.id),
      ownerBuyerId: String(r.owner_buyer_id),
      vendorId: String(r.vendor_id),
      vendorName: String(r.vendor_name),
      amountInr: Number(r.amount_inr),
      creditDays: Number(r.credit_days),
      dueInDays: Number(r.due_in_days),
      dueDate: String(r.due_date),
      status: r.status === 'settled' ? 'settled' : 'due',
      upiId: String(r.upi_id),
      itemsSummary: String(r.items_summary),
      utrRef: r.utr_ref ? String(r.utr_ref) : undefined,
      settledAt: r.settled_at ? String(r.settled_at) : undefined,
    })),
    orders: orderRows.map((r) => ({
      orderId: String(r.order_id),
      ownerBuyerId: String(r.owner_buyer_id),
      vendorName: String(r.vendor_name),
      itemSummary: String(r.item_summary),
      totalInr: Number(r.total_inr),
      etaMins: Number(r.eta_mins),
      status:
        r.status === 'delivered'
          ? 'delivered'
          : r.status === 'arriving'
            ? 'arriving'
            : 'dispatched',
      pin: String(r.pin),
      locality: String(r.locality),
      createdAt: String(r.created_at),
      verifiedAt: r.verified_at ? String(r.verified_at) : undefined,
    })),
    slots: slotRows.map((r) => ({
      id: String(r.id),
      dateLabel: String(r.date_label),
      window: String(r.window_label),
      label: String(r.label),
      corridor: String(r.corridor) as CorridorId,
      capacityLeft: Number(r.capacity_left),
      status: r.status === 'full' ? 'full' : 'available',
    })),
    bookings: bookingRows.map((r) => ({
      bookingId: String(r.booking_id),
      receiptId: String(r.receipt_id),
      ownerBuyerId: String(r.owner_buyer_id),
      vendorName: String(r.vendor_name),
      item: String(r.item),
      quantity: Number(r.quantity),
      unit: String(r.unit),
      totalInr: Number(r.total_inr),
      slotId: String(r.slot_id),
      slotLabel: String(r.slot_label),
      locality: String(r.locality),
      status:
        r.status === 'cancelled'
          ? 'cancelled'
          : r.status === 'rescheduled'
            ? 'rescheduled'
            : 'confirmed',
      cancellationReason: r.cancellation_reason ? String(r.cancellation_reason) : undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })),
    handoffs: handoffRows.map((r) => ({
      ticketId: String(r.ticket_id),
      buyerId: String(r.buyer_id),
      businessName: String(r.business_name),
      verifiedCaller: Boolean(r.verified_caller),
      reason: String(r.reason),
      urgency:
        r.urgency === 'critical' ? 'critical' : r.urgency === 'high' ? 'high' : 'normal',
      summary: String(r.summary),
      status: r.status === 'callback_scheduled' ? 'callback_scheduled' : 'transferred',
      agentName: r.agent_name ? String(r.agent_name) : undefined,
      queue: String(r.queue),
      callbackSlaMins: r.callback_sla_mins !== null && r.callback_sla_mins !== undefined
        ? Number(r.callback_sla_mins)
        : undefined,
      fallbackChannel: r.fallback_channel ? String(r.fallback_channel) : undefined,
      createdAt: String(r.created_at),
    })),
    customKbArticles: kbRows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      category: String(r.category),
      keywords: asArray<string>(r.keywords),
      content: String(r.content),
      updatedAt: String(r.updated_at),
      source: r.source === 'self_improve' ? 'self_improve' : 'core',
      version: Number(r.version),
    })),
    proposals: proposalRows.map((r) => ({
      id: String(r.id),
      createdAt: String(r.created_at),
      theme: String(r.theme),
      recurrenceCount: Number(r.recurrence_count),
      rootCause: String(r.root_cause),
      affectedTranscripts: asArray<string>(r.affected_transcripts),
      patchType: r.patch_type === 'prompt_rule' ? 'prompt_rule' : 'kb_article',
      title: String(r.title),
      kbCategory: r.kb_category ? String(r.kb_category) : undefined,
      kbKeywords: r.kb_keywords ? asArray<string>(r.kb_keywords) : undefined,
      proposedContent: String(r.proposed_content),
      regressionTest: asObject(r.regression_test, {
        prompt: '',
        expectedKeywords: [],
        forbiddenKeywords: [],
        description: '',
      }),
      validationStatus:
        r.validation_status === 'validated'
          ? 'validated'
          : r.validation_status === 'failed'
            ? 'failed'
            : 'draft',
      validationSummary: r.validation_summary ? String(r.validation_summary) : undefined,
      status:
        r.status === 'approved'
          ? 'approved'
          : r.status === 'rejected'
            ? 'rejected'
            : r.status === 'rolled_back'
              ? 'rolled_back'
              : 'pending_approval',
      deployedVersion:
        r.deployed_version !== null && r.deployed_version !== undefined
          ? Number(r.deployed_version)
          : undefined,
      approvedAt: r.approved_at ? String(r.approved_at) : undefined,
    })),
    configVersions,
    activePromptRules: activeVer ? [...activeVer.promptRules] : [],
    polls: pollRows.map((r) => ({
      kind: 'sos',
      pollId: String(r.poll_id),
      item: String(r.item),
      quantity: Number(r.quantity),
      unit: String(r.unit),
      targetPrice: Number(r.target_price),
      locality: String(r.locality),
      radiusLabel: String(r.radius_label),
      ttlMinutes: Number(r.ttl_minutes),
      matchedVendors: Number(r.matched_vendors),
      status:
        r.status === 'live'
          ? 'live'
          : r.status === 'accepted'
            ? 'accepted'
            : r.status === 'cancelled'
              ? 'cancelled'
              : 'pending_confirmation',
      expiresAt: r.expires_at ? String(r.expires_at) : undefined,
      bids: asArray<SosVendorBid>(r.bids),
      acceptedBidId: r.accepted_bid_id ? String(r.accepted_bid_id) : undefined,
      handoverPin: r.handover_pin ? String(r.handover_pin) : undefined,
      orderId: r.order_id ? String(r.order_id) : undefined,
    })),
    deals: dealRows.map((r) => ({
      kind: 'deal_chat',
      dealId: String(r.deal_id),
      vendorId: String(r.vendor_id),
      vendorName: String(r.vendor_name),
      item: String(r.item),
      quantity: Number(r.quantity),
      unit: String(r.unit),
      quotedPrice: Number(r.quoted_price),
      offerPrice: Number(r.offer_price),
      locality: String(r.locality),
      status: r.status === 'open' ? 'open' : 'pending_confirmation',
      vendorReply: r.vendor_reply ? String(r.vendor_reply) : undefined,
    })),
  };
}

async function writeSnapshotToNeon(sql: SqlClient, snap: NeonPersistedSnapshot): Promise<void> {
  await sql.transaction((tx) => {
    const ops = [];

    for (const inv of snap.invoices) {
      ops.push(tx`
        INSERT INTO khata_invoices (
          id, owner_buyer_id, vendor_id, vendor_name, amount_inr, credit_days,
          due_in_days, due_date, status, upi_id, items_summary, utr_ref, settled_at, updated_at
        ) VALUES (
          ${inv.id}, ${inv.ownerBuyerId || 'RM-BUY-2026-0412'}, ${inv.vendorId}, ${inv.vendorName},
          ${inv.amountInr}, ${inv.creditDays}, ${inv.dueInDays}, ${inv.dueDate}, ${inv.status},
          ${inv.upiId}, ${inv.itemsSummary}, ${inv.utrRef ?? null}, ${inv.settledAt ?? null}, NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          amount_inr = EXCLUDED.amount_inr,
          due_in_days = EXCLUDED.due_in_days,
          utr_ref = EXCLUDED.utr_ref,
          settled_at = EXCLUDED.settled_at,
          updated_at = NOW()
      `);
    }

    for (const ord of snap.orders) {
      ops.push(tx`
        INSERT INTO handover_orders (
          order_id, owner_buyer_id, vendor_name, item_summary, total_inr,
          eta_mins, status, pin, locality, created_at, verified_at, updated_at
        ) VALUES (
          ${ord.orderId}, ${ord.ownerBuyerId || 'RM-BUY-2026-0412'}, ${ord.vendorName},
          ${ord.itemSummary}, ${ord.totalInr}, ${ord.etaMins}, ${ord.status}, ${ord.pin},
          ${ord.locality}, ${ord.createdAt}, ${ord.verifiedAt ?? null}, NOW()
        )
        ON CONFLICT (order_id) DO UPDATE SET
          status = EXCLUDED.status,
          eta_mins = EXCLUDED.eta_mins,
          verified_at = EXCLUDED.verified_at,
          updated_at = NOW()
      `);
    }

    for (const slot of snap.slots) {
      ops.push(tx`
        INSERT INTO delivery_slots (
          id, date_label, window_label, label, corridor, capacity_left, status, updated_at
        ) VALUES (
          ${slot.id}, ${slot.dateLabel}, ${slot.window}, ${slot.label},
          ${slot.corridor}, ${slot.capacityLeft}, ${slot.status}, NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          capacity_left = EXCLUDED.capacity_left,
          status = EXCLUDED.status,
          updated_at = NOW()
      `);
    }

    for (const bk of snap.bookings) {
      ops.push(tx`
        INSERT INTO delivery_bookings (
          booking_id, receipt_id, owner_buyer_id, vendor_name, item, quantity, unit,
          total_inr, slot_id, slot_label, locality, status, cancellation_reason, created_at, updated_at
        ) VALUES (
          ${bk.bookingId}, ${bk.receiptId}, ${bk.ownerBuyerId}, ${bk.vendorName}, ${bk.item},
          ${bk.quantity}, ${bk.unit}, ${bk.totalInr}, ${bk.slotId}, ${bk.slotLabel},
          ${bk.locality}, ${bk.status}, ${bk.cancellationReason ?? null}, ${bk.createdAt}, ${bk.updatedAt}
        )
        ON CONFLICT (booking_id) DO UPDATE SET
          receipt_id = EXCLUDED.receipt_id,
          slot_id = EXCLUDED.slot_id,
          slot_label = EXCLUDED.slot_label,
          status = EXCLUDED.status,
          cancellation_reason = EXCLUDED.cancellation_reason,
          updated_at = EXCLUDED.updated_at
      `);
    }

    for (const tk of snap.handoffs) {
      ops.push(tx`
        INSERT INTO handoff_tickets (
          ticket_id, buyer_id, business_name, verified_caller, reason, urgency, summary,
          status, agent_name, queue, callback_sla_mins, fallback_channel, created_at
        ) VALUES (
          ${tk.ticketId}, ${tk.buyerId}, ${tk.businessName}, ${tk.verifiedCaller}, ${tk.reason},
          ${tk.urgency}, ${tk.summary}, ${tk.status}, ${tk.agentName ?? null}, ${tk.queue},
          ${tk.callbackSlaMins ?? null}, ${tk.fallbackChannel ?? null}, ${tk.createdAt}
        )
        ON CONFLICT (ticket_id) DO UPDATE SET
          status = EXCLUDED.status,
          summary = EXCLUDED.summary
      `);
    }

    for (const art of snap.customKbArticles) {
      ops.push(tx`
        INSERT INTO kb_articles (
          id, title, category, keywords, content, updated_at, source, version
        ) VALUES (
          ${art.id}, ${art.title}, ${art.category}, ${JSON.stringify(art.keywords)}::jsonb,
          ${art.content}, ${art.updatedAt}, ${art.source}, ${art.version}
        )
        ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          category = EXCLUDED.category,
          keywords = EXCLUDED.keywords,
          content = EXCLUDED.content,
          updated_at = EXCLUDED.updated_at,
          version = EXCLUDED.version
      `);
    }

    for (const p of snap.proposals) {
      ops.push(tx`
        INSERT INTO improvement_proposals (
          id, created_at, theme, recurrence_count, root_cause, affected_transcripts,
          patch_type, title, kb_category, kb_keywords, proposed_content, regression_test,
          validation_status, validation_summary, status, deployed_version, approved_at
        ) VALUES (
          ${p.id}, ${p.createdAt}, ${p.theme}, ${p.recurrenceCount}, ${p.rootCause},
          ${JSON.stringify(p.affectedTranscripts)}::jsonb, ${p.patchType}, ${p.title},
          ${p.kbCategory ?? null}, ${p.kbKeywords ? JSON.stringify(p.kbKeywords) : null}::jsonb,
          ${p.proposedContent}, ${JSON.stringify(p.regressionTest)}::jsonb,
          ${p.validationStatus}, ${p.validationSummary ?? null}, ${p.status},
          ${p.deployedVersion ?? null}, ${p.approvedAt ?? null}
        )
        ON CONFLICT (id) DO UPDATE SET
          validation_status = EXCLUDED.validation_status,
          validation_summary = EXCLUDED.validation_summary,
          status = EXCLUDED.status,
          deployed_version = EXCLUDED.deployed_version,
          approved_at = EXCLUDED.approved_at
      `);
    }

    for (const v of snap.configVersions) {
      ops.push(tx`
        INSERT INTO config_versions (
          version, created_at, label, proposal_id, prompt_rules, custom_kb_ids, active
        ) VALUES (
          ${v.version}, ${v.createdAt}, ${v.label}, ${v.proposalId ?? null},
          ${JSON.stringify(v.promptRules)}::jsonb, ${JSON.stringify(v.customKbIds)}::jsonb,
          ${v.active}
        )
        ON CONFLICT (version) DO UPDATE SET
          label = EXCLUDED.label,
          prompt_rules = EXCLUDED.prompt_rules,
          custom_kb_ids = EXCLUDED.custom_kb_ids,
          active = EXCLUDED.active
      `);
    }

    for (const poll of snap.polls) {
      ops.push(tx`
        INSERT INTO sos_polls (
          poll_id, item, quantity, unit, target_price, locality, radius_label,
          ttl_minutes, matched_vendors, status, expires_at, bids,
          accepted_bid_id, handover_pin, order_id, updated_at
        ) VALUES (
          ${poll.pollId}, ${poll.item}, ${poll.quantity}, ${poll.unit}, ${poll.targetPrice},
          ${poll.locality}, ${poll.radiusLabel}, ${poll.ttlMinutes}, ${poll.matchedVendors},
          ${poll.status}, ${poll.expiresAt ?? null}, ${JSON.stringify(poll.bids)}::jsonb,
          ${poll.acceptedBidId ?? null}, ${poll.handoverPin ?? null}, ${poll.orderId ?? null}, NOW()
        )
        ON CONFLICT (poll_id) DO UPDATE SET
          status = EXCLUDED.status,
          bids = EXCLUDED.bids,
          accepted_bid_id = EXCLUDED.accepted_bid_id,
          handover_pin = EXCLUDED.handover_pin,
          order_id = EXCLUDED.order_id,
          updated_at = NOW()
      `);
    }

    for (const deal of snap.deals) {
      ops.push(tx`
        INSERT INTO deal_chats (
          deal_id, vendor_id, vendor_name, item, quantity, unit,
          quoted_price, offer_price, locality, status, vendor_reply, updated_at
        ) VALUES (
          ${deal.dealId}, ${deal.vendorId}, ${deal.vendorName}, ${deal.item},
          ${deal.quantity}, ${deal.unit}, ${deal.quotedPrice}, ${deal.offerPrice},
          ${deal.locality}, ${deal.status}, ${deal.vendorReply ?? null}, NOW()
        )
        ON CONFLICT (deal_id) DO UPDATE SET
          offer_price = EXCLUDED.offer_price,
          status = EXCLUDED.status,
          vendor_reply = EXCLUDED.vendor_reply,
          updated_at = NOW()
      `);
    }

    return ops;
  });
}

/**
 * Single safe initialization pass when DATABASE_URL is provided.
 * Never enters tight reconnect loops and falls back cleanly if unconfigured/offline.
 */
export async function initNeonDb(
  seedSnapshot: NeonPersistedSnapshot,
): Promise<Partial<NeonPersistedSnapshot> | null> {
  const sql = getOrCreateClient();
  if (!sql) {
    connected = false;
    return null;
  }

  try {
    await ensureSchema(sql);
    const existing = await readSnapshotFromNeon(sql);
    if (existing) {
      connected = true;
      console.log('[neonDb] Connected and hydrated persisted state from Neon PostgreSQL.');
      return existing;
    }

    await writeSnapshotToNeon(sql, seedSnapshot);
    connected = true;
    console.log('[neonDb] Connected and seeded initial RestroMart tables in Neon PostgreSQL.');
    return null;
  } catch (err) {
    connected = false;
    console.warn('[neonDb] Unable to initialize Neon PostgreSQL; continuing with local fallback:', sanitizeDbError(err));
    return null;
  }
}

async function drainSyncQueue(): Promise<void> {
  if (!connected || !sqlClient || !pendingSnapshot) return;
  const next = pendingSnapshot;
  pendingSnapshot = null;
  try {
    await writeSnapshotToNeon(sqlClient, next);
  } catch (err) {
    console.warn('[neonDb] Failed to sync snapshot to Neon PostgreSQL:', sanitizeDbError(err));
  }
  if (pendingSnapshot) {
    await drainSyncQueue();
  }
}

/**
 * Serialized, debounced write-through sync so rapid updates (e.g. SSE vendor bids)
 * coalesce cleanly into a single parameterized PostgreSQL transaction.
 */
export function queueNeonSync(snapshot: NeonPersistedSnapshot): void {
  if (!connected || !sqlClient) return;
  pendingSnapshot = structuredClone(snapshot);
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!flushInFlight) {
      flushInFlight = drainSyncQueue().finally(() => {
        flushInFlight = null;
      });
    }
  }, 120);
}
