import http from 'node:http';
import { createApp } from './app';

export * from './app';
export * from './config';
export * from './db';
export * from './l402';

export function startServer(port?: number) {
  const built = createApp();
  const server = http.createServer(built.app);
  const wsHub = built.attachWs(server);

  const listenPort = port ?? built.config.port;
  server.listen(listenPort, built.config.host, () => {
    built.watcher.start();
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
    console.log(`[bex-server] Listening on http://${built.config.host}:${actualPort}`);
    console.log(`[bex-server] SWAP_MODE=${built.coordinator.getMode()} L402_BACKEND=${built.config.l402Backend}`);
    console.log(`[bex-server] Public endpoints: GET /api/health, GET /api/mainnet-status (all other /api/* behind L402)`);
  });

  const shutdown = () => {
    built.watcher.stop();
    wsHub.close();
    server.close(() => {
      built.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { server, built, wsHub };
}

if (require.main === module) {
  startServer();
}
