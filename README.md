# Aegis Desk — Multi-Agent Automated Trading Terminal

Autonomous 4-strategy bidirectional (`LONG` + `SHORT`) paper-trading & backtesting terminal across 18 liquid US stocks/ETFs and 24/7 crypto markets.

## Strategies (4H / 1D + ATR Chandelier Trailing)
1. **1-2-3 Structure (`4H`)**: EMA20/50/100 trend stack + 2 ATR impulse + orderly Higher-Low/Lower-High pullback + volume channel breakout.
2. **Surge Breakout (`1D`)**: Volatility Squeeze (`meanTR(14) < meanTR(60)`) + 25D Donchian breakout + ATR Chandelier trailing.
3. **Momentum + News (`1D`)**: MACD (`EMA12/26`) zero-cross regime shift + live RSS/LLM news catalyst boost & shock veto.
4. **SMC Smart Money (`4H`)**: Institutional 14-bar liquidity sweep & same-bar reclaim with volume absorption.

## Local Development
```bash
npm install
npm run dev
```
Open `http://localhost:5173`.

## Production / 24-7 Single-Port Run
```bash
npm run build
npm start
```
Serves both the autonomous engine (`/api/*`, `/ws`, `/health`) and the built Web UI on `http://localhost:8787` (or `process.env.PORT`).

## 24/7 Cloud Hosting (Recommended)
- **Railway** or **Render** (uses included `Dockerfile` or `render.yaml`): connect this GitHub repo, mount a persistent volume at `/app/data` so paper positions & ledger survive restarts, and leave it running 24/7.
- Optional `.env` keys: `GEMINI_API_KEY` or `OPENAI_API_KEY` to enable LLM news scoring.

> Paper trading by default (`$10,000` per strategy). Past backtest performance does not guarantee future live results.
