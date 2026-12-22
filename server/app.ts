import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import type { StrategyTimeframe } from '../shared/types.js';
import { TradingEngine } from './engine.js';
import { getCandlesForSymbol } from './marketFeed.js';
import { acquireLock, isCloudStorageEnabled, releaseLock } from './storage.js';

export function createApp(engine: TradingEngine) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const isServerless = Boolean(process.env.VERCEL);

  app.get('/api/state', async (_req, res) => {
    await engine.syncFromStorage();
    const st = engine.getState();
    const lastTs = st.lastCycleAt ? new Date(st.lastCycleAt).getTime() : 0;
    const isStale = !lastTs || Date.now() - lastTs > 5 * 60 * 1000;
    // On Vercel serverless, auto-refresh via fast live scan only — never block GET /api/state with heavy backtests
    if (isServerless && (st.markets.length === 0 || (st.running && isStale))) {
      const lockToken = await acquireLock(30);
      if (lockToken) {
        try {
          await engine.syncFromStorage();
          await engine.runCycle(false);
          await engine.persistNow();
        } finally {
          await releaseLock(lockToken);
        }
      }
    }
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

  app.post('/api/engine/toggle', async (_req, res) => {
    await engine.syncFromStorage();
    const running = isServerless
      ? (() => {
          const st = engine.getState();
          st.running = !st.running;
          return st.running;
        })()
      : engine.toggleRunning();
    await engine.persistNow();
    res.json({ running, state: engine.getState() });
  });

  app.post('/api/engine/scan', async (_req, res) => {
    await engine.syncFromStorage();
    const state = await engine.runCycle(true);
    await engine.persistNow();
    res.json(state);
  });

  app.post('/api/engine/reset', async (req, res) => {
    await engine.syncFromStorage();
    const capital =
      typeof req.body?.capitalPerStrategy === 'number' ? req.body.capitalPerStrategy : undefined;
    const state = engine.resetAccount(capital);
    await engine.persistNow();
    res.json(state);
  });

  app.post('/api/backtest', async (req, res) => {
    await engine.syncFromStorage();
    const raw = req.body?.range;
    const range = raw === '6m' || raw === '1y' || raw === '2y' ? raw : undefined;
    if (isServerless) {
      const state = await engine.runBacktestNow(range);
      await engine.persistNow();
      res.json(state);
      return;
    }
    void engine.runBacktestNow(range);
    res.json(engine.getState());
  });

  app.post('/api/risk', async (req, res) => {
    await engine.syncFromStorage();
    const state = engine.updateRiskConfig(req.body ?? {});
    await engine.persistNow();
    res.json(state);
  });

  app.post('/api/alerts/test', async (_req, res) => {
    try {
      await engine.syncFromStorage();
      const result = await engine.sendTestAlert();
      await engine.persistNow();
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        message: err instanceof Error ? err.message : 'Test alert failed',
        alerts: engine.getState().alerts,
      });
    }
  });

  app.post('/api/trade/close', async (req, res) => {
    try {
      await engine.syncFromStorage();
      const { positionId } = req.body as { positionId: string };
      const state = await engine.manualClose(positionId);
      await engine.persistNow();
      res.json(state);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Close failed' });
    }
  });

  // 24/7 Cron endpoint (called by Vercel Cron or GitHub Actions every 10 min)
  const handleCron = async (req: express.Request, res: express.Response) => {
    const secret = process.env.CRON_SECRET?.trim();
    if (secret) {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${secret}`) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
    }
    try {
      const st = await engine.runCronTick();
      res.json({
        ok: true,
        cycles: st.cycleCount,
        equity: st.equity,
        openPositions: st.positions.length,
        cloudStorage: isCloudStorageEnabled(),
        lastCycleAt: st.lastCycleAt,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Tick failed' });
    }
  };

  app.get('/api/cron/tick', handleCron);
  app.post('/api/cron/tick', handleCron);

  app.get('/health', async (_req, res) => {
    await engine.syncFromStorage();
    const st = engine.getState();
    res.json({
      ok: true,
      running: st.running,
      cycles: st.cycleCount,
      equity: st.equity,
      openPositions: st.positions.length,
      cloudStorage: isCloudStorageEnabled(),
      lastCycleAt: st.lastCycleAt,
    });
  });

  // Serve built frontend in non-Vercel production (Docker / Railway / Render / Local npm start)
  if (!isServerless) {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return app;
}
