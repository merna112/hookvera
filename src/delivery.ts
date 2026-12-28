import { randomUUID } from 'node:crypto';
import type { Store } from './store.js';
import type { Delivery } from './types.js';
import { signPayload } from './signing.js';
import { backoffDelayMs } from './backoff.js';
import { assertSafeEndpointUrl } from './ssrf.js';

export interface DeliveryOptions {
  maxAttempts?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

const MAX_RESPONSE_BYTES = 4096;

/**
 * Attempt one delivery. Records a DeliveryAttempt, updates status:
 * 2xx -> success; otherwise failed with nextAttemptAt from backoff,
 * or dead once maxAttempts is exhausted (dead-letter).
 */
export async function processDelivery(
  store: Store,
  delivery: Delivery,
  options: DeliveryOptions = {},
): Promise<Delivery> {
  const maxAttempts = options.maxAttempts ?? 5;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? (() => new Date());

  const event = store.events.get(delivery.eventId);
  const endpoint = store.endpoints.get(delivery.endpointId);
  if (!event || !endpoint) {
    delivery.status = 'dead';
    delivery.nextAttemptAt = null;
    return delivery;
  }

  const rawBody = JSON.stringify({
    id: event.id,
    type: event.type,
    createdAt: event.createdAt.toISOString(),
    data: event.payload,
  });
  const timestamp = Math.floor(now().getTime() / 1000);
  const started = Date.now();
  delivery.attemptCount += 1;

  let statusCode: number | null = null;
  let responseBody: string | null = null;
  let error: string | null = null;

  try {
    assertSafeEndpointUrl(endpoint.url);
    const res = await fetchFn(endpoint.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'hookvera-signature': signPayload(endpoint.secret, rawBody, timestamp),
        'hookvera-event-id': event.id,
        'hookvera-event-type': event.type,
        'hookvera-delivery-id': delivery.id,
      },
      body: rawBody,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    statusCode = res.status;
    const text = await res.text().catch(() => '');
    responseBody = text.slice(0, MAX_RESPONSE_BYTES) || null;
    if (statusCode < 200 || statusCode >= 300) {
      error = `Endpoint responded with ${statusCode}`;
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  store.attempts.push({
    id: randomUUID(),
    deliveryId: delivery.id,
    attempt: delivery.attemptCount,
    statusCode,
    responseBody,
    error,
    durationMs: Date.now() - started,
    createdAt: now(),
  });

  if (error === null) {
    delivery.status = 'success';
    delivery.nextAttemptAt = null;
  } else if (delivery.attemptCount >= maxAttempts) {
    delivery.status = 'dead';
    delivery.nextAttemptAt = null;
  } else {
    delivery.status = 'failed';
    delivery.nextAttemptAt = new Date(
      now().getTime() + backoffDelayMs(delivery.attemptCount),
    );
  }
  delivery.updatedAt = now();
  return delivery;
}

/** Process every due delivery once. The worker loop calls this on an interval. */
export async function processDueDeliveries(
  store: Store,
  options: DeliveryOptions = {},
): Promise<number> {
  const due = store.dueDeliveries(options.now?.() ?? new Date());
  for (const delivery of due) {
    await processDelivery(store, delivery, options);
  }
  return due.length;
}

/** Manual resend: reset a failed/dead delivery back to pending, due now. */
export function resendDelivery(store: Store, deliveryId: string): Delivery {
  const delivery = store.deliveries.get(deliveryId);
  if (!delivery) throw new Error('Delivery not found');
  if (delivery.status === 'success') {
    throw new Error('Delivery already succeeded');
  }
  delivery.status = 'pending';
  delivery.attemptCount = 0;
  delivery.nextAttemptAt = new Date();
  delivery.updatedAt = new Date();
  return delivery;
}
