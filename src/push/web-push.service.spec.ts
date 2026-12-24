import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import * as webpush from 'web-push';
import { WebPushService } from './web-push.service';
import { VapidKeyService } from './vapid-key.service';
import { PushSubscription } from './schemas/push-subscription.schema';
import { WebPushAlertInput } from './push.types';

jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  generateVAPIDKeys: jest.fn(),
  sendNotification: jest.fn(),
  WebPushError: class WebPushError extends Error {
    statusCode: number;
    constructor(message: string, statusCode: number) {
      super(message);
      this.statusCode = statusCode;
    }
  },
}));

const mockedSend = webpush.sendNotification as jest.Mock;
const WebPushError = webpush.WebPushError as unknown as new (
  message: string,
  statusCode: number,
) => Error;

const alertInput = (
  overrides: Partial<WebPushAlertInput> = {},
): WebPushAlertInput => ({
  title: '🌍 M4.5 — Japan region',
  body: 'Japan region\nDepth: 10km',
  id: 'usgs1',
  magnitude: 4.5,
  place: 'Japan region',
  priority: 'medium',
  ...overrides,
});

describe('WebPushService', () => {
  let service: WebPushService;
  let model: {
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
    find: jest.Mock;
  };
  let vapidKeyService: { isConfigured: jest.Mock };

  const execMock = <T>(value: T) => ({
    exec: jest.fn().mockResolvedValue(value),
  });

  const activeSubs = [
    {
      endpoint: 'https://push.example/aaa',
      keys: { p256dh: 'p1', auth: 'a1' },
      expirationTime: null,
      active: true,
    },
    {
      endpoint: 'https://push.example/bbb',
      keys: { p256dh: 'p2', auth: 'a2' },
      expirationTime: null,
      active: true,
    },
  ];

  beforeEach(async () => {
    jest.clearAllMocks();
    vapidKeyService = { isConfigured: jest.fn().mockReturnValue(true) };
    model = {
      findOneAndUpdate: jest.fn().mockReturnValue(execMock({})),
      updateOne: jest.fn().mockReturnValue(execMock({ modifiedCount: 1 })),
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(activeSubs),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WebPushService,
        { provide: getModelToken(PushSubscription.name), useValue: model },
        { provide: VapidKeyService, useValue: vapidKeyService },
      ],
    }).compile();

    service = module.get<WebPushService>(WebPushService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('subscribe (dedupe by endpoint)', () => {
    it('upserts by endpoint so re-subscribing never duplicates', async () => {
      await service.subscribe({
        endpoint: 'https://push.example/aaa',
        keys: { p256dh: 'p1', auth: 'a1' },
        expirationTime: null,
      });

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { endpoint: 'https://push.example/aaa' },
        {
          $set: {
            keys: { p256dh: 'p1', auth: 'a1' },
            expirationTime: null,
            active: true,
            lastError: null,
          },
        },
        { upsert: true, new: true },
      );
    });

    it('reactivates a previously dead subscription on re-subscribe', async () => {
      await service.subscribe({
        endpoint: 'https://push.example/aaa',
        keys: { p256dh: 'p1', auth: 'a1' },
      });

      const call = model.findOneAndUpdate.mock.calls[0];
      expect((call[1] as { $set: { active: boolean } }).$set.active).toBe(true);
    });
  });

  describe('unsubscribe', () => {
    it('marks the subscription inactive and reports found', async () => {
      const found = await service.unsubscribe('https://push.example/aaa');

      expect(found).toBe(true);
      expect(model.updateOne).toHaveBeenCalledWith(
        { endpoint: 'https://push.example/aaa' },
        { $set: { active: false } },
      );
    });

    it('reports not found for unknown endpoints', async () => {
      model.updateOne.mockReturnValue(execMock({ modifiedCount: 0 }));

      await expect(
        service.unsubscribe('https://push.example/ghost'),
      ).resolves.toBe(false);
    });
  });

  describe('fanOutAlert', () => {
    it('sends the contract payload to every active subscription', async () => {
      mockedSend.mockResolvedValue({ statusCode: 201 });

      const result = await service.fanOutAlert(alertInput());

      expect(mockedSend).toHaveBeenCalledTimes(2);
      const [subscription, payload] = mockedSend.mock.calls[0] as [
        { endpoint: string; keys: { p256dh: string; auth: string } },
        string,
      ];
      expect(subscription.endpoint).toBe('https://push.example/aaa');
      expect(subscription.keys).toEqual({ p256dh: 'p1', auth: 'a1' });

      const parsed = JSON.parse(payload) as {
        title: string;
        body: string;
        tag: string;
        requireInteraction?: boolean;
        data: { id: string; magnitude: number; place: string; priority: string };
      };
      expect(parsed.title).toBe('🌍 M4.5 — Japan region');
      expect(parsed.tag).toBe('quake-usgs1');
      expect(parsed.data).toEqual({
        id: 'usgs1',
        magnitude: 4.5,
        place: 'Japan region',
        priority: 'medium',
      });
      // medium tier: no requireInteraction
      expect(parsed.requireInteraction).toBeUndefined();

      expect(result).toEqual({ devices: 2, sent: 2, failed: 0, dead: 0 });
    });

    it('sets requireInteraction for critical and high tiers', async () => {
      mockedSend.mockResolvedValue({ statusCode: 201 });

      await service.fanOutAlert(alertInput({ priority: 'high' }));
      let parsed = JSON.parse(
        mockedSend.mock.calls[0]?.[1] as string,
      ) as { requireInteraction?: boolean; tag: string };
      expect(parsed.requireInteraction).toBe(true);
      expect(parsed.tag).toBe('quake-usgs1');

      mockedSend.mockClear();
      await service.fanOutAlert(alertInput({ priority: 'critical' }));
      const criticalParsed = JSON.parse(
        mockedSend.mock.calls[0]?.[1] as string,
      ) as { requireInteraction?: boolean; tag: string };
      expect(criticalParsed.requireInteraction).toBe(true);
      expect(criticalParsed.tag).toBe('quake-usgs1');
    });

    it('marks 404/410 subscriptions dead and keeps sending to the rest', async () => {
      mockedSend
        .mockRejectedValueOnce(new WebPushError('gone', 410))
        .mockResolvedValueOnce({ statusCode: 201 });

      const result = await service.fanOutAlert(alertInput());

      expect(result).toEqual({ devices: 2, sent: 1, failed: 0, dead: 1 });
      expect(model.updateOne).toHaveBeenCalledWith(
        { endpoint: 'https://push.example/aaa' },
        { $set: { active: false, lastError: expect.stringContaining('410') } },
      );
    });

    it('counts other per-subscription errors as failed without blocking the rest', async () => {
      mockedSend
        .mockRejectedValueOnce(new WebPushError('boom', 500))
        .mockResolvedValueOnce({ statusCode: 201 });

      const result = await service.fanOutAlert(alertInput());

      expect(result).toEqual({ devices: 2, sent: 1, failed: 1, dead: 0 });
      // 500 must NOT deactivate the subscription.
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('skips everything when VAPID is not configured', async () => {
      vapidKeyService.isConfigured.mockReturnValue(false);

      const result = await service.fanOutAlert(alertInput());

      expect(mockedSend).not.toHaveBeenCalled();
      expect(result).toEqual({ devices: 0, sent: 0, failed: 0, dead: 0 });
    });
  });
});