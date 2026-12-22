import crypto from 'node:crypto';
import type {
  AgentLogEntry,
  AgentRole,
  AlertStatus,
  AutoStrategy,
  BacktestRange,
  Candle,
  DeskState,
  MarketSnapshot,
  NewsItem,
  Position,
  RiskConfig,
  StrategyBacktestStats,
  StrategyBook,
  TradeAction,
  TradeExecution,
} from '../shared/types.js';
import { AUTO_STRATEGIES, STRATEGY_LABELS } from '../shared/types.js';
import {
  formatCircuitBreakerAlert,
  formatDailySummaryAlert,
  formatEntryAlert,
  formatExitAlert,
  formatTestAlert,
  getAlertCapabilities,
  sendAlert,
  type AlertLevel,
} from './alerts.js';
import { runBacktest } from './backtest.js';
import { createBroker } from './broker.js';
import { evaluateCrossSectionalLive } from './crossSectional.js';
import { fetchAllMarkets, getCachedCandles } from './marketFeed.js';
import { fetchLiveNews } from './newsFeed.js';
import { formatPrice, quantityDecimals, roundPrice } from './priceFormat.js';
import { analyzeScalp1h, btcMacroRegime } from './scalp.js';
import { analyzeSmc } from './smc.js';
import {
  acquireLock,
  isCloudStorageEnabled,
  loadStateAsync,
  loadStateSync,
  releaseLock,
  saveStateAsync,
  saveStateSync,
} from './storage.js';
import {
  evaluateStrategy,
  newsShockExit,
  stepExit,
  type EntrySignal,
  type ExitEvent,
  type ExitKind,
  type StrategyContext,
} from './strategies.js';
import { WATCHLIST } from './watchlist.js';

const SCHEMA_VERSION = 7;
const BACKTEST_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RETENTION_7D_SEC = 7 * 24 * 60 * 60;
const RETENTION_7D_MS = RETENTION_7D_SEC * 1000;

export function isStrategyQualified(r: StrategyBacktestStats): boolean {
  if (r.trades < 15) return false;
  if (r.profitFactor < 1.2 || r.netPnl <= 0) return false;
  if (r.oosTrades >= 5 && (r.oosProfitFactor < 1.05 || r.oosNetPnlPct <= 0)) return false;
  return true;
}

const ENTRY_REASON: Record<AutoStrategy, TradeExecution['reason']> = {
  XS_FLOW: 'XS_FLOW_ENTRY',
  XS_ALPHA: 'XS_ALPHA_ENTRY',
  SCALP_1H: 'SCALP_1H_ENTRY',
  SMC: 'SMC_ENTRY',
};

/** Strategy-specific minimum cooldown parity with backtest (XS: 1h, SCALP_1H: 2h, SMC: 8h). */
const STRATEGY_MIN_COOLDOWN_MINUTES: Record<AutoStrategy, number> = {
  XS_FLOW: 60,
  XS_ALPHA: 60,
  SCALP_1H: 120,
  SMC: 480,
};

/**
 * Steps exits for a live position without phantom trailing stop-outs:
 *  1. Runs `stepExit(pos, bar)` strictly ONCE per newly CLOSED post-entry 1H bar (`bar.time > pos.lastProcessedBarTime`),
 *     updating `pos.lastProcessedBarTime` chronologically (100% backtest parity).
 *  2. If still open, checks ONLY hard `stopLossPrice` / `takeProfitPrice` against current `livePrice`
 *     (never replaying an unclosed bar's historical high/low against an already-ratcheted trailing stop).
 */
export function evaluatePositionExits(
  pos: Position,
  c1h: Candle[],
  livePrice: number,
  nowSec: number
): ExitEvent[] {
  const openedSec = Math.floor(new Date(pos.openedAt).getTime() / 1000);
  const lastProcessed = pos.lastProcessedBarTime ?? 0;
  const closedPostEntryBars = Number.isFinite(openedSec)
    ? c1h
        .slice(-24)
        .filter(
          (bar) =>
            bar.time >= openedSec &&
            bar.time + 3600 <= nowSec &&
            bar.time > lastProcessed
        )
        .sort((a, b) => a.time - b.time)
    : [];

  const events: ExitEvent[] = [];
  for (const bar of closedPostEntryBars) {
    const barEvents = stepExit(pos, bar);
    pos.lastProcessedBarTime = bar.time;
    for (const ev of barEvents) {
      events.push(ev);
      if (ev.fraction >= 1) return events;
    }
  }

  if (Number.isFinite(livePrice) && livePrice > 0) {
    const stopKind: ExitKind =
      pos.stopKind === 'breakeven'
        ? 'BREAKEVEN_STOP'
        : pos.stopKind === 'trail'
          ? 'TRAILING_STOP'
          : 'STOP_LOSS';
    if (pos.side === 'SHORT') {
      if (livePrice >= pos.stopLossPrice) {
        events.push({ kind: stopKind, price: livePrice, fraction: 1 });
      } else if (livePrice <= pos.takeProfitPrice) {
        events.push({ kind: 'TAKE_PROFIT', price: livePrice, fraction: 1 });
      }
    } else {
      if (livePrice <= pos.stopLossPrice) {
        events.push({ kind: stopKind, price: livePrice, fraction: 1 });
      } else if (livePrice >= pos.takeProfitPrice) {
        events.push({ kind: 'TAKE_PROFIT', price: livePrice, fraction: 1 });
      }
    }
  }

  return events;
}

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  initialCapital: 50000,
  capitalPerStrategy: 12500,
  enableXsFlowEngine: true,
  enableXsAlphaEngine: true,
  enableScalpEngine: true,
  enableSmcEngine: true,
  autoDisableLosers: true,
  requireUptrendRegime: true,
  riskPerTradePct: 0.01,
  maxPositionPct: 0.25,
  surgePositionPct: 0.1,
  maxOpenPositions: 8,
  maxStrategiesPerSymbol: 2,
  maxCryptoPositionsPerStrategy: 8,
  maxSameDirectionPerStrategy: 8,
  notificationsEnabled: true,
  notifyOnEntry: true,
  notifyOnExit: true,
  notifyDailySummary: true,
  stopLossPct: 0.04,
  surgeStopLossPct: 0.022,
  takeProfitPct: 0.08,
  partialTakeProfitPct: 0.018,
  trailingStopPct: 0.025,
  surgeTrailingPct: 0.012,
  dailyLossLimitPct: 0.05,
  minCompositeScore: 28,
  minSurgeScore: 62,
  cooldownMinutes: 60,
  scanIntervalSeconds: 15,
  slippageBps: 5,
  feeBps: 10,
};

function nowIso(): string {
  return new Date().toISOString();
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function hktDateKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

function clampInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function pruneLastEntryBar(map?: Record<string, number>): Record<string, number> {
  if (!map || typeof map !== 'object') return {};
  const cutoffSec = Math.floor(Date.now() / 1000) - RETENTION_7D_SEC;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(map)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= cutoffSec) {
      out[k] = v;
    }
  }
  return out;
}

function pruneCooldownMap(map?: Record<string, number>): Record<string, number> {
  if (!map || typeof map !== 'object') return {};
  const nowMs = Date.now();
  const minMs = nowMs - RETENTION_7D_MS;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(map)) {
    // Keep only active cooldowns (and drop anything expired or older than 7 days)
    if (typeof v === 'number' && Number.isFinite(v) && v > nowMs && v >= minMs) {
      out[k] = v;
    }
  }
  return out;
}

function createInitialAlertStatus(prev?: Partial<AlertStatus>): AlertStatus {
  const caps = getAlertCapabilities();
  return {
    telegramConfigured: caps.telegramConfigured,
    discordConfigured: caps.discordConfigured,
    lastSentAt: prev?.lastSentAt ?? null,
    lastError: prev?.lastError ?? null,
    sentCount: typeof prev?.sentCount === 'number' ? prev.sentCount : 0,
  };
}

function strategyEnabled(cfg: RiskConfig, s: AutoStrategy): boolean {
  switch (s) {
    case 'XS_FLOW':
      return cfg.enableXsFlowEngine;
    case 'XS_ALPHA':
      return cfg.enableXsAlphaEngine;
    case 'SCALP_1H':
      return cfg.enableScalpEngine;
    case 'SMC':
      return cfg.enableSmcEngine;
  }
}

function createBook(strategy: AutoStrategy, capital: number, enabled: boolean): StrategyBook {
  return {
    strategy,
    label: STRATEGY_LABELS[strategy],
    enabled,
    autoPaused: false,
    initialCapital: capital,
    cash: capital,
    equity: capital,
    realizedPnl: 0,
    unrealizedPnl: 0,
    totalPnl: 0,
    totalPnlPct: 0,
    trades: 0,
    wins: 0,
    losses: 0,
    winRate: 0,
    grossProfit: 0,
    grossLoss: 0,
    profitFactor: 0,
    peakEquity: capital,
    maxDrawdownPct: 0,
    openPositions: 0,
  };
}

function createInitialAgents(): DeskState['agents'] {
  const ts = nowIso();
  const mk = (role: AgentRole, label: string, lastAction: string, metric: string, status: DeskState['agents'][AgentRole]['status'] = 'idle') => ({
    role,
    label,
    status,
    lastAction,
    metric,
    updatedAt: ts,
  });
  return {
    scanner: mk('scanner', 'Market Scanner', `Awaiting 24/7 1H/4H/1D sweep (${WATCHLIST.length} crypto)`, '0 symbols'),
    news: mk('news', 'News Catalyst', 'Ready to parse live crypto & macro feeds', '0 headlines'),
    brain: mk('brain', 'AI Strategy Arena', '4 引擎快打：截面資金流 / 去Beta Alpha / 短線狙擊v2 / SMC快打v2', '0 setups'),
    risk: mk('risk', 'Risk Guard', '每筆冒 1.0% 風險 · 36h限時＋AI新聞否決＋不達標自動暫停', '-5.0% daily cap', 'active'),
    executor: mk('executor', 'Order Executor', 'Paper broker connected (動態高精度撮合)', '0 fills'),
  };
}

function createInitialState(cfg: RiskConfig = DEFAULT_RISK_CONFIG): DeskState {
  const ts = Math.floor(Date.now() / 1000);
  const books = Object.fromEntries(
    AUTO_STRATEGIES.map((s) => [s, createBook(s, cfg.capitalPerStrategy, strategyEnabled(cfg, s))])
  ) as Record<AutoStrategy, StrategyBook>;
  const total = cfg.capitalPerStrategy * AUTO_STRATEGIES.length;
  const llmProvider = process.env.GEMINI_API_KEY ? 'Gemini' : process.env.OPENAI_API_KEY ? 'OpenAI' : null;

  return {
    schemaVersion: SCHEMA_VERSION,
    running: true,
    brokerMode: 'paper',
    llmEnabled: Boolean(llmProvider),
    llmProvider,
    circuitBreakerTripped: false,
    cycleCount: 0,
    lastCycleAt: null,
    cash: total,
    equity: total,
    initialCapital: total,
    totalPnl: 0,
    totalPnlPct: 0,
    realizedPnl: 0,
    unrealizedPnl: 0,
    dailyKey: todayKey(),
    dailyStartEquity: total,
    dailyPnlPct: 0,
    winCount: 0,
    lossCount: 0,
    winRate: 0,
    riskConfig: { ...cfg, initialCapital: total },
    books,
    backtest: null,
    agents: createInitialAgents(),
    markets: [],
    positions: [],
    trades: [],
    news: [],
    logs: [
      {
        id: crypto.randomUUID().slice(0, 8),
        timestamp: nowIso(),
        agent: 'brain',
        level: 'info',
        message: `Strategy Arena 啟動：${AUTO_STRATEGIES.length} 個策略各自 $${cfg.capitalPerStrategy.toLocaleString()} 模擬本金，每筆冒 ${(cfg.riskPerTradePct * 100).toFixed(1)}% 風險。`,
      },
    ],
    equityCurve: [{ time: ts, equity: total, cash: total, realizedPnl: 0 }],
    alerts: createInitialAlertStatus(),
    lastEntryBar: {},
    cooldownUntilMap: {},
    lastDailySummaryDate: hktDateKey(),
  };
}

export class TradingEngine {
  private state: DeskState;
  private timer: NodeJS.Timeout | null = null;
  private backtestTimer: NodeJS.Timeout | null = null;
  private isCycling = false;
  private isCyclingSince = 0;
  private backtestRunning = false;
  private backtestRunningSince = 0;
  private lastNewsFetchAt = 0;
  private listeners = new Set<(state: DeskState) => void>();

  constructor() {
    this.state = this.loadState();
    this.refreshLlmFlags();
    this.refreshAlertFlags();
  }

  private refreshLlmFlags() {
    const llmProvider = process.env.GEMINI_API_KEY?.trim()
      ? 'Gemini'
      : process.env.OPENAI_API_KEY?.trim()
        ? 'OpenAI'
        : null;
    this.state.llmEnabled = Boolean(llmProvider);
    this.state.llmProvider = llmProvider;
  }

  private refreshAlertFlags() {
    this.state.alerts = createInitialAlertStatus(this.state.alerts);
  }

  private hydrate(parsed: DeskState | null): DeskState {
    if (parsed?.schemaVersion === SCHEMA_VERSION && parsed.books) {
      const mergedRisk: RiskConfig = { ...DEFAULT_RISK_CONFIG };
      for (const [k, v] of Object.entries(parsed.riskConfig ?? {})) {
        if (v !== undefined) {
          (mergedRisk as unknown as Record<string, unknown>)[k] = v;
        }
      }
      parsed.riskConfig = mergedRisk;
      parsed.alerts = createInitialAlertStatus(parsed.alerts);
      parsed.lastEntryBar = pruneLastEntryBar(parsed.lastEntryBar);
      parsed.cooldownUntilMap = pruneCooldownMap(parsed.cooldownUntilMap);
      if (!parsed.lastDailySummaryDate) {
        parsed.lastDailySummaryDate = hktDateKey();
      }
      if (parsed.backtest?.status === 'running') parsed.backtest = null;
      return parsed;
    }
    return createInitialState();
  }

  private loadState(): DeskState {
    const parsed = loadStateSync();
    const state = this.hydrate(parsed);
    if (!isCloudStorageEnabled()) state.markets = [];
    return state;
  }

  private saveState() {
    if (!isCloudStorageEnabled()) {
      saveStateSync(this.state);
    }
  }

  async syncFromStorage(): Promise<void> {
    if (!isCloudStorageEnabled()) return;
    const parsed = await loadStateAsync();
    if (parsed?.schemaVersion === SCHEMA_VERSION && parsed.books) {
      this.state = this.hydrate(parsed);
      this.refreshLlmFlags();
      this.refreshAlertFlags();
    }
  }

  async persistNow(): Promise<void> {
    await saveStateAsync(this.state);
  }

  async runCronTick(): Promise<DeskState> {
    const lockToken = await acquireLock(55);
    if (!lockToken) {
      await this.syncFromStorage();
      return this.state;
    }
    try {
      await this.syncFromStorage();
      const bt = this.state.backtest;
      const stale =
        !bt ||
        bt.status !== 'done' ||
        (bt.watchlistCount != null && bt.watchlistCount !== WATCHLIST.length) ||
        bt.symbolsTested < Math.floor(WATCHLIST.length * 0.85) ||
        Date.now() - new Date(bt.ranAt).getTime() > 12 * 60 * 60 * 1000;
      if (stale) {
        await this.runBacktestNow(bt?.range ?? '2y');
      }
      await this.runCycle(false);
      await this.persistNow();
      return this.state;
    } finally {
      await releaseLock(lockToken);
    }
  }

  private emit() {
    this.saveState();
    for (const listener of this.listeners) listener(this.state);
  }

  subscribe(listener: (state: DeskState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getState(): DeskState {
    return this.state;
  }

  private addLog(agent: AgentRole, level: AgentLogEntry['level'], message: string, symbol?: string) {
    this.state.logs = [
      { id: crypto.randomUUID().slice(0, 8), timestamp: nowIso(), agent, level, symbol, message },
      ...this.state.logs,
    ].slice(0, 160);
  }

  private setAgent(role: AgentRole, status: DeskState['agents'][AgentRole]['status'], lastAction: string, metric: string) {
    this.state.agents[role] = { ...this.state.agents[role], status, lastAction, metric, updatedAt: nowIso() };
  }

  // ---------------- lifecycle ----------------

  start() {
    this.state.running = true;
    this.scheduleNext();
    void this.runCycle(true).then(() => {
      const bt = this.state.backtest;
      const stale = !bt || bt.status !== 'done' || Date.now() - new Date(bt.ranAt).getTime() > BACKTEST_INTERVAL_MS;
      if (stale) void this.runBacktestNow();
    });
    if (!this.backtestTimer) {
      this.backtestTimer = setInterval(() => void this.runBacktestNow(), BACKTEST_INTERVAL_MS);
    }
  }

  stop() {
    this.state.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.addLog('brain', 'warn', 'Autonomous trading paused by operator.');
    this.emit();
  }

  toggleRunning(): boolean {
    if (this.state.running) this.stop();
    else this.start();
    return this.state.running;
  }

  private scheduleNext() {
    if (this.timer) clearTimeout(this.timer);
    // Never schedule background setTimeout timers on Vercel Serverless (causes frozen zombie locks)
    if (process.env.VERCEL || !this.state.running) return;
    const ms = Math.max(10, this.state.riskConfig.scanIntervalSeconds) * 1000;
    this.timer = setTimeout(() => void this.runCycle(false), ms);
  }

  updateRiskConfig(patch: Partial<RiskConfig>): DeskState {
    const sanitized: Partial<RiskConfig> = { ...patch };
    const maxOpen = clampInt(patch.maxOpenPositions, 1, 20);
    if (maxOpen !== undefined) sanitized.maxOpenPositions = maxOpen;
    const maxStratPerSym = clampInt(patch.maxStrategiesPerSymbol, 1, 4);
    if (maxStratPerSym !== undefined) sanitized.maxStrategiesPerSymbol = maxStratPerSym;
    const maxCrypto = clampInt(patch.maxCryptoPositionsPerStrategy, 1, 20);
    if (maxCrypto !== undefined) sanitized.maxCryptoPositionsPerStrategy = maxCrypto;
    const maxSameDir = clampInt(patch.maxSameDirectionPerStrategy, 2, 20);
    if (maxSameDir !== undefined) sanitized.maxSameDirectionPerStrategy = maxSameDir;

    this.state.riskConfig = { ...this.state.riskConfig, ...sanitized };
    for (const s of AUTO_STRATEGIES) {
      this.state.books[s].enabled = strategyEnabled(this.state.riskConfig, s);
    }
    this.updateAutoPause();
    this.addLog('risk', 'info', 'Strategy & risk configuration updated by operator.');
    this.scheduleNext();
    this.emit();
    return this.state;
  }

  private async dispatchAlert(
    title: string,
    body: string,
    level: AlertLevel,
    force = false
  ): Promise<{ ok: boolean; sentTo: string[]; error?: string }> {
    this.refreshAlertFlags();
    const alerts = this.state.alerts!;
    if (!alerts.telegramConfigured && !alerts.discordConfigured) {
      return { ok: false, sentTo: [], error: '未設定 Telegram 或 Discord 通知渠道' };
    }
    if (!force && this.state.riskConfig.notificationsEnabled === false) {
      return { ok: false, sentTo: [], error: '通知已關閉' };
    }
    try {
      const res = await sendAlert(title, body, level);
      if (res.ok) {
        alerts.lastSentAt = nowIso();
        alerts.sentCount += 1;
        alerts.lastError = res.error ?? null;
      } else {
        alerts.lastError = res.error ?? '通知發送失敗';
      }
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '通知發送異常';
      alerts.lastError = msg;
      return { ok: false, sentTo: [], error: msg };
    }
  }

  async sendTestAlert(): Promise<{ ok: boolean; message: string; alerts: AlertStatus }> {
    this.refreshAlertFlags();
    const alerts = this.state.alerts!;
    if (!alerts.telegramConfigured && !alerts.discordConfigured) {
      return {
        ok: false,
        message: '尚未設定 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID 或 DISCORD_WEBHOOK_URL 環境變數',
        alerts,
      };
    }
    const payload = formatTestAlert(this.state);
    const res = await this.dispatchAlert(payload.title, payload.body, payload.level, true);
    const message = res.ok
      ? `測試通知已發送至 ${res.sentTo.join('、')}${res.error ? `（部分異常：${res.error}）` : ''}`
      : `測試通知發送失敗：${res.error ?? '未知錯誤'}`;
    this.addLog('executor', res.ok ? 'info' : 'warn', message);
    this.emit();
    return { ok: res.ok, message, alerts: this.state.alerts! };
  }

  resetAccount(capitalPerStrategy?: number): DeskState {
    const cap = capitalPerStrategy && capitalPerStrategy >= 100 ? capitalPerStrategy : this.state.riskConfig.capitalPerStrategy;
    const keep = {
      running: this.state.running,
      markets: this.state.markets,
      news: this.state.news,
      backtest: this.state.backtest,
      alerts: createInitialAlertStatus(this.state.alerts),
      lastDailySummaryDate: this.state.lastDailySummaryDate ?? hktDateKey(),
    };
    this.state = createInitialState({ ...this.state.riskConfig, capitalPerStrategy: cap });
    Object.assign(this.state, keep);
    this.state.lastEntryBar = {};
    this.state.cooldownUntilMap = {};
    this.updateAutoPause();
    this.addLog('executor', 'info', `Paper accounts reset: ${AUTO_STRATEGIES.length} × $${cap.toLocaleString()}.`);
    this.emit();
    return this.state;
  }

  // ---------------- backtest & auto-pause ----------------

  async runBacktestNow(range?: BacktestRange): Promise<DeskState> {
    if (this.backtestRunning && Date.now() - this.backtestRunningSince < 55_000) return this.state;
    this.backtestRunning = true;
    this.backtestRunningSince = Date.now();
    const prev = this.state.backtest;
    const targetRange: BacktestRange = range ?? prev?.range ?? '2y';
    this.state.backtest = {
      status: 'running',
      range: targetRange,
      ranAt: nowIso(),
      periodFrom: prev?.periodFrom ?? null,
      periodTo: prev?.periodTo ?? null,
      symbolsTested: prev?.symbolsTested ?? 0,
      barsTested: prev?.barsTested ?? 0,
      capitalPerStrategy: this.state.riskConfig.capitalPerStrategy,
      riskPerTradePct: this.state.riskConfig.riskPerTradePct,
      results: prev?.results ?? {},
      notes: prev?.notes ?? [],
    };
    this.addLog('brain', 'info', `開始 ${targetRange.toUpperCase()} 歷史回測：下載全市場 1H/4H/1D K 線並回放 ${AUTO_STRATEGIES.length} 個雙向策略...`);
    this.emit();

    try {
      const report = await runBacktest(this.state.riskConfig, targetRange);
      this.state.backtest = report;
      const ranking = AUTO_STRATEGIES.map((s) => report.results[s])
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
        .sort((a, b) => b.netPnl - a.netPnl)
        .map((r) => `${STRATEGY_LABELS[r.strategy]} ${r.netPnlPct >= 0 ? '+' : ''}${r.netPnlPct}% (PF ${r.profitFactor}, ${r.trades} 筆)`);
      this.addLog('brain', 'signal', `回測完成（${report.symbolsTested} 個市場）：${ranking.join(' ｜ ')}`);
      this.updateAutoPause();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.backtest = { ...this.state.backtest!, status: 'error', error: msg };
      this.addLog('brain', 'error', `回測失敗：${msg}`);
    } finally {
      this.backtestRunning = false;
      this.backtestRunningSince = 0;
      this.emit();
    }
    return this.state;
  }

  private updateAutoPause() {
    const cfg = this.state.riskConfig;
    const bt = this.state.backtest?.status === 'done' ? this.state.backtest : null;

    for (const s of AUTO_STRATEGIES) {
      const book = this.state.books[s];
      const wasPaused = book.autoPaused;
      let paused = false;
      let reason: string | undefined;

      if (cfg.autoDisableLosers) {
        const r = bt?.portfolioResults?.[s] ?? bt?.results[s];
        if (r && !isStrategyQualified(r)) {
          paused = true;
          if (r.trades < 15) {
            reason = `回測樣本不足（僅 ${r.trades} 筆，需 ≥ 15 筆）`;
          } else if (r.profitFactor < 1.2 || r.netPnl <= 0) {
            reason = `回測未達標（PF ${r.profitFactor}，${r.netPnlPct}%）`;
          } else {
            reason = `樣本外 OOS 未達標（OOS PF ${r.oosProfitFactor}，${r.oosNetPnlPct}%）`;
          }
        }
        const closed = book.wins + book.losses;
        if (closed >= 10 && book.profitFactor < 0.9) {
          paused = true;
          reason = `模擬實盤輸錢（${closed} 筆，PF ${book.profitFactor}）`;
        }
      }

      book.autoPaused = paused;
      book.pauseReason = reason;
      if (paused && !wasPaused) {
        this.addLog('risk', 'warn', `自動暫停 ${book.label}：${reason}（持倉照常管理，唔再開新倉）`);
      } else if (!paused && wasPaused) {
        this.addLog('risk', 'info', `恢復 ${book.label} 開新倉`);
      }
    }
  }

  // ---------------- accounting ----------------

  private recompute(marketMap: Map<string, MarketSnapshot>) {
    for (const pos of this.state.positions) {
      const m = marketMap.get(pos.symbol);
      if (m && m.price > 0) pos.currentPrice = m.price;
      const currentNotional = pos.currentPrice * pos.quantity;
      pos.marketValue = Number(currentNotional.toFixed(2));
      const entryFeeRemaining = pos.margin - pos.entryNotional;
      if (pos.side === 'LONG') {
        pos.unrealizedPnl = Number((currentNotional - pos.margin).toFixed(2));
      } else {
        pos.unrealizedPnl = Number((pos.entryNotional - currentNotional - entryFeeRemaining).toFixed(2));
      }
      pos.unrealizedPnlPct = pos.margin > 0 ? Number(((pos.unrealizedPnl / pos.margin) * 100).toFixed(2)) : 0;
    }

    let cash = 0;
    let equity = 0;
    let realized = 0;
    let unrealized = 0;
    let wins = 0;
    let losses = 0;
    let initial = 0;

    for (const s of AUTO_STRATEGIES) {
      const book = this.state.books[s];
      const mine = this.state.positions.filter((p) => p.strategy === s);
      const totalMargin = mine.reduce((a, p) => a + p.margin, 0);
      book.unrealizedPnl = Number(mine.reduce((a, p) => a + p.unrealizedPnl, 0).toFixed(2));
      // Invariant: cash + totalMargin + unrealizedPnl === initialCapital + realizedPnl + unrealizedPnl === equity
      book.equity = Number((book.cash + totalMargin + book.unrealizedPnl).toFixed(2));
      book.totalPnl = Number((book.equity - book.initialCapital).toFixed(2));
      book.totalPnlPct = Number(((book.totalPnl / book.initialCapital) * 100).toFixed(2));
      book.peakEquity = Math.max(book.peakEquity, book.equity);
      const dd = book.peakEquity > 0 ? ((book.peakEquity - book.equity) / book.peakEquity) * 100 : 0;
      book.maxDrawdownPct = Number(Math.max(book.maxDrawdownPct, dd).toFixed(2));
      book.openPositions = mine.length;
      const closed = book.wins + book.losses;
      book.winRate = closed ? Number(((book.wins / closed) * 100).toFixed(1)) : 0;
      book.profitFactor =
        book.grossLoss > 0 ? Number((book.grossProfit / book.grossLoss).toFixed(2)) : book.grossProfit > 0 ? 99 : 0;

      cash += book.cash;
      equity += book.equity;
      realized += book.realizedPnl;
      unrealized += book.unrealizedPnl;
      wins += book.wins;
      losses += book.losses;
      initial += book.initialCapital;
    }

    this.state.cash = Number(cash.toFixed(2));
    this.state.equity = Number(equity.toFixed(2));
    this.state.initialCapital = initial;
    this.state.riskConfig.initialCapital = initial;
    this.state.realizedPnl = Number(realized.toFixed(2));
    this.state.unrealizedPnl = Number(unrealized.toFixed(2));
    this.state.totalPnl = Number((equity - initial).toFixed(2));
    this.state.totalPnlPct = initial > 0 ? Number((((equity - initial) / initial) * 100).toFixed(2)) : 0;
    this.state.winCount = wins;
    this.state.lossCount = losses;
    this.state.winRate = wins + losses ? Number(((wins / (wins + losses)) * 100).toFixed(1)) : 0;
    this.state.dailyPnlPct =
      this.state.dailyStartEquity > 0
        ? Number((((equity - this.state.dailyStartEquity) / this.state.dailyStartEquity) * 100).toFixed(2))
        : 0;

    const ts = Math.floor(Date.now() / 1000);
    const last = this.state.equityCurve[this.state.equityCurve.length - 1];
    if (!last || ts - last.time >= 15) {
      this.state.equityCurve = [
        ...this.state.equityCurve,
        { time: ts, equity: this.state.equity, cash: this.state.cash, realizedPnl: this.state.realizedPnl },
      ].slice(-720);
    }
  }

  // ---------------- execution ----------------

  private async openPosition(market: MarketSnapshot, signal: EntrySignal, headline?: string): Promise<boolean> {
    const cfg = this.state.riskConfig;
    const book = this.state.books[signal.strategy];
    const price = market.price;
    const side = signal.side;
    const isLong = side === 'LONG';
    if (isLong) {
      if (!(price > signal.stop * 1.001 && price < signal.target * 0.999)) return false;
    } else {
      if (!(price < signal.stop * 0.999 && price > signal.target * 1.001)) return false;
    }
    const stopPct = isLong ? (price - signal.stop) / price : (signal.stop - price) / price;
    if (!(stopPct > 0)) return false;

    const riskAmount = book.equity * cfg.riskPerTradePct;
    const notional = Math.min(riskAmount / stopPct, book.equity * cfg.maxPositionPct, book.cash * 0.98);
    if (notional < 25) return false;

    const decimals = quantityDecimals(price, market.assetClass);
    const quantity = Number((notional / price).toFixed(decimals));
    if (quantity <= 0) return false;

    const action: TradeAction = side === 'LONG' ? 'BUY' : 'SHORT';
    const fill = await createBroker(this.state.brokerMode).execute(
      { symbol: market.symbol, assetClass: market.assetClass, action, quantity, referencePrice: price },
      cfg
    );
    if (!(fill.fillPrice > 0) || !(fill.notional >= 25)) return false;
    const totalCost = Number((fill.notional + fill.fee).toFixed(2));
    if (totalCost > book.cash) return false;
    book.cash = Number((book.cash - totalCost).toFixed(2));

    const initialStopPrice = roundPrice(signal.stop);
    const initialRiskUsd = Number((Math.abs(fill.fillPrice - signal.stop) * fill.quantity).toFixed(2));

    const position: Position = {
      id: crypto.randomUUID().slice(0, 8),
      symbol: market.symbol,
      name: market.name,
      assetClass: market.assetClass,
      side,
      strategy: signal.strategy,
      quantity: fill.quantity,
      initialQuantity: fill.quantity,
      entryPrice: fill.fillPrice,
      entryNotional: fill.notional,
      margin: totalCost,
      costBasisPerUnit: totalCost / fill.quantity,
      currentPrice: fill.fillPrice,
      highestPrice: fill.fillPrice,
      lowestPrice: fill.fillPrice,
      bestPrice: fill.fillPrice,
      stopLossPrice: initialStopPrice,
      initialStopPrice,
      initialRiskUsd,
      takeProfitPrice: roundPrice(signal.target),
      partialAt: signal.partialAt !== null ? roundPrice(signal.partialAt) : null,
      trailPct: signal.trailPct,
      trailDist: signal.trailDist != null ? roundPrice(signal.trailDist) : null,
      trailActivatePrice:
        signal.trailActivatePrice != null ? roundPrice(signal.trailActivatePrice) : null,
      maxHoldHours: signal.maxHoldHours ?? null,
      stopKind: 'initial',
      partialTaken: false,
      breakevenLocked: false,
      realizedSoFar: 0,
      marketValue: fill.notional,
      unrealizedPnl: -fill.fee,
      unrealizedPnlPct: totalCost > 0 ? Number(((-fill.fee / totalCost) * 100).toFixed(2)) : 0,
      openedAt: nowIso(),
      thesis: signal.thesis,
      catalystHeadline: headline,
    };
    this.state.positions.push(position);

    this.recordTrade({
      symbol: market.symbol,
      assetClass: market.assetClass,
      strategy: signal.strategy,
      side,
      action,
      reason: ENTRY_REASON[signal.strategy],
      quantity: fill.quantity,
      price: fill.fillPrice,
      notional: fill.notional,
      fee: fill.fee,
      initialRiskUsd: initialRiskUsd > 0 ? initialRiskUsd : undefined,
      thesis: signal.thesis,
      brokerMode: fill.brokerMode,
    });
    this.setAgent('executor', 'active', `${action} ${market.symbol} [${book.label}] @ $${formatPrice(fill.fillPrice)}`, `${this.state.trades.length} fills`);
    const trailNote =
      position.trailActivatePrice != null
        ? ` | Trail啟動 $${formatPrice(position.trailActivatePrice)}`
        : ` | TP $${formatPrice(position.takeProfitPrice)}`;
    const holdNote = position.maxHoldHours ? ` | 限時 ${position.maxHoldHours}h` : '';
    this.addLog(
      'executor',
      'trade',
      `[${book.label}] ${action} ${market.symbol} $${fill.notional.toFixed(0)} @ $${formatPrice(fill.fillPrice)} | SL $${formatPrice(position.stopLossPrice)}${trailNote}${holdNote} — ${signal.thesis}`,
      market.symbol
    );
    if (cfg.notificationsEnabled !== false && cfg.notifyOnEntry !== false) {
      const alert = formatEntryAlert(position, book.label);
      await this.dispatchAlert(alert.title, alert.body, alert.level);
    }
    return true;
  }

  /** Closes a fraction of a LONG or SHORT position; returns true if the position is fully closed. */
  private async closePortion(
    pos: Position,
    price: number,
    fraction: number,
    reason: TradeExecution['reason'],
    thesis: string
  ): Promise<boolean> {
    const decimals = quantityDecimals(price, pos.assetClass);
    const full = fraction >= 1;
    const qty = full ? pos.quantity : Number((pos.quantity * fraction).toFixed(decimals));
    if (qty <= 0) return false;

    const action: TradeAction = pos.side === 'LONG' ? 'SELL' : 'COVER';
    const fill = await createBroker(this.state.brokerMode).execute(
      { symbol: pos.symbol, assetClass: pos.assetClass, action, quantity: qty, referencePrice: price },
      this.state.riskConfig
    );

    const ratio = full ? 1 : qty / pos.quantity;
    const marginSlice = full ? pos.margin : Number((pos.margin * ratio).toFixed(2));
    const entryNotionalSlice = full ? pos.entryNotional : Number((pos.entryNotional * ratio).toFixed(2));
    const entryFeeSlice = Number((marginSlice - entryNotionalSlice).toFixed(2));

    const pnl =
      pos.side === 'LONG'
        ? Number((fill.notional - fill.fee - marginSlice).toFixed(2))
        : Number((entryNotionalSlice - fill.notional - entryFeeSlice - fill.fee).toFixed(2));
    const cashReturn = Number((marginSlice + pnl).toFixed(2));
    const pnlPct = marginSlice > 0 ? Number(((pnl / marginSlice) * 100).toFixed(2)) : 0;

    const book = pos.strategy === 'MANUAL' ? null : this.state.books[pos.strategy];
    if (book) {
      book.cash = Number((book.cash + cashReturn).toFixed(2));
      book.realizedPnl = Number((book.realizedPnl + pnl).toFixed(2));
    }
    pos.realizedSoFar = Number((pos.realizedSoFar + pnl).toFixed(2));
    pos.margin = full ? 0 : Number((pos.margin - marginSlice).toFixed(2));
    pos.entryNotional = full ? 0 : Number((pos.entryNotional - entryNotionalSlice).toFixed(2));
    pos.quantity = full ? 0 : Number((pos.quantity - qty).toFixed(decimals));

    const closedNow = full || pos.quantity <= 0;
    const rawInitialRisk =
      pos.initialRiskUsd != null && pos.initialRiskUsd > 0
        ? pos.initialRiskUsd
        : pos.initialStopPrice != null
          ? Math.abs(pos.entryPrice - pos.initialStopPrice) * pos.initialQuantity
          : 0;
    const initialRiskUsd = rawInitialRisk > 0 ? Number(rawInitialRisk.toFixed(2)) : undefined;
    const realizedForR = closedNow ? pos.realizedSoFar : pnl;
    const rMultiple =
      initialRiskUsd && initialRiskUsd > 0 ? Number((realizedForR / initialRiskUsd).toFixed(2)) : undefined;
    const openedMs = new Date(pos.openedAt).getTime();
    const holdMinutes = Number.isFinite(openedMs)
      ? Math.max(0, Math.round((Date.now() - openedMs) / 60_000))
      : undefined;

    this.recordTrade({
      symbol: pos.symbol,
      assetClass: pos.assetClass,
      strategy: pos.strategy,
      side: pos.side,
      action,
      reason,
      quantity: qty,
      price: fill.fillPrice,
      notional: fill.notional,
      fee: fill.fee,
      realizedPnl: pnl,
      realizedPnlPct: pnlPct,
      initialRiskUsd,
      rMultiple,
      holdMinutes,
      thesis,
      brokerMode: fill.brokerMode,
    });

    const label = book?.label ?? 'MANUAL';
    if (closedNow) {
      const roundTrip = pos.realizedSoFar;
      if (book) {
        book.trades += 1;
        if (roundTrip > 0) {
          book.wins += 1;
          book.grossProfit = Number((book.grossProfit + roundTrip).toFixed(2));
        } else {
          book.losses += 1;
          book.grossLoss = Number((book.grossLoss + Math.abs(roundTrip)).toFixed(2));
        }
      }
      this.state.positions = this.state.positions.filter((p) => p.id !== pos.id);
      if (!this.state.cooldownUntilMap) this.state.cooldownUntilMap = {};
      const baseCooldown = this.state.riskConfig.cooldownMinutes;
      const minStratCooldown =
        pos.strategy === 'MANUAL' ? baseCooldown : STRATEGY_MIN_COOLDOWN_MINUTES[pos.strategy];
      const cooldownMinutes = Math.max(baseCooldown, minStratCooldown);
      this.state.cooldownUntilMap[`${pos.strategy}:${pos.symbol}`] =
        Date.now() + cooldownMinutes * 60_000;
      const rNote = rMultiple != null ? ` (${rMultiple >= 0 ? '+' : ''}${rMultiple.toFixed(2)}R)` : '';
      this.addLog(
        'executor',
        'trade',
        `[${label}] ${action} 平倉 ${pos.symbol} (${pos.side}) [${reason}] @ $${formatPrice(fill.fillPrice)} | 呢單總盈虧 ${roundTrip >= 0 ? '+' : ''}$${roundTrip.toFixed(2)}${rNote}`,
        pos.symbol
      );
      if (this.state.riskConfig.notificationsEnabled !== false && this.state.riskConfig.notifyOnExit !== false) {
        const alert = formatExitAlert({
          pos,
          strategyLabel: label,
          exitPrice: fill.fillPrice,
          reason,
          pnl: roundTrip,
          pnlPct,
          rMultiple,
          isPartial: false,
        });
        await this.dispatchAlert(alert.title, alert.body, alert.level);
      }
    } else {
      this.addLog(
        'executor',
        'trade',
        `[${label}] ${action} 套現 ${Math.round(fraction * 100)}% ${pos.symbol} (${pos.side}) @ $${formatPrice(fill.fillPrice)} | ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}，止損移至保本 $${formatPrice(pos.stopLossPrice)}`,
        pos.symbol
      );
      if (this.state.riskConfig.notificationsEnabled !== false && this.state.riskConfig.notifyOnExit !== false) {
        const alert = formatExitAlert({
          pos,
          strategyLabel: label,
          exitPrice: fill.fillPrice,
          reason,
          pnl,
          pnlPct,
          rMultiple,
          isPartial: true,
        });
        await this.dispatchAlert(alert.title, alert.body, alert.level);
      }
    }
    this.setAgent(
      'executor',
      'active',
      `${closedNow ? '平倉' : '分批套現'} ${pos.symbol} (${pos.side} ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})`,
      `${this.state.trades.length} fills`
    );
    return closedNow;
  }

  private recordTrade(t: Omit<TradeExecution, 'id' | 'timestamp'>) {
    this.state.trades = [{ ...t, id: crypto.randomUUID().slice(0, 8), timestamp: nowIso() }, ...this.state.trades].slice(0, 500);
  }

  async manualClose(positionId: string): Promise<DeskState> {
    const pos = this.state.positions.find((p) => p.id === positionId);
    if (!pos) throw new Error('Position not found.');
    const market = this.state.markets.find((m) => m.symbol === pos.symbol);
    await this.closePortion(pos, market?.price ?? pos.currentPrice, 1, 'MANUAL', 'Closed manually by operator');
    this.recompute(new Map(this.state.markets.map((m) => [m.symbol, m])));
    this.emit();
    return this.state;
  }

  // ---------------- main cycle ----------------

  private stripUnclosed(
    candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>,
    closeAfterSec: number,
    nowSec = Math.floor(Date.now() / 1000)
  ) {
    if (candles.length < 2) return candles;
    const last = candles[candles.length - 1];
    if (nowSec < last.time + closeAfterSec) {
      return candles.slice(0, -1);
    }
    return candles;
  }

  private buildContext(
    m: MarketSnapshot,
    closedBarsOnly = false,
    nowSec = Math.floor(Date.now() / 1000)
  ): StrategyContext | null {
    const cached = getCachedCandles(m.symbol);
    const c15 = cached.c15;
    const c1h = closedBarsOnly ? this.stripUnclosed(cached.c1h, 3600, nowSec) : cached.c1h;
    const c4h = closedBarsOnly ? this.stripUnclosed(cached.c4h, 14400, nowSec) : cached.c4h;
    // Crypto 1D closes at open+86400s; US stock 1D opens 09:30 NY and closes 16:00 NY (+23400s)
    const dailyDuration = m.assetClass === 'crypto' ? 86400 : 23400;
    const c1d = closedBarsOnly ? this.stripUnclosed(cached.c1d, dailyDuration, nowSec) : cached.c1d;
    if (c15.length < 40 && c1h.length < 40 && c4h.length < 20 && c1d.length < 40) return null;
    return {
      symbol: m.symbol,
      assetClass: m.assetClass,
      c15,
      c1h,
      c4h,
      c1d,
      price: m.price,
      change24hPct: m.change24hPct,
      newsScore: m.newsScore,
      config: this.state.riskConfig,
    };
  }

  async runCycle(forceNews = false): Promise<DeskState> {
    if (this.isCycling && Date.now() - this.isCyclingSince < 55_000) return this.state;
    this.isCycling = true;
    this.isCyclingSince = Date.now();

    try {
      this.refreshLlmFlags();
      this.refreshAlertFlags();
      const cfg = this.state.riskConfig;
      this.state.lastEntryBar = pruneLastEntryBar(this.state.lastEntryBar);
      this.state.cooldownUntilMap = pruneCooldownMap(this.state.cooldownUntilMap);

      // Daily summary dispatch on HKT day rollover
      const todayHkt = hktDateKey();
      if (this.state.lastDailySummaryDate && this.state.lastDailySummaryDate !== todayHkt) {
        const prevDateLabel = this.state.lastDailySummaryDate;
        this.state.lastDailySummaryDate = todayHkt;
        if (cfg.notificationsEnabled !== false && cfg.notifyDailySummary !== false) {
          const summary = formatDailySummaryAlert(this.state, prevDateLabel);
          await this.dispatchAlert(summary.title, summary.body, summary.level);
        }
      } else if (!this.state.lastDailySummaryDate) {
        this.state.lastDailySummaryDate = todayHkt;
      }

      // Daily reset for the circuit breaker
      if (this.state.dailyKey !== todayKey()) {
        this.state.dailyKey = todayKey();
        this.state.dailyStartEquity = this.state.equity;
        this.state.circuitBreakerTripped = false;
        this.addLog('risk', 'info', `新交易日，每日虧損基準重設為 $${this.state.equity.toFixed(2)}`);
      }

      // 1. Markets
      this.setAgent('scanner', 'scanning', `Scanning 24/7 1H / 4H / 1D across ${WATCHLIST.length} crypto`, `${this.state.markets.length} symbols`);
      const markets = await fetchAllMarkets(cfg.minSurgeScore);
      if (markets.length === 0) {
        this.setAgent('scanner', 'error', 'Market feed temporarily unreachable', '0 symbols');
        this.addLog('scanner', 'error', 'Failed to fetch market quotes this cycle.');
        this.emit();
        return this.state;
      }
      const cycleNowSec = Math.floor(Date.now() / 1000);
      const btcClosed1d = this.stripUnclosed(getCachedCandles('BTC-USD').c1d, 86400, cycleNowSec);
      const btcMacro = btcMacroRegime(btcClosed1d);
      this.state.btcMacroBias = btcMacro;
      const btcMacroLabel = btcMacro === 'BULL' ? '多頭' : btcMacro === 'BEAR' ? '空頭' : '震盪';
      this.setAgent(
        'scanner',
        'active',
        `${markets.length} 隻 24/7 幣種掃描完成 · BTC 1D ${btcMacroLabel}`,
        `${markets.length} active`
      );

      // 2. News
      let news: NewsItem[] = this.state.news;
      if (forceNews || Date.now() - this.lastNewsFetchAt > 180_000 || news.length === 0) {
        this.setAgent('news', 'scanning', 'Parsing live financial & crypto feeds', `${news.length} items`);
        const fresh = await fetchLiveNews();
        if (fresh.length > 0) {
          news = fresh;
          this.state.news = news;
          this.lastNewsFetchAt = Date.now();
          const bull = news.filter((n) => n.sentiment === 'bullish').length;
          const bear = news.filter((n) => n.sentiment === 'bearish').length;
          this.setAgent('news', 'active', `${bull} bullish / ${bear} bearish catalysts`, `${news.length} headlines`);
        }
      }
      const newsBySymbol = new Map<string, { score: number; top?: NewsItem }>();
      for (const item of news) {
        for (const sym of item.symbols) {
          const prev = newsBySymbol.get(sym) ?? { score: 0 };
          const top = !prev.top || Math.abs(item.impactScore) > Math.abs(prev.top.impactScore) ? item : prev.top;
          newsBySymbol.set(sym, { score: Math.max(-100, Math.min(100, prev.score + item.impactScore)), top });
        }
      }
      for (const m of markets) {
        m.newsScore = Math.round(newsBySymbol.get(m.symbol)?.score ?? 0);
        const newsW = Math.abs(m.newsScore) >= 25 ? 0.5 : 0.3;
        m.compositeScore = Math.max(-100, Math.min(100, Math.round(m.momentumScore * (1 - newsW) + m.newsScore * newsW)));
      }

      const marketMap = new Map(markets.map((m) => [m.symbol, m]));
      this.recompute(marketMap);

      // 3. Exits (shared exit manager — closed 1H bar stepping once per bar + live hard SL/TP check)
      for (const pos of [...this.state.positions]) {
        const m = marketMap.get(pos.symbol);
        if (!m || !m.marketOpen) continue; // don't fill stocks on stale after-hours prices
        const cached1h = getCachedCandles(pos.symbol)?.c1h ?? [];
        const events = evaluatePositionExits(pos, cached1h, m.price, cycleNowSec);
        let closed = false;
        for (const ev of events) {
          const thesis =
            ev.kind === 'PARTIAL_TAKE_PROFIT'
              ? '到達 1R / 套現門檻：先賣 50%，餘倉止損移至保本'
              : ev.kind === 'TAKE_PROFIT'
                ? '到達目標價，全數套現'
                : ev.kind === 'TRAILING_STOP'
                  ? '移動止盈觸發，鎖住利潤'
                  : ev.kind === 'BREAKEVEN_STOP'
                    ? '回落保本位離場（已套現一半）'
                    : '觸發止損';
          closed = await this.closePortion(pos, ev.price, ev.fraction, ev.kind, thesis);
          if (closed) break;
        }
        if (!closed && pos.maxHoldHours && pos.maxHoldHours > 0) {
          const openedMs = new Date(pos.openedAt).getTime();
          if (Number.isFinite(openedMs) && Date.now() - openedMs >= pos.maxHoldHours * 3600_000) {
            closed = await this.closePortion(
              pos,
              m.price,
              1,
              'TIME_EXIT',
              `到達 ${pos.maxHoldHours}h 限時平倉，釋放資金週轉`
            );
          }
        }
        if (!closed && newsShockExit(m.newsScore, pos.side)) {
          await this.closePortion(
            pos,
            m.price,
            1,
            'SIGNAL_EXIT',
            `突發重大反向新聞衝擊（News ${m.newsScore >= 0 ? '+' : ''}${m.newsScore}），主動離場避險`
          );
        }
      }
      this.recompute(marketMap);

      // 4. Circuit breaker
      const dailyLimitPct = cfg.dailyLossLimitPct * 100;
      if (this.state.dailyPnlPct <= -dailyLimitPct) {
        const newlyTripped = !this.state.circuitBreakerTripped;
        if (newlyTripped) {
          this.addLog('risk', 'warn', `每日虧損熔斷：${this.state.dailyPnlPct}%（上限 -${dailyLimitPct.toFixed(1)}%）`);
        }
        this.state.circuitBreakerTripped = true;
        this.state.circuitBreakerReason = `今日 ${this.state.dailyPnlPct}% 觸及 -${dailyLimitPct.toFixed(1)}% 上限`;
        if (newlyTripped && cfg.notificationsEnabled !== false) {
          const alert = formatCircuitBreakerAlert(this.state.dailyPnlPct, dailyLimitPct, this.state.equity);
          await this.dispatchAlert(alert.title, alert.body, alert.level);
        }
      } else {
        this.state.circuitBreakerTripped = false;
        this.state.circuitBreakerReason = undefined;
      }

      // 5. Auto-pause losing strategies
      this.updateAutoPause();
      const activeBooks = AUTO_STRATEGIES.filter((s) => this.state.books[s].enabled && !this.state.books[s].autoPaused);
      this.setAgent(
        'risk',
        this.state.circuitBreakerTripped ? 'blocked' : 'active',
        this.state.circuitBreakerTripped
          ? this.state.circuitBreakerReason ?? '熔斷'
          : `${activeBooks.length}/${AUTO_STRATEGIES.length} 策略可開倉 · 今日 ${this.state.dailyPnlPct >= 0 ? '+' : ''}${this.state.dailyPnlPct}%`,
        `-${dailyLimitPct.toFixed(1)}% daily cap`
      );

      // 6. Entries — 2 Cross-Sectional AI Engines (40-coin matrix) + 2 Amplified Fast Engines
      const signalCount: Record<AutoStrategy, number> = {
        XS_FLOW: 0,
        XS_ALPHA: 0,
        SCALP_1H: 0,
        SMC: 0,
      };
      const plans: Array<{
        market: MarketSnapshot;
        signal: EntrySignal;
        signalBarTime: number;
        priorityScore: number;
      }> = [];

      const nowMs = Date.now();
      const btcBearConfirmed = btcMacro === 'BEAR';

      // 6a. Evaluate Cross-Sectional AI Matrix across strictly CLOSED 1H candles of all coins
      const closed1hSeries = markets.map((m) => ({
        symbol: m.symbol,
        c1h: this.stripUnclosed(getCachedCandles(m.symbol).c1h, 3600, cycleNowSec),
      }));
      const xsLive = evaluateCrossSectionalLive(closed1hSeries);
      if (xsLive) {
        this.state.marketBreadth50 = Number(xsLive.breadth50.toFixed(3));
        for (const m of markets) {
          m.xs = xsLive.snapshots.get(m.symbol);
        }
      }

      const xsSignalsBySym = new Map<string, Array<{ signal: EntrySignal; score: number }>>();
      if (xsLive) {
        for (const item of xsLive.signals) {
          const arr = xsSignalsBySym.get(item.symbol) ?? [];
          arr.push({ signal: item.signal, score: item.score });
          xsSignalsBySym.set(item.symbol, arr);
        }
      }

      for (const m of markets) {
        m.activeSignals = [];
        const ctx = this.buildContext(m, true, cycleNowSec);
        // Refresh scalp & SMC UI diagnostics on strictly closed bars with real BTC macro state
        if (ctx) {
          const lastClosed1hClose = ctx.c1h[ctx.c1h.length - 1]?.close ?? m.price;
          const lastClosed4hClose = ctx.c4h[ctx.c4h.length - 1]?.close ?? m.price;
          m.scalp = analyzeScalp1h(ctx.c1h, ctx.c1d, lastClosed1hClose, btcMacro);
          m.smc = analyzeSmc(ctx.c4h, lastClosed4hClose);
        }

        let longSigCount = 0;
        let shortSigCount = 0;

        // Enqueue XS_FLOW & XS_ALPHA signals for this symbol
        const xsForSym = xsSignalsBySym.get(m.symbol) ?? [];
        for (const { signal: sig, score } of xsForSym) {
          const s = sig.strategy;
          m.activeSignals.push(s);
          if (sig.side === 'LONG') longSigCount += 1;
          else shortSigCount += 1;
          signalCount[s] += 1;
          const book = this.state.books[s];
          if (!book.enabled || book.autoPaused || !m.marketOpen) continue;
          if (sig.side === 'LONG' && m.newsScore <= -25) continue;
          if (sig.side === 'SHORT' && m.newsScore >= 25) continue;
          if (this.state.positions.some((p) => p.strategy === s && p.symbol === m.symbol)) continue;
          const key = `${s}:${m.symbol}`;
          const barTime = xsLive?.signalBarTime ?? 0;
          if (barTime > 0 && this.state.lastEntryBar?.[key] === barTime) continue;
          if (nowMs < (this.state.cooldownUntilMap?.[key] ?? 0)) continue;
          plans.push({ market: m, signal: sig, signalBarTime: barTime, priorityScore: score * 15 });
        }

        // Evaluate SCALP_1H v2 & SMC v2 on strictly closed bars
        if (ctx) {
          for (const s of ['SCALP_1H', 'SMC'] as const) {
            const primaryClosed = s === 'SMC' ? ctx.c4h : ctx.c1h;
            const lastClosed = primaryClosed[primaryClosed.length - 1];
            if (!lastClosed) continue;
            // SMC parity with backtest.ts: only evaluate within the first 1H window after a 4H bar closes
            if (s === 'SMC' && cycleNowSec - (lastClosed.time + 14400) >= 3600) continue;
            const closedClose = lastClosed.close;
            const signalBarTime = lastClosed.time;
            const evalCtx: StrategyContext = {
              ...ctx,
              price: closedClose ?? ctx.price,
              btcBearConfirmed,
            };
            const sig = evaluateStrategy(s, evalCtx);
            if (!sig) continue;
            m.activeSignals.push(s);
            if (sig.side === 'LONG') longSigCount += 1;
            else shortSigCount += 1;
            signalCount[s] += 1;
            const book = this.state.books[s];
            if (!book.enabled || book.autoPaused || !m.marketOpen) continue;
            if (sig.side === 'LONG' && m.newsScore <= -25) continue;
            if (sig.side === 'SHORT' && m.newsScore >= 25) continue;
            if (this.state.positions.some((p) => p.strategy === s && p.symbol === m.symbol)) continue;
            const key = `${s}:${m.symbol}`;
            if (signalBarTime > 0 && this.state.lastEntryBar?.[key] === signalBarTime) continue;
            if (nowMs < (this.state.cooldownUntilMap?.[key] ?? 0)) continue;
            plans.push({ market: m, signal: sig, signalBarTime, priorityScore: 0 });
          }
        }

        if (longSigCount > 0 && longSigCount >= shortSigCount) m.signal = 'STRONG_BUY';
        else if (shortSigCount > 0) m.signal = 'STRONG_SELL';
        else if (m.compositeScore >= cfg.minCompositeScore) m.signal = 'BUY';
        else if (m.compositeScore <= -42) m.signal = 'STRONG_SELL';
        else if (m.compositeScore <= -24) m.signal = 'SELL';
        else m.signal = 'NEUTRAL';
      }

      // Compute signal quality priorityScore combining AI Z-score, volumeRatio, aligned newsScore, momentum, and confluence
      for (const plan of plans) {
        const m = plan.market;
        const volComponent = Math.min(3, Math.max(0, Number.isFinite(m.volumeRatio) ? m.volumeRatio : 1)) * 10;
        const alignedNews = plan.signal.side === 'LONG' ? m.newsScore : -m.newsScore;
        const newsComponent = alignedNews * 0.35;
        const momentumComponent = Math.abs(m.momentumScore) * 0.25;
        const confluenceComponent = m.activeSignals.length * 15;
        plan.priorityScore = Number(
          (plan.priorityScore + volComponent + newsComponent + momentumComponent + confluenceComponent).toFixed(2)
        );
      }
      plans.sort((a, b) => b.priorityScore - a.priorityScore);

      markets.sort(
        (a, b) =>
          b.activeSignals.length * 40 +
          Math.abs(b.xs?.compZ ?? 0) * 6 +
          b.compositeScore -
          (a.activeSignals.length * 40 + Math.abs(a.xs?.compZ ?? 0) * 6 + a.compositeScore)
      );
      this.state.markets = markets;

      const brPct = Math.round((this.state.marketBreadth50 ?? 0.5) * 100);
      this.setAgent(
        'brain',
        'active',
        `廣度 ${brPct}% · 資金流 ${signalCount.XS_FLOW} · Alpha ${signalCount.XS_ALPHA} · 短線 ${signalCount.SCALP_1H} · SMC ${signalCount.SMC}`,
        `${plans.length} 可執行`
      );

      if (this.state.running && !this.state.circuitBreakerTripped) {
        const maxStratPerSym = cfg.maxStrategiesPerSymbol ?? 2;
        const maxCryptoPerStrat = cfg.maxCryptoPositionsPerStrategy ?? cfg.maxOpenPositions;
        const maxSameDirPerStrat = cfg.maxSameDirectionPerStrategy ?? cfg.maxOpenPositions;
        let skippedSameSymbol = 0;
        let skippedCryptoCap = 0;
        let skippedDirCap = 0;

        for (const plan of plans) {
          const strat = plan.signal.strategy;
          const book = this.state.books[strat];
          const stratPositions = this.state.positions.filter((p) => p.strategy === strat);
          if (stratPositions.length >= cfg.maxOpenPositions) continue;

          // Cross-strategy same-symbol cap
          const sameSymbolCount = this.state.positions.filter((p) => p.symbol === plan.market.symbol).length;
          if (sameSymbolCount >= maxStratPerSym) {
            skippedSameSymbol += 1;
            continue;
          }

          // Crypto concentration cap per strategy
          if (plan.market.assetClass === 'crypto') {
            const cryptoCount = stratPositions.filter((p) => p.assetClass === 'crypto').length;
            if (cryptoCount >= maxCryptoPerStrat) {
              skippedCryptoCap += 1;
              continue;
            }
          }

          // Directional concentration cap per strategy
          const sameDirCount = stratPositions.filter((p) => p.side === plan.signal.side).length;
          if (sameDirCount >= maxSameDirPerStrat) {
            skippedDirCap += 1;
            continue;
          }

          this.addLog(
            'brain',
            'signal',
            `[${book.label}] 批准 ${plan.market.symbol}（品質分 ${plan.priorityScore.toFixed(0)}）— ${plan.signal.thesis}`,
            plan.market.symbol
          );
          const opened = await this.openPosition(
            plan.market,
            plan.signal,
            newsBySymbol.get(plan.market.symbol)?.top?.title
          );
          if (opened && plan.signalBarTime > 0) {
            if (!this.state.lastEntryBar) this.state.lastEntryBar = {};
            this.state.lastEntryBar[`${strat}:${plan.market.symbol}`] = plan.signalBarTime;
          }
        }

        const totalGuarded = skippedSameSymbol + skippedCryptoCap + skippedDirCap;
        if (totalGuarded > 0) {
          const parts: string[] = [];
          if (skippedSameSymbol > 0) parts.push(`同標的上限 ${skippedSameSymbol}`);
          if (skippedCryptoCap > 0) parts.push(`Crypto 集中度 ${skippedCryptoCap}`);
          if (skippedDirCap > 0) parts.push(`單邊方向集中度 ${skippedDirCap}`);
          this.addLog('risk', 'info', `風控集中度過濾略過 ${totalGuarded} 個訊號（${parts.join('、')}）`);
        }
      }

      this.recompute(marketMap);
      this.state.cycleCount += 1;
      this.state.lastCycleAt = nowIso();
      this.emit();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.addLog('brain', 'error', `Cycle error: ${msg}`);
      this.emit();
    } finally {
      this.isCycling = false;
      this.isCyclingSince = 0;
      this.scheduleNext();
    }

    return this.state;
  }
}
