import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as webpush from 'web-push';
import {
  PushSubscription,
  PushSubscriptionDocument,
} from './schemas/push-subscription.schema';
import { VapidKeyService } from './vapid-key.service';
import {
  WebPushAlertInput,
  WebPushFanoutResult,
  WebPushSubscriptionDto,
} from './push.types';

/**
 * Web-push (VAPID) delivery channel — the second fan-out target next to
 * Expo push. Subscriptions live in Mongo (`push_subscriptions`), deduped
 * by endpoint. 404/410 responses from the push service mark the
 * subscription dead; every other per-subscription error is counted and
 * logged without blocking the remaining subscriptions or the Expo path.
 */
@Injectable()
export class WebPushService {
  private readonly logger = new Logger(WebPushService.name);

  constructor(
    @InjectModel(PushSubscription.name)
    private readonly subscriptionModel: Model<PushSubscriptionDocument>,
    private readonly vapidKeyService: VapidKeyService,
  ) {}

  /** Upsert by endpoint: re-subscribing refreshes keys and reactivates. */
  async subscribe(dto: WebPushSubscriptionDto): Promise<void> {
    await this.subscriptionModel
      .findOneAndUpdate(
        { endpoint: dto.endpoint },
        {
          $set: {
            keys: { p256dh: dto.keys.p256dh, auth: dto.keys.auth },
            expirationTime: dto.expirationTime ?? null,
            active: true,
            lastError: null,
          },
        },
        { upsert: true, new: true },
      )
      .exec();
  }

  /** Mark inactive; returns false when the endpoint was unknown. */
  async unsubscribe(endpoint: string): Promise<boolean> {
    const result = await this.subscriptionModel
      .updateOne({ endpoint }, { $set: { active: false } })
      .exec();
    return result.modifiedCount > 0;
  }

  /**
   * Fan an alert out to every active web subscription. Per-subscription
   * failures are isolated: 404/410 deactivates, anything else is counted
   * as failed. Never throws for individual send errors.
   */
  async fanOutAlert(input: WebPushAlertInput): Promise<WebPushFanoutResult> {
    const empty: WebPushFanoutResult = {
      devices: 0,
      sent: 0,
      failed: 0,
      dead: 0,
    };
    if (!this.vapidKeyService.isConfigured()) {
      this.logger.warn(
        'Web-push fan-out skipped: VAPID keys not configured',
      );
      return empty;
    }

    const subscriptions = (await this.subscriptionModel
      .find({ active: true })
      .lean()) as Array<{
      endpoint: string;
      keys: { p256dh: string; auth: string };
      expirationTime?: number | null;
    }>;
    if (subscriptions.length === 0) {
      return empty;
    }

    const payload = JSON.stringify({
      title: input.title,
      body: input.body,
      tag: `quake-${input.id}`,
      // critical/high keep the notification on screen until dismissed.
      ...(input.priority === 'critical' || input.priority === 'high'
        ? { requireInteraction: true }
        : {}),
      data: {
        id: input.id,
        magnitude: input.magnitude,
        place: input.place,
        priority: input.priority,
      },
    });

    let sent = 0;
    let failed = 0;
    let dead = 0;

    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: subscription.endpoint,
              keys: {
                p256dh: subscription.keys.p256dh,
                auth: subscription.keys.auth,
              },
              expirationTime: subscription.expirationTime ?? null,
            },
            payload,
          );
          sent += 1;
        } catch (error) {
          const statusCode = this.extractStatusCode(error);
          if (statusCode === 404 || statusCode === 410) {
            dead += 1;
            await this.markDead(subscription.endpoint, statusCode, error);
          } else {
            failed += 1;
            this.logger.warn(
              `Web-push send failed for ${this.redactEndpoint(subscription.endpoint)}: ${this.errorMessage(error)}`,
            );
          }
        }
      }),
    );

    return {
      devices: subscriptions.length,
      sent,
      failed,
      dead,
    };
  }

  private async markDead(
    endpoint: string,
    statusCode: number,
    error: unknown,
  ): Promise<void> {
    try {
      await this.subscriptionModel
        .updateOne(
          { endpoint },
          {
            $set: {
              active: false,
              lastError: `web-push ${statusCode}: ${this.errorMessage(error)}`,
            },
          },
        )
        .exec();
      this.logger.warn(
        `Web-push subscription gone (${statusCode}), deactivated: ${this.redactEndpoint(endpoint)}`,
      );
    } catch (updateError) {
      this.logger.error(
        `Failed to deactivate dead web-push subscription: ${this.errorMessage(updateError)}`,
      );
    }
  }

  private extractStatusCode(error: unknown): number | undefined {
    if (typeof error === 'object' && error !== null && 'statusCode' in error) {
      const candidate = (error as { statusCode?: unknown }).statusCode;
      return typeof candidate === 'number' ? candidate : undefined;
    }
    return undefined;
  }

  /** Endpoints carry tokens; log only host + path suffix. */
  private redactEndpoint(endpoint: string): string {
    try {
      const url = new URL(endpoint);
      return `${url.host}${url.pathname.slice(0, 12)}…`;
    } catch {
      return '<unparseable endpoint>';
    }
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}