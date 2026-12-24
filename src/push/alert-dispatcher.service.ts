import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AlertStateService } from './alert-state.service';
import {
  AlertingConfig,
  DEFAULT_ALERTING_CONFIG,
  computeAlertTier,
} from './alert-tier';
import { AlertDecision } from './push.types';
import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';

/**
 * Decides whether a fetched earthquake warrants an alert, at what
 * priority, and whether it is a revision of an already-alerted event.
 *
 * decide() is read-only (tier rules + alert-state lookup). commit()
 * persists the state AFTER the alert was actually delivered, so a failed
 * delivery is retried instead of being silently swallowed by dedupe.
 */
@Injectable()
export class AlertDispatcherService {
  private readonly logger = new Logger(AlertDispatcherService.name);
  private readonly config: AlertingConfig;

  constructor(
    private readonly stateService: AlertStateService,
    configService: ConfigService,
  ) {
    this.config = {
      localTierEnabled: configService.get<boolean>(
        'app.alerting.localTierEnabled',
        DEFAULT_ALERTING_CONFIG.localTierEnabled,
      ),
      localTierMinMagnitude: configService.get<number>(
        'app.alerting.localTierMinMagnitude',
        DEFAULT_ALERTING_CONFIG.localTierMinMagnitude,
      ),
      localTierBBox: configService.get<AlertingConfig['localTierBBox']>(
        'app.alerting.localTierBBox',
        DEFAULT_ALERTING_CONFIG.localTierBBox,
      ),
      globalMinMagnitude: configService.get<number>(
        'app.alerting.globalMinMagnitude',
        DEFAULT_ALERTING_CONFIG.globalMinMagnitude,
      ),
      tsunamiAlwaysAlert: configService.get<boolean>(
        'app.alerting.tsunamiAlwaysAlert',
        DEFAULT_ALERTING_CONFIG.tsunamiAlwaysAlert,
      ),
      revisionDeltaMagnitude: configService.get<number>(
        'app.alerting.revisionDeltaMagnitude',
        DEFAULT_ALERTING_CONFIG.revisionDeltaMagnitude,
      ),
      proximityWindowMs: configService.get<number>(
        'app.alerting.proximityWindowMs',
        DEFAULT_ALERTING_CONFIG.proximityWindowMs,
      ),
      escalationMinMagnitude: configService.get<number>(
        'app.alerting.escalationMinMagnitude',
        DEFAULT_ALERTING_CONFIG.escalationMinMagnitude,
      ),
      escalationDelaysMs: [
        configService.get<number>(
          'app.alerting.escalationDelay1Ms',
          DEFAULT_ALERTING_CONFIG.escalationDelaysMs[0] ?? 10 * 60 * 1000,
        ),
        configService.get<number>(
          'app.alerting.escalationDelay2Ms',
          DEFAULT_ALERTING_CONFIG.escalationDelaysMs[1] ?? 30 * 60 * 1000,
        ),
      ],
    };
  }

  async decide(
    earthquake: EarthquakeEvent,
  ): Promise<AlertDecision> {
    const tier = computeAlertTier(earthquake, this.config);
    const state = await this.stateService.findStateFor(
      earthquake,
      this.config,
    );

    if (!state) {
      if (!tier) {
        return {
          shouldAlert: false,
          priority: 'medium',
          isUpdate: false,
          revision: 0,
        };
      }
      return {
        shouldAlert: true,
        priority: tier.priority,
        isUpdate: false,
        revision: 1,
      };
    }

    if (!tier) {
      // No longer alert-worthy (e.g. revised below threshold): stay quiet.
      return {
        shouldAlert: false,
        priority: state.priority,
        isUpdate: false,
        revision: state.revision,
      };
    }

    const deltaMagnitude = Math.abs(
      earthquake.magnitude - state.magnitude,
    );
    const levelChanged =
      (earthquake.alert ?? null) !== (state.alertLevel ?? null);
    const tierChanged = tier.priority !== state.priority;
    const proximityMatch = state.quakeId !== earthquake.id;

    const materialChange =
      deltaMagnitude >= this.config.revisionDeltaMagnitude ||
      levelChanged ||
      tierChanged;

    return {
      shouldAlert: materialChange,
      priority: tier.priority,
      // A proximity-matched event is a re-issue of something already
      // alerted under another id: never present it as a brand-new quake.
      isUpdate: proximityMatch || materialChange,
      revision: state.revision + 1,
    };
  }

  /** Persist alert state after successful delivery. */
  async commit(
    earthquake: EarthquakeEvent,
    decision: AlertDecision,
  ): Promise<void> {
    await this.stateService.record(
      earthquake,
      decision.priority,
      decision.revision,
    );
  }

  isEscalationWorthy(earthquake: EarthquakeEvent): boolean {
    return earthquake.magnitude >= this.config.escalationMinMagnitude;
  }

  escalationDelaysMs(): number[] {
    return this.config.escalationDelaysMs;
  }
}