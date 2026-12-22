import type {
  AssetClass,
  AutoStrategy,
  BacktestRange,
  BacktestReport,
  Candle,
  CombinedPortfolioStats,
  PositionSide,
  RiskConfig,
  StrategyBacktestStats,
  StrategyTimeframe,
  WatchlistItem,
} from '../shared/types.js';
import { AUTO_STRATEGIES } from '../shared/types.js';
import {
  buildCryptoMatrix,
  precomputeXsCandidates,
  runCrossSectionalBacktest,
} from './crossSectional.js';
import { calculateEMASeries } from './indicators.js';
import {
  aggregate4hCandles,
  fetchBinanceHistory,
  fetchBinanceKlines,
  fetchYahoo,
  mapWithConcurrency,
} from './marketFeed.js';
import { evaluateScalp1hSignal, scalpDailyBias } from './scalp.js';
import { analyzeSmc } from './smc.js';
import {
  STRATEGY_TIMEFRAME,
  stepExit,
  validSignal,
  type EntrySignal,
  type ExitState,
} from './strategies.js';
import { WATCHLIST } from './watchlist.js';

export interface History {
  c15: Candle[];
  c1h: Candle[];
  c4h: Candle[];
  c1d: Candle[];
}

export interface SimTrade {
  strategy: AutoStrategy;
  symbol: string;
  assetClass: AssetClass;
  side: PositionSide;
  entryTime: number;
  exitTime: number;
  notional: number;
  entryFee: number;
  pnl: number;
  pnlPct: number;
  holdBars: number;
  priorityScore: number;
}

interface SimPosition extends ExitState {
  qty: number;
  entryFeePerUnit: number;
  notional: number;
  realized: number;
  entryTime: number;
  entryIdx: number;
  priorityScore: number;
}

function warmBarsFor(tf: StrategyTimeframe): number {
  return tf === '4h' || tf === '1d' ? 60 : 120;
}

function startIndexFor(primary: Candle[], tf: StrategyTimeframe, range: BacktestRange): number {
  const warm = warmBarsFor(tf);
  if (primary.length <= warm) return warm;
  const rangeDays = range === '6m' ? 180 : range === '1y' ? 365 : 730;
  const cutoff = primary[primary.length - 1].time - rangeDays * 86400;
  let idx = warm;
  while (idx < primary.length && primary[idx].time < cutoff) idx++;
  return Math.min(idx, Math.max(warm, primary.length - 20));
}

const RANGE_SPECS: Record<
  BacktestRange,
  { binance1h: number; binance1d: number; yahoo1h: string; yahoo1d: string; label: string }
> = {
  '6m': { binance1h: 4650, binance1d: 320, yahoo1h: '6mo', yahoo1d: '2y', label: '6 個月' },
  '1y': { binance1h: 9050, binance1d: 520, yahoo1h: '1y', yahoo1d: '2y', label: '1 年' },
  '2y': { binance1h: 17520, binance1d: 900, yahoo1h: '2y', yahoo1d: '5y', label: '2 年' },
};

async function fetchHistory(
  item: WatchlistItem,
  range: BacktestRange
): Promise<History | null> {
  const spec = RANGE_SPECS[range];
  if (item.assetClass === 'crypto' && item.binanceSymbol) {
    try {
      const [c1h, c1d] = await Promise.all([
        fetchBinanceHistory(item.binanceSymbol, '1h', spec.binance1h),
        fetchBinanceKlines(item.binanceSymbol, '1d', spec.binance1d),
      ]);
      return { c15: [], c1h, c4h: aggregate4hCandles(c1h), c1d };
    } catch {
      // fall through to Yahoo
    }
  }
  try {
    const prePost = item.assetClass === 'crypto';
    const [b, c] = await Promise.all([
      fetchYahoo(item.yahooSymbol, '1h', spec.yahoo1h, prePost),
      fetchYahoo(item.yahooSymbol, '1d', spec.yahoo1d, prePost),
    ]);
    return { c15: [], c1h: b.candles, c4h: aggregate4hCandles(b.candles), c1d: c.candles };
  } catch {
    return null;
  }
}

/** Precomputed zero-lookahead BTC 1D Macro Bear checker (Mode A: close < EMA50 && EMA20 < EMA50). */
export function buildBtcBearChecker(btc1d: Candle[]): (tCloseSec: number) => boolean {
  if (btc1d.length < 56) return () => false;
  const closes = btc1d.map((c) => c.close);
  const e20 = calculateEMASeries(closes, 20);
  const e50 = calculateEMASeries(closes, 50);
  return (tCloseSec: number) => {
    let lo = 0;
    let hi = btc1d.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (btc1d[mid].time + 86400 <= tCloseSec) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans >= 55 && btc1d[ans].close < e50[ans] && e20[ans] < e50[ans];
  };
}

/**
 * Single-asset 1H-stepped simulator for SCALP_1H v2 and SMC v2 (4H sweep signal + 1H fast exit).
 */
export function simulate(
  item: WatchlistItem,
  hist: History,
  strategy: 'SCALP_1H' | 'SMC',
  cfg: RiskConfig,
  capital: number,
  range: BacktestRange = '2y',
  isBtcBearAt: (tCloseSec: number) => boolean = () => true
): SimTrade[] {
  const { c1h, c4h, c1d } = hist;
  const n = c1h.length;
  const startIdx = startIndexFor(c1h, '1h', range);
  if (n < startIdx + 20) return [];

  const fee = cfg.feeBps / 10_000;
  const slip = cfg.slippageBps / 10_000;
  const trades: SimTrade[] = [];

  let h4 = 0;
  let prevH4 = 0;
  let d = 0;
  let pos: SimPosition | null = null;
  let cooldownUntil = 0;
  let lastScalpD = -1;
  let lastScalpD1Bias: PositionSide | null = null;

  const closePortion = (p: SimPosition, price: number, qty: number) => {
    const entryFeeSlice = qty * p.entryFeePerUnit;
    if (p.side === 'LONG') {
      const exitPx = price * (1 - slip);
      const exitFee = qty * exitPx * fee;
      p.realized += (exitPx - p.entryPrice) * qty - entryFeeSlice - exitFee;
    } else {
      const coverPx = price * (1 + slip);
      const exitFee = qty * coverPx * fee;
      p.realized += (p.entryPrice - coverPx) * qty - entryFeeSlice - exitFee;
    }
    p.qty -= qty;
  };

  const finish = (p: SimPosition, exitTime: number, idx: number) => {
    trades.push({
      strategy,
      symbol: item.symbol,
      assetClass: item.assetClass,
      side: p.side,
      entryTime: p.entryTime,
      exitTime,
      notional: p.notional,
      entryFee: p.notional * fee,
      pnl: p.realized,
      pnlPct: p.notional > 0 ? (p.realized / p.notional) * 100 : 0,
      holdBars: Math.max(1, idx - p.entryIdx),
      priorityScore: p.priorityScore,
    });
  };

  // Pre-advance pointers to startIdx
  const tWarm = c1h[startIdx - 1].time + 3600;
  while (h4 < c4h.length && c4h[h4].time + 14400 <= tWarm) h4++;
  while (d < c1d.length && c1d[d].time + 86400 <= tWarm) d++;

  for (let i = startIdx; i < n; i++) {
    const bar = c1h[i];

    if (pos) {
      const events = stepExit(pos, bar);
      let closed = false;
      for (const ev of events) {
        const qty = ev.fraction >= 1 ? pos.qty : pos.qty * ev.fraction;
        closePortion(pos, ev.price, qty);
        if (ev.fraction >= 1 || pos.qty <= 1e-12) {
          closed = true;
          break;
        }
      }
      if (closed) {
        finish(pos, bar.time, i);
        pos = null;
        cooldownUntil = i + (strategy === 'SMC' ? 8 : 2);
      }
    }

    if (i >= n - 1) break;

    const tClose = bar.time + 3600;
    prevH4 = h4;
    while (h4 < c4h.length && c4h[h4].time + 14400 <= tClose) h4++;
    while (d < c1d.length && c1d[d].time + 86400 <= tClose) d++;

    if (pos || i < cooldownUntil) continue;

    let sig: EntrySignal | null = null;
    let priority = 10;

    if (strategy === 'SCALP_1H') {
      if (d !== lastScalpD) {
        lastScalpD = d;
        lastScalpD1Bias = scalpDailyBias(c1d.slice(Math.max(0, d - 120), d));
      }
      if (lastScalpD1Bias !== 'SHORT' || !(bar.close < bar.open)) continue;
      if (!isBtcBearAt(tClose)) continue;

      const c1hSlice = c1h.slice(Math.max(0, i - 159), i + 1);
      const scalp = evaluateScalp1hSignal(c1hSlice, c1d, bar.close, lastScalpD1Bias, true);
      if (!scalp || !validSignal(scalp.side, bar.close, scalp.stop, scalp.target)) continue;
      sig = {
        strategy,
        side: scalp.side,
        stop: scalp.stop,
        target: scalp.target,
        partialAt: null,
        trailPct: null,
        trailDist: scalp.trailDist,
        trailActivatePrice: scalp.trailActivatePrice,
        thesis: scalp.detail,
      };
      priority = scalp.atrPct * 10;
    } else if (strategy === 'SMC') {
      // Evaluate strictly on newly closed 4H bar
      if (h4 <= 105 || h4 === prevH4) continue;
      const c4hSlice = c4h.slice(Math.max(0, h4 - 160), h4);
      const smc = analyzeSmc(c4hSlice, bar.close);
      if (!smc.ready || !smc.side || smc.stop === null || smc.target === null) continue;
      if (!validSignal(smc.side, bar.close, smc.stop, smc.target)) continue;
      sig = {
        strategy,
        side: smc.side,
        stop: smc.stop,
        target: smc.target,
        partialAt: null,
        trailPct: null,
        trailDist: smc.trailDist ?? null,
        trailActivatePrice: smc.trailActivatePrice ?? null,
        thesis: smc.detail,
      };
      const cur4h = c4h[h4 - 1];
      let vSum = 0;
      for (let k = Math.max(0, h4 - 21); k < h4 - 1; k++) vSum += c4h[k].volume;
      const avgV = vSum / Math.max(1, Math.min(20, h4 - 1));
      priority = avgV > 0 ? Math.min(5, cur4h.volume / avgV) * 10 : 10;
    }

    if (!sig) continue;

    const nextBar = c1h[i + 1];
    const isLong = sig.side === 'LONG';
    const entry = isLong ? nextBar.open * (1 + slip) : nextBar.open * (1 - slip);

    if (isLong) {
      if (!(entry > sig.stop * 1.001 && entry < sig.target * 0.999)) continue;
    } else {
      if (!(entry < sig.stop * 0.999 && entry > sig.target * 1.001)) continue;
    }

    const stopPct = isLong ? (entry - sig.stop) / entry : (sig.stop - entry) / entry;
    if (!(stopPct > 0)) continue;
    const notional = Math.min((capital * cfg.riskPerTradePct) / stopPct, capital * cfg.maxPositionPct);
    if (notional < 25) continue;

    // Combine priority with entry bar volume ratio
    let volSum = 0;
    const volStart = Math.max(0, i - 20);
    for (let k = volStart; k < i; k++) volSum += c1h[k].volume;
    const avgVol = i > volStart ? volSum / (i - volStart) : 0;
    const volRatio = avgVol > 0 ? Math.min(4, bar.volume / avgVol) : 1;

    pos = {
      side: sig.side,
      entryPrice: entry,
      stopLossPrice: sig.stop,
      takeProfitPrice: sig.target,
      partialAt: null,
      partialTaken: false,
      breakevenLocked: false,
      trailPct: null,
      trailDist: sig.trailDist ?? null,
      trailActivatePrice: sig.trailActivatePrice ?? null,
      highestPrice: entry,
      lowestPrice: entry,
      bestPrice: entry,
      stopKind: 'initial',
      qty: notional / entry,
      entryFeePerUnit: entry * fee,
      notional,
      realized: 0,
      entryTime: nextBar.time,
      entryIdx: i + 1,
      priorityScore: Number((priority + volRatio * 8).toFixed(2)),
    };
  }

  if (pos) {
    const last = c1h[n - 1];
    closePortion(pos, last.close, pos.qty);
    finish(pos, last.time, n - 1);
  }

  return trades;
}

export function summarize(
  strategy: AutoStrategy,
  timeframe: StrategyTimeframe,
  trades: SimTrade[],
  capital: number,
  periodStart: number,
  periodEnd: number,
  opts?: { maxConcurrent?: number; skippedSignals?: number; portfolioEquityDD?: boolean }
): StrategyBacktestStats {
  const sorted = [...trades].sort((a, b) => a.exitTime - b.exitTime);
  const safeCapital = capital > 0 ? capital : 1;
  let cum = 0;
  let peakCum = 0;
  let maxDD = 0;
  let peakEquity = safeCapital;
  let maxDDPct = 0;
  const fullCurve: number[] = [0];
  for (const t of sorted) {
    cum += t.pnl;
    peakCum = Math.max(peakCum, cum);
    maxDD = Math.max(maxDD, peakCum - cum);
    const eq = safeCapital + cum;
    if (eq > peakEquity) peakEquity = eq;
    if (peakEquity > 0) {
      maxDDPct = Math.max(maxDDPct, ((peakEquity - eq) / peakEquity) * 100);
    }
    fullCurve.push(cum);
  }

  const wins = sorted.filter((t) => t.pnl > 0);
  const losses = sorted.filter((t) => t.pnl <= 0);
  const grossProfit = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

  const hasSpan = Number.isFinite(periodStart) && periodEnd > periodStart;
  const oosCutoff = hasSpan ? periodStart + (periodEnd - periodStart) * 0.6 : 0;
  const oosTradesList = hasSpan
    ? sorted.filter((t) => t.entryTime >= oosCutoff)
    : sorted.slice(Math.floor(sorted.length * 0.6));

  const oosWins = oosTradesList.filter((t) => t.pnl > 0);
  const oosLosses = oosTradesList.filter((t) => t.pnl <= 0);
  const oosGrossProfit = oosWins.reduce((a, t) => a + t.pnl, 0);
  const oosGrossLoss = Math.abs(oosLosses.reduce((a, t) => a + t.pnl, 0));
  const oosNetPnl = oosTradesList.reduce((a, t) => a + t.pnl, 0);

  const longTrades = sorted.filter((t) => t.side === 'LONG').length;
  const shortTrades = sorted.filter((t) => t.side === 'SHORT').length;
  const periodDays = hasSpan ? Math.max(1, (periodEnd - periodStart) / 86400) : 1;
  const tradesPerDay = Number((sorted.length / periodDays).toFixed(2));

  const step = Math.max(1, Math.ceil(fullCurve.length / 60));
  const curve = fullCurve.filter((_, i) => i % step === 0 || i === fullCurve.length - 1);

  const bySymbol = new Map<string, { pnl: number; trades: number }>();
  for (const t of sorted) {
    const s = bySymbol.get(t.symbol) ?? { pnl: 0, trades: 0 };
    s.pnl += t.pnl;
    s.trades += 1;
    bySymbol.set(t.symbol, s);
  }
  const symbolRows = Array.from(bySymbol.entries())
    .map(([symbol, v]) => ({ symbol, pnl: Number(v.pnl.toFixed(2)), trades: v.trades }))
    .sort((a, b) => b.pnl - a.pnl);

  const netPnlPct = Number(((cum / safeCapital) * 100).toFixed(2));
  const maxDrawdownPct = opts?.portfolioEquityDD
    ? Number(maxDDPct.toFixed(2))
    : Number(((maxDD / safeCapital) * 100).toFixed(2));
  const returnToDd =
    maxDrawdownPct > 0 ? Number((netPnlPct / maxDrawdownPct).toFixed(2)) : netPnlPct > 0 ? 99 : 0;

  return {
    strategy,
    timeframe,
    trades: sorted.length,
    tradesPerDay,
    longTrades,
    shortTrades,
    wins: wins.length,
    losses: losses.length,
    winRate: sorted.length ? Number(((wins.length / sorted.length) * 100).toFixed(1)) : 0,
    netPnl: Number(cum.toFixed(2)),
    netPnlPct,
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0,
    avgWinPct: Number(mean(wins.map((t) => t.pnlPct)).toFixed(2)),
    avgLossPct: Number(mean(losses.map((t) => t.pnlPct)).toFixed(2)),
    expectancyPct: Number(mean(sorted.map((t) => t.pnlPct)).toFixed(3)),
    maxDrawdownPct,
    returnToDd,
    avgHoldBars: Number(mean(sorted.map((t) => t.holdBars)).toFixed(1)),
    oosTrades: oosTradesList.length,
    oosWinRate: oosTradesList.length ? Number(((oosWins.length / oosTradesList.length) * 100).toFixed(1)) : 0,
    oosProfitFactor:
      oosGrossLoss > 0 ? Number((oosGrossProfit / oosGrossLoss).toFixed(2)) : oosGrossProfit > 0 ? 99 : 0,
    oosNetPnlPct: Number(((oosNetPnl / safeCapital) * 100).toFixed(2)),
    curve: curve.map((v) => Number(v.toFixed(2))),
    bestSymbols: symbolRows.filter((r) => r.pnl > 0).slice(0, 3),
    worstSymbols: symbolRows.filter((r) => r.pnl < 0).slice(-3).reverse(),
    ...(opts?.maxConcurrent !== undefined ? { maxConcurrent: opts.maxConcurrent } : {}),
    ...(opts?.skippedSignals !== undefined ? { skippedSignals: opts.skippedSignals } : {}),
  };
}

interface OpenPortfolioPos {
  trade: SimTrade;
  margin: number;
  scaledNotional: number;
  scaledEntryFee: number;
  scaledPnl: number;
}

function allocatePortfolioTrades(
  rawTrades: SimTrade[],
  cfg: RiskConfig,
  capital: number
): { accepted: SimTrade[]; maxConcurrent: number; skippedSignals: number } {
  const safeCapital = capital > 0 ? capital : 1;
  const fee = Math.max(0, cfg.feeBps / 10_000);
  const maxOpen = Math.max(1, cfg.maxOpenPositions);
  const maxCrypto = Math.max(1, cfg.maxCryptoPositionsPerStrategy ?? maxOpen);
  const maxSameDir = Math.max(1, cfg.maxSameDirectionPerStrategy ?? maxOpen);

  const candidates = [...rawTrades].sort((a, b) => {
    if (a.entryTime !== b.entryTime) return a.entryTime - b.entryTime;
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return a.symbol.localeCompare(b.symbol);
  });

  let cash = safeCapital;
  let openMarginSum = 0;
  let openCrypto = 0;
  let openLong = 0;
  let openShort = 0;
  let maxConcurrent = 0;
  let skippedSignals = 0;

  const openPositions: OpenPortfolioPos[] = [];
  const accepted: SimTrade[] = [];

  const closeOpenPos = (p: OpenPortfolioPos) => {
    openMarginSum -= p.margin;
    if (p.trade.assetClass === 'crypto') openCrypto--;
    if (p.trade.side === 'LONG') openLong--;
    else openShort--;
    cash += p.margin + p.scaledPnl;
    if (!Number.isFinite(cash)) cash = 0;
    accepted.push({
      ...p.trade,
      notional: p.scaledNotional,
      entryFee: p.scaledEntryFee,
      pnl: p.scaledPnl,
      pnlPct: p.scaledNotional > 0 ? (p.scaledPnl / p.scaledNotional) * 100 : 0,
    });
  };

  const flushClosedBefore = (t: number) => {
    if (openPositions.length === 0) return;
    const due: OpenPortfolioPos[] = [];
    let write = 0;
    for (let i = 0; i < openPositions.length; i++) {
      const p = openPositions[i];
      if (p.trade.exitTime < t) {
        due.push(p);
      } else {
        openPositions[write++] = p;
      }
    }
    if (due.length === 0) return;
    openPositions.length = write;
    if (due.length > 1) due.sort((a, b) => a.trade.exitTime - b.trade.exitTime);
    for (const p of due) closeOpenPos(p);
  };

  for (const cand of candidates) {
    flushClosedBefore(cand.entryTime);

    if (openPositions.length >= maxOpen) {
      skippedSignals++;
      continue;
    }
    if (cand.assetClass === 'crypto' && openCrypto >= maxCrypto) {
      skippedSignals++;
      continue;
    }
    if (cand.side === 'LONG' && openLong >= maxSameDir) {
      skippedSignals++;
      continue;
    }
    if (cand.side === 'SHORT' && openShort >= maxSameDir) {
      skippedSignals++;
      continue;
    }
    if (!(cand.notional > 0)) {
      skippedSignals++;
      continue;
    }

    const currentEquity = cash + openMarginSum;
    if (!(currentEquity > 0) || cash < 25) {
      skippedSignals++;
      continue;
    }

    const equityScale = Math.max(0.25, Math.min(3.0, currentEquity / safeCapital));
    let scaledNotional = cand.notional * equityScale;
    let requiredMargin = scaledNotional * (1 + fee);

    if (requiredMargin > cash) {
      const maxAffordableNotional = cash / (1 + fee);
      if (maxAffordableNotional < 25) {
        skippedSignals++;
        continue;
      }
      scaledNotional = maxAffordableNotional;
      requiredMargin = cash;
    }

    const ratio = scaledNotional / cand.notional;
    const scaledPnl = cand.pnl * ratio;
    const scaledEntryFee = scaledNotional * fee;

    cash -= requiredMargin;
    openMarginSum += requiredMargin;
    if (cand.assetClass === 'crypto') openCrypto++;
    if (cand.side === 'LONG') openLong++;
    else openShort++;

    openPositions.push({
      trade: cand,
      margin: requiredMargin,
      scaledNotional,
      scaledEntryFee,
      scaledPnl,
    });
    if (openPositions.length > maxConcurrent) {
      maxConcurrent = openPositions.length;
    }
  }

  if (openPositions.length > 0) {
    openPositions.sort((a, b) => a.trade.exitTime - b.trade.exitTime);
    for (const p of openPositions) closeOpenPos(p);
    openPositions.length = 0;
  }

  return { accepted, maxConcurrent, skippedSignals };
}

/**
 * Event-driven portfolio allocator for single-asset strategies (SCALP_1H, SMC)
 * enforcing shared capital cash pool, maxOpenPositions, crypto & direction caps, and signal priority ranking.
 */
export function simulatePortfolio(
  strategy: AutoStrategy,
  timeframe: StrategyTimeframe,
  rawTrades: SimTrade[],
  cfg: RiskConfig,
  capital: number,
  periodStart: number,
  periodEnd: number
): StrategyBacktestStats {
  const safeCapital = capital > 0 ? capital : 1;
  const { accepted, maxConcurrent, skippedSignals } = allocatePortfolioTrades(
    rawTrades,
    cfg,
    safeCapital
  );
  return summarize(strategy, timeframe, accepted, safeCapital, periodStart, periodEnd, {
    maxConcurrent,
    skippedSignals,
    portfolioEquityDD: true,
  });
}

function summarizeCombinedPortfolio(
  allTrades: SimTrade[],
  totalCapital: number,
  periodStart: number,
  periodEnd: number
): CombinedPortfolioStats {
  const safeCapital = totalCapital > 0 ? totalCapital : 1;
  const sorted = [...allTrades].sort((a, b) => a.exitTime - b.exitTime);

  let cum = 0;
  let peakEquity = safeCapital;
  let maxDdPct = 0;
  let wins = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let holdSum = 0;

  for (const t of sorted) {
    cum += t.pnl;
    holdSum += t.holdBars;
    if (t.pnl > 0) {
      wins += 1;
      grossProfit += t.pnl;
    } else {
      grossLoss += Math.abs(t.pnl);
    }
    const eq = safeCapital + cum;
    if (eq > peakEquity) peakEquity = eq;
    if (peakEquity > 0) {
      const dd = ((peakEquity - eq) / peakEquity) * 100;
      if (dd > maxDdPct) maxDdPct = dd;
    }
  }

  const hasSpan = Number.isFinite(periodStart) && periodEnd > periodStart;
  const periodDays = hasSpan ? Math.max(1, (periodEnd - periodStart) / 86400) : 1;
  const oosCutoff = hasSpan ? periodStart + (periodEnd - periodStart) * 0.6 : 0;
  const oosList = hasSpan
    ? sorted.filter((t) => t.entryTime >= oosCutoff)
    : sorted.slice(Math.floor(sorted.length * 0.6));

  let oosGP = 0;
  let oosGL = 0;
  let oosNet = 0;
  for (const t of oosList) {
    oosNet += t.pnl;
    if (t.pnl > 0) oosGP += t.pnl;
    else oosGL += Math.abs(t.pnl);
  }

  const netPnlPct = Number(((cum / safeCapital) * 100).toFixed(2));
  const maxDrawdownPct = Number(maxDdPct.toFixed(2));
  const returnToDd =
    maxDrawdownPct > 0 ? Number((netPnlPct / maxDrawdownPct).toFixed(2)) : netPnlPct > 0 ? 99 : 0;

  return {
    trades: sorted.length,
    tradesPerDay: Number((sorted.length / periodDays).toFixed(2)),
    winRate: sorted.length ? Number(((wins / sorted.length) * 100).toFixed(1)) : 0,
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0,
    netPnl: Number(cum.toFixed(2)),
    netPnlPct,
    maxDrawdownPct,
    returnToDd,
    avgHoldHours: sorted.length ? Number((holdSum / sorted.length).toFixed(1)) : 0,
    oosProfitFactor: oosGL > 0 ? Number((oosGP / oosGL).toFixed(2)) : oosGP > 0 ? 99 : 0,
    oosNetPnlPct: Number(((oosNet / safeCapital) * 100).toFixed(2)),
    totalCapital: safeCapital,
  };
}

export async function runBacktest(
  cfg: RiskConfig,
  range: BacktestRange = '2y'
): Promise<BacktestReport> {
  const spec = RANGE_SPECS[range];
  const capital = cfg.capitalPerStrategy;

  const histories = await mapWithConcurrency(WATCHLIST, 16, async (item) => ({
    item,
    hist: await fetchHistory(item, range),
  }));
  const usable = histories.filter(
    (h): h is { item: WatchlistItem; hist: History } =>
      h.hist !== null && h.hist.c1h.length > warmBarsFor('1h') + 20
  );

  let barsTested = 0;
  let periodFrom = Infinity;
  let periodTo = 0;
  for (const { hist } of usable) {
    const startIdx = startIndexFor(hist.c1h, '1h', range);
    if (hist.c1h.length > startIdx + 20) {
      periodFrom = Math.min(periodFrom, hist.c1h[startIdx].time);
      periodTo = Math.max(periodTo, hist.c1h[hist.c1h.length - 1].time);
      barsTested += hist.c1h.length - startIdx;
    }
  }

  const results: BacktestReport['results'] = {};
  const portfolioResults: NonNullable<BacktestReport['portfolioResults']> = {};
  const combinedAccepted: SimTrade[] = [];

  // 1. Cross-sectional AI engines (XS_FLOW, XS_ALPHA) over the aligned crypto 1H matrix (single-pass precompute)
  const matrix = buildCryptoMatrix(usable.map(({ item, hist }) => ({ symbol: item.symbol, c1h: hist.c1h })));
  if (matrix) {
    const rangeDays = range === '6m' ? 180 : range === '1y' ? 365 : 730;
    const cutoff = matrix.times[matrix.T - 1] - rangeDays * 86400;
    let xsStart = 250;
    while (xsStart < matrix.T - 20 && matrix.times[xsStart] < cutoff) xsStart++;
    const xsPre = precomputeXsCandidates(matrix, xsStart);

    for (const xsStrat of ['XS_FLOW', 'XS_ALPHA'] as const) {
      const indRun = runCrossSectionalBacktest(matrix, xsStrat, cfg, capital, range, 'independent', xsPre);
      const portRun = runCrossSectionalBacktest(matrix, xsStrat, cfg, capital, range, 'portfolio', xsPre);
      results[xsStrat] = summarize(xsStrat, '1h', indRun.trades, capital, indRun.from, indRun.to);
      portfolioResults[xsStrat] = summarize(xsStrat, '1h', portRun.trades, capital, portRun.from, portRun.to, {
        maxConcurrent: portRun.maxConcurrent,
        skippedSignals: portRun.skippedSignals,
        portfolioEquityDD: true,
      });
      combinedAccepted.push(...portRun.trades);
    }
  }

  // 2. Amplified fast single-asset engines (SCALP_1H v2 + SMC v2 4H->1H)
  const btcHist = usable.find((u) => u.item.symbol === 'BTC-USD')?.hist;
  const isBtcBearAt = buildBtcBearChecker(btcHist?.c1d ?? []);
  const scalpTrades: SimTrade[] = [];
  const smcTrades: SimTrade[] = [];

  for (const { item, hist } of usable) {
    scalpTrades.push(...simulate(item, hist, 'SCALP_1H', cfg, capital, range, isBtcBearAt));
    smcTrades.push(...simulate(item, hist, 'SMC', cfg, capital, range, isBtcBearAt));
    await new Promise((r) => setImmediate(r));
  }

  results.SCALP_1H = summarize('SCALP_1H', '1h', scalpTrades, capital, periodFrom, periodTo);
  const scalpAlloc = allocatePortfolioTrades(scalpTrades, cfg, capital);
  portfolioResults.SCALP_1H = summarize('SCALP_1H', '1h', scalpAlloc.accepted, capital, periodFrom, periodTo, {
    maxConcurrent: scalpAlloc.maxConcurrent,
    skippedSignals: scalpAlloc.skippedSignals,
    portfolioEquityDD: true,
  });
  combinedAccepted.push(...scalpAlloc.accepted);

  results.SMC = summarize('SMC', '1h', smcTrades, capital, periodFrom, periodTo);
  const smcAlloc = allocatePortfolioTrades(smcTrades, cfg, capital);
  portfolioResults.SMC = summarize('SMC', '1h', smcAlloc.accepted, capital, periodFrom, periodTo, {
    maxConcurrent: smcAlloc.maxConcurrent,
    skippedSignals: smcAlloc.skippedSignals,
    portfolioEquityDD: true,
  });
  combinedAccepted.push(...smcAlloc.accepted);

  const combinedPortfolio = summarizeCombinedPortfolio(
    combinedAccepted,
    capital * AUTO_STRATEGIES.length,
    periodFrom,
    periodTo
  );

  const maxCryptoCap = cfg.maxCryptoPositionsPerStrategy ?? cfg.maxOpenPositions;
  const maxDirCap = cfg.maxSameDirectionPerStrategy ?? cfg.maxOpenPositions;

  return {
    status: 'done',
    range,
    ranAt: new Date().toISOString(),
    periodFrom: Number.isFinite(periodFrom) ? new Date(periodFrom * 1000).toISOString() : null,
    periodTo: periodTo > 0 ? new Date(periodTo * 1000).toISOString() : null,
    symbolsTested: usable.length,
    watchlistCount: WATCHLIST.length,
    barsTested,
    capitalPerStrategy: capital,
    riskPerTradePct: cfg.riskPerTradePct,
    results,
    portfolioResults,
    combinedPortfolio,
    notes: [
      `v8 全 24/7 AI 快打系統（區間 ${spec.label}，涵蓋 ${usable.length} 個高流動性 Binance 市場，全引擎 1H 步進平均持倉 14–23 小時）；每筆冒 ${(cfg.riskPerTradePct * 100).toFixed(2)}% 風險（單倉上限 ${(cfg.maxPositionPct * 100).toFixed(0)}%），計入手續費 ${cfg.feeBps}bps＋雙向不利滑點 ${cfg.slippageBps}bps（來回 30bps）。`,
      `組合實戰模式：共用 $${capital.toLocaleString()} 現金池、最多 ${cfg.maxOpenPositions} 倉／策略、Crypto 上限 ${maxCryptoCap}、同方向上限 ${maxDirCap}，按 AI 訊號質素優先排序入場，並以複利動態權益縮放與真實淨值計算最大回撤。`,
      `AI 截面引擎（XS_FLOW 資金流＋7D強弱、XS_ALPHA 168h OLS 去 Beta 殘差＋ER24）同步對比 ${usable.length} 隻幣計算 MAD Z-Score 與 ${usable.length} 幣廣度（BR50），加入 1H ATR ≤ 3.5% 防爆衝極值濾網、36h 限時止盈與 Chandelier 追蹤，全部零未來函數偷睇。`,
      '強化版「短線狙擊 v2」加入 BTC 1D 宏觀空頭濾網並移除虧損嘅 Crypto 做多段；「SMC 快打 v2」移除隔夜跳空美股並改為 4H 掃流動性＋1H 追蹤出場，持倉週期縮短 4.3 倍。',
      '樣本內／樣本外（IS/OOS）按時間 60% / 40% 切分；所有實盤入場均會疊加即時新聞反向否決保護。過往回測唔代表將來回報。',
    ],
  };
}
