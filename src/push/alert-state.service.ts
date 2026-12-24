import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { AlertState, AlertStateDocument } from './schemas/alert-state.schema';
import { AlertingConfig } from './alert-tier';
import { AlertPriority, AlertStateLike } from './push.types';
import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';

const PROXIMITY_CANDIDATE_LIMIT = 5;
/** Alert states older than this are useless (alert window is 2h). */
const STATE_RETENTION_MS = 48 * 60 * 60 * 1000;

@Injectable()
export class AlertStateService {
  private readonly logger = new Logger(AlertStateService.name);

  constructor(
    @InjectModel(AlertState.name)
    private readonly stateModel: Model<AlertStateDocument>,
  ) {}

  /**
   * Find the alert state for an earthquake: exact id first, then a
   * proximity match (same place, occurrence time within the configured
   * window) because USGS can re-issue an event under a new id during the
   * first ~15-20 minutes.
   */
  async findStateFor(
    earthquake: EarthquakeEvent,
    config: AlertingConfig,
  ): Promise<AlertStateLike | null> {
    const exact = (await this.stateModel
      .findOne({ quakeId: earthquake.id })
      .lean()) as AlertStateLike | null;
    if (exact) {
      return exact;
    }

    const eventTime = new Date(earthquake.timestamp).getTime();
    const candidates = (await this.stateModel
      .find({
        place: earthquake.location.place,
        lastAlertedAt: { $gte: Date.now() - config.proximityWindowMs },
      })
      .sort({ lastAlertedAt: -1 })
      .limit(PROXIMITY_CANDIDATE_LIMIT)
      .lean()) as AlertStateLike[];

    const match = candidates.find(
      (candidate) =>
        candidate.quakeId !== earthquake.id &&
        Math.abs(candidate.eventTime - eventTime) <= config.proximityWindowMs,
    );
    return match ?? null;
  }

  /** Record (upsert) the alert state after a successful alert decision. */
  async record(
    earthquake: EarthquakeEvent,
    priority: AlertPriority,
    revision: number,
  ): Promise<void> {
    await this.stateModel
      .findOneAndUpdate(
        { quakeId: earthquake.id },
        {
          $set: {
            quakeId: earthquake.id,
            place: earthquake.location.place,
            eventTime: new Date(earthquake.timestamp).getTime(),
            magnitude: earthquake.magnitude,
            alertLevel: earthquake.alert ?? null,
            priority,
            revision,
            lastAlertedAt: Date.now(),
          },
        },
        { upsert: true },
      )
      .exec();
  }

  /**
   * Bound the collection: states older than the retention window can never
   * match again (alert window is 2h, proximity window 30min).
   */
  @Cron(CronExpression.EVERY_6_HOURS)
  async pruneStaleStates(): Promise<void> {
    const cutoff = Date.now() - STATE_RETENTION_MS;
    const result = await this.stateModel
      .deleteMany({ lastAlertedAt: { $lt: cutoff } })
      .exec();
    if (result.deletedCount > 0) {
      this.logger.log(
        `Pruned ${result.deletedCount} stale alert states (>${STATE_RETENTION_MS / 3_600_000}h old)`,
      );
    }
  }
}