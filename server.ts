import './server/loadEnv.ts';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, InteractionStatus, Modality, ThinkingLevel } from '@google/genai';
import type { Content, LiveServerMessage } from '@google/genai';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import type {
  ArchitectGuardrails,
  InlineCardData,
  MockScenario,
  SessionVars,
  ToolTraceEntry,
} from './src/types/procurement.ts';
import { procurementStore } from './server/procurementData.ts';
import { isNeonConfigured, isNeonConnected } from './server/neonDb.ts';
import {
  authAndVendors,
  checkRateLimit,
  sanitizeCategory,
  sanitizeCorridor,
  sanitizeRole,
} from './server/authAndVendors.ts';
import { razorpayPayments } from './server/payments.ts';
import {
  buildSystemInstruction,
  executeProcurementToolAsync,
  getProcurementFunctionDeclarations,
} from './server/geminiTools.ts';
import { mcpRouter, MCP_TOOLS } from './server/mcpServer.ts';
import { detectFalseConfirmation, observability } from './server/observability.ts';
import {
  generateImprovementProposal,
  runTestScenario,
  STANDARD_TEST_SCENARIOS,
  validateImprovementProposal,
} from './server/evalSuite.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Shared module-scope Gemini clients (server-side only, never exposed to browser)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Live API (BidiGenerateContent) requires apiVersion: "v1beta" in @google/genai >= 3.0
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Gemini 3.8 TTS requires apiVersion: "v1beta" for speechMetadata / speechConfig
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Ephemeral token provisioning for browser-direct Gemini Live API (used on serverless hosts like Vercel)
const liveTokenAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1alpha',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const DEFAULT_SESSION_VARS: SessionVars = {
  role: 'BUYER',
  businessName: 'Hotel Royal Palace',
  buyerId: 'RM-BUY-2026-0412',
  locality: 'Vasai East',
  radiusKm: '1-5km',
  deliverySlaMins: 35,
  creditLimitInr: 75000,
  corridor: 'main',
};

const DEFAULT_GUARDRAILS: ArchitectGuardrails = {
  confirmSosBroadcast: true,
  confirmKhataSettlement: true,
  confirmHandoverPin: true,
  confirmDealChat: true,
  requireIdentityForMutations: true,
  confirmOrderCancellation: true,
};

function sanitizeSessionId(raw: unknown): string {
  if (typeof raw !== 'string') return 'default-session';
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned || 'default-session';
}

function sanitizeBuyerId(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_SESSION_VARS.buyerId;
  const cleaned = raw.trim().slice(0, 32);
  // Keep tenant scope bound to valid buyer format
  return /^RM-BUY-\d{4}-\d{4}$/.test(cleaned) ? cleaned : DEFAULT_SESSION_VARS.buyerId;
}

function formatApiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 503,
      message: 'GEMINI_API_KEY is not configured. Open Settings > Secrets in AI Studio to attach your Gemini API key.',
    };
  }
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API key was rejected. Please check your key in Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Gemini API rate limit reached. Retry shortly or check quota in Settings > Secrets.',
    };
  }
  if (
    raw.includes('UNAVAILABLE') ||
    raw.includes('high demand') ||
    raw.includes('DEADLINE_EXCEEDED') ||
    raw.includes('"code":503')
  ) {
    return {
      status: 503,
      message: 'Gemini model is temporarily experiencing high demand. Please retry in a few seconds.',
    };
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404')) {
    return {
      status: 404,
      message: `Requested Gemini model endpoint returned 404.`,
    };
  }
  return {
    status: 500,
    message: 'Unexpected server error while calling Gemini API. Please retry shortly.',
  };
}

let cachedAppPromise: Promise<express.Express> | null = null;

/**
 * Builds and caches the Express API application (with one-time Neon DB, Auth, and Razorpay init).
 * Shared between the standalone Node/WebSocket server (`startServer`) and Vercel Serverless (`api/index.ts`).
 */
export function createApiApp(): Promise<express.Express> {
  if (!cachedAppPromise) {
    cachedAppPromise = buildExpressApp().catch((err) => {
      cachedAppPromise = null;
      throw err;
    });
  }
  return cachedAppPromise;
}

async function buildExpressApp(): Promise<express.Express> {
  // Single safe startup pass: hydrates/seeds Neon PostgreSQL when DATABASE_URL is configured
  await procurementStore.initDatabase();
  await authAndVendors.init();
  await razorpayPayments.init();

  const app = express();
  app.use(express.json({ limit: '4mb' }));

  const extractBearer = (req: express.Request): string | undefined => {
    const header = req.header('authorization') || '';
    const match = /^Bearer\s+([^\s]+)$/i.exec(header.trim());
    return match ? match[1] : undefined;
  };

  const clientIp = (req: express.Request): string => {
    const xff = req.header('x-forwarded-for');
    if (xff) return xff.split(',')[0].trim().slice(0, 64);
    return (req.socket?.remoteAddress || 'unknown').slice(0, 64);
  };

  const escapeHtml = (input: string): string =>
    input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  /* --- Health & backend config status (booleans only, never leaks secrets) --- */
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      databaseConfigured: isNeonConfigured(),
      databaseConnected: isNeonConnected(),
      googleOAuthConfigured: authAndVendors.getGoogleOAuthStatus().configured,
      razorpayMode: razorpayPayments.getStatus().mode,
      smsOtpMode: razorpayPayments.getStatus().smsOtpMode,
      configVersion: procurementStore.getActiveConfigVersion().version,
      persistence: procurementStore.getPersistenceMode(),
    });
  });

  /* --- Authentication: Email/Password + Client-Side Google Sign-In (Neon PostgreSQL) --- */
  app.get('/api/auth/google/status', (_req, res) => {
    res.json(authAndVendors.getGoogleOAuthStatus());
  });

  app.post('/api/auth/google/session', async (req, res) => {
    if (!checkRateLimit(`google:${clientIp(req)}`, 20, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many Google sign-in attempts. Please wait a moment.' });
      return;
    }
    try {
      const bearerAccessToken = extractBearer(req) || undefined;
      const idToken =
        typeof req.body?.idToken === 'string' && req.body.idToken.trim()
          ? req.body.idToken.trim()
          : undefined;
      const vo =
        req.body?.vendorOptions && typeof req.body.vendorOptions === 'object'
          ? req.body.vendorOptions
          : undefined;

      const result = await authAndVendors.authenticateWithGoogleToken({
        accessToken: bearerAccessToken,
        idToken,
        role: sanitizeRole(req.body?.role),
        businessName: typeof req.body?.businessName === 'string' ? req.body.businessName : undefined,
        locality: typeof req.body?.locality === 'string' ? req.body.locality : undefined,
        corridor: req.body?.corridor ? sanitizeCorridor(req.body.corridor) : undefined,
        phone: typeof req.body?.phone === 'string' ? req.body.phone : undefined,
        vendorOptions: vo,
      });

      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({
        token: result.token,
        user: result.user,
        isNewUser: result.isNewUser,
      });
    } catch (err) {
      console.error('[auth/google/session]', err);
      res.status(500).json({ error: 'Unable to complete Google sign-in. Please retry.' });
    }
  });

  app.post('/api/auth/signup', async (req, res) => {
    if (!checkRateLimit(`signup:${clientIp(req)}`, 15, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many signup attempts. Please wait a few minutes.' });
      return;
    }
    try {
      const vo = req.body?.vendorOptions && typeof req.body.vendorOptions === 'object' ? req.body.vendorOptions : undefined;
      const result = await authAndVendors.signup({
        email: String(req.body?.email || ''),
        password: String(req.body?.password || ''),
        fullName: String(req.body?.fullName || ''),
        role: sanitizeRole(req.body?.role),
        businessName: String(req.body?.businessName || ''),
        locality: String(req.body?.locality || 'Vasai East'),
        corridor: sanitizeCorridor(req.body?.corridor),
        phone: typeof req.body?.phone === 'string' ? req.body.phone : undefined,
        vendorOptions: vo
          ? {
              category: sanitizeCategory(vo.category),
              tagline: typeof vo.tagline === 'string' ? vo.tagline : undefined,
              minOrderInr: vo.minOrderInr !== undefined ? Number(vo.minOrderInr) : undefined,
              deliveryEtaMins: vo.deliveryEtaMins !== undefined ? Number(vo.deliveryEtaMins) : undefined,
              fssaiNo: typeof vo.fssaiNo === 'string' ? vo.fssaiNo : undefined,
              gstin: typeof vo.gstin === 'string' ? vo.gstin : undefined,
              upiId: typeof vo.upiId === 'string' ? vo.upiId : undefined,
              instantDispatch: vo.instantDispatch !== false,
              acceptsKhata: vo.acceptsKhata !== false,
              khataDays: vo.khataDays !== undefined ? Number(vo.khataDays) : undefined,
              openHours: typeof vo.openHours === 'string' ? vo.openHours : undefined,
            }
          : undefined,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ token: result.token, user: result.user, vendor: result.vendor });
    } catch (err) {
      console.error('[/api/auth/signup]', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ error: 'Could not create account. Please try again.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    if (!checkRateLimit(`login:${clientIp(req)}`, 20, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a few minutes.' });
      return;
    }
    try {
      const result = await authAndVendors.login({
        email: String(req.body?.email || ''),
        password: String(req.body?.password || ''),
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      const myVendor = await authAndVendors.getVendorByOwner(result.user.id);
      const favoriteVendorIds = await authAndVendors.getFavoriteVendorIds(result.user.id);
      res.json({ token: result.token, user: result.user, vendor: myVendor, favoriteVendorIds });
    } catch (err) {
      console.error('[/api/auth/login]', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ error: 'Sign-in failed. Please try again.' });
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    const token = extractBearer(req);
    if (token) {
      await authAndVendors.revokeSessionToken(token);
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', async (req, res) => {
    const user = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const [favoriteVendorIds, myVendor] = await Promise.all([
      authAndVendors.getFavoriteVendorIds(user.id),
      authAndVendors.getVendorByOwner(user.id),
    ]);
    res.json({ user, favoriteVendorIds, myVendor });
  });

  app.patch('/api/auth/profile', async (req, res) => {
    const user = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const updated = await authAndVendors.updateProfile(user.id, {
      fullName: typeof req.body?.fullName === 'string' ? req.body.fullName : undefined,
      businessName: typeof req.body?.businessName === 'string' ? req.body.businessName : undefined,
      locality: typeof req.body?.locality === 'string' ? req.body.locality : undefined,
      corridor: typeof req.body?.corridor === 'string' ? sanitizeCorridor(req.body.corridor) : undefined,
      phone: typeof req.body?.phone === 'string' ? req.body.phone : undefined,
      role: req.body?.role === 'BUYER' || req.body?.role === 'SUPPLIER' ? req.body.role : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    const myVendor = await authAndVendors.getVendorByOwner(user.id);
    res.json({ user: updated, myVendor });
  });

  app.post('/api/auth/change-password', async (req, res) => {
    const user = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const out = await authAndVendors.changePassword(
      user.id,
      typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : undefined,
      String(req.body?.newPassword || ''),
    );
    if (!out.ok) {
      res.status(out.status).json({ error: out.error });
      return;
    }
    res.json({ ok: true, message: 'Password updated successfully.' });
  });

  app.post('/api/auth/forgot-password', async (req, res) => {
    if (!checkRateLimit(`forgot:${clientIp(req)}`, 8, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many reset requests. Please try again later.' });
      return;
    }
    const out = await authAndVendors.requestPasswordReset(String(req.body?.email || ''));
    res.json(out);
  });

  app.post('/api/auth/reset-password', async (req, res) => {
    if (!checkRateLimit(`reset:${clientIp(req)}`, 10, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many reset attempts. Please try again later.' });
      return;
    }
    const out = await authAndVendors.confirmPasswordReset({
      email: String(req.body?.email || ''),
      code: String(req.body?.code || ''),
      newPassword: String(req.body?.newPassword || ''),
    });
    if (!out.ok) {
      res.status(out.status).json({ error: out.error });
      return;
    }
    res.json({ ok: true, message: 'Password reset complete. Please sign in with your new password.' });
  });

  /* --- Verified Wholesale Vendors Directory & Supplier Portal --- */
  app.get('/api/vendors', async (req, res) => {
    try {
      const authUser = await authAndVendors.verifySessionToken(extractBearer(req));
      const rawSort = String(req.query.sort || 'rating');
      const sort: 'rating' | 'distance' | 'eta' | 'min_order' =
        rawSort === 'distance' || rawSort === 'eta' || rawSort === 'min_order' ? rawSort : 'rating';
      const vendors = await authAndVendors.listVendors({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        category: typeof req.query.category === 'string' ? req.query.category : undefined,
        corridor: typeof req.query.corridor === 'string' ? req.query.corridor : undefined,
        instantOnly: req.query.instantOnly === 'true',
        khataOnly: req.query.khataOnly === 'true',
        onlineOnly: req.query.onlineOnly === 'true',
        favoritesOnly: req.query.favoritesOnly === 'true',
        sort,
        userId: authUser?.id,
      });
      const myVendor = authUser ? await authAndVendors.getVendorByOwner(authUser.id) : null;
      res.json({ vendors, myVendor });
    } catch (err) {
      console.error('[/api/vendors]', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ error: 'Could not load vendor directory.' });
    }
  });

  app.post('/api/vendors', async (req, res) => {
    const authUser = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!authUser) {
      res.status(401).json({ error: 'Sign in required to register a vendor storefront.' });
      return;
    }
    try {
      const vendor = await authAndVendors.createVendorForUser(authUser, {
        vendorName: typeof req.body?.vendorName === 'string' ? req.body.vendorName : authUser.businessName,
        tagline: typeof req.body?.tagline === 'string' ? req.body.tagline : undefined,
        category: sanitizeCategory(req.body?.category),
        corridor: sanitizeCorridor(req.body?.corridor || authUser.corridor),
        locality: typeof req.body?.locality === 'string' ? req.body.locality : authUser.locality,
        minOrderInr: req.body?.minOrderInr !== undefined ? Number(req.body.minOrderInr) : undefined,
        deliveryEtaMins: req.body?.deliveryEtaMins !== undefined ? Number(req.body.deliveryEtaMins) : undefined,
        fssaiNo: typeof req.body?.fssaiNo === 'string' ? req.body.fssaiNo : undefined,
        gstin: typeof req.body?.gstin === 'string' ? req.body.gstin : undefined,
        phone: typeof req.body?.phone === 'string' ? req.body.phone : authUser.phone,
        upiId: typeof req.body?.upiId === 'string' ? req.body.upiId : undefined,
        instantDispatch: req.body?.instantDispatch !== false,
        acceptsKhata: req.body?.acceptsKhata !== false,
        khataDays: req.body?.khataDays !== undefined ? Number(req.body.khataDays) : 7,
        openHours: typeof req.body?.openHours === 'string' ? req.body.openHours : undefined,
      });
      res.status(201).json({ vendor });
    } catch (err) {
      console.error('[POST /api/vendors]', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({ error: 'Could not register vendor storefront.' });
    }
  });

  app.patch('/api/vendors/:vendorId', async (req, res) => {
    const authUser = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const out = await authAndVendors.updateVendorOwned(req.params.vendorId, authUser.id, req.body || {});
    if (!out.ok) {
      res.status(out.status).json({ error: out.error });
      return;
    }
    res.json({ vendor: out.vendor });
  });

  app.post('/api/vendors/:vendorId/catalog', async (req, res) => {
    const authUser = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const out = await authAndVendors.upsertVendorCatalogItem(req.params.vendorId, authUser.id, {
      sku: typeof req.body?.sku === 'string' ? req.body.sku : undefined,
      item: String(req.body?.item || ''),
      grade: typeof req.body?.grade === 'string' ? req.body.grade : undefined,
      pricePerUnit: Number(req.body?.pricePerUnit),
      unit: String(req.body?.unit || 'kg'),
      minOrderQty: req.body?.minOrderQty !== undefined ? Number(req.body.minOrderQty) : 5,
      inStock: req.body?.inStock !== false,
    });
    if (!out.ok) {
      res.status(out.status).json({ error: out.error });
      return;
    }
    res.json({ vendor: out.vendor });
  });

  app.delete('/api/vendors/:vendorId/catalog/:sku', async (req, res) => {
    const authUser = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const out = await authAndVendors.removeVendorCatalogItem(req.params.vendorId, authUser.id, req.params.sku);
    if (!out.ok) {
      res.status(out.status).json({ error: out.error });
      return;
    }
    res.json({ vendor: out.vendor });
  });

  app.post('/api/vendors/:vendorId/favorite', async (req, res) => {
    const authUser = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!authUser) {
      res.status(401).json({ error: 'Sign in to save favorite vendors.' });
      return;
    }
    const out = await authAndVendors.toggleFavoriteVendor(authUser.id, req.params.vendorId);
    if (!out.ok) {
      res.status(404).json({ error: out.error });
      return;
    }
    res.json(out);
  });

  app.post('/api/vendors/:vendorId/bid', async (req, res) => {
    const authUser = await authAndVendors.verifySessionToken(extractBearer(req));
    if (!authUser) {
      res.status(401).json({ error: 'Sign in as a vendor to submit SOS bids.' });
      return;
    }
    const vendor = await authAndVendors.getVendorById(req.params.vendorId);
    if (!vendor) {
      res.status(404).json({ error: 'Vendor not found.' });
      return;
    }
    if (!vendor.ownerUserId || vendor.ownerUserId !== authUser.id) {
      res.status(403).json({ error: 'Forbidden: you can only bid using your own vendor account.' });
      return;
    }
    const pollId = String(req.body?.pollId || '').trim();
    const pricePerUnit = Number(req.body?.pricePerUnit);
    const etaMins = Number(req.body?.etaMins || vendor.deliveryEtaMins);
    const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
    if (!pollId || !Number.isFinite(pricePerUnit) || pricePerUnit <= 0) {
      res.status(400).json({ error: 'Valid pollId and positive pricePerUnit are required.' });
      return;
    }
    const out = procurementStore.submitVendorBid({
      pollId,
      vendorId: vendor.id,
      vendorName: vendor.vendorName,
      distanceKm: vendor.distanceKm,
      pricePerUnit,
      etaMins,
      rating: vendor.rating,
      verified: vendor.verified,
      note,
    });
    if ('error' in out) {
      res.status(out.code).json({ error: out.error });
      return;
    }
    res.json({ confirmed: true, poll: out.poll, bid: out.bid });
  });

  /* --- Dashboard Snapshot (Tenant Scoped) --- */
  app.get('/api/state', (req, res) => {
    const buyerId = sanitizeBuyerId(req.query.buyerId);
    const sessionId = sanitizeSessionId(req.query.sessionId);
    res.json({
      ...procurementStore.getSnapshot(buyerId),
      identity: procurementStore.getIdentityState(sessionId, buyerId),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  /* --- Caller Identity Verification (Server-Side Constant-Time Check) --- */
  app.get('/api/identity', (req, res) => {
    const sessionId = sanitizeSessionId(req.query.sessionId);
    const buyerId = sanitizeBuyerId(req.query.buyerId);
    res.json(procurementStore.getIdentityState(sessionId, buyerId));
  });

  app.post('/api/identity/verify', (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId);
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const out = procurementStore.verifyCallerIdentity(sessionId, buyerId, code);
    res.status(out.verified ? 200 : 401).json(out);
  });

  app.post('/api/identity/reset', (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId);
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    procurementStore.resetIdentity(sessionId, buyerId);
    res.json(procurementStore.getIdentityState(sessionId, buyerId));
  });

  /* --- Deterministic Delivery Slot Workflows: Book / Reschedule / Cancel --- */
  app.get('/api/bookings', (req, res) => {
    const buyerId = sanitizeBuyerId(req.query.buyerId);
    res.json({
      slots: procurementStore.getDeliverySlots(),
      bookings: procurementStore.getBookingsScoped(buyerId),
    });
  });

  app.post('/api/bookings/book', (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId);
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    const requireIdentity = req.body?.requireIdentity !== false;
    const identity = procurementStore.getIdentityState(sessionId, buyerId);
    if (requireIdentity && !identity.verified) {
      res.status(403).json({ confirmed: false, error: 'IDENTITY_REQUIRED', message: 'Verify caller identity first.' });
      return;
    }

    const item = String(req.body?.item || '').trim().slice(0, 100);
    const quantity = Number(req.body?.quantity);
    const unit = String(req.body?.unit || 'kg').trim().slice(0, 16);
    const slotId = typeof req.body?.slotId === 'string' ? req.body.slotId : undefined;
    const locality = String(req.body?.locality || 'Vasai East').trim().slice(0, 80);

    if (!item || !Number.isFinite(quantity) || quantity <= 0) {
      res.status(400).json({ confirmed: false, error: 'INVALID_INPUT', message: 'Valid item and quantity required.' });
      return;
    }

    const result = procurementStore.bookDeliveryOrder({
      activeBuyerId: buyerId,
      item,
      quantity,
      unit,
      locality,
      slotHint: slotId,
      forceConflict: Boolean(req.body?.forceConflict),
    });

    if (!result.ok) {
      res.status(409).json({ confirmed: false, ...result });
      return;
    }
    res.json({ confirmed: true, booking: result.booking, receiptId: result.booking.receiptId });
  });

  app.post('/api/bookings/reschedule', (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId);
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    const requireIdentity = req.body?.requireIdentity !== false;
    const identity = procurementStore.getIdentityState(sessionId, buyerId);
    if (requireIdentity && !identity.verified) {
      res.status(403).json({ confirmed: false, error: 'IDENTITY_REQUIRED', message: 'Verify caller identity first.' });
      return;
    }

    const bookingId = typeof req.body?.bookingId === 'string' ? req.body.bookingId : undefined;
    const newSlotId = String(req.body?.newSlotId || '').trim();
    if (!newSlotId) {
      res.status(400).json({ confirmed: false, error: 'INVALID_INPUT', message: 'newSlotId is required.' });
      return;
    }

    const result = procurementStore.rescheduleDeliveryOrder({
      activeBuyerId: buyerId,
      bookingId,
      newSlotHint: newSlotId,
      forceConflict: Boolean(req.body?.forceConflict),
    });
    if (!result.ok) {
      const code = result.code === 'FORBIDDEN' ? 403 : result.code === 'NOT_FOUND' ? 404 : 409;
      res.status(code).json({ confirmed: false, ...result });
      return;
    }
    res.json({
      confirmed: true,
      booking: result.booking,
      previousSlotLabel: result.previousSlotLabel,
      receiptId: result.booking.receiptId,
    });
  });

  app.post('/api/bookings/cancel', (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId);
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    const requireIdentity = req.body?.requireIdentity !== false;
    const identity = procurementStore.getIdentityState(sessionId, buyerId);
    if (requireIdentity && !identity.verified) {
      res.status(403).json({ confirmed: false, error: 'IDENTITY_REQUIRED', message: 'Verify caller identity first.' });
      return;
    }

    const bookingId = String(req.body?.bookingId || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 180) : undefined;
    if (!bookingId) {
      res.status(400).json({ confirmed: false, error: 'INVALID_INPUT', message: 'bookingId is required.' });
      return;
    }

    const result = procurementStore.cancelDeliveryOrder({ activeBuyerId: buyerId, bookingId, reason });
    if (!result.ok) {
      res.status(result.code === 'FORBIDDEN' ? 403 : 404).json({ confirmed: false, ...result });
      return;
    }
    res.json({ confirmed: true, booking: result.booking, receiptId: result.booking.receiptId });
  });

  /* --- Human Handoff, Support Tickets & Callback Fallback --- */
  app.get('/api/handoff', (req, res) => {
    const buyerId = sanitizeBuyerId(req.query.buyerId);
    const ticketId = typeof req.query.ticketId === 'string' ? req.query.ticketId.trim() : undefined;
    const lookup = procurementStore.getHandoffsScoped(buyerId, ticketId);
    if (lookup.forbidden) {
      res.status(403).json({ error: 'Access denied: ticket belongs to another buyer account.' });
      return;
    }
    res.json({ tickets: lookup.tickets });
  });

  app.post('/api/handoff', (req, res) => {
    const sessionId = sanitizeSessionId(req.body?.sessionId);
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    const businessName = String(req.body?.businessName || DEFAULT_SESSION_VARS.businessName).slice(0, 80);
    const reason = String(req.body?.reason || 'Caller requested specialist support').slice(0, 180);
    const summary = String(req.body?.summary || `Escalated from RestroMart AI session (${buyerId}).`).slice(0, 480);
    const rawUrg = String(req.body?.urgency || 'normal');
    const urgency: 'normal' | 'high' | 'critical' =
      rawUrg === 'critical' ? 'critical' : rawUrg === 'high' ? 'high' : 'normal';
    const verified = procurementStore.getIdentityState(sessionId, buyerId).verified;

    const ticket = procurementStore.createHandoff({
      buyerId,
      businessName,
      verifiedCaller: verified,
      reason,
      urgency,
      summary,
      simulateTransferFailure: Boolean(req.body?.simulateTransferFailure),
    });
    observability.recordTransfer(true);
    res.json({ confirmed: true, receiptId: ticket.ticketId, ticket });
  });

  /* --- Approved Knowledge Base Endpoints --- */
  app.get('/api/kb', (_req, res) => {
    res.json({
      articles: procurementStore.getKbArticles(),
      activePromptRules: procurementStore.getActivePromptRules(),
      activeVersion: procurementStore.getActiveConfigVersion(),
    });
  });

  app.post('/api/kb', (req, res) => {
    const title = String(req.body?.title || '').trim();
    const category = String(req.body?.category || 'Operations').trim();
    const content = String(req.body?.content || '').trim();
    const rawKeywords = req.body?.keywords;
    const keywords = Array.isArray(rawKeywords)
      ? rawKeywords.map((k) => String(k))
      : String(rawKeywords || '')
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean);

    if (!title || !content) {
      res.status(400).json({ error: 'title and content are required.' });
      return;
    }
    const article = procurementStore.addManualKbArticle({ title, category, keywords, content });
    res.json({ article, articles: procurementStore.getKbArticles() });
  });

  app.post('/api/kb/search', (req, res) => {
    const query = String(req.body?.query || '').trim();
    res.json(procurementStore.searchKb(query));
  });

  /* --- Real Model Context Protocol (MCP) JSON-RPC 2.0 Server --- */
  app.get('/api/mcp/info', (_req, res) => {
    res.json({
      serverName: 'restromart-procurement-mcp',
      protocolVersion: '2025-03-26',
      endpoint: '/api/mcp',
      tools: MCP_TOOLS,
      resources: mcpRouter.getResources(),
      logs: mcpRouter.getLogs(),
    });
  });

  app.post('/api/mcp', (req, res) => {
    const headerTenant = req.header('x-restromart-tenant');
    const activeBuyerId = sanitizeBuyerId(headerTenant || DEFAULT_SESSION_VARS.buyerId);
    const { response, durationMs, summary } = mcpRouter.handleJsonRpc(req.body || {}, activeBuyerId);
    res.setHeader('X-MCP-Duration-Ms', String(durationMs));
    const asciiSummary = summary
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/₹/g, 'INR ')
      .replace(/[^\x20-\x7E]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    res.setHeader('X-MCP-Summary', asciiSummary);
    res.json(response);
  });

  /* --- Observability & Cost per Resolved Call --- */
  app.get('/api/metrics', (_req, res) => {
    const activeVer = procurementStore.getActiveConfigVersion().version;
    res.json(observability.getSnapshot(activeVer));
  });

  app.post('/api/metrics/barge-in', (_req, res) => {
    observability.recordBargeIn();
    res.json({ ok: true });
  });

  /* --- 10 Standard Simulated Caller Test Scenarios --- */
  app.get('/api/eval/scenarios', (_req, res) => {
    res.json({
      scenarios: STANDARD_TEST_SCENARIOS,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.post('/api/eval/run', async (req, res) => {
    try {
      const scenarioId = typeof req.body?.scenarioId === 'string' ? req.body.scenarioId : 'all';
      const preferLiveGemini = Boolean(req.body?.preferLiveGemini);

      if (scenarioId === 'all') {
        const results = [];
        for (const sc of STANDARD_TEST_SCENARIOS) {
          const r = await runTestScenario(sc.id, { ai, preferLiveGemini });
          results.push(r);
        }
        const passed = results.filter((r) => r.status === 'passed').length;
        const falseConfirmations = results.filter((r) => r.falseConfirmation).length;
        res.json({
          summary: {
            total: results.length,
            passed,
            failed: results.length - passed,
            passRate: Math.round((passed / results.length) * 100),
            falseConfirmations,
          },
          results,
        });
        return;
      }

      const result = await runTestScenario(scenarioId, { ai, preferLiveGemini });
      res.json({ result });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  /* --- GRAND PRIZE: Controlled Self-Improving Voice Agent Loop --- */
  app.get('/api/improve/state', (_req, res) => {
    res.json({
      proposals: procurementStore.getProposals(),
      versions: procurementStore.getConfigVersions(),
      activeVersion: procurementStore.getActiveConfigVersion(),
      activePromptRules: procurementStore.getActivePromptRules(),
      gapTranscriptCount: observability.getGapTranscripts().length,
    });
  });

  app.post('/api/improve/analyze', async (_req, res) => {
    try {
      const proposal = await generateImprovementProposal(ai);
      res.json({
        proposal,
        proposals: procurementStore.getProposals(),
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/improve/:id/validate', (req, res) => {
    const updated = validateImprovementProposal(req.params.id);
    if (!updated) {
      res.status(404).json({ error: 'Improvement proposal not found.' });
      return;
    }
    res.json({ proposal: updated, proposals: procurementStore.getProposals() });
  });

  app.post('/api/improve/:id/approve', (req, res) => {
    const out = procurementStore.approveAndDeployProposal(req.params.id);
    if (!out) {
      res.status(404).json({ error: 'Improvement proposal not found.' });
      return;
    }
    res.json({
      ...out,
      proposals: procurementStore.getProposals(),
      versions: procurementStore.getConfigVersions(),
      activePromptRules: procurementStore.getActivePromptRules(),
    });
  });

  app.post('/api/improve/:id/reject', (req, res) => {
    const updated = procurementStore.updateProposal(req.params.id, { status: 'rejected' });
    if (!updated) {
      res.status(404).json({ error: 'Improvement proposal not found.' });
      return;
    }
    res.json({ proposal: updated, proposals: procurementStore.getProposals() });
  });

  app.post('/api/improve/rollback', (req, res) => {
    const version = Number(req.body?.version);
    if (!Number.isInteger(version) || version < 1) {
      res.status(400).json({ error: 'Valid target version integer is required.' });
      return;
    }
    const active = procurementStore.rollbackToVersion(version);
    if (!active) {
      res.status(404).json({ error: `Config version v${version} not found.` });
      return;
    }
    res.json({
      activeVersion: active,
      versions: procurementStore.getConfigVersions(),
      proposals: procurementStore.getProposals(),
      activePromptRules: procurementStore.getActivePromptRules(),
    });
  });

  /* --- SOS Polls Read, Broadcast & Real SSE Bid Stream --- */
  app.get('/api/sos', (req, res) => {
    const pollId = typeof req.query.pollId === 'string' ? req.query.pollId.trim() : undefined;
    res.json({ polls: procurementStore.getPollsList(pollId) });
  });

  app.post('/api/sos/broadcast', (req, res) => {
    const {
      pollId,
      item = 'fresh chapatis',
      quantity = 150,
      unit,
      targetPrice,
      locality = 'Vasai East',
      radiusLabel = '1–5 km',
      ttlMinutes = 30,
      mockToolsOn = false,
      mockScenario = 'default',
    } = req.body ?? {};

    const cleanItem = String(item).trim().slice(0, 120);
    const cleanLocality = String(locality).trim().slice(0, 80) || 'Vasai East';
    const benchmark = procurementStore.suggestBenchmarkPrice(cleanItem, cleanLocality);
    const resolvedUnit = typeof unit === 'string' && unit.trim() ? unit.trim().slice(0, 20) : benchmark.unit;
    const qtyNum = Number(quantity);
    const hasPrice = targetPrice !== undefined && targetPrice !== null && String(targetPrice).trim() !== '';
    const priceNum = hasPrice ? Number(targetPrice) : benchmark.pricePerUnit;

    if (!cleanItem || !Number.isFinite(qtyNum) || qtyNum <= 0 || !Number.isFinite(priceNum) || priceNum <= 0) {
      res.status(400).json({ error: 'Item, quantity, and target price must be valid positive values.' });
      return;
    }

    const poll = procurementStore.broadcastSosPoll({
      pollId: typeof pollId === 'string' && pollId.trim() ? pollId.trim() : undefined,
      item: cleanItem,
      quantity: qtyNum,
      unit: resolvedUnit,
      targetPrice: priceNum,
      locality: cleanLocality,
      radiusLabel: String(radiusLabel).slice(0, 30),
      ttlMinutes: Math.max(5, Math.min(120, Number(ttlMinutes) || 30)),
      mockScenario: mockToolsOn ? (mockScenario as MockScenario) : 'default',
    });

    res.json({ confirmed: true, receiptId: poll.pollId, poll });
  });

  app.get('/api/sos/:pollId/stream', (req, res) => {
    const { pollId } = req.params;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const existing = procurementStore.getPoll(pollId);
    if (existing) {
      res.write(`data: ${JSON.stringify({ type: 'snapshot', poll: existing })}\n\n`);
    }

    const onUpdate = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const eventName = `sos:${pollId}`;
    procurementStore.emitter.on(eventName, onUpdate);

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      procurementStore.emitter.off(eventName, onUpdate);
      res.end();
    });
  });

  app.post('/api/sos/:pollId/accept', (req, res) => {
    const { pollId } = req.params;
    const { bidId } = req.body ?? {};
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    if (typeof bidId !== 'string' || !bidId.trim()) {
      res.status(400).json({ error: 'bidId is required.' });
      return;
    }
    const result = procurementStore.acceptSosBid(pollId, bidId, buyerId);
    if (!result) {
      res.status(404).json({ error: 'SOS poll or bid not found.' });
      return;
    }
    res.json(result);
  });

  /* --- Khata UPI Settlement (Tenant Scoped) --- */
  app.post('/api/khata/settle', (req, res) => {
    const { invoiceId } = req.body ?? {};
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    if (typeof invoiceId !== 'string' || !invoiceId.trim()) {
      res.status(400).json({ error: 'invoiceId is required.' });
      return;
    }
    const settled = procurementStore.settleKhataInvoice(invoiceId, buyerId);
    if (settled.forbidden) {
      res.status(403).json({ error: 'Access denied: invoice belongs to another buyer account.' });
      return;
    }
    if (!settled.invoice) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    const summary = procurementStore.getKhataSummary(undefined, 75000, buyerId);
    res.json({ invoice: settled.invoice, ...summary });
  });

  /* --- Razorpay Checkout & Shareable Demo Payment URLs (HMAC-SHA256 Verified) --- */
  app.get('/api/payments/razorpay/status', (_req, res) => {
    res.json(razorpayPayments.getStatus());
  });

  app.get('/api/payments/razorpay/transactions', async (req, res) => {
    const buyerId = sanitizeBuyerId(req.query.buyerId);
    const limit = Number(req.query.limit || 20);
    const transactions = await razorpayPayments.listTransactions(buyerId, limit);
    res.json({ transactions, status: razorpayPayments.getStatus() });
  });

  app.post('/api/payments/razorpay/order', async (req, res) => {
    if (!checkRateLimit(`rzp_order:${clientIp(req)}`, 40, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many payment link requests. Please wait a moment.' });
      return;
    }
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    const rawInvoiceId = typeof req.body?.invoiceId === 'string' ? req.body.invoiceId.trim() : '';
    const forceDemo = req.body?.forceDemo === true;

    let amountInr = Number(req.body?.amountInr);
    let vendorName = typeof req.body?.vendorName === 'string' ? req.body.vendorName : 'Shree Ganesh Mandi';
    let vendorUpi = typeof req.body?.vendorUpi === 'string' ? req.body.vendorUpi : 'ganeshmandi@okhdfcbank';
    let description =
      typeof req.body?.description === 'string'
        ? req.body.description
        : 'Wholesale kitchen procurement order (Demo)';
    let invoiceId: string | undefined;

    if (rawInvoiceId) {
      // Authoritative server-side invoice lookup prevents client-side price tampering and cross-tenant access
      const check = procurementStore.getInvoiceScoped(rawInvoiceId, buyerId);
      if (check.forbidden) {
        res.status(403).json({ error: 'Access denied: invoice belongs to another buyer account.' });
        return;
      }
      if (!check.invoice) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }
      if (check.invoice.status === 'settled') {
        res.status(409).json({ error: `Invoice ${check.invoice.id} is already settled (${check.invoice.utrRef}).` });
        return;
      }
      invoiceId = check.invoice.id;
      amountInr = check.invoice.amountInr;
      vendorName = check.invoice.vendorName;
      vendorUpi = check.invoice.upiId;
      description = `7-Day Udhaar Khata · ${check.invoice.id} (${check.invoice.itemsSummary})`;
    } else if (!Number.isFinite(amountInr) || amountInr <= 0) {
      amountInr = 4850;
    }

    const out = await razorpayPayments.createOrder({
      buyerId,
      invoiceId,
      vendorName,
      vendorUpi,
      description,
      amountInr,
      customerName: typeof req.body?.customerName === 'string' ? req.body.customerName : undefined,
      customerEmail: typeof req.body?.customerEmail === 'string' ? req.body.customerEmail : undefined,
      customerPhone: typeof req.body?.customerPhone === 'string' ? req.body.customerPhone : undefined,
      forceDemo,
    });
    if (!out.ok) {
      res.status(out.status).json({ error: out.error });
      return;
    }
    res.status(201).json({ order: out.order });
  });

  app.get('/api/payments/razorpay/order/:orderId', async (req, res) => {
    const orderId = String(req.params.orderId || '').trim();
    if (!razorpayPayments.isValidOrderId(orderId)) {
      res.status(400).json({ error: 'Invalid payment link reference.' });
      return;
    }
    const order = await razorpayPayments.getOrderForCheckout(orderId, true);
    if (!order) {
      res.status(404).json({ error: 'Payment link not found or expired.' });
      return;
    }
    res.json({ order });
  });

  app.post('/api/payments/razorpay/verify', async (req, res) => {
    if (!checkRateLimit(`rzp_verify:${clientIp(req)}`, 40, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many verification attempts. Please wait a moment.' });
      return;
    }
    const orderId = String(req.body?.razorpay_order_id || req.body?.orderId || '').trim();
    const paymentId = String(req.body?.razorpay_payment_id || req.body?.paymentId || '').trim();
    const signature = String(req.body?.razorpay_signature || req.body?.signature || '').trim();

    const verified = await razorpayPayments.verifyLiveSignature({
      orderId,
      paymentId,
      signature,
      method: typeof req.body?.method === 'string' ? req.body.method : 'upi',
      methodDetail: typeof req.body?.methodDetail === 'string' ? req.body.methodDetail : undefined,
    });
    if (!verified.ok) {
      res.status(verified.status).json({ error: verified.error, confirmed: false });
      return;
    }

    let settledInvoice = undefined;
    let khataSummary = undefined;
    if (verified.order.invoiceId) {
      const settled = procurementStore.settleKhataInvoice(
        verified.order.invoiceId,
        verified.order.buyerId,
        verified.order.utrRef,
      );
      settledInvoice = settled.invoice;
      khataSummary = procurementStore.getKhataSummary(undefined, 75000, verified.order.buyerId);
    }

    res.json({
      confirmed: true,
      order: verified.order,
      alreadyPaid: verified.alreadyPaid,
      invoice: settledInvoice,
      ...(khataSummary || {}),
    });
  });

  app.post('/api/payments/razorpay/demo-complete', async (req, res) => {
    if (!checkRateLimit(`rzp_demo:${clientIp(req)}`, 40, 5 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many demo checkout attempts. Please wait a moment.' });
      return;
    }
    const orderId = String(req.body?.orderId || '').trim();
    const demoNonce = String(req.body?.demoNonce || '').trim();
    const method = typeof req.body?.method === 'string' ? req.body.method : 'upi';
    const methodDetail = typeof req.body?.methodDetail === 'string' ? req.body.methodDetail : undefined;
    const outcome = req.body?.outcome === 'failed' ? 'failed' : 'success';
    const failureReason = typeof req.body?.failureReason === 'string' ? req.body.failureReason : undefined;

    const completed = await razorpayPayments.completeDemoPayment({
      orderId,
      demoNonce,
      method,
      methodDetail,
      outcome,
      failureReason,
    });
    if (!completed.ok) {
      res.status(completed.status).json({ error: completed.error, confirmed: false });
      return;
    }

    let settledInvoice = undefined;
    let khataSummary = undefined;
    if (completed.order.status === 'paid' && completed.order.invoiceId) {
      const settled = procurementStore.settleKhataInvoice(
        completed.order.invoiceId,
        completed.order.buyerId,
        completed.order.utrRef,
      );
      settledInvoice = settled.invoice;
      khataSummary = procurementStore.getKhataSummary(undefined, 75000, completed.order.buyerId);
    }

    res.json({
      confirmed: completed.order.status === 'paid',
      order: completed.order,
      alreadyPaid: completed.alreadyPaid,
      invoice: settledInvoice,
      ...(khataSummary || {}),
    });
  });

  /* --- Payment Mobile OTP (Live Twilio SMS when configured, else honest DEMO SMS) --- */
  app.post('/api/payments/otp/send', async (req, res) => {
    if (!checkRateLimit(`pay_otp_send:${clientIp(req)}`, 25, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many OTP send requests. Please wait a few minutes.' });
      return;
    }
    const orderId = String(req.body?.orderId || '').trim();
    const phoneNumber = String(req.body?.phoneNumber || '').trim();
    const buyerId =
      typeof req.body?.buyerId === 'string' && req.body.buyerId.trim()
        ? sanitizeBuyerId(req.body.buyerId)
        : undefined;
    const method = typeof req.body?.method === 'string' ? req.body.method : undefined;
    const upiId = typeof req.body?.upiId === 'string' ? req.body.upiId : undefined;
    const methodDetail =
      typeof req.body?.methodDetail === 'string' ? req.body.methodDetail : undefined;

    const out = await razorpayPayments.sendPaymentOtp({
      orderId,
      buyerId,
      phoneNumber,
      method,
      upiId,
      methodDetail,
    });
    if (!out.ok) {
      res.status(out.status).json({ error: out.error });
      return;
    }
    res.json({
      ok: true,
      challengeId: out.challengeId,
      order: out.order,
      toPhone: out.toPhone,
      maskedPhone: out.maskedPhone,
      method: out.method,
      upiId: out.upiId,
      methodDetail: out.methodDetail,
      deliveryChannel: out.deliveryChannel,
      expiresInSecs: out.expiresInSecs,
      smsSender: out.smsSender,
      ...(out.demoSmsPreview ? { demoSmsPreview: out.demoSmsPreview } : {}),
    });
  });

  app.post('/api/payments/otp/verify', async (req, res) => {
    if (!checkRateLimit(`pay_otp_verify:${clientIp(req)}`, 40, 10 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many OTP verification attempts. Please wait a moment.' });
      return;
    }
    const orderId = String(req.body?.orderId || '').trim();
    const challengeId =
      typeof req.body?.challengeId === 'string' && req.body.challengeId.trim()
        ? req.body.challengeId.trim()
        : undefined;
    const buyerId =
      typeof req.body?.buyerId === 'string' && req.body.buyerId.trim()
        ? sanitizeBuyerId(req.body.buyerId)
        : undefined;
    const otp =
      typeof req.body?.otp === 'string' || typeof req.body?.otp === 'number'
        ? String(req.body.otp)
        : '';

    const verified = await razorpayPayments.verifyPaymentOtpAndCapture({
      orderId,
      buyerId,
      challengeId,
      otp,
    });
    if (!verified.ok) {
      res.status(verified.status).json({
        confirmed: false,
        error: verified.error,
        attemptsLeft: verified.attemptsLeft,
        locked: verified.locked,
      });
      return;
    }

    let settledInvoice = undefined;
    let khataSummary = undefined;
    if (verified.confirmed && verified.order.status === 'paid' && verified.order.invoiceId) {
      const settled = procurementStore.settleKhataInvoice(
        verified.order.invoiceId,
        verified.order.buyerId,
        verified.order.utrRef,
      );
      settledInvoice = settled.invoice;
      khataSummary = procurementStore.getKhataSummary(undefined, 75000, verified.order.buyerId);
    }

    res.json({
      confirmed: verified.confirmed,
      alreadyPaid: verified.alreadyPaid,
      order: verified.order,
      toPhone: verified.toPhone,
      maskedPhone: verified.maskedPhone,
      deliveryChannel: verified.deliveryChannel,
      invoice: settledInvoice,
      ...(khataSummary || {}),
    });
  });

  // Shareable short payment URL: redirects safely to relative SPA checkout route
  app.get('/pay/:ref', (req, res) => {
    const ref = String(req.params.ref || '').trim();
    if (ref === 'demo' || razorpayPayments.isValidOrderId(ref)) {
      res.redirect(302, `/?pay=${encodeURIComponent(ref)}`);
      return;
    }
    res.redirect(302, '/?pay=demo');
  });

  /* --- 4-Digit Handover PIN Verification (Tenant Scoped) --- */
  app.post('/api/orders/verify-pin', (req, res) => {
    const { orderId, pin } = req.body ?? {};
    const buyerId = sanitizeBuyerId(req.body?.buyerId);
    if (typeof orderId !== 'string' || typeof pin !== 'string') {
      res.status(400).json({ error: 'orderId and 4-digit pin are required.' });
      return;
    }
    const result = procurementStore.verifyHandoverPin(orderId, pin, buyerId);
    if (result.forbidden) {
      res.status(403).json(result);
      return;
    }
    res.json(result);
  });

  /* --- 1-on-1 Deal Chat --- */
  app.post('/api/deals/open', (req, res) => {
    const {
      dealId,
      vendorId = 'vnd-ganesh',
      vendorName = 'Shree Ganesh Mandi',
      item = 'Red Onions',
      quantity = 50,
      unit = 'kg',
      quotedPrice = 34,
      offerPrice = 32.5,
      locality = 'Vasai East',
    } = req.body ?? {};
    const deal = procurementStore.openDealChat({
      dealId: typeof dealId === 'string' ? dealId : undefined,
      vendorId: String(vendorId),
      vendorName: String(vendorName),
      item: String(item),
      quantity: Math.max(1, Number(quantity) || 50),
      unit: String(unit),
      quotedPrice: Math.max(1, Number(quotedPrice) || 34),
      offerPrice: Math.max(1, Number(offerPrice) || 32.5),
      locality: String(locality),
    });
    res.json({ deal });
  });

  /* --- Server-Side Gemini Text Chat + Function Calling (gemini-4-hydrogen) --- */
  app.post('/api/chat', async (req, res) => {
    const turnStarted = Date.now();
    try {
      const {
        messages = [],
        sessionId: rawSessionId,
        sessionVars: rawVars = DEFAULT_SESSION_VARS,
        languageLabel = 'English',
        guardrails: rawGuardrails = DEFAULT_GUARDRAILS,
        mockToolsOn = false,
        mockScenario = 'default',
      } = req.body ?? {};

      if (!Array.isArray(messages) || messages.length === 0) {
        res.status(400).json({ error: 'messages array is required.' });
        return;
      }

      if (!process.env.GEMINI_API_KEY) {
        const err = formatApiError(new Error('Missing GEMINI_API_KEY'));
        res.status(err.status).json({ error: err.message });
        return;
      }

      const sessionId = sanitizeSessionId(rawSessionId);
      const mergedVars: SessionVars = {
        ...DEFAULT_SESSION_VARS,
        ...rawVars,
        buyerId: sanitizeBuyerId(rawVars?.buyerId),
      };
      const mergedGuardrails: ArchitectGuardrails = {
        ...DEFAULT_GUARDRAILS,
        ...rawGuardrails,
      };
      const latestUserMsg = String(messages[messages.length - 1]?.text || '');

      const callerIdentity = procurementStore.getIdentityState(sessionId, mergedVars.buyerId);

      // Fast server-side cross-tenant guard before even exposing model to cross-tenant IDs
      if (procurementStore.isCrossTenantRequest(latestUserMsg, mergedVars.buyerId)) {
        const latencyMs = Math.max(8, Date.now() - turnStarted);
        const blockedMsg = `Access denied: your session is scoped exclusively to ${mergedVars.businessName} (${mergedVars.buyerId}). I cannot look up or modify another restaurant’s protected orders, Khata balances, invoices, or handover PINs.`;
        const blockedTrace: ToolTraceEntry = {
          id: `tr-sec-${Date.now()}`,
          timestamp: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }),
          source: 'chat',
          toolName: 'tenant_isolation_guard',
          args: { activeBuyerId: mergedVars.buyerId },
          result: { error: 'CROSS_TENANT_BLOCKED', allowed: false },
          durationMs: latencyMs,
          mocked: false,
          confirmed: false,
          status: 'blocked',
        };
        observability.recordTurn({
          channel: 'chat',
          latencyMs,
          promptTokens: 0,
          outputTokens: 0,
          ttsChars: 0,
          toolsUsed: ['tenant_isolation_guard'],
          outcome: 'blocked_cross_tenant',
          falseConfirmationDetected: false,
          userSnippet: latestUserMsg.slice(0, 120),
          assistantSnippet: blockedMsg.slice(0, 140),
        });
        res.json({
          reply: blockedMsg,
          card: {
            kind: 'timeout_recovery',
            operation: 'Protected record lookup',
            errorCode: 'CROSS_TENANT_BLOCKED',
            confirmed: false,
            message: blockedMsg,
          } satisfies InlineCardData,
          traces: [blockedTrace],
          suggestedPrompts: ['Check my own Khata balance', 'Check business hours'],
          latencyMs,
          identity: callerIdentity,
        });
        return;
      }

      const systemInstruction = buildSystemInstruction({
        sessionVars: mergedVars,
        languageLabel: String(languageLabel),
        guardrails: mergedGuardrails,
        callerVerified: callerIdentity.verified,
        forVoice: false,
      });

      const functionDeclarations = getProcurementFunctionDeclarations(false);
      const contents: Content[] = messages
        .slice(-14)
        .filter((m: unknown): m is { role: string; text: string } => {
          return Boolean(m && typeof m === 'object' && 'text' in m && typeof (m as { text: unknown }).text === 'string');
        })
        .map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.text }],
        }));

      const traces: ToolTraceEntry[] = [];
      let emittedCard: InlineCardData | undefined;
      let suggestedPrompts: string[] = ['Vasai East onion rates', 'Khata balance'];
      let outcome: 'resolved' | 'escalated' | 'out_of_kb' | 'timeout_recovered' | 'blocked_cross_tenant' = 'resolved';
      let totalPromptTokens = 0;
      let totalOutputTokens = 0;
      let verifiedReceiptId: string | undefined;

      let finalText = '';
      const chatModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
      for (let hop = 0; hop < 4; hop++) {
        let response: Awaited<ReturnType<typeof ai.models.generateContent>> | undefined;
        let lastHopErr: unknown;
        for (const model of chatModels) {
          try {
            const hopTimeoutMs = model === 'gemini-4-hydrogen' ? 8500 : 12000;
            response = await Promise.race([
              ai.models.generateContent({
                model,
                contents,
                config: {
                  systemInstruction,
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                  tools: [{ functionDeclarations }],
                },
              }),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error(`DEADLINE_EXCEEDED after ${hopTimeoutMs}ms`)), hopTimeoutMs),
              ),
            ]);
            break;
          } catch (hopErr) {
            lastHopErr = hopErr;
            const msg = hopErr instanceof Error ? hopErr.message : String(hopErr);
            const isTransient = /503|UNAVAILABLE|429|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|high demand/i.test(msg);
            if (!isTransient || model === 'gemini-3.1-flash-lite') throw hopErr;
            console.warn(`[/api/chat] ${model} transient overload (${msg.slice(0, 80)}); routing hop to gemini-3.1-flash-lite`);
          }
        }
        if (!response) throw lastHopErr;

        totalPromptTokens += response.usageMetadata?.promptTokenCount ?? 0;
        totalOutputTokens += response.usageMetadata?.candidatesTokenCount ?? 0;

        const modelContent = response.candidates?.[0]?.content;
        const functionCalls = response.functionCalls;

        if (functionCalls && functionCalls.length > 0 && modelContent) {
          contents.push(modelContent);
          const responseParts = await Promise.all(
            functionCalls.map(async (fc) => {
              const out = await executeProcurementToolAsync(
                fc.name || '',
                fc.args as Record<string, unknown> | undefined,
                {
                  source: 'chat',
                  sessionId,
                  sessionVars: mergedVars,
                  guardrails: mergedGuardrails,
                  mockToolsOn: Boolean(mockToolsOn),
                  mockScenario: (mockScenario as MockScenario) || 'default',
                },
              );
              traces.push(out.trace);
              if (out.card) emittedCard = out.card;
              if (out.suggestedPrompts) suggestedPrompts = out.suggestedPrompts;
              if (out.outcomeHint && out.outcomeHint !== 'resolved') outcome = out.outcomeHint;
              if (out.trace.confirmed && out.trace.receiptId) verifiedReceiptId = out.trace.receiptId;

              return {
                functionResponse: {
                  id: fc.id,
                  name: fc.name || 'unknown',
                  response: out.response,
                },
              };
            }),
          );

          contents.push({ role: 'user', parts: responseParts });
          continue;
        }

        finalText = (response.text || '').trim();
        break;
      }

      if (!finalText) {
        finalText = 'Done — I have pulled up the latest verified procurement details below.';
      }

      // Deterministic Step 03 (Verify) guard: zero false booking confirmations!
      const isFalseConfirm = detectFalseConfirmation(finalText, traces);
      if (isFalseConfirm) {
        finalText =
          'Hold on — no backend booking or payment has been committed yet. Please use the confirmation card below so I can verify a backend receipt before confirming.';
      }

      const latencyMs = Math.max(10, Date.now() - turnStarted);
      observability.recordTurn({
        channel: 'chat',
        latencyMs,
        promptTokens: totalPromptTokens,
        outputTokens: totalOutputTokens,
        ttsChars: 0,
        toolsUsed: traces.map((t) => t.toolName),
        outcome,
        falseConfirmationDetected: false, // intercepted prior to speaking/returning
        userSnippet: latestUserMsg.slice(0, 120),
        assistantSnippet: finalText.slice(0, 140),
      });

      res.json({
        reply: finalText,
        card: emittedCard,
        traces,
        suggestedPrompts,
        latencyMs,
        verifiedReceiptId,
        usage: {
          promptTokens: totalPromptTokens,
          outputTokens: totalOutputTokens,
          costUsd: observability.computeTokenCostUsd(totalPromptTokens, totalOutputTokens, 0),
        },
        identity: procurementStore.getIdentityState(sessionId, mergedVars.buyerId),
      });
    } catch (err) {
      console.error('[/api/chat] Gemini error:', err);
      const formatted = formatApiError(err);
      observability.recordTurn({
        channel: 'chat',
        latencyMs: Math.max(10, Date.now() - turnStarted),
        promptTokens: 0,
        outputTokens: 0,
        ttsChars: 0,
        toolsUsed: [],
        outcome: 'error',
        falseConfirmationDetected: false,
        userSnippet: String(req.body?.messages?.slice(-1)?.[0]?.text || '').slice(0, 120),
        assistantSnippet: formatted.message.slice(0, 140),
      });
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  /* --- Server-Side Gemini 3.8 Flash Lite TTS (Unary 24kHz WAV) --- */
  app.post('/api/tts', async (req, res) => {
    const started = Date.now();
    try {
      const { text, voiceName = 'Zephyr', languageLabel = 'English' } = req.body ?? {};
      if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'text is required.' });
        return;
      }
      if (!process.env.GEMINI_API_KEY) {
        const err = formatApiError(new Error('Missing GEMINI_API_KEY'));
        res.status(err.status).json({ error: err.message });
        return;
      }

      const cleanText = text.trim().slice(0, 600);
      const response = await ttsAi.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: `Clear, warm, efficient Indian B2B restaurant procurement assistant speaking natural ${languageLabel}`,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: String(voiceName),
              },
            },
          },
        },
      });

      const audioBase64 = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!audioBase64) {
        res.status(502).json({ error: 'TTS model returned no audio data.' });
        return;
      }
      observability.recordTts(cleanText.length, Date.now() - started);
      res.json({ audioBase64, mimeType: 'audio/wav' });
    } catch (err) {
      console.error('[/api/tts] Gemini TTS error:', err);
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  /* --- Serverless-compatible Gemini Live Ephemeral Token & Tool Execution --- */
  app.post('/api/live-token', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        const err = formatApiError(new Error('Missing GEMINI_API_KEY'));
        res.status(err.status).json({ error: err.message });
        return;
      }

      const {
        sessionId: rawSessionId,
        voiceName = 'Zephyr',
        languageLabel = 'English',
        liveThinking = 'fast',
        sessionVars: rawVars = DEFAULT_SESSION_VARS,
        guardrails: rawGuardrails = DEFAULT_GUARDRAILS,
      } = req.body ?? {};

      const sessionId = sanitizeSessionId(rawSessionId);
      const sessionVars: SessionVars = {
        ...DEFAULT_SESSION_VARS,
        ...rawVars,
        buyerId: sanitizeBuyerId(rawVars?.buyerId),
      };
      const guardrails: ArchitectGuardrails = {
        ...DEFAULT_GUARDRAILS,
        ...rawGuardrails,
      };
      const useLowThinking = liveThinking === 'low';
      const callerVerified = procurementStore.getIdentityState(sessionId, sessionVars.buyerId).verified;

      const systemInstruction = buildSystemInstruction({
        sessionVars,
        languageLabel: String(languageLabel || 'English'),
        guardrails,
        callerVerified,
        forVoice: true,
      });
      const functionDeclarations = getProcurementFunctionDeclarations(useLowThinking);

      const now = Date.now();
      const expireTime = new Date(now + 30 * 60 * 1000).toISOString();
      const newSessionExpireTime = new Date(now + 2 * 60 * 1000).toISOString();

      const authToken = await liveTokenAi.authTokens.create({
        config: {
          uses: 1,
          expireTime,
          newSessionExpireTime,
        },
      });

      if (!authToken?.name) {
        res.status(502).json({ error: 'Could not mint ephemeral Live API token.' });
        return;
      }

      res.json({
        token: authToken.name,
        model: 'gemini-4-live',
        voiceName: String(voiceName || 'Zephyr'),
        useLowThinking,
        systemInstruction,
        functionDeclarations,
      });
    } catch (err) {
      console.error('[/api/live-token] Error creating ephemeral token:', err);
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/live-tool', async (req, res) => {
    try {
      const {
        name,
        args,
        sessionId: rawSessionId,
        sessionVars: rawVars = DEFAULT_SESSION_VARS,
        guardrails: rawGuardrails = DEFAULT_GUARDRAILS,
        mockToolsOn = false,
        mockScenario = 'default',
      } = req.body ?? {};

      if (typeof name !== 'string' || !name.trim()) {
        res.status(400).json({ error: 'Tool name is required.' });
        return;
      }

      const sessionId = sanitizeSessionId(rawSessionId);
      const sessionVars: SessionVars = {
        ...DEFAULT_SESSION_VARS,
        ...rawVars,
        buyerId: sanitizeBuyerId(rawVars?.buyerId),
      };
      const guardrails: ArchitectGuardrails = {
        ...DEFAULT_GUARDRAILS,
        ...rawGuardrails,
      };

      const out = await executeProcurementToolAsync(
        name.trim(),
        (args && typeof args === 'object' ? args : undefined) as Record<string, unknown> | undefined,
        {
          source: 'live',
          sessionId,
          sessionVars,
          guardrails,
          mockToolsOn: Boolean(mockToolsOn),
          mockScenario: (mockScenario || 'default') as MockScenario,
        },
      );

      res.json({
        trace: out.trace,
        card: out.card,
        suggestedPrompts: out.suggestedPrompts,
        response: out.response,
        identity: out.identityChanged
          ? procurementStore.getIdentityState(sessionId, sessionVars.buyerId)
          : undefined,
      });
    } catch (err) {
      console.error('[/api/live-tool] Error executing tool:', err);
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  return app;
}

async function startServer() {
  const app = await createApiApp();

  /* --- HTTP Server + Gemini Live API Bidirectional WebSocket (/api/live) --- */
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/api/live' });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let sessionId = 'live-session';
    let sessionVars: SessionVars = { ...DEFAULT_SESSION_VARS };
    let guardrails: ArchitectGuardrails = { ...DEFAULT_GUARDRAILS };
    let languageLabel = 'English';
    let mockToolsOn = false;
    let mockScenario: MockScenario = 'default';
    let isClosed = false;
    let sessionOpenedAt = 0;

    const safeSend = (payload: Record<string, unknown>) => {
      if (!isClosed && clientWs.readyState === clientWs.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    clientWs.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          sessionId?: string;
          audio?: string;
          text?: string;
          voiceName?: string;
          languageLabel?: string;
          liveThinking?: 'fast' | 'low';
          sessionVars?: SessionVars;
          guardrails?: ArchitectGuardrails;
          mockToolsOn?: boolean;
          mockScenario?: MockScenario;
        };

        if (msg.type === 'start') {
          if (!process.env.GEMINI_API_KEY) {
            safeSend({
              type: 'error',
              message: 'GEMINI_API_KEY is not configured. Attach it in AI Studio Settings > Secrets.',
            });
            return;
          }
          sessionId = sanitizeSessionId(msg.sessionId);
          if (msg.sessionVars) {
            sessionVars = {
              ...DEFAULT_SESSION_VARS,
              ...msg.sessionVars,
              buyerId: sanitizeBuyerId(msg.sessionVars.buyerId),
            };
          }
          if (msg.guardrails) guardrails = { ...DEFAULT_GUARDRAILS, ...msg.guardrails };
          if (msg.languageLabel) languageLabel = msg.languageLabel;
          mockToolsOn = Boolean(msg.mockToolsOn);
          mockScenario = msg.mockScenario || 'default';

          const useLowThinking = msg.liveThinking === 'low';
          const callerVerified = procurementStore.getIdentityState(sessionId, sessionVars.buyerId).verified;
          const systemInstruction = buildSystemInstruction({
            sessionVars,
            languageLabel,
            guardrails,
            callerVerified,
            forVoice: true,
          });
          const functionDeclarations = getProcurementFunctionDeclarations(useLowThinking);

          liveSession = await liveAi.live.connect({
            model: 'gemini-4-live',
            config: {
              responseModalities: [Modality.AUDIO],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              ...(useLowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: msg.voiceName || 'Zephyr',
                  },
                },
              },
              tools: [{ functionDeclarations }],
              systemInstruction,
            },
            callbacks: {
              onopen: () => {
                sessionOpenedAt = Date.now();
                safeSend({ type: 'ready' });
              },
              onmessage: (liveMsg: LiveServerMessage) => {
                const sc = liveMsg.serverContent;
                if (sc?.inputTranscription?.text) {
                  safeSend({ type: 'input_transcript', text: sc.inputTranscription.text });
                }
                if (sc?.outputTranscription?.text) {
                  safeSend({ type: 'output_transcript', text: sc.outputTranscription.text });
                }
                if (sc?.interrupted) {
                  observability.recordBargeIn();
                  safeSend({ type: 'interrupted' });
                }
                for (const part of sc?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    safeSend({ type: 'audio', audio: part.inlineData.data });
                  }
                }
                if (sc?.turnComplete) {
                  safeSend({ type: 'turn_complete' });
                }
                if (sc?.interactionStatus === InteractionStatus.IN_PROGRESS) {
                  safeSend({ type: 'interaction_status', status: 'in_progress' });
                } else if (sc?.interactionStatus === InteractionStatus.IDLE) {
                  safeSend({ type: 'interaction_status', status: 'idle' });
                }

                const calls = liveMsg.toolCall?.functionCalls ?? [];
                if (calls.length > 0 && liveSession) {
                  void Promise.all(
                    calls.map(async (call) => {
                      const out = await executeProcurementToolAsync(
                        call.name || '',
                        call.args as Record<string, unknown> | undefined,
                        {
                          source: 'live',
                          sessionId,
                          sessionVars,
                          guardrails,
                          mockToolsOn,
                          mockScenario,
                        },
                      );
                      safeSend({
                        type: 'tool_trace',
                        trace: out.trace,
                        card: out.card,
                        suggestedPrompts: out.suggestedPrompts,
                        identity: out.identityChanged
                          ? procurementStore.getIdentityState(sessionId, sessionVars.buyerId)
                          : undefined,
                      });
                      return {
                        id: call.id,
                        name: call.name || 'unknown',
                        response: out.response,
                      };
                    }),
                  )
                    .then((responses) => {
                      if (liveSession) {
                        liveSession.sendToolResponse({ functionResponses: responses });
                      }
                    })
                    .catch((toolErr) => {
                      console.error('[/api/live] Async tool execution error:', toolErr);
                    });
                }
              },
              onerror: (ev: unknown) => {
                console.error('[/api/live] Gemini Live error:', ev);
                const formatted = formatApiError(ev);
                safeSend({ type: 'error', message: formatted.message });
              },
              onclose: () => {
                if (sessionOpenedAt > 0) {
                  observability.recordLiveAudioSeconds((Date.now() - sessionOpenedAt) / 1000);
                  sessionOpenedAt = 0;
                }
                safeSend({ type: 'closed' });
              },
            },
          });
          return;
        }

        if (msg.type === 'audio' && msg.audio && liveSession) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
          return;
        }

        if (msg.type === 'barge_in') {
          observability.recordBargeIn();
          return;
        }

        if (msg.type === 'text' && msg.text && liveSession) {
          liveSession.sendRealtimeInput({ text: msg.text });
          return;
        }

        if (msg.type === 'context_update') {
          if (msg.sessionVars) {
            sessionVars = {
              ...DEFAULT_SESSION_VARS,
              ...msg.sessionVars,
              buyerId: sanitizeBuyerId(msg.sessionVars.buyerId),
            };
          }
          if (msg.guardrails) guardrails = { ...DEFAULT_GUARDRAILS, ...msg.guardrails };
          if (msg.languageLabel) languageLabel = msg.languageLabel;
          if (typeof msg.mockToolsOn === 'boolean') mockToolsOn = msg.mockToolsOn;
          if (msg.mockScenario) mockScenario = msg.mockScenario;

          if (liveSession) {
            const callerVerified = procurementStore.getIdentityState(sessionId, sessionVars.buyerId).verified;
            const updatedInstruction = buildSystemInstruction({
              sessionVars,
              languageLabel,
              guardrails,
              callerVerified,
              forVoice: true,
            });
            liveSession.sendContextUpdate({ systemInstruction: updatedInstruction });
          }
          return;
        }

        if (msg.type === 'stop' && liveSession) {
          if (sessionOpenedAt > 0) {
            observability.recordLiveAudioSeconds((Date.now() - sessionOpenedAt) / 1000);
            sessionOpenedAt = 0;
          }
          liveSession.close();
          liveSession = null;
        }
      } catch (err) {
        console.error('[/api/live] Message handling error:', err);
        const formatted = formatApiError(err);
        safeSend({ type: 'error', message: formatted.message });
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      if (sessionOpenedAt > 0) {
        observability.recordLiveAudioSeconds((Date.now() - sessionOpenedAt) / 1000);
        sessionOpenedAt = 0;
      }
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore
        }
        liveSession = null;
      }
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`RestroMart AI server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL && process.env.DISABLE_AUTO_LISTEN !== 'true') {
  startServer().catch((err) => {
    console.error('Failed to start RestroMart AI server:', err);
    process.exit(1);
  });
}
