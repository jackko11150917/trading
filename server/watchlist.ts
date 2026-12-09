import type { WatchlistItem } from '../shared/types.js';

export const WATCHLIST: WatchlistItem[] = [
  // US Stocks & ETFs
  {
    symbol: 'NVDA',
    name: 'NVIDIA',
    assetClass: 'stock',
    yahooSymbol: 'NVDA',
    keywords: ['nvidia', 'nvda', 'blackwell', 'jensen huang', 'ai chip', 'gpu'],
  },
  {
    symbol: 'AAPL',
    name: 'Apple',
    assetClass: 'stock',
    yahooSymbol: 'AAPL',
    keywords: ['apple', 'aapl', 'iphone', 'tim cook', 'apple intelligence'],
  },
  {
    symbol: 'MSFT',
    name: 'Microsoft',
    assetClass: 'stock',
    yahooSymbol: 'MSFT',
    keywords: ['microsoft', 'msft', 'azure', 'copilot', 'satya nadella'],
  },
  {
    symbol: 'TSLA',
    name: 'Tesla',
    assetClass: 'stock',
    yahooSymbol: 'TSLA',
    keywords: ['tesla', 'tsla', 'elon musk', 'robotaxi', 'cybertruck', 'fsd'],
  },
  {
    symbol: 'META',
    name: 'Meta Platforms',
    assetClass: 'stock',
    yahooSymbol: 'META',
    keywords: ['meta', 'facebook', 'instagram', 'zuckerberg', 'llama'],
  },
  {
    symbol: 'AMZN',
    name: 'Amazon',
    assetClass: 'stock',
    yahooSymbol: 'AMZN',
    keywords: ['amazon', 'amzn', 'aws', 'prime'],
  },
  {
    symbol: 'AMD',
    name: 'AMD',
    assetClass: 'stock',
    yahooSymbol: 'AMD',
    keywords: ['amd', 'lisa su', 'ryzen', 'epyc', 'instinct'],
  },
  {
    symbol: 'PLTR',
    name: 'Palantir',
    assetClass: 'stock',
    yahooSymbol: 'PLTR',
    keywords: ['palantir', 'pltr', 'alex karp', 'aip'],
  },
  {
    symbol: 'COIN',
    name: 'Coinbase',
    assetClass: 'stock',
    yahooSymbol: 'COIN',
    keywords: ['coinbase', 'coin', 'brian armstrong'],
  },
  {
    symbol: 'SPY',
    name: 'S&P 500 ETF',
    assetClass: 'stock',
    yahooSymbol: 'SPY',
    keywords: ['s&p 500', 'sp500', 'spy', 'wall street', 'fed', 'fomc', 'cpi', 'rate cut', 'powell'],
  },
  {
    symbol: 'QQQ',
    name: 'Nasdaq 100 ETF',
    assetClass: 'stock',
    yahooSymbol: 'QQQ',
    keywords: ['nasdaq', 'qqq', 'tech stocks', 'big tech', 'ai rally'],
  },
  {
    symbol: 'GLD',
    name: 'Gold ETF',
    assetClass: 'stock',
    yahooSymbol: 'GLD',
    keywords: ['gold', 'bullion', 'safe haven', 'inflation', 'treasury'],
  },
  // 24/7 Major Crypto
  {
    symbol: 'BTC-USD',
    name: 'Bitcoin',
    assetClass: 'crypto',
    yahooSymbol: 'BTC-USD',
    binanceSymbol: 'BTCUSDT',
    keywords: ['bitcoin', 'btc', 'spot bitcoin etf', 'microstrategy', 'strategy'],
  },
  {
    symbol: 'ETH-USD',
    name: 'Ethereum',
    assetClass: 'crypto',
    yahooSymbol: 'ETH-USD',
    binanceSymbol: 'ETHUSDT',
    keywords: ['ethereum', 'eth', 'vitalik', 'ether etf', 'defi'],
  },
  {
    symbol: 'SOL-USD',
    name: 'Solana',
    assetClass: 'crypto',
    yahooSymbol: 'SOL-USD',
    binanceSymbol: 'SOLUSDT',
    keywords: ['solana', 'sol', 'pump.fun', 'jupiter', 'solana etf'],
  },
  {
    symbol: 'LINK-USD',
    name: 'Chainlink',
    assetClass: 'crypto',
    yahooSymbol: 'LINK-USD',
    binanceSymbol: 'LINKUSDT',
    keywords: ['chainlink', 'link', 'ccip', 'rwa', 'tokenization'],
  },
  {
    symbol: 'AVAX-USD',
    name: 'Avalanche',
    assetClass: 'crypto',
    yahooSymbol: 'AVAX-USD',
    binanceSymbol: 'AVAXUSDT',
    keywords: ['avalanche', 'avax'],
  },
  {
    symbol: 'SUI-USD',
    name: 'Sui',
    assetClass: 'crypto',
    yahooSymbol: 'SUI-USD',
    binanceSymbol: 'SUIUSDT',
    keywords: ['sui network', 'sui token', 'mysten'],
  },
];

export const WATCHLIST_BY_SYMBOL = new Map<string, WatchlistItem>(
  WATCHLIST.map((item) => [item.symbol, item])
);
