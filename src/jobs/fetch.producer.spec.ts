import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { FetchProducer } from './fetch.producer';
import { EarthquakeService } from '../earthquake/earthquake.service';

describe('FetchProducer', () => {
  let producer: FetchProducer;
  let mockQueue: any;
  let mockEarthquakeService: any;

  beforeEach(async () => {
    mockQueue = {
      getRepeatableJobs: jest.fn().mockResolvedValue([]),
      removeRepeatableByKey: jest.fn().mockResolvedValue(true),
      add: jest.fn().mockResolvedValue({ id: '1' }),
    };

    mockEarthquakeService = {
      getLatestEarthquakeTime: jest.fn().mockResolvedValue(Date.now()),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FetchProducer,
        {
          provide: getQueueToken('earthquake-fetch'),
          useValue: mockQueue,
        },
        {
          provide: EarthquakeService,
          useValue: mockEarthquakeService,
        },
      ],
    }).compile();

    producer = module.get<FetchProducer>(FetchProducer);
  });

  it('should be defined', () => {
    expect(producer).toBeDefined();
  });

  describe('setupRepeatableJobs', () => {
    it('should clean up existing repeatable jobs and register required background jobs', async () => {
      mockQueue.getRepeatableJobs.mockResolvedValue([
        { key: 'old-job-key', name: 'old-job' },
      ]);

      await producer.setupRepeatableJobs();

      expect(mockQueue.removeRepeatableByKey).toHaveBeenCalledWith('old-job-key');
      expect(mockQueue.add).toHaveBeenCalledWith(
        'fetch-latest',
        { type: 'all_hour' },
        expect.objectContaining({ repeat: { every: 30000 } }),
      );
      expect(mockQueue.add).toHaveBeenCalledWith(
        'fetch-significant',
        { type: 'significant_month' },
        expect.objectContaining({ repeat: { every: 300000 } }),
      );
      expect(mockQueue.add).toHaveBeenCalledWith(
        'fetch-history',
        { type: 'all_day' },
        expect.objectContaining({ repeat: { every: 900000 } }),
      );
    });
  });

  describe('onModuleInit', () => {
    it('should schedule repeatable jobs and trigger immediate initial fetch', async () => {
      const setupSpy = jest.spyOn(producer, 'setupRepeatableJobs');
      const gapSpy = jest.spyOn(producer, 'checkDataGapsAndBackfill');

      await producer.onModuleInit();

      expect(setupSpy).toHaveBeenCalled();
      expect(gapSpy).toHaveBeenCalled();
      expect(mockQueue.add).toHaveBeenCalledWith(
        'fetch-latest',
        { type: 'all_hour' },
        expect.any(Object),
      );
    });
  });

  describe('ensureRepeatableJobs (watchdog)', () => {
    it('should do nothing if all required repeatable jobs exist in Dragonfly', async () => {
      mockQueue.getRepeatableJobs.mockResolvedValue([
        { key: 'k1', name: 'fetch-latest' },
        { key: 'k2', name: 'fetch-significant' },
        { key: 'k3', name: 'fetch-history' },
      ]);
      const setupSpy = jest.spyOn(producer, 'setupRepeatableJobs');

      await producer.ensureRepeatableJobs();

      expect(setupSpy).not.toHaveBeenCalled();
    });

    it('should self-heal and re-register jobs if any required job is missing (e.g. cache flushed)', async () => {
      // Only 1 job present, others missing (e.g. after FLUSHALL or eviction)
      mockQueue.getRepeatableJobs.mockResolvedValue([
        { key: 'k1', name: 'fetch-latest' },
      ]);
      const setupSpy = jest.spyOn(producer, 'setupRepeatableJobs');

      await producer.ensureRepeatableJobs();

      expect(setupSpy).toHaveBeenCalled();
    });
  });

  describe('checkDataGapsAndBackfill', () => {
    it('should trigger all_month backfill if latest record is older than 24h', async () => {
      const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
      mockEarthquakeService.getLatestEarthquakeTime.mockResolvedValue(thirtyDaysAgo);

      await producer.checkDataGapsAndBackfill();

      expect(mockQueue.add).toHaveBeenCalledWith(
        'fetch-history',
        { type: 'all_month' },
        expect.any(Object),
      );
    });

    it('should trigger all_month backfill if no records exist in database', async () => {
      mockEarthquakeService.getLatestEarthquakeTime.mockResolvedValue(null);

      await producer.checkDataGapsAndBackfill();

      expect(mockQueue.add).toHaveBeenCalledWith(
        'fetch-history',
        { type: 'all_month' },
        expect.any(Object),
      );
    });

    it('should NOT trigger backfill if latest record is recent (within 24h)', async () => {
      const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
      mockEarthquakeService.getLatestEarthquakeTime.mockResolvedValue(tenMinutesAgo);

      await producer.checkDataGapsAndBackfill();

      expect(mockQueue.add).not.toHaveBeenCalledWith(
        'fetch-history',
        { type: 'all_month' },
        expect.any(Object),
      );
    });
  });
});
