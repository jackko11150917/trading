/**
 * Dynamic precision price rounding & formatting that preserves full significant digits
 * for micro-priced tokens like PEPE-USD ($0.00000412) and SHIB-USD ($0.00000725).
 */
export function priceDecimals(price: number): number {
  const abs = Math.abs(price);
  if (!Number.isFinite(abs) || abs === 0) return 2;
  if (abs >= 100) return 2;
  if (abs >= 1) return 4;
  if (abs >= 0.01) return 6;
  if (abs >= 0.0001) return 8;
  return 10;
}

export function roundPrice(price: number): number {
  if (!Number.isFinite(price)) return 0;
  return Number(price.toFixed(priceDecimals(price)));
}

export function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return '0';
  return price.toFixed(priceDecimals(price));
}

export function quantityDecimals(price: number, assetClass: 'stock' | 'crypto'): number {
  if (assetClass === 'stock') return 4;
  if (price < 0.001) return 0;
  if (price < 0.1) return 2;
  if (price < 10) return 4;
  return 6;
}
