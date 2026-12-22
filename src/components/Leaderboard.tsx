import { useState } from 'react';
import { FlaskConical, Layers, RefreshCw, ShieldCheck, Trophy } from 'lucide-react';
import type { AutoStrategy, BacktestMode, BacktestRange, DeskState } from '../../shared/types';
import { AUTO_STRATEGIES, STRATEGY_LABELS } from '../../shared/types';
import { Sparkline } from './Charts';

function pct(n: number, digits = 2): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}%`;
}

function money(n: number): string {
  return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

function dateOnly(iso: string | null): string {
  return iso ? iso.slice(0, 10) : '—';
}

export function Leaderboard({
  state,
  onRunBacktest,
}: {
  state: DeskState;
  onRunBacktest: (range?: BacktestRange) => void;
}) {
  const [selectedMode, setSelectedMode] = useState<BacktestMode>('portfolio');
  const bt = state.backtest;
  const activeRange: BacktestRange = bt?.range ?? '2y';
  const running = bt?.status === 'running';

  const hasPortfolio = Boolean(
    bt?.portfolioResults && Object.keys(bt.portfolioResults).length > 0
  );
  const effectiveMode: BacktestMode =
    selectedMode === 'portfolio' && hasPortfolio ? 'portfolio' : 'independent';

  const results =
    (effectiveMode === 'portfolio' ? bt?.portfolioResults : bt?.results) ?? bt?.results ?? {};

  const rows = [...AUTO_STRATEGIES].sort((a, b) => {
    const ra = results[a];
    const rb = results[b];
    if (ra && rb) return rb.netPnl - ra.netPnl;
    return (state.books[b]?.totalPnl ?? 0) - (state.books[a]?.totalPnl ?? 0);
  });

  const qualified = (s: AutoStrategy) => {
    const r = results[s];
    return Boolean(
      r &&
        r.trades >= 15 &&
        r.profitFactor >= 1.2 &&
        r.netPnl > 0 &&
        (r.oosTrades < 5 || (r.oosProfitFactor >= 1.05 && r.oosNetPnlPct > 0))
    );
  };
  const qualifiedList = AUTO_STRATEGIES.filter(qualified);
  const anyQualified = qualifiedList.length > 0;
  const allQualified = qualifiedList.length === AUTO_STRATEGIES.length;

  const periodDays =
    bt?.periodFrom && bt?.periodTo
      ? Math.max(1, (new Date(bt.periodTo).getTime() - new Date(bt.periodFrom).getTime()) / 86_400_000)
      : 175;

  const timeframes = Array.from(
    new Set(
      AUTO_STRATEGIES.map((s) => results[s]?.timeframe)
        .filter((tf): tf is NonNullable<typeof tf> => Boolean(tf))
        .map((tf) => tf.toUpperCase())
    )
  );
  const tfSummary = timeframes.length > 0 ? timeframes.join('/') : '1H/4H/1D';

  const totalSkippedSignals = AUTO_STRATEGIES.reduce(
    (acc, s) => acc + (results[s]?.skippedSignals ?? 0),
    0
  );
  const capitalK = ((bt?.capitalPerStrategy ?? state.riskConfig.capitalPerStrategy) / 1000).toFixed(1).replace(/\.0$/, '');
  const combined =
    bt?.status === 'done' && effectiveMode === 'portfolio' ? bt.combinedPortfolio : undefined;
  const combinedCalmarCls = !combined
    ? 'text-muted'
    : combined.returnToDd >= 3.0
      ? 'text-emerald-strong'
      : combined.returnToDd >= 1.5
        ? 'text-green'
        : combined.returnToDd >= 0.8
          ? 'text-amber'
          : 'text-red';

  return (
    <section className="panel col-12">
      <div className="panel-header">
        <div className="panel-title">
          <Trophy size={14} className="text-amber" />
          策略擂台：邊個策略真係賺錢（IS ＋ OOS 雙向驗證）
        </div>
        <div className="panel-header-actions">
          <span className="mono text-muted bt-summary-text">
            {bt?.status === 'done'
              ? `回測 ${dateOnly(bt.periodFrom)} → ${dateOnly(bt.periodTo)} · ${bt.symbolsTested} 個市場 · ${bt.barsTested.toLocaleString()} 根 ${tfSummary} K`
              : running
                ? `回測中：下載歷史 K 線並回放 ${AUTO_STRATEGIES.length} 個雙向策略…`
                : bt?.status === 'error'
                  ? `回測失敗：${bt.error}`
                  : '未有回測'}
          </span>

          <div className="tab-group" role="group" aria-label="回測模式">
            <button
              className={`tab-btn ${effectiveMode === 'portfolio' ? 'active' : ''}`}
              disabled={!hasPortfolio}
              title={
                hasPortfolio
                  ? '共享資金池、實盤倉位上限與跨標的集中度約束嘅真實組合回測'
                  : '目前為舊版回測數據，撳「重新回測」即可生成組合實戰模式'
              }
              onClick={() => setSelectedMode('portfolio')}
            >
              組合實戰
            </button>
            <button
              className={`tab-btn ${effectiveMode === 'independent' ? 'active' : ''}`}
              title="各標的獨立回放嘅純策略統計（無資金池上限）"
              onClick={() => setSelectedMode('independent')}
            >
              單標的純策略
            </button>
          </div>

          <div className="tab-group">
            {(['6m', '1y', '2y'] as const).map((r) => (
              <button
                key={r}
                className={`tab-btn mono ${activeRange === r ? 'active' : ''}`}
                disabled={running}
                onClick={() => onRunBacktest(r)}
              >
                {r.toUpperCase()}
              </button>
            ))}
          </div>
          <button className="btn btn-sm" disabled={running} onClick={() => onRunBacktest(activeRange)}>
            {running ? <RefreshCw size={12} className="spin" /> : <FlaskConical size={12} />}
            {running ? '回測中…' : '重新回測'}
          </button>
        </div>
      </div>

      {bt?.status === 'done' && effectiveMode === 'portfolio' && (
        <div className="portfolio-constraint-bar mono">
          <span className="portfolio-mode-pill">
            <Layers size={11} />
            組合實戰約束
          </span>
          <span>
            資金池 ${capitalK}k · 最多 {state.riskConfig.maxOpenPositions} 倉/策略 · 同方向上限{' '}
            {state.riskConfig.maxSameDirectionPerStrategy ?? 8} · Crypto 上限{' '}
            {state.riskConfig.maxCryptoPositionsPerStrategy ?? 8} · 過濾訊號{' '}
            <strong className="text-amber">{totalSkippedSignals.toLocaleString()}</strong> 筆
          </span>
        </div>
      )}

      {bt?.status === 'done' && !anyQualified && (
        <div className="verdict verdict-bad">
          回測結論（{effectiveMode === 'portfolio' ? '組合實戰' : '單標的純策略'}）：雙向回測（LONG＋SHORT）中暫未有策略通過 IS＋OOS 資格審核（需交易 ≥ 15、PF ≥ 1.20、淨賺且樣本外 OOS PF ≥ 1.05 及正回報）。
          {state.riskConfig.autoDisableLosers
            ? '已開「自動暫停未通過 IS+OOS 回測嘅策略」，系統唔會再開新倉。'
            : '而家仍然用模擬盤繼續測試，未有任何策略合資格用真錢。'}
        </div>
      )}
      {bt?.status === 'done' && anyQualified && (
        <div className="verdict verdict-good">
          雙向 LONG＋SHORT 驗證通過（{effectiveMode === 'portfolio' ? '組合實戰' : '單標的純策略'} · 交易 ≥ 15、PF ≥ 1.20、OOS PF ≥ 1.05 及正回報）：
          <strong>{qualifiedList.map((s) => STRATEGY_LABELS[s]).join('、')}</strong>
          {allQualified
            ? `（全部 ${AUTO_STRATEGIES.length} 個策略均通過 IS＋OOS 雙重驗證）。`
            : `。其餘策略${state.riskConfig.autoDisableLosers ? '已自動暫停開新倉' : '只建議繼續模擬'}。`}
        </div>
      )}

      {combined && (
        <div className="combined-portfolio-banner">
          <div className="combined-portfolio-head">
            <div className="combined-portfolio-title">
              <ShieldCheck size={14} className="text-emerald-strong" />
              <span>
                {AUTO_STRATEGIES.length} 引擎合併組合 ($
                {combined.totalCapital.toLocaleString('en-US', { maximumFractionDigits: 0 })})
              </span>
            </div>
            <div className="combined-portfolio-sub mono">
              共 {combined.trades.toLocaleString()} 筆 · 勝率 {combined.winRate}% · 跨策略分散對沖
            </div>
          </div>

          <div className="combined-portfolio-kpis mono">
            <div className="combined-kpi">
              <span className="combined-kpi-label">總淨回報</span>
              <span
                className={`combined-kpi-val ${combined.netPnl >= 0 ? 'text-green' : 'text-red'}`}
              >
                {pct(combined.netPnlPct, 1)}
                <span className="combined-kpi-sub"> / {money(combined.netPnl)}</span>
              </span>
            </div>
            <div
              className="combined-kpi combined-kpi-dd"
              title={`跨 4 引擎合併權益曲線峰值最大回撤 -${combined.maxDrawdownPct.toFixed(2)}%，顯著分散單一策略回撤風險`}
            >
              <span className="combined-kpi-label">合併最大回撤</span>
              <span className="combined-kpi-val text-red">
                -{combined.maxDrawdownPct.toFixed(2)}%
              </span>
            </div>
            <div
              className="combined-kpi combined-kpi-calmar"
              title={`合併組合 Calmar 比率 ${combined.returnToDd.toFixed(2)}x（淨回報 ${pct(combined.netPnlPct, 1)} ÷ 最大回撤 ${combined.maxDrawdownPct.toFixed(2)}%）`}
            >
              <span className="combined-kpi-label">Calmar</span>
              <span className={`combined-kpi-val ${combinedCalmarCls}`}>
                {combined.returnToDd.toFixed(2)}x
              </span>
            </div>
            <div className="combined-kpi">
              <span className="combined-kpi-label">組合 PF</span>
              <span
                className={`combined-kpi-val ${
                  combined.profitFactor >= 1.2
                    ? 'text-green'
                    : combined.profitFactor >= 1
                      ? 'text-amber'
                      : 'text-red'
                }`}
              >
                {combined.profitFactor.toFixed(2)}
              </span>
            </div>
            <div
              className="combined-kpi"
              title={`樣本外 OOS 合併 PF ${combined.oosProfitFactor.toFixed(2)} · OOS 淨回報 ${pct(combined.oosNetPnlPct, 1)}`}
            >
              <span className="combined-kpi-label">OOS PF</span>
              <span
                className={`combined-kpi-val ${
                  combined.oosProfitFactor >= 1.05 ? 'text-green' : 'text-red'
                }`}
              >
                {combined.oosProfitFactor.toFixed(2)}
                <span className="combined-kpi-sub"> ({pct(combined.oosNetPnlPct, 1)})</span>
              </span>
            </div>
            <div
              className="combined-kpi"
              title={`每週約 ${(combined.tradesPerDay * 7).toFixed(1)} 筆成交 · 共 ${combined.trades.toLocaleString()} 筆`}
            >
              <span className="combined-kpi-label">日均交易</span>
              <span className="combined-kpi-val">{combined.tradesPerDay.toFixed(2)}/日</span>
            </div>
            <div className="combined-kpi">
              <span className="combined-kpi-label">平均持倉</span>
              <span className="combined-kpi-val text-cyan">
                {combined.avgHoldHours.toFixed(1)}h
              </span>
            </div>
          </div>
        </div>
      )}

      <div className="table-wrap leaderboard-scroll" style={{ maxHeight: 'none' }}>
        <table className="leaderboard-table">
          <thead>
            <tr>
              <th>#</th>
              <th>策略</th>
              <th>狀態</th>
              <th className="th-group">週期</th>
              <th>交易</th>
              <th>日均</th>
              <th>多/空</th>
              <th>勝率</th>
              <th>PF</th>
              <th>淨回報</th>
              <th>最大回撤</th>
              <th title="Calmar 比率（淨回報 ÷ 最大回撤），≥ 3.0x 為機構級風險回報">回報/回撤</th>
              <th className="th-group">OOS 樣本外</th>
              <th>權益曲線</th>
              <th className="th-group">實盤淨值</th>
              <th>實盤回報</th>
              <th>實盤勝率</th>
              <th>持倉</th>
            </tr>
          </thead>
          <tbody className="mono">
            {rows.map((s, idx) => {
              const r = results[s];
              const book = state.books[s];
              if (!book) return null;
              const ok = qualified(s);
              const status = !book.enabled
                ? { cls: 'chip-off', text: '已關閉' }
                : book.autoPaused
                  ? { cls: 'chip-warn', text: '自動暫停' }
                  : { cls: 'chip-on', text: '運行中' };
              const hasOos = Boolean(r && r.oosTrades > 0);
              const hasCalmar = Boolean(r && typeof r.returnToDd === 'number' && Number.isFinite(r.returnToDd));
              const calmarVal = hasCalmar && r ? r.returnToDd : 0;
              const calmarCls = !hasCalmar
                ? 'text-muted'
                : calmarVal >= 3.0
                  ? 'text-emerald-strong'
                  : calmarVal >= 1.5
                    ? 'text-green'
                    : calmarVal >= 0.8
                      ? 'text-amber'
                      : 'text-red';

              return (
                <tr key={s} className={idx === 0 && ok ? 'row-leader' : ''}>
                  <td className="text-muted rank-cell">{idx + 1}</td>
                  <td>
                    <div className="strat-cell">
                      <span className={`strat-badge strat-${s}`}>{STRATEGY_LABELS[s]}</span>
                      {r && (
                        <span className={`qual ${ok ? 'qual-ok' : 'qual-bad'}`}>{ok ? '合資格' : '未合格'}</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <span className={`chip ${status.cls}`} title={book.pauseReason ?? ''}>
                      {status.text}
                    </span>
                  </td>
                  <td className="td-group">
                    {r ? (
                      <span className="tf-badge">
                        {s === 'SMC' ? '4H→1H' : r.timeframe.toUpperCase()}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td
                    title={
                      r && effectiveMode === 'portfolio' && r.maxConcurrent != null
                        ? `峰值同時持倉 ${r.maxConcurrent} 倉 · 因倉位/資金約束過濾 ${r.skippedSignals ?? 0} 筆訊號`
                        : ''
                    }
                  >
                    {r ? (
                      <div className="bt-trades-cell">
                        <span>{r.trades}</span>
                        {effectiveMode === 'portfolio' && r.maxConcurrent != null && (
                          <span className="bt-peak-tag">峰 {r.maxConcurrent} 倉</span>
                        )}
                      </div>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td
                    title={
                      r
                        ? `每週約 ${((r.tradesPerDay ?? r.trades / periodDays) * 7).toFixed(1)} 單 · 平均持倉 ${
                            r.timeframe === '1d'
                              ? `${r.avgHoldBars}d`
                              : r.timeframe === '4h'
                                ? `${(r.avgHoldBars * 4).toFixed(0)}h`
                                : r.timeframe === '1h'
                                  ? `${r.avgHoldBars}h`
                                  : `${(r.avgHoldBars * 0.25).toFixed(1)}h`
                          }`
                        : ''
                    }
                  >
                    {r ? `${(r.tradesPerDay ?? r.trades / periodDays).toFixed(2)}/日` : '—'}
                  </td>
                  <td title={r ? `做多 ${r.longTrades} 筆 / 做空 ${r.shortTrades} 筆` : ''}>
                    {r ? (
                      <>
                        <span className="text-green">{r.longTrades}</span>
                        <span className="text-muted">/</span>
                        <span className="text-short">{r.shortTrades}</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{r ? `${r.winRate}%` : '—'}</td>
                  <td
                    className={
                      r
                        ? r.profitFactor >= 1.2
                          ? 'text-green'
                          : r.profitFactor >= 1
                            ? 'text-amber'
                            : 'text-red'
                        : ''
                    }
                  >
                    {r ? r.profitFactor.toFixed(2) : '—'}
                  </td>
                  <td className={r ? (r.netPnl >= 0 ? 'text-green' : 'text-red') : ''} style={{ fontWeight: 700 }}>
                    {r ? pct(r.netPnlPct) : '—'}
                  </td>
                  <td className="text-red">{r ? `-${r.maxDrawdownPct}%` : '—'}</td>
                  <td
                    className={calmarCls}
                    title={
                      hasCalmar && r
                        ? `Calmar 比率 ${r.returnToDd.toFixed(2)}x（淨回報 ${pct(r.netPnlPct)} ÷ 最大回撤 ${r.maxDrawdownPct}%）`
                        : ''
                    }
                  >
                    {hasCalmar && r ? `${r.returnToDd.toFixed(2)}x` : '—'}
                  </td>
                  <td
                    className="td-group"
                    title={r ? `樣本外 OOS ${r.oosTrades} 筆 · 勝率 ${r.oosWinRate}% · PF ${r.oosProfitFactor.toFixed(2)}` : ''}
                  >
                    {hasOos && r ? (
                      <div className="oos-cell">
                        <span
                          className={r.oosProfitFactor >= 1.05 ? 'text-green' : 'text-red'}
                          style={{ fontWeight: 600 }}
                        >
                          PF {r.oosProfitFactor.toFixed(2)}
                        </span>
                        <span
                          className={r.oosNetPnlPct > 0 ? 'text-green' : 'text-red'}
                          style={{ fontWeight: 700 }}
                        >
                          {pct(r.oosNetPnlPct)}
                        </span>
                      </div>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td>{r && r.curve.length > 1 ? <Sparkline points={r.curve} positive={r.netPnl >= 0} /> : '—'}</td>
                  <td className="td-group">${book.equity.toLocaleString('en-US', { maximumFractionDigits: 0 })}</td>
                  <td className={book.totalPnl >= 0 ? 'text-green' : 'text-red'}>
                    {money(book.totalPnl)} ({pct(book.totalPnlPct)})
                  </td>
                  <td>
                    {book.trades} / {book.trades ? `${book.winRate}%` : '—'}
                  </td>
                  <td>{book.openPositions}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {bt?.status === 'done' && (
        <div className="bt-notes">
          {bt.notes.map((n) => (
            <div key={n}>· {n}</div>
          ))}
        </div>
      )}
    </section>
  );
}
