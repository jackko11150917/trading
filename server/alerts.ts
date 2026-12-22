import type { DeskState, Position, TradeExecution } from '../shared/types.js';
import { AUTO_STRATEGIES } from '../shared/types.js';
import { formatPrice } from './priceFormat.js';

export type AlertLevel = 'info' | 'trade' | 'warn' | 'error';

export interface AlertCapabilities {
  telegramConfigured: boolean;
  discordConfigured: boolean;
}

export interface AlertDispatchResult {
  ok: boolean;
  sentTo: string[];
  error?: string;
}

const DISCORD_COLORS: Record<AlertLevel, number> = {
  info: 0x38bdf8, // sky
  trade: 0x10b981, // emerald
  warn: 0xf59e0b, // amber
  error: 0xef4444, // red
};

const LEVEL_EMOJI: Record<AlertLevel, string> = {
  info: 'ℹ️',
  trade: '⚡',
  warn: '⚠️',
  error: '🚨',
};

const EXIT_REASON_LABELS: Record<TradeExecution['reason'], string> = {
  XS_FLOW_ENTRY: 'AI 截面資金流入場',
  XS_ALPHA_ENTRY: 'Beta 中性 Alpha 入場',
  SCALP_1H_ENTRY: '短線狙擊 v2 入場',
  SMC_ENTRY: 'SMC 快打 v2 入場',
  PARTIAL_TAKE_PROFIT: '分批止盈',
  TAKE_PROFIT: '目標止盈',
  STOP_LOSS: '止損離場',
  BREAKEVEN_STOP: '保本離場',
  TRAILING_STOP: '移動止盈',
  TIME_EXIT: '36h 限時平倉',
  SIGNAL_EXIT: '新聞衝擊主動離場',
  MANUAL: '手動平倉',
};

export function getAlertCapabilities(): AlertCapabilities {
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChat = process.env.TELEGRAM_CHAT_ID?.trim();
  const discordUrl = process.env.DISCORD_WEBHOOK_URL?.trim();
  return {
    telegramConfigured: Boolean(tgToken && tgChat),
    discordConfigured: Boolean(discordUrl),
  };
}

function fmtPrice(v: number): string {
  return formatPrice(v);
}

function fmtSignedUsd(v: number): string {
  const sign = v >= 0 ? '+' : '-';
  return `${sign}$${Math.abs(v).toFixed(2)}`;
}

function fmtSignedPct(v: number): string {
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function fmtHoldDuration(openedAt?: string): string | null {
  if (!openedAt) return null;
  const openedMs = new Date(openedAt).getTime();
  if (!Number.isFinite(openedMs)) return null;
  const mins = Math.max(0, Math.round((Date.now() - openedMs) / 60_000));
  if (mins < 60) return `${mins} 分鐘`;
  const hrs = mins / 60;
  return `${hrs.toFixed(1)} 小時`;
}

export async function sendAlert(
  title: string,
  body: string,
  level: AlertLevel = 'info'
): Promise<AlertDispatchResult> {
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChat = process.env.TELEGRAM_CHAT_ID?.trim();
  const discordUrl = process.env.DISCORD_WEBHOOK_URL?.trim();

  const tasks: Array<Promise<{ channel: string; ok: boolean; error?: string }>> = [];

  if (tgToken && tgChat) {
    tasks.push(
      (async () => {
        try {
          const text = `${LEVEL_EMOJI[level]} ${title}\n\n${body}`;
          const res = await fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: tgChat,
              text: text.slice(0, 4000),
              disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) {
            return { channel: 'telegram', ok: false, error: `Telegram HTTP ${res.status}` };
          }
          return { channel: 'telegram', ok: true };
        } catch (err) {
          const msg = err instanceof Error ? err.name || 'Timeout' : 'NetworkError';
          return { channel: 'telegram', ok: false, error: `Telegram ${msg}` };
        }
      })()
    );
  }

  if (discordUrl) {
    tasks.push(
      (async () => {
        try {
          const res = await fetch(discordUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              embeds: [
                {
                  title: `${LEVEL_EMOJI[level]} ${title}`.slice(0, 256),
                  description: body.slice(0, 3900),
                  color: DISCORD_COLORS[level],
                  timestamp: new Date().toISOString(),
                  footer: { text: 'Aegis Desk 24/7 量化系統' },
                },
              ],
            }),
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) {
            return { channel: 'discord', ok: false, error: `Discord HTTP ${res.status}` };
          }
          return { channel: 'discord', ok: true };
        } catch (err) {
          const msg = err instanceof Error ? err.name || 'Timeout' : 'NetworkError';
          return { channel: 'discord', ok: false, error: `Discord ${msg}` };
        }
      })()
    );
  }

  if (tasks.length === 0) {
    return { ok: false, sentTo: [], error: '未設定 Telegram 或 Discord 通知渠道' };
  }

  const results = await Promise.all(tasks);
  const sentTo = results.filter((r) => r.ok).map((r) => r.channel);
  const errors = results.filter((r) => !r.ok && r.error).map((r) => r.error!);

  return {
    ok: sentTo.length > 0,
    sentTo,
    error: errors.length > 0 ? errors.join('；') : undefined,
  };
}

export function formatEntryAlert(
  pos: Position,
  strategyLabel: string
): { title: string; body: string; level: AlertLevel } {
  const dirLabel = pos.side === 'LONG' ? '做多 LONG' : '做空 SHORT';
  const trailLine =
    pos.trailActivatePrice != null
      ? `追蹤啟動：$${fmtPrice(pos.trailActivatePrice)}（目標上限 $${fmtPrice(pos.takeProfitPrice)}）`
      : `目標價：$${fmtPrice(pos.takeProfitPrice)}`;
  const riskLine =
    pos.initialRiskUsd != null && pos.initialRiskUsd > 0
      ? `初始風險：$${pos.initialRiskUsd.toFixed(2)}（1R）`
      : null;

  const lines = [
    `策略：${strategyLabel}`,
    `方向：${dirLabel}`,
    `開倉價：$${fmtPrice(pos.entryPrice)}（倉位 $${pos.entryNotional.toFixed(0)}）`,
    `止損價：$${fmtPrice(pos.stopLossPrice)}`,
    trailLine,
    ...(riskLine ? [riskLine] : []),
    `理據：${pos.thesis}`,
  ];
  if (pos.catalystHeadline) {
    lines.push(`新聞催化：${pos.catalystHeadline}`);
  }

  return {
    title: `開倉通知｜${pos.symbol} ${dirLabel}`,
    body: lines.join('\n'),
    level: 'trade',
  };
}

export function formatExitAlert(params: {
  pos: Position;
  strategyLabel: string;
  exitPrice: number;
  reason: TradeExecution['reason'];
  pnl: number;
  pnlPct: number;
  rMultiple?: number;
  isPartial?: boolean;
}): { title: string; body: string; level: AlertLevel } {
  const { pos, strategyLabel, exitPrice, reason, pnl, pnlPct, rMultiple, isPartial } = params;
  const dirLabel = pos.side === 'LONG' ? '做多 LONG' : '做空 SHORT';
  const reasonLabel =
    reason === 'TIME_EXIT' && pos.maxHoldHours
      ? `${pos.maxHoldHours}h 限時平倉`
      : EXIT_REASON_LABELS[reason] ?? reason;
  const actionTag = isPartial ? '分批套現' : '平倉通知';
  const rText = rMultiple != null ? ` ｜ ${rMultiple >= 0 ? '+' : ''}${rMultiple.toFixed(2)}R` : '';
  const holdText = fmtHoldDuration(pos.openedAt);

  const lines = [
    `策略：${strategyLabel}`,
    `方向：${dirLabel}`,
    `成交價：$${fmtPrice(exitPrice)}（入場 $${fmtPrice(pos.entryPrice)}）`,
    `盈虧：${fmtSignedUsd(pnl)}（${fmtSignedPct(pnlPct)}${rText}）`,
    ...(holdText ? [`持倉時間：${holdText}`] : []),
    `原因：${reasonLabel}`,
  ];

  return {
    title: `${actionTag}｜${pos.symbol} ${fmtSignedUsd(pnl)}`,
    body: lines.join('\n'),
    level: pnl >= 0 ? 'trade' : 'warn',
  };
}

export function formatCircuitBreakerAlert(
  dailyPnlPct: number,
  dailyLimitPct: number,
  equity: number
): { title: string; body: string; level: AlertLevel } {
  return {
    title: '風控熔斷啟動｜暫停開新倉',
    body: [
      `今日回撤：${fmtSignedPct(dailyPnlPct)}`,
      `熔斷上限：-${dailyLimitPct.toFixed(1)}%`,
      `目前總權益：$${equity.toFixed(2)}`,
      '系統已暫停開立新倉位，現有持倉止損及移動止盈照常運作。',
    ].join('\n'),
    level: 'error',
  };
}

export function formatDailySummaryAlert(
  state: DeskState,
  dateLabel: string
): { title: string; body: string; level: AlertLevel } {
  const bookLines = AUTO_STRATEGIES.map((s) => {
    const b = state.books[s];
    const status = !b.enabled ? '關閉' : b.autoPaused ? '暫停' : '運行';
    return `• ${b.label}（${status}）：$${b.equity.toFixed(0)}（${fmtSignedPct(b.totalPnlPct)}，持倉 ${b.openPositions}）`;
  });

  const brPct = Math.round((state.marketBreadth50 ?? 0.5) * 100);
  const btcMacro = state.btcMacroBias ?? 'NEUTRAL';
  const btcLabel = btcMacro === 'BULL' ? '多頭 BULL' : btcMacro === 'BEAR' ? '空頭 BEAR' : '震盪 NEUTRAL';

  const body = [
    `結算日期：${dateLabel}`,
    `總權益：$${state.equity.toFixed(2)}（總盈虧 ${fmtSignedUsd(state.totalPnl)} / ${fmtSignedPct(state.totalPnlPct)}）`,
    `上日盈虧：${fmtSignedPct(state.dailyPnlPct)}`,
    `勝率：${state.winRate.toFixed(1)}%（${state.winCount} 勝 / ${state.lossCount} 負）`,
    `目前持倉數：${state.positions.length} 筆`,
    `市場狀態：廣度 BR50 ${brPct}% ｜ BTC 1D ${btcLabel}`,
    '',
    '各策略表現：',
    ...bookLines,
  ].join('\n');

  return {
    title: `每日交易總結｜${dateLabel}`,
    body,
    level: 'info',
  };
}

export function formatTestAlert(state: DeskState): { title: string; body: string; level: AlertLevel } {
  const activeCount = AUTO_STRATEGIES.filter(
    (s) => state.books[s].enabled && !state.books[s].autoPaused
  ).length;

  return {
    title: 'Aegis Desk 通知測試成功',
    body: [
      `運行狀態：${state.running ? '自動交易運行中' : '已暫停'}`,
      `總權益：$${state.equity.toFixed(2)}（${fmtSignedPct(state.totalPnlPct)}）`,
      `活躍策略：${activeCount}/${AUTO_STRATEGIES.length} ｜ 持倉：${state.positions.length} 筆`,
      `掃描周期：第 ${state.cycleCount} 次`,
    ].join('\n'),
    level: 'info',
  };
}
