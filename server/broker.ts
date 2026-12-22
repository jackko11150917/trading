import type { AssetClass, BrokerMode, RiskConfig, TradeAction } from '../shared/types.js';
import { roundPrice } from './priceFormat.js';

export interface OrderRequest {
  symbol: string;
  assetClass: AssetClass;
  action: TradeAction;
  quantity: number;
  referencePrice: number;
}

export interface OrderFill {
  fillPrice: number;
  quantity: number;
  notional: number;
  fee: number;
  brokerMode: BrokerMode;
}

export interface BrokerAdapter {
  mode: BrokerMode;
  execute(order: OrderRequest, riskConfig: RiskConfig): Promise<OrderFill>;
}

export class PaperBroker implements BrokerAdapter {
  mode: BrokerMode = 'paper';

  async execute(order: OrderRequest, riskConfig: RiskConfig): Promise<OrderFill> {
    const slippageFactor = riskConfig.slippageBps / 10_000;
    // BUY (open long) and COVER (close short) cross the ask -> adverse upward slippage.
    // SELL (close long) and SHORT (open short) hit the bid -> adverse downward slippage.
    const isBuySide = order.action === 'BUY' || order.action === 'COVER';
    const rawFillPrice = isBuySide
      ? order.referencePrice * (1 + slippageFactor)
      : order.referencePrice * (1 - slippageFactor);

    const fillPrice = roundPrice(rawFillPrice);
    const notional = Number((fillPrice * order.quantity).toFixed(2));
    const fee = Number((notional * (riskConfig.feeBps / 10_000)).toFixed(2));

    return {
      fillPrice,
      quantity: order.quantity,
      notional,
      fee,
      brokerMode: 'paper',
    };
  }
}

/**
 * Live broker interface stubs: ready to wire up when user adds API keys
 * and explicitly enables live mode in .env.
 */
export class LiveBrokerGuard implements BrokerAdapter {
  constructor(public mode: BrokerMode) {}

  async execute(_order: OrderRequest, _riskConfig: RiskConfig): Promise<OrderFill> {
    if (this.mode === 'live_alpaca') {
      if (!process.env.ALPACA_API_KEY || !process.env.ALPACA_API_SECRET) {
        throw new Error('Alpaca live mode requires ALPACA_API_KEY and ALPACA_API_SECRET in .env');
      }
      throw new Error('Alpaca live adapter is locked by default. Review & enable live order submission before using real funds.');
    }
    if (this.mode === 'live_binance') {
      if (!process.env.BINANCE_API_KEY || !process.env.BINANCE_API_SECRET) {
        throw new Error('Binance live mode requires BINANCE_API_KEY and BINANCE_API_SECRET in .env');
      }
      throw new Error('Binance live adapter is locked by default. Review & enable live order submission before using real funds.');
    }
    throw new Error(`Unsupported broker mode: ${this.mode}`);
  }
}

export function createBroker(mode: BrokerMode): BrokerAdapter {
  if (mode === 'paper') return new PaperBroker();
  return new LiveBrokerGuard(mode);
}
