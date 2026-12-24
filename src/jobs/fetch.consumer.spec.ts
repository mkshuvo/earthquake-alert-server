import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { FetchConsumer } from './fetch.consumer';
import { EarthquakeService } from '../earthquake/earthquake.service';
import { AlertDispatcherService } from '../push/alert-dispatcher.service';
import { AlertDecision } from '../push/push.types';
import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';

describe('FetchConsumer', () => {
  let consumer: FetchConsumer;
  let mockEarthquakeService: any;
  let mockAlertQueue: any;
  let mockConfigService: any;

  // Two-tier dispatch mock: mirrors the approved tier rules closely enough
  // for these legacy expectations (global threshold M>=4.0 within 2h).
  const tieredDecide = jest.fn(async (quake: EarthquakeEvent): Promise<AlertDecision> => ({
    shouldAlert: quake.magnitude >= 4.0,
    priority: quake.magnitude >= 5 ? 'high' : 'medium',
    isUpdate: false,
    revision: 1,
  }));

  beforeEach(async () => {
    jest.clearAllMocks();
    mockEarthquakeService = {
      fetchAndProcess: jest.fn().mockResolvedValue([]),
    };

    mockAlertQueue = {
      add: jest.fn().mockResolvedValue({ id: 'alert-1' }),
    };

    mockConfigService = {
      get: jest.fn((key, defaultVal) => {
        if (key === 'app.earthquake.minMagnitudeAlert') return 4.0;
        return defaultVal;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FetchConsumer,
        {
          provide: EarthquakeService,
          useValue: mockEarthquakeService,
        },
        {
          provide: AlertDispatcherService,
          useValue: { decide: tieredDecide },
        },
        {
          provide: getQueueToken('earthquake-alert'),
          useValue: mockAlertQueue,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    consumer = module.get<FetchConsumer>(FetchConsumer);
  });

  it('should be defined', () => {
    expect(consumer).toBeDefined();
  });

  describe('process', () => {
    it('should call fetchAndProcess with job feed type', async () => {
      const mockJob = {
        name: 'fetch-latest',
        data: { type: 'all_hour' },
      } as any;

      mockEarthquakeService.fetchAndProcess.mockResolvedValue([]);

      const result = await consumer.process(mockJob);

      expect(mockEarthquakeService.fetchAndProcess).toHaveBeenCalledWith('all_hour');
      expect(result).toEqual({ processed: 0 });
    });

    it('should schedule alert for recent significant earthquake (>= 4.0 and < 2 hours old)', async () => {
      const mockJob = {
        name: 'fetch-latest',
        data: { type: 'all_hour' },
      } as any;

      const recentSignificantQuake: EarthquakeEvent = {
        id: 'quake-1',
        magnitude: 5.2,
        location: { latitude: 35, longitude: -120, place: 'California' },
        depth: 10,
        timestamp: new Date(Date.now() - 5 * 60 * 1000), // 5 min ago
        url: '',
        alert: 'yellow',
        tsunami: 0,
        processed: false,
        notificationSent: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockEarthquakeService.fetchAndProcess.mockResolvedValue([recentSignificantQuake]);

      const result = await consumer.process(mockJob);

      expect(mockAlertQueue.add).toHaveBeenCalledWith(
        'send-alert',
        recentSignificantQuake,
        expect.objectContaining({ attempts: 3 }),
      );
      expect(result).toEqual({ processed: 1 });
    });

    it('should NOT schedule alert for historical significant earthquake (>= 4.0 but > 2 hours old)', async () => {
      const mockJob = {
        name: 'fetch-history',
        data: { type: 'all_month' },
      } as any;

      const oldSignificantQuake: EarthquakeEvent = {
        id: 'quake-old',
        magnitude: 6.5,
        location: { latitude: 35, longitude: -120, place: 'California' },
        depth: 10,
        timestamp: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000), // 10 days ago
        url: '',
        alert: 'red',
        tsunami: 0,
        processed: false,
        notificationSent: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockEarthquakeService.fetchAndProcess.mockResolvedValue([oldSignificantQuake]);

      await consumer.process(mockJob);

      // Should not spam alerts for events from 10 days ago!
      expect(mockAlertQueue.add).not.toHaveBeenCalled();
    });

    it('should NOT schedule alert for minor earthquake (< 4.0)', async () => {
      const mockJob = {
        name: 'fetch-latest',
        data: { type: 'all_hour' },
      } as any;

      const minorQuake: EarthquakeEvent = {
        id: 'quake-minor',
        magnitude: 2.1,
        location: { latitude: 35, longitude: -120, place: 'California' },
        depth: 5,
        timestamp: new Date(),
        url: '',
        alert: null,
        tsunami: 0,
        processed: false,
        notificationSent: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockEarthquakeService.fetchAndProcess.mockResolvedValue([minorQuake]);

      await consumer.process(mockJob);

      expect(mockAlertQueue.add).not.toHaveBeenCalled();
    });
  });
});
