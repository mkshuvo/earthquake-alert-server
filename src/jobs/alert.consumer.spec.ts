import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { AlertConsumer } from './alert.consumer';
import { EarthquakeService } from '../earthquake/earthquake.service';
import { AlertDispatcherService } from '../push/alert-dispatcher.service';
import { PushService } from '../push/push.service';
import { WebPushService } from '../push/web-push.service';
import { AlertDecision } from '../push/push.types';
import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';

const makeEvent = (overrides: Partial<EarthquakeEvent> = {}): EarthquakeEvent => ({
  id: 'quake-1',
  magnitude: 4.5,
  location: { latitude: 35, longitude: 140, place: 'Japan region' },
  depth: 10,
  timestamp: new Date(Date.now() - 60_000),
  url: '',
  alert: null,
  tsunami: 0,
  processed: false,
  notificationSent: false,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

const decision = (overrides: Partial<AlertDecision> = {}): AlertDecision => ({
  shouldAlert: true,
  priority: 'medium',
  isUpdate: false,
  revision: 1,
  ...overrides,
});

describe('AlertConsumer', () => {
  let consumer: AlertConsumer;
  let mockEarthquakeService: { processEarthquakeAlert: jest.Mock };
  let mockDispatcher: {
    decide: jest.Mock;
    commit: jest.Mock;
    isEscalationWorthy: jest.Mock;
    escalationDelaysMs: jest.Mock;
  };
  let mockPushService: { sendAlert: jest.Mock };
  let mockWebPushService: { fanOutAlert: jest.Mock };
  let mockAlertQueue: { add: jest.Mock };
  let logSpy: jest.SpyInstance;

  beforeEach(async () => {
    jest.clearAllMocks();
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    mockEarthquakeService = {
      processEarthquakeAlert: jest.fn().mockResolvedValue(undefined),
    };
    mockDispatcher = {
      decide: jest.fn().mockResolvedValue(decision()),
      commit: jest.fn().mockResolvedValue(undefined),
      isEscalationWorthy: jest.fn().mockReturnValue(false),
      escalationDelaysMs: jest
        .fn()
        .mockReturnValue([10 * 60 * 1000, 30 * 60 * 1000]),
    };
    mockPushService = {
      sendAlert: jest.fn().mockResolvedValue({
        devices: 2,
        accepted: 2,
        rejected: 0,
        invalidTokens: [],
      }),
    };
    mockWebPushService = {
      fanOutAlert: jest.fn().mockResolvedValue({
        devices: 1,
        sent: 1,
        failed: 0,
        dead: 0,
      }),
    };
    mockAlertQueue = { add: jest.fn().mockResolvedValue({ id: 'esc-1' }) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AlertConsumer,
        { provide: EarthquakeService, useValue: mockEarthquakeService },
        { provide: AlertDispatcherService, useValue: mockDispatcher },
        { provide: PushService, useValue: mockPushService },
        { provide: WebPushService, useValue: mockWebPushService },
        {
          provide: getQueueToken('earthquake-alert'),
          useValue: mockAlertQueue,
        },
      ],
    }).compile();

    consumer = module.get<AlertConsumer>(AlertConsumer);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('should be defined', () => {
    expect(consumer).toBeDefined();
  });

  it('skips delivery when the dispatcher decides no alert', async () => {
    mockDispatcher.decide.mockResolvedValue(
      decision({ shouldAlert: false }),
    );

    const result = await consumer.process({
      name: 'send-alert',
      data: makeEvent(),
      timestamp: Date.now(),
    } as never);

    expect(mockEarthquakeService.processEarthquakeAlert).not.toHaveBeenCalled();
    expect(mockPushService.sendAlert).not.toHaveBeenCalled();
    expect(mockDispatcher.commit).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: false });
  });

  it('publishes MQTT with the decided priority, fans out push, then commits state', async () => {
    const event = makeEvent();
    const decided = decision({ priority: 'high' });
    mockDispatcher.decide.mockResolvedValue(decided);

    const result = await consumer.process({
      name: 'send-alert',
      data: event,
      timestamp: Date.now() - 1_500,
    } as never);

    expect(mockEarthquakeService.processEarthquakeAlert).toHaveBeenCalledWith(
      event,
      'high',
    );
    expect(mockPushService.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ priority: 'high' }),
    );
    expect(mockDispatcher.commit).toHaveBeenCalledWith(event, decided);
    expect(result).toEqual({
      sent: true,
      priority: 'high',
      revision: 1,
      isUpdate: false,
    });
  });

  it('prefixes the push title with UPDATE for revision alerts', async () => {
    mockDispatcher.decide.mockResolvedValue(
      decision({ isUpdate: true, priority: 'medium', revision: 2 }),
    );

    await consumer.process({
      name: 'send-alert',
      data: makeEvent({ magnitude: 4.9 }),
      timestamp: Date.now(),
    } as never);

    const pushInput = mockPushService.sendAlert.mock.calls[0]?.[0] as {
      title: string;
    };
    expect(pushInput.title).toMatch(/^UPDATE/);
  });

  it('logs structured push telemetry with latency', async () => {
    await consumer.process({
      name: 'send-alert',
      data: makeEvent(),
      timestamp: Date.now() - 2_000,
    } as never);

    const telemetryLine = logSpy.mock.calls
      .map((call) => String(call[0]))
      .find((line) => line.includes('push_delivery'));
    expect(telemetryLine).toBeDefined();
    const parsed = JSON.parse(telemetryLine!) as {
      event: string;
      quakeId: string;
      latencyMs: number;
    };
    expect(parsed.event).toBe('push_delivery');
    expect(parsed.quakeId).toBe('quake-1');
    expect(parsed.latencyMs).toBeGreaterThanOrEqual(1_500);
  });

  it('schedules +10min/+30min escalation repeats with dedupe jobIds for M>=6', async () => {
    mockDispatcher.decide.mockResolvedValue(decision({ priority: 'high' }));
    mockDispatcher.isEscalationWorthy.mockReturnValue(true);

    await consumer.process({
      name: 'send-alert',
      data: makeEvent({ id: 'big-1', magnitude: 6.2 }),
      timestamp: Date.now(),
    } as never);

    expect(mockAlertQueue.add).toHaveBeenCalledTimes(2);
    expect(mockAlertQueue.add).toHaveBeenCalledWith(
      'send-alert-escalation',
      expect.objectContaining({
        earthquake: expect.objectContaining({ id: 'big-1' }),
        priority: 'high',
      }),
      expect.objectContaining({
        jobId: 'big-1:escalation-1',
        delay: 10 * 60 * 1000,
        attempts: 3,
      }),
    );
    expect(mockAlertQueue.add).toHaveBeenCalledWith(
      'send-alert-escalation',
      expect.any(Object),
      expect.objectContaining({
        jobId: 'big-1:escalation-2',
        delay: 30 * 60 * 1000,
      }),
    );
  });

  it('does not schedule escalations for revision re-alerts or M<6', async () => {
    mockDispatcher.decide.mockResolvedValue(
      decision({ isUpdate: true, revision: 2 }),
    );
    mockDispatcher.isEscalationWorthy.mockReturnValue(true);

    await consumer.process({
      name: 'send-alert',
      data: makeEvent({ magnitude: 6.5 }),
      timestamp: Date.now(),
    } as never);

    expect(mockAlertQueue.add).not.toHaveBeenCalled();
  });

  it('re-delivers escalation jobs without re-deciding or rescheduling', async () => {
    const event = makeEvent({ id: 'big-1', magnitude: 6.2 });

    const result = await consumer.process({
      name: 'send-alert-escalation',
      data: { earthquake: event, priority: 'high', revision: 1 },
      timestamp: Date.now(),
    } as never);

    expect(mockDispatcher.decide).not.toHaveBeenCalled();
    expect(mockDispatcher.commit).not.toHaveBeenCalled();
    expect(mockEarthquakeService.processEarthquakeAlert).toHaveBeenCalledWith(
      event,
      'high',
    );
    expect(mockPushService.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({ priority: 'high' }),
    );
    expect(mockAlertQueue.add).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: true, priority: 'high', revision: 1, isUpdate: false });
  });

  describe('web-push channel', () => {
    it('fans out to BOTH web-push and Expo with the contract payload', async () => {
      mockDispatcher.decide.mockResolvedValue(decision({ priority: 'high' }));

      await consumer.process({
        name: 'send-alert',
        data: makeEvent({ id: 'q-web', magnitude: 5.4 }),
        timestamp: Date.now(),
      } as never);

      expect(mockWebPushService.fanOutAlert).toHaveBeenCalledWith({
        title: '🌍 M5.4 — Japan region',
        body: 'Japan region\nDepth: 10km',
        id: 'q-web',
        magnitude: 5.4,
        place: 'Japan region',
        priority: 'high',
      });
      // Expo path still runs with the same title/priority.
      expect(mockPushService.sendAlert).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '🌍 M5.4 — Japan region',
          priority: 'high',
        }),
      );
    });

    it('web-push UPDATE revisions keep the UPDATE title prefix', async () => {
      mockDispatcher.decide.mockResolvedValue(
        decision({ isUpdate: true, revision: 2 }),
      );

      await consumer.process({
        name: 'send-alert',
        data: makeEvent({ magnitude: 4.9 }),
        timestamp: Date.now(),
      } as never);

      const webInput = mockWebPushService.fanOutAlert.mock.calls[0]?.[0] as {
        title: string;
      };
      expect(webInput.title).toMatch(/^UPDATE/);
    });

    it('a web-push fan-out crash does NOT block the Expo path or fail the job', async () => {
      mockWebPushService.fanOutAlert.mockRejectedValue(
        new Error('mongo down for push_subscriptions'),
      );

      const result = await consumer.process({
        name: 'send-alert',
        data: makeEvent(),
        timestamp: Date.now(),
      } as never);

      expect(mockPushService.sendAlert).toHaveBeenCalled();
      expect(result).toEqual({
        sent: true,
        priority: 'medium',
        revision: 1,
        isUpdate: false,
      });
    });

    it('skips web-push when no alert is warranted', async () => {
      mockDispatcher.decide.mockResolvedValue(
        decision({ shouldAlert: false }),
      );

      await consumer.process({
        name: 'send-alert',
        data: makeEvent(),
        timestamp: Date.now(),
      } as never);

      expect(mockWebPushService.fanOutAlert).not.toHaveBeenCalled();
    });
  });

  it('propagates delivery failures so BullMQ retries the job', async () => {
    mockPushService.sendAlert.mockRejectedValue(new Error('expo down'));

    await expect(
      consumer.process({
        name: 'send-alert',
        data: makeEvent(),
        timestamp: Date.now(),
      } as never),
    ).rejects.toThrow('expo down');

    // State must NOT be committed when delivery failed — the retry has to
    // re-alert instead of being swallowed by dedupe.
    expect(mockDispatcher.commit).not.toHaveBeenCalled();
  });
});