import { createServer } from 'node:http';
import { createApp, config } from './app';
import { getStore } from './db/store';
import { closePool, dbMode } from './db/pool';
import { attachRealtime } from './realtime';

const store = getStore();
const app = createApp(store);

// Socket.IO shares this HTTP server with the REST API (Assessment 07).
const server = createServer(app);
const io = attachRealtime(server, store);

server.listen(config.port, () => {
  console.log(JSON.stringify({ level: 'info', message: `WorkSphere API listening on ${config.port}`, db: dbMode(), env: config.nodeEnv }));
});

async function shutdown(signal: string): Promise<void> {
  console.log(JSON.stringify({ level: 'info', message: `Received ${signal}, shutting down gracefully` }));
  // Close the socket server first so no new realtime connections arrive,
  // then the HTTP server, then the stores.
  io.close();
  server.close(async () => {
    await store.close().catch(() => undefined);
    await closePool().catch(() => undefined);
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
