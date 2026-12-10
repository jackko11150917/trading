import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  Check,
  ExternalLink,
  Flame,
  Lock,
  Newspaper,
  Pause,
  Play,
  Radar,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import type { AgentRole, BacktestRange, Candle, DeskState, RiskConfig, StrategyTag, TradeAction } from '../shared/types';
import { STRATEGY_LABELS } from '../shared/types';
import { CandleChart, EquityChart, Sparkline } from './components/Charts';
import { Leaderboard } from './components/Leaderboard';
import { RiskModal } from './components/RiskModal';

function formatMoney(n: number): string {
  return n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatPrice(n: number): string {
  if (n >= 1000) {
    return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(4)}`;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-GB', { hour12: false });
  } catch {
    return '--:--:--';
  }
}

function strategyLabel(tag: StrategyTag): string {
  return STRATEGY_LABELS[tag] ?? tag;
}

const ACTION_TITLES: Record<TradeAction, string> = {
  BUY: '做多開倉',
  SELL: '平多離場',
  SHORT: '做空開倉',
  COVER: '平空回補',
};

const AGENT_ORDER: AgentRole[] = ['scanner', 'news', 'brain', 'risk', 'executor'];

export function App() {
  const [state, setState] = useState<DeskState | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('NVDA');
  const [chartTf, setChartTf] = useState<'15m' | '1h' | '4h' | '1d'>('4h');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [marketFilter, setMarketFilter] = useState<'all' | 'stock' | 'crypto'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [bottomTab, setBottomTab] = useState<'positions' | 'trades'>('positions');
  const [showRiskModal, setShowRiskModal] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pollTimer: number | null = null;
    let wsConnected = false;

    const loadState = () =>
      fetch('/api/state')
        .then((r) => r.json())
        .then((data: DeskState) => {
          setState(data);
          setErrorBanner(null);
          if (data.markets.length > 0) {
            setSelectedSymbol((prev) =>
              data.markets.some((m) => m.symbol === prev) ? prev : data.markets[0].symbol
            );
          }
        })
        .catch(() => setErrorBanner('無法連接後端引擎，請確認 API Server 已啟動。'));

    void loadState();

    // Use WebSocket on local/custom-server hosts; cleanly poll on Vercel serverless
    const isLocalHost =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      ws.onopen = () => {
        wsConnected = true;
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type: string; payload: DeskState };
          if (msg.type === 'STATE') {
            setState(msg.payload);
            setErrorBanner(null);
          }
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        wsConnected = false;
        if (isLocalHost) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
    };

    if (isLocalHost) connect();
    pollTimer = window.setInterval(() => {
      if (!wsConnected) void loadState();
    }, 15_000);

    return () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pollTimer) clearInterval(pollTimer);
      ws?.close();
    };
  }, []);

  useEffect(() => {
    if (!selectedSymbol) return;
    fetch(`/api/candles/${encodeURIComponent(selectedSymbol)}?interval=${chartTf}`)
      .then((r) => r.json())
      .then((res: { candles?: Candle[] }) => {
        if (Array.isArray(res.candles)) setCandles(res.candles);
      })
      .catch(() => {});
  }, [selectedSymbol, chartTf, state?.cycleCount]);

  const selectedMarket = useMemo(
    () => state?.markets.find((m) => m.symbol === selectedSymbol) ?? state?.markets[0],
    [state, selectedSymbol]
  );

  const selectedPosition = useMemo(
    () => state?.positions.find((p) => p.symbol === selectedMarket?.symbol),
    [state, selectedMarket]
  );

  const filteredMarkets = useMemo(() => {
    if (!state) return [];
    const base =
      marketFilter === 'all'
        ? state.markets
        : state.markets.filter((m) => m.assetClass === marketFilter);
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (m) => m.symbol.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
    );
  }, [state, marketFilter, searchQuery]);

  const handleToggleEngine = async () => {
    const res = await fetch('/api/engine/toggle', { method: 'POST' });
    const data = (await res.json()) as { state: DeskState };
    setState(data.state);
  };

  const handleScanNow = async () => {
    setScanning(true);
    try {
      const res = await fetch('/api/engine/scan', { method: 'POST' });
      const data = (await res.json()) as DeskState;
      setState(data);
    } finally {
      setScanning(false);
    }
  };

  const handleSaveRisk = async (patch: Partial<RiskConfig>) => {
    const res = await fetch('/api/risk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    setState((await res.json()) as DeskState);
  };

  const handleReset = async (capitalPerStrategy: number) => {
    const res = await fetch('/api/engine/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capitalPerStrategy }),
    });
    setState((await res.json()) as DeskState);
  };

  const handleRunBacktest = async (range?: BacktestRange) => {
    const res = await fetch('/api/backtest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(range ? { range } : {}),
    });
    setState((await res.json()) as DeskState);
  };

  const handleClosePosition = async (positionId: string) => {
    const res = await fetch('/api/trade/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ positionId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data.error || '平倉失敗');
      return;
    }
    setState(data as DeskState);
  };

  if (!state) {
    return (
      <div className="desk-shell" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <div className="mono text-muted">正在連線至 Aegis Desk 雙引擎實時行情與多週期結構系統...</div>
      </div>
    );
  }

  const struct = selectedMarket?.structure;
  const surge = selectedMarket?.surge;
  const smc = selectedMarket?.smc;
  const surgeDir: 'LONG' | 'SHORT' | null = surge
    ? surge.side ??
      (surge.isSurging
        ? surge.velocityPct < 0 || surge.breakoutPct < 0 || /跌破|向下|SHORT|空/.test(surge.reason)
          ? 'SHORT'
          : 'LONG'
        : /跌破|向下|SHORT|空/.test(surge.reason)
          ? 'SHORT'
          : /突破|向上|LONG|多/.test(surge.reason)
            ? 'LONG'
            : null)
    : null;
  const gates = struct
    ? [
        struct.direction,
        struct.phase,
        struct.strength,
        struct.timeframe,
        struct.zone,
        struct.pattern123,
      ]
    : [];

  return (
    <div className="desk-shell">
      {/* Top Command Bar */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">A</div>
          <div>
            <div className="brand-title">Aegis Desk</div>
            <div className="brand-sub">
              策略擂台 · 4H/1D 雙向多空 · ATR 移動止盈 · SMC / 1-2-3 結構 / 爆升快炒 / 動能＋新聞 同時運行
            </div>
          </div>
          <span className="badge badge-paper">PAPER 模擬盤</span>
          <span className={`badge ${state.running ? 'badge-live' : 'badge-paused'}`}>
            {state.running ? '自動交易中' : '已暫停'}
          </span>
        </div>

        <div className="kpi-strip mono">
          <div className="kpi-cell">
            <span className="kpi-label">總資產 Equity</span>
            <span className="kpi-val">{formatMoney(state.equity)}</span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">總盈虧 Total PnL</span>
            <span className={`kpi-val ${state.totalPnl >= 0 ? 'text-green' : 'text-red'}`}>
              {state.totalPnl >= 0 ? '+' : ''}
              {formatMoney(state.totalPnl)} ({state.totalPnlPct >= 0 ? '+' : ''}
              {state.totalPnlPct}%)
            </span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">勝率 Win Rate</span>
            <span className="kpi-val">
              {state.winRate}% ({state.winCount}W/{state.lossCount}L)
            </span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">持倉 Positions</span>
            <span className="kpi-val">
              {state.positions.length} / {state.riskConfig.maxOpenPositions}
            </span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">掃描週期 ({state.riskConfig.scanIntervalSeconds}s)</span>
            <span className="kpi-val">#{state.cycleCount}</span>
          </div>
        </div>

        <div className="topbar-actions">
          <button
            className={`btn ${state.running ? 'btn-warn' : 'btn-primary'}`}
            onClick={handleToggleEngine}
          >
            {state.running ? <Pause size={13} /> : <Play size={13} />}
            {state.running ? '暫停' : '啟動'}
          </button>
          <button className="btn" disabled={scanning} onClick={handleScanNow}>
            <RefreshCw size={13} />
            {scanning ? '掃描中...' : '立即掃描'}
          </button>
          <button className="btn" onClick={() => setShowRiskModal(true)}>
            <SlidersHorizontal size={13} />
            策略 / 風控
          </button>
        </div>
      </header>

      {state.circuitBreakerTripped && (
        <div className="banner-alert">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={15} />
            <span>硬性風控熔斷已觸發：{state.circuitBreakerReason}（已停止自動開新倉）</span>
          </div>
        </div>
      )}

      {errorBanner && (
        <div className="banner-alert">
          <span>{errorBanner}</span>
          <button className="btn btn-sm" onClick={() => setErrorBanner(null)}>
            關閉
          </button>
        </div>
      )}

      <main className="desk-grid">
        <Leaderboard state={state} onRunBacktest={handleRunBacktest} />

        {/* Row 1 Left: Multi-Agent Pipeline & Live Log */}
        <section className="panel col-7">
          <div className="panel-header">
            <div className="panel-title">
              <Brain size={14} className="text-cyan" />
              Multi-Agent 雙引擎協作中樞
            </div>
            <span className="mono text-muted" style={{ fontSize: 11 }}>
              上次掃描：{state.lastCycleAt ? formatTime(state.lastCycleAt) : '初始化中'}
            </span>
          </div>
          <div className="panel-body">
            <div className="agents-row">
              {AGENT_ORDER.map((role) => {
                const node = state.agents[role];
                return (
                  <div key={role} className={`agent-card ${node.status}`}>
                    <div className="agent-head">
                      <span className="agent-name">{node.label}</span>
                      <span className={`status-dot ${node.status}`} />
                    </div>
                    <div className="agent-action">{node.lastAction}</div>
                    <div className="agent-metric mono">{node.metric}</div>
                  </div>
                );
              })}
            </div>

            <div className="log-feed mono">
              {state.logs.slice(0, 25).map((log) => (
                <div key={log.id} className="log-row">
                  <span className="log-time">{formatTime(log.timestamp)}</span>
                  <span
                    className={`log-agent ${
                      log.level === 'trade'
                        ? 'text-green'
                        : log.level === 'warn' || log.level === 'error'
                          ? 'text-red'
                          : log.level === 'signal'
                            ? 'text-cyan'
                            : 'text-muted'
                    }`}
                  >
                    [{log.agent}]
                  </span>
                  <span>{log.message}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Row 1 Right: Account Equity & Curve */}
        <section className="panel col-5">
          <div className="panel-header">
            <div className="panel-title">
              <TrendingUp size={14} className="text-green" />
              4 個策略合計淨值（各 {formatMoney(state.riskConfig.capitalPerStrategy)}）
            </div>
            <span className="mono text-muted" style={{ fontSize: 11 }}>
              本金 {formatMoney(state.initialCapital)}
            </span>
          </div>
          <div className="panel-body">
            <div className="equity-hero">
              <div className="equity-amount mono">{formatMoney(state.equity)}</div>
              <div
                className={`mono ${state.totalPnl >= 0 ? 'text-green' : 'text-red'}`}
                style={{ fontWeight: 600 }}
              >
                {state.totalPnl >= 0 ? '+' : ''}
                {formatMoney(state.totalPnl)} ({state.totalPnlPct >= 0 ? '+' : ''}
                {state.totalPnlPct}%)
              </div>
            </div>

            <div className="equity-meta mono">
              <div className="stat-box">
                <div className="stat-box-label">可用現金 Cash</div>
                <div className="stat-box-val">{formatMoney(state.cash)}</div>
              </div>
              <div className="stat-box">
                <div className="stat-box-label">已套現盈虧</div>
                <div className={`stat-box-val ${state.realizedPnl >= 0 ? 'text-green' : 'text-red'}`}>
                  {state.realizedPnl >= 0 ? '+' : ''}
                  {formatMoney(state.realizedPnl)}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-box-label">浮動盈虧</div>
                <div
                  className={`stat-box-val ${state.unrealizedPnl >= 0 ? 'text-green' : 'text-red'}`}
                >
                  {state.unrealizedPnl >= 0 ? '+' : ''}
                  {formatMoney(state.unrealizedPnl)}
                </div>
              </div>
            </div>

            <EquityChart data={state.equityCurve} />
          </div>
        </section>

        {/* Row 2 Left: Live Multi-Timeframe Chart + 6-Gate Checklist + Surge Radar */}
        <section className="panel col-7">
          <div className="panel-header">
            <div className="panel-title">
              <Activity size={14} className="text-cyan" />
              多週期 K 線 · 策略打勾狀態
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div className="tab-group">
                {(['15m', '1h', '4h', '1d'] as const).map((tf) => (
                  <button
                    key={tf}
                    className={`tab-btn mono ${chartTf === tf ? 'active' : ''}`}
                    onClick={() => setChartTf(tf)}
                  >
                    {tf.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="panel-body">
            {selectedMarket && (
              <>
                <div className="chart-toolbar">
                  <div className="symbol-header">
                    <span className="symbol-title">{selectedMarket.symbol}</span>
                    <span className="text-muted">{selectedMarket.name}</span>
                    <span className="symbol-price mono">{formatPrice(selectedMarket.price)}</span>
                    <span
                      className={`mono ${selectedMarket.change24hPct >= 0 ? 'text-green' : 'text-red'}`}
                    >
                      {selectedMarket.change24hPct >= 0 ? '+' : ''}
                      {selectedMarket.change24hPct}%
                    </span>
                  </div>
                  <div className="indicator-pills mono">
                    <span className="pill">RSI {selectedMarket.rsi14}</span>
                    <span className="pill">Vol {selectedMarket.volumeRatio}x</span>
                    <span className="pill">
                      FVG {struct?.fvgCount ?? 0}
                    </span>
                    <span className={`signal-tag sig-${selectedMarket.signal}`}>
                      Score {selectedMarket.compositeScore >= 0 ? '+' : ''}
                      {selectedMarket.compositeScore}
                    </span>
                  </div>
                </div>

                {/* SMC + 6-Gate Structure Checklist + Machine Surge Radar */}
                {struct && surge && smc && (
                  <div className="dual-engine-strip three">
                    <div className="checklist-box">
                      <div className="checklist-head">
                        <span style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          SMC 聰明錢（{smc.passedCount}/5）
                          <span
                            className={`side-badge ${
                              smc.bias === 'bullish'
                                ? 'side-LONG'
                                : smc.bias === 'bearish'
                                  ? 'side-SHORT'
                                  : 'side-NEUTRAL'
                            }`}
                          >
                            {smc.bias === 'bullish' ? 'LONG' : smc.bias === 'bearish' ? 'SHORT' : 'NEUTRAL'}
                          </span>
                        </span>
                        <span
                          className={`mono ${smc.ready ? 'text-green' : 'text-muted'}`}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          {smc.ready ? (
                            <>
                              <Check size={12} /> 齊勾
                            </>
                          ) : (
                            <>
                              <Lock size={11} /> 未齊
                            </>
                          )}
                        </span>
                      </div>
                      <div className="gates-grid gates-5">
                        {smc.gates.map((g) => (
                          <div key={g.label} className={`gate-chip ${g.passed ? 'passed' : ''}`} title={g.detail}>
                            {g.passed ? <Check size={10} /> : null}
                            <span>{g.label.split(' ')[0]}</span>
                          </div>
                        ))}
                      </div>
                      <div className="gate-detail" title={smc.detail}>
                        {smc.detail}
                      </div>
                    </div>

                    <div className="checklist-box">
                      <div className="checklist-head">
                        <span style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          1-2-3 結構（{struct.passedCount}/6）
                          {struct.side && (
                            <span className={`side-badge side-${struct.side}`}>{struct.side}</span>
                          )}
                        </span>
                        <span
                          className={`mono ${struct.readyToEnter ? 'text-green' : 'text-muted'}`}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                          {struct.readyToEnter ? (
                            <>
                              <Check size={12} /> 齊勾
                            </>
                          ) : (
                            <>
                              <Lock size={11} /> 未齊
                            </>
                          )}
                        </span>
                      </div>
                      <div className="gates-grid">
                        {gates.map((g) => (
                          <div
                            key={g.label}
                            className={`gate-chip ${g.passed ? 'passed' : ''}`}
                            title={g.detail}
                          >
                            {g.passed ? <Check size={10} /> : null}
                            <span>{g.label.split(' ')[0]}</span>
                          </div>
                        ))}
                      </div>
                      <div className="gate-detail" title={gates.find((g) => !g.passed)?.detail}>
                        {gates.find((g) => !g.passed)?.detail ?? '6 關全過'}
                      </div>
                    </div>

                    <div className="surge-box">
                      <div className="checklist-head">
                        <span style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <Flame
                            size={12}
                            className={
                              surge.isSurging ? (surgeDir === 'SHORT' ? 'text-short' : 'text-amber') : 'text-muted'
                            }
                          />
                          爆升雷達
                          {surgeDir && (
                            <span className={`side-badge side-${surgeDir}`}>
                              {surgeDir === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                            </span>
                          )}
                        </span>
                        <span
                          className={`mono ${
                            surge.isSurging ? (surgeDir === 'SHORT' ? 'text-short' : 'text-amber') : 'text-muted'
                          }`}
                          style={{ fontWeight: 700 }}
                        >
                          {surge.surgeScore}/100 {surge.isSurging ? (surgeDir === 'SHORT' ? '⚡ 跌破' : '🔥 突破') : ''}
                        </span>
                      </div>
                      <div className="surge-meter-track">
                        <div
                          className={`surge-meter-fill ${surgeDir === 'SHORT' ? 'bear' : ''}`}
                          style={{ width: `${Math.min(100, surge.surgeScore)}%` }}
                        />
                      </div>
                      <div
                        className="text-muted"
                        style={{
                          fontSize: 10,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                        title={surge.reason}
                      >
                        {surge.reason}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            <CandleChart
              candles={candles}
              positionSide={selectedPosition?.side}
              entryPrice={selectedPosition?.entryPrice}
              stopLossPrice={selectedPosition?.stopLossPrice ?? struct?.point2Stop ?? undefined}
              stopKind={selectedPosition?.stopKind}
              trailActivatePrice={selectedPosition?.trailActivatePrice}
              takeProfitPrice={selectedPosition?.takeProfitPrice}
              supportZoneLow={struct?.supportZoneLow}
              supportZoneHigh={struct?.supportZoneHigh}
              breakevenLocked={selectedPosition?.breakevenLocked}
              smcZoneLow={smc?.zoneLow}
              smcZoneHigh={smc?.zoneHigh}
              smcSweepLow={smc?.sweepLow}
              smcBias={smc?.bias}
            />
          </div>
        </section>

        {/* Row 2 Right: News Catalyst Feed */}
        <section className="panel col-5">
          <div className="panel-header">
            <div className="panel-title">
              <Newspaper size={14} className="text-amber" />
              當日重大新聞與事件催化劑
            </div>
            <span className="mono text-muted" style={{ fontSize: 11 }}>
              {state.news.length} 條實時新聞
            </span>
          </div>
          <div className="panel-body">
            <div className="news-list">
              {state.news.length === 0 ? (
                <div className="text-muted" style={{ padding: 16 }}>
                  正在抓取 Yahoo Finance / CNBC / CoinDesk 即時財經新聞...
                </div>
              ) : (
                state.news.map((item) => (
                  <div key={item.id} className="news-card">
                    <div className="news-top">
                      <div className="news-symbols">
                        {item.symbols.map((sym) => (
                          <button
                            key={sym}
                            className="sym-chip mono"
                            onClick={() => setSelectedSymbol(sym)}
                          >
                            {sym}
                          </button>
                        ))}
                        {item.catalysts.map((tag) => (
                          <span key={tag} className="pill" style={{ padding: '1px 6px', fontSize: 10 }}>
                            {tag}
                          </span>
                        ))}
                      </div>
                      <span
                        className={`mono ${
                          item.impactScore > 0
                            ? 'text-green'
                            : item.impactScore < 0
                              ? 'text-red'
                              : 'text-muted'
                        }`}
                        style={{ fontWeight: 700, fontSize: 11 }}
                      >
                        {item.impactScore > 0 ? `+${item.impactScore}` : item.impactScore}
                      </span>
                    </div>
                    <a
                      href={item.link}
                      target="_blank"
                      rel="noreferrer"
                      className="news-headline"
                    >
                      {item.title}{' '}
                      <ExternalLink size={10} style={{ display: 'inline', opacity: 0.6 }} />
                    </a>
                    <div className="news-footer mono">
                      <span>{item.source}</span>
                      <span>{formatTime(item.publishedAt)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        {/* Row 3 Left: Market Scanner */}
        <section className="panel col-6">
          <div className="panel-header">
            <div className="panel-title">
              <Radar size={14} className="text-cyan" />
              {state.markets.length} 市場實時掃描器（結構 ＋ 爆升 ＋ 新聞）
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="text"
                placeholder="搜尋標的..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  background: '#080b10',
                  border: '1px solid var(--border-strong)',
                  borderRadius: 6,
                  padding: '3px 8px',
                  color: 'var(--text-primary)',
                  fontSize: 11,
                  width: 115,
                }}
              />
              <div className="tab-group">
              <button
                className={`tab-btn ${marketFilter === 'all' ? 'active' : ''}`}
                onClick={() => setMarketFilter('all')}
              >
                全部 ({state.markets.length})
              </button>
              <button
                className={`tab-btn ${marketFilter === 'stock' ? 'active' : ''}`}
                onClick={() => setMarketFilter('stock')}
              >
                美股 / ETF
              </button>
              <button
                className={`tab-btn ${marketFilter === 'crypto' ? 'active' : ''}`}
                onClick={() => setMarketFilter('crypto')}
              >
                Crypto 24/7
              </button>
              </div>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>標的</th>
                  <th>最新價</th>
                  <th>24h</th>
                  <th>走勢</th>
                  <th>SMC</th>
                  <th>結構</th>
                  <th>爆升</th>
                  <th>觸發策略</th>
                </tr>
              </thead>
              <tbody className="mono">
                {filteredMarkets.map((m) => (
                  <tr
                    key={m.symbol}
                    className={`clickable-row ${selectedMarket?.symbol === m.symbol ? 'selected-row' : ''}`}
                    onClick={() => setSelectedSymbol(m.symbol)}
                  >
                    <td>
                      <div style={{ fontWeight: 600 }}>{m.symbol}</div>
                      <div
                        style={{
                          fontSize: 10,
                          color: 'var(--text-muted)',
                          fontFamily: 'var(--font-sans)',
                        }}
                      >
                        {m.name}
                      </div>
                    </td>
                    <td>{formatPrice(m.price)}</td>
                    <td className={m.change24hPct >= 0 ? 'text-green' : 'text-red'}>
                      {m.change24hPct >= 0 ? '+' : ''}
                      {m.change24hPct}%
                    </td>
                    <td>
                      <Sparkline points={m.sparkline} positive={m.change24hPct >= 0} />
                    </td>
                    <td className={(m.smc?.passedCount ?? 0) >= 4 ? 'text-green' : 'text-muted'}>
                      {m.smc?.passedCount ?? 0}/5
                    </td>
                    <td className={(m.structure?.passedCount ?? 0) >= 5 ? 'text-green' : 'text-muted'}>
                      {m.structure?.passedCount ?? 0}/6
                    </td>
                    <td className={m.surge?.isSurging ? 'text-amber' : 'text-muted'}>
                      {m.surge?.surgeScore ?? 0}
                      {m.surge?.isSurging ? '⚡' : ''}
                    </td>
                    <td>
                      {(m.activeSignals ?? []).length === 0 ? (
                        <span className="text-muted" style={{ fontFamily: 'var(--font-sans)', fontSize: 11 }}>
                          {m.marketOpen === false ? '休市' : '—'}
                        </span>
                      ) : (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                          {m.activeSignals.map((s) => (
                            <span key={s} className={`strat-badge strat-${s}`}>
                              {strategyLabel(s)}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Row 3 Right: Open Positions & Execution Ledger */}
        <section className="panel col-6">
          <div className="panel-header">
            <div className="panel-title">
              <ShieldCheck size={14} className="text-green" />
              持倉監控與自動套現帳本
            </div>
            <div className="tab-group">
              <button
                className={`tab-btn ${bottomTab === 'positions' ? 'active' : ''}`}
                onClick={() => setBottomTab('positions')}
              >
                當前持倉 ({state.positions.length})
              </button>
              <button
                className={`tab-btn ${bottomTab === 'trades' ? 'active' : ''}`}
                onClick={() => setBottomTab('trades')}
              >
                成交紀錄 ({state.trades.length})
              </button>
            </div>
          </div>

          <div className="table-wrap">
            {bottomTab === 'positions' ? (
              state.positions.length === 0 ? (
                <div className="text-muted" style={{ padding: 20 }}>
                  暫時未有持倉。4 個策略會於已收線 4H／1D K 棒雙向掃描 {state.markets.length} 個市場，只要訊號齊勾就會入場（每筆冒 {(state.riskConfig.riskPerTradePct * 100).toFixed(1)}% 風險，並以 ATR 移動止盈追蹤套現）。
                </div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>標的 / 策略</th>
                      <th>成本 / 現價</th>
                      <th>止損 / 移動止盈</th>
                      <th>市值</th>
                      <th>浮盈</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody className="mono">
                    {state.positions.map((p) => (
                      <tr
                        key={p.id}
                        className="clickable-row"
                        onClick={() => setSelectedSymbol(p.symbol)}
                      >
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 600 }}>{p.symbol}</span>
                            <span className={`side-badge side-${p.side ?? 'LONG'}`}>{p.side ?? 'LONG'}</span>
                            <span className={`strat-badge strat-${p.strategy}`}>
                              {strategyLabel(p.strategy)}
                            </span>
                            {p.breakevenLocked && (
                              <span className="be-badge">已套現 50% · 保本</span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 10,
                              color: 'var(--text-muted)',
                              fontFamily: 'var(--font-sans)',
                              maxWidth: 210,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                            title={p.thesis}
                          >
                            {p.thesis}
                          </div>
                        </td>
                        <td>
                          <div>{formatPrice(p.entryPrice)}</div>
                          <div className="text-muted">{formatPrice(p.currentPrice)}</div>
                        </td>
                        <td
                          title={
                            p.trailActivatePrice
                              ? `止損 ${formatPrice(p.stopLossPrice)} · 移動止盈啟動價 ${formatPrice(p.trailActivatePrice)}（追蹤距離 ${formatPrice(p.trailDist ?? 0)}）· 極限封頂 ${formatPrice(p.takeProfitPrice)}`
                              : `止損 ${formatPrice(p.stopLossPrice)} · 目標 ${formatPrice(p.takeProfitPrice)}`
                          }
                        >
                          <div
                            className={
                              p.stopKind === 'trail'
                                ? 'text-green'
                                : p.breakevenLocked
                                  ? 'text-cyan'
                                  : 'text-red'
                            }
                          >
                            {p.stopKind === 'trail' ? 'TRAIL ' : 'SL '}
                            {formatPrice(p.stopLossPrice)}
                          </div>
                          {p.trailActivatePrice ? (
                            <div className={p.stopKind === 'trail' ? 'text-cyan' : 'text-green'} style={{ fontSize: 10 }}>
                              {p.stopKind === 'trail'
                                ? `追蹤中 (±${formatPrice(p.trailDist ?? 0)})`
                                : `啟動 ${formatPrice(p.trailActivatePrice)}`}
                            </div>
                          ) : (
                            <div className="text-green">TP {formatPrice(p.takeProfitPrice)}</div>
                          )}
                        </td>
                        <td>{formatMoney(p.marketValue)}</td>
                        <td className={p.unrealizedPnl >= 0 ? 'text-green' : 'text-red'}>
                          {p.unrealizedPnl >= 0 ? '+' : ''}
                          {formatMoney(p.unrealizedPnl)}
                          <div style={{ fontSize: 10 }}>
                            ({p.unrealizedPnlPct >= 0 ? '+' : ''}
                            {p.unrealizedPnlPct}%)
                          </div>
                        </td>
                        <td>
                          <button
                            className="btn btn-sm btn-danger"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleClosePosition(p.id);
                            }}
                          >
                            平倉
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : state.trades.length === 0 ? (
              <div className="text-muted" style={{ padding: 20 }}>
                暫時未有成交紀錄。
              </div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>時間</th>
                    <th>方向 / 策略</th>
                    <th>標的</th>
                    <th>成交價</th>
                    <th>金額</th>
                    <th>盈虧 / 原因</th>
                  </tr>
                </thead>
                <tbody className="mono">
                  {state.trades.map((t) => (
                    <tr key={t.id}>
                      <td className="text-muted">{formatTime(t.timestamp)}</td>
                      <td>
                        <span
                          className={`signal-tag act-${t.action}`}
                          title={ACTION_TITLES[t.action] ?? t.action}
                        >
                          {t.action}
                        </span>{' '}
                        <span className={`strat-badge strat-${t.strategy}`}>
                          {strategyLabel(t.strategy)}
                        </span>
                      </td>
                      <td style={{ fontWeight: 600 }}>{t.symbol}</td>
                      <td>{formatPrice(t.price)}</td>
                      <td>{formatMoney(t.notional)}</td>
                      <td>
                        {t.realizedPnl != null ? (
                          <span className={t.realizedPnl >= 0 ? 'text-green' : 'text-red'}>
                            {t.realizedPnl >= 0 ? '+' : ''}
                            {formatMoney(t.realizedPnl)} ({t.reason})
                          </span>
                        ) : (
                          <span className="text-muted">{t.reason}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </main>

      {showRiskModal && (
        <RiskModal
          config={state.riskConfig}
          onClose={() => setShowRiskModal(false)}
          onSave={handleSaveRisk}
          onReset={handleReset}
        />
      )}
    </div>
  );
}
