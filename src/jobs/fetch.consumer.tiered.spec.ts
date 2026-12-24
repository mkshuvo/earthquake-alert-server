import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { FetchConsumer } from './fetch.consumer';
import { EarthquakeService } from '../earthquake/earthquake.service';
import { AlertDispatcherService } from '../push/alert-dispatcher.service';
import { AlertDecision } from '../push/push.types';
import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';

const alertDecision = (
  overrides: Partial<AlertDecision> = {},
): AlertDecision => ({
  shouldAlert: true,
  priority: 'medium',
  isUpdate: false,
  revision: 1,
  ...overrides,
});

describe('FetchConsumer (two-tier dispatch)', () => {
  let consumer: FetchConsumer;
  let mockEarthquakeService: { fetchAndProcess: jest.Mock };
  let mockAlertQueue: { add: jest.Mock };
  let mockDispatcher: { decide: jest.Mock };

  const makeEvent = (
    overrides: Partial<EarthquakeEvent> = {},
  ): EarthquakeEvent => ({
    id: 'quake-1',
    magnitude: 5.2,
    location: { latitude: 35, longitude: -120, place: 'California' },
    depth: 10,
    timestamp: new Date(Date.now() - 5 * 60 * 1000),
    url: '',
    alert: null,
    tsunami: 0,
    processed: false,
    notificationSent: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    mockEarthquakeService = {
      fetchAndProcess: jest.fn().mockResolvedValue([]),
    };
    mockAlertQueue = { add: jest.fn().mockResolvedValue({ id: 'alert-1' }) };
    mockDispatcher = { decide: jest.fn().mockResolvedValue(alertDecision()) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FetchConsumer,
        { provide: EarthquakeService, useValue: mockEarthquakeService },
        { provide: AlertDispatcherService, useValue: mockDispatcher },
        {
          provide: getQueueToken('earthquake-alert'),
          useValue: mockAlertQueue,
        },
      ],
    }).compile();

    consumer = module.get<FetchConsumer>(FetchConsumer);
  });

  it('enqueues the raw event with jobId `${quakeId}:${revision}` and hardening options', async () => {
    const event = makeEvent();
    mockEarthquakeService.fetchAndProcess.mockResolvedValue([event]);
    mockDispatcher.decide.mockResolvedValue(
      alertDecision({ priority: 'high', revision: 3, isUpdate: true }),
    );

    await consumer.process({
      name: 'fetch-latest',
      data: { type: 'all_hour' },
    } as never);

    expect(mockAlertQueue.add).toHaveBeenCalledWith(
      'send-alert',
      event,
      expect.objectContaining({
        jobId: 'quake-1:3',
        attempts: 3,
        backoff: expect.objectContaining({ type: 'exponential' }),
        removeOnFail: expect.objectContaining({ age: expect.any(Number) }),
      }),
    );
  });

  it('does not enqueue when the dispatcher decides no alert', async () => {
    mockEarthquakeService.fetchAndProcess.mockResolvedValue([
      makeEvent({ magnitude: 3.0 }),
    ]);
    mockDispatcher.decide.mockResolvedValue(
      alertDecision({ shouldAlert: false }),
    );

    await consumer.process({
      name: 'fetch-latest',
      data: { type: 'all_hour' },
    } as never);

    expect(mockAlertQueue.add).not.toHaveBeenCalled();
  });

  it('still applies the 2-hour freshness window before dispatching', async () => {
    const stale = makeEvent({
      timestamp: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });
    mockEarthquakeService.fetchAndProcess.mockResolvedValue([stale]);

    await consumer.process({
      name: 'fetch-history',
      data: { type: 'all_month' },
    } as never);

    expect(mockDispatcher.decide).not.toHaveBeenCalled();
    expect(mockAlertQueue.add).not.toHaveBeenCalled();
  });

  it('a failed decide() for one quake does not sink the whole batch', async () => {
    mockEarthquakeService.fetchAndProcess.mockResolvedValue([
      makeEvent({ id: 'bad' }),
      makeEvent({ id: 'good' }),
    ]);
    mockDispatcher.decide
      .mockRejectedValueOnce(new Error('mongo down'))
      .mockResolvedValueOnce(alertDecision());

    const result = await consumer.process({
      name: 'fetch-latest',
      data: { type: 'all_hour' },
    } as never);

    expect(result).toEqual({ processed: 2 });
    expect(mockAlertQueue.add).toHaveBeenCalledTimes(1);
  });
});