import type { Candle, MarketSnapshot, StrategyTimeframe, WatchlistItem } from '../shared/types.js';
import { computeTechnicalSignals } from './indicators.js';
import { analyzeScalp1h } from './scalp.js';
import { analyzeSmc } from './smc.js';
import { isUsMarketOpen } from './strategies.js';
import { WATCHLIST, WATCHLIST_BY_SYMBOL } from './watchlist.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

type FetchInterval = '15m' | '1h' | '1d';
type BinanceInterval = StrategyTimeframe;

interface RawMarketResult {
  price: number;
  change24hPct: number;
  volume24h: number;
  high24h: number;
  low24h: number;
  candles: Candle[];
  source: string;
}

const LIVE_15M_BARS = 150;
const LIVE_1H_BARS = 640; // 640 1H bars => 160 4H bars (exact parity with backtest 160-bar slice)
const LIVE_4H_BARS = 160;
const LIVE_1D_BARS = 120; // exact parity with backtest 120-bar daily slice
const candleCache15m = new Map<string, { candles: Candle[]; fetchedAt: number }>();
const candleCache1h = new Map<string, { candles: Candle[]; fetchedAt: number }>();
const candleCache4h = new Map<string, { candles: Candle[]; fetchedAt: number }>();
const candleCache1d = new Map<string, { candles: Candle[]; fetchedAt: number }>();

/**
 * Deterministically aggregates 1H candles into UTC-aligned 4H candles
 * using `Math.floor(c.time / 14400) * 14400` buckets.
 * Produces identical bars in both live feed and historical backtester.
 */
export function aggregate4hCandles(c1h: Candle[]): Candle[] {
  if (c1h.length === 0) return [];
  const out: Candle[] = [];
  let cur: Candle | null = null;
  let curBucket = -1;
  for (const c of c1h) {
    const bucket = Math.floor(c.time / 14400) * 14400;
    if (cur && bucket === curBucket) {
      if (c.high > cur.high) cur.high = c.high;
      if (c.low < cur.low) cur.low = c.low;
      cur.close = c.close;
      cur.volume += c.volume;
    } else {
      cur = {
        time: bucket,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      };
      curBucket = bucket;
      out.push(cur);
    }
  }
  return out;
}

const BINANCE_BASE = 'https://data-api.binance.vision';

export async function fetchBinanceKlines(
  binanceSymbol: string,
  interval: BinanceInterval,
  limit: number
): Promise<Candle[]> {
  const res = await fetch(
    `${BINANCE_BASE}/api/v3/klines?symbol=${binanceSymbol}&interval=${interval}&limit=${Math.min(1000, limit)}`,
    { signal: AbortSignal.timeout(9000) }
  );
  if (!res.ok) throw new Error(`Binance klines HTTP ${res.status}`);
  const klines = (await res.json()) as Array<[number, string, string, string, string, string]>;
  return klines
    .map((k) => ({
      time: Math.floor(k[0] / 1000),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }))
    .filter((c) => Number.isFinite(c.close) && c.close > 0);
}

const BINANCE_INTERVAL_MS: Record<BinanceInterval, number> = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
};

/** Fetches up to `totalBars` Binance klines using bounded-parallel time windows for fast 2Y backtests. */
export async function fetchBinanceHistory(
  binanceSymbol: string,
  interval: BinanceInterval,
  totalBars: number
): Promise<Candle[]> {
  if (totalBars <= 1000) {
    return fetchBinanceKlines(binanceSymbol, interval, totalBars);
  }

  const stepMs = BINANCE_INTERVAL_MS[interval];
  const pages = Math.ceil(totalBars / 1000);
  const now = Date.now();
  const windows = Array.from({ length: pages }, (_, p) => ({
    startTime: now - (p + 1) * 1000 * stepMs,
    endTime: p === 0 ? undefined : now - p * 1000 * stepMs,
  }));

  const batches = await mapWithConcurrency(windows, 4, async (win) => {
    const url =
      `${BINANCE_BASE}/api/v3/klines?symbol=${binanceSymbol}&interval=${interval}&limit=1000` +
      `&startTime=${win.startTime}` +
      (win.endTime !== undefined ? `&endTime=${win.endTime}` : '');
    let res: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await fetch(url, { signal: AbortSignal.timeout(10000) });
        if (res.ok) break;
        if (res.status !== 429 && res.status < 500) break;
      } catch {
        res = null;
      }
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
    if (!res || !res.ok) throw new Error(`Binance klines HTTP ${res?.status ?? 0}`);
    const klines = (await res.json()) as Array<[number, string, string, string, string, string]>;
    return klines
      .map((k) => ({
        time: Math.floor(k[0] / 1000),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
      }))
      .filter((c) => Number.isFinite(c.close) && c.close > 0);
  });

  const byTime = new Map<number, Candle>();
  for (const page of batches) {
    for (const c of page) byTime.set(c.time, c);
  }
  const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  return sorted.length > totalBars ? sorted.slice(-totalBars) : sorted;
}

async function fetchBinance(item: WatchlistItem): Promise<RawMarketResult> {
  if (!item.binanceSymbol) throw new Error('No Binance symbol');
  const [tickerRes, candles] = await Promise.all([
    fetch(`${BINANCE_BASE}/api/v3/ticker/24hr?symbol=${item.binanceSymbol}`, {
      signal: AbortSignal.timeout(6000),
    }),
    fetchBinanceKlines(item.binanceSymbol, '15m', LIVE_15M_BARS),
  ]);

  if (!tickerRes.ok) throw new Error(`Binance ticker HTTP ${tickerRes.status}`);
  const ticker = (await tickerRes.json()) as {
    lastPrice: string;
    priceChangePercent: string;
    quoteVolume: string;
    highPrice: string;
    lowPrice: string;
  };

  return {
    price: Number(ticker.lastPrice),
    change24hPct: Number(ticker.priceChangePercent),
    volume24h: Number(ticker.quoteVolume),
    high24h: Number(ticker.highPrice),
    low24h: Number(ticker.lowPrice),
    candles,
    source: 'Binance',
  };
}

/** Returns the full candle history for the range (callers slice as needed). */
export async function fetchYahoo(
  yahooSymbol: string,
  interval: FetchInterval = '15m',
  range = '5d',
  includePrePost = true
): Promise<RawMarketResult> {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let res: Response | null = null;
  let lastStatus = 0;

  for (let attempt = 0; attempt < 3; attempt++) {
    const host = hosts[attempt % hosts.length];
    const url = `https://${host}/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?interval=${interval}&range=${range}&includePrePost=${includePrePost}`;
    try {
      res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) break;
      lastStatus = res.status;
      if (res.status !== 429 && res.status < 500) break;
    } catch {
      lastStatus = 0;
    }
    await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
  }

  if (!res || !res.ok) throw new Error(`Yahoo HTTP ${lastStatus}`);

  const json = (await res.json()) as {
    chart?: {
      result?: Array<{
        meta?: {
          regularMarketPrice?: number;
          chartPreviousClose?: number;
          previousClose?: number;
          regularMarketVolume?: number;
          regularMarketDayHigh?: number;
          regularMarketDayLow?: number;
        };
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
        };
      }>;
    };
  };

  const result = json.chart?.result?.[0];
  if (!result) throw new Error('Yahoo empty result');

  const timestamps = result.timestamp ?? [];
  const quote = result.indicators?.quote?.[0];
  const candles: Candle[] = [];

  for (let i = 0; i < timestamps.length; i++) {
    const o = quote?.open?.[i];
    const h = quote?.high?.[i];
    const l = quote?.low?.[i];
    const c = quote?.close?.[i];
    const v = quote?.volume?.[i] ?? 0;
    if (o != null && h != null && l != null && c != null && Number.isFinite(c) && c > 0) {
      candles.push({
        time: timestamps[i],
        open: Number(o),
        high: Number(h),
        low: Number(l),
        close: Number(c),
        volume: Number(v || 0),
      });
    }
  }

  const lastCandle = candles[candles.length - 1];
  const price = result.meta?.regularMarketPrice ?? lastCandle?.close ?? 0;
  const prevClose =
    result.meta?.previousClose ??
    result.meta?.chartPreviousClose ??
    candles[Math.max(0, candles.length - 26)]?.close ??
    price;

  const change24hPct = prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : 0;
  const recent24 = candles.slice(-26);
  const high24h =
    result.meta?.regularMarketDayHigh ??
    (recent24.length ? Math.max(...recent24.map((c) => c.high)) : price);
  const low24h =
    result.meta?.regularMarketDayLow ??
    (recent24.length ? Math.min(...recent24.map((c) => c.low)) : price);
  const volume24h =
    (result.meta?.regularMarketVolume ?? recent24.reduce((a, b) => a + b.volume, 0)) * price;

  return {
    price,
    change24hPct,
    volume24h,
    high24h,
    low24h,
    candles,
    source: 'Yahoo Finance',
  };
}

async function getHigherTimeframeCandles(item: WatchlistItem, tf: '1h' | '1d'): Promise<Candle[]> {
  const cache = tf === '1d' ? candleCache1d : candleCache1h;
  const ttlMs = tf === '1d' ? 10 * 60_000 : 3 * 60_000;
  const barMs = tf === '1d' ? 86_400_000 : 3_600_000;
  const nowMs = Date.now();
  const cached = cache.get(item.symbol);
  // Strictly invalidate cache whenever a UTC 1H/1D candle-close boundary has been crossed
  const sameBarBucket =
    cached !== undefined && Math.floor(cached.fetchedAt / barMs) === Math.floor(nowMs / barMs);
  if (cached && sameBarBucket && nowMs - cached.fetchedAt < ttlMs && cached.candles.length > 0) {
    return cached.candles;
  }

  try {
    let candles: Candle[];
    if (item.assetClass === 'crypto' && item.binanceSymbol) {
      try {
        candles = await fetchBinanceKlines(
          item.binanceSymbol,
          tf,
          tf === '1d' ? LIVE_1D_BARS + 30 : LIVE_1H_BARS
        );
      } catch {
        const y = await fetchYahoo(item.yahooSymbol, tf, tf === '1d' ? '1y' : '6mo');
        candles = y.candles;
      }
    } else {
      const y = await fetchYahoo(item.yahooSymbol, tf, tf === '1d' ? '1y' : '6mo', false);
      candles = y.candles;
    }
    candles = candles.slice(tf === '1d' ? -LIVE_1D_BARS : -LIVE_1H_BARS);
    const now = Date.now();
    cache.set(item.symbol, { candles, fetchedAt: now });
    if (tf === '1h') {
      candleCache4h.set(item.symbol, {
        candles: aggregate4hCandles(candles).slice(-LIVE_4H_BARS),
        fetchedAt: now,
      });
    }
    return candles;
  } catch {
    return cached?.candles ?? [];
  }
}

async function fetchLive15m(item: WatchlistItem): Promise<RawMarketResult> {
  let raw: RawMarketResult;
  if (item.assetClass === 'crypto' && item.binanceSymbol) {
    try {
      raw = await fetchBinance(item);
    } catch {
      raw = await fetchYahoo(item.yahooSymbol, '15m', '5d');
    }
  } else {
    raw = await fetchYahoo(item.yahooSymbol, '15m', '10d', false);
  }
  raw.candles = raw.candles.slice(-LIVE_15M_BARS);
  return raw;
}

async function fetchOneMarket(item: WatchlistItem, _minSurgeScore: number): Promise<MarketSnapshot | null> {
  try {
    // Skip unused 15m fetch during scans — all 5 strategies operate on 1H, 4H & 1D!
    const [candles1d, candles1h] = await Promise.all([
      getHigherTimeframeCandles(item, '1d'),
      getHigherTimeframeCandles(item, '1h'),
    ]);
    if (candles1h.length < 2 && candles1d.length < 2) return null;

    const latestBar = candles1h[candles1h.length - 1] ?? candles1d[candles1d.length - 1];
    const price = latestBar.close;
    if (!Number.isFinite(price) || price <= 0) return null;

    const bars24h = item.assetClass === 'crypto' ? 24 : 7;
    const prevBar =
      candles1h[Math.max(0, candles1h.length - 1 - bars24h)] ??
      candles1d[Math.max(0, candles1d.length - 2)] ??
      latestBar;
    const change24hPct = prevBar.close > 0 ? ((price - prevBar.close) / prevBar.close) * 100 : 0;
    const recent = candles1h.slice(-bars24h);
    const high24h = recent.length ? Math.max(...recent.map((c) => c.high)) : latestBar.high;
    const low24h = recent.length ? Math.min(...recent.map((c) => c.low)) : latestBar.low;
    const volume24h = recent.reduce((a, b) => a + b.volume, 0) * price;

    const candles4h =
      candleCache4h.get(item.symbol)?.candles ?? aggregate4hCandles(candles1h).slice(-LIVE_4H_BARS);

    const tech = computeTechnicalSignals(candles1h.length >= 22 ? candles1h : candles1d, change24hPct);
    const scalp = analyzeScalp1h(candles1h, candles1d, price);
    const smc = analyzeSmc(candles4h, price);

    return {
      symbol: item.symbol,
      name: item.name,
      assetClass: item.assetClass,
      price,
      change24hPct: Number(change24hPct.toFixed(2)),
      volume24h: Math.round(volume24h),
      high24h,
      low24h,
      rsi14: tech.rsi14,
      ema9: tech.ema9,
      ema21: tech.ema21,
      volumeRatio: tech.volumeRatio,
      momentumScore: tech.momentumScore,
      newsScore: 0,
      compositeScore: tech.momentumScore,
      signal: 'NEUTRAL',
      activeSignals: [],
      marketOpen: item.assetClass === 'crypto' ? true : isUsMarketOpen(),
      sparkline: tech.sparkline,
      scalp,
      smc,
      updatedAt: new Date().toISOString(),
      source: item.assetClass === 'crypto' ? 'Binance' : 'Yahoo Finance',
    };
  } catch {
    return null;
  }
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function fetchAllMarkets(minSurgeScore = 62): Promise<MarketSnapshot[]> {
  const results = await mapWithConcurrency(WATCHLIST, 24, (item) =>
    fetchOneMarket(item, minSurgeScore)
  );
  return results.filter((m): m is MarketSnapshot => m !== null);
}

export function getCachedCandles(symbol: string): {
  c15: Candle[];
  c1h: Candle[];
  c4h: Candle[];
  c1d: Candle[];
} {
  const c1h = candleCache1h.get(symbol)?.candles ?? [];
  const c4h = candleCache4h.get(symbol)?.candles ?? aggregate4hCandles(c1h).slice(-LIVE_4H_BARS);
  return {
    c15: candleCache15m.get(symbol)?.candles ?? [],
    c1h,
    c4h,
    c1d: candleCache1d.get(symbol)?.candles ?? [],
  };
}

export async function getCandlesForSymbol(
  symbol: string,
  interval: StrategyTimeframe = '15m'
): Promise<Candle[]> {
  const item = WATCHLIST_BY_SYMBOL.get(symbol);
  if (!item) return [];

  if (interval === '1h' || interval === '1d') {
    return getHigherTimeframeCandles(item, interval);
  }

  if (interval === '4h') {
    const c1h = await getHigherTimeframeCandles(item, '1h');
    return candleCache4h.get(symbol)?.candles ?? aggregate4hCandles(c1h).slice(-LIVE_4H_BARS);
  }

  const cached = candleCache15m.get(symbol);
  if (cached && Date.now() - cached.fetchedAt < 25_000 && cached.candles.length > 0) {
    return cached.candles;
  }

  try {
    const raw = await fetchLive15m(item);
    candleCache15m.set(symbol, { candles: raw.candles, fetchedAt: Date.now() });
    return raw.candles;
  } catch {
    return cached?.candles ?? [];
  }
}
