# Running in Antigravity & Deploying to Vercel

## 1. Export the Project
From the top toolbar in AI Studio, either **Download ZIP** or **Save to GitHub**, then open the folder (or clone the repo) inside **Antigravity**.

> **Security note:** API keys and database passwords are **never** hardcoded in source files or committed to Git. `.env*` files are already ignored in `.gitignore`.

## 2. Run Locally in Antigravity (Full Stack + Live Voice + Neon DB)
1. Copy `.env.example` to `.env.local`:
   ```bash
   cp .env.example .env.local
   ```
2. Open `.env.local` and paste:
   - `GEMINI_API_KEY` — your separate Gemini API key from [Google AI Studio API Keys](https://aistudio.google.com/apikey)
   - `DATABASE_URL` — your Neon PostgreSQL connection string (`postgresql://...?sslmode=require`)
   - *(Optional)* `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` for live Razorpay SDK checkout
   - *(Optional)* `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM_NUMBER` for real carrier SMS OTPs
3. Install dependencies and start the app (frontend + Express backend + WebSockets on port `3000`):
   ```bash
   npm install
   npm run dev
   ```
4. Verify your database & Gemini key are connected by visiting:
   `http://localhost:3000/api/health`
   Look for `"geminiConfigured": true` and `"databaseConnected": true`.

## 3. Deploy to Vercel
This repository includes `vercel.json` and `api/index.ts`, which wire the React frontend (`dist/`) and the full Express backend (`/api/*` + `/pay/*`) together with Neon PostgreSQL.

1. Push your repo to GitHub and import it in [Vercel](https://vercel.com/new) (or run `vercel` from Antigravity's terminal).
2. In **Vercel Project → Settings → Environment Variables**, add:
   - `GEMINI_API_KEY` (your separate Gemini API key)
   - `DATABASE_URL` (your Neon PostgreSQL URL — or link Neon via Vercel Storage, which sets `DATABASE_URL` / `POSTGRES_URL` automatically)
   - Optional: `APP_URL`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`
3. Deploy (or redeploy after adding env vars).
4. Check `https://your-app.vercel.app/api/health` to confirm `"databaseConnected": true` and `"geminiConfigured": true`.

## 4. Enable Google Sign-In on Your Vercel Domain
`firebase-applet-config.json` is already included in the project (it contains public Firebase client config only). After deploying:
1. Open [Firebase Console](https://console.firebase.google.com/) → select project `gen-lang-client-0236469996`.
2. Go to **Authentication → Settings → Authorized domains**.
3. Click **Add domain** and add your Vercel hostname (e.g. `your-app.vercel.app`) and `localhost` for Antigravity.

## 5. Real-Time Microphone Voice (`/api/live` WebSocket) Note
- **Works directly on Vercel:** AI text chat, Gemini TTS audio replies, Neon PostgreSQL persistence, tickets, SOS polls, auth + Google Sign-In, vendors directory, Razorpay demo/live checkout, SMS OTP, MCP tools, and the evaluation suite.
- **Needs a WebSocket host:** Standard Vercel Serverless Functions do not keep persistent incoming WebSocket connections open (`/api/live` bidirectional mic streaming). To keep real-time live voice working in production, either:
  - **Option A (Vercel + separate live WS host):** Deploy `server.ts` (`npm run build && npm start`) to Cloud Run, Railway, Render, or Fly.io with the same `GEMINI_API_KEY` and `DATABASE_URL`, then set `VITE_LIVE_WS_URL=wss://your-node-host/api/live` in Vercel Environment Variables and redeploy.
  - **Option B (Single server):** Deploy the whole app directly to Cloud Run, Railway, Render, or Fly.io so both HTTP and WebSockets run on the same URL.
