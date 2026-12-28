export type DeliveryStatus = 'pending' | 'success' | 'failed' | 'dead';

export interface Application {
  id: string;
  name: string;
  apiKey: string;
  createdAt: Date;
}

export interface Endpoint {
  id: string;
  applicationId: string;
  url: string;
  secret: string;
  eventTypes: string[];
  enabled: boolean;
  createdAt: Date;
}

export interface WebhookEvent {
  id: string;
  applicationId: string;
  type: string;
  payload: unknown;
  idempotencyKey: string | null;
  createdAt: Date;
}

export interface Delivery {
  id: string;
  eventId: string;
  endpointId: string;
  status: DeliveryStatus;
  attemptCount: number;
  nextAttemptAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeliveryAttempt {
  id: string;
  deliveryId: string;
  attempt: number;
  statusCode: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number;
  createdAt: Date;
}
