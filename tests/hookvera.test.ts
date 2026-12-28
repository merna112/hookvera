import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { signPayload, verifySignature } from '../src/signing.js';
import { backoffDelayMs, BASE_DELAYS_SECONDS } from '../src/backoff.js';
import { assertSafeEndpointUrl } from '../src/ssrf.js';
import { processDelivery, resendDelivery } from '../src/delivery.js';
import { Store } from '../src/store.js';

const ADMIN = 'test-admin-key';

function fakeFetch(status: number, capture?: (url: string, init: RequestInit) => void) {
  return (async (url: string, init: RequestInit) => {
    capture?.(url, init);
    return new Response('ok', { status });
  }) as typeof fetch;
}

async function setup(fetchFn: typeof fetch) {
  const { app, store } = createApp({ adminKey: ADMIN, delivery: { fetchFn } });
  const appRes = await request(app)
    .post('/applications')
    .set('x-api-key', ADMIN)
    .send({ name: 'Shop' })
    .expect(201);
  const epRes = await request(app)
    .post(`/applications/${appRes.body.id}/endpoints`)
    .set('x-api-key', ADMIN)
    .send({ url: 'https://example.com/hooks', eventTypes: ['order.created'] })
    .expect(201);
  return { app, store, application: appRes.body, endpoint: epRes.body };
}

describe('signing', () => {
  it('signs and verifies, rejects tampering and stale timestamps', () => {
    const body = '{"id":"1"}';
    const header = signPayload('whsec_test', body, 1_700_000_000);
    expect(verifySignature('whsec_test', body, header, 300, 1_700_000_100)).toBe(true);
    expect(verifySignature('whsec_test', '{"id":"2"}', header, 300, 1_700_000_100)).toBe(false);
    expect(verifySignature('whsec_test', body, header, 300, 1_700_001_000)).toBe(false);
    expect(verifySignature('wrong', body, header, 300, 1_700_000_100)).toBe(false);
  });
});

describe('backoff', () => {
  it('grows per attempt with jitter inside [base/2, base]', () => {
    BASE_DELAYS_SECONDS.forEach((base, i) => {
      const low = backoffDelayMs(i + 1, () => 0);
      const high = backoffDelayMs(i + 1, () => 1);
      expect(low).toBe(base * 500);
      expect(high).toBe(base * 1000);
    });
    expect(backoffDelayMs(99, () => 1)).toBe(21600 * 1000);
  });
});

describe('ssrf guard', () => {
  it('blocks private, loopback, metadata and non-http URLs', () => {
    for (const url of [
      'http://localhost:3000/hook',
      'http://127.0.0.1/hook',
      'http://10.0.0.5/hook',
      'http://192.168.1.10/hook',
      'http://172.16.0.1/hook',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/hook',
      'ftp://example.com/hook',
      'https://service.internal/hook',
    ]) {
      expect(() => assertSafeEndpointUrl(url), url).toThrow();
    }
    expect(assertSafeEndpointUrl('https://example.com/hook').hostname).toBe('example.com');
  });
});

describe('api + delivery flow', () => {
  it('requires admin key for management routes', async () => {
    const { app } = createApp({ adminKey: ADMIN });
    await request(app).post('/applications').send({ name: 'X' }).expect(401);
    await request(app).get('/health').expect(200);
  });

  it('rejects SSRF endpoint URLs at creation', async () => {
    const { app, application } = await setup(fakeFetch(200));
    await request(app)
      .post(`/applications/${application.id}/endpoints`)
      .set('x-api-key', ADMIN)
      .send({ url: 'http://169.254.169.254/hook', eventTypes: ['*'] })
      .expect(422);
  });

  it('delivers a signed event to subscribed endpoints only', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const { app, application, endpoint } = await setup(
      fakeFetch(200, (url, init) => (seen = { url, init })),
    );
    const res = await request(app)
      .post(`/applications/${application.id}/events`)
      .set('x-api-key', application.apiKey)
      .send({ type: 'order.created', payload: { orderId: 42 } })
      .expect(202);
    expect(res.body.deliveries).toHaveLength(1);
    expect(res.body.deliveries[0].status).toBe('success');
    expect(seen!.url).toBe('https://example.com/hooks');
    const headers = seen!.init.headers as Record<string, string>;
    expect(headers['hookvera-event-type']).toBe('order.created');
    expect(
      verifySignature(endpoint.secret, seen!.init.body as string, headers['hookvera-signature']),
    ).toBe(true);

    const other = await request(app)
      .post(`/applications/${application.id}/events`)
      .set('x-api-key', application.apiKey)
      .send({ type: 'user.deleted', payload: {} })
      .expect(202);
    expect(other.body.deliveries).toHaveLength(0);
  });

  it('deduplicates events by idempotency key', async () => {
    const { app, application } = await setup(fakeFetch(200));
    const send = () =>
      request(app)
        .post(`/applications/${application.id}/events`)
        .set('x-api-key', application.apiKey)
        .set('idempotency-key', 'order-42-created')
        .send({ type: 'order.created', payload: { orderId: 42 } });
    const first = await send().expect(202);
    const second = await send().expect(200);
    expect(second.body.deduplicated).toBe(true);
    expect(second.body.event.id).toBe(first.body.event.id);
  });

  it('retries failures with backoff, then dead-letters, and supports resend', async () => {
    const store = new Store();
    const application = store.createApplication('Shop');
    const endpoint = store.createEndpoint(application.id, {
      url: 'https://example.com/hooks',
      eventTypes: ['*'],
    });
    const event = store.createEvent(application.id, 'order.created', {}, null);
    const delivery = store.createDelivery(event.id, endpoint.id);

    await processDelivery(store, delivery, { fetchFn: fakeFetch(500), maxAttempts: 2 });
    expect(delivery.status).toBe('failed');
    expect(delivery.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());

    await processDelivery(store, delivery, { fetchFn: fakeFetch(500), maxAttempts: 2 });
    expect(delivery.status).toBe('dead');
    expect(store.attemptsFor(delivery.id)).toHaveLength(2);
    expect(store.attemptsFor(delivery.id)[0].statusCode).toBe(500);

    resendDelivery(store, delivery.id);
    expect(delivery.status).toBe('pending');
    await processDelivery(store, delivery, { fetchFn: fakeFetch(200), maxAttempts: 2 });
    expect(delivery.status).toBe('success');
    expect(() => resendDelivery(store, delivery.id)).toThrow();
  });

  it('endpoint CRUD: list hides secret, patch disables, delete removes', async () => {
    const { app, application, endpoint } = await setup(fakeFetch(200));
    const list = await request(app)
      .get(`/applications/${application.id}/endpoints`)
      .set('x-api-key', ADMIN)
      .expect(200);
    expect(list.body[0].secret).toBeUndefined();

    await request(app)
      .patch(`/endpoints/${endpoint.id}`)
      .set('x-api-key', ADMIN)
      .send({ enabled: false })
      .expect(200);
    const res = await request(app)
      .post(`/applications/${application.id}/events`)
      .set('x-api-key', application.apiKey)
      .send({ type: 'order.created', payload: {} })
      .expect(202);
    expect(res.body.deliveries).toHaveLength(0);

    await request(app).delete(`/endpoints/${endpoint.id}`).set('x-api-key', ADMIN).expect(204);
  });
});
