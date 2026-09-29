import { Processor, WorkerHost, InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Logger } from '@nestjs/common';
import { EarthquakeService } from '../earthquake/earthquake.service';
import { ConfigService } from '@nestjs/config';

@Processor('earthquake-fetch', { concurrency: 4 })
export class FetchConsumer extends WorkerHost {
  private readonly logger = new Logger(FetchConsumer.name);
  private readonly minMagnitudeAlert: number;

  constructor(
    private earthquakeService: EarthquakeService,
    private configService: ConfigService,
    @InjectQueue('earthquake-alert') private alertQueue: Queue,
  ) {
    super();
    this.minMagnitudeAlert = this.configService.get<number>(
      'app.earthquake.minMagnitudeAlert',
      4.0,
    );
  }

  async process(job: Job<any, any, string>): Promise<any> {
    this.logger.debug(`Processing fetch job: ${job.name}`);
    const feedType = job.data.type || 'all_hour';

    try {
      const newEarthquakes =
        await this.earthquakeService.fetchAndProcess(feedType);

      // Check for alerts (only alert on recent earthquakes, e.g. within 2 hours,
      // to avoid triggering stale notifications during historical backfill)
      const alertWindowMs = 2 * 60 * 60 * 1000;
      const now = Date.now();

      for (const earthquake of newEarthquakes) {
        const quakeTime = new Date(earthquake.timestamp).getTime();
        const isRecent = now - quakeTime < alertWindowMs;

        if (earthquake.magnitude >= this.minMagnitudeAlert && isRecent) {
          this.logger.log(
            `Significant earthquake detected: ${earthquake.id} (${earthquake.magnitude}M). Scheduling alert.`,
          );
          await this.alertQueue.add('send-alert', earthquake, {
            removeOnComplete: { age: 600, count: 1000 },
            removeOnFail: { age: 24 * 3600, count: 500 },
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 1000,
            },
          });
        }
      }
      return { processed: newEarthquakes.length };
    } catch (error) {
      this.logger.error(`Job ${job.name} failed:`, error);
      throw error;
    }
  }
}
