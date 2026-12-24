import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { VapidKeyService } from './vapid-key.service';
import { WebPushService } from './web-push.service';
import {
  SubscribeWebPushDto,
  UnsubscribeWebPushDto,
} from './dto/web-push.dto';

/**
 * Web-push endpoints (contract with the mobile/web frontend worker):
 *  GET  /api/push/vapid-public-key -> { publicKey }   (public, no auth)
 *  POST /api/push/subscribe        <- Subscription.toJSON()
 *  POST /api/push/unsubscribe      <- { endpoint }
 * Global prefix 'api' is set in main.ts.
 */
@Controller('push')
export class PushController {
  constructor(
    private readonly vapidKeyService: VapidKeyService,
    private readonly webPushService: WebPushService,
  ) {}

  @Get('vapid-public-key')
  @HttpCode(HttpStatus.OK)
  async getVapidPublicKey(): Promise<{ publicKey: string }> {
    const publicKey = this.vapidKeyService.getPublicKey();
    if (!publicKey) {
      throw new ServiceUnavailableException(
        'Web push is not configured on this server (VAPID keys missing)',
      );
    }
    // Public key only — never expose private key material here.
    return { publicKey };
  }

  @Post('subscribe')
  @HttpCode(HttpStatus.OK)
  async subscribe(
    @Body() dto: SubscribeWebPushDto,
  ): Promise<{ subscribed: boolean }> {
    await this.webPushService.subscribe({
      endpoint: dto.endpoint,
      keys: { p256dh: dto.keys.p256dh, auth: dto.keys.auth },
      expirationTime: dto.expirationTime ?? null,
    });
    return { subscribed: true };
  }

  @Post('unsubscribe')
  @HttpCode(HttpStatus.OK)
  async unsubscribe(
    @Body() dto: UnsubscribeWebPushDto,
  ): Promise<{ unsubscribed: boolean; found: boolean }> {
    const found = await this.webPushService.unsubscribe(dto.endpoint);
    return { unsubscribed: true, found };
  }
}