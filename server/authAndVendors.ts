import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuthProvider,
  AuthUser,
  CorridorId,
  GoogleOAuthStatus,
  UserRole,
  VendorCatalogItem,
  VendorCategory,
  VendorProfile,
} from '../src/types/procurement.ts';
import { getNeonSql } from './neonDb.ts';

const VALID_CORRIDORS = new Set<CorridorId>(['main', 'andheri', 'vashi', 'supplier']);
const VALID_CATEGORIES = new Set<VendorCategory>([
  'Fresh Produce',
  'Dairy & Paneer',
  'Roti & Kitchen Prep',
  'Oils & Staples',
  'Poultry & Meats',
  'Cold-Chain & Spices',
  'Packaging & Disposables',
]);

const DEFAULT_DEV_CALLBACK =
  'https://ais-dev-4b67zqqbrot5yu6jphuhfn-804619914481.asia-northeast1.run.app/api/auth/google/callback';
const DEFAULT_SHARED_CALLBACK =
  'https://ais-pre-4b67zqqbrot5yu6jphuhfn-804619914481.asia-northeast1.run.app/api/auth/google/callback';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OAUTH_TICKET_TTL_MS = 60 * 1000; // 60 seconds
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

interface InternalUserRecord extends AuthUser {
  passwordHash: string | null;
  passwordSalt: string | null;
  googleSub: string | null;
}

interface PendingOAuthState {
  role: UserRole;
  mode: 'signin' | 'signup';
  codeVerifier: string;
  redirectUri: string;
  expiresAt: number;
}

interface PendingOAuthTicket {
  token: string;
  user: AuthUser;
  isNewUser: boolean;
  expiresAt: number;
}

interface RateBucket {
  hits: number[];
}

const rateBuckets = new Map<string, RateBucket>();

export function checkRateLimit(key: string, maxHits = 18, windowMs = 5 * 60 * 1000): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key) || { hits: [] };
  bucket.hits = bucket.hits.filter((ts) => now - ts < windowMs);
  if (bucket.hits.length >= maxHits) {
    rateBuckets.set(key, bucket);
    return false;
  }
  bucket.hits.push(now);
  rateBuckets.set(key, bucket);
  return true;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hashPasswordAsync(password: string, salt?: string): Promise<{ hash: string; salt: string }> {
  const resolvedSalt = salt || crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, resolvedSalt, 64, { N: 16384, r: 8, p: 1 }, (err, derived) => {
      if (err) return reject(err);
      resolve({ hash: derived.toString('hex'), salt: resolvedSalt });
    });
  });
}

async function verifyPasswordAsync(password: string, hash: string, salt: string): Promise<boolean> {
  const derived = await hashPasswordAsync(password, salt);
  const a = Buffer.from(derived.hash, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 5 || email.length > 160) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
  return email;
}

export function sanitizeRole(raw: unknown): UserRole {
  return raw === 'SUPPLIER' ? 'SUPPLIER' : 'BUYER';
}

export function sanitizeCorridor(raw: unknown): CorridorId {
  if (typeof raw === 'string' && VALID_CORRIDORS.has(raw as CorridorId)) {
    return raw as CorridorId;
  }
  return 'main';
}

export function sanitizeCategory(raw: unknown): VendorCategory {
  if (typeof raw === 'string' && VALID_CATEGORIES.has(raw as VendorCategory)) {
    return raw as VendorCategory;
  }
  return 'Fresh Produce';
}

function sanitizeSafeAvatarUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.toString().slice(0, 400);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function toPublicUser(rec: InternalUserRecord): AuthUser {
  return {
    id: rec.id,
    email: rec.email,
    fullName: rec.fullName,
    role: rec.role,
    businessName: rec.businessName,
    accountCode: rec.accountCode,
    locality: rec.locality,
    corridor: rec.corridor,
    phone: rec.phone,
    avatarUrl: rec.avatarUrl,
    provider: rec.provider,
    emailVerified: rec.emailVerified,
    vendorId: rec.vendorId,
    createdAt: rec.createdAt,
  };
}

function parseCatalog(val: unknown): VendorCatalogItem[] {
  if (Array.isArray(val)) return val as VendorCatalogItem[];
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? (parsed as VendorCatalogItem[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

const SEEDED_VENDORS: VendorProfile[] = [
  {
    id: 'vnd-ganesh',
    vendorName: 'Shree Ganesh Mandi',
    tagline: 'Sorted Nashik & Pune Grade-A restaurant produce on dawn crates',
    category: 'Fresh Produce',
    corridor: 'main',
    locality: 'Vasai East',
    distanceKm: 2.1,
    deliveryEtaMins: 24,
    minOrderInr: 800,
    rating: 4.9,
    reviewCount: 412,
    verified: true,
    instantDispatch: true,
    acceptsKhata: true,
    khataDays: 7,
    isOnline: true,
    fssaiNo: '11523018000421',
    gstin: '27AAECS4812D1Z4',
    phone: '+91 98204 11208',
    upiId: 'shreeganeshmandi@okicici',
    openHours: '04:00 AM – 10:30 PM',
    responseSlaMins: 4,
    createdAt: '2026-01-12',
    catalog: [
      { sku: 'SGM-ONN-01', item: 'Red Onions (Nashik)', grade: 'Grade A 55mm+', pricePerUnit: 34, unit: 'kg', minOrderQty: 25, inStock: true, updatedAt: 'Today, 06:10 AM' },
      { sku: 'SGM-TOM-02', item: 'Hybrid Tomatoes', grade: 'Firm Salad Crate', pricePerUnit: 28, unit: 'kg', minOrderQty: 20, inStock: true, updatedAt: 'Today, 06:10 AM' },
      { sku: 'SGM-POT-03', item: 'Indore Potatoes', grade: 'Low-Sugar Fry', pricePerUnit: 26, unit: 'kg', minOrderQty: 30, inStock: true, updatedAt: 'Today, 06:10 AM' },
      { sku: 'SGM-COR-04', item: 'Fresh Coriander', grade: 'Washed Tie', pricePerUnit: 16, unit: 'bunch', minOrderQty: 15, inStock: true, updatedAt: 'Today, 06:15 AM' },
    ],
  },
  {
    id: 'vnd-dairy',
    vendorName: 'Sahyadri Dairy Co.',
    tagline: 'Chilled morning malai paneer, mozzarella blocks & curd tubs',
    category: 'Dairy & Paneer',
    corridor: 'main',
    locality: 'Vasai East',
    distanceKm: 1.7,
    deliveryEtaMins: 20,
    minOrderInr: 1200,
    rating: 4.9,
    reviewCount: 318,
    verified: true,
    instantDispatch: true,
    acceptsKhata: true,
    khataDays: 7,
    isOnline: true,
    fssaiNo: '11524018001109',
    gstin: '27AABCS9921H1Z9',
    phone: '+91 98201 77420',
    upiId: 'sahyadridairy@okhdfcbank',
    openHours: '04:30 AM – 11:00 PM',
    responseSlaMins: 5,
    createdAt: '2026-01-18',
    catalog: [
      { sku: 'SDC-PNR-01', item: 'Fresh Malai Paneer', grade: 'Vacuum Block 1kg', pricePerUnit: 324, unit: 'kg', minOrderQty: 5, inStock: true, updatedAt: 'Today, 05:45 AM' },
      { sku: 'SDC-CRD-02', item: 'Thick Set Curd', grade: 'HoReCa Bucket 5kg', pricePerUnit: 78, unit: 'kg', minOrderQty: 10, inStock: true, updatedAt: 'Today, 05:45 AM' },
      { sku: 'SDC-CRM-03', item: 'Cooking Cream 25%', grade: 'UHT Cold-Chain', pricePerUnit: 196, unit: 'L', minOrderQty: 6, inStock: true, updatedAt: 'Today, 05:50 AM' },
    ],
  },
  {
    id: 'vnd-annapurna',
    vendorName: 'Annapurna Roti Kendra',
    tagline: 'Instant-dispatch hot foil-packed tawa chapatis & banquet phulkas',
    category: 'Roti & Kitchen Prep',
    corridor: 'main',
    locality: 'Vasai East',
    distanceKm: 1.9,
    deliveryEtaMins: 22,
    minOrderInr: 400,
    rating: 4.8,
    reviewCount: 267,
    verified: true,
    instantDispatch: true,
    acceptsKhata: true,
    khataDays: 7,
    isOnline: true,
    fssaiNo: '21524018003492',
    gstin: '27AADFA6409K1Z2',
    phone: '+91 97654 22190',
    upiId: 'annapurnaroti@okaxis',
    openHours: '06:00 AM – 11:30 PM',
    responseSlaMins: 3,
    createdAt: '2026-01-25',
    catalog: [
      { sku: 'ARK-CHP-01', item: 'Fresh Chapatis', grade: 'MP Sharbati 42g', pricePerUnit: 4.2, unit: 'pc', minOrderQty: 50, inStock: true, updatedAt: 'Live tawa' },
      { sku: 'ARK-PRT-02', item: 'Malabar Parotta', grade: 'Flaky 85g Semi-Cooked', pricePerUnit: 11.5, unit: 'pc', minOrderQty: 40, inStock: true, updatedAt: 'Live tawa' },
      { sku: 'ARK-PHL-03', item: 'Ghee Phulka', grade: 'Foil Thermo Box', pricePerUnit: 5.5, unit: 'pc', minOrderQty: 50, inStock: true, updatedAt: 'Live tawa' },
    ],
  },
  {
    id: 'vnd-swadisht',
    vendorName: 'Swadisht Tawa Express',
    tagline: 'High-volume cloud kitchen rotis, laccha parathas & rumali wraps',
    category: 'Roti & Kitchen Prep',
    corridor: 'main',
    locality: 'Vasai West',
    distanceKm: 2.8,
    deliveryEtaMins: 26,
    minOrderInr: 500,
    rating: 4.6,
    reviewCount: 154,
    verified: true,
    instantDispatch: true,
    acceptsKhata: true,
    khataDays: 7,
    isOnline: true,
    fssaiNo: '21524018007812',
    gstin: '27ABKFS1290M1Z7',
    phone: '+91 99205 66012',
    upiId: 'swadishtexpress@okicici',
    openHours: '07:00 AM – 12:00 AM',
    responseSlaMins: 5,
    createdAt: '2026-02-02',
    catalog: [
      { sku: 'STE-CHP-01', item: 'Chakki Atta Roti', grade: '40g Soft Press', pricePerUnit: 4.4, unit: 'pc', minOrderQty: 60, inStock: true, updatedAt: 'Live tawa' },
      { sku: 'STE-LCH-02', item: 'Laccha Paratha', grade: 'Whole Wheat 95g', pricePerUnit: 14, unit: 'pc', minOrderQty: 30, inStock: true, updatedAt: 'Live tawa' },
    ],
  },
  {
    id: 'vnd-gokul',
    vendorName: 'Gokul HoReCa Dairy',
    tagline: 'Firm tandoor paneer, salted table butter & full-cream milk crates',
    category: 'Dairy & Paneer',
    corridor: 'andheri',
    locality: 'Andheri West',
    distanceKm: 3.6,
    deliveryEtaMins: 29,
    minOrderInr: 1500,
    rating: 4.7,
    reviewCount: 229,
    verified: true,
    instantDispatch: true,
    acceptsKhata: true,
    khataDays: 14,
    isOnline: true,
    fssaiNo: '11523007002210',
    gstin: '27AAECG3311Q1Z1',
    phone: '+91 98192 50318',
    upiId: 'gokulhoreca@oksbi',
    openHours: '04:00 AM – 10:00 PM',
    responseSlaMins: 7,
    createdAt: '2026-02-08',
    catalog: [
      { sku: 'GHD-PNR-01', item: 'Tandoor Block Paneer', grade: 'Non-Crumbly 2kg', pricePerUnit: 318, unit: 'kg', minOrderQty: 10, inStock: true, updatedAt: 'Today, 05:30 AM' },
      { sku: 'GHD-BTR-02', item: 'Pasteurized Butter', grade: 'Chiplets & 500g', pricePerUnit: 492, unit: 'kg', minOrderQty: 5, inStock: true, updatedAt: 'Today, 05:30 AM' },
    ],
  },
  {
    id: 'vnd-malabar',
    vendorName: 'Malabar Coast Spices & Oil',
    tagline: '15L refined oil tins, aged basmati sacks & FSSAI ground masalas',
    category: 'Oils & Staples',
    corridor: 'andheri',
    locality: 'Andheri East',
    distanceKm: 4.4,
    deliveryEtaMins: 38,
    minOrderInr: 2500,
    rating: 4.8,
    reviewCount: 194,
    verified: true,
    instantDispatch: false,
    acceptsKhata: true,
    khataDays: 7,
    isOnline: true,
    fssaiNo: '11522006008814',
    gstin: '27AAACM7120R1Z5',
    phone: '+91 98207 88941',
    upiId: 'malabarspices@okhdfcbank',
    openHours: '07:30 AM – 09:00 PM',
    responseSlaMins: 10,
    createdAt: '2026-02-14',
    catalog: [
      { sku: 'MCS-OIL-01', item: 'Refined Sunflower Oil', grade: '15L Commercial Tin', pricePerUnit: 1840, unit: 'tin', minOrderQty: 2, inStock: true, updatedAt: 'Today, 07:00 AM' },
      { sku: 'MCS-RIC-02', item: '1121 Steam Basmati', grade: 'Extra-Long Biryani', pricePerUnit: 96, unit: 'kg', minOrderQty: 30, inStock: true, updatedAt: 'Today, 07:00 AM' },
      { sku: 'MCS-GHE-03', item: 'Pure Cow Ghee', grade: '15kg Bulk Tin', pricePerUnit: 585, unit: 'kg', minOrderQty: 15, inStock: true, updatedAt: 'Today, 07:00 AM' },
    ],
  },
  {
    id: 'vnd-konkan',
    vendorName: 'Konkan Fresh Poultry',
    tagline: 'Halal-certified chilled boneless chicken & custom kitchen cuts (0–4°C)',
    category: 'Poultry & Meats',
    corridor: 'main',
    locality: 'Virar West',
    distanceKm: 3.1,
    deliveryEtaMins: 28,
    minOrderInr: 1500,
    rating: 4.8,
    reviewCount: 286,
    verified: true,
    instantDispatch: true,
    acceptsKhata: true,
    khataDays: 7,
    isOnline: true,
    fssaiNo: '11524019000511',
    gstin: '27AABCK8034P1Z8',
    phone: '+91 98330 41299',
    upiId: 'konkanpoultry@okaxis',
    openHours: '05:00 AM – 10:00 PM',
    responseSlaMins: 6,
    createdAt: '2026-02-19',
    catalog: [
      { sku: 'KFP-CHK-01', item: 'Chicken Curry Cut', grade: 'Skinless Chilled', pricePerUnit: 198, unit: 'kg', minOrderQty: 10, inStock: true, updatedAt: 'Today, 05:20 AM' },
      { sku: 'KFP-BNL-02', item: 'Chicken Breast Boneless', grade: 'Tikka Trimmed', pricePerUnit: 256, unit: 'kg', minOrderQty: 8, inStock: true, updatedAt: 'Today, 05:20 AM' },
    ],
  },
  {
    id: 'vnd-vashi',
    vendorName: 'Vashi APMC Bulk Traders',
    tagline: 'Direct dawn auction sacks & export-grade produce for multi-outlet groups',
    category: 'Fresh Produce',
    corridor: 'vashi',
    locality: 'Vashi Sector 19',
    distanceKm: 9.2,
    deliveryEtaMins: 55,
    minOrderInr: 4000,
    rating: 4.7,
    reviewCount: 511,
    verified: true,
    instantDispatch: false,
    acceptsKhata: true,
    khataDays: 14,
    isOnline: true,
    fssaiNo: '11521011004408',
    gstin: '27AAECV5529N1Z3',
    phone: '+91 98211 90450',
    upiId: 'vashiapmcbulk@okicici',
    openHours: '03:00 AM – 06:00 PM',
    responseSlaMins: 12,
    createdAt: '2026-02-22',
    catalog: [
      { sku: 'VAB-ONN-01', item: 'Red Onions (50kg Sack)', grade: 'Wholesale Auction', pricePerUnit: 31, unit: 'kg', minOrderQty: 100, inStock: true, updatedAt: 'Today, 04:15 AM' },
      { sku: 'VAB-GNG-02', item: 'Washed Ginger', grade: 'Satara Bold', pricePerUnit: 112, unit: 'kg', minOrderQty: 10, inStock: true, updatedAt: 'Today, 04:15 AM' },
      { sku: 'VAB-GAR-03', item: 'Peeled Garlic', grade: 'Vacuum 1kg Pack', pricePerUnit: 194, unit: 'kg', minOrderQty: 10, inStock: true, updatedAt: 'Today, 04:20 AM' },
    ],
  },
  {
    id: 'vnd-dakshina',
    vendorName: 'Dakshina Idli & Batter Works',
    tagline: 'Stone-ground fermented idli, crispy dosa & vada batters (zero soda)',
    category: 'Cold-Chain & Spices',
    corridor: 'andheri',
    locality: 'Bandra West',
    distanceKm: 2.9,
    deliveryEtaMins: 25,
    minOrderInr: 600,
    rating: 4.9,
    reviewCount: 178,
    verified: true,
    instantDispatch: true,
    acceptsKhata: false,
    khataDays: 0,
    isOnline: true,
    fssaiNo: '11524005009182',
    gstin: '27AADFD2240E1Z6',
    phone: '+91 98203 18540',
    upiId: 'dakshinabatter@okhdfcbank',
    openHours: '04:30 AM – 08:30 PM',
    responseSlaMins: 5,
    createdAt: '2026-03-01',
    catalog: [
      { sku: 'DBW-DOS-01', item: 'Crispy Dosa Batter', grade: 'Stone-Ground 5L Tub', pricePerUnit: 62, unit: 'L', minOrderQty: 10, inStock: true, updatedAt: 'Today, 05:00 AM' },
      { sku: 'DBW-IDL-02', item: 'Soft Idli Batter', grade: 'No-Soda Fermented', pricePerUnit: 58, unit: 'L', minOrderQty: 10, inStock: true, updatedAt: 'Today, 05:00 AM' },
    ],
  },
  {
    id: 'vnd-ecopack',
    vendorName: 'EcoPack HoReCa Disposables',
    tagline: 'Leak-proof delivery containers, bagasse meal boxes & foil wraps',
    category: 'Packaging & Disposables',
    corridor: 'main',
    locality: 'Vasai East',
    distanceKm: 2.4,
    deliveryEtaMins: 32,
    minOrderInr: 1000,
    rating: 4.6,
    reviewCount: 132,
    verified: true,
    instantDispatch: true,
    acceptsKhata: true,
    khataDays: 7,
    isOnline: true,
    fssaiNo: '11523018009940',
    gstin: '27AAECE4401B1Z0',
    phone: '+91 98672 33019',
    upiId: 'ecopackhoreca@okaxis',
    openHours: '08:00 AM – 09:30 PM',
    responseSlaMins: 9,
    createdAt: '2026-03-06',
    catalog: [
      { sku: 'EPH-BOX-01', item: '500ml Microwave Tub + Lid', grade: 'BPA-Free Black', pricePerUnit: 4.8, unit: 'pc', minOrderQty: 200, inStock: true, updatedAt: 'Today, 08:00 AM' },
      { sku: 'EPH-BAG-02', item: '3-Comp Bagasse Thali', grade: 'Compostable Heavy', pricePerUnit: 8.9, unit: 'pc', minOrderQty: 100, inStock: true, updatedAt: 'Today, 08:00 AM' },
    ],
  },
];

class AuthAndVendorService {
  private memUsers = new Map<string, InternalUserRecord>(); // keyed by user id
  private memSessions = new Map<string, { userId: string; expiresAt: number }>(); // keyed by tokenHash
  private memResets = new Map<string, { userId: string; email: string; codeHash: string; expiresAt: number; used: boolean }>();
  private memVendors = new Map<string, VendorProfile>();
  private memFavorites = new Map<string, Set<string>>();

  private oauthStates = new Map<string, PendingOAuthState>();
  private oauthTickets = new Map<string, PendingOAuthTicket>();

  constructor() {
    for (const v of SEEDED_VENDORS) {
      this.memVendors.set(v.id, structuredClone(v));
    }
  }

  public async init(): Promise<void> {
    const sql = getNeonSql();
    if (!sql) return;

    await sql`
      CREATE TABLE IF NOT EXISTS auth_users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT,
        password_salt TEXT,
        google_sub TEXT UNIQUE,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'BUYER',
        business_name TEXT NOT NULL,
        account_code TEXT NOT NULL,
        locality TEXT NOT NULL DEFAULT 'Vasai East',
        corridor TEXT NOT NULL DEFAULT 'main',
        phone TEXT,
        avatar_url TEXT,
        provider TEXT NOT NULL DEFAULT 'password',
        email_verified BOOLEAN NOT NULL DEFAULT FALSE,
        vendor_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_auth_users_email ON auth_users (email)`;

    await sql`
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions (user_id)`;

    await sql`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        used BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_password_reset_email ON password_reset_tokens (email)`;

    await sql`
      CREATE TABLE IF NOT EXISTS vendors (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT REFERENCES auth_users(id) ON DELETE SET NULL,
        vendor_name TEXT NOT NULL,
        tagline TEXT NOT NULL,
        category TEXT NOT NULL,
        corridor TEXT NOT NULL DEFAULT 'main',
        locality TEXT NOT NULL,
        distance_km DOUBLE PRECISION NOT NULL DEFAULT 2.5,
        delivery_eta_mins INTEGER NOT NULL DEFAULT 30,
        min_order_inr INTEGER NOT NULL DEFAULT 1000,
        rating DOUBLE PRECISION NOT NULL DEFAULT 4.7,
        review_count INTEGER NOT NULL DEFAULT 1,
        verified BOOLEAN NOT NULL DEFAULT TRUE,
        instant_dispatch BOOLEAN NOT NULL DEFAULT FALSE,
        accepts_khata BOOLEAN NOT NULL DEFAULT TRUE,
        khata_days INTEGER NOT NULL DEFAULT 7,
        is_online BOOLEAN NOT NULL DEFAULT TRUE,
        fssai_no TEXT NOT NULL DEFAULT '',
        gstin TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        upi_id TEXT NOT NULL DEFAULT '',
        open_hours TEXT NOT NULL DEFAULT '05:00 AM – 10:30 PM',
        response_sla_mins INTEGER NOT NULL DEFAULT 8,
        catalog JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_vendors_owner ON vendors (owner_user_id)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_vendors_category ON vendors (category)`;

    await sql`
      CREATE TABLE IF NOT EXISTS user_favorite_vendors (
        user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, vendor_id)
      )
    `;

    // Idempotent seed for verified wholesale vendor directory (never overwrites user-edited rows)
    for (const v of SEEDED_VENDORS) {
      await sql`
        INSERT INTO vendors (
          id, owner_user_id, vendor_name, tagline, category, corridor, locality,
          distance_km, delivery_eta_mins, min_order_inr, rating, review_count,
          verified, instant_dispatch, accepts_khata, khata_days, is_online,
          fssai_no, gstin, phone, upi_id, open_hours, response_sla_mins, catalog
        ) VALUES (
          ${v.id}, ${null}, ${v.vendorName}, ${v.tagline}, ${v.category}, ${v.corridor}, ${v.locality},
          ${v.distanceKm}, ${v.deliveryEtaMins}, ${v.minOrderInr}, ${v.rating}, ${v.reviewCount},
          ${v.verified}, ${v.instantDispatch}, ${v.acceptsKhata}, ${v.khataDays}, ${v.isOnline},
          ${v.fssaiNo}, ${v.gstin}, ${v.phone}, ${v.upiId}, ${v.openHours}, ${v.responseSlaMins},
          ${JSON.stringify(v.catalog)}::jsonb
        )
        ON CONFLICT (id) DO NOTHING
      `;
    }
    console.log('[authAndVendors] Verified auth & vendor tables in Neon PostgreSQL.');
  }

  /* --- Internal User Row Mapping --- */

  private mapUserRow(row: Record<string, unknown>): InternalUserRecord {
    return {
      id: String(row.id),
      email: String(row.email),
      passwordHash: row.password_hash ? String(row.password_hash) : null,
      passwordSalt: row.password_salt ? String(row.password_salt) : null,
      googleSub: row.google_sub ? String(row.google_sub) : null,
      fullName: String(row.full_name),
      role: sanitizeRole(row.role),
      businessName: String(row.business_name),
      accountCode: String(row.account_code),
      locality: String(row.locality || 'Vasai East'),
      corridor: sanitizeCorridor(row.corridor),
      phone: row.phone ? String(row.phone) : undefined,
      avatarUrl: sanitizeSafeAvatarUrl(row.avatar_url),
      provider: (row.provider === 'google' || row.provider === 'both' ? row.provider : 'password') as AuthProvider,
      emailVerified: Boolean(row.email_verified),
      vendorId: row.vendor_id ? String(row.vendor_id) : undefined,
      createdAt: row.created_at ? new Date(String(row.created_at)).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
    };
  }

  private mapVendorRow(row: Record<string, unknown>, favSet?: Set<string>): VendorProfile {
    const id = String(row.id);
    return {
      id,
      ownerUserId: row.owner_user_id ? String(row.owner_user_id) : undefined,
      vendorName: String(row.vendor_name),
      tagline: String(row.tagline || ''),
      category: sanitizeCategory(row.category),
      corridor: sanitizeCorridor(row.corridor),
      locality: String(row.locality || 'Vasai East'),
      distanceKm: Number(row.distance_km ?? 2.5),
      deliveryEtaMins: Number(row.delivery_eta_mins ?? 30),
      minOrderInr: Number(row.min_order_inr ?? 1000),
      rating: Number(row.rating ?? 4.7),
      reviewCount: Number(row.review_count ?? 1),
      verified: Boolean(row.verified),
      instantDispatch: Boolean(row.instant_dispatch),
      acceptsKhata: Boolean(row.accepts_khata),
      khataDays: Number(row.khata_days ?? 7),
      isOnline: Boolean(row.is_online),
      fssaiNo: String(row.fssai_no || ''),
      gstin: String(row.gstin || ''),
      phone: String(row.phone || ''),
      upiId: String(row.upi_id || ''),
      openHours: String(row.open_hours || '05:00 AM – 10:30 PM'),
      responseSlaMins: Number(row.response_sla_mins ?? 8),
      catalog: parseCatalog(row.catalog),
      isFavorite: favSet ? favSet.has(id) : false,
      createdAt: row.created_at ? new Date(String(row.created_at)).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
    };
  }

  private async findUserByEmail(email: string): Promise<InternalUserRecord | null> {
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`SELECT * FROM auth_users WHERE email = ${email} LIMIT 1`;
      return rows.length > 0 ? this.mapUserRow(rows[0] as Record<string, unknown>) : null;
    }
    for (const u of this.memUsers.values()) {
      if (u.email === email) return u;
    }
    return null;
  }

  private async findUserById(userId: string): Promise<InternalUserRecord | null> {
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`SELECT * FROM auth_users WHERE id = ${userId} LIMIT 1`;
      return rows.length > 0 ? this.mapUserRow(rows[0] as Record<string, unknown>) : null;
    }
    return this.memUsers.get(userId) || null;
  }

  private async findUserByGoogleSub(sub: string): Promise<InternalUserRecord | null> {
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`SELECT * FROM auth_users WHERE google_sub = ${sub} LIMIT 1`;
      return rows.length > 0 ? this.mapUserRow(rows[0] as Record<string, unknown>) : null;
    }
    for (const u of this.memUsers.values()) {
      if (u.googleSub === sub) return u;
    }
    return null;
  }

  private async createSession(userId: string): Promise<string> {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const sql = getNeonSql();
    if (sql) {
      await sql`
        INSERT INTO auth_sessions (token_hash, user_id, expires_at)
        VALUES (${tokenHash}, ${userId}, ${expiresAt.toISOString()})
      `;
    } else {
      this.memSessions.set(tokenHash, { userId, expiresAt: expiresAt.getTime() });
    }
    return rawToken;
  }

  public async verifySessionToken(rawToken: string | undefined): Promise<AuthUser | null> {
    if (!rawToken || rawToken.length < 20 || rawToken.length > 200) return null;
    const tokenHash = sha256Hex(rawToken);
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`
        SELECT u.* FROM auth_sessions s
        JOIN auth_users u ON u.id = s.user_id
        WHERE s.token_hash = ${tokenHash} AND s.expires_at > NOW()
        LIMIT 1
      `;
      if (rows.length === 0) return null;
      return toPublicUser(this.mapUserRow(rows[0] as Record<string, unknown>));
    }
    const sess = this.memSessions.get(tokenHash);
    if (!sess || sess.expiresAt <= Date.now()) {
      this.memSessions.delete(tokenHash);
      return null;
    }
    const user = this.memUsers.get(sess.userId);
    return user ? toPublicUser(user) : null;
  }

  public async revokeSessionToken(rawToken: string): Promise<void> {
    const tokenHash = sha256Hex(rawToken);
    const sql = getNeonSql();
    if (sql) {
      await sql`DELETE FROM auth_sessions WHERE token_hash = ${tokenHash}`;
    } else {
      this.memSessions.delete(tokenHash);
    }
  }

  private async revokeAllUserSessions(userId: string): Promise<void> {
    const sql = getNeonSql();
    if (sql) {
      await sql`DELETE FROM auth_sessions WHERE user_id = ${userId}`;
    } else {
      for (const [k, v] of this.memSessions.entries()) {
        if (v.userId === userId) this.memSessions.delete(k);
      }
    }
  }

  private generateAccountCode(role: UserRole): string {
    const num = Math.floor(1000 + crypto.randomInt(8999));
    return role === 'SUPPLIER' ? `RM-VND-2026-${num}` : `RM-BUY-2026-${num}`;
  }

  /* --- Email / Password Auth --- */

  public async signup(params: {
    email: string;
    password: string;
    fullName: string;
    role: UserRole;
    businessName: string;
    locality: string;
    corridor: CorridorId;
    phone?: string;
    vendorOptions?: {
      category?: VendorCategory;
      tagline?: string;
      minOrderInr?: number;
      deliveryEtaMins?: number;
      fssaiNo?: string;
      gstin?: string;
      upiId?: string;
      instantDispatch?: boolean;
      acceptsKhata?: boolean;
      khataDays?: number;
      openHours?: string;
    };
  }): Promise<{ ok: true; token: string; user: AuthUser; vendor?: VendorProfile } | { ok: false; status: number; error: string }> {
    const email = normalizeEmail(params.email);
    if (!email) return { ok: false, status: 400, error: 'Enter a valid email address.' };
    if (typeof params.password !== 'string' || params.password.length < 8 || params.password.length > 128) {
      return { ok: false, status: 400, error: 'Password must be between 8 and 128 characters.' };
    }
    const fullName = params.fullName.trim().slice(0, 80);
    const businessName = params.businessName.trim().slice(0, 100);
    if (fullName.length < 2) return { ok: false, status: 400, error: 'Enter your full name.' };
    if (businessName.length < 2) return { ok: false, status: 400, error: 'Enter your restaurant or vendor business name.' };

    const existing = await this.findUserByEmail(email);
    if (existing) {
      return { ok: false, status: 409, error: 'An account with this email already exists. Please sign in instead.' };
    }

    const role = sanitizeRole(params.role);
    const corridor = role === 'SUPPLIER' && params.corridor === 'main' ? 'supplier' : sanitizeCorridor(params.corridor);
    const locality = (params.locality || 'Vasai East').trim().slice(0, 80) || 'Vasai East';
    const phone = params.phone ? params.phone.trim().slice(0, 24) : undefined;
    const { hash, salt } = await hashPasswordAsync(params.password);
    const userId = `usr_${crypto.randomBytes(9).toString('hex')}`;
    const accountCode = this.generateAccountCode(role);
    const vendorId = role === 'SUPPLIER' ? `vnd-${crypto.randomBytes(4).toString('hex')}` : undefined;
    const nowDate = new Date().toISOString().slice(0, 10);

    const record: InternalUserRecord = {
      id: userId,
      email,
      passwordHash: hash,
      passwordSalt: salt,
      googleSub: null,
      fullName,
      role,
      businessName,
      accountCode,
      locality,
      corridor,
      phone,
      avatarUrl: undefined,
      provider: 'password',
      emailVerified: false,
      vendorId,
      createdAt: nowDate,
    };

    const sql = getNeonSql();
    if (sql) {
      await sql`
        INSERT INTO auth_users (
          id, email, password_hash, password_salt, google_sub, full_name, role,
          business_name, account_code, locality, corridor, phone, avatar_url,
          provider, email_verified, vendor_id
        ) VALUES (
          ${record.id}, ${record.email}, ${record.passwordHash}, ${record.passwordSalt}, ${null},
          ${record.fullName}, ${record.role}, ${record.businessName}, ${record.accountCode},
          ${record.locality}, ${record.corridor}, ${record.phone ?? null}, ${null},
          ${'password'}, ${false}, ${record.vendorId ?? null}
        )
      `;
    } else {
      this.memUsers.set(record.id, record);
    }

    let createdVendor: VendorProfile | undefined;
    if (role === 'SUPPLIER' && vendorId) {
      const vo = params.vendorOptions || {};
      createdVendor = await this.createVendorForUser(record, {
        id: vendorId,
        vendorName: businessName,
        tagline: vo.tagline?.trim() || `Verified wholesale supplier serving ${locality}`,
        category: sanitizeCategory(vo.category),
        corridor: sanitizeCorridor(params.corridor === 'supplier' ? 'main' : params.corridor),
        locality,
        minOrderInr: Math.max(100, Math.min(100000, Number(vo.minOrderInr) || 800)),
        deliveryEtaMins: Math.max(10, Math.min(240, Number(vo.deliveryEtaMins) || 30)),
        fssaiNo: (vo.fssaiNo || '').trim().slice(0, 32),
        gstin: (vo.gstin || '').trim().slice(0, 24),
        phone: phone || '',
        upiId: (vo.upiId || '').trim().slice(0, 80),
        instantDispatch: vo.instantDispatch !== false,
        acceptsKhata: vo.acceptsKhata !== false,
        khataDays: vo.acceptsKhata === false ? 0 : Math.max(0, Math.min(30, Number(vo.khataDays) || 7)),
        openHours: (vo.openHours || '05:00 AM – 10:30 PM').trim().slice(0, 60),
      });
    }

    const token = await this.createSession(record.id);
    return { ok: true, token, user: toPublicUser(record), vendor: createdVendor };
  }

  public async login(params: {
    email: string;
    password: string;
  }): Promise<{ ok: true; token: string; user: AuthUser } | { ok: false; status: number; error: string }> {
    const email = normalizeEmail(params.email);
    if (!email || typeof params.password !== 'string' || !params.password) {
      return { ok: false, status: 400, error: 'Email and password are required.' };
    }
    const existing = await this.findUserByEmail(email);
    if (!existing) {
      return { ok: false, status: 401, error: 'Invalid email or password.' };
    }
    if (!existing.passwordHash || !existing.passwordSalt) {
      return {
        ok: false,
        status: 401,
        error: 'This account uses Google Sign-In. Click "Continue with Google" to sign in.',
      };
    }
    const valid = await verifyPasswordAsync(params.password, existing.passwordHash, existing.passwordSalt);
    if (!valid) {
      return { ok: false, status: 401, error: 'Invalid email or password.' };
    }
    const token = await this.createSession(existing.id);
    return { ok: true, token, user: toPublicUser(existing) };
  }

  public async updateProfile(
    userId: string,
    patch: {
      fullName?: string;
      businessName?: string;
      locality?: string;
      corridor?: CorridorId;
      phone?: string;
      role?: UserRole;
    },
  ): Promise<AuthUser | null> {
    const existing = await this.findUserById(userId);
    if (!existing) return null;

    const fullName = patch.fullName?.trim() ? patch.fullName.trim().slice(0, 80) : existing.fullName;
    const businessName = patch.businessName?.trim() ? patch.businessName.trim().slice(0, 100) : existing.businessName;
    const locality = patch.locality?.trim() ? patch.locality.trim().slice(0, 80) : existing.locality;
    const corridor = patch.corridor ? sanitizeCorridor(patch.corridor) : existing.corridor;
    const phone = patch.phone !== undefined ? patch.phone.trim().slice(0, 24) || undefined : existing.phone;
    const role = patch.role ? sanitizeRole(patch.role) : existing.role;

    let vendorId = existing.vendorId;
    const sql = getNeonSql();
    if (sql) {
      await sql`
        UPDATE auth_users
        SET full_name = ${fullName},
            business_name = ${businessName},
            locality = ${locality},
            corridor = ${corridor},
            phone = ${phone ?? null},
            role = ${role},
            updated_at = NOW()
        WHERE id = ${userId}
      `;
    } else {
      existing.fullName = fullName;
      existing.businessName = businessName;
      existing.locality = locality;
      existing.corridor = corridor;
      existing.phone = phone;
      existing.role = role;
    }

    if (role === 'SUPPLIER' && !vendorId) {
      const v = await this.createVendorForUser(
        { id: existing.id, businessName, locality, phone },
        {
          vendorName: businessName,
          tagline: `Wholesale supplier serving ${locality}`,
          category: 'Fresh Produce',
          corridor: corridor === 'supplier' ? 'main' : corridor,
          locality,
          phone: phone || '',
        },
      );
      vendorId = v.id;
    }

    const updated = await this.findUserById(userId);
    return updated ? toPublicUser({ ...updated, vendorId }) : null;
  }

  public async changePassword(
    userId: string,
    currentPassword: string | undefined,
    newPassword: string,
  ): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
      return { ok: false, status: 400, error: 'New password must be between 8 and 128 characters.' };
    }
    const existing = await this.findUserById(userId);
    if (!existing) return { ok: false, status: 404, error: 'Account not found.' };

    if (existing.passwordHash && existing.passwordSalt) {
      if (!currentPassword) {
        return { ok: false, status: 400, error: 'Enter your current password.' };
      }
      const matches = await verifyPasswordAsync(currentPassword, existing.passwordHash, existing.passwordSalt);
      if (!matches) {
        return { ok: false, status: 401, error: 'Current password is incorrect.' };
      }
    }

    const { hash, salt } = await hashPasswordAsync(newPassword);
    const nextProvider: AuthProvider = existing.googleSub ? 'both' : 'password';
    const sql = getNeonSql();
    if (sql) {
      await sql`
        UPDATE auth_users
        SET password_hash = ${hash}, password_salt = ${salt}, provider = ${nextProvider}, updated_at = NOW()
        WHERE id = ${userId}
      `;
    } else {
      existing.passwordHash = hash;
      existing.passwordSalt = salt;
      existing.provider = nextProvider;
    }
    return { ok: true };
  }

  public async requestPasswordReset(rawEmail: string): Promise<{ ok: true; message: string }> {
    const email = normalizeEmail(rawEmail);
    const genericMsg =
      'If an account matches that email, a reset request has been logged. Add an email provider to deliver reset codes automatically, or sign in with Google.';
    if (!email) return { ok: true, message: genericMsg };

    const existing = await this.findUserByEmail(email);
    if (!existing) return { ok: true, message: genericMsg };

    const code = String(crypto.randomInt(100000, 999999));
    const codeHash = sha256Hex(code);
    const id = `rst_${crypto.randomBytes(8).toString('hex')}`;
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

    const sql = getNeonSql();
    if (sql) {
      await sql`
        INSERT INTO password_reset_tokens (id, user_id, email, code_hash, expires_at, used)
        VALUES (${id}, ${existing.id}, ${email}, ${codeHash}, ${expiresAt.toISOString()}, ${false})
      `;
    } else {
      this.memResets.set(id, { userId: existing.id, email, codeHash, expiresAt: expiresAt.getTime(), used: false });
    }
    return { ok: true, message: genericMsg };
  }

  public async confirmPasswordReset(params: {
    email: string;
    code: string;
    newPassword: string;
  }): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const email = normalizeEmail(params.email);
    const code = String(params.code || '').trim();
    if (!email || !/^\d{6}$/.test(code)) {
      return { ok: false, status: 400, error: 'Enter a valid email and 6-digit reset code.' };
    }
    if (typeof params.newPassword !== 'string' || params.newPassword.length < 8 || params.newPassword.length > 128) {
      return { ok: false, status: 400, error: 'New password must be between 8 and 128 characters.' };
    }
    const codeHash = sha256Hex(code);
    const sql = getNeonSql();
    let userId: string | null = null;
    if (sql) {
      const rows = await sql`
        SELECT id, user_id FROM password_reset_tokens
        WHERE email = ${email} AND code_hash = ${codeHash} AND used = FALSE AND expires_at > NOW()
        ORDER BY created_at DESC
        LIMIT 1
      `;
      if (rows.length === 0) {
        return { ok: false, status: 400, error: 'Reset code is invalid or expired.' };
      }
      const tokenId = String((rows[0] as Record<string, unknown>).id);
      userId = String((rows[0] as Record<string, unknown>).user_id);
      await sql`UPDATE password_reset_tokens SET used = TRUE WHERE id = ${tokenId}`;
    } else {
      for (const rec of this.memResets.values()) {
        if (rec.email === email && rec.codeHash === codeHash && !rec.used && rec.expiresAt > Date.now()) {
          rec.used = true;
          userId = rec.userId;
          break;
        }
      }
      if (!userId) return { ok: false, status: 400, error: 'Reset code is invalid or expired.' };
    }

    const { hash, salt } = await hashPasswordAsync(params.newPassword);
    if (sql) {
      await sql`
        UPDATE auth_users
        SET password_hash = ${hash}, password_salt = ${salt}, updated_at = NOW()
        WHERE id = ${userId}
      `;
    } else {
      const u = this.memUsers.get(userId);
      if (u) {
        u.passwordHash = hash;
        u.passwordSalt = salt;
      }
    }
    await this.revokeAllUserSessions(userId);
    return { ok: true };
  }

  /* --- Real Client-Side Google Sign-In Verification (Firebase Auth + Google UserInfo → Neon) --- */

  private getFirebaseProjectConfig(): { apiKey: string; projectId: string; oAuthClientId?: string } | null {
    try {
      const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
      if (!fs.existsSync(cfgPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as {
        apiKey?: string;
        projectId?: string;
        authDomain?: string;
        oAuthClientId?: string;
      };
      if (!parsed.apiKey || !parsed.projectId || !parsed.authDomain) return null;
      return {
        apiKey: String(parsed.apiKey).trim(),
        projectId: String(parsed.projectId).trim(),
        oAuthClientId: typeof parsed.oAuthClientId === 'string' ? parsed.oAuthClientId.trim() : undefined,
      };
    } catch {
      return null;
    }
  }

  public getActiveGoogleCallbackUrl(): string {
    const appUrl = process.env.APP_URL?.trim();
    if (appUrl && appUrl !== 'MY_APP_URL') {
      try {
        const parsed = new URL(appUrl);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          return `${parsed.origin}/api/auth/google/callback`;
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
      return `https://${vercelHost}/api/auth/google/callback`;
    }
    return DEFAULT_DEV_CALLBACK;
  }

  public getGoogleOAuthStatus(): GoogleOAuthStatus {
    const fb = this.getFirebaseProjectConfig();
    return {
      configured: fb !== null,
      activeCallbackUrl: this.getActiveGoogleCallbackUrl(),
      devCallbackUrl: DEFAULT_DEV_CALLBACK,
      sharedCallbackUrl: DEFAULT_SHARED_CALLBACK,
    };
  }

  /**
   * Verifies a client-obtained Google OAuth access token and/or project-bound Firebase ID token
   * directly against Google's allowlisted verification endpoints, then creates or links the
   * user record in Neon PostgreSQL and issues a SHA-256 hashed RestroMart session token.
   */
  public async authenticateWithGoogleToken(params: {
    accessToken?: string;
    idToken?: string;
    role?: UserRole;
    businessName?: string;
    locality?: string;
    corridor?: CorridorId;
    phone?: string;
    vendorOptions?: {
      category?: string;
      tagline?: string;
      minOrderInr?: number;
      deliveryEtaMins?: number;
      fssai?: string;
      gstin?: string;
      upiId?: string;
      instantDispatch?: boolean;
      khataEnabled?: boolean;
    };
  }): Promise<
    | { ok: true; token: string; user: AuthUser; isNewUser: boolean }
    | { ok: false; status: number; error: string }
  > {
    const fbCfg = this.getFirebaseProjectConfig();
    if (!fbCfg) {
      return { ok: false, status: 503, error: 'Google sign-in is not configured on this server.' };
    }

    const accessToken = (params.accessToken || '').trim();
    const idToken = (params.idToken || '').trim();
    if (!idToken) {
      return { ok: false, status: 401, error: 'Missing verified Google identity token.' };
    }

    // 1. Bind authentication strictly to THIS app's Firebase project via Google Identity Toolkit
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(fbCfg.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!lookupRes.ok) {
      return { ok: false, status: 401, error: 'Google sign-in token could not be verified. Please retry.' };
    }
    const lookupJson = (await lookupRes.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
        photoUrl?: string;
        providerUserInfo?: Array<{
          providerId?: string;
          rawId?: string;
          email?: string;
          displayName?: string;
          photoUrl?: string;
        }>;
      }>;
    };
    const fbUser = lookupJson.users?.[0];
    const googleProviderEntry = fbUser?.providerUserInfo?.find((p) => p.providerId === 'google.com');
    if (!fbUser || !googleProviderEntry) {
      return { ok: false, status: 401, error: 'Token was not issued by Google sign-in.' };
    }

    let verifiedEmail = normalizeEmail(googleProviderEntry.email || fbUser.email);
    let verifiedSub =
      typeof googleProviderEntry.rawId === 'string' && googleProviderEntry.rawId.trim()
        ? googleProviderEntry.rawId.trim()
        : fbUser.localId?.trim() || null;
    let emailVerified = Boolean(fbUser.emailVerified);
    let verifiedName = (googleProviderEntry.displayName || fbUser.displayName || '').trim();
    let verifiedPicture = googleProviderEntry.photoUrl || fbUser.photoUrl;

    // 2. When the Google People OAuth access token is passed in Authorization: Bearer,
    //    cross-check fresh profile claims from Google's OpenID Connect userinfo endpoint.
    if (accessToken) {
      try {
        const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (infoRes.ok) {
          const profile = (await infoRes.json()) as {
            sub?: string;
            email?: string;
            email_verified?: boolean;
            name?: string;
            picture?: string;
          };
          const profileEmail = normalizeEmail(profile.email);
          if (profileEmail && verifiedEmail && profileEmail !== verifiedEmail) {
            return { ok: false, status: 401, error: 'Google token mismatch detected. Please sign in again.' };
          }
          if (profileEmail) verifiedEmail = profileEmail;
          if (typeof profile.sub === 'string' && profile.sub.trim()) verifiedSub = profile.sub.trim();
          if (profile.email_verified === true) emailVerified = true;
          if (typeof profile.name === 'string' && profile.name.trim()) verifiedName = profile.name.trim();
          if (typeof profile.picture === 'string' && profile.picture.trim()) verifiedPicture = profile.picture.trim();
        }
      } catch {
        // Proceed using already project-verified Firebase Google identity claims
      }
    }

    if (!verifiedEmail || !verifiedSub) {
      return { ok: false, status: 400, error: 'Google account did not provide an email address.' };
    }

    const safeAvatar = sanitizeSafeAvatarUrl(verifiedPicture);
    const fullName = (verifiedName || verifiedEmail.split('@')[0] || 'RestroMart Member').trim().slice(0, 80);

    let userRec = await this.findUserByGoogleSub(verifiedSub);
    let isNewUser = false;
    const sql = getNeonSql();

    if (!userRec) {
      const byEmail = await this.findUserByEmail(verifiedEmail);
      if (byEmail) {
        if (!emailVerified) {
          return {
            ok: false,
            status: 403,
            error: 'Google email must be verified before linking to an existing account.',
          };
        }
        const nextProvider: AuthProvider = byEmail.passwordHash ? 'both' : 'google';
        if (sql) {
          await sql`
            UPDATE auth_users
            SET google_sub = ${verifiedSub},
                avatar_url = COALESCE(${safeAvatar ?? null}, avatar_url),
                email_verified = TRUE,
                provider = ${nextProvider},
                updated_at = NOW()
            WHERE id = ${byEmail.id}
          `;
        } else {
          byEmail.googleSub = verifiedSub;
          byEmail.avatarUrl = safeAvatar || byEmail.avatarUrl;
          byEmail.emailVerified = true;
          byEmail.provider = nextProvider;
        }
        userRec = (await this.findUserById(byEmail.id)) || byEmail;
      } else {
        isNewUser = true;
        const role = sanitizeRole(params.role);
        const corridor: CorridorId = params.corridor
          ? sanitizeCorridor(params.corridor)
          : role === 'SUPPLIER'
          ? 'supplier'
          : 'main';
        const locality = (params.locality || 'Vasai East').trim().slice(0, 80) || 'Vasai East';
        const phone = params.phone?.trim().slice(0, 24) || undefined;
        const userId = `usr_${crypto.randomBytes(9).toString('hex')}`;
        const accountCode = this.generateAccountCode(role);
        const customBiz = params.businessName?.trim().slice(0, 100);
        const businessName =
          customBiz && customBiz.length >= 2
            ? customBiz
            : role === 'SUPPLIER'
            ? `${fullName} Wholesale`
            : `${fullName}'s Kitchen`;
        const vendorId = role === 'SUPPLIER' ? `vnd-${crypto.randomBytes(4).toString('hex')}` : undefined;

        const created: InternalUserRecord = {
          id: userId,
          email: verifiedEmail,
          passwordHash: null,
          passwordSalt: null,
          googleSub: verifiedSub,
          fullName,
          role,
          businessName,
          accountCode,
          locality,
          corridor,
          phone,
          avatarUrl: safeAvatar,
          provider: 'google',
          emailVerified,
          vendorId,
          createdAt: new Date().toISOString().slice(0, 10),
        };
        if (sql) {
          await sql`
            INSERT INTO auth_users (
              id, email, password_hash, password_salt, google_sub, full_name, role,
              business_name, account_code, locality, corridor, phone, avatar_url,
              provider, email_verified, vendor_id
            ) VALUES (
              ${created.id}, ${created.email}, ${null}, ${null}, ${created.googleSub},
              ${created.fullName}, ${created.role}, ${created.businessName}, ${created.accountCode},
              ${created.locality}, ${created.corridor}, ${created.phone ?? null}, ${created.avatarUrl ?? null},
              ${'google'}, ${created.emailVerified}, ${created.vendorId ?? null}
            )
          `;
        } else {
          this.memUsers.set(created.id, created);
        }
        if (role === 'SUPPLIER' && vendorId) {
          const vo = params.vendorOptions;
          await this.createVendorForUser(
            { id: created.id, businessName: created.businessName, locality: created.locality, phone: created.phone },
            {
              id: vendorId,
              vendorName: businessName,
              tagline: vo?.tagline?.trim() || 'Verified wholesale partner onboarded with Google',
              category: vo?.category ? sanitizeCategory(vo.category) : 'Fresh Produce',
              corridor: corridor === 'supplier' ? 'main' : corridor,
              locality,
              phone: phone || '',
              minOrderInr: Math.max(100, Math.min(100000, Number(vo?.minOrderInr) || 800)),
              deliveryEtaMins: Math.max(10, Math.min(240, Number(vo?.deliveryEtaMins) || 30)),
              fssaiNo: vo?.fssai?.trim().slice(0, 32) || '',
              gstin: vo?.gstin?.trim().slice(0, 24) || '',
              upiId: vo?.upiId?.trim().slice(0, 80) || '',
              instantDispatch: vo?.instantDispatch !== false,
              acceptsKhata: vo?.khataEnabled !== false,
              khataDays: vo?.khataEnabled === false ? 0 : 7,
            },
          );
        }
        userRec = created;
      }
    }

    const token = await this.createSession(userRec.id);
    return {
      ok: true,
      token,
      user: toPublicUser(userRec),
      isNewUser,
    };
  }

  /* --- Vendors Directory & Owner Portal (Neon PostgreSQL Backed) --- */

  public async getFavoriteVendorIds(userId: string): Promise<string[]> {
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`SELECT vendor_id FROM user_favorite_vendors WHERE user_id = ${userId}`;
      return rows.map((r) => String((r as Record<string, unknown>).vendor_id));
    }
    return Array.from(this.memFavorites.get(userId) || []);
  }

  public async toggleFavoriteVendor(
    userId: string,
    vendorId: string,
  ): Promise<{ ok: true; isFavorite: boolean; favoriteVendorIds: string[] } | { ok: false; error: string }> {
    const existing = await this.getVendorById(vendorId);
    if (!existing) return { ok: false, error: 'Vendor not found.' };

    const sql = getNeonSql();
    if (sql) {
      const found = await sql`
        SELECT 1 FROM user_favorite_vendors WHERE user_id = ${userId} AND vendor_id = ${vendorId} LIMIT 1
      `;
      if (found.length > 0) {
        await sql`DELETE FROM user_favorite_vendors WHERE user_id = ${userId} AND vendor_id = ${vendorId}`;
        return { ok: true, isFavorite: false, favoriteVendorIds: await this.getFavoriteVendorIds(userId) };
      }
      await sql`
        INSERT INTO user_favorite_vendors (user_id, vendor_id) VALUES (${userId}, ${vendorId})
        ON CONFLICT DO NOTHING
      `;
      return { ok: true, isFavorite: true, favoriteVendorIds: await this.getFavoriteVendorIds(userId) };
    }

    const set = this.memFavorites.get(userId) || new Set<string>();
    let isFavorite = false;
    if (set.has(vendorId)) {
      set.delete(vendorId);
    } else {
      set.add(vendorId);
      isFavorite = true;
    }
    this.memFavorites.set(userId, set);
    return { ok: true, isFavorite, favoriteVendorIds: Array.from(set) };
  }

  public async getVendorById(vendorId: string): Promise<VendorProfile | null> {
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`SELECT * FROM vendors WHERE id = ${vendorId} LIMIT 1`;
      return rows.length > 0 ? this.mapVendorRow(rows[0] as Record<string, unknown>) : null;
    }
    return this.memVendors.get(vendorId) || null;
  }

  public async getVendorByOwner(userId: string): Promise<VendorProfile | null> {
    const sql = getNeonSql();
    if (sql) {
      const rows = await sql`SELECT * FROM vendors WHERE owner_user_id = ${userId} LIMIT 1`;
      return rows.length > 0 ? this.mapVendorRow(rows[0] as Record<string, unknown>) : null;
    }
    for (const v of this.memVendors.values()) {
      if (v.ownerUserId === userId) return v;
    }
    return null;
  }

  public async listVendors(params: {
    search?: string;
    category?: string;
    corridor?: string;
    instantOnly?: boolean;
    khataOnly?: boolean;
    onlineOnly?: boolean;
    favoritesOnly?: boolean;
    sort?: 'rating' | 'distance' | 'eta' | 'min_order';
    userId?: string;
  }): Promise<VendorProfile[]> {
    const favIds = params.userId ? new Set(await this.getFavoriteVendorIds(params.userId)) : new Set<string>();
    const sql = getNeonSql();
    let list: VendorProfile[];
    if (sql) {
      const rows = await sql`SELECT * FROM vendors ORDER BY rating DESC, review_count DESC`;
      list = rows.map((r) => this.mapVendorRow(r as Record<string, unknown>, favIds));
    } else {
      list = Array.from(this.memVendors.values()).map((v) => ({
        ...v,
        isFavorite: favIds.has(v.id),
      }));
    }

    if (params.category && params.category !== 'all') {
      list = list.filter((v) => v.category === params.category);
    }
    if (params.corridor && params.corridor !== 'all') {
      list = list.filter((v) => v.corridor === params.corridor);
    }
    if (params.instantOnly) list = list.filter((v) => v.instantDispatch);
    if (params.khataOnly) list = list.filter((v) => v.acceptsKhata);
    if (params.onlineOnly) list = list.filter((v) => v.isOnline);
    if (params.favoritesOnly) list = list.filter((v) => Boolean(v.isFavorite));

    const q = (params.search || '').trim().toLowerCase();
    if (q) {
      list = list.filter((v) => {
        const catalogStr = v.catalog.map((c) => `${c.item} ${c.grade} ${c.sku}`).join(' ');
        const hay = `${v.vendorName} ${v.tagline} ${v.category} ${v.locality} ${v.fssaiNo} ${catalogStr}`.toLowerCase();
        return hay.includes(q);
      });
    }

    switch (params.sort) {
      case 'distance':
        list.sort((a, b) => a.distanceKm - b.distanceKm);
        break;
      case 'eta':
        list.sort((a, b) => a.deliveryEtaMins - b.deliveryEtaMins);
        break;
      case 'min_order':
        list.sort((a, b) => a.minOrderInr - b.minOrderInr);
        break;
      default:
        list.sort((a, b) => b.rating - a.rating || b.reviewCount - a.reviewCount);
    }
    return list;
  }

  public async createVendorForUser(
    user: { id: string; businessName: string; locality: string; phone?: string },
    input: {
      id?: string;
      vendorName?: string;
      tagline?: string;
      category?: VendorCategory;
      corridor?: CorridorId;
      locality?: string;
      minOrderInr?: number;
      deliveryEtaMins?: number;
      fssaiNo?: string;
      gstin?: string;
      phone?: string;
      upiId?: string;
      instantDispatch?: boolean;
      acceptsKhata?: boolean;
      khataDays?: number;
      openHours?: string;
    },
  ): Promise<VendorProfile> {
    const existing = await this.getVendorByOwner(user.id);
    if (existing) return existing;

    const id = input.id || `vnd-${crypto.randomBytes(4).toString('hex')}`;
    const profile: VendorProfile = {
      id,
      ownerUserId: user.id,
      vendorName: (input.vendorName || user.businessName).trim().slice(0, 100),
      tagline: (input.tagline || `Wholesale kitchen supplier in ${input.locality || user.locality}`).trim().slice(0, 180),
      category: sanitizeCategory(input.category),
      corridor: sanitizeCorridor(input.corridor === 'supplier' ? 'main' : input.corridor),
      locality: (input.locality || user.locality || 'Vasai East').trim().slice(0, 80),
      distanceKm: 1.8,
      deliveryEtaMins: Math.max(10, Math.min(240, Number(input.deliveryEtaMins) || 30)),
      minOrderInr: Math.max(100, Math.min(100000, Number(input.minOrderInr) || 800)),
      rating: 4.8,
      reviewCount: 1,
      verified: true,
      instantDispatch: input.instantDispatch !== false,
      acceptsKhata: input.acceptsKhata !== false,
      khataDays: input.acceptsKhata === false ? 0 : Math.max(0, Math.min(30, Number(input.khataDays) || 7)),
      isOnline: true,
      fssaiNo: (input.fssaiNo || '').trim().slice(0, 32),
      gstin: (input.gstin || '').trim().slice(0, 24),
      phone: (input.phone || user.phone || '').trim().slice(0, 24),
      upiId: (input.upiId || '').trim().slice(0, 80),
      openHours: (input.openHours || '05:00 AM – 10:30 PM').trim().slice(0, 60),
      responseSlaMins: 6,
      catalog: [],
      createdAt: new Date().toISOString().slice(0, 10),
    };

    const sql = getNeonSql();
    if (sql) {
      await sql`
        INSERT INTO vendors (
          id, owner_user_id, vendor_name, tagline, category, corridor, locality,
          distance_km, delivery_eta_mins, min_order_inr, rating, review_count,
          verified, instant_dispatch, accepts_khata, khata_days, is_online,
          fssai_no, gstin, phone, upi_id, open_hours, response_sla_mins, catalog
        ) VALUES (
          ${profile.id}, ${user.id}, ${profile.vendorName}, ${profile.tagline}, ${profile.category},
          ${profile.corridor}, ${profile.locality}, ${profile.distanceKm}, ${profile.deliveryEtaMins},
          ${profile.minOrderInr}, ${profile.rating}, ${profile.reviewCount}, ${profile.verified},
          ${profile.instantDispatch}, ${profile.acceptsKhata}, ${profile.khataDays}, ${profile.isOnline},
          ${profile.fssaiNo}, ${profile.gstin}, ${profile.phone}, ${profile.upiId}, ${profile.openHours},
          ${profile.responseSlaMins}, ${JSON.stringify(profile.catalog)}::jsonb
        )
      `;
      await sql`UPDATE auth_users SET vendor_id = ${profile.id}, role = 'SUPPLIER', updated_at = NOW() WHERE id = ${user.id}`;
    } else {
      this.memVendors.set(profile.id, profile);
      const u = this.memUsers.get(user.id);
      if (u) {
        u.vendorId = profile.id;
        u.role = 'SUPPLIER';
      }
    }
    return profile;
  }

  public async updateVendorOwned(
    vendorId: string,
    ownerUserId: string,
    patch: {
      vendorName?: string;
      tagline?: string;
      category?: VendorCategory;
      locality?: string;
      minOrderInr?: number;
      deliveryEtaMins?: number;
      instantDispatch?: boolean;
      acceptsKhata?: boolean;
      khataDays?: number;
      isOnline?: boolean;
      fssaiNo?: string;
      gstin?: string;
      phone?: string;
      upiId?: string;
      openHours?: string;
    },
  ): Promise<{ ok: true; vendor: VendorProfile } | { ok: false; status: number; error: string }> {
    const existing = await this.getVendorById(vendorId);
    if (!existing) return { ok: false, status: 404, error: 'Vendor not found.' };
    if (!existing.ownerUserId || existing.ownerUserId !== ownerUserId) {
      return { ok: false, status: 403, error: 'Forbidden: you can only modify your own vendor storefront.' };
    }

    const updated: VendorProfile = {
      ...existing,
      vendorName: patch.vendorName?.trim() ? patch.vendorName.trim().slice(0, 100) : existing.vendorName,
      tagline: patch.tagline !== undefined ? patch.tagline.trim().slice(0, 180) : existing.tagline,
      category: patch.category ? sanitizeCategory(patch.category) : existing.category,
      locality: patch.locality?.trim() ? patch.locality.trim().slice(0, 80) : existing.locality,
      minOrderInr:
        patch.minOrderInr !== undefined && Number.isFinite(Number(patch.minOrderInr))
          ? Math.max(100, Math.min(100000, Math.round(Number(patch.minOrderInr))))
          : existing.minOrderInr,
      deliveryEtaMins:
        patch.deliveryEtaMins !== undefined && Number.isFinite(Number(patch.deliveryEtaMins))
          ? Math.max(10, Math.min(240, Math.round(Number(patch.deliveryEtaMins))))
          : existing.deliveryEtaMins,
      instantDispatch: patch.instantDispatch !== undefined ? Boolean(patch.instantDispatch) : existing.instantDispatch,
      acceptsKhata: patch.acceptsKhata !== undefined ? Boolean(patch.acceptsKhata) : existing.acceptsKhata,
      khataDays:
        patch.khataDays !== undefined && Number.isFinite(Number(patch.khataDays))
          ? Math.max(0, Math.min(30, Math.round(Number(patch.khataDays))))
          : existing.khataDays,
      isOnline: patch.isOnline !== undefined ? Boolean(patch.isOnline) : existing.isOnline,
      fssaiNo: patch.fssaiNo !== undefined ? patch.fssaiNo.trim().slice(0, 32) : existing.fssaiNo,
      gstin: patch.gstin !== undefined ? patch.gstin.trim().slice(0, 24) : existing.gstin,
      phone: patch.phone !== undefined ? patch.phone.trim().slice(0, 24) : existing.phone,
      upiId: patch.upiId !== undefined ? patch.upiId.trim().slice(0, 80) : existing.upiId,
      openHours: patch.openHours !== undefined ? patch.openHours.trim().slice(0, 60) : existing.openHours,
    };

    const sql = getNeonSql();
    if (sql) {
      await sql`
        UPDATE vendors
        SET vendor_name = ${updated.vendorName},
            tagline = ${updated.tagline},
            category = ${updated.category},
            locality = ${updated.locality},
            min_order_inr = ${updated.minOrderInr},
            delivery_eta_mins = ${updated.deliveryEtaMins},
            instant_dispatch = ${updated.instantDispatch},
            accepts_khata = ${updated.acceptsKhata},
            khata_days = ${updated.khataDays},
            is_online = ${updated.isOnline},
            fssai_no = ${updated.fssaiNo},
            gstin = ${updated.gstin},
            phone = ${updated.phone},
            upi_id = ${updated.upiId},
            open_hours = ${updated.openHours},
            updated_at = NOW()
        WHERE id = ${vendorId} AND owner_user_id = ${ownerUserId}
      `;
    } else {
      this.memVendors.set(vendorId, updated);
    }
    return { ok: true, vendor: updated };
  }

  public async upsertVendorCatalogItem(
    vendorId: string,
    ownerUserId: string,
    itemInput: {
      sku?: string;
      item: string;
      grade?: string;
      pricePerUnit: number;
      unit: string;
      minOrderQty?: number;
      inStock?: boolean;
    },
  ): Promise<{ ok: true; vendor: VendorProfile } | { ok: false; status: number; error: string }> {
    const existing = await this.getVendorById(vendorId);
    if (!existing) return { ok: false, status: 404, error: 'Vendor not found.' };
    if (!existing.ownerUserId || existing.ownerUserId !== ownerUserId) {
      return { ok: false, status: 403, error: 'Forbidden: you can only edit your own catalog.' };
    }
    const cleanItem = String(itemInput.item || '').trim().slice(0, 80);
    const price = Number(itemInput.pricePerUnit);
    if (!cleanItem || !Number.isFinite(price) || price <= 0) {
      return { ok: false, status: 400, error: 'Valid item name and positive price are required.' };
    }
    const sku =
      itemInput.sku?.trim().slice(0, 32) ||
      `SKU-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const entry: VendorCatalogItem = {
      sku,
      item: cleanItem,
      grade: (itemInput.grade || 'Grade A Wholesale').trim().slice(0, 50),
      pricePerUnit: Math.round(price * 100) / 100,
      unit: (itemInput.unit || 'kg').trim().slice(0, 16),
      minOrderQty: Math.max(1, Math.round(Number(itemInput.minOrderQty) || 5)),
      inStock: itemInput.inStock !== false,
      updatedAt: `Today, ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}`,
    };
    const nextCatalog = [entry, ...existing.catalog.filter((c) => c.sku !== sku)].slice(0, 40);
    const sql = getNeonSql();
    if (sql) {
      await sql`
        UPDATE vendors SET catalog = ${JSON.stringify(nextCatalog)}::jsonb, updated_at = NOW()
        WHERE id = ${vendorId} AND owner_user_id = ${ownerUserId}
      `;
    } else {
      existing.catalog = nextCatalog;
      this.memVendors.set(vendorId, existing);
    }
    return { ok: true, vendor: { ...existing, catalog: nextCatalog } };
  }

  public async removeVendorCatalogItem(
    vendorId: string,
    ownerUserId: string,
    sku: string,
  ): Promise<{ ok: true; vendor: VendorProfile } | { ok: false; status: number; error: string }> {
    const existing = await this.getVendorById(vendorId);
    if (!existing) return { ok: false, status: 404, error: 'Vendor not found.' };
    if (!existing.ownerUserId || existing.ownerUserId !== ownerUserId) {
      return { ok: false, status: 403, error: 'Forbidden: you can only edit your own catalog.' };
    }
    const nextCatalog = existing.catalog.filter((c) => c.sku !== sku);
    const sql = getNeonSql();
    if (sql) {
      await sql`
        UPDATE vendors SET catalog = ${JSON.stringify(nextCatalog)}::jsonb, updated_at = NOW()
        WHERE id = ${vendorId} AND owner_user_id = ${ownerUserId}
      `;
    } else {
      existing.catalog = nextCatalog;
      this.memVendors.set(vendorId, existing);
    }
    return { ok: true, vendor: { ...existing, catalog: nextCatalog } };
  }
}

export const authAndVendors = new AuthAndVendorService();
