import type { Candle, GateCheck, PositionSide, SmcAnalysis } from '../shared/types.js';
import { calculateATR, calculateEMA } from './indicators.js';

/**
 * Bidirectional 4H Smart Money Concepts (Institutional Liquidity Sweep & Same-Bar Reclaim):
 *  ① 趨勢 (Trend Stack) – 4H EMA20 > EMA50 > EMA100 & price > EMA50 (LONG); mirror (SHORT)
 *  ② 放量 (Absorption)  – Current 4H bar volume >= 1.0x prior 20-bar mean volume
 *  ③ 掃流動性 (Sweep)   – Current 4H wick takes out prior 14-bar low (SSL) / high (BSL)
 *  ④ 收回 (Reclaim)     – Same-bar close reclaims inside swept level with directional close
 *  ⑤ 移動止盈 (Risk)    – 2.0 ATR initial stop (0.5%–14%), 8R cap, 2.0 ATR Chandelier trail @ 1.2R
 */

const EMA_SLOW = 100;
const SWEEP_LOOKBACK = 14;
const VOL_LOOKBACK = 20;
const MIN_VOL_MULT = 1.0;
const STOP_ATR = 2.0;
const TRAIL_ATR = 2.0;
const TRAIL_ACT_R = 1.2;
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

export function analyzeSmc(c4h: Candle[], price: number): SmcAnalysis {
  const pending = (label: string, detail: string) => gate(false, label, detail);
  const n = c4h.length;

  if (!(price > 0) || n < MIN_BARS) {
    return empty('neutral', `4H 數據不足（需 ≥${MIN_BARS} 根 4H K 線）`, [
      pending('① 趨勢', '數據不足'),
      pending('② 吸收量', '數據不足'),
      pending('③ 掃流動性', '數據不足'),
      pending('④ 即時收回', '數據不足'),
      pending('⑤ ATR 追蹤', '數據不足'),
    ]);
  }

  // ① 4H Institutional Trend Stack (EMA20 / EMA50 / EMA100 + price on right side of EMA50)
  const closes = c4h.map((c) => c.close);
  const e20 = calculateEMA(closes, 20);
  const e50 = calculateEMA(closes, 50);
  const eSlow = calculateEMA(closes, EMA_SLOW);

  const isLong = e20 > e50 && e50 > eSlow && price > e50;
  const isShort = e20 < e50 && e50 < eSlow && price < e50;
  const side: PositionSide | undefined = isLong ? 'LONG' : isShort ? 'SHORT' : undefined;
  const bias: SmcAnalysis['bias'] = isLong ? 'bullish' : isShort ? 'bearish' : 'neutral';

  const g1 = gate(
    isLong || isShort,
    '① 趨勢',
    isLong
      ? '4H 多頭排列（EMA20>50>100，現價站穩 EMA50）'
      : isShort
        ? '4H 空頭排列（EMA20<50<100，現價壓於 EMA50 下）'
        : '4H 均線糾纏震盪，等待單邊趨勢排列'
  );

  if (!side) {
    return empty(bias, g1.detail, [
      g1,
      pending('② 吸收量', '等待 4H 趨勢排列'),
      pending('③ 掃流動性', '等待 4H 趨勢排列'),
      pending('④ 即時收回', '等待 4H 趨勢排列'),
      pending('⑤ ATR 追蹤', '等待 4H 趨勢排列'),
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
        pending('③ 掃流動性', '波動率不足'),
        pending('④ 即時收回', '波動率不足'),
        pending('⑤ ATR 追蹤', '波動率不足'),
      ],
      side
    );
  }

  const cur = c4h[n - 1];

  // ② Institutional Absorption Volume (>= 1.0x 20-bar mean volume)
  let volSum = 0;
  for (let k = n - 1 - VOL_LOOKBACK; k < n - 1; k++) volSum += c4h[k].volume;
  const avgVol = volSum / VOL_LOOKBACK;
  const volRatio = avgVol > 0 ? cur.volume / avgVol : 1;
  const volOk = !(avgVol > 0 && cur.volume < MIN_VOL_MULT * avgVol);
  const g2 = gate(
    volOk,
    '② 吸收量',
    volOk
      ? `成交量達 20 根均量 ${volRatio.toFixed(2)}x（機構吸收確認）`
      : `成交量僅 ${volRatio.toFixed(2)}x 均量（需 ≥${MIN_VOL_MULT.toFixed(1)}x）`
  );

  // ③ 14-Bar Liquidity Sweep (SSL/BSL) & ④ Same-Bar Reclaim + Directional Close
  let sweptLevel: number;
  let sweepExtreme: number;
  let swept: boolean;
  let reclaimed: boolean;

  if (isLong) {
    let priorLow = Infinity;
    for (let k = n - 1 - SWEEP_LOOKBACK; k < n - 1; k++) {
      if (c4h[k].low < priorLow) priorLow = c4h[k].low;
    }
    sweptLevel = priorLow;
    sweepExtreme = cur.low;
    swept = cur.low < priorLow;
    reclaimed = swept && cur.close > priorLow && cur.close > cur.open;
  } else {
    let priorHigh = -Infinity;
    for (let k = n - 1 - SWEEP_LOOKBACK; k < n - 1; k++) {
      if (c4h[k].high > priorHigh) priorHigh = c4h[k].high;
    }
    sweptLevel = priorHigh;
    sweepExtreme = cur.high;
    swept = cur.high > priorHigh;
    reclaimed = swept && cur.close < priorHigh && cur.close < cur.open;
  }

  const g3 = gate(
    swept,
    '③ 掃流動性',
    swept
      ? isLong
        ? `下影掃穿 14 根低點 $${sweptLevel.toFixed(2)}（觸及 $${sweepExtreme.toFixed(2)}）`
        : `上影掃穿 14 根高點 $${sweptLevel.toFixed(2)}（觸及 $${sweepExtreme.toFixed(2)}）`
      : isLong
        ? `未掃穿 14 根賣方流動性低點 $${sweptLevel.toFixed(2)}`
        : `未掃穿 14 根買方流動性高點 $${sweptLevel.toFixed(2)}`
  );

  const g4 = gate(
    reclaimed,
    '④ 即時收回',
    reclaimed
      ? isLong
        ? `同根 4H 收陽收回 $${sweptLevel.toFixed(2)} 上方`
        : `同根 4H 收陰壓回 $${sweptLevel.toFixed(2)} 下方`
      : swept
        ? '已掃穿但未同根收線收回（防假突破）'
        : '等待掃穿流動性後同根收回'
  );

  // ⑤ 2.0 ATR Stop & 8R Cap + 2.0 ATR Chandelier Trail @ 1.2R
  const stop = isLong ? price - STOP_ATR * atr : price + STOP_ATR * atr;
  const risk = Math.abs(price - stop);
  const stopPct = risk / price;
  const target = isLong
    ? price + TARGET_R * risk
    : Math.max(price * 0.25, price - TARGET_R * risk);
  const trailDist = TRAIL_ATR * atr;
  const trailActivatePrice = isLong ? price + TRAIL_ACT_R * risk : price - TRAIL_ACT_R * risk;

  const validBounds = isLong
    ? stop > 0 && target > 0 && stop < price * 0.9975 && stop > price * 0.78 && target > price * 1.003
    : stop > 0 && target > 0 && stop > price * 1.0025 && stop < price * 1.22 && target < price * 0.997;
  const riskOk = stopPct >= 0.005 && stopPct <= 0.14 && validBounds;

  const g5 = gate(
    riskOk,
    '⑤ ATR 追蹤',
    riskOk
      ? `2.0 ATR 止損 ${(stopPct * 100).toFixed(2)}% · 1.2R 啟動 2.0 ATR 移動止盈`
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
    stop,
    target,
    trailDist,
    trailActivatePrice,
    rr: TARGET_R,
    detail: ready
      ? `4H SMC ${side} 掃流動性即時收回（${volRatio.toFixed(1)}x Vol，2.0 ATR 止損＋移動止盈）`
      : gates.find((g) => !g.passed)?.detail ?? '',
  };
}
