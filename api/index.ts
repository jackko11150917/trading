import { createApp } from '../server/app.js';
import { TradingEngine } from '../server/engine.js';

const engine = new TradingEngine();
const app = createApp(engine);

export default app;
