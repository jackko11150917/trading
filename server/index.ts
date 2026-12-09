import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { createApp } from './app.js';
import { TradingEngine } from './engine.js';

const PORT = Number(process.env.PORT || 8787);
const engine = new TradingEngine();
const app = createApp(engine);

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
