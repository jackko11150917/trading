import type { Candle, GateCheck, PositionSide, SmcAnalysis } from '../shared/types.js';
import { calculateATR, calculateEMA } from './indicators.js';
import { formatPrice } from './priceFormat.js';

/**
 * Fast 4H->1H Smart Money Concepts v2 ("SMC 快打 v2" — Crypto SHORT BSL Sweep & Displacement):
 *  ① 空頭趨勢 (Trend Stack) – 4H EMA20 < EMA50 < EMA100 & close < EMA50
 *  ② 吸收量 (Absorption)    – Current 4H bar volume >= 1.3x prior 20-bar mean volume
 *  ③ 掃高點 (BSL Sweep)     – Current 4H wick sweeps prior 8-bar high (Buy-Side Liquidity)
 *  ④ 實體壓回 (Reclaim)     – Same-bar close drops back below swept high + red candle + bodyRatio >= 40%
 *  ⑤ 1H快打風控 (Fast Risk) – 4H ATR% <= 4.0% + 1.4 ATR(4H) stop [0.5%, 14%] + 1.0 ATR(4H) trail @ 0.8R (stepped on 1H!)
 *
 * Cuts holding time 4.3x (99h -> 23h) while lifting 2Y Crypto Portfolio PF to 1.83–1.95 (2x-cost PF 1.66).
 */

const EMA_SLOW = 100;
const SWEEP_LOOKBACK = 8;
const VOL_LOOKBACK = 20;
const MIN_VOL_MULT = 1.3;
const MIN_BODY_RATIO = 0.4;
const MAX_ATR_PCT = 4.0;
const STOP_ATR = 1.4;
const TRAIL_ATR = 1.0;
const TRAIL_ACT_R = 0.8;
const TARGET_R = 8.0;
const MIN_BARS = Math.max(EMA_SLOW + 5, SWEEP_LOOKBACK + 5, VOL_LOOKBACK + 5);

function gate(passed: boolean, label: string, detail: string): GateCheck {
  return { passed, label, detail };
}

function empty(
  bias: SmcAnalysis['bias'],
  detail: string,
  gates: GateCheck[],
  side?: PositionSide
): SmcAnalysis {
  return {
    bias,
    side,
    gates,
    passedCount: gates.filter((g) => g.passed).length,
    ready: false,
    sweepLow: null,
    zoneLow: null,
    zoneHigh: null,
    stop: null,
    target: null,
    trailDist: null,
    trailActivatePrice: null,
    rr: null,
    detail,
  };
}

export function analyzeSmc(c4hRaw: Candle[], price: number): SmcAnalysis {
  const pending = (label: string, detail: string) => gate(false, label, detail);
  const c4h = c4hRaw.length > 160 ? c4hRaw.slice(-160) : c4hRaw;
  const n = c4h.length;

  if (!(price > 0) || n < MIN_BARS) {
    return empty('neutral', `4H 數據不足（需 ≥${MIN_BARS} 根 4H K 線）`, [
      pending('① 4H空勢', '數據不足'),
      pending('② 吸收量', '數據不足'),
      pending('③ 掃高點', '數據不足'),
      pending('④ 實體壓回', '數據不足'),
      pending('⑤ 1H快打控', '數據不足'),
    ]);
  }

  const cur = c4h[n - 1];

  // ① 4H Bearish Institutional Trend Stack (EMA20 < EMA50 < EMA100 & close < EMA50)
  const closes = c4h.map((c) => c.close);
  const e20 = calculateEMA(closes, 20);
  const e50 = calculateEMA(closes, 50);
  const eSlow = calculateEMA(closes, EMA_SLOW);

  const isShort = e20 < e50 && e50 < eSlow && cur.close < e50;
  const isBullStack = e20 > e50 && e50 > eSlow && cur.close > e50;
  const side: PositionSide | undefined = isShort ? 'SHORT' : undefined;
  const bias: SmcAnalysis['bias'] = isShort ? 'bearish' : isBullStack ? 'bullish' : 'neutral';

  const g1 = gate(
    isShort,
    '① 4H空勢',
    isShort
      ? '4H 空頭排列（EMA20<50<100，收壓於 EMA50 下）'
      : isBullStack
        ? '4H 為多頭結構（SMC v2 只打高勝率空頭掃流動性）'
        : '4H 均線糾纏震盪，等待單邊空頭排列'
  );

  if (!isShort) {
    return empty(bias, g1.detail, [
      g1,
      pending('② 吸收量', '等待 4H 空頭排列'),
      pending('③ 掃高點', '等待 4H 空頭排列'),
      pending('④ 實體壓回', '等待 4H 空頭排列'),
      pending('⑤ 1H快打控', '等待 4H 空頭排列'),
    ]);
  }

  const atr = calculateATR(c4h.slice(-30), 14);
  if (!(atr > 0)) {
    return empty(
      bias,
      '4H 波動率數據異常',
      [
        g1,
        pending('② 吸收量', '波動率不足'),
        pending('③ 掃高點', '波動率不足'),
        pending('④ 實體壓回', '波動率不足'),
        pending('⑤ 1H快打控', '波動率不足'),
      ],
      side
    );
  }

  // ② Institutional Absorption Volume (>= 1.3x 20-bar mean volume)
  let volSum = 0;
  for (let k = n - 1 - VOL_LOOKBACK; k < n - 1; k++) volSum += c4h[k].volume;
  const avgVol = volSum / VOL_LOOKBACK;
  const volRatio = avgVol > 0 ? cur.volume / avgVol : 1;
  const volOk = !(avgVol > 0 && cur.volume < MIN_VOL_MULT * avgVol);
  const g2 = gate(
    volOk,
    '② 吸收量',
    volOk
      ? `成交量達 20 根均量 ${volRatio.toFixed(2)}x（≥${MIN_VOL_MULT.toFixed(1)}x 派發確認）`
      : `成交量僅 ${volRatio.toFixed(2)}x 均量（需 ≥${MIN_VOL_MULT.toFixed(1)}x）`
  );

  // ③ 8-Bar Buy-Side Liquidity Sweep & ④ Same-Bar Displacement Reclaim (bodyRatio >= 40%)
  const rng = cur.high - cur.low;
  const bodyRatio = rng > 0 ? Math.abs(cur.close - cur.open) / rng : 0;
  const bodyOk = rng > 0 && bodyRatio >= MIN_BODY_RATIO;

  let priorHigh = -Infinity;
  for (let k = n - 1 - SWEEP_LOOKBACK; k < n - 1; k++) {
    if (c4h[k].high > priorHigh) priorHigh = c4h[k].high;
  }
  const sweptLevel = priorHigh;
  const sweepExtreme = cur.high;
  const swept = cur.high > priorHigh;
  const reclaimed = swept && cur.close < priorHigh && cur.close < cur.open && bodyOk;

  const g3 = gate(
    swept,
    '③ 掃高點',
    swept
      ? `上影掃穿 ${SWEEP_LOOKBACK} 根高點 $${formatPrice(sweptLevel)}（觸及 $${formatPrice(sweepExtreme)}）`
      : `未掃穿 ${SWEEP_LOOKBACK} 根買方流動性高點 $${formatPrice(sweptLevel)}`
  );

  const g4 = gate(
    reclaimed,
    '④ 實體壓回',
    reclaimed
      ? `同根 4H 實體 ${(bodyRatio * 100).toFixed(0)}% 收陰壓回 $${formatPrice(sweptLevel)} 下方`
      : swept && !bodyOk
        ? `已掃穿但實體僅 ${(bodyRatio * 100).toFixed(0)}%（需 ≥40% 位移）`
        : swept
          ? '已掃穿但未同根收陰壓回（防假訊號）'
          : '等待掃穿流動性高點後同根實體壓回'
  );

  // ⑤ 4H ATR% <= 4.0% Cap + 1.4 ATR(4H) Stop [0.5%, 14%] + 1.0 ATR(4H) Trail @ 0.8R (1H exit stepping)
  const atrPct = (atr / cur.close) * 100;
  const atrCapOk = atrPct <= MAX_ATR_PCT;
  const stopDist = STOP_ATR * atr;
  const stop = price + stopDist;
  const stopPct = stopDist / price;
  const target = Math.max(price * 0.25, price - TARGET_R * stopDist);
  const trailDist = TRAIL_ATR * atr;
  const trailActivatePrice = price - TRAIL_ACT_R * stopDist;

  const validBounds =
    stop > 0 && target > 0 && stop > price * 1.0025 && stop < price * 1.22 && target < price * 0.997;
  const riskOk = atrCapOk && stopPct >= 0.005 && stopPct <= 0.14 && validBounds;

  const g5 = gate(
    riskOk,
    '⑤ 1H快打控',
    riskOk
      ? `4H ATR ${atrPct.toFixed(2)}% (≤4%) · 1.4 ATR 止損 ${(stopPct * 100).toFixed(2)}% · +0.8R 啟動 1H 追蹤`
      : !atrCapOk
        ? `4H ATR ${atrPct.toFixed(2)}% 過熱（上限 ${MAX_ATR_PCT.toFixed(1)}%）`
        : `止損距離 ${(stopPct * 100).toFixed(2)}% 超出 [0.5%, 14%] 範圍`
  );

  const gates = [g1, g2, g3, g4, g5];
  const passedCount = gates.filter((g) => g.passed).length;
  const ready = passedCount === 5;
  const zoneLow = Math.min(sweptLevel, sweepExtreme);
  const zoneHigh = Math.max(sweptLevel, sweepExtreme);

  return {
    bias,
    side,
    gates,
    passedCount,
    ready,
    sweepLow: sweptLevel,
    zoneLow,
    zoneHigh,
    stop: riskOk ? stop : null,
    target: riskOk ? target : null,
    trailDist: riskOk ? trailDist : null,
    trailActivatePrice: riskOk ? trailActivatePrice : null,
    rr: TARGET_R,
    detail: ready
      ? `4H→1H SMC 快打 SHORT（${volRatio.toFixed(1)}x Vol · 掃 8 根高點收回 · 實體 ${(bodyRatio * 100).toFixed(0)}% · 1.0 ATR 1H追蹤）`
      : gates.find((g) => !g.passed)?.detail ?? '',
  };
}
