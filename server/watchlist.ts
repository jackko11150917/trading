import type { WatchlistItem } from '../shared/types.js';

export const WATCHLIST: WatchlistItem[] = [
  // ==================== US Mega-Cap & AI / Semiconductors (18) ====================
  { symbol: 'NVDA', name: 'NVIDIA', assetClass: 'stock', yahooSymbol: 'NVDA', keywords: ['nvidia', 'nvda', 'blackwell', 'jensen huang', 'ai chip', 'gpu'] },
  { symbol: 'AAPL', name: 'Apple', assetClass: 'stock', yahooSymbol: 'AAPL', keywords: ['apple', 'aapl', 'iphone', 'tim cook', 'apple intelligence'] },
  { symbol: 'MSFT', name: 'Microsoft', assetClass: 'stock', yahooSymbol: 'MSFT', keywords: ['microsoft', 'msft', 'azure', 'copilot', 'satya nadella'] },
  { symbol: 'GOOGL', name: 'Alphabet', assetClass: 'stock', yahooSymbol: 'GOOGL', keywords: ['alphabet', 'google', 'googl', 'gemini', 'youtube', 'waymo'] },
  { symbol: 'AMZN', name: 'Amazon', assetClass: 'stock', yahooSymbol: 'AMZN', keywords: ['amazon', 'amzn', 'aws', 'prime'] },
  { symbol: 'META', name: 'Meta Platforms', assetClass: 'stock', yahooSymbol: 'META', keywords: ['meta', 'facebook', 'instagram', 'zuckerberg', 'llama'] },
  { symbol: 'TSLA', name: 'Tesla', assetClass: 'stock', yahooSymbol: 'TSLA', keywords: ['tesla', 'tsla', 'elon musk', 'robotaxi', 'cybertruck', 'fsd'] },
  { symbol: 'AVGO', name: 'Broadcom', assetClass: 'stock', yahooSymbol: 'AVGO', keywords: ['broadcom', 'avgo', 'hock tan', 'custom ai chip'] },
  { symbol: 'TSM', name: 'TSMC', assetClass: 'stock', yahooSymbol: 'TSM', keywords: ['tsmc', 'taiwan semiconductor', 'foundry'] },
  { symbol: 'AMD', name: 'AMD', assetClass: 'stock', yahooSymbol: 'AMD', keywords: ['amd', 'lisa su', 'ryzen', 'epyc', 'instinct'] },
  { symbol: 'MU', name: 'Micron', assetClass: 'stock', yahooSymbol: 'MU', keywords: ['micron', 'hbm', 'dram', 'memory chip'] },
  { symbol: 'INTC', name: 'Intel', assetClass: 'stock', yahooSymbol: 'INTC', keywords: ['intel', 'intc', 'foundry'] },
  { symbol: 'QCOM', name: 'Qualcomm', assetClass: 'stock', yahooSymbol: 'QCOM', keywords: ['qualcomm', 'qcom', 'snapdragon'] },
  { symbol: 'ARM', name: 'Arm Holdings', assetClass: 'stock', yahooSymbol: 'ARM', keywords: ['arm holdings', 'arm chip'] },
  { symbol: 'TXN', name: 'Texas Instruments', assetClass: 'stock', yahooSymbol: 'TXN', keywords: ['texas instruments', 'txn'] },
  { symbol: 'ASML', name: 'ASML', assetClass: 'stock', yahooSymbol: 'ASML', keywords: ['asml', 'euv', 'lithography'] },
  { symbol: 'AMAT', name: 'Applied Materials', assetClass: 'stock', yahooSymbol: 'AMAT', keywords: ['applied materials', 'amat'] },
  { symbol: 'LRCX', name: 'Lam Research', assetClass: 'stock', yahooSymbol: 'LRCX', keywords: ['lam research', 'lrcx'] },

  // ==================== Cloud, Software & Cybersecurity (10) ====================
  { symbol: 'PLTR', name: 'Palantir', assetClass: 'stock', yahooSymbol: 'PLTR', keywords: ['palantir', 'pltr', 'alex karp', 'aip'] },
  { symbol: 'ORCL', name: 'Oracle', assetClass: 'stock', yahooSymbol: 'ORCL', keywords: ['oracle', 'orcl', 'larry ellison', 'oci'] },
  { symbol: 'CRM', name: 'Salesforce', assetClass: 'stock', yahooSymbol: 'CRM', keywords: ['salesforce', 'crm', 'benioff', 'agentforce'] },
  { symbol: 'NOW', name: 'ServiceNow', assetClass: 'stock', yahooSymbol: 'NOW', keywords: ['servicenow'] },
  { symbol: 'ADBE', name: 'Adobe', assetClass: 'stock', yahooSymbol: 'ADBE', keywords: ['adobe', 'adbe', 'firefly'] },
  { symbol: 'PANW', name: 'Palo Alto Networks', assetClass: 'stock', yahooSymbol: 'PANW', keywords: ['palo alto networks', 'panw'] },
  { symbol: 'CRWD', name: 'CrowdStrike', assetClass: 'stock', yahooSymbol: 'CRWD', keywords: ['crowdstrike', 'crwd', 'cybersecurity'] },
  { symbol: 'SNOW', name: 'Snowflake', assetClass: 'stock', yahooSymbol: 'SNOW', keywords: ['snowflake', 'snow'] },
  { symbol: 'DDOG', name: 'Datadog', assetClass: 'stock', yahooSymbol: 'DDOG', keywords: ['datadog', 'ddog'] },
  { symbol: 'NET', name: 'Cloudflare', assetClass: 'stock', yahooSymbol: 'NET', keywords: ['cloudflare'] },

  // ==================== Fintech, Crypto Proxies & Platforms (8) ====================
  { symbol: 'COIN', name: 'Coinbase', assetClass: 'stock', yahooSymbol: 'COIN', keywords: ['coinbase', 'coin', 'brian armstrong'] },
  { symbol: 'MSTR', name: 'Strategy (MSTR)', assetClass: 'stock', yahooSymbol: 'MSTR', keywords: ['microstrategy', 'mstr', 'michael saylor'] },
  { symbol: 'HOOD', name: 'Robinhood', assetClass: 'stock', yahooSymbol: 'HOOD', keywords: ['robinhood', 'hood', 'vlad tenev'] },
  { symbol: 'NFLX', name: 'Netflix', assetClass: 'stock', yahooSymbol: 'NFLX', keywords: ['netflix', 'nflx', 'streaming'] },
  { symbol: 'UBER', name: 'Uber', assetClass: 'stock', yahooSymbol: 'UBER', keywords: ['uber', 'ride-hailing', 'dara khosrowshahi'] },
  { symbol: 'PYPL', name: 'PayPal', assetClass: 'stock', yahooSymbol: 'PYPL', keywords: ['paypal', 'pypl', 'venmo'] },
  { symbol: 'SHOP', name: 'Shopify', assetClass: 'stock', yahooSymbol: 'SHOP', keywords: ['shopify', 'shop'] },
  { symbol: 'SPOT', name: 'Spotify', assetClass: 'stock', yahooSymbol: 'SPOT', keywords: ['spotify', 'spot'] },

  // ==================== Financials & Payments (6) ====================
  { symbol: 'JPM', name: 'JPMorgan Chase', assetClass: 'stock', yahooSymbol: 'JPM', keywords: ['jpmorgan', 'jpm', 'jamie dimon', 'big banks'] },
  { symbol: 'GS', name: 'Goldman Sachs', assetClass: 'stock', yahooSymbol: 'GS', keywords: ['goldman sachs'] },
  { symbol: 'MS', name: 'Morgan Stanley', assetClass: 'stock', yahooSymbol: 'MS', keywords: ['morgan stanley'] },
  { symbol: 'BAC', name: 'Bank of America', assetClass: 'stock', yahooSymbol: 'BAC', keywords: ['bank of america', 'bofa'] },
  { symbol: 'V', name: 'Visa', assetClass: 'stock', yahooSymbol: 'V', keywords: ['visa'] },
  { symbol: 'MA', name: 'Mastercard', assetClass: 'stock', yahooSymbol: 'MA', keywords: ['mastercard'] },

  // ==================== Healthcare & Pharma (6) ====================
  { symbol: 'LLY', name: 'Eli Lilly', assetClass: 'stock', yahooSymbol: 'LLY', keywords: ['eli lilly', 'lly', 'zepbound', 'mounjaro', 'glp-1'] },
  { symbol: 'UNH', name: 'UnitedHealth', assetClass: 'stock', yahooSymbol: 'UNH', keywords: ['unitedhealth', 'unh'] },
  { symbol: 'JNJ', name: 'Johnson & Johnson', assetClass: 'stock', yahooSymbol: 'JNJ', keywords: ['johnson & johnson', 'jnj'] },
  { symbol: 'ABBV', name: 'AbbVie', assetClass: 'stock', yahooSymbol: 'ABBV', keywords: ['abbvie', 'abbv'] },
  { symbol: 'MRK', name: 'Merck', assetClass: 'stock', yahooSymbol: 'MRK', keywords: ['merck', 'keytruda'] },
  { symbol: 'NVO', name: 'Novo Nordisk', assetClass: 'stock', yahooSymbol: 'NVO', keywords: ['novo nordisk', 'ozempic', 'wegovy'] },

  // ==================== Energy, Industrials & Defense (8) ====================
  { symbol: 'XOM', name: 'ExxonMobil', assetClass: 'stock', yahooSymbol: 'XOM', keywords: ['exxon', 'exxonmobil', 'xom', 'crude oil', 'opec'] },
  { symbol: 'CVX', name: 'Chevron', assetClass: 'stock', yahooSymbol: 'CVX', keywords: ['chevron', 'cvx'] },
  { symbol: 'CAT', name: 'Caterpillar', assetClass: 'stock', yahooSymbol: 'CAT', keywords: ['caterpillar'] },
  { symbol: 'GE', name: 'GE Aerospace', assetClass: 'stock', yahooSymbol: 'GE', keywords: ['ge aerospace', 'general electric'] },
  { symbol: 'BA', name: 'Boeing', assetClass: 'stock', yahooSymbol: 'BA', keywords: ['boeing', '737 max'] },
  { symbol: 'LMT', name: 'Lockheed Martin', assetClass: 'stock', yahooSymbol: 'LMT', keywords: ['lockheed martin', 'lmt'] },
  { symbol: 'RTX', name: 'RTX Corp', assetClass: 'stock', yahooSymbol: 'RTX', keywords: ['raytheon', 'rtx'] },
  { symbol: 'DE', name: 'Deere & Co', assetClass: 'stock', yahooSymbol: 'DE', keywords: ['john deere', 'deere'] },

  // ==================== Consumer & Retail (6) ====================
  { symbol: 'WMT', name: 'Walmart', assetClass: 'stock', yahooSymbol: 'WMT', keywords: ['walmart', 'wmt'] },
  { symbol: 'COST', name: 'Costco', assetClass: 'stock', yahooSymbol: 'COST', keywords: ['costco'] },
  { symbol: 'HD', name: 'Home Depot', assetClass: 'stock', yahooSymbol: 'HD', keywords: ['home depot'] },
  { symbol: 'DIS', name: 'Disney', assetClass: 'stock', yahooSymbol: 'DIS', keywords: ['disney', 'bob iger'] },
  { symbol: 'NKE', name: 'Nike', assetClass: 'stock', yahooSymbol: 'NKE', keywords: ['nike', 'nke'] },
  { symbol: 'SBUX', name: 'Starbucks', assetClass: 'stock', yahooSymbol: 'SBUX', keywords: ['starbucks', 'sbux'] },

  // ==================== Macro, Sector & Commodity ETFs (8) ====================
  { symbol: 'SPY', name: 'S&P 500 ETF', assetClass: 'stock', yahooSymbol: 'SPY', keywords: ['s&p 500', 'sp500', 'spy', 'wall street', 'fed', 'fomc', 'cpi', 'rate cut', 'powell'] },
  { symbol: 'QQQ', name: 'Nasdaq 100 ETF', assetClass: 'stock', yahooSymbol: 'QQQ', keywords: ['nasdaq', 'qqq', 'tech stocks', 'big tech', 'ai rally'] },
  { symbol: 'IWM', name: 'Russell 2000 ETF', assetClass: 'stock', yahooSymbol: 'IWM', keywords: ['russell 2000', 'iwm', 'small cap', 'small-cap'] },
  { symbol: 'DIA', name: 'Dow Jones ETF', assetClass: 'stock', yahooSymbol: 'DIA', keywords: ['dow jones', 'djia'] },
  { symbol: 'GLD', name: 'Gold ETF', assetClass: 'stock', yahooSymbol: 'GLD', keywords: ['gold', 'bullion', 'safe haven', 'inflation', 'treasury'] },
  { symbol: 'SLV', name: 'Silver ETF', assetClass: 'stock', yahooSymbol: 'SLV', keywords: ['silver', 'slv', 'precious metals'] },
  { symbol: 'TLT', name: '20Y Treasury ETF', assetClass: 'stock', yahooSymbol: 'TLT', keywords: ['treasury yields', 'bond market', 'tlt', '10-year yield'] },
  { symbol: 'XLE', name: 'Energy Sector ETF', assetClass: 'stock', yahooSymbol: 'XLE', keywords: ['energy stocks', 'oil prices', 'xle'] },

  // ==================== 24/7 Major Crypto (30) ====================
  { symbol: 'BTC-USD', name: 'Bitcoin', assetClass: 'crypto', yahooSymbol: 'BTC-USD', binanceSymbol: 'BTCUSDT', keywords: ['bitcoin', 'btc', 'spot bitcoin etf'] },
  { symbol: 'ETH-USD', name: 'Ethereum', assetClass: 'crypto', yahooSymbol: 'ETH-USD', binanceSymbol: 'ETHUSDT', keywords: ['ethereum', 'eth', 'vitalik', 'ether etf', 'defi'] },
  { symbol: 'SOL-USD', name: 'Solana', assetClass: 'crypto', yahooSymbol: 'SOL-USD', binanceSymbol: 'SOLUSDT', keywords: ['solana', 'sol', 'pump.fun', 'jupiter', 'solana etf'] },
  { symbol: 'BNB-USD', name: 'BNB', assetClass: 'crypto', yahooSymbol: 'BNB-USD', binanceSymbol: 'BNBUSDT', keywords: ['binance coin', 'bnb', 'bnb chain'] },
  { symbol: 'XRP-USD', name: 'XRP', assetClass: 'crypto', yahooSymbol: 'XRP-USD', binanceSymbol: 'XRPUSDT', keywords: ['ripple', 'xrp', 'rlusd'] },
  { symbol: 'DOGE-USD', name: 'Dogecoin', assetClass: 'crypto', yahooSymbol: 'DOGE-USD', binanceSymbol: 'DOGEUSDT', keywords: ['dogecoin', 'doge'] },
  { symbol: 'ADA-USD', name: 'Cardano', assetClass: 'crypto', yahooSymbol: 'ADA-USD', binanceSymbol: 'ADAUSDT', keywords: ['cardano', 'ada', 'charles hoskinson'] },
  { symbol: 'TRX-USD', name: 'TRON', assetClass: 'crypto', yahooSymbol: 'TRX-USD', binanceSymbol: 'TRXUSDT', keywords: ['tron', 'trx', 'justin sun'] },
  { symbol: 'LINK-USD', name: 'Chainlink', assetClass: 'crypto', yahooSymbol: 'LINK-USD', binanceSymbol: 'LINKUSDT', keywords: ['chainlink', 'link', 'ccip', 'rwa', 'tokenization'] },
  { symbol: 'AVAX-USD', name: 'Avalanche', assetClass: 'crypto', yahooSymbol: 'AVAX-USD', binanceSymbol: 'AVAXUSDT', keywords: ['avalanche', 'avax'] },
  { symbol: 'SUI-USD', name: 'Sui', assetClass: 'crypto', yahooSymbol: 'SUI-USD', binanceSymbol: 'SUIUSDT', keywords: ['sui network', 'sui token', 'mysten'] },
  { symbol: 'TON-USD', name: 'Toncoin', assetClass: 'crypto', yahooSymbol: 'TON-USD', binanceSymbol: 'TONUSDT', keywords: ['toncoin', 'telegram ton'] },
  { symbol: 'SHIB-USD', name: 'Shiba Inu', assetClass: 'crypto', yahooSymbol: 'SHIB-USD', binanceSymbol: 'SHIBUSDT', keywords: ['shiba inu', 'shib'] },
  { symbol: 'XLM-USD', name: 'Stellar', assetClass: 'crypto', yahooSymbol: 'XLM-USD', binanceSymbol: 'XLMUSDT', keywords: ['stellar', 'xlm'] },
  { symbol: 'BCH-USD', name: 'Bitcoin Cash', assetClass: 'crypto', yahooSymbol: 'BCH-USD', binanceSymbol: 'BCHUSDT', keywords: ['bitcoin cash', 'bch'] },
  { symbol: 'LTC-USD', name: 'Litecoin', assetClass: 'crypto', yahooSymbol: 'LTC-USD', binanceSymbol: 'LTCUSDT', keywords: ['litecoin', 'ltc'] },
  { symbol: 'DOT-USD', name: 'Polkadot', assetClass: 'crypto', yahooSymbol: 'DOT-USD', binanceSymbol: 'DOTUSDT', keywords: ['polkadot', 'dot'] },
  { symbol: 'UNI-USD', name: 'Uniswap', assetClass: 'crypto', yahooSymbol: 'UNI-USD', binanceSymbol: 'UNIUSDT', keywords: ['uniswap', 'uni'] },
  { symbol: 'NEAR-USD', name: 'NEAR Protocol', assetClass: 'crypto', yahooSymbol: 'NEAR-USD', binanceSymbol: 'NEARUSDT', keywords: ['near protocol', 'near token'] },
  { symbol: 'APT-USD', name: 'Aptos', assetClass: 'crypto', yahooSymbol: 'APT-USD', binanceSymbol: 'APTUSDT', keywords: ['aptos', 'apt'] },
  { symbol: 'ICP-USD', name: 'Internet Computer', assetClass: 'crypto', yahooSymbol: 'ICP-USD', binanceSymbol: 'ICPUSDT', keywords: ['internet computer', 'icp'] },
  { symbol: 'AAVE-USD', name: 'Aave', assetClass: 'crypto', yahooSymbol: 'AAVE-USD', binanceSymbol: 'AAVEUSDT', keywords: ['aave', 'defi lending'] },
  { symbol: 'ARB-USD', name: 'Arbitrum', assetClass: 'crypto', yahooSymbol: 'ARB-USD', binanceSymbol: 'ARBUSDT', keywords: ['arbitrum', 'arb', 'layer 2'] },
  { symbol: 'OP-USD', name: 'Optimism', assetClass: 'crypto', yahooSymbol: 'OP-USD', binanceSymbol: 'OPUSDT', keywords: ['optimism', 'op stack'] },
  { symbol: 'INJ-USD', name: 'Injective', assetClass: 'crypto', yahooSymbol: 'INJ-USD', binanceSymbol: 'INJUSDT', keywords: ['injective', 'inj'] },
  { symbol: 'RENDER-USD', name: 'Render', assetClass: 'crypto', yahooSymbol: 'RENDER-USD', binanceSymbol: 'RENDERUSDT', keywords: ['render network', 'render token'] },
  { symbol: 'FET-USD', name: 'Artificial Superintelligence', assetClass: 'crypto', yahooSymbol: 'FET-USD', binanceSymbol: 'FETUSDT', keywords: ['fetch.ai', 'fet token', 'asi alliance'] },
  { symbol: 'FIL-USD', name: 'Filecoin', assetClass: 'crypto', yahooSymbol: 'FIL-USD', binanceSymbol: 'FILUSDT', keywords: ['filecoin', 'fil'] },
  { symbol: 'ATOM-USD', name: 'Cosmos', assetClass: 'crypto', yahooSymbol: 'ATOM-USD', binanceSymbol: 'ATOMUSDT', keywords: ['cosmos', 'atom'] },
  { symbol: 'PEPE-USD', name: 'Pepe', assetClass: 'crypto', yahooSymbol: 'PEPE-USD', binanceSymbol: 'PEPEUSDT', keywords: ['pepe coin', 'pepe'] },
];

export const WATCHLIST_BY_SYMBOL = new Map<string, WatchlistItem>(
  WATCHLIST.map((item) => [item.symbol, item])
);
