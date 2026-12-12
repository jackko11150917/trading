import crypto from 'node:crypto';
import type {
  AgentLogEntry,
  AgentRole,
  AutoStrategy,
  BacktestRange,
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
import { runBacktest } from './backtest.js';
import { createBroker } from './broker.js';
import { fetchAllMarkets, getCachedCandles } from './marketFeed.js';
import { fetchLiveNews } from './newsFeed.js';
import { isCloudStorageEnabled, loadStateAsync, loadStateSync, saveStateAsync, saveStateSync } from './storage.js';
import {
  STRATEGY_TIMEFRAME,
  evaluateStrategy,
  momentumExit,
  stepExit,
  type EntrySignal,
  type StrategyContext,
} from './strategies.js';
import { WATCHLIST } from './watchlist.js';

const SCHEMA_VERSION = 5;
const BACKTEST_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function isStrategyQualified(r: StrategyBacktestStats): boolean {
  if (r.trades < 15) return false;
  if (r.profitFactor < 1.2 || r.netPnl <= 0) return false;
  if (r.oosTrades >= 5 && (r.oosProfitFactor < 1.05 || r.oosNetPnlPct <= 0)) return false;
  return true;
}

const ENTRY_REASON: Record<AutoStrategy, TradeExecution['reason']> = {
  SCALP_1H: 'SCALP_1H_ENTRY',
  SMC: 'SMC_ENTRY',
  STRUCTURE_123: 'STRUCTURE_123',
  SURGE_SCALP: 'SURGE_BREAKOUT',
  NEWS_CATALYST: 'SIGNAL_ENTRY',
};

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  initialCapital: 50000,
  capitalPerStrategy: 10000,
  enableScalpEngine: true,
  enableSmcEngine: true,
  enableStructureEngine: true,
  enableSurgeEngine: true,
  enableMomentumEngine: true,
  autoDisableLosers: true, // only genuinely profitable (overall + OOS) strategies trade live in paper mode
  requireUptrendRegime: true,
  riskPerTradePct: 0.005,
  maxPositionPct: 0.25,
  surgePositionPct: 0.1,
  maxOpenPositions: 8,
  stopLossPct: 0.04,
  surgeStopLossPct: 0.022,
  takeProfitPct: 0.08,
  partialTakeProfitPct: 0.018,
  trailingStopPct: 0.025,
  surgeTrailingPct: 0.012,
  dailyLossLimitPct: 0.05,
  minCompositeScore: 28,
  minSurgeScore: 62,
  cooldownMinutes: 6,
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

function strategyEnabled(cfg: RiskConfig, s: AutoStrategy): boolean {
  switch (s) {
    case 'SCALP_1H':
      return cfg.enableScalpEngine;
    case 'SMC':
      return cfg.enableSmcEngine;
    case 'STRUCTURE_123':
      return cfg.enableStructureEngine;
    case 'SURGE_SCALP':
      return cfg.enableSurgeEngine;
    case 'NEWS_CATALYST':
      return cfg.enableMomentumEngine;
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
    scanner: mk('scanner', 'Market Scanner', `Awaiting 1D/4H/1H sweep (${WATCHLIST.length} markets)`, '0 symbols'),
    news: mk('news', 'News Catalyst', 'Ready to parse live feeds', '0 headlines'),
    brain: mk('brain', 'Strategy Arena', '5 策略並行：短線狙擊 / SMC / 1-2-3 / 爆升 / 動能', '0 setups'),
    risk: mk('risk', 'Risk Guard', '每筆冒 0.5% 風險 · 輸錢策略自動暫停', '-5.0% daily cap', 'active'),
    executor: mk('executor', 'Order Executor', 'Paper broker connected', '0 fills'),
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
  private cooldowns = new Map<string, number>();
  private listeners = new Set<(state: DeskState) => void>();

  constructor() {
    this.state = this.loadState();
    this.refreshLlmFlags();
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

  private hydrate(parsed: DeskState | null): DeskState {
    if (parsed?.schemaVersion === SCHEMA_VERSION && parsed.books) {
      parsed.riskConfig = { ...DEFAULT_RISK_CONFIG, ...parsed.riskConfig };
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
    }
  }

  async persistNow(): Promise<void> {
    await saveStateAsync(this.state);
  }

  async runCronTick(): Promise<DeskState> {
    await this.syncFromStorage();
    const bt = this.state.backtest;
    const stale =
      !bt ||
      bt.status !== 'done' ||
      bt.symbolsTested !== WATCHLIST.length ||
      Date.now() - new Date(bt.ranAt).getTime() > 12 * 60 * 60 * 1000;
    if (stale) {
      await this.runBacktestNow(bt?.range ?? '2y');
    }
    await this.runCycle(false);
    await this.persistNow();
    return this.state;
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
    this.state.riskConfig = { ...this.state.riskConfig, ...patch };
    for (const s of AUTO_STRATEGIES) {
      this.state.books[s].enabled = strategyEnabled(this.state.riskConfig, s);
    }
    this.updateAutoPause();
    this.addLog('risk', 'info', 'Strategy & risk configuration updated by operator.');
    this.scheduleNext();
    this.emit();
    return this.state;
  }

  resetAccount(capitalPerStrategy?: number): DeskState {
    const cap = capitalPerStrategy && capitalPerStrategy >= 100 ? capitalPerStrategy : this.state.riskConfig.capitalPerStrategy;
    const keep = {
      running: this.state.running,
      markets: this.state.markets,
      news: this.state.news,
      backtest: this.state.backtest,
    };
    this.state = createInitialState({ ...this.state.riskConfig, capitalPerStrategy: cap });
    Object.assign(this.state, keep);
    this.cooldowns.clear();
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
        const r = bt?.results[s];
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
      ].slice(-480);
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

    const decimals = market.assetClass === 'crypto' ? 6 : 4;
    const quantity = Number((notional / price).toFixed(decimals));
    if (quantity <= 0) return false;

    const action: TradeAction = side === 'LONG' ? 'BUY' : 'SHORT';
    const fill = await createBroker(this.state.brokerMode).execute(
      { symbol: market.symbol, assetClass: market.assetClass, action, quantity, referencePrice: price },
      cfg
    );
    const totalCost = Number((fill.notional + fill.fee).toFixed(2));
    if (totalCost > book.cash) return false;
    book.cash = Number((book.cash - totalCost).toFixed(2));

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
      stopLossPrice: Number(signal.stop.toFixed(6)),
      takeProfitPrice: Number(signal.target.toFixed(6)),
      partialAt: signal.partialAt !== null ? Number(signal.partialAt.toFixed(6)) : null,
      trailPct: signal.trailPct,
      trailDist: signal.trailDist != null ? Number(signal.trailDist.toFixed(6)) : null,
      trailActivatePrice:
        signal.trailActivatePrice != null ? Number(signal.trailActivatePrice.toFixed(6)) : null,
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
      thesis: signal.thesis,
      brokerMode: fill.brokerMode,
    });
    this.setAgent('executor', 'active', `${action} ${market.symbol} [${book.label}] @ $${fill.fillPrice}`, `${this.state.trades.length} fills`);
    const trailNote =
      position.trailActivatePrice != null
        ? ` | Trail啟動 $${position.trailActivatePrice.toFixed(2)}`
        : ` | TP $${position.takeProfitPrice}`;
    this.addLog(
      'executor',
      'trade',
      `[${book.label}] ${action} ${market.symbol} $${fill.notional.toFixed(0)} @ $${fill.fillPrice} | SL $${position.stopLossPrice}${trailNote} — ${signal.thesis}`,
      market.symbol
    );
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
    const decimals = pos.assetClass === 'crypto' ? 6 : 4;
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
      thesis,
      brokerMode: fill.brokerMode,
    });

    const label = book?.label ?? 'MANUAL';
    const closedNow = full || pos.quantity <= 0;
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
      this.cooldowns.set(`${pos.strategy}:${pos.symbol}`, Date.now() + this.state.riskConfig.cooldownMinutes * 60_000);
      this.addLog(
        'executor',
        'trade',
        `[${label}] ${action} 平倉 ${pos.symbol} (${pos.side}) [${reason}] @ $${fill.fillPrice} | 呢單總盈虧 ${roundTrip >= 0 ? '+' : ''}$${roundTrip.toFixed(2)}`,
        pos.symbol
      );
    } else {
      this.addLog(
        'executor',
        'trade',
        `[${label}] ${action} 套現 ${Math.round(fraction * 100)}% ${pos.symbol} (${pos.side}) @ $${fill.fillPrice} | ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}，止損移至保本 $${pos.stopLossPrice.toFixed(4)}`,
        pos.symbol
      );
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
    this.state.trades = [{ ...t, id: crypto.randomUUID().slice(0, 8), timestamp: nowIso() }, ...this.state.trades].slice(0, 300);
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
    closeAfterSec: number
  ) {
    if (candles.length < 2) return candles;
    const nowSec = Math.floor(Date.now() / 1000);
    const last = candles[candles.length - 1];
    if (nowSec < last.time + closeAfterSec) {
      return candles.slice(0, -1);
    }
    return candles;
  }

  private buildContext(m: MarketSnapshot, closedBarsOnly = false): StrategyContext | null {
    const cached = getCachedCandles(m.symbol);
    const c15 = cached.c15;
    const c1h = closedBarsOnly ? this.stripUnclosed(cached.c1h, 3600) : cached.c1h;
    const c4h = closedBarsOnly ? this.stripUnclosed(cached.c4h, 14400) : cached.c4h;
    // Crypto 1D closes at open+86400s; US stock 1D opens 09:30 NY and closes 16:00 NY (+23400s)
    const dailyDuration = m.assetClass === 'crypto' ? 86400 : 23400;
    const c1d = closedBarsOnly ? this.stripUnclosed(cached.c1d, dailyDuration) : cached.c1d;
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
      const cfg = this.state.riskConfig;

      // Daily reset for the circuit breaker
      if (this.state.dailyKey !== todayKey()) {
        this.state.dailyKey = todayKey();
        this.state.dailyStartEquity = this.state.equity;
        this.state.circuitBreakerTripped = false;
        this.addLog('risk', 'info', `新交易日，每日虧損基準重設為 $${this.state.equity.toFixed(2)}`);
      }

      // 1. Markets
      this.setAgent('scanner', 'scanning', `Scanning 1D / 4H / 1H across ${WATCHLIST.length} markets`, `${this.state.markets.length} symbols`);
      const markets = await fetchAllMarkets(cfg.minSurgeScore);
      if (markets.length === 0) {
        this.setAgent('scanner', 'error', 'Market feed temporarily unreachable', '0 symbols');
        this.addLog('scanner', 'error', 'Failed to fetch market quotes this cycle.');
        this.emit();
        return this.state;
      }
      const openStocks = markets.some((m) => m.assetClass === 'stock' && m.marketOpen);
      this.setAgent(
        'scanner',
        'active',
        `${markets.length} 個市場掃描完成 · 美股${openStocks ? '開市中' : '休市（只交易 Crypto）'}`,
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

      // 3. Exits (shared exit manager — identical rules to the backtester)
      for (const pos of [...this.state.positions]) {
        const m = marketMap.get(pos.symbol);
        if (!m || !m.marketOpen) continue; // don't fill stocks on stale after-hours prices
        const tick = { open: m.price, high: m.price, low: m.price, close: m.price };
        const events = stepExit(pos, tick);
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
        if (!closed && pos.strategy === 'NEWS_CATALYST') {
          const ctx = this.buildContext(m);
          if (ctx && momentumExit(ctx, pos.side)) {
            await this.closePortion(pos, m.price, 1, 'SIGNAL_EXIT', '動能反轉，主動離場');
          }
        }
      }
      this.recompute(marketMap);

      // 4. Circuit breaker
      const dailyLimitPct = cfg.dailyLossLimitPct * 100;
      if (this.state.dailyPnlPct <= -dailyLimitPct) {
        if (!this.state.circuitBreakerTripped) {
          this.addLog('risk', 'warn', `每日虧損熔斷：${this.state.dailyPnlPct}%（上限 -${dailyLimitPct.toFixed(1)}%）`);
        }
        this.state.circuitBreakerTripped = true;
        this.state.circuitBreakerReason = `今日 ${this.state.dailyPnlPct}% 觸及 -${dailyLimitPct.toFixed(1)}% 上限`;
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

      // 6. Entries — every strategy evaluates every market independently
      const signalCount: Record<AutoStrategy, number> = {
        SCALP_1H: 0,
        SMC: 0,
        STRUCTURE_123: 0,
        SURGE_SCALP: 0,
        NEWS_CATALYST: 0,
      };
      const plans: Array<{ market: MarketSnapshot; signal: EntrySignal }> = [];

      for (const m of markets) {
        m.activeSignals = [];
        // Strict closed-bar evaluation (exact parity with backtest — no mid-candle fakeouts!)
        const ctx = this.buildContext(m, true);
        if (!ctx) continue;
        let longSigCount = 0;
        let shortSigCount = 0;
        for (const s of AUTO_STRATEGIES) {
          const tf = STRATEGY_TIMEFRAME[s];
          const primaryClosed = tf === '1d' ? ctx.c1d : tf === '4h' ? ctx.c4h : ctx.c1h;
          const closedClose = primaryClosed[primaryClosed.length - 1]?.close;
          const evalCtx = closedClose ? { ...ctx, price: closedClose } : ctx;
          const sig = evaluateStrategy(s, evalCtx);
          if (!sig) continue;
          m.activeSignals.push(s);
          if (sig.side === 'LONG') longSigCount += 1;
          else shortSigCount += 1;
          signalCount[s] += 1;
          const book = this.state.books[s];
          if (!book.enabled || book.autoPaused) continue;
          if (!m.marketOpen) continue;
          // Breaking opposing news veto (bearish news vetoes LONG, bullish news vetoes SHORT)
          if (sig.side === 'LONG' && m.newsScore <= -25) continue;
          if (sig.side === 'SHORT' && m.newsScore >= 25) continue;
          if (this.state.positions.some((p) => p.strategy === s && p.symbol === m.symbol)) continue;
          if (Date.now() < (this.cooldowns.get(`${s}:${m.symbol}`) ?? 0)) continue;
          plans.push({ market: m, signal: sig });
        }

        if (longSigCount > 0 && longSigCount >= shortSigCount) m.signal = 'STRONG_BUY';
        else if (shortSigCount > 0) m.signal = 'STRONG_SELL';
        else if (m.compositeScore >= cfg.minCompositeScore) m.signal = 'BUY';
        else if (m.compositeScore <= -42) m.signal = 'STRONG_SELL';
        else if (m.compositeScore <= -24) m.signal = 'SELL';
        else m.signal = 'NEUTRAL';
      }

      markets.sort((a, b) => b.activeSignals.length * 40 + b.compositeScore - (a.activeSignals.length * 40 + a.compositeScore));
      this.state.markets = markets;

      this.setAgent(
        'brain',
        'active',
        `訊號：短線 ${signalCount.SCALP_1H} · SMC ${signalCount.SMC} · 1-2-3 ${signalCount.STRUCTURE_123} · 爆升 ${signalCount.SURGE_SCALP} · 動能 ${signalCount.NEWS_CATALYST}`,
        `${plans.length} 可執行`
      );

      if (this.state.running && !this.state.circuitBreakerTripped) {
        for (const plan of plans) {
          const book = this.state.books[plan.signal.strategy];
          const open = this.state.positions.filter((p) => p.strategy === plan.signal.strategy).length;
          if (open >= cfg.maxOpenPositions) continue;
          this.addLog('brain', 'signal', `[${book.label}] 批准 ${plan.market.symbol} — ${plan.signal.thesis}`, plan.market.symbol);
          await this.openPosition(plan.market, plan.signal, newsBySymbol.get(plan.market.symbol)?.top?.title);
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
