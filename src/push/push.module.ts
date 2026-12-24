import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PushDevice, PushDeviceSchema } from './schemas/push-device.schema';
import { AlertState, AlertStateSchema } from './schemas/alert-state.schema';
import {
  PushSubscription,
  PushSubscriptionSchema,
} from './schemas/push-subscription.schema';
import { PushService } from './push.service';
import { DeviceRegistryService } from './device-registry.service';
import { AlertStateService } from './alert-state.service';
import { AlertDispatcherService } from './alert-dispatcher.service';
import { VapidKeyService } from './vapid-key.service';
import { WebPushService } from './web-push.service';
import { DevicesController } from './devices.controller';
import { AlertsTestController } from './alerts-test.controller';
import { PushController } from './push.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PushDevice.name, schema: PushDeviceSchema },
      { name: AlertState.name, schema: AlertStateSchema },
      { name: PushSubscription.name, schema: PushSubscriptionSchema },
    ]),
  ],
  controllers: [DevicesController, AlertsTestController, PushController],
  providers: [
    PushService,
    DeviceRegistryService,
    AlertStateService,
    AlertDispatcherService,
    VapidKeyService,
    WebPushService,
  ],
  exports: [
    PushService,
    DeviceRegistryService,
    AlertStateService,
    AlertDispatcherService,
    VapidKeyService,
    WebPushService,
  ],
})
export class PushModule {}