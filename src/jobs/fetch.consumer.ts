import { Processor, WorkerHost, InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Logger } from '@nestjs/common';
import { EarthquakeService } from '../earthquake/earthquake.service';
import { AlertDispatcherService } from '../push/alert-dispatcher.service';

/**
 * Fetch-side dispatcher: decides (two-tier rules + revision state) whether
 * a fetched quake warrants an alert and enqueues it with an idempotent
 * jobId (`${quakeId}:${revision}`) so BullMQ dedupes re-fetches of the
 * same revision. Delivery itself happens in AlertConsumer.
 */
@Processor('earthquake-fetch', { concurrency: 4 })
export class FetchConsumer extends WorkerHost {
  private readonly logger = new Logger(FetchConsumer.name);

  constructor(
    private earthquakeService: EarthquakeService,
    private alertDispatcher: AlertDispatcherService,
    @InjectQueue('earthquake-alert') private alertQueue: Queue,
  ) {
    super();
  }

  async process(job: Job<any, any, string>): Promise<any> {
    this.logger.debug(`Processing fetch job: ${job.name}`);
    const feedType = job.data.type || 'all_hour';

    try {
      const newEarthquakes =
        await this.earthquakeService.fetchAndProcess(feedType);

      // Only alert on recent earthquakes (within 2 hours) so historical
      // backfill never triggers stale notifications.
      const alertWindowMs = 2 * 60 * 60 * 1000;
      const now = Date.now();

      for (const earthquake of newEarthquakes) {
        const quakeTime = new Date(earthquake.timestamp).getTime();
        const isRecent = now - quakeTime < alertWindowMs;
        if (!isRecent) {
          continue;
        }

        try {
          const decision = await this.alertDispatcher.decide(earthquake);
          if (!decision.shouldAlert) {
            continue;
          }

          this.logger.log(
            `Alert warranted: ${earthquake.id} (${earthquake.magnitude}M, ${decision.priority}` +
              `${decision.isUpdate ? ', UPDATE' : ''}). Enqueueing.`,
          );

          await this.alertQueue.add('send-alert', earthquake, {
            // Idempotency: the same quake id + revision is never queued twice.
            jobId: `${earthquake.id}:${decision.revision}`,
            removeOnComplete: { age: 600, count: 1000 },
            // Failure retention (DLQ-lite): failed jobs stay inspectable in
            // the failed set for 24h / up to 500 entries before cleanup.
            removeOnFail: { age: 24 * 3600, count: 500 },
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 1000,
            },
          });
        } catch (error) {
          // One bad quake must not sink the rest of the batch; the fetch
          // job itself still succeeds and the next poll re-evaluates.
          this.logger.error(
            `Alert dispatch failed for ${earthquake.id}:`,
            error instanceof Error ? error.message : error,
          );
        }
      }
      return { processed: newEarthquakes.length };
    } catch (error) {
      this.logger.error(`Job ${job.name} failed:`, error);
      throw error;
    }
  }
}