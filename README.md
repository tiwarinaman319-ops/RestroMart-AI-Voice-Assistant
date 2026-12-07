# RestroMart AI — Multilingual Voice & Procurement Assistant

**Live Deployment:** [https://restromart-ai-voice-assistant.vercel.app/](https://restromart-ai-voice-assistant.vercel.app/)

RestroMart AI is a full-stack, mobile-responsive B2B restaurant procurement platform powered by **Gemini Live API** (`gemini-4-live`), **Gemini TTS** (`gemini-3.8-flash-lite-tts`), **Neon PostgreSQL**, and **Vercel Serverless Functions**. It enables restaurant buyers and wholesale vendors to manage deliveries, run live SOS vendor bidding polls, track mandi rates, and settle 7-day Udhaar Khata invoices via a structured dashboard or a real-time multilingual voice and chat assistant.

---

## Key Features

- **Authentication-Gated Workspace**
  - Sign-up, sign-in, password reset, and Google Sign-In (Firebase Auth) with Neon PostgreSQL session & account persistence.
  - Supports **Restaurant Buyer** (`BUYER`) and **Wholesale Vendor** (`SUPPLIER`) roles.
- **Procurement Hub Dashboard (Default Landing View)**
  - **Deliveries & SOS**: Scheduled delivery slot bookings (book, reschedule, cancel with PIN verification) and live SOS vendor bidding polls.
  - **Vendors & Mandi Rates**: Verified wholesale vendor directory and live mandi rate comparisons.
  - **Khata & Pay**: 7-day Udhaar Khata ledger, Razorpay checkout integration, and 6-digit OTP payment authorization.
  - **KB & MCP / Test Suite**: Built-in procurement knowledge base, MCP tool server, and 10-scenario evaluation suite.
- **Real-Time Multilingual Voice Assistant**
  - Bidirectional 16 kHz PCM microphone streaming and 24 kHz PCM voice playback with local RMS VAD barge-in interruption and live input/output transcription.
  - **Dual Transport Architecture**:
    - **Local / Node server**: Uses `/api/live` bidirectional WebSocket in `server.ts`.
    - **Serverless (Vercel)**: Automatically mints a single-use Gemini ephemeral token via `POST /api/live-token`, connects directly from the browser to Gemini Live (`src/lib/directLiveClient.ts`), and executes procurement tools on the server via `POST /api/live-tool`.
- **Serverless-Safe Payment OTP & SMS**
  - Payment OTP challenges are persisted in Neon PostgreSQL (`payment_otp_challenges`) with rate limiting, attempt tracking, and 5-minute expiry.
  - Sends live carrier SMS via **Twilio** when `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` are configured, or falls back to an in-app **DEMO SMS** notification addressed to the user's provided phone number.
- **Responsive Desktop & Mobile UI**
  - Clean top header with a unified toggleable sidebar (`TopHeader.tsx`) housing workspace switching, corridor selection, History, Debugger, Voice settings, Vars, Mock tools, Architect guardrails, and Account controls.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Motion
- **AI & Voice**: `@google/genai` (`gemini-4-live`, `gemini-3.8-flash-lite-tts`), Web Audio API (`MicPcmCapture16k`, `PcmPlayer24k`)
- **Backend**: Express, Node.js, WebSockets (`ws`), Vercel Serverless Functions (`api/index.ts`)
- **Database & Auth**: Neon PostgreSQL (`@neondatabase/serverless`), Firebase Authentication (Google Sign-In)
- **Payments & Messaging**: Razorpay, Twilio SMS API

---

## Project Structure

```text
├── api/
│   ├── index.ts                 # Vercel Serverless Function entrypoint for /api/* and /pay/*
│   └── [...path].ts             # Catch-all Vercel API route
├── server/
│   ├── authAndVendors.ts        # User auth, sessions, and wholesale vendor directory
│   ├── evalSuite.ts             # 10-case procurement evaluation suite
│   ├── geminiTools.ts           # Gemini function declarations & tool execution
│   ├── knowledgeBase.ts         # Procurement knowledge base
│   ├── mcpServer.ts             # MCP tool router
│   ├── neonDb.ts                # Neon PostgreSQL connection & state hydration
│   ├── observability.ts         # Turn, latency, TTS, and barge-in metrics
│   ├── payments.ts              # Razorpay orders, Neon-persisted OTP challenges & Twilio SMS
│   ├── procurementData.ts       # Bookings, SOS polls, mandi rates, Khata ledger
│   └── schema.sql               # PostgreSQL schema
├── src/
│   ├── components/
│   │   ├── ActionCards.tsx      # Interactive inline cards (bookings, SOS, Khata, OTP)
│   │   ├── AuthModal.tsx        # Sign in, Sign up, Password reset, Account management
│   │   ├── ConversationPanel.tsx# Chat & live transcript feed + composer
│   │   ├── DemoSmsBanner.tsx    # In-app Demo SMS OTP preview banner
│   │   ├── ProcurementHub.tsx   # Main dashboard (Deliveries, Vendors, Mandi, Khata, Tests)
│   │   ├── RazorpayCheckoutModal.tsx # Payment & OTP authorization modal
│   │   ├── TopHeader.tsx        # Responsive header + desktop/mobile toggle sidebar
│   │   ├── VoiceStage.tsx       # Acoustic voice orb, call controls & language selector
│   │   └── WorkspaceDrawers.tsx # History, Debugger, Voice settings, Vars & Architect drawers
│   ├── lib/
│   │   ├── audioEngine.ts       # 16kHz PCM mic capture & 24kHz PCM playback
│   │   ├── directLiveClient.ts  # Browser-direct Gemini Live transport via ephemeral tokens
│   │   └── googleAuth.ts        # Firebase Google Sign-In helper
│   ├── types/
│   │   └── procurement.ts       # Shared TypeScript interfaces
│   └── App.tsx                  # Root app state, auth gate & transport orchestration
├── server.ts                    # Express app, Vite middleware & /api/live WebSocket server
├── vercel.json                  # Vercel build & rewrite configuration
└── package.json
```

---

## Local Setup

### Prerequisites
- **Node.js** (v20+ recommended)
- A **Gemini API Key** from [Google AI Studio](https://aistudio.google.com/apikey)
- A **Neon PostgreSQL** connection string (`DATABASE_URL`)

### Steps
1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Configure environment variables:**
   Copy `.env.example` to `.env.local` and set:
   - `GEMINI_API_KEY` — Gemini API key
   - `DATABASE_URL` — Neon PostgreSQL URL (`postgresql://...?sslmode=require`)
   - *(Optional)* `RAZORPAY_KEY_ID` & `RAZORPAY_KEY_SECRET` — Live Razorpay checkout
   - *(Optional)* `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` — Live carrier SMS OTP delivery
3. **Start the development server:**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`.
4. **Typecheck & production build:**
   ```bash
   npm run lint
   npm run build
   ```
