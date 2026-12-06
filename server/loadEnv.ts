import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads local environment variables for standalone runs (e.g. Antigravity, local dev, `vercel env pull`).
 * Precedence: existing process.env (Vercel / Cloud Run / shell) > .env.local > .env.
 * Never overrides variables already set in process.env.
 */
const root = process.cwd();
const envLocalPath = path.join(root, '.env.local');
const envPath = path.join(root, '.env');

if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: false });
}
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath, override: false });
}
