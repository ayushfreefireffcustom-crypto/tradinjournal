import { fileURLToPath } from 'url';
import path from 'path';
import { config } from 'dotenv';
import { z } from 'zod';

// Resolve .env from monorepo root regardless of which app's CWD
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
config({ path: path.resolve(__dirname, '../../../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  API_PORT: z.coerce.number().int().positive().default(4000),
  API_HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  CORS_ORIGIN: z.string().default('http://localhost:3000'),

  DATABASE_URL: z.string().url().optional(),
  DIRECT_URL: z.string().url().optional(),
  REDIS_URL: z.string().url().optional(),

  AUTH_SECRET: z.string().default('dev-secret-change-in-production'),
  AUTH_URL: z.string().url().default('http://localhost:4000'),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),

  // ── Transactional email (Resend) ─────────────────────────────────────────
  // When RESEND_API_KEY is absent (typical in local dev) the email layer logs
  // OTP codes to the server console instead of sending, so the full verify
  // flow is testable without a real Resend account.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default('TRADElogs <onboarding@resend.dev>'),
  // Where "verify your email" links/buttons point the user (the web app).
  // Optional here: when unset we fall back to CORS_ORIGIN (the web app's real
  // origin, always configured in prod) so emails never link to localhost.
  APP_URL: z.string().url().optional(),

  CREDENTIAL_ENCRYPTION_KEY: z.string().optional(),

  // ── AI (coach, SignalX, reviews, news, macro) ────────────────────────────
  // Claude via the official Anthropic SDK is the primary provider: set
  // ANTHROPIC_API_KEY and it is picked automatically. Groq / OpenAI remain as
  // OpenAI-wire-compatible alternatives (AI_BASE_URL for other hosts). With no key
  // (typical in local dev) the AI layer degrades to the rule-based engines — same
  // optional-with-fallback approach as RESEND_API_KEY above.
  AI_PROVIDER: z.enum(['anthropic', 'groq', 'openai', 'none']).optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Quality model: coach chat, SignalX, weekly review, macro, news brief. */
  AI_MODEL: z.string().optional(),
  /** Fast model: query routing, news tagging, strategy parsing. */
  AI_FAST_MODEL: z.string().optional(),
  AI_BASE_URL: z.string().url().optional(),
  GROQ_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),

  // ── Web search for the AI coach ──────────────────────────────────────────
  // Same optional-with-fallback approach as the AI block above. When TAVILY_API_KEY
  // is set we use Tavily (purpose-built LLM search); otherwise, when AI is enabled,
  // we fall back to Groq's agentic model (SEARCH_FALLBACK_MODEL). When neither is
  // available the coach simply stays grounded on the trader's own data (no search).
  SEARCH_PROVIDER: z.enum(['tavily', 'claude', 'compound', 'none']).optional(),
  TAVILY_API_KEY: z.string().optional(),
  SEARCH_FALLBACK_MODEL: z.string().default('groq/compound-mini'),

  MT5_BRIDGE_URL: z.string().url().default('http://localhost:8000'),
  MT5_BRIDGE_SHARED_SECRET: z.string().default('dev-secret-change-in-production'),

  // ── Background jobs (weekly AI review) ───────────────────────────────────
  // The worker schedules; the API executes. The worker never touches the MT5
  // bridge itself — the bridge serialises on one terminal, so a second process
  // fetching deals concurrently would break both. Instead the worker calls the
  // API's internal endpoint, authenticated with a shared token.
  //
  // Same optional-with-fallback approach as the AI/Resend blocks: without
  // REDIS_URL + INTERNAL_API_TOKEN the feature is simply off. The worker idles
  // and the API is unaffected — nothing that already works can break.
  INTERNAL_API_TOKEN: z.string().min(16).optional(),
  // Where the worker reaches the API. On Railway this is the private URL.
  API_INTERNAL_URL: z.string().url().optional(),
  // Saturday 09:00 UTC. Standard 5-field cron.
  WEEKLY_REVIEW_CRON: z.string().default('0 9 * * 6'),
  // Deliberately 1: report generation reads the MT5 bridge, which serialises on
  // a single terminal. Raise only when the bridge is horizontally scaled.
  WEEKLY_REVIEW_CONCURRENCY: z.coerce.number().int().positive().default(1),
  // Sends per minute, so a Saturday batch trickles instead of stampeding.
  WEEKLY_REVIEW_PER_MINUTE: z.coerce.number().int().positive().default(6),

  // ── Phase 2: Economic calendar ────────────────────────────────────────────
  // Free-first with a swappable provider layer. Any subset of keys may be set;
  // more providers = a richer merge. With none of these AND no feed URL the
  // calendar stays empty (CALENDAR_ENABLED=false) — nothing crashes.
  FMP_API_KEY: z.string().optional(),
  FINNHUB_API_KEY: z.string().optional(), // shared with news
  // Public weekly JSON feed; isolated behind its own opt-in for ToS clarity.
  FOREXFACTORY_FEED_URL: z.string().url().optional(),
  // TradingView's public widget calendar — no key, full history + forecasts. The
  // always-on baseline; set to "false"/"0" to disable (e.g. if the endpoint changes).
  TRADINGVIEW_CALENDAR_ENABLED: z
    .string()
    .default('true')
    .transform(v => v.toLowerCase() !== 'false' && v !== '0'),
  // Field-merge precedence when several providers describe the same event.
  CALENDAR_PROVIDER_PRIORITY: z.string().default('tradingview,forexfactory,fmp,finnhub'),
  CALENDAR_INGEST_CRON: z.string().default('*/15 * * * *'),

  // ── Phase 2: News feed ────────────────────────────────────────────────────
  // RSS baseline is always available (no key); keyed aggregators enrich coverage.
  MARKETAUX_API_KEY: z.string().optional(),
  CRYPTOPANIC_API_KEY: z.string().optional(),
  // Optional CSV override of the built-in licensed RSS defaults.
  NEWS_RSS_FEEDS: z.string().optional(),
  // Ingest is now LLM-free (bulk insert only), so a 1-min cadence is fine;
  // BullMQ concurrency 1 prevents overlap.
  NEWS_INGEST_CRON: z.string().default('*/1 * * * *'),
  // Enrichment runs on its own cron, decoupled from ingest, draining the
  // un-enriched backlog a batch at a time.
  NEWS_ENRICH_CRON: z.string().default('*/2 * * * *'),
  // Hard cap on LLM enrichment per enrich tick — bounds spend.
  NEWS_ENRICH_MAX_PER_TICK: z.coerce.number().int().positive().default(40),

  // ── Phase 2: Web Push (VAPID) ─────────────────────────────────────────────
  // Absent keys → push simply isn't offered (PUSH_ENABLED=false).
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default('mailto:hello@tradelogs.com'),

  // ── Telegram alerts (C6.2) ────────────────────────────────────────────────
  // A bot from @BotFather. All three set → Telegram is offered; otherwise it
  // simply isn't (TELEGRAM_ENABLED=false). The secret is any random string; it
  // is sent to Telegram with setWebhook and checked on every webhook call
  // (16+ characters, or Telegram stays off).
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_BOT_USERNAME: z.string().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),

  // ── TradingView webhooks (D14) ────────────────────────────────────────────
  // Comma list of sender IPs allowed to hit /api/hooks/tv. Defaults to
  // TradingView's published alert IPs; "off" accepts any IP (the per-user
  // secret still applies). Only for local testing.
  TRADINGVIEW_IP_ALLOWLIST: z.string().optional(),

  // Daily email digest — one compilation email/user/day. Default 07:00 UTC.
  NOTIFICATIONS_DIGEST_CRON: z.string().default('0 7 * * *'),

  // Run the background jobs (reminders / ingest / digest) INSIDE the API process
  // instead of a separate worker. For local dev or single-service deploys with no
  // Redis. Leave off when a real worker is running to avoid double execution.
  IN_PROCESS_SCHEDULER: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),

  // ── Advanced charting / market data ───────────────────────────────────────
  // Crypto (Binance) needs no key; broker symbols come from the MT5 bridge;
  // stocks/forex need a Twelve Data key. Absent key → those symbols just don't
  // resolve (nothing crashes).
  BINANCE_REST_URL: z.string().url().default('https://data-api.binance.vision'),
  BINANCE_WS_URL: z.string().default('wss://data-stream.binance.vision'),
  // USDT-M futures public REST for Trader Master Flow lane (funding / OI / aggTrades).
  BINANCE_FUTURES_REST_URL: z.string().url().default('https://fapi.binance.com'),
  TWELVEDATA_API_KEY: z.string().optional(),
  // Relay in a non-US region (apps/relay, Railway Singapore). Bybit and Binance
  // futures refuse US servers, so their public calls go through it when set.
  MARKET_RELAY_URL: z.string().url().optional(),
  MARKET_RELAY_TOKEN: z.string().min(24).optional(),
  // CSV of symbols kept "hot" by the warm cron (so popular symbols stay a cache
  // hit for everyone — 1 provider call per symbol per refresh, not per user).
  MARKET_WARM_SYMBOLS: z.string().optional(),
  // Immutable historical bars can cache long; only the forming bar streams live.
  MARKET_CANDLE_CACHE_TTL: z.coerce.number().int().positive().default(300),
  MARKET_WARM_CRON: z.string().default('*/1 * * * *'),

  // Price alerts — checked every minute; each tick fetches the latest price per
  // distinct alerted symbol (cached) and fires on a threshold cross.
  PRICE_ALERT_CRON: z.string().default('* * * * *'),
  /** Worker cron that asks the API to queue due trade syncs. */
  TRADE_SYNC_CRON: z.string().default('*/5 * * * *'),

  // ── Macro segment (global-macro intelligence dashboard) ───────────────────
  // FRED (free, official Fed data) drives the automated macro indicators — the
  // segment's core input — so MACRO_ENABLED gates on it. Market prices are
  // keyless (Binance) or reuse FINNHUB_API_KEY above. Anthropic powers the macro
  // assistant (added later). Same optional-with-fallback pattern as the blocks
  // above: absent keys → the feature is simply off (idle-safe), nothing crashes.
  FRED_API_KEY: z.string().optional(),
  MACRO_INGEST_CRON: z.string().default('*/30 * * * *'),
  MACRO_STATE_CACHE_TTL: z.coerce.number().int().positive().default(90),
  // Grade Trader Master analyses against subsequent candles (triple-barrier).
  TRADER_GRADE_CRON: z.string().default('*/15 * * * *'),
  TRADER_GRADE_BATCH: z.coerce.number().int().positive().default(40),
  // Retrain meta-label model from graded analyses (needs enough samples).
  TRADER_META_TRAIN_CRON: z.string().default('0 */6 * * *'),
  // Paper-book tick — evaluate promoted strategies on the last closed bar.
  TRADER_PAPER_CRON: z.string().default('*/5 * * * *'),
  // LightGBM challenger. Served only if it beats the logistic champion.
  TRADER_LGBM_TRAIN_CRON: z.string().default('30 */6 * * *'),
  TRADER_ML_URL: z.string().url().default('http://127.0.0.1:4010'),
  // Paid flow / sentiment. Absent key → that lane is omitted, nothing crashes.
  UNUSUAL_WHALES_API_KEY: z.string().optional(),
  BENZINGA_API_KEY: z.string().optional(),
  SANTIMENT_API_KEY: z.string().optional(),
  DERIBIT_REST_URL: z.string().url().default('https://www.deribit.com'),
  // The macro assistant reuses the trading coach's AI provider (AI_PROVIDER +
  // ANTHROPIC_API_KEY / GROQ_API_KEY / OPENAI_API_KEY above) — no separate key. No AI key → it falls
  // back to a deterministic template summary, exactly like the coach.
  // Emails allowed to approve macro members, until a full admin UI (comma-separated).
  MACRO_ADMIN_EMAILS: z.string().optional(),

  // ── Platform admin + access control ───────────────────────────────────────
  ADMIN_EMAILS: z.string().optional(),
  // When false (default for open launch), Elefin + activity gates are no-ops.
  // Flip to true later to re-enable partner-only access without undeleting code.
  PLATFORM_ACCESS_ENABLED: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  // How a user proves they're an Elefin client:
  //   broker  — they connected an MT5 account on an Elefin server (the bridge logged in with
  //             their password, so they own it). No Elefin API needed. Default.
  //   partner — they're confirmed as an Elefin client of a TRADElogs partner: Elefin's
  //             lookup through the partner's key, the partner's client list, or a manual
  //             review. An Elefin account alone isn't enough. Needs PARTNER_PROGRAM_ENABLED.
  //   live    — Elefin's partner API confirms the account is under our referral.
  //   stub    — tests / local dev only.
  ELEFIN_VERIFY_MODE: z.enum(['broker', 'partner', 'stub', 'live']).default('broker'),
  ELEFIN_API_URL: z.string().url().optional(),
  ELEFIN_API_KEY: z.string().optional(),
  // Elefin Partner API (read-only, one key per partner, pasted by the partner in the
  // portal). Base URL of "Partner API · Version 1"; only approved hosts may override it.
  ELEFIN_PARTNER_API_URL: z.string().url().default('https://partnersapi.elefin.com/api/v1'),
  /** Our outbound IPs, comma-separated, for the key's IP allow-list. Unset: tell partners "Any". */
  ELEFIN_OUTBOUND_IPS: z.string().optional(),
  /** Minutes between automatic syncs of one partner's Elefin clients. */
  ELEFIN_SYNC_MINUTES: z.coerce.number().int().min(5).max(1440).default(20),
  /** Requests per minute we allow ourselves per key (Elefin allows 60). */
  ELEFIN_REQ_PER_MIN: z.coerce.number().int().min(1).max(600).default(50),
  ACCESS_MIN_TRADES_7D: z.coerce.number().int().positive().default(1),
  ACCESS_ACTIVITY_WINDOW_DAYS: z.coerce.number().int().positive().default(30),
  // When true, Elefin users also need ACCESS_MIN_TRADES_7D closed trades in the window
  // (after a signup grace). Off by default: an Elefin account alone is enough.
  ACCESS_REQUIRE_ACTIVITY: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  // Temporary: anyone who joined through an active partner's code or link (at signup or
  // later) gets full access, without the Elefin or activity checks. Off by default.
  ACCESS_REFERRAL_OPEN: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  // Soft gate (partner mode only). Everyone gets in first; the app then locks behind a
  // popup when: no partner and the free preview (ACCESS_PREVIEW_MINUTES from their first
  // visit) is over, or Elefin says they aren't under the IB. Replaces ACCESS_REFERRAL_OPEN.
  ACCESS_SOFT_GATE: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  // Anyone with an Elefin demo (practice) MT5 account connected gets full access, without
  // the partner/IB, Elefin or activity checks. On by default; "false" turns it off.
  ACCESS_ELEFIN_DEMO_PASS: z
    .string()
    .default('true')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  ACCESS_PREVIEW_MINUTES: z.coerce.number().int().min(1).max(1440).default(3),
  // How long a trader who signed up through a partner is let in while Elefin hasn't
  // answered about them yet, counted from their first visit. After it they're locked
  // (reason "unconfirmed") until Elefin answers. A normal check takes seconds.
  ACCESS_CHECK_GRACE_MINUTES: z.coerce.number().int().min(1).max(1440).default(60),
  // Delete email sign-ups nobody confirmed within three days (frees squatted addresses).
  // Off until the owner agrees: it permanently removes those accounts and their referrals.
  PENDING_SIGNUP_PURGE: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  // The partner whose Elefin key stands for the whole IB: traders without a partner, or
  // whose partner has no key, are looked up with it. Matched traders are linked to it.
  ACCESS_HOUSE_PARTNER_CODE: z.string().trim().toUpperCase().optional(),
  // Where "Open an Elefin account under us" goes (the IB's Elefin signup link).
  ACCESS_ELEFIN_SIGNUP_URL: z.string().url().optional(),

  // ── Trade sync (MT5 deals stored in Postgres) ─────────────────────────────
  /** A user-facing read older than this triggers a background refresh. */
  SYNC_STALE_MIN: z.coerce.number().int().min(1).default(5),
  /** The scheduler refreshes every account at least this often (minutes). */
  SYNC_BACKGROUND_MIN: z.coerce.number().int().min(5).default(360),
  /** Incremental syncs re-read this many days before the newest stored deal. */
  SYNC_OVERLAP_DAYS: z.coerce.number().int().min(0).max(90).default(7),
  /** Concurrent syncs per API process (the bridge serialises anyway). */
  SYNC_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  /** Accounts queued per scheduler tick. */
  SYNC_BATCH: z.coerce.number().int().min(1).max(500).default(20),
  /** How long a first-ever page load waits for the initial backfill (ms). */
  SYNC_FIRST_WAIT_MS: z.coerce.number().int().min(1000).default(90_000),
  /**
   * MT5 reports deal and bar times in the trade server's wall clock, not UTC.
   * Off: the server clock is still detected and stored on each account, but times
   * are kept as-is. On: new deals and MT5 candles are converted to UTC, and each
   * sync converts the account's already-stored deals (see scripts/normalize-mt5-times.ts).
   */
  MT5_SERVER_TIME_TO_UTC: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),

  // ── Trading platform (exchange connections, copy trading) ─────────────────
  /** Master switch for exchange connections and copy trading. Off: no routes. */
  TRADING_ENABLED: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  /** Static outbound IPs of the engine/API (comma list) that users whitelist on their keys. */
  EXCHANGE_EGRESS_IPS: z.string().default(''),
  /** Allows LIVE (real-money) exchange connections. Testnet only while false. */
  EXCHANGE_LIVE_ENABLED: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  /** Connected exchange accounts per user. */
  EXCHANGE_MAX_CONNECTIONS: z.coerce.number().int().min(1).max(50).default(8),

  // ── Partner programme (referral tracking) ─────────────────────────────────
  /** Master switch. Off: no partner/referral routes, no attribution, no stats job. */
  PARTNER_PROGRAM_ENABLED: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  /** How long a referral-link click is remembered in the visitor's browser. */
  PARTNER_COOKIE_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Active tracked channel links per partner. */
  PARTNER_MAX_CHANNELS: z.coerce.number().int().min(1).max(100).default(10),
  /** Codes per partner, including the generated primary one. */
  PARTNER_MAX_CODES: z.coerce.number().int().min(1).max(20).default(3),
  /** Lets any signed-in user apply to become a partner (admin still approves). */
  PARTNER_SELF_SIGNUP: z
    .string()
    .default('true')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  // ── Plans (H15) ─────────────────────────────────────────────────────────
  /** Off (default): everyone is on the Free plan, which includes every feature. */
  PLANS_ENABLED: z
    .string()
    .default('false')
    .transform(v => v.toLowerCase() === 'true' || v === '1'),
  /** With plans on: which emails are on which plan, e.g. "pro:a@x.com,b@y.com;team:c@z.com". Until billing exists. */
  PLAN_ASSIGNMENTS: z.string().optional(),
  /** Referral activity snapshots older than this are refreshed by the scheduler. */
  PARTNER_STATS_STALE_MIN: z.coerce.number().int().min(5).default(360),
  /** Clicks recorded per IP per 10 minutes; extra clicks still redirect. */
  PARTNER_CLICK_LIMIT: z.coerce.number().int().min(1).default(20),
});

export type Env = z.infer<typeof envSchema> & {
  APP_URL: string;
  /** True when a usable AI provider + key are configured. */
  AI_ENABLED: boolean;
  /** Resolved provider: explicit AI_PROVIDER, else anthropic when its key is set, else none. */
  AI_PROVIDER_RESOLVED: 'anthropic' | 'groq' | 'openai' | 'none';
  /** Resolved quality model id (provider default applied when AI_MODEL is unset). */
  AI_MODEL_RESOLVED: string;
  /** Resolved fast model id (provider default applied when AI_FAST_MODEL is unset). */
  AI_FAST_MODEL_RESOLVED: string;
  /** Resolved OpenAI-compatible base URL (provider default applied when unset). */
  AI_BASE_URL_RESOLVED: string;
  /** The API key for the selected provider, if present. */
  AI_API_KEY?: string;
  /** Resolved search backend: Tavily when keyed, else compound fallback when AI is on, else none. */
  SEARCH_PROVIDER_RESOLVED: 'tavily' | 'claude' | 'compound' | 'none';
  /** True when the coach can perform a web search (Tavily key set OR AI enabled for the fallback). */
  SEARCH_ENABLED: boolean;
  /** Base URL the worker uses to reach the API (private URL in prod, API_HOST/PORT locally). */
  API_INTERNAL_URL_RESOLVED: string;
  /** True when the weekly-review worker can run: Redis to queue on, token to authenticate with. */
  WEEKLY_REVIEW_ENABLED: boolean;
  /** True when at least one economic-calendar provider is configured. */
  CALENDAR_ENABLED: boolean;
  /** Ordered list of calendar providers for field-merge precedence. */
  CALENDAR_PROVIDER_PRIORITY_LIST: string[];
  /** True when the news feed can run — RSS is always available, so this is effectively always on. */
  NEWS_ENABLED: boolean;
  /** True when news items can be LLM-enriched (news on AND an AI provider configured). */
  NEWS_ENRICH_ENABLED: boolean;
  /** True when Web Push is fully configured (both VAPID keys present). */
  PUSH_ENABLED: boolean;
  /** True when the Telegram bot token, username and webhook secret are all set. */
  TELEGRAM_ENABLED: boolean;
  /** Sender IPs TradingView webhooks may come from; null = any. */
  TRADINGVIEW_IPS: string[] | null;
  /** True when charting can run — Binance is keyless, so effectively always on. */
  MARKET_ENABLED: boolean;
  /** True when the Twelve Data stock/forex provider is configured. */
  TWELVEDATA_ENABLED: boolean;
  /** Symbols the warm cron keeps hot, derived from MARKET_WARM_SYMBOLS. */
  MARKET_WARM_SYMBOLS_LIST: string[];
  /** True when price alerts can run — gated on the market layer being live. */
  PRICE_ALERTS_ENABLED: boolean;
  /** True when the macro data spine can run — gated on FRED (its core input). */
  MACRO_ENABLED: boolean;
  /** Emails allowed to approve macro members, derived from MACRO_ADMIN_EMAILS. */
  MACRO_ADMIN_EMAILS_LIST: string[];
  /** Platform admin emails (ADMIN_EMAILS + MACRO_ADMIN_EMAILS merged). */
  ADMIN_EMAILS_LIST: string[];
};

const AI_DEFAULTS = {
  anthropic: { model: 'claude-sonnet-5-5', fastModel: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com' },
  groq: { model: 'llama-3.3-70b-versatile', fastModel: 'llama-3.3-70b-versatile', baseUrl: 'https://api.groq.com/openai/v1' },
  openai: { model: 'gpt-4o-mini', fastModel: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
} as const;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
    throw new Error('Invalid environment configuration');
  }
  // Emails and auth redirects must point at the real web app. If APP_URL isn't
  // set explicitly, reuse CORS_ORIGIN (first origin if comma-separated) — it's
  // always the deployed web origin in prod, so links never point to localhost.
  const APP_URL = parsed.data.APP_URL ?? parsed.data.CORS_ORIGIN.split(',')[0]!.trim();

  // Resolve AI provider settings. Key comes from the provider-specific env var;
  // model / base URL fall back to the provider's default when unset.
  const provider = parsed.data.AI_PROVIDER ?? (parsed.data.ANTHROPIC_API_KEY ? 'anthropic' : 'none');
  const AI_PROVIDER_RESOLVED = provider;
  const AI_API_KEY =
    provider === 'anthropic' ? parsed.data.ANTHROPIC_API_KEY
    : provider === 'groq' ? parsed.data.GROQ_API_KEY
    : provider === 'openai' ? parsed.data.OPENAI_API_KEY
    : undefined;
  const defaults = provider === 'none' ? AI_DEFAULTS.anthropic : AI_DEFAULTS[provider];
  const AI_MODEL_RESOLVED = parsed.data.AI_MODEL ?? defaults.model;
  const AI_FAST_MODEL_RESOLVED = parsed.data.AI_FAST_MODEL ?? defaults.fastModel;
  const AI_BASE_URL_RESOLVED = parsed.data.AI_BASE_URL ?? defaults.baseUrl;
  const AI_ENABLED = provider !== 'none' && !!AI_API_KEY;

  // Resolve the search backend. An explicit SEARCH_PROVIDER wins (as long as its
  // prerequisites are met); otherwise Tavily when its key is present, else the
  // compound fallback when AI is enabled, else none. Compound reuses the AI client
  // so it needs AI_ENABLED; Tavily only needs its own key.
  const hasTavily = !!parsed.data.TAVILY_API_KEY;
  // Claude's server-side web search needs the anthropic provider; Groq's compound
  // model needs groq.
  const viaAi: 'claude' | 'compound' | null =
    AI_ENABLED && provider === 'anthropic' ? 'claude' : AI_ENABLED && provider === 'groq' ? 'compound' : null;
  let SEARCH_PROVIDER_RESOLVED: 'tavily' | 'claude' | 'compound' | 'none';
  const explicit = parsed.data.SEARCH_PROVIDER;
  if (explicit === 'tavily' && hasTavily) SEARCH_PROVIDER_RESOLVED = 'tavily';
  else if ((explicit === 'claude' || explicit === 'compound') && viaAi === explicit) SEARCH_PROVIDER_RESOLVED = explicit;
  else if (explicit === 'none') SEARCH_PROVIDER_RESOLVED = 'none';
  else if (hasTavily) SEARCH_PROVIDER_RESOLVED = 'tavily';
  else if (viaAi) SEARCH_PROVIDER_RESOLVED = viaAi;
  else SEARCH_PROVIDER_RESOLVED = 'none';
  const SEARCH_ENABLED = SEARCH_PROVIDER_RESOLVED !== 'none';

  // The worker reaches the API over the private network in prod; locally the
  // API's own host/port is the right guess. API_HOST is a bind address, so
  // 0.0.0.0 is rewritten to a dialable loopback.
  const localHost = parsed.data.API_HOST === '0.0.0.0' ? '127.0.0.1' : parsed.data.API_HOST;
  const API_INTERNAL_URL_RESOLVED =
    parsed.data.API_INTERNAL_URL ?? `http://${localHost}:${parsed.data.API_PORT}`;

  // Both halves are required: Redis to schedule on, and a token so the worker
  // can prove itself to the API. Missing either means the feature stays off
  // rather than half-working.
  const WEEKLY_REVIEW_ENABLED = !!parsed.data.REDIS_URL && !!parsed.data.INTERNAL_API_TOKEN;

  // Phase 2 feature gates — same optional-with-fallback pattern as AI_ENABLED.
  // Calendar needs at least one source; news has an always-on RSS baseline;
  // enrichment additionally needs the LLM; push needs both VAPID keys.
  const CALENDAR_ENABLED =
    parsed.data.TRADINGVIEW_CALENDAR_ENABLED ||
    !!parsed.data.FMP_API_KEY || !!parsed.data.FINNHUB_API_KEY || !!parsed.data.FOREXFACTORY_FEED_URL;
  const CALENDAR_PROVIDER_PRIORITY_LIST = parsed.data.CALENDAR_PROVIDER_PRIORITY
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const NEWS_ENABLED = true; // RSS baseline requires no key
  const NEWS_ENRICH_ENABLED = NEWS_ENABLED && AI_ENABLED;
  const PUSH_ENABLED = !!parsed.data.VAPID_PUBLIC_KEY && !!parsed.data.VAPID_PRIVATE_KEY;
  // TradingView's alert senders, per tradingview.com/support (webhooks).
  const TV_DEFAULT_IPS = ['52.89.214.238', '34.212.75.30', '54.218.53.128', '52.32.178.7'];
  const tvRaw = parsed.data.TRADINGVIEW_IP_ALLOWLIST?.trim();
  const TRADINGVIEW_IPS = tvRaw === 'off' ? null : tvRaw ? tvRaw.split(',').map((s) => s.trim()).filter(Boolean) : TV_DEFAULT_IPS;
  const TELEGRAM_ENABLED = !!parsed.data.TELEGRAM_BOT_TOKEN && !!parsed.data.TELEGRAM_BOT_USERNAME && (parsed.data.TELEGRAM_WEBHOOK_SECRET?.length ?? 0) >= 16;

  const MARKET_ENABLED = true; // Binance market data needs no key
  const TWELVEDATA_ENABLED = !!parsed.data.TWELVEDATA_API_KEY;
  const MARKET_WARM_SYMBOLS_LIST = parsed.data.MARKET_WARM_SYMBOLS
    ? parsed.data.MARKET_WARM_SYMBOLS.split(',').map(s => s.trim()).filter(Boolean)
    : [];
  const PRICE_ALERTS_ENABLED = MARKET_ENABLED;

  // Macro segment — FRED drives the automated macro data, so it's the gate.
  // Markets are keyless; without FRED the segment shows an empty state (idle-safe).
  const MACRO_ENABLED = !!parsed.data.FRED_API_KEY;
  const MACRO_ADMIN_EMAILS_LIST = parsed.data.MACRO_ADMIN_EMAILS
    ? parsed.data.MACRO_ADMIN_EMAILS.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    : [];
  const ADMIN_EMAILS_LIST = [
    ...new Set([
      ...(parsed.data.ADMIN_EMAILS
        ? parsed.data.ADMIN_EMAILS.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
        : []),
      ...MACRO_ADMIN_EMAILS_LIST,
    ]),
  ];

  return {
    ...parsed.data,
    APP_URL,
    AI_ENABLED,
    AI_PROVIDER_RESOLVED,
    AI_MODEL_RESOLVED,
    AI_FAST_MODEL_RESOLVED,
    AI_BASE_URL_RESOLVED,
    AI_API_KEY,
    SEARCH_PROVIDER_RESOLVED,
    SEARCH_ENABLED,
    API_INTERNAL_URL_RESOLVED,
    WEEKLY_REVIEW_ENABLED,
    CALENDAR_ENABLED,
    CALENDAR_PROVIDER_PRIORITY_LIST,
    NEWS_ENABLED,
    NEWS_ENRICH_ENABLED,
    PUSH_ENABLED,
    TELEGRAM_ENABLED,
    TRADINGVIEW_IPS,
    MARKET_ENABLED,
    TWELVEDATA_ENABLED,
    MARKET_WARM_SYMBOLS_LIST,
    PRICE_ALERTS_ENABLED,
    MACRO_ENABLED,
    MACRO_ADMIN_EMAILS_LIST,
    ADMIN_EMAILS_LIST,
  };
}

export const env: Env = loadEnv();
