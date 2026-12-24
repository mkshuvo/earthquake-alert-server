import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type PushSubscriptionDocument = PushSubscription & Document;

/**
 * Web-push browser subscription (PushSubscription.toJSON()).
 * Deduped by endpoint: re-subscribing upserts the same document and
 * reactivates it. 404/410 receipts from the push service mark it dead
 * (active=false) instead of deleting, so ops can inspect failures.
 */
@Schema({ collection: 'push_subscriptions', timestamps: true })
export class PushSubscription {
  @Prop({ required: true, unique: true })
  endpoint!: string;

  @Prop({ required: true, type: Object })
  keys!: {
    p256dh: string;
    auth: string;
  };

  @Prop({ type: Number, default: null })
  expirationTime!: number | null;

  @Prop({ default: true })
  active!: boolean;

  @Prop({ type: String, default: null })
  lastError!: string | null;
}

export const PushSubscriptionSchema = SchemaFactory.createForClass(
  PushSubscription,
);

PushSubscriptionSchema.index({ active: 1 });