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
  Zap,
} from 'lucide-react';
import type {
  AgentRole,
  AutoStrategy,
  BacktestRange,
  Candle,
  DeskState,
  Position,
  RiskConfig,
  StrategyTag,
  TradeAction,
} from '../shared/types';
import { AUTO_STRATEGIES, STRATEGY_LABELS } from '../shared/types';
import { CandleChart, EquityChart, Sparkline } from './components/Charts';
import { Leaderboard } from './components/Leaderboard';
import { LiveAnalytics } from './components/LiveAnalytics';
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

type LedgerFilter = 'ALL' | AutoStrategy;

const LEDGER_FILTER_CHIPS: Array<{ id: LedgerFilter; label: string }> = [
  { id: 'ALL', label: '全部' },
  { id: 'SCALP_1H', label: '短線狙擊' },
  { id: 'SMC', label: 'SMC' },
  { id: 'STRUCTURE_123', label: '1-2-3' },
  { id: 'SURGE_SCALP', label: '爆升' },
  { id: 'NEWS_CATALYST', label: '動能' },
];

function RMultipleBar({ position }: { position: Position }) {
  const side = position.side ?? 'LONG';

  if (position.stopKind === 'trail') {
    const lockedPct =
      position.entryPrice > 0
        ? ((side === 'LONG'
            ? position.stopLossPrice - position.entryPrice
            : position.entryPrice - position.stopLossPrice) /
            position.entryPrice) *
          100
        : 0;
    return (
      <div className="r-bar-wrap" title="已進入 ATR 移動止盈追蹤，利潤鎖定中">
        <div className="r-bar-top">
          <span className="r-trail-badge">+Trail 鎖利中</span>
          {lockedPct > 0 && <span className="r-val text-green">鎖 +{lockedPct.toFixed(1)}%</span>}
        </div>
        <div className="r-track r-track-trail">
          <div className="r-fill-trail" style={{ width: '100%' }} />
        </div>
      </div>
    );
  }

  const risk = Math.abs(position.entryPrice - position.stopLossPrice);
  const isInitial = position.stopKind === 'initial' && risk > 0;

  if (!isInitial) {
    const pnlPct = position.unrealizedPnlPct ?? 0;
    const fillPct = Math.max(8, Math.min(100, 50 + pnlPct * 12));
    return (
      <div className="r-bar-wrap" title="止損已移至保本價，風險歸零">
        <div className="r-bar-top">
          <span className="r-be-badge">BE 保本</span>
          <span className={`r-val ${pnlPct >= 0 ? 'text-green' : 'text-red'}`}>
            {pnlPct >= 0 ? '+' : ''}
            {pnlPct.toFixed(1)}%
          </span>
        </div>
        <div className="r-track">
          <div className="r-zero-tick" style={{ left: '50%' }} />
          <div
            className="r-fill r-fill-pos"
            style={{ left: '50%', width: `${Math.max(0, fillPct - 50)}%` }}
          />
        </div>
      </div>
    );
  }

  const curR =
    (side === 'LONG'
      ? position.currentPrice - position.entryPrice
      : position.entryPrice - position.currentPrice) / risk;

  let trailR = 1.2;
  if (position.trailActivatePrice) {
    const computed =
      (side === 'LONG'
        ? position.trailActivatePrice - position.entryPrice
        : position.entryPrice - position.trailActivatePrice) / risk;
    if (Number.isFinite(computed) && computed >= 0.5 && computed <= 4.0) {
      trailR = computed;
    }
  }

  const totalSpan = 1 + trailR;
  const zeroPct = (1 / totalSpan) * 100;
  const clampedR = Math.max(-1, Math.min(trailR, curR));
  const curPct = ((clampedR + 1) / totalSpan) * 100;
  const fillLeft = Math.min(zeroPct, curPct);
  const fillWidth = Math.abs(curPct - zeroPct);
  const positive = curR >= 0;

  return (
    <div
      className="r-bar-wrap"
      title={`當前浮盈 ${curR >= 0 ? '+' : ''}${curR.toFixed(2)}R（-1R 止損 ← 0R 成本 → +${trailR.toFixed(1)}R 移動止盈啟動）`}
    >
      <div className="r-bar-top">
        <span className="r-scale-label">-1R</span>
        <span className={`r-val ${positive ? 'text-green' : 'text-red'}`}>
          {curR >= 0 ? '+' : ''}
          {curR.toFixed(2)}R
        </span>
        <span className="r-scale-label">+{trailR.toFixed(1)}R Trail</span>
      </div>
      <div className="r-track">
        <div className="r-zero-tick" style={{ left: `${zeroPct.toFixed(1)}%` }} />
        <div
          className={`r-fill ${positive ? 'r-fill-pos' : 'r-fill-neg'}`}
          style={{ left: `${fillLeft.toFixed(1)}%`, width: `${fillWidth.toFixed(1)}%` }}
        />
        <div
          className={`r-thumb ${positive ? 'r-thumb-pos' : 'r-thumb-neg'}`}
          style={{ left: `${curPct.toFixed(1)}%` }}
        />
      </div>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<DeskState | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('NVDA');
  const [chartTf, setChartTf] = useState<'15m' | '1h' | '4h' | '1d'>('4h');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [marketFilter, setMarketFilter] = useState<'all' | 'stock' | 'crypto'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [bottomTab, setBottomTab] = useState<'positions' | 'trades'>('positions');
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('ALL');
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

  const filteredPositions = useMemo(() => {
    if (!state) return [];
    if (ledgerFilter === 'ALL') return state.positions;
    return state.positions.filter((p) => p.strategy === ledgerFilter);
  }, [state, ledgerFilter]);

  const filteredTrades = useMemo(() => {
    if (!state) return [];
    if (ledgerFilter === 'ALL') return state.trades;
    return state.trades.filter((t) => t.strategy === ledgerFilter);
  }, [state, ledgerFilter]);

  const ledgerCounts = useMemo(() => {
    const items = bottomTab === 'positions' ? state?.positions ?? [] : state?.trades ?? [];
    const counts: Record<LedgerFilter, number> = {
      ALL: items.length,
      SCALP_1H: 0,
      SMC: 0,
      STRUCTURE_123: 0,
      SURGE_SCALP: 0,
      NEWS_CATALYST: 0,
    };
    for (const item of items) {
      if (item.strategy in counts) {
        counts[item.strategy as AutoStrategy] += 1;
      }
    }
    return counts;
  }, [state, bottomTab]);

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
        <div className="mono text-muted">正在連線至 Aegis Desk 5 策略量化終端實時行情系統...</div>
      </div>
    );
  }

  const scalp = selectedMarket?.scalp;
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

  const totalMaxPositions = state.riskConfig.maxOpenPositions * AUTO_STRATEGIES.length;

  return (
    <div className="desk-shell">
      {/* Top Command Bar */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">A</div>
          <div className="brand-text">
            <div className="brand-title-row">
              <span className="brand-title">Aegis Desk</span>
              <span className="badge badge-paper">PAPER 模擬盤</span>
              <span className={`badge ${state.running ? 'badge-live' : 'badge-paused'}`}>
                {state.running && <span className="live-pulse-dot" />}
                {state.running ? '自動交易中' : '已暫停'}
              </span>
            </div>
            <div className="brand-sub">
              5 策略量化終端 · 1H 短線狙擊 / 4H SMC &amp; 1-2-3 / 1D 爆升 &amp; 動能 · 120 市場
            </div>
          </div>
        </div>

        <div className="kpi-strip mono">
          <div className="kpi-cell">
            <span className="kpi-label">總資產 Equity</span>
            <span className="kpi-val">{formatMoney(state.equity)}</span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">總盈虧</span>
            <span className={`kpi-val ${state.totalPnl >= 0 ? 'text-green' : 'text-red'}`}>
              {state.totalPnl >= 0 ? '+' : ''}
              {formatMoney(state.totalPnl)} ({state.totalPnlPct >= 0 ? '+' : ''}
              {state.totalPnlPct}%)
            </span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">勝率</span>
            <span className="kpi-val">
              {state.winRate}% ({state.winCount}W/{state.lossCount}L)
            </span>
          </div>
          <div className="kpi-cell">
            <span className="kpi-label">總持倉</span>
            <span className="kpi-val">
              {state.positions.length} / {totalMaxPositions}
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
            <RefreshCw size={13} className={scanning ? 'spin' : ''} />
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
              Multi-Agent 五策略協作中樞
            </div>
            <div className="panel-header-actions">
              <button
                type="button"
                className="status-pill-btn mono"
                onClick={() => setShowRiskModal(true)}
                title={`Telegram: ${state.alerts?.telegramConfigured ? '已連線' : '未設定'} · Discord: ${state.alerts?.discordConfigured ? '已連線' : '未設定'} · AI: ${state.llmEnabled ? `Gemini 已啟用${state.llmProvider ? ` (${state.llmProvider})` : ''}` : '免費規則模式'}（點擊設定）`}
              >
                <span className="status-pill-item">
                  <span className={`conn-dot ${state.alerts?.telegramConfigured ? 'ok' : ''}`} />
                  TG
                </span>
                <span className="status-pill-sep">·</span>
                <span className="status-pill-item">
                  <span className={`conn-dot ${state.alerts?.discordConfigured ? 'ok' : ''}`} />
                  DC
                </span>
                <span className="status-pill-sep">·</span>
                <span className="status-pill-item">
                  <span className={`conn-dot ${state.llmEnabled ? 'ai' : ''}`} />
                  {state.llmEnabled ? 'AI' : '規則'}
                </span>
              </button>
              <span className="mono text-muted" style={{ fontSize: 11 }}>
                上次掃描：{state.lastCycleAt ? formatTime(state.lastCycleAt) : '初始化中'}
              </span>
            </div>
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
              {AUTO_STRATEGIES.length} 個策略合計淨值（各 {formatMoney(state.riskConfig.capitalPerStrategy)}）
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

        {/* Row 2 Left: Live Multi-Timeframe Chart + 2x2 Strategy Inspector */}
        <section className="panel col-7">
          <div className="panel-header">
            <div className="panel-title">
              <Activity size={14} className="text-cyan" />
              多週期 K 線 · 實時策略打勾監視器
            </div>
            <div className="panel-header-actions">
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
                    <span className="text-muted symbol-name">{selectedMarket.name}</span>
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
                    <span className="pill">FVG {struct?.fvgCount ?? 0}</span>
                    <span className={`signal-tag sig-${selectedMarket.signal}`}>
                      Score {selectedMarket.compositeScore >= 0 ? '+' : ''}
                      {selectedMarket.compositeScore}
                    </span>
                  </div>
                </div>

                {/* 2×2 Live Strategy Inspector Grid */}
                {struct && surge && smc && (
                  <div className="strategy-inspector-grid">
                    {/* Card 1: 短線狙擊 1H */}
                    <div className={`checklist-box inspector-card ${scalp?.ready ? 'card-ready-scalp' : ''}`}>
                      <div className="checklist-head">
                        <span className="inspector-title">
                          <Zap size={12} className="text-electric" />
                          <span>短線狙擊</span>
                          <span className="tf-badge mono">1H</span>
                          <span className="mono text-muted" style={{ fontSize: 10 }}>
                            {scalp?.passedCount ?? 0}/5
                          </span>
                          {scalp?.side ? (
                            <span className={`side-badge side-${scalp.side}`}>{scalp.side}</span>
                          ) : (
                            <span className="side-badge side-NEUTRAL">NEUTRAL</span>
                          )}
                        </span>
                        <span className="inspector-right">
                          {scalp && Number.isFinite(scalp.atrPct) && (
                            <span className="atr-pill mono">ATR {scalp.atrPct.toFixed(2)}%</span>
                          )}
                          <span
                            className={`mono ${scalp?.ready ? 'text-green' : 'text-muted'}`}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                          >
                            {scalp?.ready ? (
                              <>
                                <Check size={11} /> 齊勾
                              </>
                            ) : (
                              <>
                                <Lock size={10} /> 未齊
                              </>
                            )}
                          </span>
                        </span>
                      </div>
                      <div className="gates-grid gates-5">
                        {(scalp?.gates ?? []).map((g) => (
                          <div key={g.label} className={`gate-chip ${g.passed ? 'passed' : ''}`} title={g.detail}>
                            {g.passed ? <Check size={10} /> : null}
                            <span>{g.label.split(' ')[0]}</span>
                          </div>
                        ))}
                      </div>
                      <div className="gate-detail" title={scalp?.detail ?? ''}>
                        {scalp?.detail || '等待 1H 短線訊號掃描…'}
                      </div>
                    </div>

                    {/* Card 2: SMC 聰明錢 4H */}
                    <div className={`checklist-box inspector-card ${smc.ready ? 'card-ready' : ''}`}>
                      <div className="checklist-head">
                        <span className="inspector-title">
                          <span>SMC 聰明錢</span>
                          <span className="tf-badge mono">4H</span>
                          <span className="mono text-muted" style={{ fontSize: 10 }}>
                            {smc.passedCount}/5
                          </span>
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
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                        >
                          {smc.ready ? (
                            <>
                              <Check size={11} /> 齊勾
                            </>
                          ) : (
                            <>
                              <Lock size={10} /> 未齊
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

                    {/* Card 3: 1-2-3 結構 4H */}
                    <div className={`checklist-box inspector-card ${struct.readyToEnter ? 'card-ready' : ''}`}>
                      <div className="checklist-head">
                        <span className="inspector-title">
                          <span>1-2-3 結構</span>
                          <span className="tf-badge mono">4H</span>
                          <span className="mono text-muted" style={{ fontSize: 10 }}>
                            {struct.passedCount}/6
                          </span>
                          {struct.side && (
                            <span className={`side-badge side-${struct.side}`}>{struct.side}</span>
                          )}
                        </span>
                        <span
                          className={`mono ${struct.readyToEnter ? 'text-green' : 'text-muted'}`}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                        >
                          {struct.readyToEnter ? (
                            <>
                              <Check size={11} /> 齊勾
                            </>
                          ) : (
                            <>
                              <Lock size={10} /> 未齊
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

                    {/* Card 4: 爆升壓縮 1D */}
                    <div className={`surge-box inspector-card ${surge.isSurging ? 'card-ready-surge' : ''}`}>
                      <div className="checklist-head">
                        <span className="inspector-title">
                          <Flame
                            size={12}
                            className={
                              surge.isSurging ? (surgeDir === 'SHORT' ? 'text-short' : 'text-amber') : 'text-muted'
                            }
                          />
                          <span>爆升壓縮</span>
                          <span className="tf-badge mono">1D</span>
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
                          style={{ fontWeight: 700, fontSize: 11 }}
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
                      <div className="gate-detail" title={surge.reason}>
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
              {state.markets.length} 市場實時掃描器（短炒 ＋ SMC ＋ 結構 ＋ 爆升）
            </div>
            <div className="panel-header-actions">
              <input
                type="text"
                placeholder="搜尋標的..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="scanner-search"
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
            <table className="scanner-table">
              <thead>
                <tr>
                  <th>標的</th>
                  <th>最新價</th>
                  <th>24h</th>
                  <th>走勢</th>
                  <th title="1H 短線狙擊通過關卡數">短炒</th>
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
                    <td
                      className={
                        m.scalp?.ready
                          ? 'text-electric'
                          : (m.scalp?.passedCount ?? 0) >= 4
                            ? 'text-cyan'
                            : 'text-muted'
                      }
                      style={{ fontWeight: (m.scalp?.passedCount ?? 0) >= 4 ? 700 : 400 }}
                      title={m.scalp?.detail ?? ''}
                    >
                      {m.scalp?.passedCount ?? 0}/5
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

          {/* Strategy Filter Chips */}
          <div className="filter-chip-bar">
            {LEDGER_FILTER_CHIPS.map((chip) => {
              const active = ledgerFilter === chip.id;
              const count = ledgerCounts[chip.id];
              return (
                <button
                  key={chip.id}
                  className={`filter-chip ${active ? 'active' : ''} ${
                    chip.id !== 'ALL' ? `filter-chip-${chip.id}` : ''
                  }`}
                  onClick={() => setLedgerFilter(chip.id)}
                >
                  <span>{chip.label}</span>
                  <span className="filter-chip-count mono">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="table-wrap">
            {bottomTab === 'positions' ? (
              filteredPositions.length === 0 ? (
                <div className="text-muted" style={{ padding: 20, lineHeight: 1.6 }}>
                  {state.positions.length === 0
                    ? `暫時未有持倉。${AUTO_STRATEGIES.length} 個策略會於已收線 1H／4H／1D K 棒雙向掃描 ${state.markets.length} 個市場，只要訊號齊勾就會入場（每筆冒 ${(state.riskConfig.riskPerTradePct * 100).toFixed(1)}% 風險，並以 ATR 移動止盈追蹤套現）。`
                    : '此策略目前沒有進行中持倉。'}
                </div>
              ) : (
                <table className="positions-table">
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
                    {filteredPositions.map((p) => (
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
                              marginTop: 2,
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
                          className="sl-trail-cell"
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
                            <div className="text-green" style={{ fontSize: 10 }}>
                              TP {formatPrice(p.takeProfitPrice)}
                            </div>
                          )}
                          <RMultipleBar position={p} />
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
            ) : filteredTrades.length === 0 ? (
              <div className="text-muted" style={{ padding: 20 }}>
                {state.trades.length === 0 ? '暫時未有成交紀錄。' : '此策略目前沒有成交紀錄。'}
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
                  {filteredTrades.map((t) => (
                    <tr key={t.id}>
                      <td className="text-muted">{formatTime(t.timestamp)}</td>
                      <td>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <span
                            className={`signal-tag act-${t.action}`}
                            title={ACTION_TITLES[t.action] ?? t.action}
                          >
                            {t.action}
                          </span>
                          <span className={`strat-badge strat-${t.strategy}`}>
                            {strategyLabel(t.strategy)}
                          </span>
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{t.symbol}</td>
                      <td>{formatPrice(t.price)}</td>
                      <td>{formatMoney(t.notional)}</td>
                      <td>
                        {t.realizedPnl != null ? (
                          <span className={t.realizedPnl >= 0 ? 'text-green' : 'text-red'}>
                            {t.realizedPnl >= 0 ? '+' : ''}
                            {formatMoney(t.realizedPnl)}
                            {typeof t.rMultiple === 'number' && Number.isFinite(t.rMultiple) && (
                              <span className="trade-r-tag">
                                {t.rMultiple >= 0 ? '+' : ''}
                                {t.rMultiple.toFixed(2)}R
                              </span>
                            )}{' '}
                            ({t.reason})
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

        {/* Row 4: Live Performance Analytics */}
        <LiveAnalytics state={state} />
      </main>

      {showRiskModal && (
        <RiskModal
          config={state.riskConfig}
          alerts={state.alerts}
          llmEnabled={state.llmEnabled}
          llmProvider={state.llmProvider}
          onClose={() => setShowRiskModal(false)}
          onSave={handleSaveRisk}
          onReset={handleReset}
        />
      )}
    </div>
  );
}
