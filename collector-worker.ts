import 'dotenv/config';
import { startBackgroundCollector, stopBackgroundCollector } from './server/collector.ts';
import { db, initializeDatabase } from './server/db.ts';
import { ensureSubDatabasesPopulated } from './server/etl.ts';

function startWorker(): void {
  initializeDatabase();
  ensureSubDatabasesPopulated();
  startBackgroundCollector();

  console.log(
    `HC Promet Collector/ETL worker started (PID ${process.pid}, 5-minute continuous cycle).`
  );

  const shutdown = (signal: string) => {
    console.log(`HC Promet Collector/ETL worker received ${signal}, shutting down...`);
    stopBackgroundCollector();
    try {
      db.close();
    } catch {
      // ignore close error
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startWorker();
