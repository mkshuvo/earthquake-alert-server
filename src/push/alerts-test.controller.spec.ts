import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AlertsTestController } from './alerts-test.controller';
import { PushService } from './push.service';
import { WebPushService } from './web-push.service';
import { MqttService } from '../common/services/mqtt.service';

describe('AlertsTestController (canary)', () => {
  let controller: AlertsTestController;
  let mockPushService: { sendAlert: jest.Mock };
  let mockWebPushService: { fanOutAlert: jest.Mock };
  let mockMqttService: { publishTestAlert: jest.Mock };
  let mockConfigService: { get: jest.Mock };

  const build = async (testToken: string | undefined) => {
    mockPushService = {
      sendAlert: jest.fn().mockResolvedValue({
        devices: 1,
        accepted: 1,
        rejected: 0,
        invalidTokens: [],
      }),
    };
    mockWebPushService = {
      fanOutAlert: jest.fn().mockResolvedValue({
        devices: 2,
        sent: 2,
        failed: 0,
        dead: 0,
      }),
    };
    mockMqttService = {
      publishTestAlert: jest.fn().mockResolvedValue(undefined),
    };
    mockConfigService = {
      get: jest.fn((key: string, def?: unknown) =>
        key === 'app.alerting.testToken' ? testToken : def,
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AlertsTestController],
      providers: [
        { provide: PushService, useValue: mockPushService },
        { provide: WebPushService, useValue: mockWebPushService },
        { provide: MqttService, useValue: mockMqttService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    controller = module.get<AlertsTestController>(AlertsTestController);
  };

  it('returns 503 disabled when ALERT_TEST_TOKEN is unset', async () => {
    await build(undefined);

    await expect(controller.sendTestAlert('whatever')).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(mockPushService.sendAlert).not.toHaveBeenCalled();
  });

  it('rejects a wrong admin token', async () => {
    await build('secret-token');

    await expect(controller.sendTestAlert('wrong')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(mockPushService.sendAlert).not.toHaveBeenCalled();
  });

  it('sends a canary push and MQTT test alert with the correct token', async () => {
    await build('secret-token');

    const result = await controller.sendTestAlert('secret-token');

    expect(mockPushService.sendAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining('🧪'),
        priority: 'high',
      }),
    );
    expect(mockMqttService.publishTestAlert).toHaveBeenCalled();
    expect(mockWebPushService.fanOutAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining('🧪'),
        priority: 'critical',
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        sent: true,
        devices: 1,
        accepted: 1,
        web: expect.objectContaining({ devices: 2, sent: 2 }),
      }),
    );
  });
});