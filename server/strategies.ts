import type {
  AssetClass,
  AutoStrategy,
  Candle,
  PositionSide,
  RiskConfig,
  StrategyTimeframe,
} from '../shared/types.js';
import { calculateEMA } from './indicators.js';
import { evaluateScalp1hSignal } from './scalp.js';
import { analyzeSmc } from './smc.js';

/** Primary evaluation/exit timeframe per strategy (all 4 v7 AI engines operate on 1H fast cycles!). */
export const STRATEGY_TIMEFRAME: Record<AutoStrategy, StrategyTimeframe> = {
  XS_FLOW: '1h',
  XS_ALPHA: '1h',
  SCALP_1H: '1h',
  SMC: '1h', // 4H sweep signal stepped on 1H bars for 23h fast average holding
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
  btcBearConfirmed?: boolean;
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
  /** Optional hard time-stop in hours (used by 36h cross-sectional AI engines). */
  maxHoldHours?: number | null;
  thesis: string;
}

export function validSignal(side: PositionSide, price: number, stop: number, target: number): boolean {
  if (!(price > 0) || !(stop > 0) || !(target > 0)) return false;
  if (side === 'LONG') {
    return stop < price * 0.9975 && stop > price * 0.72 && target > price * 1.003;
  }
  return stop > price * 1.0025 && stop < price * 1.28 && target < price * 0.997;
}

export function regimeAllowsLong(c1d: Candle[], price: number): boolean {
  if (c1d.length < 55) return false;
  const closes = c1d.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  return price > ema50 && ema20 > ema50;
}

export function regimeAllowsShort(c1d: Candle[], price: number): boolean {
  if (c1d.length < 55) return false;
  const closes = c1d.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  return price < ema50 && ema20 < ema50;
}

/**
 * Single-asset evaluator for SCALP_1H v2 and SMC v2.
 * Cross-sectional engines (XS_FLOW, XS_ALPHA) are evaluated simultaneously across all 40 coins in crossSectional.ts.
 */
export function evaluateStrategy(strategy: AutoStrategy, ctx: StrategyContext): EntrySignal | null {
  const { price } = ctx;
  if (!(price > 0)) return null;

  switch (strategy) {
    case 'SCALP_1H': {
      const scalp = evaluateScalp1hSignal(
        ctx.c1h,
        ctx.c1d,
        price,
        undefined,
        ctx.btcBearConfirmed ?? false
      );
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
        maxHoldHours: null,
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
        maxHoldHours: null,
        thesis: smc.detail,
      };
    }

    case 'XS_FLOW':
    case 'XS_ALPHA':
      // Evaluated cross-sectionally across all 40 coins via evaluateCrossSectionalLive()
      return null;
  }
}

/** Severe opposing breaking-news shock exit check (optional live protection). */
export function newsShockExit(newsScore: number, side: PositionSide): boolean {
  return side === 'LONG' ? newsScore <= -45 : newsScore >= 45;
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
 * Advances a LONG or SHORT position by one bar (backtest) or one tick (live).
 * Conservative tie-break: if stop and target/partial are both touched in the same bar, the stop ALWAYS wins.
 * Mutates stop / partial / trailing state on the position.
 */
export function stepExit(
  pos: ExitState,
  bar: { open: number; high: number; low: number; close: number }
): ExitEvent[] {
  if (pos.side === 'SHORT') {
    if (bar.open >= pos.stopLossPrice) {
      return [{ kind: stopExitKind(pos.stopKind), price: bar.open, fraction: 1 }];
    }
    if (bar.high >= pos.stopLossPrice) {
      return [{ kind: stopExitKind(pos.stopKind), price: pos.stopLossPrice, fraction: 1 }];
    }

    const events: ExitEvent[] = [];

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

    if (bar.low <= pos.takeProfitPrice) {
      events.push({
        kind: 'TAKE_PROFIT',
        price: Math.min(pos.takeProfitPrice, bar.open),
        fraction: 1,
      });
      return events;
    }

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
  if (bar.open <= pos.stopLossPrice) {
    return [{ kind: stopExitKind(pos.stopKind), price: bar.open, fraction: 1 }];
  }
  if (bar.low <= pos.stopLossPrice) {
    return [{ kind: stopExitKind(pos.stopKind), price: pos.stopLossPrice, fraction: 1 }];
  }

  const events: ExitEvent[] = [];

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

  if (bar.high >= pos.takeProfitPrice) {
    events.push({
      kind: 'TAKE_PROFIT',
      price: Math.max(pos.takeProfitPrice, bar.open),
      fraction: 1,
    });
    return events;
  }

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

/** US regular session (kept for compatibility if any stock asset is ever queried) */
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
