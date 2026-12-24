/**
 * Shared types for the Expo push pipeline and the two-tier alerting rules.
 */

export type AlertPriority = 'critical' | 'high' | 'medium';

export type DevicePlatform = 'android' | 'ios' | 'web';

export interface ExpoPushMessage {
  to: string;
  priority?: 'default' | 'normal' | 'high';
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
  channelId?: string;
  sound?: 'default' | null;
}

export interface ExpoPushReceiptErrorDetails {
  error?: string;
  [key: string]: unknown;
}

export interface ExpoPushReceipt {
  status: 'ok' | 'error';
  message?: string;
  details?: ExpoPushReceiptErrorDetails;
}

export interface ExpoPushResponse {
  data?: ExpoPushReceipt[] | ExpoPushReceipt;
}

export interface PushSendResult {
  accepted: number;
  rejected: number;
  invalidTokens: string[];
}

export interface PushFanoutResult extends PushSendResult {
  devices: number;
}

export interface AlertDecision {
  shouldAlert: boolean;
  priority: AlertPriority;
  isUpdate: boolean;
  /** Monotonic revision counter for this quake id; part of the BullMQ jobId. */
  revision: number;
}

/** Raw browser PushSubscription.toJSON() shape accepted by /api/push/subscribe. */
export interface WebPushSubscriptionDto {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  expirationTime?: number | null;
}

/** Alert fields the web-push fan-out needs (channel-agnostic input). */
export interface WebPushAlertInput {
  title: string;
  body: string;
  id: string;
  magnitude: number;
  place: string;
  priority: AlertPriority;
}

export interface WebPushFanoutResult {
  devices: number;
  sent: number;
  failed: number;
  dead: number;
}

/** Shape of the alert-state document used for revision / proximity dedupe. */
export interface AlertStateLike {
  quakeId: string;
  place: string;
  eventTime: number;
  magnitude: number;
  alertLevel: string | null;
  priority: AlertPriority;
  revision: number;
  lastAlertedAt: number;
}