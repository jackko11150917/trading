import { useState } from 'react';
import { RotateCcw, Shield, X } from 'lucide-react';
import type { AutoStrategy, RiskConfig } from '../../shared/types';
import { AUTO_STRATEGIES } from '../../shared/types';

interface Props {
  config: RiskConfig;
  onClose: () => void;
  onSave: (patch: Partial<RiskConfig>) => Promise<void>;
  onReset: (capitalPerStrategy: number) => Promise<void>;
}

export function RiskModal({ config, onClose, onSave, onReset }: Props) {
  const [enableScalpEngine, setScalp] = useState(config.enableScalpEngine ?? true);
  const [enableSmcEngine, setSmc] = useState(config.enableSmcEngine);
  const [enableStructureEngine, setStructure] = useState(config.enableStructureEngine);
  const [enableSurgeEngine, setSurge] = useState(config.enableSurgeEngine);
  const [enableMomentumEngine, setMomentum] = useState(config.enableMomentumEngine);
  const [autoDisableLosers, setAutoDisable] = useState(config.autoDisableLosers);
  const [requireUptrendRegime, setRegime] = useState(config.requireUptrendRegime);
  const [riskPerTradePct, setRisk] = useState(Number((config.riskPerTradePct * 100).toFixed(2)));
  const [maxPositionPct, setMaxPos] = useState(Math.round(config.maxPositionPct * 100));
  const [maxOpenPositions, setMaxOpen] = useState(config.maxOpenPositions);
  const [partialTakeProfitPct, setPartial] = useState(Number((config.partialTakeProfitPct * 100).toFixed(1)));
  const [surgeStopLossPct, setSurgeSl] = useState(Number((config.surgeStopLossPct * 100).toFixed(1)));
  const [stopLossPct, setSl] = useState(Number((config.stopLossPct * 100).toFixed(1)));
  const [dailyLossLimitPct, setDaily] = useState(Number((config.dailyLossLimitPct * 100).toFixed(1)));
  const [minSurgeScore, setMinSurge] = useState(config.minSurgeScore);
  const [scanIntervalSeconds, setScan] = useState(config.scanIntervalSeconds);
  const [resetCapital, setResetCapital] = useState(config.capitalPerStrategy);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        enableScalpEngine,
        enableSmcEngine,
        enableStructureEngine,
        enableSurgeEngine,
        enableMomentumEngine,
        autoDisableLosers,
        requireUptrendRegime,
        riskPerTradePct: Math.max(0.0025, Math.min(0.03, riskPerTradePct / 100)),
        maxPositionPct: Math.max(0.05, Math.min(0.5, maxPositionPct / 100)),
        maxOpenPositions: Math.max(1, Math.min(12, maxOpenPositions)),
        partialTakeProfitPct: Math.max(0.008, Math.min(0.15, partialTakeProfitPct / 100)),
        surgeStopLossPct: Math.max(0.008, Math.min(0.1, surgeStopLossPct / 100)),
        stopLossPct: Math.max(0.01, Math.min(0.2, stopLossPct / 100)),
        dailyLossLimitPct: Math.max(0.01, Math.min(0.25, dailyLossLimitPct / 100)),
        minSurgeScore: Math.max(40, Math.min(90, minSurgeScore)),
        scanIntervalSeconds: Math.max(10, Math.min(300, scanIntervalSeconds)),
      });
      onClose();
    } finally {
      setSaving(false);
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

  const toggle = (checked: boolean, set: (v: boolean) => void, label: string) => (
    <label className={`toggle-pill ${checked ? 'toggle-pill-active' : ''}`}>
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} />
      <span>{label}</span>
    </label>
  );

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
              {strategyToggle(enableScalpEngine, setScalp, '短線狙擊 (1H)', '1H', 'SCALP_1H')}
              {strategyToggle(enableSmcEngine, setSmc, 'SMC 聰明錢', '4H', 'SMC')}
              {strategyToggle(enableStructureEngine, setStructure, '1-2-3 結構', '4H', 'STRUCTURE_123')}
              {strategyToggle(enableSurgeEngine, setSurge, '爆升快炒', '1D', 'SURGE_SCALP')}
              {strategyToggle(enableMomentumEngine, setMomentum, '動能＋新聞', '1D', 'NEWS_CATALYST')}
            </div>
          </div>

          <div className="toggle-grid">
            {toggle(requireUptrendRegime, setRegime, '日線趨勢過濾（順勢多空，震盪觀望）')}
            {toggle(autoDisableLosers, setAutoDisable, '自動暫停未通過 IS+OOS 回測嘅策略')}
          </div>

          <div className="form-grid">
            <div className="field">
              <label>每筆冒險（佔策略資金 %）</label>
              <input type="number" step="0.25" value={riskPerTradePct} onChange={(e) => setRisk(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>每單倉位上限 (%)</label>
              <input type="number" value={maxPositionPct} onChange={(e) => setMaxPos(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>每個策略最多同時持倉</label>
              <input type="number" value={maxOpenPositions} onChange={(e) => setMaxOpen(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>爆升／動能：先套現 50% 門檻 (%)</label>
              <input type="number" step="0.2" value={partialTakeProfitPct} onChange={(e) => setPartial(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>爆升快炒止損 (%)</label>
              <input type="number" step="0.2" value={surgeStopLossPct} onChange={(e) => setSurgeSl(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>動能策略止損 (%)</label>
              <input type="number" step="0.5" value={stopLossPct} onChange={(e) => setSl(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>每日虧損熔斷 (%)</label>
              <input type="number" step="0.5" value={dailyLossLimitPct} onChange={(e) => setDaily(Number(e.target.value))} />
            </div>
            <div className="field">
              <label>爆升門檻 / 掃描秒數</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input type="number" style={{ width: '50%' }} value={minSurgeScore} onChange={(e) => setMinSurge(Number(e.target.value))} />
                <input type="number" style={{ width: '50%' }} value={scanIntervalSeconds} onChange={(e) => setScan(Number(e.target.value))} />
              </div>
            </div>
          </div>
          <div className="text-muted" style={{ fontSize: 11, lineHeight: 1.55 }}>
            {AUTO_STRATEGIES.length} 個策略各自 $10,000（預設每單冒 0.5% 風險、每策略上限 8 倉），於 1H／4H／1D 週期雙向運行（順勢做多／做空），採用結構或 ATR 動態止損並設移動止盈追蹤。改完設定之後撳「重新回測」，就會用新參數重新驗證 IS＋OOS 表現。
          </div>

          <div className="modal-footer-row">
            <div className="field" style={{ flex: 1 }}>
              <label>每個策略嘅模擬本金 (USD)</label>
              <input type="number" value={resetCapital} onChange={(e) => setResetCapital(Number(e.target.value))} />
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
