import type {
  Candle,
  GateCheck,
  PositionSide,
  StructureChecklist,
  SurgeMetrics,
} from '../shared/types.js';
import { calculateATR, calculateEMA } from './indicators.js';

// =========================================================================
// Bidirectional 4H STRUCTURE_123 (Impulse -> Higher-Low/Lower-High Pullback -> Vol Breakout)
// =========================================================================

const S123_EMA_SLOW = 100;
const S123_P1_LOOKBACK = 12;
const S123_P1_WINDOW_MAX = 22;
const S123_PB_BARS = 4;
const S123_MIN_LEG_ATR = 2.0;
const S123_MIN_PULL_ATR = 1.0;
const S123_VOL_LOOKBACK = 20;
const S123_MIN_VOL_MULT = 1.3;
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

export function evaluateStructureChecklist(c4h: Candle[], currentPrice: number): StructureChecklist {
  const n = c4h.length;
  const stats = computeOverlapAndFvg(c4h, null);

  if (!(currentPrice > 0) || n < S123_MIN_BARS) {
    const direction = makeGate(false, '① 趨勢', `等待 ≥${S123_MIN_BARS} 根 4H K 線`);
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

  // ① 4H Institutional Trend Stack (EMA20 / EMA50 / EMA100 + price vs EMA50)
  const closes = c4h.map((c) => c.close);
  const e20 = calculateEMA(closes, 20);
  const e50 = calculateEMA(closes, 50);
  const eSlow = calculateEMA(closes, S123_EMA_SLOW);
  const isLong = e20 > e50 && e50 > eSlow && currentPrice > e50;
  const isShort = e20 < e50 && e50 < eSlow && currentPrice < e50;
  const side: PositionSide | undefined = isLong ? 'LONG' : isShort ? 'SHORT' : undefined;
  const sideStats = computeOverlapAndFvg(c4h, side ?? null);

  const direction = makeGate(
    isLong || isShort,
    '① 趨勢',
    isLong
      ? '4H 多頭排列（EMA20>50>100，現價 > EMA50）'
      : isShort
        ? '4H 空頭排列（EMA20<50<100，現價 < EMA50）'
        : '4H 均線未對齊，震盪市觀望'
  );

  const atr = calculateATR(c4h.slice(-30), 14);
  if (!side || !(atr > 0)) {
    const phase = makeGate(false, '② ①號點', '等待 4H 趨勢確立');
    const strength = makeGate(false, '③ 推力', '等待 4H 趨勢確立');
    const timeframe = makeGate(false, '④ ②號回踩', '等待 4H 趨勢確立');
    const zone = makeGate(false, '⑤ 放量', '等待 4H 趨勢確立');
    const pattern123 = makeGate(false, '⑥ ③號突破', '等待 4H 趨勢確立');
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

  const i = n - 1;
  const cur = c4h[i];
  const prev = c4h[i - 1];
  const pb = S123_PB_BARS;

  // ⑤ Institutional Volume Breakout (>= 1.3x 20-bar mean volume)
  let volSum = 0;
  for (let k = i - S123_VOL_LOOKBACK; k < i; k++) volSum += c4h[k].volume;
  const avgVol = volSum / S123_VOL_LOOKBACK;
  const volRatio = avgVol > 0 ? cur.volume / avgVol : 1;
  const volOk = !(avgVol > 0 && cur.volume < S123_MIN_VOL_MULT * avgVol);
  const zone = makeGate(
    volOk,
    '⑤ 放量',
    volOk
      ? `突破量能 ${volRatio.toFixed(2)}x 均量（≥${S123_MIN_VOL_MULT}x）`
      : `量能僅 ${volRatio.toFixed(2)}x（需 ≥${S123_MIN_VOL_MULT}x 機構放量）`
  );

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

    // ③ Anchor 0 -> Point 1 impulse strength >= 2.0 ATR
    let anchorLow = Infinity;
    if (p1Idx !== -1) {
      for (let k = p1Idx - S123_P1_LOOKBACK; k < p1Idx; k++) {
        if (c4h[k].low < anchorLow) anchorLow = c4h[k].low;
      }
    }
    const legAtr = p1Confirmed && Number.isFinite(anchorLow) ? (p1High - anchorLow) / atr : 0;
    const strengthOk = p1Confirmed && p1High - anchorLow >= S123_MIN_LEG_ATR * atr;
    const strength = makeGate(
      strengthOk,
      '③ 推力',
      strengthOk
        ? `啟動推動腿 ${legAtr.toFixed(1)} ATR（≥${S123_MIN_LEG_ATR.toFixed(1)}）`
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

    // ⑥ Point 3 — fresh close breaking 4-bar pullback ceiling + valid stop/Chandelier
    let trig = -Infinity;
    for (let k = i - pb; k < i; k++) {
      if (c4h[k].high > trig) trig = c4h[k].high;
    }
    const freshBreak = cur.close > cur.open && cur.close > trig && prev.close <= trig;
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
        ? `4H 1-2-3 多頭突破回踩通道 $${trig.toFixed(2)}（${volRatio.toFixed(1)}x Vol，止損 ${(stopPct * 100).toFixed(1)}%，1.8 ATR 追蹤）`
        : `等待 4H 收陽突破近 ${pb} 根高點 $${trig.toFixed(2)}`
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
    const strengthOk = p1Confirmed && anchorHigh - p1Low >= S123_MIN_LEG_ATR * atr;
    const strength = makeGate(
      strengthOk,
      '③ 推力',
      strengthOk
        ? `下殺推動腿 ${legAtr.toFixed(1)} ATR（≥${S123_MIN_LEG_ATR.toFixed(1)}）`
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
    const freshBreak = cur.close < cur.open && cur.close < trig && prev.close >= trig;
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
        ? `4H 1-2-3 空頭跌破反彈通道 $${trig.toFixed(2)}（${volRatio.toFixed(1)}x Vol，止損 ${(stopPct * 100).toFixed(1)}%，1.8 ATR 追蹤）`
        : `等待 4H 收陰跌破近 ${pb} 根低點 $${trig.toFixed(2)}`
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
// Bidirectional 1D SURGE_SCALP (Volatility Squeeze + 25D Donchian Breakout + Chandelier Trail)
// =========================================================================

const SURGE_DONCH_LEN = 25;
const SURGE_TR_FAST = 14;
const SURGE_TR_SLOW = 60;
const SURGE_SQZ_RATIO = 1.0;
const SURGE_STOP_ATR = 2.0;
const SURGE_TRAIL_ATR = 2.5;
const SURGE_ACT_R = 1.0;
const SURGE_CAP_R = 8.0;
const SURGE_MIN_BARS = Math.max(SURGE_TR_SLOW + 2, SURGE_DONCH_LEN + 2);

/** Finite-window simple mean of True Range over the last `period` bars (zero warm-up drift). */
function meanTrueRange(candles: Candle[], period: number): number {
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
 * Bidirectional 1D Volatility Squeeze + Donchian Channel Breakout Detector:
 * - Volatility Compression: prior bar's 14D mean TR < 60D mean TR (coiled energy)
 * - Channel Breakout: close > prior 25D high & close > open (LONG), or
 *                     close < prior 25D low & close < open (SHORT)
 * - Risk & Exit: 2.0 ATR initial stop, 8R cap, 2.5 ATR Chandelier trail activated at 1.0R
 */
export function detectSurge(c1d: Candle[], price: number): SurgeMetrics {
  if (c1d.length < SURGE_MIN_BARS || !(price > 0)) {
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

  const latest = c1d[c1d.length - 1];
  let priorHigh = -Infinity;
  let priorLow = Infinity;
  let volSum = 0;
  for (let k = c1d.length - 1 - SURGE_DONCH_LEN; k < c1d.length - 1; k++) {
    if (c1d[k].high > priorHigh) priorHigh = c1d[k].high;
    if (c1d[k].low < priorLow) priorLow = c1d[k].low;
    volSum += c1d[k].volume;
  }
  const avgVol = volSum / SURGE_DONCH_LEN;
  const volRatio = avgVol > 0 ? latest.volume / avgVol : 1;
  const range = latest.high - latest.low;
  const bodyRatio = range > 0 ? Math.abs(latest.close - latest.open) / range : 0;

  const atr = calculateATR(c1d, 14);
  const stopDist = SURGE_STOP_ATR * atr;
  const trailDist = SURGE_TRAIL_ATR * atr;

  const upsideBreak = latest.close > priorHigh && latest.close > latest.open;
  const downsideBreak = latest.close < priorLow && latest.close < latest.open;

  const channelSpan = priorHigh - priorLow;
  const channelPos = channelSpan > 0 ? (latest.close - priorLow) / channelSpan : 0.5;
  const breakoutPct = upsideBreak
    ? priorHigh > 0
      ? ((latest.close - priorHigh) / priorHigh) * 100
      : 0
    : downsideBreak
      ? priorLow > 0
        ? ((latest.close - priorLow) / priorLow) * 100
        : 0
      : channelPos >= 0.5 && priorHigh > 0
        ? ((latest.close - priorHigh) / priorHigh) * 100
        : priorLow > 0
          ? ((latest.close - priorLow) / priorLow) * 100
          : 0;

  const velocityPct = Number(((1 - squeezeRatio) * 100).toFixed(2));

  // Score for UI radar meter (0–100): volatility compression + channel proximity / breakout
  let score = 0;
  if (squeezed) {
    score += Math.min(45, Math.round(30 + (1 - squeezeRatio) * 60));
  } else if (hasVolStats && squeezeRatio < 1.15) {
    score += 15;
  }
  if (upsideBreak || downsideBreak) {
    score += 45;
  } else {
    const edgeProximity = Math.max(channelPos, 1 - channelPos); // 0.5 mid -> 1.0 at band edge
    score += Math.round(Math.max(0, edgeProximity - 0.5) * 60);
  }
  if (bodyRatio >= 0.45) score += 10;
  const surgeScore = Math.max(0, Math.min(100, score));

  if (squeezed && atr > 0 && upsideBreak) {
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
        reason: `1D 波動壓縮（TR14/60=${squeezeRatio.toFixed(2)}）＋突破 25 日高點 $${priorHigh.toFixed(2)}`,
      };
    }
  }

  if (squeezed && atr > 0 && downsideBreak) {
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
        reason: `1D 波動壓縮（TR14/60=${squeezeRatio.toFixed(2)}）＋跌破 25 日低點 $${priorLow.toFixed(2)}`,
      };
    }
  }

  const leaningSide: PositionSide | undefined =
    channelPos >= 0.65 ? 'LONG' : channelPos <= 0.35 ? 'SHORT' : undefined;

  const reason = !squeezed
    ? `日線波動未壓縮（TR14/TR60=${squeezeRatio.toFixed(2)} ≥ 1.0），等待蓄勢`
    : leaningSide === 'SHORT'
      ? `日線波動蓄勢（${squeezeRatio.toFixed(2)}x），等待收陰跌破 25D 低點 $${priorLow.toFixed(2)}`
      : `日線波動蓄勢（${squeezeRatio.toFixed(2)}x），等待收陽突破 25D 高點 $${priorHigh.toFixed(2)}`;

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
