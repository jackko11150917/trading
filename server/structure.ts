import type {
  Candle,
  GateCheck,
  PositionSide,
  StructureChecklist,
  SurgeMetrics,
} from '../shared/types.js';
import {
  calculateADX,
  calculateATR,
  calculateEMA,
  calculateEMASeries,
  calculateEfficiencyRatio,
  meanTrueRange,
} from './indicators.js';

// =========================================================================
// Bidirectional 4H + 1D STRUCTURE_123 v2 (Dual-TF Alignment + Kaufman ER + 2.0x Vol + Close Conviction)
// =========================================================================

const S123_EMA_SLOW = 100;
const S123_P1_LOOKBACK = 12;
const S123_P1_WINDOW_MAX = 22;
const S123_PB_BARS = 4;
const S123_MIN_LEG_ATR = 2.0;
const S123_MIN_PULL_ATR = 1.0;
const S123_ER_PERIOD = 20;
const S123_MIN_ER = 0.25;
const S123_VOL_LOOKBACK = 20;
const S123_MIN_VOL_MULT = 2.0;
const S123_MIN_CLOSE_POS = 0.65;
const S123_STOP_ATR = 2.0;
const S123_STRUCT_PAD_ATR = 0.3;
const S123_TRAIL_ATR = 1.8;
const S123_TRAIL_ACT_R = 1.2;
const S123_TARGET_R = 8.0;
const S123_MIN_BARS = Math.max(S123_EMA_SLOW + 5, S123_P1_WINDOW_MAX + S123_P1_LOOKBACK + 5);

function computeOverlapAndFvg(candles: Candle[], side: PositionSide | null) {
  const recent = candles.slice(-14);
  if (recent.length < 4) {
    return { fvgCount: 0, overlapRatio: 1 };
  }

  let fvgCount = 0;
  for (let i = 2; i < recent.length; i++) {
    const bullFvg = recent[i].low > recent[i - 2].high && recent[i - 1].close > recent[i - 1].open;
    const bearFvg = recent[i].high < recent[i - 2].low && recent[i - 1].close < recent[i - 1].open;
    if (side === 'SHORT' ? bearFvg : side === 'LONG' ? bullFvg : bullFvg || bearFvg) {
      fvgCount += 1;
    }
  }

  let overlapSum = 0;
  let pairs = 0;
  for (let i = 1; i < recent.length; i++) {
    const c = recent[i];
    const prev = recent[i - 1];
    const overlapHi = Math.min(c.high, prev.high);
    const overlapLo = Math.max(c.low, prev.low);
    const overlap = Math.max(0, overlapHi - overlapLo);
    const union = Math.max(c.high, prev.high) - Math.min(c.low, prev.low);
    overlapSum += union > 0 ? overlap / union : 1;
    pairs += 1;
  }

  return {
    fvgCount,
    overlapRatio: Number((pairs > 0 ? overlapSum / pairs : 1).toFixed(2)),
  };
}

function makeGate(passed: boolean, label: string, detail: string): GateCheck {
  return { passed, label, detail };
}

export function evaluateStructureChecklist(
  c4hRaw: Candle[],
  c1dRaw: Candle[],
  currentPrice: number
): StructureChecklist {
  const c4h = c4hRaw.length > 160 ? c4hRaw.slice(-160) : c4hRaw;
  const c1d = c1dRaw.length > 120 ? c1dRaw.slice(-120) : c1dRaw;
  const n = c4h.length;
  const stats = computeOverlapAndFvg(c4h, null);

  if (!(currentPrice > 0) || n < S123_MIN_BARS || c1d.length < 55) {
    const direction = makeGate(false, '① 雙週期趨勢', `等待 ≥${S123_MIN_BARS} 根 4H 與 ≥55 根 1D K 線`);
    const phase = makeGate(false, '② ①號點', '數據不足');
    const strength = makeGate(false, '③ 推力', '數據不足');
    const timeframe = makeGate(false, '④ ②號回踩', '數據不足');
    const zone = makeGate(false, '⑤ 放量', '數據不足');
    const pattern123 = makeGate(false, '⑥ ③號突破', '數據不足');
    return {
      direction,
      phase,
      strength,
      timeframe,
      zone,
      pattern123,
      passedCount: 0,
      readyToEnter: false,
      supportZoneLow: null,
      supportZoneHigh: null,
      point2Stop: null,
      target: null,
      trailDist: null,
      trailActivatePrice: null,
      fvgCount: stats.fvgCount,
      overlapRatio: stats.overlapRatio,
    };
  }

  // ① Dual-Timeframe Institutional Trend Alignment (4H EMA20/50/100 + 1D EMA20/50)
  const closes = c4h.map((c) => c.close);
  const e20 = calculateEMA(closes, 20);
  const e50 = calculateEMA(closes, 50);
  const eSlow = calculateEMA(closes, S123_EMA_SLOW);
  const isLong = e20 > e50 && e50 > eSlow && currentPrice > e50;
  const isShort = e20 < e50 && e50 < eSlow && currentPrice < e50;
  const side: PositionSide | undefined = isLong ? 'LONG' : isShort ? 'SHORT' : undefined;
  const sideStats = computeOverlapAndFvg(c4h, side ?? null);

  const dc = c1d.map((c) => c.close);
  const de20 = calculateEMA(dc, 20);
  const de50 = calculateEMA(dc, 50);
  const d1Aligned = isLong
    ? de20 > de50 && currentPrice > de50
    : isShort
      ? de20 < de50 && currentPrice < de50
      : false;

  const dirOk = Boolean(side) && d1Aligned;
  const direction = makeGate(
    dirOk,
    '① 雙週期趨勢',
    dirOk
      ? isLong
        ? '4H＋1D 多頭共振（4H EMA20>50>100，1D EMA20>50）'
        : '4H＋1D 空頭共振（4H EMA20<50<100，1D EMA20<50）'
      : side
        ? '4H 與 1D 日線方向未共振，等待順勢對齊'
        : '4H 均線未對齊，震盪市觀望'
  );

  const atr = calculateATR(c4h.slice(-30), 14);
  if (!dirOk || !(atr > 0)) {
    const waitMsg = !dirOk ? '等待 4H＋1D 趨勢共振' : '4H 波動率數據異常';
    const phase = makeGate(false, '② ①號點', waitMsg);
    const strength = makeGate(false, '③ 推力', waitMsg);
    const timeframe = makeGate(false, '④ ②號回踩', waitMsg);
    const zone = makeGate(false, '⑤ 放量', waitMsg);
    const pattern123 = makeGate(false, '⑥ ③號突破', waitMsg);
    const gates = [direction, phase, strength, timeframe, zone, pattern123];
    return {
      side,
      direction,
      phase,
      strength,
      timeframe,
      zone,
      pattern123,
      passedCount: gates.filter((g) => g.passed).length,
      readyToEnter: false,
      supportZoneLow: null,
      supportZoneHigh: null,
      point2Stop: null,
      target: null,
      trailDist: null,
      trailActivatePrice: null,
      fvgCount: sideStats.fvgCount,
      overlapRatio: sideStats.overlapRatio,
    };
  }

  // Anti-chop Kaufman Efficiency Ratio (20-bar ER >= 0.25)
  const er = calculateEfficiencyRatio(closes, S123_ER_PERIOD);
  const erOk = er >= S123_MIN_ER;

  const i = n - 1;
  const cur = c4h[i];
  const prev = c4h[i - 1];
  const pb = S123_PB_BARS;

  // ⑤ Institutional Breakout Volume (>= 2.0x 20-bar mean volume)
  let volSum = 0;
  for (let k = i - S123_VOL_LOOKBACK; k < i; k++) volSum += c4h[k].volume;
  const avgVol = volSum / S123_VOL_LOOKBACK;
  const volRatio = avgVol > 0 ? cur.volume / avgVol : 1;
  const volOk = !(avgVol > 0 && cur.volume < S123_MIN_VOL_MULT * avgVol);
  const zone = makeGate(
    volOk,
    '⑤ 放量',
    volOk
      ? `突破量能 ${volRatio.toFixed(2)}x 均量（≥${S123_MIN_VOL_MULT.toFixed(1)}x 機構級）`
      : `量能僅 ${volRatio.toFixed(2)}x（需 ≥${S123_MIN_VOL_MULT.toFixed(1)}x 機構放量）`
  );

  const rng = cur.high - cur.low;

  if (isLong) {
    // ② Point 1 — confirmed swing high in [i - 22 .. i - 4], highest of prior 12 bars
    let p1High = -Infinity;
    let p1Idx = -1;
    for (let k = i - S123_P1_WINDOW_MAX; k <= i - pb; k++) {
      if (c4h[k].high > p1High) {
        p1High = c4h[k].high;
        p1Idx = k;
      }
    }
    let p1Confirmed = p1Idx !== -1;
    if (p1Confirmed) {
      for (let k = p1Idx - S123_P1_LOOKBACK; k < p1Idx; k++) {
        if (c4h[k].high > p1High) {
          p1Confirmed = false;
          break;
        }
      }
    }
    const phase = makeGate(
      p1Confirmed,
      '② ①號點',
      p1Confirmed
        ? `確認 4H 擺動高點 ① $${p1High.toFixed(2)}`
        : '尚未形成有效 4H ① 號擺動高點'
    );

    // ③ Anchor 0 -> Point 1 impulse strength >= 2.0 ATR + Kaufman ER >= 0.25
    let anchorLow = Infinity;
    if (p1Idx !== -1) {
      for (let k = p1Idx - S123_P1_LOOKBACK; k < p1Idx; k++) {
        if (c4h[k].low < anchorLow) anchorLow = c4h[k].low;
      }
    }
    const legAtr = p1Confirmed && Number.isFinite(anchorLow) ? (p1High - anchorLow) / atr : 0;
    const legOk = p1Confirmed && p1High - anchorLow >= S123_MIN_LEG_ATR * atr;
    const strengthOk = legOk && erOk;
    const strength = makeGate(
      strengthOk,
      '③ 推力',
      strengthOk
        ? `推動腿 ${legAtr.toFixed(1)} ATR · 效率比 ER ${er.toFixed(2)}（順暢趨勢）`
        : !erOk
          ? `走勢震盪雜訊（ER ${er.toFixed(2)} < ${S123_MIN_ER}，防拉鋸）`
          : `啟動腿僅 ${legAtr.toFixed(1)} ATR（需 ≥${S123_MIN_LEG_ATR.toFixed(1)} ATR）`
    );

    // ④ Point 2 — orderly Higher-Low pullback (> anchorLow, >= 1.0 ATR, no break above p1High)
    let p2Low = Infinity;
    let p1BrokenEarlier = false;
    if (p1Idx !== -1) {
      for (let k = p1Idx + 1; k < i; k++) {
        if (c4h[k].high > p1High) p1BrokenEarlier = true;
        if (c4h[k].low < p2Low) p2Low = c4h[k].low;
      }
    }
    const pullAtr = p1Confirmed && Number.isFinite(p2Low) ? (p1High - p2Low) / atr : 0;
    const p2Ok =
      p1Confirmed &&
      !p1BrokenEarlier &&
      Number.isFinite(p2Low) &&
      p2Low > anchorLow &&
      p1High - p2Low >= S123_MIN_PULL_ATR * atr;
    const timeframe = makeGate(
      p2Ok,
      '④ ②號回踩',
      p2Ok
        ? `高底回踩 ② $${p2Low.toFixed(2)}（深度 ${pullAtr.toFixed(1)} ATR，守住起漲點）`
        : p1BrokenEarlier
          ? '① 號高點已提早被突破，結構失效'
          : `等待深度 ≥1.0 ATR 且高於起漲點嘅 ② 號回踩`
    );

    // ⑥ Point 3 — fresh close breaking 4-bar ceiling + close conviction (>= 65%) + valid stop/Chandelier
    let trig = -Infinity;
    for (let k = i - pb; k < i; k++) {
      if (c4h[k].high > trig) trig = c4h[k].high;
    }
    const closePos = rng > 0 ? (cur.close - cur.low) / rng : 0;
    const closeConvictionOk = rng > 0 && cur.close > cur.open && closePos >= S123_MIN_CLOSE_POS;
    const freshBreak = closeConvictionOk && cur.close > trig && prev.close <= trig;
    const rawStop = Number.isFinite(p2Low)
      ? Math.min(p2Low - S123_STRUCT_PAD_ATR * atr, currentPrice - S123_STOP_ATR * atr)
      : null;
    const risk = rawStop !== null ? currentPrice - rawStop : 0;
    const stopPct = rawStop !== null ? risk / currentPrice : 0;
    const target = rawStop !== null ? currentPrice + S123_TARGET_R * risk : null;
    const trailDist = S123_TRAIL_ATR * atr;
    const trailActivatePrice = rawStop !== null ? currentPrice + S123_TRAIL_ACT_R * risk : null;
    const stopOk =
      rawStop !== null &&
      target !== null &&
      rawStop > 0 &&
      target > 0 &&
      stopPct >= 0.005 &&
      stopPct <= 0.14 &&
      rawStop < currentPrice * 0.9975 &&
      rawStop > currentPrice * 0.78 &&
      target > currentPrice * 1.003;

    const p123Ok = freshBreak && stopOk;
    const pattern123 = makeGate(
      p123Ok,
      '⑥ ③號突破',
      p123Ok
        ? `4H 1-2-3 多頭突破 $${trig.toFixed(2)}（${volRatio.toFixed(1)}x Vol · 收於高區 ${(closePos * 100).toFixed(0)}% · 1.8 ATR 追蹤）`
        : `等待 4H 強陽（收於上 35% 區間）突破近 ${pb} 根高點 $${trig.toFixed(2)}`
    );

    const gates = [direction, phase, strength, timeframe, zone, pattern123];
    const passedCount = gates.filter((g) => g.passed).length;
    return {
      side: 'LONG',
      direction,
      phase,
      strength,
      timeframe,
      zone,
      pattern123,
      passedCount,
      readyToEnter: passedCount === 6,
      supportZoneLow: Number.isFinite(p2Low) ? p2Low : null,
      supportZoneHigh: Number.isFinite(trig) ? trig : null,
      point2Stop: rawStop,
      target,
      trailDist,
      trailActivatePrice,
      fvgCount: sideStats.fvgCount,
      overlapRatio: sideStats.overlapRatio,
    };
  } else {
    // SHORT mirror
    let p1Low = Infinity;
    let p1Idx = -1;
    for (let k = i - S123_P1_WINDOW_MAX; k <= i - pb; k++) {
      if (c4h[k].low < p1Low) {
        p1Low = c4h[k].low;
        p1Idx = k;
      }
    }
    let p1Confirmed = p1Idx !== -1;
    if (p1Confirmed) {
      for (let k = p1Idx - S123_P1_LOOKBACK; k < p1Idx; k++) {
        if (c4h[k].low < p1Low) {
          p1Confirmed = false;
          break;
        }
      }
    }
    const phase = makeGate(
      p1Confirmed,
      '② ①號點',
      p1Confirmed
        ? `確認 4H 擺動低點 ① $${p1Low.toFixed(2)}`
        : '尚未形成有效 4H ① 號擺動低點'
    );

    let anchorHigh = -Infinity;
    if (p1Idx !== -1) {
      for (let k = p1Idx - S123_P1_LOOKBACK; k < p1Idx; k++) {
        if (c4h[k].high > anchorHigh) anchorHigh = c4h[k].high;
      }
    }
    const legAtr = p1Confirmed && Number.isFinite(anchorHigh) ? (anchorHigh - p1Low) / atr : 0;
    const legOk = p1Confirmed && anchorHigh - p1Low >= S123_MIN_LEG_ATR * atr;
    const strengthOk = legOk && erOk;
    const strength = makeGate(
      strengthOk,
      '③ 推力',
      strengthOk
        ? `下殺推動腿 ${legAtr.toFixed(1)} ATR · 效率比 ER ${er.toFixed(2)}（順暢跌勢）`
        : !erOk
          ? `走勢震盪雜訊（ER ${er.toFixed(2)} < ${S123_MIN_ER}，防拉鋸）`
          : `下殺腿僅 ${legAtr.toFixed(1)} ATR（需 ≥${S123_MIN_LEG_ATR.toFixed(1)} ATR）`
    );

    let p2High = -Infinity;
    let p1BrokenEarlier = false;
    if (p1Idx !== -1) {
      for (let k = p1Idx + 1; k < i; k++) {
        if (c4h[k].low < p1Low) p1BrokenEarlier = true;
        if (c4h[k].high > p2High) p2High = c4h[k].high;
      }
    }
    const pullAtr = p1Confirmed && Number.isFinite(p2High) ? (p2High - p1Low) / atr : 0;
    const p2Ok =
      p1Confirmed &&
      !p1BrokenEarlier &&
      Number.isFinite(p2High) &&
      p2High < anchorHigh &&
      p2High - p1Low >= S123_MIN_PULL_ATR * atr;
    const timeframe = makeGate(
      p2Ok,
      '④ ②號回踩',
      p2Ok
        ? `低頂反彈 ② $${p2High.toFixed(2)}（幅度 ${pullAtr.toFixed(1)} ATR，未破前頂）`
        : p1BrokenEarlier
          ? '① 號低點已提早被跌破，結構失效'
          : `等待反彈 ≥1.0 ATR 且低於前頂嘅 ② 號結構`
    );

    let trig = Infinity;
    for (let k = i - pb; k < i; k++) {
      if (c4h[k].low < trig) trig = c4h[k].low;
    }
    const closePos = rng > 0 ? (cur.high - cur.close) / rng : 0;
    const closeConvictionOk = rng > 0 && cur.close < cur.open && closePos >= S123_MIN_CLOSE_POS;
    const freshBreak = closeConvictionOk && cur.close < trig && prev.close >= trig;
    const rawStop = Number.isFinite(p2High)
      ? Math.max(p2High + S123_STRUCT_PAD_ATR * atr, currentPrice + S123_STOP_ATR * atr)
      : null;
    const risk = rawStop !== null ? rawStop - currentPrice : 0;
    const stopPct = rawStop !== null ? risk / currentPrice : 0;
    const target =
      rawStop !== null ? Math.max(currentPrice * 0.25, currentPrice - S123_TARGET_R * risk) : null;
    const trailDist = S123_TRAIL_ATR * atr;
    const trailActivatePrice = rawStop !== null ? currentPrice - S123_TRAIL_ACT_R * risk : null;
    const stopOk =
      rawStop !== null &&
      target !== null &&
      rawStop > 0 &&
      target > 0 &&
      stopPct >= 0.005 &&
      stopPct <= 0.14 &&
      rawStop > currentPrice * 1.0025 &&
      rawStop < currentPrice * 1.22 &&
      target < currentPrice * 0.997;

    const p123Ok = freshBreak && stopOk;
    const pattern123 = makeGate(
      p123Ok,
      '⑥ ③號突破',
      p123Ok
        ? `4H 1-2-3 空頭跌破 $${trig.toFixed(2)}（${volRatio.toFixed(1)}x Vol · 收於低區 ${(closePos * 100).toFixed(0)}% · 1.8 ATR 追蹤）`
        : `等待 4H 強陰（收於下 35% 區間）跌破近 ${pb} 根低點 $${trig.toFixed(2)}`
    );

    const gates = [direction, phase, strength, timeframe, zone, pattern123];
    const passedCount = gates.filter((g) => g.passed).length;
    return {
      side: 'SHORT',
      direction,
      phase,
      strength,
      timeframe,
      zone,
      pattern123,
      passedCount,
      readyToEnter: passedCount === 6,
      supportZoneLow: Number.isFinite(trig) ? trig : null,
      supportZoneHigh: Number.isFinite(p2High) ? p2High : null,
      point2Stop: rawStop,
      target,
      trailDist,
      trailActivatePrice,
      fvgCount: sideStats.fvgCount,
      overlapRatio: sideStats.overlapRatio,
    };
  }
}

// =========================================================================
// Bidirectional 1D SURGE_SCALP v2 (Volatility Squeeze + Keltner Channel 1.6 ATR + ADX <= 23)
// =========================================================================

const SURGE_TR_FAST = 14;
const SURGE_TR_SLOW = 60;
const SURGE_SQZ_RATIO = 1.0;
const SURGE_EMA_PERIOD = 20;
const SURGE_KC_MULT = 1.6;
const SURGE_MAX_ADX = 23;
const SURGE_STOP_ATR = 2.0;
const SURGE_TRAIL_ATR = 2.5;
const SURGE_ACT_R = 1.0;
const SURGE_CAP_R = 8.0;
const SURGE_MIN_BARS = Math.max(SURGE_TR_SLOW + 2, SURGE_EMA_PERIOD + 5, 65);

/**
 * Bidirectional 1D Volatility Squeeze + Keltner Channel Breakout Detector:
 * - Volatility Compression: prior bar's 14D mean TR < 60D mean TR (coiled energy)
 * - Anti-Exhaustion Regime: 1D ADX14 <= 23 (fresh breakout from compressed base)
 * - Keltner Channel Breakout: close crosses outside EMA20 ± 1.60 * ATR14 with directional bar
 * - Risk & Exit: 2.0 ATR initial stop, 8R cap, 2.5 ATR Chandelier trail activated at 1.0R
 */
export function detectSurge(c1dRaw: Candle[], price: number): SurgeMetrics {
  const c1d = c1dRaw.length > 120 ? c1dRaw.slice(-120) : c1dRaw;
  const n = c1d.length;
  if (n < SURGE_MIN_BARS || !(price > 0)) {
    return {
      isSurging: false,
      surgeScore: 0,
      breakoutPct: 0,
      volumeSpike: 1,
      bodyRatio: 0,
      velocityPct: 0,
      stop: null,
      target: null,
      trailDist: null,
      trailActivatePrice: null,
      reason: `等待足夠 1D K 線數據（需 ≥${SURGE_MIN_BARS} 日）`,
    };
  }

  const prior = c1d.slice(0, -1);
  const trFast = meanTrueRange(prior, SURGE_TR_FAST);
  const trSlow = meanTrueRange(prior, SURGE_TR_SLOW);
  const hasVolStats = trFast > 0 && trSlow > 0;
  const squeezed = hasVolStats && trFast < trSlow * SURGE_SQZ_RATIO;
  const squeezeRatio = hasVolStats ? trFast / trSlow : 1;

  const adx = calculateADX(c1d, 14);
  const adxOk = adx <= SURGE_MAX_ADX;

  const atrNow = calculateATR(c1d, 14);
  const atrPrev = calculateATR(prior, 14);
  const hasAtr = atrNow > 0 && atrPrev > 0;

  const closes = c1d.map((c) => c.close);
  const emaSeries = calculateEMASeries(closes, SURGE_EMA_PERIOD);
  const cur = c1d[n - 1];
  const prev = c1d[n - 2];

  const upBand = emaSeries[n - 1] + SURGE_KC_MULT * atrNow;
  const dnBand = emaSeries[n - 1] - SURGE_KC_MULT * atrNow;
  const prevUpBand = emaSeries[n - 2] + SURGE_KC_MULT * atrPrev;
  const prevDnBand = emaSeries[n - 2] - SURGE_KC_MULT * atrPrev;

  const upsideBreak = hasAtr && cur.close > upBand && prev.close <= prevUpBand && cur.close > cur.open;
  const downsideBreak = hasAtr && cur.close < dnBand && prev.close >= prevDnBand && cur.close < cur.open;

  let volSum = 0;
  for (let k = n - 21; k < n - 1; k++) volSum += c1d[k].volume;
  const avgVol = volSum / 20;
  const volRatio = avgVol > 0 ? cur.volume / avgVol : 1;
  const range = cur.high - cur.low;
  const bodyRatio = range > 0 ? Math.abs(cur.close - cur.open) / range : 0;

  const channelSpan = upBand - dnBand;
  const channelPos = channelSpan > 0 ? (cur.close - dnBand) / channelSpan : 0.5;
  const breakoutPct = upsideBreak
    ? upBand > 0
      ? ((cur.close - upBand) / upBand) * 100
      : 0
    : downsideBreak
      ? dnBand > 0
        ? ((cur.close - dnBand) / dnBand) * 100
        : 0
      : channelPos >= 0.5 && upBand > 0
        ? ((cur.close - upBand) / upBand) * 100
        : dnBand > 0
          ? ((cur.close - dnBand) / dnBand) * 100
          : 0;

  const velocityPct = Number(((1 - squeezeRatio) * 100).toFixed(2));

  // Score for UI radar meter (0–100): compression + low-ADX fresh base + Keltner edge/breakout
  let score = 0;
  if (squeezed) {
    score += Math.min(35, Math.round(22 + (1 - squeezeRatio) * 50));
  } else if (hasVolStats && squeezeRatio < 1.15) {
    score += 10;
  }
  if (adxOk) score += 15;
  if (upsideBreak || downsideBreak) {
    score += 40;
  } else {
    const edgeProximity = Math.max(channelPos, 1 - channelPos);
    score += Math.round(Math.max(0, edgeProximity - 0.5) * 55);
  }
  if (bodyRatio >= 0.45) score += 10;
  const surgeScore = Math.max(0, Math.min(100, score));

  const stopDist = SURGE_STOP_ATR * atrNow;
  const trailDist = SURGE_TRAIL_ATR * atrNow;

  if (squeezed && adxOk && hasAtr && upsideBreak) {
    const stop = price - stopDist;
    const target = price + SURGE_CAP_R * stopDist;
    const valid =
      stop > 0 && target > 0 && stop < price * 0.9975 && stop > price * 0.78 && target > price * 1.003;
    if (valid) {
      return {
        side: 'LONG',
        isSurging: true,
        surgeScore: Math.max(90, surgeScore),
        breakoutPct: Number(breakoutPct.toFixed(2)),
        volumeSpike: Number(volRatio.toFixed(2)),
        bodyRatio: Number(bodyRatio.toFixed(2)),
        velocityPct,
        stop,
        target,
        trailDist,
        trailActivatePrice: price + SURGE_ACT_R * stopDist,
        reason: `1D 壓縮爆發（TR14/60=${squeezeRatio.toFixed(2)}，ADX ${adx.toFixed(1)}）＋突破肯特納上軌 $${upBand.toFixed(2)}`,
      };
    }
  }

  if (squeezed && adxOk && hasAtr && downsideBreak) {
    const stop = price + stopDist;
    const target = Math.max(price * 0.25, price - SURGE_CAP_R * stopDist);
    const valid =
      stop > 0 && target > 0 && stop > price * 1.0025 && stop < price * 1.22 && target < price * 0.997;
    if (valid) {
      return {
        side: 'SHORT',
        isSurging: true,
        surgeScore: Math.max(90, surgeScore),
        breakoutPct: Number(breakoutPct.toFixed(2)),
        volumeSpike: Number(volRatio.toFixed(2)),
        bodyRatio: Number(bodyRatio.toFixed(2)),
        velocityPct,
        stop,
        target,
        trailDist,
        trailActivatePrice: price - SURGE_ACT_R * stopDist,
        reason: `1D 壓縮破底（TR14/60=${squeezeRatio.toFixed(2)}，ADX ${adx.toFixed(1)}）＋跌破肯特納下軌 $${dnBand.toFixed(2)}`,
      };
    }
  }

  const leaningSide: PositionSide | undefined =
    channelPos >= 0.65 ? 'LONG' : channelPos <= 0.35 ? 'SHORT' : undefined;

  const reason = !squeezed
    ? `日線波動未壓縮（TR14/TR60=${squeezeRatio.toFixed(2)} ≥ 1.0），等待蓄勢`
    : !adxOk
      ? `日線 ADX ${adx.toFixed(1)} > ${SURGE_MAX_ADX}（趨勢過熟，避免追高）`
      : leaningSide === 'SHORT'
        ? `日線低波蓄勢（ADX ${adx.toFixed(1)}），等待跌破肯特納下軌 $${dnBand.toFixed(2)}`
        : `日線低波蓄勢（ADX ${adx.toFixed(1)}），等待突破肯特納上軌 $${upBand.toFixed(2)}`;

  return {
    side: leaningSide,
    isSurging: false,
    surgeScore,
    breakoutPct: Number(breakoutPct.toFixed(2)),
    volumeSpike: Number(volRatio.toFixed(2)),
    bodyRatio: Number(bodyRatio.toFixed(2)),
    velocityPct,
    stop: null,
    target: null,
    trailDist: null,
    trailActivatePrice: null,
    reason,
  };
}
