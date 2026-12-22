import type { Candle, PositionSide } from '../shared/types.js';
import { roundPrice } from './priceFormat.js';

export function calculateEMA(values: number[], period: number): number {
  if (values.length === 0) return 0;
  if (values.length < period) {
    return values.reduce((a, b) => a + b, 0) / values.length;
  }
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

export function calculateEMASeries(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(0);
  if (values.length === 0) return out;
  const k = 2 / (period + 1);
  let ema = values[0];
  out[0] = ema;
  for (let i = 1; i < values.length; i++) {
    if (i < period) {
      let sum = 0;
      for (let j = 0; j <= i; j++) sum += values[j];
      ema = sum / (i + 1);
    } else if (i === period) {
      let sum = 0;
      for (let j = 0; j < period; j++) sum += values[j];
      ema = (sum / period) * (1 - k) + values[i] * k;
    } else {
      ema = values[i] * k + ema * (1 - k);
    }
    out[i] = ema;
  }
  return out;
}

export function calculateATR(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose)));
  }
  if (trs.length < period) {
    return trs.reduce((a, b) => a + b, 0) / trs.length;
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

export function calculateADX(candles: Candle[], period = 14): number {
  if (candles.length < period * 2 + 1) return 0;
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  const tr: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const dn = candles[i - 1].low - candles[i].low;
    plusDM.push(up > dn && up > 0 ? up : 0);
    minusDM.push(dn > up && dn > 0 ? dn : 0);
    const prevClose = candles[i - 1].close;
    tr.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - prevClose),
        Math.abs(candles[i].low - prevClose)
      )
    );
  }
  let sTR = tr.slice(0, period).reduce((a, b) => a + b, 0);
  let sPDM = plusDM.slice(0, period).reduce((a, b) => a + b, 0);
  let sMDM = minusDM.slice(0, period).reduce((a, b) => a + b, 0);
  const dxs: number[] = [];
  for (let i = period; i < tr.length; i++) {
    sTR = sTR - sTR / period + tr[i];
    sPDM = sPDM - sPDM / period + plusDM[i];
    sMDM = sMDM - sMDM / period + minusDM[i];
    const pdi = sTR > 0 ? (100 * sPDM) / sTR : 0;
    const mdi = sTR > 0 ? (100 * sMDM) / sTR : 0;
    const sum = pdi + mdi;
    dxs.push(sum > 0 ? (100 * Math.abs(pdi - mdi)) / sum : 0);
  }
  if (dxs.length < period) {
    return dxs.length ? dxs.reduce((a, b) => a + b, 0) / dxs.length : 0;
  }
  let adx = dxs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxs.length; i++) {
    adx = (adx * (period - 1) + dxs[i]) / period;
  }
  return adx;
}

export function calculateROC(closes: number[], period: number): number {
  if (closes.length <= period) return 0;
  const prev = closes[closes.length - 1 - period];
  const curr = closes[closes.length - 1];
  return prev > 0 ? ((curr - prev) / prev) * 100 : 0;
}

/** Kaufman Efficiency Ratio over the last `period` bars: |close[n-1] - close[n-1-period]| / sum(|delta close|). */
export function calculateEfficiencyRatio(closes: number[], period = 20): number {
  const n = closes.length;
  if (n <= period) return 0;
  const netMove = Math.abs(closes[n - 1] - closes[n - 1 - period]);
  let pathLen = 0;
  for (let k = n - period; k < n; k++) {
    pathLen += Math.abs(closes[k] - closes[k - 1]);
  }
  return pathLen > 0 ? netMove / pathLen : 0;
}

/** Finite-window simple mean of True Range over the last `period` bars (zero warm-up drift). */
export function meanTrueRange(candles: Candle[], period: number): number {
  const n = candles.length;
  if (n < period + 1) return 0;
  let sum = 0;
  for (let i = n - period; i < n; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    sum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  }
  return sum / period;
}

/**
 * Shared Bidirectional HTF Daily Trend Gate (1D EMA20/EMA50 + 2-bar slope + ADX14 >= 20).
 * Returns 'LONG' in confirmed daily uptrend, 'SHORT' in confirmed daily downtrend, null in chop.
 */
export function dailyTrendBias(c1d: Candle[], price: number): PositionSide | null {
  if (c1d.length < 55) return null;
  if (calculateADX(c1d.slice(-60), 14) < 20) return null;
  const dC = c1d.map((c) => c.close);
  const dE20 = calculateEMASeries(dC, 20);
  const dE50 = calculateEMASeries(dC, 50);
  const dn = dC.length - 1;
  if (price > dE20[dn] && dE20[dn] > dE50[dn] && dE20[dn] > dE20[dn - 2]) return 'LONG';
  if (price < dE20[dn] && dE20[dn] < dE50[dn] && dE20[dn] < dE20[dn - 2]) return 'SHORT';
  return null;
}

export function calculateRSI(values: number[], period = 14): number {
  if (values.length <= period) return 50;
  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function computeTechnicalSignals(candles: Candle[], change24hPct: number) {
  const closes = candles.map((c) => c.close).filter((v) => Number.isFinite(v) && v > 0);
  const volumes = candles.map((c) => c.volume).filter((v) => Number.isFinite(v) && v >= 0);

  if (closes.length < 5) {
    return {
      rsi14: 50,
      ema9: closes[closes.length - 1] ?? 0,
      ema21: closes[closes.length - 1] ?? 0,
      volumeRatio: 1,
      momentumScore: Math.max(-100, Math.min(100, Math.round(change24hPct * 8))),
      sparkline: closes.slice(-24),
    };
  }

  const price = closes[closes.length - 1];
  const ema9 = calculateEMA(closes, 9);
  const ema21 = calculateEMA(closes, 21);
  const rsi14 = calculateRSI(closes, 14);

  const recentVols = volumes.slice(-4);
  const baselineVols = volumes.slice(-24, -4);
  const avgRecentVol = recentVols.length ? recentVols.reduce((a, b) => a + b, 0) / recentVols.length : 1;
  const avgBaseVol = baselineVols.length ? baselineVols.reduce((a, b) => a + b, 0) / baselineVols.length : avgRecentVol || 1;
  const volumeRatio = avgBaseVol > 0 ? Number((avgRecentVol / avgBaseVol).toFixed(2)) : 1;

  // Compute momentum score (-100 to +100)
  let score = 0;

  // 1. Trend alignment (EMA9 vs EMA21)
  const emaSpreadPct = ema21 > 0 ? ((ema9 - ema21) / ema21) * 100 : 0;
  score += Math.max(-35, Math.min(35, emaSpreadPct * 18));

  // 2. Price vs EMA9
  const priceVsEma9Pct = ema9 > 0 ? ((price - ema9) / ema9) * 100 : 0;
  score += Math.max(-20, Math.min(20, priceVsEma9Pct * 14));

  // 3. 24h momentum
  score += Math.max(-25, Math.min(25, change24hPct * 4.5));

  // 4. RSI sweet spot (52-68 healthy momentum; >78 overbought penalty; <30 oversold bounce potential)
  if (rsi14 >= 52 && rsi14 <= 68) {
    score += 12;
  } else if (rsi14 > 78) {
    score -= 18;
  } else if (rsi14 < 28) {
    score += 8; // mean-reversion bounce setup
  } else if (rsi14 >= 32 && rsi14 <= 45) {
    score -= 10;
  }

  // 5. Volume confirmation
  if (volumeRatio >= 1.4 && emaSpreadPct > 0) {
    score += 12;
  } else if (volumeRatio >= 1.6 && emaSpreadPct < 0) {
    score -= 12;
  }

  return {
    rsi14: Number(rsi14.toFixed(1)),
    ema9: roundPrice(ema9),
    ema21: roundPrice(ema21),
    volumeRatio,
    momentumScore: Math.max(-100, Math.min(100, Math.round(score))),
    sparkline: closes.slice(-24),
  };
}
