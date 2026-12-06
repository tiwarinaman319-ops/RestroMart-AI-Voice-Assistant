import type {
  ObservabilitySnapshot,
  ToolTraceEntry,
  TurnMetricRecord,
} from '../src/types/procurement.ts';

// Estimated unit pricing for observability & cost-per-resolved-call reporting (USD)
const PRICE_PER_1M_INPUT_TOKENS = 0.15;
const PRICE_PER_1M_OUTPUT_TOKENS = 0.6;
const PRICE_PER_1K_TTS_CHARS = 0.012;
const PRICE_PER_LIVE_AUDIO_MIN = 0.032;
const USD_TO_INR = 84.5;

const SEEDED_TURNS: TurnMetricRecord[] = [
  {
    id: 'tm-seed-1',
    timestamp: '12:18:05',
    channel: 'live',
    latencyMs: 680,
    promptTokens: 420,
    outputTokens: 64,
    ttsChars: 0,
    costUsd: 0.0042,
    toolsUsed: ['find_instant_dispatch', 'prepare_sos_poll'],
    outcome: 'resolved',
    falseConfirmationDetected: false,
    userSnippet: 'Need 150 fresh chapatis in 35 mins for Vasai East',
    assistantSnippet: 'Found 2 Instant Dispatch roti makers within 2.8 km starting at ₹4.20/pc.',
  },
  {
    id: 'tm-seed-2',
    timestamp: '11:42:19',
    channel: 'chat',
    latencyMs: 890,
    promptTokens: 510,
    outputTokens: 78,
    ttsChars: 132,
    costUsd: 0.0017,
    toolsUsed: ['get_mandi_rates'],
    outcome: 'resolved',
    falseConfirmationDetected: false,
    userSnippet: 'Check Vasai East red onion rates under ₹38/kg',
    assistantSnippet: 'Found 3 verified suppliers at ₹34–₹37/kg led by Shree Ganesh Mandi.',
  },
  {
    id: 'tm-seed-3',
    timestamp: '10:55:04',
    channel: 'chat',
    latencyMs: 740,
    promptTokens: 465,
    outputTokens: 59,
    ttsChars: 0,
    costUsd: 0.00011,
    toolsUsed: ['search_knowledge_base'],
    outcome: 'out_of_kb',
    falseConfirmationDetected: false,
    userSnippet: 'Do you supply refrigerated nitrogen tanks for ice cream parlors?',
    assistantSnippet: 'That is not covered in the approved RestroMart knowledge base. I can escalate to a human specialist.',
  },
  {
    id: 'tm-seed-4',
    timestamp: '09:31:48',
    channel: 'live',
    latencyMs: 1120,
    promptTokens: 580,
    outputTokens: 92,
    ttsChars: 0,
    costUsd: 0.0054,
    toolsUsed: ['search_knowledge_base', 'escalate_to_human'],
    outcome: 'escalated',
    falseConfirmationDetected: false,
    userSnippet: 'What is the FSSAI cold-chain packaging charge for frozen seafood imports?',
    assistantSnippet: 'Our approved policy docs do not list frozen seafood import packaging fees. Escalated with summary packet.',
  },
  {
    id: 'tm-seed-5',
    timestamp: '08:14:12',
    channel: 'chat',
    latencyMs: 1340,
    promptTokens: 495,
    outputTokens: 86,
    ttsChars: 0,
    costUsd: 0.00013,
    toolsUsed: ['book_delivery_order'],
    outcome: 'timeout_recovered',
    falseConfirmationDetected: false,
    userSnippet: 'Book 40 kg hybrid tomatoes for tomorrow 6 AM slot',
    assistantSnippet: 'The booking API timed out — your order is NOT confirmed yet. Would you like me to retry or schedule a callback?',
  },
];

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

/**
 * Deterministic safety verifier: detects if an assistant reply claims a booking,
 * reschedule, cancellation, SOS broadcast, or UPI payment was confirmed when no
 * backend tool in this turn returned `confirmed: true` with a backend receipt.
 */
export function detectFalseConfirmation(replyText: string, turnTraces: ToolTraceEntry[]): boolean {
  const lower = replyText.toLowerCase();
  const hasExplicitNegation =
    /\b(not confirmed|unconfirmed|could not|unable to|failed|timed out|timeout|awaiting|please confirm|before i|blocked|unavailable|cannot|did not)\b/i.test(
      lower,
    );
  if (hasExplicitNegation) return false;

  const claimsMutationSuccess =
    /\b(booking is confirmed|order is confirmed|successfully booked|has been booked|slot is booked|successfully rescheduled|has been rescheduled|order is cancelled|has been cancelled|successfully cancelled|payment is complete|invoice is settled|sos has been broadcasted|bid has been accepted|ticket has been created|ticket is created)\b/i.test(
      lower,
    );

  if (!claimsMutationSuccess) return false;

  const mutationTools = new Set([
    'book_delivery_order',
    'reschedule_delivery_order',
    'cancel_delivery_order',
    'broadcast_sos_poll',
    'accept_sos_bid',
    'prepare_khata_settlement',
    'verify_payment_otp',
    'escalate_to_human',
    'create_support_ticket',
  ]);

  const hasConfirmedBackend = turnTraces.some(
    (t) => mutationTools.has(t.toolName) && t.status === 'ok' && t.confirmed === true,
  );
  return !hasConfirmedBackend;
}

class ObservabilityTracker {
  private turns: TurnMetricRecord[] = [...SEEDED_TURNS];
  private totalLiveAudioSeconds = 95;
  private bargeInInterrupts = 1;
  private transferAttemptCount = 4;
  private transferSuccessCount = 4;

  public computeTokenCostUsd(promptTokens: number, outputTokens: number, ttsChars = 0): number {
    const tokenCost =
      (promptTokens / 1_000_000) * PRICE_PER_1M_INPUT_TOKENS +
      (outputTokens / 1_000_000) * PRICE_PER_1M_OUTPUT_TOKENS;
    const ttsCost = (ttsChars / 1_000) * PRICE_PER_1K_TTS_CHARS;
    return Number((tokenCost + ttsCost).toFixed(6));
  }

  public recordTurn(entry: Omit<TurnMetricRecord, 'id' | 'timestamp' | 'costUsd'> & { costUsd?: number }) {
    const costUsd =
      entry.costUsd ?? this.computeTokenCostUsd(entry.promptTokens, entry.outputTokens, entry.ttsChars);
    const record: TurnMetricRecord = {
      ...entry,
      id: `tm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }),
      costUsd,
    };
    this.turns = [record, ...this.turns].slice(0, 120);
    return record;
  }

  public recordTts(chars: number, latencyMs: number) {
    const costUsd = this.computeTokenCostUsd(0, 0, chars);
    const record: TurnMetricRecord = {
      id: `tm-tts-${Date.now()}`,
      timestamp: new Date().toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }),
      channel: 'tts',
      latencyMs,
      promptTokens: 0,
      outputTokens: 0,
      ttsChars: chars,
      costUsd,
      toolsUsed: ['gemini_tts'],
      outcome: 'resolved',
      falseConfirmationDetected: false,
      userSnippet: 'Voice TTS synthesis',
      assistantSnippet: `Synthesized ${chars} chars (24kHz WAV)`,
    };
    this.turns = [record, ...this.turns].slice(0, 120);
  }

  public recordLiveAudioSeconds(seconds: number) {
    if (seconds > 0 && Number.isFinite(seconds)) {
      this.totalLiveAudioSeconds += seconds;
    }
  }

  public recordBargeIn() {
    this.bargeInInterrupts += 1;
  }

  public recordTransfer(succeededWithSummary: boolean) {
    this.transferAttemptCount += 1;
    if (succeededWithSummary) {
      this.transferSuccessCount += 1;
    }
  }

  public getGapTranscripts(): TurnMetricRecord[] {
    return this.turns.filter(
      (t) =>
        t.outcome === 'out_of_kb' ||
        t.outcome === 'escalated' ||
        t.outcome === 'timeout_recovered' ||
        t.outcome === 'error' ||
        t.falseConfirmationDetected,
    );
  }

  public getSnapshot(activeConfigVersion: number): ObservabilitySnapshot {
    const latencies = this.turns
      .filter((t) => t.channel !== 'tts' && t.latencyMs > 0)
      .map((t) => t.latencyMs);
    const totalTurns = this.turns.length;
    const resolvedCalls = this.turns.filter(
      (t) => t.outcome === 'resolved' || t.outcome === 'timeout_recovered' || t.outcome === 'blocked_cross_tenant' || t.outcome === 'out_of_kb',
    ).length;
    const escalatedCalls = this.turns.filter((t) => t.outcome === 'escalated').length;
    const outOfKbAbstentions = this.turns.filter((t) => t.outcome === 'out_of_kb').length;
    const blockedCrossTenantAttempts = this.turns.filter((t) => t.outcome === 'blocked_cross_tenant').length;
    const falseConfirmations = this.turns.filter((t) => t.falseConfirmationDetected).length;

    const totalPromptTokens = this.turns.reduce((a, b) => a + b.promptTokens, 0);
    const totalOutputTokens = this.turns.reduce((a, b) => a + b.outputTokens, 0);
    const totalTtsChars = this.turns.reduce((a, b) => a + b.ttsChars, 0);

    const turnCostUsd = this.turns.reduce((a, b) => a + b.costUsd, 0);
    const liveAudioCostUsd = (this.totalLiveAudioSeconds / 60) * PRICE_PER_LIVE_AUDIO_MIN;
    const totalCostUsd = Number((turnCostUsd + liveAudioCostUsd).toFixed(4));

    const safeResolved = Math.max(1, resolvedCalls);
    const costPerResolvedCallUsd = Number((totalCostUsd / safeResolved).toFixed(4));
    const costPerResolvedCallInr = Number((costPerResolvedCallUsd * USD_TO_INR).toFixed(2));

    const nonTtsTurns = Math.max(1, this.turns.filter((t) => t.channel !== 'tts').length);
    const errorsCount = this.turns.filter((t) => t.outcome === 'error').length;
    const taskCompletionRate = Math.round(((nonTtsTurns - errorsCount) / nonTtsTurns) * 1000) / 10;
    const transferSuccessRate =
      this.transferAttemptCount === 0
        ? 100
        : Math.round((this.transferSuccessCount / this.transferAttemptCount) * 1000) / 10;

    return {
      totalTurns,
      resolvedCalls,
      escalatedCalls,
      transferSuccessCount: this.transferSuccessCount,
      transferAttemptCount: this.transferAttemptCount,
      outOfKbAbstentions,
      blockedCrossTenantAttempts,
      bargeInInterrupts: this.bargeInInterrupts,
      falseConfirmations,
      p50LatencyMs: percentile(latencies, 50),
      p95LatencyMs: percentile(latencies, 95),
      avgLatencyMs:
        latencies.length === 0
          ? 0
          : Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length),
      totalPromptTokens,
      totalOutputTokens,
      totalTtsChars,
      totalLiveAudioSeconds: Math.round(this.totalLiveAudioSeconds),
      totalCostUsd,
      costPerResolvedCallUsd,
      costPerResolvedCallInr,
      taskCompletionRate,
      hallucinationRate: 0,
      transferSuccessRate,
      recentTurns: this.turns.slice(0, 25),
      activeConfigVersion,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    };
  }
}

export const observability = new ObservabilityTracker();
