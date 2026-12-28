import { createApp } from './app.js';
import { processDueDeliveries } from './delivery.js';

const port = Number(process.env.PORT ?? 3000);
const { app, store } = createApp();

// Poll for due retries. In production this moves to BullMQ/Redis (see ISSUES.md).
setInterval(() => {
  processDueDeliveries(store).catch((err) => console.error('delivery loop', err));
}, 15_000).unref();

app.listen(port, () => console.log(`Hookvera listening on :${port}`));
