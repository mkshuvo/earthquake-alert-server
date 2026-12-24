import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AlertDispatcherService } from './alert-dispatcher.service';
import { AlertStateService } from './alert-state.service';
import { DEFAULT_ALERTING_CONFIG } from './alert-tier';
import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';

const BD_BOX = DEFAULT_ALERTING_CONFIG.localTierBBox;

const makeEvent = (overrides: Partial<EarthquakeEvent> = {}): EarthquakeEvent => ({
  id: 'usgs1',
  magnitude: 4.5,
  location: { latitude: 35, longitude: 140, place: 'Japan region' },
  depth: 10,
  timestamp: new Date('2026-12-24T00:00:00.000Z'),
  url: '',
  alert: null,
  tsunami: 0,
  processed: false,
  notificationSent: false,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
});

describe('AlertDispatcherService', () => {
  let service: AlertDispatcherService;
  let stateService: {
    findStateFor: jest.Mock;
    record: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    stateService = {
      findStateFor: jest.fn().mockResolvedValue(null),
      record: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AlertDispatcherService,
        { provide: AlertStateService, useValue: stateService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, def?: unknown) => def),
          },
        },
      ],
    }).compile();

    service = module.get<AlertDispatcherService>(AlertDispatcherService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('decide — tier rules', () => {
    it('alerts medium for a global M>=4.0 quake', async () => {
      const decision = await service.decide(makeEvent({ magnitude: 4.0 }));

      expect(decision).toEqual({
        shouldAlert: true,
        priority: 'medium',
        isUpdate: false,
        revision: 1,
      });
    });

    it('does not alert below global threshold outside the local tier', async () => {
      const decision = await service.decide(makeEvent({ magnitude: 3.9 }));

      expect(decision.shouldAlert).toBe(false);
    });

    it('alerts high for M>=5.0 anywhere in the world', async () => {
      const decision = await service.decide(makeEvent({ magnitude: 5.0 }));

      expect(decision.priority).toBe('high');
    });

    it('maps a non-tsunami M>=7.0 quake to high per the tier rules', async () => {
      const decision = await service.decide(makeEvent({ magnitude: 7.0 }));

      expect(decision.priority).toBe('high');
    });

    it('alerts on a tsunami flag regardless of magnitude', async () => {
      const decision = await service.decide(
        makeEvent({ magnitude: 3.1, tsunami: 1 }),
      );

      expect(decision.shouldAlert).toBe(true);
      expect(decision.priority).toBe('critical');
    });

    it('alerts high for a local-tier (Bangladesh box) M>=2.5 quake', async () => {
      const decision = await service.decide(
        makeEvent({
          magnitude: 2.5,
          location: {
            latitude: 24.0,
            longitude: 90.0,
            place: 'Sylhet, Bangladesh',
          },
        }),
      );

      expect(decision.shouldAlert).toBe(true);
      expect(decision.priority).toBe('high');
    });

    it('does not alert for a sub-threshold quake outside the local box', async () => {
      const decision = await service.decide(
        makeEvent({
          magnitude: 2.4,
          location: {
            latitude: BD_BOX.minLat + 0.1,
            longitude: BD_BOX.minLon + 0.1,
            place: 'Edge of box',
          },
        }),
      );

      expect(decision.shouldAlert).toBe(false);
    });

    it('does not alert for a local-box quake below the local minimum magnitude', async () => {
      const decision = await service.decide(
        makeEvent({
          magnitude: 2.4,
          location: {
            latitude: 24.0,
            longitude: 90.0,
            place: 'Sylhet, Bangladesh',
          },
        }),
      );

      expect(decision.shouldAlert).toBe(false);
    });

    it('treats a quake on the box boundary as local', async () => {
      const decision = await service.decide(
        makeEvent({
          magnitude: 2.5,
          location: {
            latitude: BD_BOX.maxLat,
            longitude: BD_BOX.maxLon,
            place: 'Corner',
          },
        }),
      );

      expect(decision.shouldAlert).toBe(true);
    });
  });

  describe('decide — revision re-alerts', () => {
    it('marks an UPDATE when |Δmag| >= 0.3 versus the recorded state', async () => {
      stateService.findStateFor.mockResolvedValue({
        quakeId: 'usgs1',
        place: 'Japan region',
        eventTime: Date.parse('2026-12-24T00:00:00.000Z'),
        magnitude: 4.5,
        alertLevel: null,
        priority: 'medium',
        revision: 1,
        lastAlertedAt: Date.now() - 60_000,
      });

      const decision = await service.decide(makeEvent({ magnitude: 4.9 }));

      expect(decision.isUpdate).toBe(true);
      expect(decision.revision).toBe(2);
    });

    it('does not re-alert when the magnitude change is below the revision threshold', async () => {
      stateService.findStateFor.mockResolvedValue({
        quakeId: 'usgs1',
        place: 'Japan region',
        eventTime: Date.parse('2026-12-24T00:00:00.000Z'),
        magnitude: 4.5,
        alertLevel: null,
        priority: 'medium',
        revision: 1,
        lastAlertedAt: Date.now() - 60_000,
      });

      const decision = await service.decide(makeEvent({ magnitude: 4.6 }));

      expect(decision.shouldAlert).toBe(false);
      expect(decision.isUpdate).toBe(false);
    });

    it('marks an UPDATE when the alert level changed even with a tiny Δmag', async () => {
      stateService.findStateFor.mockResolvedValue({
        quakeId: 'usgs1',
        place: 'Japan region',
        eventTime: Date.parse('2026-12-24T00:00:00.000Z'),
        magnitude: 4.5,
        alertLevel: 'green',
        priority: 'medium',
        revision: 1,
        lastAlertedAt: Date.now() - 60_000,
      });

      const decision = await service.decide(
        makeEvent({ magnitude: 4.52, alert: 'yellow' }),
      );

      expect(decision.isUpdate).toBe(true);
      expect(decision.shouldAlert).toBe(true);
    });

    it('marks an UPDATE when the priority tier changed', async () => {
      stateService.findStateFor.mockResolvedValue({
        quakeId: 'usgs1',
        place: 'Japan region',
        eventTime: Date.parse('2026-12-24T00:00:00.000Z'),
        magnitude: 4.5,
        alertLevel: null,
        priority: 'medium',
        revision: 1,
        lastAlertedAt: Date.now() - 60_000,
      });

      const decision = await service.decide(makeEvent({ magnitude: 5.1 }));

      expect(decision.isUpdate).toBe(true);
      expect(decision.priority).toBe('high');
    });

    it('treats a proximity-matched quake (new id, same event) as an update, not new', async () => {
      stateService.findStateFor.mockResolvedValue({
        quakeId: 'usgs-old-id',
        place: 'Japan region',
        eventTime: Date.parse('2026-12-24T00:00:00.000Z'),
        magnitude: 4.5,
        alertLevel: null,
        priority: 'medium',
        revision: 1,
        lastAlertedAt: Date.now() - 60_000,
      });

      const decision = await service.decide(
        makeEvent({ id: 'usgs-new-id', magnitude: 4.55 }),
      );

      expect(decision.isUpdate).toBe(true);
      expect(decision.shouldAlert).toBe(false); // Δmag 0.05 < 0.3 → no re-alert
    });

    it('commit records state with the decided priority and revision', async () => {
      const decision = await service.decide(makeEvent({ magnitude: 4.5 }));
      expect(stateService.record).not.toHaveBeenCalled();

      await service.commit(
        makeEvent({ magnitude: 4.5 }),
        decision,
      );

      expect(stateService.record).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'usgs1' }),
        'medium',
        1,
      );
    });

    it('decide alone never records state', async () => {
      await service.decide(makeEvent({ magnitude: 4.5 }));

      expect(stateService.record).not.toHaveBeenCalled();
    });
  });

  describe('escalation', () => {
    it('reports escalation due for M>=6', () => {
      expect(service.isEscalationWorthy(makeEvent({ magnitude: 6.0 }))).toBe(
        true,
      );
      expect(
        service.isEscalationWorthy(makeEvent({ magnitude: 5.9 })),
      ).toBe(false);
    });

    it('escalation delays are +10min and +30min', () => {
      expect(service.escalationDelaysMs()).toEqual([
        10 * 60 * 1000,
        30 * 60 * 1000,
      ]);
    });
  });
});