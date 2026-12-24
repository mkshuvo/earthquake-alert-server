import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { PushDevice, PushDeviceDocument } from './schemas/push-device.schema';
import { DevicePlatform } from './push.types';

/** Expo push tokens look like ExponentPushToken[<base64url>] (or ExpoPushToken[...]). */
export const EXPO_PUSH_TOKEN_PATTERN =
  /^(Exponent|Expo)PushToken\[[A-Za-z0-9_-]+\]$/;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_PER_WINDOW = 10;
const RATE_LIMIT_MAP_PRUNE_SIZE = 5_000;

interface RateLimitEntry {
  count: number;
  windowStart: number;
}

@Injectable()
export class DeviceRegistryService {
  private readonly logger = new Logger(DeviceRegistryService.name);
  private readonly registerAttempts = new Map<string, RateLimitEntry>();

  constructor(
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDeviceDocument>,
  ) {}

  async register(
    token: string,
    platform: DevicePlatform,
    ip: string,
  ): Promise<void> {
    if (!EXPO_PUSH_TOKEN_PATTERN.test(token)) {
      throw new BadRequestException(
        'Invalid Expo push token format (expected ExponentPushToken[...])',
      );
    }
    this.assertRateLimit(ip);
    await this.deviceModel
      .findOneAndUpdate(
        { token },
        { $set: { platform, active: true, lastError: null } },
        { upsert: true, new: true },
      )
      .exec();
    this.logger.log(`Device registered: platform=${platform} ip=${ip}`);
  }

  async unregister(token: string): Promise<boolean> {
    const result = await this.deviceModel
      .updateOne({ token }, { $set: { active: false } })
      .exec();
    return result.modifiedCount > 0;
  }

  /** Called when an Expo receipt reports DeviceNotRegistered. */
  async markInactive(token: string, error: string): Promise<void> {
    await this.deviceModel
      .updateOne({ token }, { $set: { active: false, lastError: error } })
      .exec();
    this.logger.warn(`Push device deactivated: ${error}`);
  }

  async recordPushError(token: string, error: string): Promise<void> {
    await this.deviceModel
      .updateOne({ token }, { $set: { lastError: error } })
      .exec();
  }

  async getActiveTokens(): Promise<string[]> {
    const devices = await this.deviceModel
      .find({ active: true })
      .select('token')
      .lean()
      .exec();
    return devices.map((device) => device.token);
  }

  async countActive(): Promise<number> {
    return this.deviceModel.countDocuments({ active: true }).exec();
  }

  private assertRateLimit(ip: string): void {
    const now = Date.now();
    const entry = this.registerAttempts.get(ip);

    if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
      this.registerAttempts.set(ip, { count: 1, windowStart: now });
      this.pruneRateLimitMapIfLarge(now);
      return;
    }

    entry.count += 1;
    if (entry.count > RATE_LIMIT_MAX_PER_WINDOW) {
      throw new HttpException(
        'Too many device registrations; try again later',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private pruneRateLimitMapIfLarge(now: number): void {
    if (this.registerAttempts.size < RATE_LIMIT_MAP_PRUNE_SIZE) {
      return;
    }
    for (const [ip, entry] of this.registerAttempts) {
      if (now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
        this.registerAttempts.delete(ip);
      }
    }
  }
}