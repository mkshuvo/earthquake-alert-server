import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { AlertPriority } from '../push.types';

export type AlertStateDocument = AlertState & Document;

/**
 * One document per alerted earthquake. Used for:
 *  - revision re-alerts (|Δmag| >= threshold or alert-level change)
 *  - proximity matching when USGS re-issues a quake under a new id
 *    (ids churn in the first ~15-20 minutes after an event)
 *  - BullMQ jobId idempotency (`${quakeId}:${revision}`)
 *
 * All timestamps are UTC epoch milliseconds.
 */
@Schema({ collection: 'alert_states', timestamps: true })
export class AlertState {
  @Prop({ required: true, unique: true })
  quakeId!: string;

  @Prop({ required: true })
  place!: string;

  @Prop({ required: true })
  eventTime!: number;

  @Prop({ required: true })
  magnitude!: number;

  @Prop({ type: String, default: null })
  alertLevel!: string | null;

  @Prop({ required: true, type: String, enum: ['critical', 'high', 'medium'] })
  priority!: AlertPriority;

  @Prop({ default: 0 })
  revision!: number;

  @Prop({ required: true })
  lastAlertedAt!: number;
}

export const AlertStateSchema = SchemaFactory.createForClass(AlertState);

AlertStateSchema.index({ place: 1, lastAlertedAt: -1 });