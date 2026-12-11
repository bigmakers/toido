// 起動スクリプト。
import process from 'node:process';
import { createApp } from './app.js';

// .env があれば読む（Node 22.13+ の組み込み機能。既存の環境変数を優先）
try {
  process.loadEnvFile?.();
} catch {
  /* .env が無ければ何もしない */
}

const env = process.env;
let app;
try {
  app = createApp({ dbPath: env.DATABASE_PATH || './data/toido.db', env });
} catch (err) {
  console.error(`[toido] 起動できません: ${err.message}`);
  process.exit(1);
}

const port = Number(env.PORT) || 3000;
const server = app.listen(port, () => {
  const mode = env.NODE_ENV === 'production' ? 'production' : 'development';
  console.log(`[toido] http://localhost:${port} で起動しました (${mode}${app.locals.ctx.devLogin ? ', DEV_LOGIN有効' : ''})`);
});

function shutdown() {
  server.close(() => {
    try { app.locals.db.close(); } catch { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
