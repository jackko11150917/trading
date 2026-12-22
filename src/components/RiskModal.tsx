import { useState } from 'react';
import { Bell, RotateCcw, Send, Shield, Sparkles, X } from 'lucide-react';
import type { AlertStatus, AutoStrategy, RiskConfig } from '../../shared/types';
import { AUTO_STRATEGIES } from '../../shared/types';

interface Props {
  config: RiskConfig;
  alerts?: AlertStatus;
  llmEnabled?: boolean;
  llmProvider?: string | null;
  onClose: () => void;
  onSave: (patch: Partial<RiskConfig>) => Promise<void>;
  onReset: (capitalPerStrategy: number) => Promise<void>;
}

function clamp(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

export function RiskModal({
  config,
  alerts,
  llmEnabled,
  llmProvider,
  onClose,
  onSave,
  onReset,
}: Props) {
  const [enableXsFlowEngine, setXsFlow] = useState(config.enableXsFlowEngine ?? true);
  const [enableXsAlphaEngine, setXsAlpha] = useState(config.enableXsAlphaEngine ?? true);
  const [enableScalpEngine, setScalp] = useState(config.enableScalpEngine ?? true);
  const [enableSmcEngine, setSmc] = useState(config.enableSmcEngine ?? true);
  const [autoDisableLosers, setAutoDisable] = useState(config.autoDisableLosers);

  const [riskPerTradePct, setRisk] = useState(Number((config.riskPerTradePct * 100).toFixed(2)));
  const [maxPositionPct, setMaxPos] = useState(Math.round(config.maxPositionPct * 100));
  const [maxOpenPositions, setMaxOpen] = useState(config.maxOpenPositions);
  const [maxStrategiesPerSymbol, setMaxStratPerSym] = useState(config.maxStrategiesPerSymbol ?? 3);
  const [maxCryptoPositionsPerStrategy, setMaxCrypto] = useState(
    config.maxCryptoPositionsPerStrategy ?? 8
  );
  const [maxSameDirectionPerStrategy, setMaxSameDir] = useState(
    config.maxSameDirectionPerStrategy ?? 8
  );
  const [dailyLossLimitPct, setDaily] = useState(
    Number((config.dailyLossLimitPct * 100).toFixed(1))
  );

  const [notificationsEnabled, setNotifEnabled] = useState(config.notificationsEnabled ?? true);
  const [notifyOnEntry, setNotifyEntry] = useState(config.notifyOnEntry ?? true);
  const [notifyOnExit, setNotifyExit] = useState(config.notifyOnExit ?? true);
  const [notifyDailySummary, setNotifyDaily] = useState(config.notifyDailySummary ?? true);

  const [resetCapital, setResetCapital] = useState(config.capitalPerStrategy);
  const [saving, setSaving] = useState(false);
  const [testingAlert, setTestingAlert] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{
    kind: 'ok' | 'warn' | 'err';
    text: string;
  } | null>(null);

  const safeMaxOpen = Math.round(clamp(maxOpenPositions, 1, 20, config.maxOpenPositions));
  const totalOpenHint = safeMaxOpen * AUTO_STRATEGIES.length;

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        enableXsFlowEngine,
        enableXsAlphaEngine,
        enableScalpEngine,
        enableSmcEngine,
        autoDisableLosers,
        riskPerTradePct: clamp(riskPerTradePct / 100, 0.0025, 0.03, config.riskPerTradePct),
        maxPositionPct: clamp(maxPositionPct / 100, 0.05, 0.5, config.maxPositionPct),
        maxOpenPositions: Math.round(clamp(maxOpenPositions, 1, 20, config.maxOpenPositions)),
        maxStrategiesPerSymbol: Math.round(
          clamp(maxStrategiesPerSymbol, 1, 4, config.maxStrategiesPerSymbol ?? 3)
        ),
        maxCryptoPositionsPerStrategy: Math.round(
          clamp(maxCryptoPositionsPerStrategy, 1, 20, config.maxCryptoPositionsPerStrategy ?? 8)
        ),
        maxSameDirectionPerStrategy: Math.round(
          clamp(maxSameDirectionPerStrategy, 2, 20, config.maxSameDirectionPerStrategy ?? 8)
        ),
        dailyLossLimitPct: clamp(dailyLossLimitPct / 100, 0.01, 0.25, config.dailyLossLimitPct),
        notificationsEnabled,
        notifyOnEntry,
        notifyOnExit,
        notifyDailySummary,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleTestAlert = async () => {
    setTestingAlert(true);
    setTestFeedback(null);
    try {
      const res = await fetch('/api/alerts/test', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sent?: boolean;
        configured?: boolean;
        telegram?: boolean;
        discord?: boolean;
        message?: string;
        error?: string;
        alerts?: AlertStatus;
      };
      const anyConfigured = Boolean(
        data.alerts?.telegramConfigured ||
          data.alerts?.discordConfigured ||
          data.telegram ||
          data.discord ||
          alerts?.telegramConfigured ||
          alerts?.discordConfigured
      );

      if (res.ok && (data.ok === true || data.sent === true)) {
        setTestFeedback({ kind: 'ok', text: data.message || '已發送測試通知' });
      } else if (data.configured === false || !anyConfigured) {
        setTestFeedback({ kind: 'warn', text: data.error || data.message || '未設定環境變數' });
      } else {
        setTestFeedback({
          kind: 'err',
          text: data.error || data.message || `發送失敗 (HTTP ${res.status})`,
        });
      }
    } catch {
      setTestFeedback({ kind: 'err', text: '無法連線至通知服務' });
    } finally {
      setTestingAlert(false);
    }
  };

  const strategyToggle = (
    checked: boolean,
    set: (v: boolean) => void,
    label: string,
    tf: string,
    strat: AutoStrategy
  ) => (
    <label className={`toggle-pill ${checked ? 'toggle-pill-active' : ''}`}>
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} />
      <span className={`strat-dot strat-dot-${strat}`} />
      <span style={{ flex: 1 }}>{label}</span>
      <span className="tf-badge mono">{tf}</span>
    </label>
  );

  const toggle = (
    checked: boolean,
    set: (v: boolean) => void,
    label: string,
    disabled = false
  ) => (
    <label
      className={`toggle-pill ${checked && !disabled ? 'toggle-pill-active' : ''} ${
        disabled ? 'toggle-pill-disabled' : ''
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => set(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );

  const tgReady = Boolean(alerts?.telegramConfigured);
  const dcReady = Boolean(alerts?.discordConfigured);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div className="panel-title">
            <Shield size={15} className="text-cyan" />
            策略與風控設定（{AUTO_STRATEGIES.length} 引擎）
          </div>
          <button className="btn btn-sm" onClick={onClose} aria-label="關閉">
            <X size={13} />
          </button>
        </div>

        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <div className="modal-section-label">策略開關</div>
            <div className="toggle-grid toggle-strategies">
              {strategyToggle(enableXsFlowEngine, setXsFlow, 'AI 截面資金流 (L+S)', '1H', 'XS_FLOW')}
              {strategyToggle(enableXsAlphaEngine, setXsAlpha, 'Beta 中性 Alpha (L+S)', '1H', 'XS_ALPHA')}
              {strategyToggle(enableScalpEngine, setScalp, '短線狙擊 v2 (空頭)', '1H', 'SCALP_1H')}
              {strategyToggle(enableSmcEngine, setSmc, 'SMC 快打 v2 (空頭)', '4H→1H', 'SMC')}
            </div>
          </div>

          <div>
            {toggle(autoDisableLosers, setAutoDisable, '自動暫停未通過 IS+OOS 回測嘅策略')}
          </div>

          <div>
            <div className="modal-section-label">倉位與風控限制</div>
            <div className="form-grid">
              <div className="field">
                <label>每筆冒險（佔策略資金 %）</label>
                <input
                  type="number"
                  step="0.25"
                  min={0.25}
                  max={3}
                  value={riskPerTradePct}
                  onChange={(e) => setRisk(Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label>每單倉位上限 (%)</label>
                <input
                  type="number"
                  min={5}
                  max={50}
                  value={maxPositionPct}
                  onChange={(e) => setMaxPos(Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label className="field-label-row">
                  <span>每策略最多同時持倉</span>
                  <span className="field-hint mono">
                    × {AUTO_STRATEGIES.length} = {totalOpenHint} 總倉
                  </span>
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={maxOpenPositions}
                  onChange={(e) => setMaxOpen(Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label>每日虧損熔斷 (%)</label>
                <input
                  type="number"
                  step="0.5"
                  min={1}
                  max={25}
                  value={dailyLossLimitPct}
                  onChange={(e) => setDaily(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="form-grid-3" style={{ marginTop: 10 }}>
              <div className="field">
                <label>同標的跨策略上限</label>
                <input
                  type="number"
                  min={1}
                  max={4}
                  value={maxStrategiesPerSymbol}
                  onChange={(e) => setMaxStratPerSym(Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label>每策略 Crypto 上限</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={maxCryptoPositionsPerStrategy}
                  onChange={(e) => setMaxCrypto(Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label>每策略同方向上限</label>
                <input
                  type="number"
                  min={2}
                  max={20}
                  value={maxSameDirectionPerStrategy}
                  onChange={(e) => setMaxSameDir(Number(e.target.value))}
                />
              </div>
            </div>
          </div>

          {/* Real-time Alerts & AI Section */}
          <div className="modal-alert-section">
            <div className="modal-section-row">
              <div className="modal-section-label" style={{ marginBottom: 0, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Bell size={12} className="text-cyan" />
                即時通知與 AI 情報
              </div>
              <div className="conn-badges mono">
                <span className={`conn-badge ${tgReady ? 'conn-ok' : 'conn-off'}`}>
                  <span className={`conn-dot ${tgReady ? 'ok' : ''}`} />
                  Telegram {tgReady ? '已連線' : '未設定'}
                </span>
                <span className={`conn-badge ${dcReady ? 'conn-ok' : 'conn-off'}`}>
                  <span className={`conn-dot ${dcReady ? 'ok' : ''}`} />
                  Discord {dcReady ? '已連線' : '未設定'}
                </span>
                <span className={`conn-badge ${llmEnabled ? 'conn-ai' : 'conn-off'}`}>
                  <Sparkles size={10} />
                  Gemini AI {llmEnabled ? `已啟用${llmProvider ? ` (${llmProvider})` : ''}` : '免費規則模式'}
                </span>
              </div>
            </div>

            <div className="toggle-grid">
              {toggle(notificationsEnabled, setNotifEnabled, '啟用即時推播通知')}
              {toggle(notifyOnEntry, setNotifyEntry, '開倉入場通知', !notificationsEnabled)}
              {toggle(notifyOnExit, setNotifyExit, '平倉／止盈止損通知', !notificationsEnabled)}
              {toggle(notifyDailySummary, setNotifyDaily, '每日收市績效總結', !notificationsEnabled)}
            </div>

            <div className="alert-test-row">
              <button
                type="button"
                className="btn btn-sm"
                disabled={testingAlert}
                onClick={handleTestAlert}
              >
                <Send size={11} />
                {testingAlert ? '發送中…' : '發送測試通知'}
              </button>
              {testFeedback ? (
                <span
                  className={`mono alert-feedback ${
                    testFeedback.kind === 'ok'
                      ? 'text-green'
                      : testFeedback.kind === 'warn'
                        ? 'text-amber'
                        : 'text-red'
                  }`}
                >
                  {testFeedback.text}
                </span>
              ) : alerts && alerts.sentCount > 0 ? (
                <span className="mono text-muted" style={{ fontSize: 10.5 }}>
                  累計已發送 {alerts.sentCount} 則
                </span>
              ) : null}
            </div>

            <div className="env-hint-line mono">
              Vercel 環境變數：<code>TELEGRAM_BOT_TOKEN</code> · <code>TELEGRAM_CHAT_ID</code> ·{' '}
              <code>DISCORD_WEBHOOK_URL</code> · <code>GEMINI_API_KEY</code>
            </div>
          </div>

          <div className="text-muted" style={{ fontSize: 11, lineHeight: 1.55 }}>
            {AUTO_STRATEGIES.length} 個 AI 快打引擎各自 ${config.capitalPerStrategy.toLocaleString()}（預設每單冒 1.0% 風險、每策略上限 8 倉），全 24/7 專攻高流動性 Crypto（平均持倉 14–23 小時），結合跨幣截面統計、OLS 去 Beta、ATR 移動止盈與 36h 限時周轉。改完設定後撳「重新回測」即可驗證 IS＋OOS 表現。
          </div>

          <div className="modal-footer-row">
            <div className="field" style={{ flex: 1 }}>
              <label>每個策略嘅模擬本金 (USD)</label>
              <input
                type="number"
                value={resetCapital}
                onChange={(e) => setResetCapital(Number(e.target.value))}
              />
            </div>
            <button
              className="btn btn-danger"
              onClick={async () => {
                await onReset(resetCapital);
                onClose();
              }}
            >
              <RotateCcw size={13} />
              重置 {AUTO_STRATEGIES.length} 個模擬帳戶
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn" onClick={onClose}>
              取消
            </button>
            <button className="btn btn-primary" disabled={saving} onClick={handleSave}>
              {saving ? '儲存中…' : '儲存設定'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
