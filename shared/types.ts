export type AssetClass = 'stock' | 'crypto';
export type BrokerMode = 'paper' | 'live_alpaca' | 'live_binance';
export type AgentRole = 'scanner' | 'news' | 'brain' | 'risk' | 'executor';
export type AgentStatus = 'idle' | 'scanning' | 'active' | 'blocked' | 'error';
export type StrategyTag = 'XS_FLOW' | 'XS_ALPHA' | 'SCALP_1H' | 'SMC' | 'MANUAL';
export type AutoStrategy = 'XS_FLOW' | 'XS_ALPHA' | 'SCALP_1H' | 'SMC';
export type PositionSide = 'LONG' | 'SHORT';
export type TradeAction = 'BUY' | 'SELL' | 'SHORT' | 'COVER';
export type StrategyTimeframe = '15m' | '1h' | '4h' | '1d';
export type BacktestRange = '6m' | '1y' | '2y';
export type BacktestMode = 'portfolio' | 'independent';

export const AUTO_STRATEGIES: AutoStrategy[] = ['XS_FLOW', 'XS_ALPHA', 'SCALP_1H', 'SMC'];

export const STRATEGY_LABELS: Record<StrategyTag, string> = {
  XS_FLOW: 'AI 截面資金流',
  XS_ALPHA: 'Beta 中性 Alpha',
  SCALP_1H: '短線狙擊 v2',
  SMC: 'SMC 快打 v2',
  MANUAL: '手動',
};

export interface WatchlistItem {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  yahooSymbol: string;
  binanceSymbol?: string;
  keywords: string[];
}

export interface Candle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface GateCheck {
  passed: boolean;
  label: string;
  detail: string;
}

export interface StructureChecklist {
  side?: PositionSide;
  direction: GateCheck;
  phase: GateCheck;
  strength: GateCheck;
  timeframe: GateCheck;
  zone: GateCheck;
  pattern123: GateCheck;
  passedCount: number;
  readyToEnter: boolean;
  supportZoneLow: number | null;
  supportZoneHigh: number | null;
  point2Stop: number | null;
  target?: number | null;
  trailDist?: number | null;
  trailActivatePrice?: number | null;
  fvgCount: number;
  overlapRatio: number;
}

export interface SurgeMetrics {
  side?: PositionSide;
  isSurging: boolean;
  surgeScore: number;
  breakoutPct: number;
  volumeSpike: number;
  bodyRatio: number;
  velocityPct: number;
  stop?: number | null;
  target?: number | null;
  trailDist?: number | null;
  trailActivatePrice?: number | null;
  reason: string;
}

export interface ScalpAnalysis {
  side?: PositionSide;
  gates: GateCheck[]; // 5 gates
  passedCount: number;
  ready: boolean;
  stop: number | null;
  target: number | null;
  trailDist?: number | null;
  trailActivatePrice?: number | null;
  atrPct: number;
  detail: string;
}

export interface SmcAnalysis {
  bias: 'bullish' | 'bearish' | 'neutral';
  side?: PositionSide;
  gates: GateCheck[]; // 5 gates
  passedCount: number;
  ready: boolean;
  sweepLow: number | null;
  zoneLow: number | null;
  zoneHigh: number | null;
  stop: number | null;
  target: number | null;
  trailDist?: number | null;
  trailActivatePrice?: number | null;
  rr: number | null;
  detail: string;
}

export interface CrossSectionalSnapshot {
  breadth50: number; // fraction [0..1] of 40 coins above 1H EMA50
  flow32: number;
  flowZ: number;
  rsZ: number;
  compZ: number;
  flowReady: boolean;
  flowSide?: PositionSide;
  flowDetail: string;
  beta: number;
  alphaZ: number;
  er24: number;
  alphaReady: boolean;
  alphaSide?: PositionSide;
  alphaDetail: string;
}

export interface MarketSnapshot {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  price: number;
  change24hPct: number;
  volume24h: number;
  high24h: number;
  low24h: number;
  rsi14: number;
  ema9: number;
  ema21: number;
  volumeRatio: number;
  momentumScore: number;
  newsScore: number;
  compositeScore: number;
  signal: 'STRONG_BUY' | 'BUY' | 'NEUTRAL' | 'SELL' | 'STRONG_SELL';
  activeSignals: AutoStrategy[];
  marketOpen: boolean;
  sparkline: number[];
  xs?: CrossSectionalSnapshot;
  scalp: ScalpAnalysis;
  structure?: StructureChecklist;
  surge?: SurgeMetrics;
  smc: SmcAnalysis;
  updatedAt: string;
  source: string;
}

export interface NewsItem {
  id: string;
  title: string;
  source: string;
  link: string;
  publishedAt: string;
  symbols: string[];
  sentiment: 'bullish' | 'bearish' | 'neutral';
  impactScore: number;
  catalysts: string[];
  summary: string;
}

export interface RiskConfig {
  initialCapital: number; // aggregate (derived)
  capitalPerStrategy: number;
  enableXsFlowEngine: boolean;
  enableXsAlphaEngine: boolean;
  enableScalpEngine: boolean;
  enableSmcEngine: boolean;
  autoDisableLosers: boolean;
  requireUptrendRegime: boolean; // legacy compat
  riskPerTradePct: number; // e.g. 0.01 = risk 1% of strategy equity per trade
  maxPositionPct: number; // notional cap per trade, e.g. 0.25
  surgePositionPct: number; // legacy compat
  maxOpenPositions: number; // per strategy
  maxStrategiesPerSymbol?: number; // cross-strategy cap on the same symbol (default 3)
  maxCryptoPositionsPerStrategy?: number; // crypto concentration cap per strategy (default 8)
  maxSameDirectionPerStrategy?: number; // directional concentration cap per strategy (default 8)
  notificationsEnabled?: boolean;
  notifyOnEntry?: boolean;
  notifyOnExit?: boolean;
  notifyDailySummary?: boolean;
  stopLossPct: number;
  surgeStopLossPct: number;
  takeProfitPct: number;
  partialTakeProfitPct: number;
  trailingStopPct: number;
  surgeTrailingPct: number;
  dailyLossLimitPct: number;
  minCompositeScore: number;
  minSurgeScore: number;
  cooldownMinutes: number;
  scanIntervalSeconds: number;
  slippageBps: number;
  feeBps: number;
}

export interface Position {
  id: string;
  symbol: string;
  name: string;
  assetClass: AssetClass;
  side: PositionSide;
  strategy: StrategyTag;
  quantity: number;
  initialQuantity: number;
  entryPrice: number;
  entryNotional: number; // remaining entry notional (excluding entry fee)
  margin: number; // cash reserved for remaining position (entryNotional + remaining entry fee)
  costBasisPerUnit: number; // includes entry fee
  currentPrice: number;
  highestPrice: number;
  lowestPrice: number;
  bestPrice: number; // highestPrice for LONG, lowestPrice for SHORT
  stopLossPrice: number;
  initialStopPrice?: number;
  initialRiskUsd?: number;
  takeProfitPrice: number;
  partialAt: number | null;
  trailPct: number | null;
  trailDist?: number | null;
  trailActivatePrice?: number | null;
  maxHoldHours?: number | null;
  stopKind: 'initial' | 'breakeven' | 'trail';
  partialTaken: boolean;
  breakevenLocked: boolean;
  realizedSoFar: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  openedAt: string;
  lastProcessedBarTime?: number;
  thesis: string;
  catalystHeadline?: string;
}

export interface TradeExecution {
  id: string;
  symbol: string;
  assetClass: AssetClass;
  strategy: StrategyTag;
  side: PositionSide;
  action: TradeAction;
  reason:
    | 'XS_FLOW_ENTRY'
    | 'XS_ALPHA_ENTRY'
    | 'SCALP_1H_ENTRY'
    | 'SMC_ENTRY'
    | 'PARTIAL_TAKE_PROFIT'
    | 'TAKE_PROFIT'
    | 'STOP_LOSS'
    | 'BREAKEVEN_STOP'
    | 'TRAILING_STOP'
    | 'TIME_EXIT'
    | 'SIGNAL_EXIT'
    | 'MANUAL';
  quantity: number;
  price: number;
  notional: number;
  fee: number;
  realizedPnl?: number;
  realizedPnlPct?: number;
  initialRiskUsd?: number;
  rMultiple?: number;
  holdMinutes?: number;
  timestamp: string;
  thesis: string;
  brokerMode: BrokerMode;
}

export interface StrategyBook {
  strategy: AutoStrategy;
  label: string;
  enabled: boolean;
  autoPaused: boolean;
  pauseReason?: string;
  initialCapital: number;
  cash: number;
  equity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  totalPnl: number;
  totalPnlPct: number;
  trades: number; // closed round trips
  wins: number;
  losses: number;
  winRate: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  peakEquity: number;
  maxDrawdownPct: number;
  openPositions: number;
}

export interface StrategyBacktestStats {
  strategy: AutoStrategy;
  timeframe: StrategyTimeframe;
  trades: number;
  tradesPerDay: number;
  longTrades: number;
  shortTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  netPnl: number;
  netPnlPct: number;
  profitFactor: number;
  avgWinPct: number;
  avgLossPct: number;
  expectancyPct: number;
  maxDrawdownPct: number;
  returnToDd: number;
  avgHoldBars: number;
  oosTrades: number;
  oosWinRate: number;
  oosProfitFactor: number;
  oosNetPnlPct: number;
  curve: number[];
  bestSymbols: Array<{ symbol: string; pnl: number; trades: number }>;
  worstSymbols: Array<{ symbol: string; pnl: number; trades: number }>;
  maxConcurrent?: number;
  skippedSignals?: number;
}

export interface CombinedPortfolioStats {
  trades: number;
  tradesPerDay: number;
  winRate: number;
  profitFactor: number;
  netPnl: number;
  netPnlPct: number;
  maxDrawdownPct: number;
  returnToDd: number;
  avgHoldHours: number;
  oosProfitFactor: number;
  oosNetPnlPct: number;
  totalCapital: number;
}

export interface BacktestReport {
  status: 'running' | 'done' | 'error';
  range?: BacktestRange;
  ranAt: string;
  error?: string;
  periodFrom: string | null;
  periodTo: string | null;
  symbolsTested: number;
  watchlistCount?: number;
  barsTested: number;
  capitalPerStrategy: number;
  riskPerTradePct: number;
  results: Partial<Record<AutoStrategy, StrategyBacktestStats>>;
  portfolioResults?: Partial<Record<AutoStrategy, StrategyBacktestStats>>;
  combinedPortfolio?: CombinedPortfolioStats;
  notes: string[];
}

export interface AlertStatus {
  telegramConfigured: boolean;
  discordConfigured: boolean;
  lastSentAt: string | null;
  lastError: string | null;
  sentCount: number;
}

export interface AgentNodeState {
  role: AgentRole;
  label: string;
  status: AgentStatus;
  lastAction: string;
  metric: string;
  updatedAt: string;
}

export interface AgentLogEntry {
  id: string;
  timestamp: string;
  agent: AgentRole;
  level: 'info' | 'signal' | 'warn' | 'trade' | 'error';
  symbol?: string;
  message: string;
}

export interface EquityPoint {
  time: number;
  equity: number;
  cash: number;
  realizedPnl: number;
}

export interface DeskState {
  schemaVersion: number;
  running: boolean;
  brokerMode: BrokerMode;
  llmEnabled: boolean;
  llmProvider: string | null;
  circuitBreakerTripped: boolean;
  circuitBreakerReason?: string;
  cycleCount: number;
  lastCycleAt: string | null;
  cash: number;
  equity: number;
  initialCapital: number;
  totalPnl: number;
  totalPnlPct: number;
  realizedPnl: number;
  unrealizedPnl: number;
  dailyKey: string;
  dailyStartEquity: number;
  dailyPnlPct: number;
  winCount: number;
  lossCount: number;
  winRate: number;
  riskConfig: RiskConfig;
  books: Record<AutoStrategy, StrategyBook>;
  backtest: BacktestReport | null;
  agents: Record<AgentRole, AgentNodeState>;
  markets: MarketSnapshot[];
  positions: Position[];
  trades: TradeExecution[];
  news: NewsItem[];
  logs: AgentLogEntry[];
  equityCurve: EquityPoint[];
  alerts?: AlertStatus;
  lastEntryBar?: Record<string, number>;
  cooldownUntilMap?: Record<string, number>;
  lastDailySummaryDate?: string;
  marketBreadth50?: number;
  btcMacroBias?: 'BULL' | 'BEAR' | 'NEUTRAL';
}
