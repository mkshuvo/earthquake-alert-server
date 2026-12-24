import { Processor, WorkerHost, InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Logger } from '@nestjs/common';
import { EarthquakeService } from '../earthquake/earthquake.service';
import { AlertDispatcherService } from '../push/alert-dispatcher.service';
import { PushService } from '../push/push.service';
import { WebPushService } from '../push/web-push.service';
import { AlertDecision, AlertPriority } from '../push/push.types';
import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';

export interface EscalationPayload {
  earthquake: EarthquakeEvent;
  priority: AlertPriority;
  revision: number;
}

export interface AlertProcessResult {
  sent: boolean;
  priority?: AlertPriority;
  revision?: number;
  isUpdate?: boolean;
}

/**
 * Delivery side of the alert pipeline:
 *  1. decide() — two-tier rules + revision/proximity state (read-only)
 *  2. MQTT publish with the decided priority (earthquake/alert/<priority>
 *     plus the legacy earthquakes/alerts topic)
 *  3. Expo push fan-out to all active devices
 *  4. commit alert state (only after successful delivery, so a failed
 *     delivery is retried instead of being swallowed by dedupe)
 *  5. schedule escalation repeats (+10min/+30min) for M>=6 first alerts
 *
 * Failure-retention behavior (DLQ-lite): the 'earthquake-alert' queue uses
 * attempts=3 with exponential backoff and removeOnFail {age: 24h, count:
 * 500}, so exhausted jobs remain inspectable in the BullMQ failed set for
 * a day. A dedicated DLQ queue was judged overkill at current volume.
 */
@Processor('earthquake-alert')
export class AlertConsumer extends WorkerHost {
  private readonly logger = new Logger(AlertConsumer.name);

  constructor(
    private earthquakeService: EarthquakeService,
    private alertDispatcher: AlertDispatcherService,
    private pushService: PushService,
    private webPushService: WebPushService,
    @InjectQueue('earthquake-alert') private alertQueue: Queue,
  ) {
    super();
  }

  async process(
    job: Job<EarthquakeEvent | EscalationPayload, any, string>,
  ): Promise<AlertProcessResult> {
    if (job.name === 'send-alert-escalation') {
      return this.processEscalation(
        job.data as EscalationPayload,
        job.timestamp ?? Date.now(),
      );
    }

    const earthquake = job.data as EarthquakeEvent;
    this.logger.debug(`Processing alert job for earthquake: ${earthquake.id}`);

    const decision = await this.alertDispatcher.decide(earthquake);
    if (!decision.shouldAlert) {
      this.logger.debug(
        `No alert for ${earthquake.id} (${earthquake.magnitude}M): below tier thresholds or already alerted at this revision`,
      );
      return { sent: false };
    }

    await this.deliver(earthquake, decision, job.timestamp ?? Date.now());
    await this.alertDispatcher.commit(earthquake, decision);

    if (
      !decision.isUpdate &&
      this.alertDispatcher.isEscalationWorthy(earthquake)
    ) {
      await this.scheduleEscalations(earthquake, decision);
    }

    return {
      sent: true,
      priority: decision.priority,
      revision: decision.revision,
      isUpdate: decision.isUpdate,
    };
  }

  private async processEscalation(
    payload: EscalationPayload,
    detectedAt: number,
  ): Promise<AlertProcessResult> {
    const { earthquake, priority, revision } = payload;
    this.logger.log(
      `Escalation repeat for ${earthquake.id} (${earthquake.magnitude}M, ${priority})`,
    );

    const decision: AlertDecision = {
      shouldAlert: true,
      priority,
      isUpdate: false,
      revision,
    };
    await this.deliver(earthquake, decision, detectedAt);

    return { sent: true, priority, revision, isUpdate: false };
  }

  private async deliver(
    earthquake: EarthquakeEvent,
    decision: AlertDecision,
    detectedAt: number,
  ): Promise<void> {
    // 1. MQTT (both the tiered topic and the legacy generic topic).
    await this.earthquakeService.processEarthquakeAlert(
      earthquake,
      decision.priority,
    );

    // 2. Alert copy shared by both push channels.
    const title = decision.isUpdate
      ? `UPDATE 🌍 M${earthquake.magnitude} — ${earthquake.location.place}`
      : `🌍 M${earthquake.magnitude} — ${earthquake.location.place}`;
    const body = `${earthquake.location.place}\nDepth: ${earthquake.depth}km${
      earthquake.tsunami ? '\n⚠️ Tsunami flag set' : ''
    }`;

    // 3. Web-push fan-out (browser subscriptions). Fully isolated: any
    //    error here must never block the Expo push path or the job.
    let webPushResult = { devices: 0, sent: 0, failed: 0, dead: 0 };
    try {
      webPushResult = await this.webPushService.fanOutAlert({
        title,
        body,
        id: earthquake.id,
        magnitude: earthquake.magnitude,
        place: earthquake.location.place,
        priority: decision.priority,
      });
    } catch (error) {
      this.logger.error(
        `Web-push fan-out errored for ${earthquake.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    // 4. Expo phone push fan-out.
    const pushResult = await this.pushService.sendAlert({
      title,
      body,
      data: {
        id: earthquake.id,
        magnitude: earthquake.magnitude,
        priority: decision.priority,
        isUpdate: decision.isUpdate,
        revision: decision.revision,
        timestamp: new Date(earthquake.timestamp).toISOString(),
        depth: earthquake.depth,
        tsunami: earthquake.tsunami,
      },
      priority: decision.priority,
    });

    // 5. Per-event telemetry: detected → push-accepted latency.
    const latencyMs = Date.now() - detectedAt;
    this.logger.log(
      JSON.stringify({
        event: 'push_delivery',
        quakeId: earthquake.id,
        magnitude: earthquake.magnitude,
        priority: decision.priority,
        isUpdate: decision.isUpdate,
        revision: decision.revision,
        devices: pushResult.devices,
        accepted: pushResult.accepted,
        rejected: pushResult.rejected,
        invalidTokens: pushResult.invalidTokens.length,
        webDevices: webPushResult.devices,
        webSent: webPushResult.sent,
        webFailed: webPushResult.failed,
        webDead: webPushResult.dead,
        latencyMs,
      }),
    );
  }

  private async scheduleEscalations(
    earthquake: EarthquakeEvent,
    decision: AlertDecision,
  ): Promise<void> {
    const delays = this.alertDispatcher.escalationDelaysMs();
    const payload: EscalationPayload = {
      earthquake,
      priority: decision.priority,
      revision: decision.revision,
    };

    for (const [index, delay] of delays.entries()) {
      // Deterministic jobIds make repeats idempotent: a duplicate schedule
      // attempt is rejected by BullMQ instead of double-notifying.
      await this.alertQueue.add('send-alert-escalation', payload, {
        jobId: `${earthquake.id}:escalation-${index + 1}`,
        delay,
        removeOnComplete: { age: 3600, count: 200 },
        removeOnFail: { age: 24 * 3600, count: 100 },
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
      });
    }

    this.logger.log(
      `Scheduled ${delays.length} escalation repeats for ${earthquake.id} at +${delays.join('ms, +')}ms`,
    );
  }
}