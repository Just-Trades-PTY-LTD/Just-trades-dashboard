import { config } from './config.js';
import { createApp } from './app.js';
import { startMissingEntriesScheduler } from './services/missingEntriesAuto.js';

const app = createApp();
// Overnight Missing entries check (AroFlo, read-only) — the real server only.
startMissingEntriesScheduler();

app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`Just Trades Service CRM API listening on :${config.port}`);
});
