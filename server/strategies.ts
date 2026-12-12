import type {
  AssetClass,
  AutoStrategy,
  Candle,
  PositionSide,
  RiskConfig,
  StrategyTimeframe,
} from '../shared/types.js';
import { calculateADX, calculateATR, calculateEMA, calculateEMASeries } from './indicators.js';
import { evaluateScalp1hSignal } from './scalp.js';
import { analyzeSmc } from './smc.js';
import { detectSurge, evaluateStructureChecklist } from './structure.js';

/** Primary evaluation timeframe per strategy ('15m' | '1h' | '4h' | '1d'). */
export const STRATEGY_TIMEFRAME: Record<AutoStrategy, StrategyTimeframe> = {
  SCALP_1H: '1h',
  SMC: '4h',
  STRUCTURE_123: '4h',
  SURGE_SCALP: '1d',
  NEWS_CATALYST: '1d',
};

export interface StrategyContext {
  symbol: string;
  assetClass: AssetClass;
  c15: Candle[];
  c1h: Candle[];
  c4h: Candle[];
  c1d: Candle[];
  price: number;
  change24hPct: number;
  newsScore: number;
  config: RiskConfig;
}

export interface EntrySignal {
  strategy: AutoStrategy;
  side: PositionSide;
  stop: number;
  target: number;
  partialAt: number | null;
  trailPct: number | null;
  /** Optional ATR/price distance Chandelier trailing stop (ratchets from bestPrice ± trailDist). */
  trailDist?: number | null;
  /** Optional activation threshold: trailing engages once bestPrice >= trailActivatePrice (LONG) or <= (SHORT). */
  trailActivatePrice?: number | null;
  thesis: string;
}

export function validSignal(side: PositionSide, price: number, stop: number, target: number): boolean {
  if (!(price > 0) || !(stop > 0) || !(target > 0)) return false;
  if (side === 'LONG') {
    return stop < price * 0.9975 && stop > price * 0.78 && target > price * 1.003;
  }
  return stop > price * 1.0025 && stop < price * 1.22 && target < price * 0.997;
}

/**
 * Regime filter: daily uptrend (close > EMA50 and EMA20 > EMA50).
 */
export function regimeAllowsLong(c1d: Candle[], price: number): boolean {
  if (c1d.length < 55) return false;
  const closes = c1d.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  return price > ema50 && ema20 > ema50;
}

/**
 * Regime filter: daily downtrend (close < EMA50 and EMA20 < EMA50).
 */
export function regimeAllowsShort(c1d: Candle[], price: number): boolean {
  if (c1d.length < 55) return false;
  const closes = c1d.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  return price < ema50 && ema20 < ema50;
}

const NEWS_FAST_EMA = 12;
const NEWS_SLOW_EMA = 26;
const NEWS_MAX_ADX = 22;
const NEWS_STOP_ATR = 2.0;
const NEWS_TRAIL_ATR = 2.5;
const NEWS_ACT_R = 1.0;
const NEWS_CAP_R = 8.0;

export function evaluateStrategy(strategy: AutoStrategy, ctx: StrategyContext): EntrySignal | null {
  const { price } = ctx;
  if (!(price > 0)) return null;

  switch (strategy) {
    case 'SCALP_1H': {
      const scalp = evaluateScalp1hSignal(ctx.c1h, ctx.c1d, price);
      if (!scalp) return null;
      if (!validSignal(scalp.side, price, scalp.stop, scalp.target)) return null;
      return {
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
    }

    case 'SMC': {
      const smc = analyzeSmc(ctx.c4h, price);
      if (!smc.ready || !smc.side || smc.stop === null || smc.target === null) return null;
      if (!validSignal(smc.side, price, smc.stop, smc.target)) return null;
      return {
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
    }

    case 'STRUCTURE_123': {
      const st = evaluateStructureChecklist(ctx.c4h, ctx.c1d, price);
      if (!st.readyToEnter || !st.side || st.point2Stop === null || st.target == null) return null;
      if (!validSignal(st.side, price, st.point2Stop, st.target)) return null;
      return {
        strategy,
        side: st.side,
        stop: st.point2Stop,
        target: st.target,
        partialAt: null,
        trailPct: null,
        trailDist: st.trailDist ?? null,
        trailActivatePrice: st.trailActivatePrice ?? null,
        thesis: st.pattern123.detail,
      };
    }

    case 'SURGE_SCALP': {
      const surge = detectSurge(ctx.c1d, price);
      if (!surge.isSurging || !surge.side || surge.stop == null || surge.target == null) return null;
      if (!validSignal(surge.side, price, surge.stop, surge.target)) return null;
      return {
        strategy,
        side: surge.side,
        stop: surge.stop,
        target: surge.target,
        partialAt: null,
        trailPct: null,
        trailDist: surge.trailDist ?? null,
        trailActivatePrice: surge.trailActivatePrice ?? null,
        thesis: surge.reason,
      };
    }

    case 'NEWS_CATALYST': {
      const c1d = ctx.c1d.length > 120 ? ctx.c1d.slice(-120) : ctx.c1d;
      if (c1d.length < Math.max(55, NEWS_SLOW_EMA + 20)) return null;

      // Anti-exhaustion: MACD zero-cross works best when emerging out of low/moderate ADX consolidation
      if (calculateADX(c1d, 14) > NEWS_MAX_ADX) return null;

      const closes = c1d.map((c) => c.close);
      const fastSeries = calculateEMASeries(closes, NEWS_FAST_EMA);
      const slowSeries = calculateEMASeries(closes, NEWS_SLOW_EMA);
      const n = closes.length - 1;
      const latest = c1d[n];

      const fastNow = fastSeries[n];
      const slowNow = slowSeries[n];
      const fastPrev = fastSeries[n - 1];
      const slowPrev = slowSeries[n - 1];

      const atr = calculateATR(c1d, 14);
      if (!(atr > 0)) return null;

      // Live news integration:
      // - Hard Veto: newsScore <= -25 blocks LONG; newsScore >= +25 blocks SHORT
      // - Catalyst Boost: aligned |newsScore| >= 25 also triggers when MACD spread is freshly on-side,
      //   accelerating, within 0.5 * ATR of zero, and candle bodyRatio >= 0.45
      // - Collapses identically to pure technicals when newsScore === 0 (historical backtest)
      const bullVeto = ctx.newsScore <= -25;
      const bearVeto = ctx.newsScore >= 25;
      const bullBoost = ctx.newsScore >= 25;
      const bearBoost = ctx.newsScore <= -25;

      const range = latest.high - latest.low;
      const bodyRatio = range > 0 ? Math.abs(latest.close - latest.open) / range : 0;

      const crossUp = fastNow > slowNow && fastPrev <= slowPrev;
      const crossDn = fastNow < slowNow && fastPrev >= slowPrev;

      const macdNow = fastNow - slowNow;
      const macdPrev = fastPrev - slowPrev;
      const catalystBull =
        bullBoost &&
        fastNow > slowNow &&
        macdNow > macdPrev &&
        macdNow <= 0.5 * atr &&
        bodyRatio >= 0.45;
      const catalystBear =
        bearBoost &&
        fastNow < slowNow &&
        macdNow < macdPrev &&
        -macdNow <= 0.5 * atr &&
        bodyRatio >= 0.45;

      const stopDist = NEWS_STOP_ATR * atr;
      const trailDist = NEWS_TRAIL_ATR * atr;

      if (!bullVeto && (crossUp || catalystBull) && latest.close > slowNow && latest.close > latest.open) {
        const stop = price - stopDist;
        const target = price + NEWS_CAP_R * stopDist;
        if (!validSignal('LONG', price, stop, target)) return null;
        return {
          strategy,
          side: 'LONG',
          stop,
          target,
          partialAt: null,
          trailPct: null,
          trailDist,
          trailActivatePrice: price + NEWS_ACT_R * stopDist,
          thesis: `1D 多頭 MACD 零軸翻多（EMA12/26 ${crossUp ? '金叉' : '新聞催化加速'}，News ${ctx.newsScore >= 0 ? '+' : ''}${ctx.newsScore}，2.5 ATR 追蹤）`,
        };
      }

      if (!bearVeto && (crossDn || catalystBear) && latest.close < slowNow && latest.close < latest.open) {
        const stop = price + stopDist;
        const target = Math.max(price * 0.25, price - NEWS_CAP_R * stopDist);
        if (!validSignal('SHORT', price, stop, target)) return null;
        return {
          strategy,
          side: 'SHORT',
          stop,
          target,
          partialAt: null,
          trailPct: null,
          trailDist,
          trailActivatePrice: price - NEWS_ACT_R * stopDist,
          thesis: `1D 空頭 MACD 零軸翻空（EMA12/26 ${crossDn ? '死叉' : '新聞催化加速'}，News ${ctx.newsScore >= 0 ? '+' : ''}${ctx.newsScore}，2.5 ATR 追蹤）`,
        };
      }

      return null;
    }
  }
}

/** Live shock exit for NEWS_CATALYST: only force-exit on severe opposing news shock (never whipsaw on 1H pullbacks). */
export function momentumExit(ctx: StrategyContext, side: PositionSide = 'LONG'): boolean {
  return side === 'LONG' ? ctx.newsScore <= -40 : ctx.newsScore >= 40;
}

// ---------------- Shared exit manager (used by live engine AND backtester) ----------------

export interface ExitState {
  side: PositionSide;
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  partialAt: number | null;
  partialTaken: boolean;
  breakevenLocked: boolean;
  trailPct: number | null;
  trailDist?: number | null;
  trailActivatePrice?: number | null;
  highestPrice: number;
  lowestPrice: number;
  bestPrice: number;
  stopKind: 'initial' | 'breakeven' | 'trail';
}

export type ExitKind =
  | 'PARTIAL_TAKE_PROFIT'
  | 'STOP_LOSS'
  | 'BREAKEVEN_STOP'
  | 'TRAILING_STOP'
  | 'TAKE_PROFIT';

export interface ExitEvent {
  kind: ExitKind;
  price: number;
  fraction: number; // fraction of the *current* quantity
}

function stopExitKind(kind: ExitState['stopKind']): ExitKind {
  if (kind === 'breakeven') return 'BREAKEVEN_STOP';
  if (kind === 'trail') return 'TRAILING_STOP';
  return 'STOP_LOSS';
}

/**
 * Advances a LONG or SHORT position by one bar (backtest) or one tick (live: open=high=low=close=price).
 * Conservative tie-break: if stop and target/partial are both touched in the same bar, the stop ALWAYS wins.
 * Mutates stop / partial / trailing state on the position.
 */
export function stepExit(
  pos: ExitState,
  bar: { open: number; high: number; low: number; close: number }
): ExitEvent[] {
  if (pos.side === 'SHORT') {
    // 1. Stop check FIRST (conservative tie-break)
    if (bar.open >= pos.stopLossPrice) {
      return [{ kind: stopExitKind(pos.stopKind), price: bar.open, fraction: 1 }];
    }
    if (bar.high >= pos.stopLossPrice) {
      return [{ kind: stopExitKind(pos.stopKind), price: pos.stopLossPrice, fraction: 1 }];
    }

    const events: ExitEvent[] = [];

    // 2. Partial take profit (price drops to or below partialAt)
    if (!pos.partialTaken && pos.partialAt !== null && bar.low <= pos.partialAt) {
      events.push({
        kind: 'PARTIAL_TAKE_PROFIT',
        price: Math.min(pos.partialAt, bar.open),
        fraction: 0.5,
      });
      pos.partialTaken = true;
      pos.breakevenLocked = true;
      const be = pos.entryPrice * 0.9985;
      if (be < pos.stopLossPrice) {
        pos.stopLossPrice = be;
        pos.stopKind = 'breakeven';
      }
    }

    // 3. Full take profit
    if (bar.low <= pos.takeProfitPrice) {
      events.push({
        kind: 'TAKE_PROFIT',
        price: Math.min(pos.takeProfitPrice, bar.open),
        fraction: 1,
      });
      return events;
    }

    // 4. Update low-water mark & ratchet trailing stop DOWN
    if (bar.low < pos.lowestPrice) pos.lowestPrice = bar.low;
    if (bar.high > pos.highestPrice) pos.highestPrice = bar.high;
    pos.bestPrice = pos.lowestPrice;

    const trailActive =
      pos.trailActivatePrice != null
        ? pos.bestPrice <= pos.trailActivatePrice
        : pos.partialTaken || pos.partialAt === null;

    if (trailActive) {
      let trail: number | null = null;
      if (pos.trailPct != null && pos.trailPct > 0) {
        trail = pos.bestPrice * (1 + pos.trailPct);
      }
      if (pos.trailDist != null && pos.trailDist > 0) {
        const distTrail = pos.bestPrice + pos.trailDist;
        trail = trail === null ? distTrail : Math.min(trail, distTrail);
      }
      if (trail !== null && trail < pos.stopLossPrice) {
        pos.stopLossPrice = trail;
        pos.stopKind = 'trail';
        if (trail <= pos.entryPrice * 0.9985) pos.breakevenLocked = true;
      }
    }

    return events;
  }

  // LONG
  // 1. Stop check FIRST (conservative tie-break)
  if (bar.open <= pos.stopLossPrice) {
    return [{ kind: stopExitKind(pos.stopKind), price: bar.open, fraction: 1 }];
  }
  if (bar.low <= pos.stopLossPrice) {
    return [{ kind: stopExitKind(pos.stopKind), price: pos.stopLossPrice, fraction: 1 }];
  }

  const events: ExitEvent[] = [];

  // 2. Partial take profit (price rises to or above partialAt)
  if (!pos.partialTaken && pos.partialAt !== null && bar.high >= pos.partialAt) {
    events.push({
      kind: 'PARTIAL_TAKE_PROFIT',
      price: Math.max(pos.partialAt, bar.open),
      fraction: 0.5,
    });
    pos.partialTaken = true;
    pos.breakevenLocked = true;
    const be = pos.entryPrice * 1.0015;
    if (be > pos.stopLossPrice) {
      pos.stopLossPrice = be;
      pos.stopKind = 'breakeven';
    }
  }

  // 3. Full take profit
  if (bar.high >= pos.takeProfitPrice) {
    events.push({
      kind: 'TAKE_PROFIT',
      price: Math.max(pos.takeProfitPrice, bar.open),
      fraction: 1,
    });
    return events;
  }

  // 4. Update high-water mark & ratchet trailing stop UP
  if (bar.high > pos.highestPrice) pos.highestPrice = bar.high;
  if (bar.low < pos.lowestPrice) pos.lowestPrice = bar.low;
  pos.bestPrice = pos.highestPrice;

  const trailActive =
    pos.trailActivatePrice != null
      ? pos.bestPrice >= pos.trailActivatePrice
      : pos.partialTaken || pos.partialAt === null;

  if (trailActive) {
    let trail: number | null = null;
    if (pos.trailPct != null && pos.trailPct > 0) {
      trail = pos.bestPrice * (1 - pos.trailPct);
    }
    if (pos.trailDist != null && pos.trailDist > 0) {
      const distTrail = pos.bestPrice - pos.trailDist;
      trail = trail === null ? distTrail : Math.max(trail, distTrail);
    }
    if (trail !== null && trail > pos.stopLossPrice) {
      pos.stopLossPrice = trail;
      pos.stopKind = 'trail';
      if (trail >= pos.entryPrice * 1.0015) pos.breakevenLocked = true;
    }
  }

  return events;
}

/** US regular session (Mon–Fri 09:30–16:00 New York), holidays not modelled */
export function isUsMarketOpen(date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const mins = hour * 60 + minute;
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}
