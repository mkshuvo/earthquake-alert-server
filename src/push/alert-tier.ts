import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';
import { AlertPriority } from './push.types';

/**
 * Pure two-tier alerting rules (no DI, no I/O) so the tier logic is
 * unit-testable in isolation and shared by the dispatcher.
 *
 * Tier rules (per ALERTING-PLAN.md §3 P2, approved by owner):
 *  - tsunami flag set (and tsunamiAlwaysAlert) -> critical, any magnitude
 *  - local BD bounding-box hit with mag >= localTierMinMagnitude, OR
 *    mag >= HIGH_PRIORITY_MIN_MAGNITUDE (5.0)            -> high
 *  - mag >= globalMinMagnitude (4.0)                     -> medium
 *  - otherwise                                           -> no alert
 */

export interface LocalTierBBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface AlertingConfig {
  localTierEnabled: boolean;
  localTierMinMagnitude: number;
  localTierBBox: LocalTierBBox;
  globalMinMagnitude: number;
  tsunamiAlwaysAlert: boolean;
  /** Re-alert when |Δmag| since the last alert is at least this much. */
  revisionDeltaMagnitude: number;
  /** Proximity-match window for USGS id churn (same place + time). */
  proximityWindowMs: number;
  /** Magnitude at which delayed escalation repeats are scheduled. */
  escalationMinMagnitude: number;
  /** Delayed escalation repeat offsets, ms after the first alert. */
  escalationDelaysMs: number[];
}

/** Mag at/above which any quake anywhere is 'high' priority. */
export const HIGH_PRIORITY_MIN_MAGNITUDE = 5;

export const DEFAULT_ALERTING_CONFIG: AlertingConfig = {
  localTierEnabled: true,
  localTierMinMagnitude: 2.5,
  localTierBBox: { minLat: 20.5, maxLat: 26.5, minLon: 88, maxLon: 93 },
  globalMinMagnitude: 4.0,
  tsunamiAlwaysAlert: true,
  revisionDeltaMagnitude: 0.3,
  proximityWindowMs: 30 * 60 * 1000,
  escalationMinMagnitude: 6,
  escalationDelaysMs: [10 * 60 * 1000, 30 * 60 * 1000],
};

export function isWithinLocalTier(
  location: EarthquakeEvent['location'],
  bbox: LocalTierBBox,
): boolean {
  return (
    location.latitude >= bbox.minLat &&
    location.latitude <= bbox.maxLat &&
    location.longitude >= bbox.minLon &&
    location.longitude <= bbox.maxLon
  );
}

export function computeAlertTier(
  earthquake: EarthquakeEvent,
  config: AlertingConfig,
): { priority: AlertPriority } | null {
  if (config.tsunamiAlwaysAlert && earthquake.tsunami) {
    return { priority: 'critical' };
  }

  const localHit =
    config.localTierEnabled &&
    isWithinLocalTier(earthquake.location, config.localTierBBox) &&
    earthquake.magnitude >= config.localTierMinMagnitude;

  if (
    localHit ||
    earthquake.magnitude >= HIGH_PRIORITY_MIN_MAGNITUDE
  ) {
    return { priority: 'high' };
  }

  if (earthquake.magnitude >= config.globalMinMagnitude) {
    return { priority: 'medium' };
  }

  return null;
}