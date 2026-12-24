import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { EarthquakeService } from './earthquake.service';
import { Earthquake } from './schemas/earthquake.schema';
import { EarthquakeGateway } from './gateways/earthquake.gateway';
import { ConfigService } from '@nestjs/config';
import { MqttService } from '../common/services/mqtt.service';
import { DRAGONFLY_APP_CLIENT } from '../common/providers/dragonfly-app-data.provider';

const mockPipeline = {
  set: jest.fn().mockReturnThis(),
  zadd: jest.fn().mockReturnThis(),
  zremrangebyrank: jest.fn().mockReturnThis(),
  exec: jest.fn().mockResolvedValue([]),
};

const mockDragonflyInstance = {
  get: jest.fn(),
  set: jest.fn(),
  mget: jest.fn(),
  zrevrange: jest.fn(),
  zrange: jest.fn(),
  zremrangebyscore: jest.fn().mockResolvedValue(0),
  zremrangebyrank: jest.fn().mockResolvedValue(0),
  zrem: jest.fn(),
  exists: jest.fn().mockResolvedValue(0),
  ping: jest.fn().mockResolvedValue('PONG'),
  pipeline: jest.fn().mockReturnValue(mockPipeline),
  status: 'ready',
};

describe('EarthquakeService', () => {
  let service: EarthquakeService;
  let model: any;

  const mockEarthquake = {
    properties: {
      place: 'Test Location',
      mag: 5.5,
      time: new Date().getTime(),
    },
    geometry: {
      coordinates: [0, 0, 10],
    },
  };

  const mockEarthquakeModel = {
    find: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    countDocuments: jest.fn(),
  };

  const mockConfigService = {
    get: jest.fn((key, defaultValue) => defaultValue),
  };

  const mockGateway = {
    server: {
      emit: jest.fn(),
    },
    getConnectedClientsCount: jest.fn().mockReturnValue(0),
  };

  const mockMqttService = {
    publish: jest.fn(),
    isConnected: jest.fn().mockReturnValue(true),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EarthquakeService,
        {
          provide: getModelToken(Earthquake.name),
          useValue: mockEarthquakeModel,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
        {
          provide: EarthquakeGateway,
          useValue: mockGateway,
        },
        {
          provide: MqttService,
          useValue: mockMqttService,
        },
        {
          provide: DRAGONFLY_APP_CLIENT,
          useValue: mockDragonflyInstance,
        },
      ],
    }).compile();

    service = module.get<EarthquakeService>(EarthquakeService);
    model = module.get(getModelToken(Earthquake.name));
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('search', () => {
    it('should return cached results if available', async () => {
      const query = { q: 'test' };
      const cachedResult = {
        data: [mockEarthquake],
        meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
      };
      mockDragonflyInstance.get.mockResolvedValue(JSON.stringify(cachedResult));

      const result = await service.search(query);

      expect(result).toEqual(cachedResult);
      expect(mockDragonflyInstance.get).toHaveBeenCalled();
      expect(model.find).not.toHaveBeenCalled();
    });

    it('should fetch from db if cache miss', async () => {
      const query = { q: 'test', page: 1, limit: 10 };
      mockDragonflyInstance.get.mockResolvedValue(null);

      model.find.mockReturnThis();
      model.sort.mockReturnThis();
      model.skip.mockReturnThis();
      model.limit.mockResolvedValue([mockEarthquake]);
      model.countDocuments.mockResolvedValue(1);

      const result = await service.search(query);

      expect(result.data[0]?.magnitude).toBe(mockEarthquake.properties.mag);
      expect(result.data[0]?.location.place).toBe(
        mockEarthquake.properties.place,
      );
      expect(result.data[0]?.depth).toBe(
        mockEarthquake.geometry.coordinates[2],
      );
      expect(result.meta.total).toBe(1);
      expect(model.find).toHaveBeenCalled();
      expect(mockDragonflyInstance.set).toHaveBeenCalled();
    });

    it('should apply filters correctly', async () => {
      const query = {
        q: 'Japan',
        minDepth: 10,
        maxDepth: 50,
        minMagnitude: 5,
        maxMagnitude: 7,
        sortBy: 'magnitude' as const,
        order: 'desc' as const,
      };

      mockDragonflyInstance.get.mockResolvedValue(null);
      model.limit.mockResolvedValue([]);
      model.countDocuments.mockResolvedValue(0);

      await service.search(query);

      const filterArg = model.find.mock.calls[0][0];
      expect(filterArg['properties.place']).toBeDefined();
      expect(filterArg['geometry.coordinates.2']).toEqual({
        $gte: 10,
        $lte: 50,
      });
      expect(filterArg['properties.mag']).toEqual({ $gte: 5, $lte: 7 });

      const sortArg = model.sort.mock.calls[0][0];
      expect(sortArg['properties.mag']).toBe(-1);
    });
  });

  describe('findAll', () => {
    const cacheEntry = (id: string, hoursAgo: number) => ({
      id,
      magnitude: 4.2,
      location: { latitude: 0, longitude: 0, place: `Place ${id}` },
      depth: 10,
      timestamp: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
      url: '',
      alert: null,
      tsunami: 0,
      processed: false,
      notificationSent: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    it('should return cache results sorted newest-first by occurrence time', async () => {
      // The ZSET is scored by write time, so ids come back in an order
      // that is arbitrary relative to earthquake occurrence time.
      mockDragonflyInstance.zrevrange.mockResolvedValue(['mid', 'old', 'new']);
      const entries: Record<string, any> = {
        old: cacheEntry('old', 3),
        mid: cacheEntry('mid', 2),
        new: cacheEntry('new', 1),
      };
      mockDragonflyInstance.mget.mockImplementation((...keys: string[]) =>
        Promise.resolve(
          keys.map((key) =>
            JSON.stringify(entries[key.replace('eq:data:', '')]),
          ),
        ),
      );

      const result = await service.findAll({ limit: 10 });

      expect(result.map((e) => e.id)).toEqual(['new', 'mid', 'old']);
      const times = result.map((e) => new Date(e.timestamp).getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('should fall back to MongoDB sorted by occurrence time descending', async () => {
      mockDragonflyInstance.zrevrange.mockResolvedValue([]);
      model.limit.mockReturnThis();
      model.skip.mockResolvedValue([]);

      await service.findAll({ limit: 10 });

      expect(model.sort).toHaveBeenCalledWith({ 'properties.time': -1 });
    });
  });

  describe('ZSET score contract (event time)', () => {
    it('saveToDragonfly scores ZADD by event time, not write time', async () => {
      const eventTime = Date.now() - 5 * 3_600_000;
      const event = {
        id: 'scored-1',
        magnitude: 4.2,
        location: { latitude: 0, longitude: 0, place: 'Test' },
        depth: 10,
        timestamp: new Date(eventTime),
        url: '',
        alert: null,
        tsunami: 0,
        processed: false,
        notificationSent: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      await (service as any).saveToDragonfly(event);

      expect(mockPipeline.zadd).toHaveBeenCalledWith(
        'eq:ids:bytime',
        eventTime,
        'scored-1',
      );
    });

    it('warmer scores every ZADD by event time', async () => {
      const t1 = Date.now() - 60_000; // newer
      const t2 = Date.now() - 2 * 3_600_000; // older
      const docs = [
        {
          id: 'new',
          properties: { mag: 4.1, time: t1, place: 'New' },
          geometry: { coordinates: [0, 0, 10] },
        },
        {
          id: 'old',
          properties: { mag: 4.2, time: t2, place: 'Old' },
          geometry: { coordinates: [0, 0, 10] },
        },
      ];
      const cursor: any = {
        lean: () => cursor,
        [Symbol.asyncIterator]: () => {
          let i = 0;
          return {
            next: () =>
              Promise.resolve(
                i < docs.length
                  ? { value: docs[i++], done: false }
                  : { value: undefined, done: true },
              ),
          };
        },
      };
      model.limit.mockReturnValue(cursor);

      await service.warmCacheFromMongo();

      expect(mockPipeline.zadd.mock.calls).toEqual([
        ['eq:ids:bytime', t1, 'new'],
        ['eq:ids:bytime', t2, 'old'],
      ]);
    });

    it('cleanup prunes the index at the warmer lookback boundary', async () => {
      mockDragonflyInstance.zrange.mockResolvedValue([]);
      const before = Date.now();

      await service.cleanupStaleData();

      const call = mockDragonflyInstance.zremrangebyscore.mock.calls[0];
      expect(call[0]).toBe('eq:ids:bytime');
      expect(call[1]).toBe('-inf');
      // Default lookback is 24h (mockConfigService returns defaults).
      expect(call[2]).toBeGreaterThanOrEqual(before - 24 * 3_600_000 - 5_000);
      expect(call[2]).toBeLessThanOrEqual(Date.now() - 24 * 3_600_000 + 5_000);
    });
  });

  describe('getHealthCheck', () => {
    it('should report dragonfly as connected when ping returns PONG', async () => {
      const result = await service.getHealthCheck();
      expect(result.details.dragonfly).toBe('connected');
      expect(result.details.dragonflyLatencyMs).toBeGreaterThanOrEqual(0);
    });
  });

  describe('getLatestEarthquakeTime', () => {
    it('should return timestamp of most recent earthquake', async () => {
      const time = 1788925564016;
      model.findOne = jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue({ properties: { time } }),
          }),
        }),
      });

      const result = await service.getLatestEarthquakeTime();
      expect(result).toBe(time);
    });

    it('should return null if no records found', async () => {
      model.findOne = jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(null),
          }),
        }),
      });

      const result = await service.getLatestEarthquakeTime();
      expect(result).toBeNull();
    });
  });
});
