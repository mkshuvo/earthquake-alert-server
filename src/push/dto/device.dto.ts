import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Matches,
} from 'class-validator';
import { DevicePlatform } from '../push.types';
import { EXPO_PUSH_TOKEN_PATTERN } from '../device-registry.service';

export class RegisterDeviceDto {
  @IsString()
  @Matches(EXPO_PUSH_TOKEN_PATTERN, {
    message:
      'token must be an Expo push token (ExponentPushToken[...] or ExpoPushToken[...])',
  })
  @MaxLength(500)
  token!: string;

  @IsIn(['android', 'ios', 'web'])
  platform!: DevicePlatform;
}

export class UnregisterDeviceDto {
  @IsString()
  @MaxLength(500)
  token!: string;

  // Optional: the mobile app sends platform alongside token; the global
  // ValidationPipe forbids non-whitelisted properties, so accept it.
  @IsOptional()
  @IsIn(['android', 'ios', 'web'])
  platform?: DevicePlatform;
}