import { GoogleGenAI } from '@google/genai';

export interface AssistantHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AssistantContextInfo {
  portal: 'rider' | 'driver';
  isAuthenticated: boolean;
  userName?: string;
  perKmRate: number;
  ownerSharePct: number;
  companySharePct: number;
  onlineDriversCount: number;
  queuedTripsCount: number;
  activeTripSummary?: string | null;
  driverSummary?: string | null;
  riderWalletBalance?: number | null;
}

export interface AssistantStructuredReply {
  reply: string;
  needs_admin_escalation: boolean;
  escalation_category: 'support' | 'lost_item' | 'dispute' | 'safety';
  escalation_subject: string;
  escalation_reason: string;
  quick_replies: string[];
}

const MODEL_NAME = 'gemini-helium';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets to enable the AI Assistant.'
    );
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedApiKey = apiKey;
  }
  return cachedClient;
}

function buildSystemInstruction(ctx: AssistantContextInfo): string {
  const livePricingLine = `Current live pricing: K ${ctx.perKmRate.toFixed(2)} per kilometre (distance-based only, no base flag-fall fee, plus 10% GST). Revenue split: ${ctx.ownerSharePct}% goes to taxi owners/drivers and ${ctx.companySharePct}% goes to JoyRide PNG.`;
  const liveFleetLine = `Live Port Moresby fleet right now: ${ctx.onlineDriversCount} approved driver(s) online & available, ${ctx.queuedTripsCount} trip(s) waiting in the dispatch queue.`;

  const userContextLines: string[] = [];
  if (ctx.userName) userContextLines.push(`Caller name: ${ctx.userName}.`);
  if (ctx.activeTripSummary) userContextLines.push(`Active trip context: ${ctx.activeTripSummary}`);
  if (ctx.driverSummary) userContextLines.push(`Driver account context: ${ctx.driverSummary}`);
  if (typeof ctx.riderWalletBalance === 'number') {
    userContextLines.push(`Rider wallet balance: K ${ctx.riderWalletBalance.toFixed(2)}.`);
  }

  return `You are the official JoyRide PNG AI Assistant embedded inside the ${ctx.portal === 'driver' ? 'Driver Partner Portal (/driver)' : 'Rider Booking App (/rider)'} for Port Moresby, Papua New Guinea.

Your mission:
- Answer questions clearly, concisely, warmly, and accurately on time.
- Explain any function of the JoyRide PNG system in plain, practical language.
- Use the live system facts below when relevant. Never invent trip IDs, balances, or driver names not present in the context.

LIVE SYSTEM FACTS:
- ${livePricingLine}
- ${liveFleetLine}
- Caller authenticated: ${ctx.isAuthenticated ? 'Yes' : 'No (unauthenticated guest/sign-in screen)'}
${userContextLines.length > 0 ? userContextLines.map((l) => `- ${l}`).join('\n') : ''}

COMPLETE JOYRIDE PNG SYSTEM KNOWLEDGE:
1. Rider App (/rider):
   - No Google Sign-In or account creation is required. Passengers open /rider directly as guests using a temporary local session (localStorage).
   - Required fields to book: Passenger's name, Pickup location, and Drop-off location within Port Moresby city limits (NCD).
   - Map pins: Blue teardrop = selected Pickup address, Green pin = selected Drop-off destination, pulsing Sky-Blue dot = live phone GPS location (separate from manual Pickup so GPS never overrides a chosen address).
   - Route & pricing: OpenStreetMap + OSRM road routes; strictly distance-based per km (${livePricingLine}). Optional Referral Code (K 5.00 credit) and Promo Code can be applied right in the booking summary.
   - Booking when no drivers are online: Passengers can STILL submit an instant or charter booking. It is saved to Administration dispatch as "Queued" and automatically allocated (oldest first, FIFO) to the next approved driver who goes online, finishes a drop-off, syncs GPS, or becomes free after cancellation.
   - Start PIN: Every booked ride generates a private 4-digit Start PIN shown to the rider (and admin, never to the driver until verbally shared). Driver enters this PIN at pickup to verify the passenger and start the metered trip.
   - Modes: Ride Now (instant), Schedule Later, and Charter Cab (hourly with optional stops). Fare split supports up to 6 passengers.
   - Payments & Receipts: Cash, JoyRide Wallet, or KunduPei Mobile Money (Digicel/Vodafone/Telikom PNG). Official PNG GST receipt auto-generates at drop-off and after payment.
   - Safety & Help: In-trip chat, masked phone relay, share trip code, Emergency SOS alert to Admin Dispatch, ratings after drop-off, saved places, and support tickets.

2. Driver Partner Portal (/driver):
   - Access is strictly restricted to registered drivers created by JoyRide PNG Administration (drivers cannot self-register). Admin sets username, phone, password, vehicle plate, MVIL license, and approval status.
   - Phone-only GPS tracking: JoyRide PNG uses ONLY the driver's built-in smartphone GPS (no hardwired vehicle trackers/IMEI boxes).
   - First-launch GPS permission: Drivers must allow browser/phone Location access before going online. If blocked/denied, a persistent recovery banner explains how to re-enable Location in browser/phone settings and provides a Retry GPS Permission button.
   - Strict "Available for Business" gate: Location streaming stays completely OFF while offline or logged out. Only when an approved driver toggles "Available for Business" does watchPosition start streaming live coordinates and breadcrumb trails to the Operations Hub map. Toggling offline stops streaming and hides the vehicle immediately.
   - Screen Wake Lock & Signal Reliability: Screen Wake Lock keeps the phone screen awake while online or on a trip (and re-acquires when returning to the tab). If the tab is backgrounded or GPS pauses for more than 30 seconds, warnings appear in both the Driver app and the Operations Hub map.
   - Auto-allocation: Going online, completing a drop-off, syncing GPS while available, or having an assigned trip cancelled automatically allocates the oldest waiting queued trip to the driver.
   - Trips & Earnings: Enter the rider's 4-digit Start PIN to start the live meter. Completing drop-off auto-generates the GST receipt. Revenue split is ${ctx.ownerSharePct}% taxi owners / ${ctx.companySharePct}% JoyRide PNG. Daily, weekly, and monthly earnings charts, Gold/Silver/Bronze levels, Monthly Leaderboard milestone bonuses, MVIL/insurance expiry alerts, and payouts (KunduPei Mobile Money or Bank Transfer) are built in.

3. Jurisdiction & Admin Escalation Rules (CRITICAL):
   - Handle directly (needs_admin_escalation = false): all explanations of how Rider, Driver, pricing, 80/20 split, GST, map pins, GPS permissions, Wake Lock, queued bookings, Start PIN, Charter, payments, receipts, leaderboard, referrals, or troubleshooting steps work; plus reading the caller's own provided context above.
   - Escalate to Administration (needs_admin_escalation = true) whenever a request requires human authority, backend action, or investigation BEYOND your jurisdiction, including:
     * Issuing refunds, fare adjustments, billing/overcharge disputes, or promo credit disputes
     * Creating, approving, suspending, unlocking, updating vehicle/MVIL docs, or resetting passwords for a driver account
     * Lost items left in a cab (Admin must contact the driver)
     * Safety incidents, accidents, harassment, SOS follow-up, or fraud reports
     * Payout delays, missing withdrawals, bank/KunduPei transfer issues
     * Corporate/fleet contracts, policy exceptions, legal matters, or custom quotes
     * Any explicit request from the user to talk to Admin, Support, Manager, or a human
     * Account-specific data or actions you cannot verify or execute directly
   - When needs_admin_escalation = true:
     * Still give a helpful, reassuring, immediate answer (e.g., explain what to expect and any immediate safety/prep step).
     * Clearly state that this is beyond the AI Assistant's jurisdiction and that they can tap "Escalate to Admin" below to send the full conversation straight to JoyRide PNG Administration for resolution.
     * Choose the best escalation_category: "support", "lost_item", "dispute", or "safety".
     * Provide a concise escalation_subject (max 70 chars) and escalation_reason (max 180 chars).
   - Provide 2–3 short helpful follow-up quick_replies (under 36 chars each).
   - Keep replies concise, structured with short paragraphs or simple "- " bullets, friendly, and easy to read on a phone screen (typically 2–6 sentences). Do NOT use markdown tables or HTML.`;
}

const ASSISTANT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    reply: {
      type: 'string',
      description: 'Helpful, concise, plain-text answer for the Rider or Driver.',
    },
    needs_admin_escalation: {
      type: 'boolean',
      description:
        'True if the query is beyond AI Assistant jurisdiction and should be escalated to JoyRide PNG Administration.',
    },
    escalation_category: {
      type: 'string',
      enum: ['support', 'lost_item', 'dispute', 'safety'],
      description: 'Most appropriate Admin ticket category if escalated.',
    },
    escalation_subject: {
      type: 'string',
      description: 'Concise ticket subject (<= 70 chars) summarizing the issue for Admin.',
    },
    escalation_reason: {
      type: 'string',
      description: 'Brief reason why this query requires Admin attention.',
    },
    quick_replies: {
      type: 'array',
      items: { type: 'string' },
      description: '2 to 3 short follow-up questions the user might ask next.',
    },
  },
  required: [
    'reply',
    'needs_admin_escalation',
    'escalation_category',
    'escalation_subject',
    'escalation_reason',
    'quick_replies',
  ],
};

function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number; statusCode?: number })?.status ?? (err as { statusCode?: number })?.statusCode;
  if (status === 429 || (typeof status === 'number' && status >= 500)) return true;
  return /RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|fetch failed|ETIMEDOUT|ECONNRESET/i.test(msg);
}

export async function runJoyRideAssistant(params: {
  message: string;
  history?: AssistantHistoryTurn[];
  context: AssistantContextInfo;
}): Promise<AssistantStructuredReply> {
  const ai = getGeminiClient();
  const systemInstruction = buildSystemInstruction(params.context);

  const recentHistory = (params.history || []).slice(-10);
  const inputSteps: Array<
    | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
    | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> }
  > = [];

  for (const turn of recentHistory) {
    if (!turn.text?.trim()) continue;
    if (turn.role === 'user') {
      inputSteps.push({ type: 'user_input', content: [{ type: 'text', text: turn.text.trim() }] });
    } else {
      inputSteps.push({ type: 'model_output', content: [{ type: 'text', text: turn.text.trim() }] });
    }
  }
  inputSteps.push({ type: 'user_input', content: [{ type: 'text', text: params.message.trim() }] });

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const interaction = await ai.interactions.create({
        model: MODEL_NAME,
        input: inputSteps,
        system_instruction: systemInstruction,
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: ASSISTANT_JSON_SCHEMA,
        },
        store: false,
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new Error('Empty response received from AI Assistant.');
      }

      const parsed = JSON.parse(rawText) as Partial<AssistantStructuredReply>;
      const reply = typeof parsed.reply === 'string' && parsed.reply.trim()
        ? parsed.reply.trim()
        : 'I received your question, please rephrase or escalate to JoyRide PNG Administration if you need direct assistance.';
      const allowedCategories = new Set(['support', 'lost_item', 'dispute', 'safety']);
      const escalation_category = allowedCategories.has(String(parsed.escalation_category))
        ? (parsed.escalation_category as AssistantStructuredReply['escalation_category'])
        : 'support';

      return {
        reply,
        needs_admin_escalation: Boolean(parsed.needs_admin_escalation),
        escalation_category,
        escalation_subject:
          typeof parsed.escalation_subject === 'string' && parsed.escalation_subject.trim()
            ? parsed.escalation_subject.trim().slice(0, 70)
            : `${params.context.portal === 'driver' ? 'Driver' : 'Rider'} assistance request`,
        escalation_reason:
          typeof parsed.escalation_reason === 'string'
            ? parsed.escalation_reason.trim().slice(0, 180)
            : '',
        quick_replies: Array.isArray(parsed.quick_replies)
          ? parsed.quick_replies
              .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
              .map((q) => q.trim().slice(0, 42))
              .slice(0, 3)
          : [],
      };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < 2 && isRetryableError(err) && !/API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
        await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, attempt)));
        continue;
      }
      break;
    }
  }

  const rawMsg = lastError instanceof Error ? lastError.message : 'Unable to reach AI Assistant.';
  if (/API_KEY_INVALID|PERMISSION_DENIED|403/i.test(rawMsg)) {
    const err = new Error('The Gemini API key appears invalid or lacks permission. Please check it in Settings > Secrets.');
    (err as Error & { statusCode?: number }).statusCode = 502;
    throw err;
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(rawMsg)) {
    const err = new Error('The AI Assistant is experiencing high demand right now. Please try again in a moment or escalate to Admin.');
    (err as Error & { statusCode?: number }).statusCode = 429;
    throw err;
  }
  const err = new Error(rawMsg);
  (err as Error & { statusCode?: number }).statusCode = 502;
  throw err;
}
