import type {
  AssetClass,
  AutoStrategy,
  BacktestRange,
  BacktestReport,
  Candle,
  PositionSide,
  RiskConfig,
  StrategyBacktestStats,
  StrategyTimeframe,
  WatchlistItem,
} from '../shared/types.js';
import { AUTO_STRATEGIES } from '../shared/types.js';
import {
  aggregate4hCandles,
  fetchBinanceHistory,
  fetchBinanceKlines,
  fetchYahoo,
  mapWithConcurrency,
} from './marketFeed.js';
import {
  STRATEGY_TIMEFRAME,
  evaluateStrategy,
  momentumExit,
  stepExit,
  validSignal,
  type EntrySignal,
  type ExitState,
  type StrategyContext,
} from './strategies.js';
import { evaluateScalp1hSignal, scalpDailyBias } from './scalp.js';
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
  if (tf !== '1d' || primary.length <= warm) return warm;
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
  '6m': { binance1h: 4320, binance1d: 320, yahoo1h: '6mo', yahoo1d: '2y', label: '6 個月' },
  '1y': { binance1h: 8760, binance1d: 520, yahoo1h: '1y', yahoo1d: '2y', label: '1 年' },
  '2y': { binance1h: 17520, binance1d: 900, yahoo1h: '2y', yahoo1d: '5y', label: '2 年' },
};

async function fetchHistory(
  item: WatchlistItem,
  need15m: boolean,
  range: BacktestRange
): Promise<History | null> {
  const spec = RANGE_SPECS[range];
  if (item.assetClass === 'crypto' && item.binanceSymbol) {
    try {
      const [c15, c1h, c1d] = await Promise.all([
        need15m ? fetchBinanceHistory(item.binanceSymbol, '15m', 5800) : Promise.resolve<Candle[]>([]),
        fetchBinanceHistory(item.binanceSymbol, '1h', spec.binance1h),
        fetchBinanceKlines(item.binanceSymbol, '1d', spec.binance1d),
      ]);
      return { c15, c1h, c4h: aggregate4hCandles(c1h), c1d };
    } catch {
      // fall through to Yahoo
    }
  }
  try {
    const prePost = item.assetClass === 'crypto';
    const [a, b, c] = await Promise.all([
      need15m ? fetchYahoo(item.yahooSymbol, '15m', '60d', prePost) : Promise.resolve({ candles: [] as Candle[] }),
      fetchYahoo(item.yahooSymbol, '1h', spec.yahoo1h, prePost),
      fetchYahoo(item.yahooSymbol, '1d', spec.yahoo1d, prePost),
    ]);
    return { c15: a.candles, c1h: b.candles, c4h: aggregate4hCandles(b.candles), c1d: c.candles };
  } catch {
    return null;
  }
}

export function simulate(
  item: WatchlistItem,
  hist: History,
  strategy: AutoStrategy,
  cfg: RiskConfig,
  capital: number,
  timeframe: StrategyTimeframe = STRATEGY_TIMEFRAME[strategy],
  range: BacktestRange = '2y'
): SimTrade[] {
  const { c15, c1h, c4h, c1d } = hist;
  const primary =
    timeframe === '1d' ? c1d : timeframe === '4h' ? c4h : timeframe === '1h' ? c1h : c15;
  const n = primary.length;
  const startIdx = startIndexFor(primary, timeframe, range);
  if (n < startIdx + 20) return [];

  const barSec =
    timeframe === '1d' ? 86400 : timeframe === '4h' ? 14400 : timeframe === '1h' ? 3600 : 900;
  const barsPerDay =
    timeframe === '1d'
      ? 1
      : timeframe === '4h'
        ? item.assetClass === 'crypto'
          ? 6
          : 2
        : timeframe === '1h'
          ? item.assetClass === 'crypto'
            ? 24
            : 7
          : item.assetClass === 'crypto'
            ? 96
            : 26;
  const fee = cfg.feeBps / 10_000;
  const slip = cfg.slippageBps / 10_000;
  const trades: SimTrade[] = [];

  let m15 = 0;
  let h = 0;
  let h4 = 0;
  let d = 0;
  let pos: SimPosition | null = null;
  let cooldownUntil = 0;

  // Per-day cached daily regime bias for SCALP_1H (100% bit-exact with scalpDailyBias, ~20x faster on 1H bars)
  let lastScalpD = -1;
  let lastScalpD1Bias: PositionSide | null = null;

  const needM15 = timeframe === '15m';
  const needH1 = strategy === 'SCALP_1H' || timeframe === '1h';
  const needH4 = strategy === 'SMC' || strategy === 'STRUCTURE_123' || timeframe === '4h';
  const needD1 = strategy === 'SCALP_1H' || strategy === 'STRUCTURE_123' || strategy === 'SURGE_SCALP' || strategy === 'NEWS_CATALYST' || timeframe === '1d';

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
      holdBars: idx - p.entryIdx,
      priorityScore: p.priorityScore,
    });
  };

  for (let i = startIdx; i < n; i++) {
    const bar = primary[i];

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
        cooldownUntil = i + 2;
      }
    }

    if (i >= n - 1) break;

    // Zero-lookahead alignment: only advance pointers for timeframes used by this strategy
    const tClose = bar.time + barSec;
    if (needM15 && timeframe !== '15m') {
      while (m15 < c15.length && c15[m15].time + 900 <= tClose) m15++;
    }
    if (needH1 && timeframe !== '1h') {
      while (h < c1h.length && c1h[h].time + 3600 <= tClose) h++;
    }
    if (needH4 && timeframe !== '4h') {
      while (h4 < c4h.length && c4h[h4].time + 14400 <= tClose) h4++;
    }
    if (needD1 && timeframe !== '1d') {
      while (d < c1d.length && c1d[d].time + 86400 <= tClose) d++;
    }

    const needEval = (!pos && i >= cooldownUntil) || (pos && strategy === 'NEWS_CATALYST');
    if (!needEval) continue;

    let sig: EntrySignal | null = null;

    if (strategy === 'SCALP_1H') {
      // Bit-exact daily gate cache (only recomputes when daily pointer advances)
      if (d !== lastScalpD) {
        lastScalpD = d;
        lastScalpD1Bias = scalpDailyBias(c1d.slice(Math.max(0, d - 120), d));
      }
      if (!lastScalpD1Bias) continue;
      if (lastScalpD1Bias === 'LONG' && !(bar.close > bar.open)) continue;
      if (lastScalpD1Bias === 'SHORT' && !(bar.close < bar.open)) continue;

      const c1hSlice =
        timeframe === '1h'
          ? c1h.slice(Math.max(0, i - 159), i + 1)
          : c1h.slice(Math.max(0, h - 160), h);
      const scalp = evaluateScalp1hSignal(c1hSlice, c1d, bar.close, lastScalpD1Bias);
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
    } else {
      const ref = primary[Math.max(0, i - barsPerDay)].close;
      const ctx: StrategyContext = {
        symbol: item.symbol,
        assetClass: item.assetClass,
        c15: needM15
          ? timeframe === '15m'
            ? c15.slice(Math.max(0, i - 119), i + 1)
            : c15.slice(Math.max(0, m15 - 120), m15)
          : [],
        c1h: needH1
          ? timeframe === '1h'
            ? c1h.slice(Math.max(0, i - 159), i + 1)
            : c1h.slice(Math.max(0, h - 160), h)
          : [],
        c4h: needH4
          ? timeframe === '4h'
            ? c4h.slice(Math.max(0, i - 159), i + 1)
            : c4h.slice(Math.max(0, h4 - 160), h4)
          : [],
        c1d: needD1
          ? timeframe === '1d'
            ? c1d.slice(Math.max(0, i - 119), i + 1)
            : c1d.slice(Math.max(0, d - 120), d)
          : [],
        price: bar.close,
        change24hPct: ref > 0 ? (bar.close / ref - 1) * 100 : 0,
        newsScore: 0, // no historical news available
        config: cfg,
      };

      if (pos && strategy === 'NEWS_CATALYST') {
        if (momentumExit(ctx, pos.side)) {
          closePortion(pos, bar.close, pos.qty);
          finish(pos, bar.time, i);
          pos = null;
          cooldownUntil = i + 2;
        }
        continue;
      }

      sig = evaluateStrategy(strategy, ctx);
    }
    if (!sig) continue;

    const nextBar = primary[i + 1];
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

    // Signal priority score at entry confirmation bar (volume expansion + 24h momentum + candle body)
    const volStart = Math.max(0, i - 20);
    let volSum = 0;
    let volCount = 0;
    for (let k = volStart; k < i; k++) {
      const v = primary[k].volume;
      if (Number.isFinite(v) && v > 0) {
        volSum += v;
        volCount++;
      }
    }
    const volRatio =
      volCount > 0 && volSum > 0 && Number.isFinite(bar.volume)
        ? Math.min(5, Math.max(0, bar.volume / (volSum / volCount)))
        : 1;
    const refClose = primary[Math.max(0, i - barsPerDay)].close;
    const absMove24h =
      refClose > 0 && Number.isFinite(refClose)
        ? Math.min(25, Math.abs((bar.close / refClose - 1) * 100))
        : 0;
    const barRange = bar.high - bar.low;
    const bodyRatio = barRange > 0 ? Math.min(1, Math.abs(bar.close - bar.open) / barRange) : 0.5;
    const priorityScore = volRatio * 20 + absMove24h * 2 + bodyRatio * 10;

    pos = {
      side: sig.side,
      entryPrice: entry,
      stopLossPrice: sig.stop,
      takeProfitPrice: sig.target,
      partialAt: sig.partialAt,
      partialTaken: false,
      breakevenLocked: false,
      trailPct: sig.trailPct,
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
      priorityScore,
    };
  }

  if (pos) {
    const last = primary[n - 1];
    closePortion(pos, last.close, pos.qty);
    finish(pos, last.time, n - 1);
  }

  return trades;
}

function summarize(
  strategy: AutoStrategy,
  timeframe: StrategyTimeframe,
  trades: SimTrade[],
  capital: number,
  periodStart: number,
  periodEnd: number,
  portfolioEquityDD = false
): StrategyBacktestStats {
  const safeCapital = capital > 0 ? capital : 10000;
  const sorted = [...trades].sort((a, b) => a.exitTime - b.exitTime);
  let cum = 0;
  let peak = 0;
  let maxDD = 0;
  let peakEquity = safeCapital;
  let maxDDPct = 0;
  const fullCurve: number[] = [0];
  for (const t of sorted) {
    cum += t.pnl;
    peak = Math.max(peak, cum);
    maxDD = Math.max(maxDD, peak - cum);
    if (portfolioEquityDD) {
      const equity = safeCapital + cum;
      peakEquity = Math.max(peakEquity, equity);
      if (peakEquity > 0) {
        maxDDPct = Math.max(maxDDPct, ((peakEquity - equity) / peakEquity) * 100);
      }
    }
    fullCurve.push(cum);
  }

  const wins = sorted.filter((t) => t.pnl > 0);
  const losses = sorted.filter((t) => t.pnl <= 0);
  const grossProfit = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

  // Chronological Out-of-Sample (last 40% of tested period; fallback to last 40% of trades if span unavailable)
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
  const maxDrawdownPct = portfolioEquityDD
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
  };
}

/**
 * Chronological event-driven portfolio allocator: replays candidate trades under
 * shared cash, dynamic equity scaling, maxOpenPositions, crypto/direction concentration
 * caps, and same-bar signal priority ranking.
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
  const safeCapital = capital > 0 ? capital : 10000;
  const fee = Math.max(0, cfg.feeBps) / 10_000;
  const maxOpen = Math.max(1, cfg.maxOpenPositions ?? 8);
  const maxCrypto = Math.max(1, cfg.maxCryptoPositionsPerStrategy ?? 4);
  const maxSameDir = Math.max(1, cfg.maxSameDirectionPerStrategy ?? 6);

  const candidates = [...rawTrades].sort((a, b) => {
    if (a.entryTime !== b.entryTime) return a.entryTime - b.entryTime;
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return a.symbol.localeCompare(b.symbol);
  });

  interface OpenSlot {
    trade: SimTrade;
    margin: number;
    scale: number;
  }

  let cash = safeCapital;
  let maxConcurrent = 0;
  let skippedSignals = 0;
  const openPositions: OpenSlot[] = [];
  const accepted: SimTrade[] = [];

  const closeBefore = (cutoffTime: number) => {
    const closing: OpenSlot[] = [];
    let write = 0;
    for (let i = 0; i < openPositions.length; i++) {
      const slot = openPositions[i];
      if (slot.trade.exitTime < cutoffTime) {
        closing.push(slot);
      } else {
        openPositions[write++] = slot;
      }
    }
    openPositions.length = write;
    if (closing.length > 1) {
      closing.sort((a, b) => a.trade.exitTime - b.trade.exitTime);
    }
    for (const slot of closing) {
      const realizedPnl = slot.trade.pnl * slot.scale;
      cash += slot.margin + realizedPnl;
      if (!Number.isFinite(cash)) cash = 0;
      const scaledNotional = slot.trade.notional * slot.scale;
      accepted.push({
        ...slot.trade,
        notional: scaledNotional,
        entryFee: slot.trade.entryFee * slot.scale,
        pnl: realizedPnl,
        pnlPct: scaledNotional > 0 ? (realizedPnl / scaledNotional) * 100 : slot.trade.pnlPct,
      });
    }
  };

  for (const candidate of candidates) {
    closeBefore(candidate.entryTime);

    if (openPositions.length >= maxOpen) {
      skippedSignals++;
      continue;
    }

    let openCrypto = 0;
    let openSameDir = 0;
    let openMarginSum = 0;
    for (const slot of openPositions) {
      if (slot.trade.assetClass === 'crypto') openCrypto++;
      if (slot.trade.side === candidate.side) openSameDir++;
      openMarginSum += slot.margin;
    }

    if (candidate.assetClass === 'crypto' && openCrypto >= maxCrypto) {
      skippedSignals++;
      continue;
    }
    if (openSameDir >= maxSameDir) {
      skippedSignals++;
      continue;
    }

    const currentEquity = cash + openMarginSum;
    if (!(currentEquity > 0) || cash < 25 || !(candidate.notional > 0)) {
      skippedSignals++;
      continue;
    }

    const equityScale = Math.max(0.25, Math.min(3.0, currentEquity / safeCapital));
    let scale = equityScale;
    let scaledNotional = candidate.notional * scale;
    let requiredMargin = scaledNotional * (1 + fee);

    if (requiredMargin > cash) {
      const maxNotional = cash / (1 + fee);
      if (maxNotional < 25) {
        skippedSignals++;
        continue;
      }
      scale = maxNotional / candidate.notional;
      scaledNotional = maxNotional;
      requiredMargin = cash;
    }

    if (scaledNotional < 25) {
      skippedSignals++;
      continue;
    }

    cash = Math.max(0, cash - requiredMargin);
    openPositions.push({ trade: candidate, margin: requiredMargin, scale });
    if (openPositions.length > maxConcurrent) {
      maxConcurrent = openPositions.length;
    }
  }

  closeBefore(Infinity);

  const stats = summarize(strategy, timeframe, accepted, safeCapital, periodStart, periodEnd, true);
  return {
    ...stats,
    maxConcurrent,
    skippedSignals,
  };
}

export async function runBacktest(
  cfg: RiskConfig,
  range: BacktestRange = '2y'
): Promise<BacktestReport> {
  const spec = RANGE_SPECS[range];
  const capital = cfg.capitalPerStrategy;
  const tfUsed = new Set<StrategyTimeframe>(AUTO_STRATEGIES.map((s) => STRATEGY_TIMEFRAME[s]));
  const need15m = tfUsed.has('15m');
  const histories = await mapWithConcurrency(WATCHLIST, 16, async (item) => ({
    item,
    hist: await fetchHistory(item, need15m, range),
  }));
  const usable = histories.filter(
    (h): h is { item: WatchlistItem; hist: History } =>
      h.hist !== null &&
      (h.hist.c15.length > warmBarsFor('15m') + 20 ||
        h.hist.c1h.length > warmBarsFor('1h') + 20 ||
        h.hist.c4h.length > warmBarsFor('4h') + 20 ||
        h.hist.c1d.length > warmBarsFor('1d') + 20)
  );

  const allTrades: Record<AutoStrategy, SimTrade[]> = {
    SCALP_1H: [],
    SMC: [],
    STRUCTURE_123: [],
    SURGE_SCALP: [],
    NEWS_CATALYST: [],
  };

  let barsTested = 0;
  const span: Record<StrategyTimeframe, { from: number; to: number }> = {
    '15m': { from: Infinity, to: 0 },
    '1h': { from: Infinity, to: 0 },
    '4h': { from: Infinity, to: 0 },
    '1d': { from: Infinity, to: 0 },
  };

  const trackSpan = (tf: StrategyTimeframe, candles: Candle[]) => {
    const startIdx = startIndexFor(candles, tf, range);
    if (candles.length > startIdx + 20) {
      span[tf].from = Math.min(span[tf].from, candles[startIdx].time);
      span[tf].to = Math.max(span[tf].to, candles[candles.length - 1].time);
      if (tfUsed.has(tf)) barsTested += candles.length - startIdx;
    }
  };

  for (const { item, hist } of usable) {
    trackSpan('15m', hist.c15);
    trackSpan('1h', hist.c1h);
    trackSpan('4h', hist.c4h);
    trackSpan('1d', hist.c1d);

    for (const strategy of AUTO_STRATEGIES) {
      const tf = STRATEGY_TIMEFRAME[strategy];
      allTrades[strategy].push(...simulate(item, hist, strategy, cfg, capital, tf, range));
    }
    // yield to the event loop between symbols so the API stays responsive
    await new Promise((r) => setImmediate(r));
  }

  let periodFrom = Infinity;
  let periodTo = 0;
  for (const tf of tfUsed) {
    periodFrom = Math.min(periodFrom, span[tf].from);
    periodTo = Math.max(periodTo, span[tf].to);
  }

  const results: BacktestReport['results'] = {};
  const portfolioResults: BacktestReport['portfolioResults'] = {};
  for (const strategy of AUTO_STRATEGIES) {
    const tf = STRATEGY_TIMEFRAME[strategy];
    results[strategy] = summarize(strategy, tf, allTrades[strategy], capital, span[tf].from, span[tf].to);
    portfolioResults[strategy] = simulatePortfolio(
      strategy,
      tf,
      allTrades[strategy],
      cfg,
      capital,
      span[tf].from,
      span[tf].to
    );
  }

  const tfList = Array.from(tfUsed).join(' / ');
  const maxOpen = Math.max(1, cfg.maxOpenPositions ?? 8);
  const maxCrypto = Math.max(1, cfg.maxCryptoPositionsPerStrategy ?? 4);
  const maxSameDir = Math.max(1, cfg.maxSameDirectionPerStrategy ?? 6);

  return {
    status: 'done',
    range,
    ranAt: new Date().toISOString(),
    periodFrom: Number.isFinite(periodFrom) ? new Date(periodFrom * 1000).toISOString() : null,
    periodTo: periodTo > 0 ? new Date(periodTo * 1000).toISOString() : null,
    symbolsTested: usable.length,
    barsTested,
    capitalPerStrategy: capital,
    riskPerTradePct: cfg.riskPerTradePct,
    results,
    portfolioResults,
    notes: [
      `1H / 4H / 1D 雙向回測（LONG＋SHORT）＋ ATR Chandelier 移動止盈（區間 ${spec.label}，週期 ${tfList.toUpperCase()}，涵蓋 ${usable.length} 個高流動性市場）；每筆冒 ${(cfg.riskPerTradePct * 100).toFixed(1)}% 風險（上限 ${(cfg.maxPositionPct * 100).toFixed(0)}% 資金），已計手續費 ${cfg.feeBps}bps＋雙向不利滑點 ${cfg.slippageBps}bps。`,
      '訊號喺 K 線收市確認，下一根開市價入場（零未來函數偷睇）；同一根 K 同時掂止損同目標，一律當止損（保守估算）。',
      '樣本內／樣本外（IS/OOS）按時間順序以 60% / 40% 切分；合資格標準需總交易 ≥ 15、PF ≥ 1.20、淨賺且 OOS（≥ 5 筆）PF ≥ 1.05 及淨賺。',
      `「動能＋新聞」策略冇歷史新聞數據，回測只計技術動能（1D ADX≤22 低波區 EMA12/26 零軸翻轉＋Chandelier 移動止盈），實盤會自動疊加新聞催化／反向否決。`,
      `提供兩種回測視角：「組合實戰模式」共用 $${capital.toLocaleString()} 現金池＋動態權益倉位縮放（0.25x–3.0x），套用同時持倉上限 ${maxOpen}、Crypto 上限 ${maxCrypto}、同方向上限 ${maxSameDir}，同 K 線訊號按量能＋動能強度排序入場；「單標的純策略模式」逐個市場獨立模擬純訊號優勢（作為策略資格審核基準）。過往回測唔代表將來回報。`,
    ],
  };
}
