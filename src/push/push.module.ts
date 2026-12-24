import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PushDevice, PushDeviceSchema } from './schemas/push-device.schema';
import { AlertState, AlertStateSchema } from './schemas/alert-state.schema';
import { PushService } from './push.service';
import { DeviceRegistryService } from './device-registry.service';
import { AlertStateService } from './alert-state.service';
import { AlertDispatcherService } from './alert-dispatcher.service';
import { DevicesController } from './devices.controller';
import { AlertsTestController } from './alerts-test.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PushDevice.name, schema: PushDeviceSchema },
      { name: AlertState.name, schema: AlertStateSchema },
    ]),
  ],
  controllers: [DevicesController, AlertsTestController],
  providers: [
    PushService,
    DeviceRegistryService,
    AlertStateService,
    AlertDispatcherService,
  ],
  exports: [
    PushService,
    DeviceRegistryService,
    AlertStateService,
    AlertDispatcherService,
  ],
})
export class PushModule {}