import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { DevicePlatform } from '../push.types';

export type PushDeviceDocument = PushDevice & Document;

@Schema({ collection: 'push_devices', timestamps: true })
export class PushDevice {
  @Prop({ required: true, unique: true })
  token!: string;

  @Prop({ required: true, type: String, enum: ['android', 'ios', 'web'] })
  platform!: DevicePlatform;

  @Prop({ default: true })
  active!: boolean;

  @Prop({ type: String, default: null })
  lastError!: string | null;
}

export const PushDeviceSchema = SchemaFactory.createForClass(PushDevice);

PushDeviceSchema.index({ active: 1 });