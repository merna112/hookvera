import { randomUUID, randomBytes } from 'node:crypto';
import type {
  Application,
  Endpoint,
  WebhookEvent,
  Delivery,
  DeliveryAttempt,
} from './types.js';

/**
 * In-memory store so Hookvera runs and tests pass with zero setup
 * (no PostgreSQL/Redis needed), mirroring the Backend Starter Kit approach.
 * The Prisma schema in prisma/schema.prisma is the production data model;
 * a Prisma-backed implementation of this same interface is tracked in ISSUES.md.
 */
export class Store {
  applications = new Map<string, Application>();
  endpoints = new Map<string, Endpoint>();
  events = new Map<string, WebhookEvent>();
  deliveries = new Map<string, Delivery>();
  attempts: DeliveryAttempt[] = [];

  createApplication(name: string): Application {
    const app: Application = {
      id: randomUUID(),
      name,
      apiKey: `hv_${randomBytes(24).toString('hex')}`,
      createdAt: new Date(),
    };
    this.applications.set(app.id, app);
    return app;
  }

  createEndpoint(
    applicationId: string,
    input: { url: string; eventTypes: string[]; secret?: string },
  ): Endpoint {
    const endpoint: Endpoint = {
      id: randomUUID(),
      applicationId,
      url: input.url,
      secret: input.secret ?? `whsec_${randomBytes(24).toString('hex')}`,
      eventTypes: input.eventTypes,
      enabled: true,
      createdAt: new Date(),
    };
    this.endpoints.set(endpoint.id, endpoint);
    return endpoint;
  }

  endpointsFor(applicationId: string): Endpoint[] {
    return [...this.endpoints.values()].filter(
      (e) => e.applicationId === applicationId,
    );
  }

  subscribedEndpoints(applicationId: string, eventType: string): Endpoint[] {
    return this.endpointsFor(applicationId).filter(
      (e) =>
        e.enabled &&
        (e.eventTypes.includes(eventType) || e.eventTypes.includes('*')),
    );
  }

  findEventByIdempotencyKey(
    applicationId: string,
    key: string,
  ): WebhookEvent | undefined {
    return [...this.events.values()].find(
      (e) => e.applicationId === applicationId && e.idempotencyKey === key,
    );
  }

  createEvent(
    applicationId: string,
    type: string,
    payload: unknown,
    idempotencyKey: string | null,
  ): WebhookEvent {
    const event: WebhookEvent = {
      id: randomUUID(),
      applicationId,
      type,
      payload,
      idempotencyKey,
      createdAt: new Date(),
    };
    this.events.set(event.id, event);
    return event;
  }

  createDelivery(eventId: string, endpointId: string): Delivery {
    const now = new Date();
    const delivery: Delivery = {
      id: randomUUID(),
      eventId,
      endpointId,
      status: 'pending',
      attemptCount: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.deliveries.set(delivery.id, delivery);
    return delivery;
  }

  dueDeliveries(now = new Date()): Delivery[] {
    return [...this.deliveries.values()].filter(
      (d) =>
        (d.status === 'pending' || d.status === 'failed') &&
        d.nextAttemptAt !== null &&
        d.nextAttemptAt <= now,
    );
  }

  attemptsFor(deliveryId: string): DeliveryAttempt[] {
    return this.attempts.filter((a) => a.deliveryId === deliveryId);
  }
}
