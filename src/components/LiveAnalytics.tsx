import { useId, useMemo } from 'react';
import { Activity, BarChart3, Layers, TrendingUp } from 'lucide-react';
import type { DeskState, Position, TradeExecution } from '../../shared/types';

function formatMoney(n: number, signed = false): string {
  const abs = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) return `${n >= 0 ? '+' : '-'}$${abs}`;
  return `${n < 0 ? '-' : ''}$${abs}`;
}

function formatCompactMoney(n: number, signed = false): string {
  const abs = Math.abs(n).toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2,
  });
  if (signed) return `${n >= 0 ? '+' : '-'}$${abs}`;
  return `${n < 0 ? '-' : ''}$${abs}`;
}

function formatClock(unixSec: number): string {
  try {
    const d = new Date(unixSec * 1000);
    return d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit' }) +
      ' ' +
      d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '—';
  }
}

interface BucketStats {
  closedCount: number;
  wins: number;
  losses: number;
  winRate: number | null;
  realizedPnl: number;
  unrealizedPnl: number;
  openCount: number;
  openNotional: number;
}

function computeBucket(closed: TradeExecution[], open: Position[]): BucketStats {
  let wins = 0;
  let losses = 0;
  let realizedPnl = 0;
  for (const t of closed) {
    const pnl = t.realizedPnl ?? 0;
    realizedPnl += pnl;
    if (pnl > 0) wins += 1;
    else if (pnl < 0) losses += 1;
  }
  let unrealizedPnl = 0;
  let openNotional = 0;
  for (const p of open) {
    unrealizedPnl += p.unrealizedPnl ?? 0;
    openNotional += p.marketValue ?? 0;
  }
  const winRate = closed.length > 0 ? Math.round((wins / closed.length) * 100) : null;
  return {
    closedCount: closed.length,
    wins,
    losses,
    winRate,
    realizedPnl,
    unrealizedPnl,
    openCount: open.length,
    openNotional,
  };
}

function getTradeR(t: TradeExecution): number | null {
  if (typeof t.rMultiple === 'number' && Number.isFinite(t.rMultiple)) {
    return t.rMultiple;
  }
  if (
    typeof t.realizedPnl === 'number' &&
    typeof t.initialRiskUsd === 'number' &&
    t.initialRiskUsd > 0
  ) {
    return t.realizedPnl / t.initialRiskUsd;
  }
  return null;
}

interface EquityCurveSvgProps {
  points: Array<{ time: number; equity: number }>;
  initialCapital: number;
  currentEquity: number;
}

function LiveEquitySvg({ points, initialCapital, currentEquity }: EquityCurveSvgProps) {
  const gradId = useId();
  const normalized = useMemo(() => {
    const dedup = new Map<number, number>();
    for (const pt of points) {
      if (Number.isFinite(pt.equity)) dedup.set(pt.time, pt.equity);
    }
    const sorted = Array.from(dedup.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([time, equity]) => ({ time, equity }));

    if (sorted.length >= 2) return sorted;
    const nowSec = Math.floor(Date.now() / 1000);
    if (sorted.length === 1) {
      return [
        { time: sorted[0].time - 3600, equity: initialCapital },
        sorted[0],
      ];
    }
    return [
      { time: nowSec - 3600, equity: initialCapital },
      { time: nowSec, equity: currentEquity },
    ];
  }, [points, initialCapital, currentEquity]);

  const values = [...normalized.map((p) => p.equity), initialCapital];
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = Math.max((rawMax - rawMin) * 0.14, initialCapital * 0.002, 10);
  const minVal = rawMin - pad;
  const maxVal = rawMax + pad;
  const span = maxVal - minVal || 1;

  const W = 480;
  const H = 166;
  const padX = 8;
  const padTop = 14;
  const padBot = 16;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBot;

  const toX = (idx: number) =>
    padX + (normalized.length > 1 ? (idx / (normalized.length - 1)) * plotW : plotW);
  const toY = (val: number) => padTop + ((maxVal - val) / span) * plotH;

  const coords = normalized.map((p, i) => ({ x: toX(i), y: toY(p.equity), ...p }));
  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(H - padBot).toFixed(1)} L${coords[0].x.toFixed(1)},${(H - padBot).toFixed(1)} Z`;
  const baselineY = toY(initialCapital);
  const lastPt = coords[coords.length - 1];

  const delta = currentEquity - initialCapital;
  const deltaPct = initialCapital > 0 ? (delta / initialCapital) * 100 : 0;
  const positive = delta >= 0;
  const stroke = positive ? '#10b981' : '#ef4444';

  // Peak-to-trough max drawdown over equityCurve
  let peak = initialCapital;
  let maxDdPct = 0;
  for (const pt of normalized) {
    if (pt.equity > peak) peak = pt.equity;
    if (peak > 0) {
      const dd = ((peak - pt.equity) / peak) * 100;
      if (dd > maxDdPct) maxDdPct = dd;
    }
  }

  return (
    <div className="analytics-equity-wrap">
      <div className="analytics-equity-head">
        <div>
          <div className="analytics-sub-label">實盤淨值曲線</div>
          <div className="analytics-equity-row mono">
            <span className="analytics-equity-val">{formatMoney(currentEquity)}</span>
            <span className={`analytics-equity-delta ${positive ? 'text-green' : 'text-red'}`}>
              {formatMoney(delta, true)} ({deltaPct >= 0 ? '+' : ''}
              {deltaPct.toFixed(2)}%)
            </span>
          </div>
        </div>
        <div className="analytics-equity-pills mono">
          <span className="pill">高點 {formatCompactMoney(rawMax)}</span>
          <span className="pill">低點 {formatCompactMoney(rawMin)}</span>
          <span className="pill">最大回撤 -{maxDdPct.toFixed(2)}%</span>
        </div>
      </div>

      <div className="analytics-svg-box">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="analytics-svg">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Subtle horizontal grid */}
          <line x1={padX} y1={padTop} x2={W - padX} y2={padTop} stroke="#172030" strokeWidth="1" />
          <line
            x1={padX}
            y1={padTop + plotH / 2}
            x2={W - padX}
            y2={padTop + plotH / 2}
            stroke="#141c2b"
            strokeWidth="1"
          />
          <line x1={padX} y1={H - padBot} x2={W - padX} y2={H - padBot} stroke="#172030" strokeWidth="1" />

          {/* Initial capital baseline */}
          <line
            x1={padX}
            y1={baselineY}
            x2={W - padX}
            y2={baselineY}
            stroke="#64748b"
            strokeWidth="1"
            strokeDasharray="4 4"
            opacity="0.75"
          />

          <path d={areaPath} fill={`url(#${gradId})`} />
          <path
            d={linePath}
            fill="none"
            stroke={stroke}
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <circle cx={lastPt.x} cy={lastPt.y} r="3.5" fill={stroke} stroke="#06090e" strokeWidth="1.5" />
        </svg>

        <div className="analytics-svg-axis mono">
          <span>{formatClock(normalized[0].time)}</span>
          <span className="text-muted">本金基準 {formatCompactMoney(initialCapital)}</span>
          <span>{formatClock(normalized[normalized.length - 1].time)}</span>
        </div>
      </div>
    </div>
  );
}

export function LiveAnalytics({ state }: { state: DeskState }) {
  const closedTrades = useMemo(
    () => state.trades.filter((t) => typeof t.realizedPnl === 'number'),
    [state.trades]
  );

  const xsStats = useMemo(
    () =>
      computeBucket(
        closedTrades.filter((t) => t.strategy === 'XS_FLOW' || t.strategy === 'XS_ALPHA'),
        state.positions.filter((p) => p.strategy === 'XS_FLOW' || p.strategy === 'XS_ALPHA')
      ),
    [closedTrades, state.positions]
  );

  const sniperStats = useMemo(
    () =>
      computeBucket(
        closedTrades.filter((t) => t.strategy === 'SCALP_1H' || t.strategy === 'SMC'),
        state.positions.filter((p) => p.strategy === 'SCALP_1H' || p.strategy === 'SMC')
      ),
    [closedTrades, state.positions]
  );

  const longStats = useMemo(
    () =>
      computeBucket(
        closedTrades.filter((t) => (t.side ?? 'LONG') === 'LONG'),
        state.positions.filter((p) => (p.side ?? 'LONG') === 'LONG')
      ),
    [closedTrades, state.positions]
  );

  const shortStats = useMemo(
    () =>
      computeBucket(
        closedTrades.filter((t) => t.side === 'SHORT'),
        state.positions.filter((p) => p.side === 'SHORT')
      ),
    [closedTrades, state.positions]
  );

  const metrics = useMemo(() => {
    let grossProfit = 0;
    let grossLoss = 0;
    let best: TradeExecution | null = null;
    let worst: TradeExecution | null = null;
    const rValues: number[] = [];

    for (const t of closedTrades) {
      const pnl = t.realizedPnl ?? 0;
      if (pnl > 0) grossProfit += pnl;
      else if (pnl < 0) grossLoss += Math.abs(pnl);

      if (!best || pnl > (best.realizedPnl ?? -Infinity)) best = t;
      if (!worst || pnl < (worst.realizedPnl ?? Infinity)) worst = t;

      const r = getTradeR(t);
      if (r !== null) rValues.push(r);
    }

    const profitFactor =
      closedTrades.length === 0
        ? null
        : grossLoss > 0
          ? grossProfit / grossLoss
          : grossProfit > 0
            ? Infinity
            : 0;

    const avgR =
      rValues.length > 0 ? rValues.reduce((acc, v) => acc + v, 0) / rValues.length : null;

    const buckets = [
      { key: 'lt-1', label: '<-1R', count: 0, tone: 'neg' as const },
      { key: '-1-0', label: '-1R~0', count: 0, tone: 'neg-soft' as const },
      { key: '0-1', label: '0~1R', count: 0, tone: 'pos-soft' as const },
      { key: '1-2', label: '1R~2R', count: 0, tone: 'pos' as const },
      { key: '2p', label: '2R+', count: 0, tone: 'pos-strong' as const },
    ];
    for (const r of rValues) {
      if (r < -1) buckets[0].count += 1;
      else if (r < 0) buckets[1].count += 1;
      else if (r < 1) buckets[2].count += 1;
      else if (r < 2) buckets[3].count += 1;
      else buckets[4].count += 1;
    }
    const maxBucket = Math.max(1, ...buckets.map((b) => b.count));

    return { profitFactor, avgR, best, worst, rCount: rValues.length, buckets, maxBucket };
  }, [closedTrades]);

  const totalOpenNotional = xsStats.openNotional + sniperStats.openNotional;

  return (
    <section className="panel col-12">
      <div className="panel-header">
        <div className="panel-title">
          <BarChart3 size={14} className="text-cyan" />
          實盤績效分析中心（淨值曲線 · AI 雙引擎分項 · 多空對比 · R 倍數分佈）
        </div>
        <div className="panel-header-actions mono">
          <span className="pill">已平倉 {closedTrades.length} 筆</span>
          <span className="pill">進行中 {state.positions.length} 倉</span>
          <span className={`pill ${state.realizedPnl >= 0 ? 'text-green' : 'text-red'}`}>
            已實現 {formatCompactMoney(state.realizedPnl, true)}
          </span>
          <span className={`pill ${state.unrealizedPnl >= 0 ? 'text-green' : 'text-red'}`}>
            浮動 {formatCompactMoney(state.unrealizedPnl, true)}
          </span>
        </div>
      </div>

      <div className="panel-body">
        {closedTrades.length === 0 && (
          <div className="analytics-empty-strip">
            <div className="analytics-empty-left">
              <Activity size={13} className="text-cyan" />
              <span>
                <strong>等待首筆實盤收線成交</strong>
                {state.positions.length > 0
                  ? ` — 目前已有 ${state.positions.length} 個 24/7 實盤持倉運行中（AI 截面 ${xsStats.openCount} 倉 · 快打狙擊 ${sniperStats.openCount} 倉 ｜ 做多 ${longStats.openCount} · 做空 ${shortStats.openCount} · 投入市值 ${formatCompactMoney(totalOpenNotional)}），平倉後將自動統計 PF 與 R 倍數分佈。`
                  : ` — 4 大 AI 引擎 24/7 實時監控 ${state.markets.length} 隻高流動性 Crypto，開倉並平倉後將自動彙整實盤勝率、PF 與 R 倍數分佈。`}
              </span>
            </div>
            {state.positions.length > 0 && (
              <span className={`mono ${state.unrealizedPnl >= 0 ? 'text-green' : 'text-red'}`} style={{ fontWeight: 700, fontSize: 11.5 }}>
                浮動 {formatMoney(state.unrealizedPnl, true)}
              </span>
            )}
          </div>
        )}

        <div className="analytics-grid">
          {/* Column 1: Live Equity Curve */}
          <div className="analytics-card analytics-col-equity">
            <LiveEquitySvg
              points={state.equityCurve}
              initialCapital={state.initialCapital}
              currentEquity={state.equity}
            />
          </div>

          {/* Column 2: Asset Class & Direction Breakdowns */}
          <div className="analytics-col-split">
            <div className="analytics-card">
              <div className="analytics-card-head">
                <span className="analytics-sub-label">
                  <Layers size={11} className="text-cyan" /> AI 截面雙引擎 vs 快打狙擊雙引擎
                </span>
                <span className="mono text-muted" style={{ fontSize: 10 }}>
                  持倉 {xsStats.openCount} / {sniperStats.openCount}
                </span>
              </div>
              <div className="split-pair">
                <div className="split-tile">
                  <div className="split-tile-top">
                    <span className="split-title">AI 截面 (資金流＋Alpha)</span>
                    <span className="chip chip-off mono">{xsStats.openCount} 倉</span>
                  </div>
                  <div className={`split-main mono ${xsStats.realizedPnl >= 0 ? 'text-green' : 'text-red'}`}>
                    {formatCompactMoney(xsStats.realizedPnl, true)}
                    <span className="split-tag">已實現</span>
                  </div>
                  <div className="split-rows mono">
                    <span>
                      浮動{' '}
                      <strong className={xsStats.unrealizedPnl >= 0 ? 'text-green' : 'text-red'}>
                        {formatCompactMoney(xsStats.unrealizedPnl, true)}
                      </strong>
                    </span>
                    <span>
                      平倉 <strong>{xsStats.closedCount}</strong> · 勝率{' '}
                      <strong>{xsStats.winRate !== null ? `${xsStats.winRate}%` : '—'}</strong>
                    </span>
                  </div>
                </div>

                <div className="split-tile">
                  <div className="split-tile-top">
                    <span className="split-title">快打狙擊 (短線v2＋SMC)</span>
                    <span className="chip chip-off mono">{sniperStats.openCount} 倉</span>
                  </div>
                  <div className={`split-main mono ${sniperStats.realizedPnl >= 0 ? 'text-green' : 'text-red'}`}>
                    {formatCompactMoney(sniperStats.realizedPnl, true)}
                    <span className="split-tag">已實現</span>
                  </div>
                  <div className="split-rows mono">
                    <span>
                      浮動{' '}
                      <strong className={sniperStats.unrealizedPnl >= 0 ? 'text-green' : 'text-red'}>
                        {formatCompactMoney(sniperStats.unrealizedPnl, true)}
                      </strong>
                    </span>
                    <span>
                      平倉 <strong>{sniperStats.closedCount}</strong> · 勝率{' '}
                      <strong>{sniperStats.winRate !== null ? `${sniperStats.winRate}%` : '—'}</strong>
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="analytics-card">
              <div className="analytics-card-head">
                <span className="analytics-sub-label">
                  <TrendingUp size={11} className="text-green" /> 做多 (LONG) vs 做空 (SHORT) 分項表現
                </span>
                <span className="mono text-muted" style={{ fontSize: 10 }}>
                  多 {longStats.openCount} / 空 {shortStats.openCount}
                </span>
              </div>
              <div className="split-pair">
                <div className="split-tile split-tile-long">
                  <div className="split-tile-top">
                    <span className="side-badge side-LONG">▲ LONG 做多</span>
                    <span className="mono text-muted" style={{ fontSize: 10.5 }}>
                      {longStats.openCount} 持倉
                    </span>
                  </div>
                  <div className={`split-main mono ${longStats.realizedPnl >= 0 ? 'text-green' : 'text-red'}`}>
                    {formatCompactMoney(longStats.realizedPnl, true)}
                    <span className="split-tag">已實現</span>
                  </div>
                  <div className="split-rows mono">
                    <span>
                      平倉 <strong>{longStats.closedCount}</strong> · 勝率{' '}
                      <strong>{longStats.winRate !== null ? `${longStats.winRate}%` : '—'}</strong>
                    </span>
                    <span>
                      浮動{' '}
                      <strong className={longStats.unrealizedPnl >= 0 ? 'text-green' : 'text-red'}>
                        {formatCompactMoney(longStats.unrealizedPnl, true)}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="split-tile split-tile-short">
                  <div className="split-tile-top">
                    <span className="side-badge side-SHORT">▼ SHORT 做空</span>
                    <span className="mono text-muted" style={{ fontSize: 10.5 }}>
                      {shortStats.openCount} 持倉
                    </span>
                  </div>
                  <div className={`split-main mono ${shortStats.realizedPnl >= 0 ? 'text-green' : 'text-red'}`}>
                    {formatCompactMoney(shortStats.realizedPnl, true)}
                    <span className="split-tag">已實現</span>
                  </div>
                  <div className="split-rows mono">
                    <span>
                      平倉 <strong>{shortStats.closedCount}</strong> · 勝率{' '}
                      <strong>{shortStats.winRate !== null ? `${shortStats.winRate}%` : '—'}</strong>
                    </span>
                    <span>
                      浮動{' '}
                      <strong className={shortStats.unrealizedPnl >= 0 ? 'text-green' : 'text-red'}>
                        {formatCompactMoney(shortStats.unrealizedPnl, true)}
                      </strong>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Column 3: Live KPIs & R-Multiple Histogram */}
          <div className="analytics-card analytics-col-r">
            <div className="analytics-card-head">
              <span className="analytics-sub-label">實盤關鍵指標 &amp; R 倍數分佈</span>
              <span className="mono text-muted" style={{ fontSize: 10 }}>
                {metrics.rCount > 0 ? `${metrics.rCount} 筆有 R 值` : '尚無 R 樣本'}
              </span>
            </div>

            <div className="r-kpi-grid mono">
              <div className="stat-box">
                <div className="stat-box-label">實盤 PF</div>
                <div
                  className={`stat-box-val ${
                    metrics.profitFactor === null
                      ? 'text-muted'
                      : metrics.profitFactor >= 1.2
                        ? 'text-green'
                        : metrics.profitFactor >= 1
                          ? 'text-amber'
                          : 'text-red'
                  }`}
                >
                  {metrics.profitFactor === null
                    ? '—'
                    : metrics.profitFactor === Infinity
                      ? '∞'
                      : metrics.profitFactor.toFixed(2)}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-box-label">平均 R 倍數</div>
                <div
                  className={`stat-box-val ${
                    metrics.avgR === null
                      ? 'text-muted'
                      : metrics.avgR >= 0
                        ? 'text-green'
                        : 'text-red'
                  }`}
                >
                  {metrics.avgR === null ? '—' : `${metrics.avgR >= 0 ? '+' : ''}${metrics.avgR.toFixed(2)}R`}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-box-label">最佳單筆</div>
                <div className="stat-box-val text-green">
                  {metrics.best && (metrics.best.realizedPnl ?? 0) > 0 ? (
                    <span title={`${metrics.best.symbol} (${metrics.best.reason})`}>
                      {formatCompactMoney(metrics.best.realizedPnl ?? 0, true)}
                      <span className="r-sym-sub"> {metrics.best.symbol}</span>
                    </span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-box-label">最差單筆</div>
                <div className="stat-box-val text-red">
                  {metrics.worst && (metrics.worst.realizedPnl ?? 0) < 0 ? (
                    <span title={`${metrics.worst.symbol} (${metrics.worst.reason})`}>
                      {formatCompactMoney(metrics.worst.realizedPnl ?? 0, true)}
                      <span className="r-sym-sub"> {metrics.worst.symbol}</span>
                    </span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
            </div>

            <div className="r-hist-wrap">
              <div className="r-hist-bars">
                {metrics.buckets.map((b) => {
                  const pctHeight = b.count > 0 ? Math.max(14, Math.round((b.count / metrics.maxBucket) * 100)) : 6;
                  return (
                    <div key={b.key} className="r-hist-col" title={`${b.label}: ${b.count} 筆`}>
                      <span className={`r-hist-count mono ${b.count > 0 ? '' : 'text-muted'}`}>
                        {b.count}
                      </span>
                      <div className="r-hist-track">
                        <div
                          className={`r-hist-fill r-hist-${b.tone} ${b.count === 0 ? 'r-hist-empty' : ''}`}
                          style={{ height: `${pctHeight}%` }}
                        />
                      </div>
                      <span className="r-hist-label mono">{b.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
