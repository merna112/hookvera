import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { Store } from './store.js';
import { assertSafeEndpointUrl } from './ssrf.js';
import { processDueDeliveries, resendDelivery, type DeliveryOptions } from './delivery.js';

export interface AppOptions {
  adminKey?: string;
  store?: Store;
  delivery?: DeliveryOptions;
  /** Process deliveries immediately after an event is sent (default true). */
  processInline?: boolean;
}

const createApplicationSchema = z.object({ name: z.string().min(1).max(120) });
const createEndpointSchema = z.object({
  url: z.string().url(),
  eventTypes: z.array(z.string().min(1)).min(1),
  secret: z.string().min(16).optional(),
});
const updateEndpointSchema = z.object({
  url: z.string().url().optional(),
  eventTypes: z.array(z.string().min(1)).min(1).optional(),
  enabled: z.boolean().optional(),
});
const sendEventSchema = z.object({
  type: z.string().min(1).max(200),
  payload: z.unknown().optional(),
});

function publicEndpoint(e: ReturnType<Store['createEndpoint']>) {
  const { secret: _secret, ...rest } = e;
  return rest;
}

export function createApp(options: AppOptions = {}) {
  const store = options.store ?? new Store();
  const adminKey = options.adminKey ?? process.env.HOOKVERA_ADMIN_KEY ?? '';
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (!adminKey || req.header('x-api-key') !== adminKey) {
      return res.status(401).json({ error: 'Invalid or missing API key' });
    }
    next();
  };

  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'hookvera' }));

  app.post('/applications', requireAdmin, (req, res) => {
    const parsed = createApplicationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(422).json({ error: parsed.error.issues });
    const application = store.createApplication(parsed.data.name);
    // apiKey is shown once here; store it securely.
    res.status(201).json(application);
  });

  app.get('/applications', requireAdmin, (_req, res) => {
    res.json([...store.applications.values()].map(({ apiKey: _k, ...a }) => a));
  });

  app.post('/applications/:id/endpoints', requireAdmin, (req, res) => {
    const application = store.applications.get(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });
    const parsed = createEndpointSchema.safeParse(req.body);
    if (!parsed.success) return res.status(422).json({ error: parsed.error.issues });
    try {
      assertSafeEndpointUrl(parsed.data.url);
    } catch (err) {
      return res.status(422).json({ error: err instanceof Error ? err.message : 'Unsafe URL' });
    }
    const endpoint = store.createEndpoint(application.id, parsed.data);
    // secret is shown once here so the receiver can verify signatures.
    res.status(201).json(endpoint);
  });

  app.get('/applications/:id/endpoints', requireAdmin, (req, res) => {
    if (!store.applications.has(req.params.id)) {
      return res.status(404).json({ error: 'Application not found' });
    }
    res.json(store.endpointsFor(req.params.id).map(publicEndpoint));
  });

  app.patch('/endpoints/:id', requireAdmin, (req, res) => {
    const endpoint = store.endpoints.get(req.params.id);
    if (!endpoint) return res.status(404).json({ error: 'Endpoint not found' });
    const parsed = updateEndpointSchema.safeParse(req.body);
    if (!parsed.success) return res.status(422).json({ error: parsed.error.issues });
    if (parsed.data.url) {
      try {
        assertSafeEndpointUrl(parsed.data.url);
      } catch (err) {
        return res.status(422).json({ error: err instanceof Error ? err.message : 'Unsafe URL' });
      }
    }
    Object.assign(endpoint, parsed.data);
    res.json(publicEndpoint(endpoint));
  });

  app.delete('/endpoints/:id', requireAdmin, (req, res) => {
    if (!store.endpoints.delete(req.params.id)) {
      return res.status(404).json({ error: 'Endpoint not found' });
    }
    res.status(204).send();
  });

  app.post('/applications/:id/events', async (req, res) => {
    const application = store.applications.get(req.params.id);
    if (!application) return res.status(404).json({ error: 'Application not found' });
    const key = req.header('x-api-key');
    if (key !== application.apiKey && key !== adminKey) {
      return res.status(401).json({ error: 'Invalid or missing API key' });
    }
    const parsed = sendEventSchema.safeParse(req.body);
    if (!parsed.success) return res.status(422).json({ error: parsed.error.issues });

    const idempotencyKey = req.header('idempotency-key') ?? null;
    if (idempotencyKey) {
      const existing = store.findEventByIdempotencyKey(application.id, idempotencyKey);
      if (existing) {
        const deliveries = [...store.deliveries.values()].filter((d) => d.eventId === existing.id);
        return res.status(200).json({ event: existing, deliveries, deduplicated: true });
      }
    }

    const event = store.createEvent(
      application.id,
      parsed.data.type,
      parsed.data.payload ?? null,
      idempotencyKey,
    );
    const deliveries = store
      .subscribedEndpoints(application.id, event.type)
      .map((endpoint) => store.createDelivery(event.id, endpoint.id));

    if (options.processInline !== false) {
      await processDueDeliveries(store, options.delivery);
    }
    res.status(202).json({ event, deliveries });
  });

  app.get('/deliveries', requireAdmin, (req, res) => {
    const status = req.query.status as string | undefined;
    const all = [...store.deliveries.values()];
    res.json(status ? all.filter((d) => d.status === status) : all);
  });

  app.get('/deliveries/:id/attempts', requireAdmin, (req, res) => {
    if (!store.deliveries.has(req.params.id)) {
      return res.status(404).json({ error: 'Delivery not found' });
    }
    res.json(store.attemptsFor(req.params.id));
  });

  app.post('/deliveries/:id/resend', requireAdmin, async (req, res) => {
    try {
      const delivery = resendDelivery(store, req.params.id);
      if (options.processInline !== false) {
        await processDueDeliveries(store, options.delivery);
      }
      res.json(delivery);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Resend failed';
      res.status(message === 'Delivery not found' ? 404 : 409).json({ error: message });
    }
  });

  return { app, store };
}
