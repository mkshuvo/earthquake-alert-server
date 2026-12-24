import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { AlertStateService } from './alert-state.service';
import { AlertState } from './schemas/alert-state.schema';
import { EarthquakeEvent } from '../earthquake/schemas/earthquake.schema';
import { DEFAULT_ALERTING_CONFIG } from './alert-tier';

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

describe('AlertStateService', () => {
  let service: AlertStateService;
  let model: {
    findOne: jest.Mock;
    find: jest.Mock;
    findOneAndUpdate: jest.Mock;
  };

  const leanChain = <T>(value: T) => ({ lean: jest.fn().mockResolvedValue(value) });

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-24T00:10:00.000Z'));

    model = {
      findOne: jest.fn().mockReturnValue(leanChain(null)),
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue(leanChain([])),
        }),
      }),
      findOneAndUpdate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AlertStateService,
        { provide: getModelToken(AlertState.name), useValue: model },
      ],
    }).compile();

    service = module.get<AlertStateService>(AlertStateService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('findStateFor', () => {
    it('returns the exact-id state when present', async () => {
      const state = {
        quakeId: 'usgs1',
        place: 'Japan region',
        eventTime: Date.parse('2026-12-24T00:00:00.000Z'),
        magnitude: 4.5,
        alertLevel: null,
        priority: 'medium' as const,
        revision: 2,
        lastAlertedAt: Date.now(),
      };
      model.findOne.mockReturnValue(leanChain(state));

      const found = await service.findStateFor(makeEvent(), DEFAULT_ALERTING_CONFIG);

      expect(found).toEqual(state);
      expect(model.findOne).toHaveBeenCalledWith({ quakeId: 'usgs1' });
      expect(model.find).not.toHaveBeenCalled();
    });

    it('proximity-matches by place + time when the id changed', async () => {
      const candidate = {
        quakeId: 'usgs-old-id',
        place: 'Japan region',
        eventTime: Date.parse('2026-12-24T00:02:00.000Z'),
        magnitude: 4.4,
        alertLevel: null,
        priority: 'medium' as const,
        revision: 1,
        lastAlertedAt: Date.now() - 60_000,
      };
      model.findOne.mockReturnValue(leanChain(null));
      model.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue(leanChain([candidate])),
        }),
      });

      const found = await service.findStateFor(
        makeEvent({ id: 'usgs-new-id', timestamp: new Date('2026-12-24T00:03:00.000Z') }),
        DEFAULT_ALERTING_CONFIG,
      );

      expect(found?.quakeId).toBe('usgs-old-id');
      expect(model.find).toHaveBeenCalledWith(
        expect.objectContaining({ place: 'Japan region' }),
      );
    });

    it('does not proximity-match candidates outside the time window', async () => {
      const stale = {
        quakeId: 'usgs-old-id',
        place: 'Japan region',
        // 2 hours earlier — far outside the 30-minute proximity window.
        eventTime: Date.parse('2026-12-23T22:00:00.000Z'),
        magnitude: 4.4,
        alertLevel: null,
        priority: 'medium' as const,
        revision: 1,
        lastAlertedAt: Date.now() - 7_200_000,
      };
      model.findOne.mockReturnValue(leanChain(null));
      model.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue(leanChain([stale])),
        }),
      });

      const found = await service.findStateFor(makeEvent(), DEFAULT_ALERTING_CONFIG);

      expect(found).toBeNull();
    });

    it('returns null when neither exact nor proximity match exists', async () => {
      const found = await service.findStateFor(makeEvent(), DEFAULT_ALERTING_CONFIG);
      expect(found).toBeNull();
    });
  });

  describe('record', () => {
    it('upserts the state document with UTC-ms timestamps', async () => {
      const event = makeEvent();

      await service.record(event, 'high', 3);

      expect(model.findOneAndUpdate).toHaveBeenCalledWith(
        { quakeId: 'usgs1' },
        {
          $set: {
            quakeId: 'usgs1',
            place: 'Japan region',
            eventTime: Date.parse('2026-12-24T00:00:00.000Z'),
            magnitude: 4.5,
            alertLevel: null,
            priority: 'high',
            revision: 3,
            lastAlertedAt: Date.now(),
          },
        },
        { upsert: true },
      );
    });
  });
});