import { createApp } from './app';
import { config } from './config';
import { pool } from './db';
import { migrate } from './migrate';
import { restoreClock } from './services/adminService';
import { seedIfEmpty } from './seed';

async function waitForDb(tries = 30): Promise<void> {
  for (let i = 1; i <= tries; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (e) {
      if (i === tries) throw e;
      console.log(`Waiting for the database (${i}/${tries})...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function main() {
  await waitForDb();
  const applied = await migrate();
  if (applied.length) console.log(`Migrations applied: ${applied.join(', ')}`);
  if (config.seedOnStart) await seedIfEmpty();
  await restoreClock();
  const app = createApp();
  app.listen(config.port, () => console.log(`RFI server listening on http://localhost:${config.port}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
