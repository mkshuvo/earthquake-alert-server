import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException, HttpException } from '@nestjs/common';
import { DeviceRegistryService } from './device-registry.service';
import { PushDevice } from './schemas/push-device.schema';

describe('DeviceRegistryService', () => {
  let service: DeviceRegistryService;
  let model: {
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
    find: jest.Mock;
    countDocuments: jest.Mock;
  };

  const execMock = <T>(value: T) => ({
    exec: jest.fn().mockResolvedValue(value),
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-24T00:00:00.000Z'));

    model = {
      findOneAndUpdate: jest.fn().mockReturnValue(execMock({})),
      updateOne: jest.fn().mockReturnValue(execMock({ modifiedCount: 1 })),
      find: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue(
            execMock([{ token: 'ExponentPushToken[a]' }]),
          ),
        }),
      }),
      countDocuments: jest.fn().mockReturnValue(execMock(1)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DeviceRegistryService,
        { provide: getModelToken(PushDevice.name), useValue: model },
      ],
    }).compile();

    service = module.get<DeviceRegistryService>(DeviceRegistryService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('register', () => {
    it('upserts a valid token as active', async () => {
      await service.register(
        'ExponentPushToken[abc123]',
        'android',
        '1.2.3.4',
      );

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { token: 'ExponentPushToken[abc123]' },
        {
          $set: {
            platform: 'android',
            active: true,
            lastError: null,
          },
        },
        { upsert: true, new: true },
      );
    });

    it('accepts ExpoPushToken-prefixed tokens too', async () => {
      await expect(
        service.register('ExpoPushToken[abc123]', 'ios', '1.2.3.4'),
      ).resolves.not.toThrow();
    });

    it('rejects malformed tokens with BadRequestException', async () => {
      await expect(
        service.register('not-a-token', 'android', '1.2.3.4'),
      ).rejects.toThrow(BadRequestException);
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('rate-limits to 10 registrations per minute per IP', async () => {
      for (let i = 0; i < 10; i++) {
        await service.register(
          `ExponentPushToken[t${i}]`,
          'android',
          '9.9.9.9',
        );
      }

      await expect(
        service.register('ExponentPushToken[overflow]', 'android', '9.9.9.9'),
      ).rejects.toThrow(HttpException);
    });

    it('rate limit is per-IP and resets after the window', async () => {
      for (let i = 0; i < 10; i++) {
        await service.register(
          `ExponentPushToken[a${i}]`,
          'android',
          '9.9.9.9',
        );
      }
      // A different IP is unaffected.
      await expect(
        service.register('ExponentPushToken[other]', 'android', '8.8.8.8'),
      ).resolves.not.toThrow();

      jest.advanceTimersByTime(61_000);

      await expect(
        service.register('ExponentPushToken[after]', 'android', '9.9.9.9'),
      ).resolves.not.toThrow();
    });
  });

  describe('unregister', () => {
    it('marks the token inactive and reports found', async () => {
      const found = await service.unregister('ExponentPushToken[abc]');

      expect(found).toBe(true);
      expect(model.updateOne).toHaveBeenCalledWith(
        { token: 'ExponentPushToken[abc]' },
        { $set: { active: false } },
      );
    });

    it('reports not found when the token is unknown', async () => {
      model.updateOne.mockReturnValue(execMock({ modifiedCount: 0 }));

      const found = await service.unregister('ExponentPushToken[ghost]');

      expect(found).toBe(false);
    });
  });

  describe('markInactive / recordPushError', () => {
    it('markInactive deactivates and stores the error', async () => {
      await service.markInactive('ExponentPushToken[x]', 'DeviceNotRegistered');

      expect(model.updateOne).toHaveBeenCalledWith(
        { token: 'ExponentPushToken[x]' },
        { $set: { active: false, lastError: 'DeviceNotRegistered' } },
      );
    });

    it('recordPushError only stores the error', async () => {
      await service.recordPushError('ExponentPushToken[x]', 'InternalError');

      expect(model.updateOne).toHaveBeenCalledWith(
        { token: 'ExponentPushToken[x]' },
        { $set: { lastError: 'InternalError' } },
      );
    });
  });

  describe('getActiveTokens / countActive', () => {
    it('returns tokens of active devices', async () => {
      const tokens = await service.getActiveTokens();

      expect(tokens).toEqual(['ExponentPushToken[a]']);
      expect(model.find).toHaveBeenCalledWith({ active: true });
    });

    it('counts active devices', async () => {
      await expect(service.countActive()).resolves.toBe(1);
      expect(model.countDocuments).toHaveBeenCalledWith({ active: true });
    });
  });
});