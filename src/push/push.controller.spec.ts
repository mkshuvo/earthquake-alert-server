import { Test, TestingModule } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { PushController } from './push.controller';
import { VapidKeyService } from './vapid-key.service';
import { WebPushService } from './web-push.service';

describe('PushController', () => {
  let controller: PushController;
  let vapidKeyService: { getPublicKey: jest.Mock };
  let webPushService: {
    subscribe: jest.Mock;
    unsubscribe: jest.Mock;
  };

  const build = async (publicKey: string | null) => {
    vapidKeyService = { getPublicKey: jest.fn().mockReturnValue(publicKey) };
    webPushService = {
      subscribe: jest.fn().mockResolvedValue(undefined),
      unsubscribe: jest.fn().mockResolvedValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PushController],
      providers: [
        { provide: VapidKeyService, useValue: vapidKeyService },
        { provide: WebPushService, useValue: webPushService },
      ],
    }).compile();

    controller = module.get<PushController>(PushController);
  };

  describe('GET /api/push/vapid-public-key', () => {
    it('serves the public key only (no auth, no private material)', async () => {
      await build('pub-key-abc');

      const result = await controller.getVapidPublicKey();

      expect(result).toEqual({ publicKey: 'pub-key-abc' });
      expect(Object.keys(result)).toEqual(['publicKey']);
    });

    it('returns 503 when VAPID is not configured', async () => {
      await build(null);

      await expect(controller.getVapidPublicKey()).rejects.toThrow(
        ServiceUnavailableException,
      );
    });
  });

  describe('POST /api/push/subscribe', () => {
    it('stores the raw Subscription.toJSON() body', async () => {
      await build('pub-key-abc');
      const body = {
        endpoint: 'https://push.example/aaa',
        keys: { p256dh: 'p1', auth: 'a1' },
        expirationTime: null,
      };

      const result = await controller.subscribe(body);

      expect(webPushService.subscribe).toHaveBeenCalledWith(body);
      expect(result).toEqual({ subscribed: true });
    });
  });

  describe('POST /api/push/unsubscribe', () => {
    it('marks the endpoint subscription inactive', async () => {
      await build('pub-key-abc');

      const result = await controller.unsubscribe({
        endpoint: 'https://push.example/aaa',
      });

      expect(webPushService.unsubscribe).toHaveBeenCalledWith(
        'https://push.example/aaa',
      );
      expect(result).toEqual({ unsubscribed: true, found: true });
    });
  });
});