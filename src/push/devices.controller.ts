import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { DeviceRegistryService } from './device-registry.service';
import { RegisterDeviceDto, UnregisterDeviceDto } from './dto/device.dto';

interface RequestLike {
  ip?: string;
  socket?: { remoteAddress?: string };
}

@Controller('devices')
export class DevicesController {
  constructor(private readonly deviceRegistry: DeviceRegistryService) {}

  @Post('register')
  @HttpCode(HttpStatus.OK)
  async register(
    @Body() dto: RegisterDeviceDto,
    @Req() req: RequestLike,
  ): Promise<{ registered: boolean }> {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    await this.deviceRegistry.register(dto.token, dto.platform, ip);
    return { registered: true };
  }

  @Post('unregister')
  @HttpCode(HttpStatus.OK)
  async unregister(
    @Body() dto: UnregisterDeviceDto,
  ): Promise<{ registered: boolean; found: boolean }> {
    const found = await this.deviceRegistry.unregister(dto.token);
    return { registered: false, found };
  }

  @Get('count')
  @HttpCode(HttpStatus.OK)
  async activeCount(): Promise<{ activeDevices: number }> {
    return { activeDevices: await this.deviceRegistry.countActive() };
  }
}