import { Store } from './store.js';
import { processDueDeliveries } from './delivery.js';

// Standalone worker entrypoint. With the in-memory store it only makes sense
// alongside a shared store; the BullMQ/Redis queue (ISSUES.md) is the
// production path for running API and worker as separate processes.
const store = new Store();
setInterval(() => {
  processDueDeliveries(store).catch((err) => console.error('worker', err));
}, 5_000);
console.log('Hookvera worker started');
