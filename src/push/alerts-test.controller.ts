import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
  Headers,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PushService } from './push.service';
import { WebPushService } from './web-push.service';
import { WebPushFanoutResult } from './push.types';
import { MqttService } from '../common/services/mqtt.service';

/**
 * Guarded canary endpoint (ALERTING-PLAN.md §3 P3/P4): proves the whole
 * push channel is alive on demand. Disabled (503) unless ALERT_TEST_TOKEN
 * is configured; requests must present it in the x-admin-token header.
 */
@Controller('alerts')
export class AlertsTestController {
  constructor(
    private readonly pushService: PushService,
    private readonly webPushService: WebPushService,
    private readonly mqttService: MqttService,
    private readonly configService: ConfigService,
  ) {}

  @Post('test')
  @HttpCode(HttpStatus.OK)
  async sendTestAlert(
    @Headers('x-admin-token') adminToken?: string,
  ): Promise<{
    sent: boolean;
    devices: number;
    accepted: number;
    rejected: number;
    web: WebPushFanoutResult;
  }> {
    const expected = this.configService.get<string>(
      'app.alerting.testToken',
    );
    if (!expected) {
      throw new ServiceUnavailableException(
        'Alert test endpoint is disabled (ALERT_TEST_TOKEN not set)',
      );
    }
    if (!adminToken || !this.tokensEqual(adminToken, expected)) {
      throw new UnauthorizedException('Invalid admin token');
    }

    const startedAt = Date.now();
    const result = await this.pushService.sendAlert({
      title: '🧪 QuakeNow test alert',
      body: 'Push channel canary — if you see this, delivery works.',
      data: { test: true, sentAt: new Date(startedAt).toISOString() },
      priority: 'high',
    });
    await this.mqttService.publishTestAlert();

    // Also fan out to web-push subscriptions (browsers/PWAs), not just Expo
    // devices — otherwise the canary proves nothing for browser subscribers.
    const webResult = await this.webPushService.fanOutAlert({
      title: '🧪 QuakeNow test alert',
      body: 'Push channel canary — if you see this, delivery works.',
      id: `canary-${startedAt}`,
      magnitude: 0,
      place: 'test',
      priority: 'critical',
    });

    return {
      sent: true,
      devices: result.devices,
      accepted: result.accepted,
      rejected: result.rejected,
      web: webResult,
    };
  }

  private tokensEqual(a: string, b: string): boolean {
    // Constant-time comparison without pulling in Buffer typings.
    if (a.length !== b.length) {
      return false;
    }
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }
}