import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from '../server.ts';

/**
 * Vercel Serverless Function entrypoint for all /api/* and /pay/* routes.
 * Reuses the initialized Express app and Neon PostgreSQL connection across warm invocations.
 *
 * Note: Persistent bidirectional WebSockets (/api/live) are not supported on standard
 * Vercel Serverless Functions; host server.ts on Cloud Run / Railway / Render and set
 * VITE_LIVE_WS_URL to enable live microphone streaming alongside a Vercel frontend.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await createApiApp();
  app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
