import { Type } from 'class-transformer';
import {
  IsString,
  IsNumber,
  IsOptional,
  ValidateNested,
  MaxLength,
  IsUrl,
} from 'class-validator';

export class PushSubscriptionKeysDto {
  @IsString()
  @MaxLength(500)
  p256dh!: string;

  @IsString()
  @MaxLength(500)
  auth!: string;
}

/**
 * Mirrors the browser's PushSubscription.toJSON():
 * { endpoint, keys: { p256dh, auth }, expirationTime }.
 */
export class SubscribeWebPushDto {
  @IsUrl({ require_protocol: true, allow_underscores: true })
  @MaxLength(2000)
  endpoint!: string;

  @ValidateNested()
  @Type(() => PushSubscriptionKeysDto)
  keys!: PushSubscriptionKeysDto;

  @IsOptional()
  @IsNumber()
  expirationTime?: number | null;
}

export class UnsubscribeWebPushDto {
  @IsUrl({ require_protocol: true, allow_underscores: true })
  @MaxLength(2000)
  endpoint!: string;
}