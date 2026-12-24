import { Test, TestingModule } from '@nestjs/testing';
import { DevicesController } from './devices.controller';
import { DeviceRegistryService } from './device-registry.service';
import { HttpException } from '@nestjs/common';

describe('DevicesController', () => {
  let controller: DevicesController;
  let registry: {
    register: jest.Mock;
    unregister: jest.Mock;
    countActive: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    registry = {
      register: jest.fn().mockResolvedValue(undefined),
      unregister: jest.fn().mockResolvedValue(true),
      countActive: jest.fn().mockResolvedValue(7),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [{ provide: DeviceRegistryService, useValue: registry }],
    }).compile();

    controller = module.get<DevicesController>(DevicesController);
  });

  it('registers a device and reports success', async () => {
    const req = { ip: '1.2.3.4', socket: {} } as never;

    const result = await controller.register(
      { token: 'ExponentPushToken[abc]', platform: 'android' },
      req,
    );

    expect(registry.register).toHaveBeenCalledWith(
      'ExponentPushToken[abc]',
      'android',
      '1.2.3.4',
    );
    expect(result).toEqual({ registered: true });
  });

  it('falls back to socket remote address when req.ip is missing', async () => {
    const req = { socket: { remoteAddress: '5.6.7.8' } } as never;

    await controller.register(
      { token: 'ExponentPushToken[abc]', platform: 'ios' },
      req,
    );

    expect(registry.register).toHaveBeenCalledWith(
      'ExponentPushToken[abc]',
      'ios',
      '5.6.7.8',
    );
  });

  it('propagates the rate-limit error as 429', async () => {
    registry.register.mockRejectedValue(
      new HttpException('too many', 429),
    );
    const req = { ip: '1.2.3.4' } as never;

    await expect(
      controller.register(
        { token: 'ExponentPushToken[abc]', platform: 'android' },
        req,
      ),
    ).rejects.toThrow(HttpException);
  });

  it('unregisters a device', async () => {
    const result = await controller.unregister({
      token: 'ExponentPushToken[abc]',
    });

    expect(registry.unregister).toHaveBeenCalledWith('ExponentPushToken[abc]');
    expect(result).toEqual({ registered: false, found: true });
  });

  it('reports active device count for canary/ops use', async () => {
    await expect(controller.activeCount()).resolves.toEqual({
      activeDevices: 7,
    });
  });
});