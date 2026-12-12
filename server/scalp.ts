import type { Candle, GateCheck, PositionSide, ScalpAnalysis } from '../shared/types.js';
import {
  calculateADX,
  calculateATR,
  calculateEMA,
  calculateEMASeries,
  meanTrueRange,
} from './indicators.js';

/**
 * Bidirectional 1H SCALP_1H ("短線狙擊") — Multi-Timeframe Volatility-Expansion Re-Alignment:
 *  ① 1D 趨勢   – Daily EMA20/EMA50 stack + close on trend side + 1D ADX14 >= 18
 *  ② 1D 蓄勢   – Daily non-exhausted / coiled regime (meanTR14 < meanTR60)
 *  ③ 1H 重排   – Hourly EMA20 crosses EMA50 back into daily trend + directional confirmation candle
 *  ④ 1H 擴張   – Hourly ATR14 / price >= 0.70% floor & ATR14 >= ATR50 volatility expansion
 *  ⑤ ATR 追蹤  – 2.5 ATR stop, 8R cap (SHORT floored at 0.25×price), 2.0 ATR Chandelier trail @ +1.0R
 *
 * Explicitly slices c1h to 160 bars and c1d to 120 bars so live (640-bar cache) and backtest
 * (160-bar slice) are 100% bit-for-bit identical (zero warm-up drift).
 */

const EMA_FAST = 20;
const EMA_SLOW = 50;
const D1_ADX_MIN = 18;
const D1_TR_FAST = 14;
const D1_TR_SLOW = 60;
const D1_VOL_MAX_RATIO = 1.0;
const H1_ATR_FAST = 14;
const H1_ATR_SLOW = 50;
const H1_VOL_MIN_RATIO = 1.0;
const MIN_ATR_PCT = 0.007; // 0.70% hourly ATR floor
const STOP_ATR = 2.5;
const TRAIL_ATR = 2.0;
const TRAIL_ACT_R = 1.0;
const CAP_R = 8.0;

const MIN_D1 = Math.max(65, D1_TR_SLOW + 2);
const MIN_H1 = Math.max(110, EMA_SLOW + 20, H1_ATR_SLOW + 20);

function gate(passed: boolean, label: string, detail: string): GateCheck {
  return { passed, label, detail };
}

function validBounds(side: PositionSide, price: number, stop: number, target: number): boolean {
  if (!(price > 0) || !(stop > 0) || !(target > 0)) return false;
  if (side === 'LONG') {
    return stop < price * 0.9975 && stop > price * 0.78 && target > price * 1.003;
  }
  return stop > price * 1.0025 && stop < price * 1.22 && target < price * 0.997;
}

/**
 * Pure daily regime gate for SCALP_1H (Gates ① + ②).
 * Exported so the backtester can cache it across hourly bars within the same day (100% bit-exact).
 */
export function scalpDailyBias(c1dRaw: Candle[]): PositionSide | null {
  const c1d = c1dRaw.length > 120 ? c1dRaw.slice(-120) : c1dRaw;
  if (c1d.length < MIN_D1) return null;

  const d1Closes = c1d.map((c) => c.close);
  const d1E20 = calculateEMA(d1Closes, 20);
  const d1E50 = calculateEMA(d1Closes, 50);
  const d1Close = c1d[c1d.length - 1].close;
  const bias: PositionSide | null =
    d1Close > d1E20 && d1E20 > d1E50
      ? 'LONG'
      : d1Close < d1E20 && d1E20 < d1E50
        ? 'SHORT'
        : null;
  if (!bias) return null;
  if (calculateADX(c1d.slice(-60), 14) < D1_ADX_MIN) return null;

  const d1TrFast = meanTrueRange(c1d, D1_TR_FAST);
  const d1TrSlow = meanTrueRange(c1d, D1_TR_SLOW);
  if (!(d1TrFast > 0 && d1TrSlow > 0 && d1TrFast < D1_VOL_MAX_RATIO * d1TrSlow)) return null;

  return bias;
}

export interface ScalpSignalResult {
  side: PositionSide;
  stop: number;
  target: number;
  trailDist: number;
  trailActivatePrice: number;
  atrPct: number;
  detail: string;
}

/**
 * Fast-fail evaluator for SCALP_1H used by evaluateStrategy() and backtester.
 * Bit-for-bit identical to analyzeScalp1h() readiness and levels, while short-circuiting
 * non-triggering bars before computing hourly EMAs/ATRs.
 */
export function evaluateScalp1hSignal(
  c1hRaw: Candle[],
  c1dRaw: Candle[],
  price: number,
  precomputedDailyBias?: PositionSide | null
): ScalpSignalResult | null {
  if (!(price > 0)) return null;
  const c1h = c1hRaw.length > 160 ? c1hRaw.slice(-160) : c1hRaw;
  if (c1h.length < MIN_H1) return null;

  const bias = precomputedDailyBias !== undefined ? precomputedDailyBias : scalpDailyBias(c1dRaw);
  if (!bias) return null;

  const n = c1h.length - 1;
  const latest = c1h[n];
  if (bias === 'LONG' && !(latest.close > latest.open)) return null;
  if (bias === 'SHORT' && !(latest.close < latest.open)) return null;

  const h1Closes = c1h.map((c) => c.close);
  const eFast = calculateEMASeries(h1Closes, EMA_FAST);
  const eSlow = calculateEMASeries(h1Closes, EMA_SLOW);

  const crossUp = eFast[n] > eSlow[n] && eFast[n - 1] <= eSlow[n - 1] && latest.close > latest.open;
  const crossDn = eFast[n] < eSlow[n] && eFast[n - 1] >= eSlow[n - 1] && latest.close < latest.open;
  if (bias === 'LONG' && !crossUp) return null;
  if (bias === 'SHORT' && !crossDn) return null;

  const atrFast = calculateATR(c1h, H1_ATR_FAST);
  const atrSlow = calculateATR(c1h, H1_ATR_SLOW);
  if (!(atrFast > 0 && atrSlow > 0)) return null;
  if (atrFast / price < MIN_ATR_PCT) return null;
  if (atrFast < H1_VOL_MIN_RATIO * atrSlow) return null;

  const stopDist = STOP_ATR * atrFast;
  const trailDist = TRAIL_ATR * atrFast;
  const stop = bias === 'LONG' ? price - stopDist : price + stopDist;
  const target =
    bias === 'LONG'
      ? price + CAP_R * stopDist
      : Math.max(price * 0.25, price - CAP_R * stopDist);
  const trailActivatePrice =
    bias === 'LONG' ? price + TRAIL_ACT_R * stopDist : price - TRAIL_ACT_R * stopDist;

  if (!validBounds(bias, price, stop, target)) return null;

  const atrPct = Number(((atrFast / price) * 100).toFixed(2));
  const expandRatio = (atrFast / atrSlow).toFixed(2);
  return {
    side: bias,
    stop,
    target,
    trailDist,
    trailActivatePrice,
    atrPct,
    detail: `1H 短線狙擊 ${bias}（1D 順勢蓄勢＋1H EMA20/50 重排，ATR ${atrPct}% / ${expandRatio}x 擴張，2.0 ATR 追蹤）`,
  };
}

/**
 * Full 5-gate UI diagnostic analyzer for MarketSnapshot.scalp.
 */
export function analyzeScalp1h(c1hRaw: Candle[], c1dRaw: Candle[], price: number): ScalpAnalysis {
  const pending = (label: string, detail: string) => gate(false, label, detail);
  const c1h = c1hRaw.length > 160 ? c1hRaw.slice(-160) : c1hRaw;
  const c1d = c1dRaw.length > 120 ? c1dRaw.slice(-120) : c1dRaw;

  if (!(price > 0) || c1d.length < MIN_D1 || c1h.length < MIN_H1) {
    return {
      gates: [
        pending('① 1D趨勢', '數據不足'),
        pending('② 1D蓄勢', '數據不足'),
        pending('③ 1H重排', '數據不足'),
        pending('④ 1H擴張', '數據不足'),
        pending('⑤ ATR追蹤', '數據不足'),
      ],
      passedCount: 0,
      ready: false,
      stop: null,
      target: null,
      trailDist: null,
      trailActivatePrice: null,
      atrPct: 0,
      detail: `數據不足（需 ≥${MIN_H1} 根 1H 與 ≥${MIN_D1} 根 1D K 線）`,
    };
  }

  // ① Daily Macro Trend Stack + ADX14 >= 18
  const d1Closes = c1d.map((c) => c.close);
  const d1E20 = calculateEMA(d1Closes, 20);
  const d1E50 = calculateEMA(d1Closes, 50);
  const d1Close = c1d[c1d.length - 1].close;
  const bias: PositionSide | undefined =
    d1Close > d1E20 && d1E20 > d1E50
      ? 'LONG'
      : d1Close < d1E20 && d1E20 < d1E50
        ? 'SHORT'
        : undefined;
  const d1Adx = calculateADX(c1d.slice(-60), 14);
  const g1Ok = Boolean(bias) && d1Adx >= D1_ADX_MIN;
  const g1 = gate(
    g1Ok,
    '① 1D趨勢',
    g1Ok
      ? `日線${bias === 'LONG' ? '多頭' : '空頭'}排列且 ADX ${d1Adx.toFixed(1)} ≥ ${D1_ADX_MIN}`
      : !bias
        ? '日線 EMA20/50 未順勢排列，等待明確主趨勢'
        : `日線 ADX 僅 ${d1Adx.toFixed(1)}（需 ≥${D1_ADX_MIN}）`
  );

  // ② Daily Coiled Volatility Regime (meanTR14 < meanTR60)
  const d1TrFast = meanTrueRange(c1d, D1_TR_FAST);
  const d1TrSlow = meanTrueRange(c1d, D1_TR_SLOW);
  const d1VolRatio = d1TrSlow > 0 ? d1TrFast / d1TrSlow : 1;
  const g2Ok = d1TrFast > 0 && d1TrSlow > 0 && d1TrFast < D1_VOL_MAX_RATIO * d1TrSlow;
  const g2 = gate(
    g2Ok,
    '② 1D蓄勢',
    g2Ok
      ? `日線非過熱蓄勢（TR14/TR60=${d1VolRatio.toFixed(2)} < 1.0）`
      : `日線波動過熱（TR14/TR60=${d1VolRatio.toFixed(2)} ≥ 1.0，防追高殺低）`
  );

  // ③ Hourly EMA20/50 Re-Alignment Cross + Directional Bar
  const h1Closes = c1h.map((c) => c.close);
  const eFast = calculateEMASeries(h1Closes, EMA_FAST);
  const eSlow = calculateEMASeries(h1Closes, EMA_SLOW);
  const n = c1h.length - 1;
  const latest = c1h[n];
  const crossUp = eFast[n] > eSlow[n] && eFast[n - 1] <= eSlow[n - 1] && latest.close > latest.open;
  const crossDn = eFast[n] < eSlow[n] && eFast[n - 1] >= eSlow[n - 1] && latest.close < latest.open;
  const g3Ok = (bias === 'LONG' && crossUp) || (bias === 'SHORT' && crossDn);
  const g3 = gate(
    g3Ok,
    '③ 1H重排',
    g3Ok
      ? `1H EMA20/50 順勢${bias === 'LONG' ? '金叉收陽' : '死叉收陰'}重新對齊`
      : bias === 'LONG'
        ? '等待 1H EMA20 上穿 EMA50 並收陽確認'
        : bias === 'SHORT'
          ? '等待 1H EMA20 下穿 EMA50 並收陰確認'
          : '等待日線確定方向後 1H EMA20/50 重排'
  );

  // ④ Hourly ATR% >= 0.70% & ATR14 >= ATR50 Volatility Expansion
  const atrFast = calculateATR(c1h, H1_ATR_FAST);
  const atrSlow = calculateATR(c1h, H1_ATR_SLOW);
  const atrFrac = atrFast > 0 ? atrFast / price : 0;
  const atrPct = Number((atrFrac * 100).toFixed(2));
  const h1ExpRatio = atrSlow > 0 ? atrFast / atrSlow : 0;
  const g4Ok =
    atrFast > 0 &&
    atrSlow > 0 &&
    atrFrac >= MIN_ATR_PCT &&
    atrFast >= H1_VOL_MIN_RATIO * atrSlow;
  const g4 = gate(
    g4Ok,
    '④ 1H擴張',
    g4Ok
      ? `1H ATR ${atrPct}%（≥0.70%）且波幅擴張 ${h1ExpRatio.toFixed(2)}x`
      : atrFrac < MIN_ATR_PCT
        ? `1H ATR 僅 ${atrPct}%（需 ≥0.70% 覆蓋成本）`
        : `1H ATR14/ATR50 僅 ${h1ExpRatio.toFixed(2)}x（需 ≥1.00x 擴張）`
  );

  // ⑤ 2.5 ATR Stop + 8R Cap + 2.0 ATR Chandelier Trail @ 1.0R
  let stop: number | null = null;
  let target: number | null = null;
  let trailDist: number | null = null;
  let trailActivatePrice: number | null = null;
  let g5Ok = false;

  if (bias && atrFast > 0) {
    const stopDist = STOP_ATR * atrFast;
    trailDist = TRAIL_ATR * atrFast;
    stop = bias === 'LONG' ? price - stopDist : price + stopDist;
    target =
      bias === 'LONG'
        ? price + CAP_R * stopDist
        : Math.max(price * 0.25, price - CAP_R * stopDist);
    trailActivatePrice =
      bias === 'LONG' ? price + TRAIL_ACT_R * stopDist : price - TRAIL_ACT_R * stopDist;
    g5Ok = validBounds(bias, price, stop, target);
  }

  const stopPct = stop !== null ? (Math.abs(price - stop) / price) * 100 : 0;
  const g5 = gate(
    g5Ok,
    '⑤ ATR追蹤',
    g5Ok
      ? `2.5 ATR 止損 ${stopPct.toFixed(2)}% · +1.0R 啟動 2.0 ATR 移動止盈`
      : bias
        ? `止損距離 ${stopPct.toFixed(2)}% 超出合理風控區間`
        : '等待方向確立後計算 ATR 風控位'
  );

  const gates = [g1, g2, g3, g4, g5];
  const passedCount = gates.filter((g) => g.passed).length;
  const ready = passedCount === 5;

  return {
    side: bias,
    gates,
    passedCount,
    ready,
    stop: g5Ok ? stop : null,
    target: g5Ok ? target : null,
    trailDist: g5Ok ? trailDist : null,
    trailActivatePrice: g5Ok ? trailActivatePrice : null,
    atrPct,
    detail: ready
      ? `1H 短線狙擊 ${bias}（1D 順勢蓄勢＋1H EMA20/50 重排，ATR ${atrPct}% / ${h1ExpRatio.toFixed(2)}x 擴張，2.0 ATR 追蹤）`
      : gates.find((g) => !g.passed)?.detail ?? '',
  };
}
