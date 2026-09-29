import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EarthquakeService } from '../earthquake/earthquake.service';

@Injectable()
export class FetchProducer implements OnModuleInit {
  private readonly logger = new Logger(FetchProducer.name);

  constructor(
    @InjectQueue('earthquake-fetch') private fetchQueue: Queue,
    private earthquakeService: EarthquakeService,
  ) {}

  async onModuleInit() {
    await this.setupRepeatableJobs();
    await this.checkDataGapsAndBackfill();
    // Dispatch an initial fetch immediately so we don't wait 30s
    await this.fetchQueue
      .add(
        'fetch-latest',
        { type: 'all_hour' },
        {
          removeOnComplete: { age: 600, count: 1000 },
          removeOnFail: { age: 24 * 3600, count: 500 },
        },
      )
      .catch((err) => {
        this.logger.warn(
          `Failed to dispatch initial fetch: ${err?.message ?? err}`,
        );
      });
  }

  /**
   * Watchdog cron: runs every minute to verify repeatable jobs exist in Dragonfly.
   * If Redis/Dragonfly was flushed, restarted, or keys evicted, this self-heals
   * by re-registering all background fetch jobs.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async ensureRepeatableJobs(): Promise<void> {
    try {
      const repeatableJobs = await this.fetchQueue.getRepeatableJobs();
      const existingNames = new Set(repeatableJobs.map((j) => j.name));
      const requiredJobs = [
        'fetch-latest',
        'fetch-significant',
        'fetch-history',
      ];
      const missing = requiredJobs.filter((name) => !existingNames.has(name));

      if (missing.length > 0) {
        this.logger.warn(
          `Missing repeatable fetch jobs detected (${missing.join(', ')}). Self-healing: re-registering jobs...`,
        );
        await this.setupRepeatableJobs();
      }
    } catch (error) {
      this.logger.error(
        'Failed to verify or re-register repeatable jobs:',
        error,
      );
    }
  }

  async checkDataGapsAndBackfill(): Promise<void> {
    try {
      const latestTime = await this.earthquakeService.getLatestEarthquakeTime();
      const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;

      if (!latestTime || latestTime < oneDayAgo) {
        this.logger.log(
          `Detected data gap (latest record: ${
            latestTime ? new Date(latestTime).toISOString() : 'none'
          }). Triggering all_month backfill fetch...`,
        );
        await this.fetchQueue.add(
          'fetch-history',
          { type: 'all_month' },
          {
            removeOnComplete: { age: 3600, count: 100 },
            removeOnFail: { age: 24 * 3600, count: 500 },
          },
        );
      }
    } catch (error) {
      this.logger.error('Failed to check data gaps:', error);
    }
  }

  async setupRepeatableJobs() {
    try {
      // Clean up old jobs to avoid duplicates during dev restarts
      const repeatableJobs = await this.fetchQueue.getRepeatableJobs();
      for (const job of repeatableJobs) {
        await this.fetchQueue.removeRepeatableByKey(job.key);
      }

      this.logger.log('Scheduling background fetch jobs...');

      // 1. Frequent fetch for latest earthquakes (every 30s)
      await this.fetchQueue.add(
        'fetch-latest',
        { type: 'all_hour' },
        {
          repeat: {
            every: 30000, // 30 seconds
          },
          removeOnComplete: { age: 600, count: 1000 },
          removeOnFail: { age: 24 * 3600, count: 500 },
        },
      );

      // 2. Fetch significant earthquakes (every 5m)
      await this.fetchQueue.add(
        'fetch-significant',
        { type: 'significant_month' },
        {
          repeat: {
            every: 5 * 60 * 1000,
          },
          removeOnComplete: { age: 600, count: 1000 },
          removeOnFail: { age: 24 * 3600, count: 500 },
        },
      );

      // 3. Catch-up fetch (every 15m)
      await this.fetchQueue.add(
        'fetch-history',
        { type: 'all_day' },
        {
          repeat: {
            every: 15 * 60 * 1000,
          },
          removeOnComplete: { age: 600, count: 1000 },
          removeOnFail: { age: 24 * 3600, count: 500 },
        },
      );
    } catch (error) {
      this.logger.error('Failed to schedule repeatable jobs:', error);
      throw error;
    }
  }
}
