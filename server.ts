import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { ensureSeededAdminFromEnv } from './server/auth.ts';
import { startBackgroundCollector, stopBackgroundCollector } from './server/collector.ts';
import { initializeDatabase } from './server/db.ts';
import { ensureSubDatabasesPopulated } from './server/etl.ts';
import { createApiRouter } from './server/routes.ts';

async function startServer(): Promise<void> {
  initializeDatabase();
  ensureSeededAdminFromEnv();
  ensureSubDatabasesPopulated();

  const externalWorkerManaged = process.env.EXTERNAL_WORKER === 'true';

  if (!externalWorkerManaged) {
    startBackgroundCollector();
  }

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '25mb' }));
  app.use(express.text({ type: ['application/xml', 'text/xml', 'application/datex2+xml'], limit: '25mb' }));

  app.use('/api', createApiRouter());

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(
      `HC Promet visualization server listening on port ${port} (worker mode: ${
        externalWorkerManaged ? 'external' : 'in-process-5m'
      })`
    );
  });

  const shutdown = () => {
    if (!externalWorkerManaged) {
      stopBackgroundCollector();
    }
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startServer();
