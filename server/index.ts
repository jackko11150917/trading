import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type { StrategyTimeframe } from '../shared/types.js';
import { TradingEngine } from './engine.js';
import { getCandlesForSymbol } from './marketFeed.js';

const PORT = Number(process.env.PORT || 8787);
const app = express();
app.use(cors());
app.use(express.json());

const engine = new TradingEngine();

app.get('/api/state', (_req, res) => {
  res.json(engine.getState());
});

app.get('/api/candles/:symbol', async (req, res) => {
  const symbol = decodeURIComponent(req.params.symbol);
  const rawTf = String(req.query.interval || '15m');
  const interval: StrategyTimeframe =
    rawTf === '1d' || rawTf === '4h' || rawTf === '1h' ? rawTf : '15m';
  const candles = await getCandlesForSymbol(symbol, interval);
  res.json({ symbol, interval, candles });
});

app.post('/api/engine/toggle', (_req, res) => {
  const running = engine.toggleRunning();
  res.json({ running, state: engine.getState() });
});

app.post('/api/engine/scan', async (_req, res) => {
  res.json(await engine.runCycle(true));
});

app.post('/api/engine/reset', (req, res) => {
  const capital = typeof req.body?.capitalPerStrategy === 'number' ? req.body.capitalPerStrategy : undefined;
  res.json(engine.resetAccount(capital));
});

app.post('/api/backtest', (req, res) => {
  const raw = req.body?.range;
  const range = raw === '6m' || raw === '1y' || raw === '2y' ? raw : undefined;
  void engine.runBacktestNow(range);
  res.json(engine.getState());
});

app.post('/api/risk', (req, res) => {
  res.json(engine.updateRiskConfig(req.body ?? {}));
});

app.post('/api/trade/close', async (req, res) => {
  try {
    const { positionId } = req.body as { positionId: string };
    res.json(await engine.manualClose(positionId));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Close failed' });
  }
});

// Health check for 24/7 cloud hosts (Railway / Render / Fly.io)
app.get('/health', (_req, res) => {
  const st = engine.getState();
  res.json({
    ok: true,
    running: st.running,
    cycles: st.cycleCount,
    equity: st.equity,
    openPositions: st.positions.length,
    lastCycleAt: st.lastCycleAt,
  });
});

// Serve built frontend in production (single-port 24/7 deployment)
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'STATE', payload: engine.getState() }));
});

engine.subscribe((state) => {
  const payload = JSON.stringify({ type: 'STATE', payload: state });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
});

server.listen(PORT, () => {
  console.log(`[Aegis Desk] API & WebSocket running on http://localhost:${PORT}`);
  engine.start();
});
