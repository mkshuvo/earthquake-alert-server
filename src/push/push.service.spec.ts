import { Test, TestingModule } from '@nestjs/testing';
import { AxiosError } from 'axios';
import axios from 'axios';
import { PushService } from './push.service';
import { DeviceRegistryService } from './device-registry.service';
import { ExpoPushMessage } from './push.types';

jest.mock('axios');
const mockedPost = axios.post as jest.Mock;

const makeMessages = (count: number): ExpoPushMessage[] =>
  Array.from({ length: count }, (_, i) => ({
    to: `ExponentPushToken[token${i}]`,
    title: 't',
    body: 'b',
  }));

const networkError = (): AxiosError => {
  const err = new Error('socket hang up') as AxiosError;
  (err as AxiosError & { isAxiosError: boolean }).isAxiosError = true;
  return err;
};

const httpError = (): AxiosError => {
  const err = new Error('request failed with status code 400') as AxiosError;
  (err as AxiosError & { isAxiosError: boolean }).isAxiosError = true;
  Object.defineProperty(err, 'response', {
    value: { status: 400, data: {}, statusText: 'Bad Request', headers: {}, config: {} },
    enumerable: true,
  });
  return err;
};

describe('PushService', () => {
  let service: PushService;
  let mockRegistry: {
    markInactive: jest.Mock;
    recordPushError: jest.Mock;
    getActiveTokens: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockRegistry = {
      markInactive: jest.fn().mockResolvedValue(undefined),
      recordPushError: jest.fn().mockResolvedValue(undefined),
      getActiveTokens: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PushService,
        { provide: DeviceRegistryService, useValue: mockRegistry },
      ],
    }).compile();

    service = module.get<PushService>(PushService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('send', () => {
    it('returns zeroed result for an empty message list without calling Expo', async () => {
      const result = await service.send([]);
      expect(result).toEqual({
        accepted: 0,
        rejected: 0,
        invalidTokens: [],
      });
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('chunks messages into batches of at most 100', async () => {
      mockedPost.mockResolvedValue({
        data: { data: Array.from({ length: 150 }, () => ({ status: 'ok' })) },
      });

      await service.send(makeMessages(150));

      expect(mockedPost).toHaveBeenCalledTimes(2);
      const firstBatch = mockedPost.mock.calls[0]?.[1] as ExpoPushMessage[];
      const secondBatch = mockedPost.mock.calls[1]?.[1] as ExpoPushMessage[];
      expect(firstBatch).toHaveLength(100);
      expect(secondBatch).toHaveLength(50);
    });

    it('posts to the Expo push endpoint with a JSON array body', async () => {
      mockedPost.mockResolvedValue({ data: { data: [{ status: 'ok' }] } });

      await service.send([makeMessages(1)[0]!]);

      expect(mockedPost).toHaveBeenCalledWith(
        'https://exp.host/--/api/v2/push/send',
        [expect.objectContaining({ to: 'ExponentPushToken[token0]' })],
        expect.objectContaining({ timeout: expect.any(Number) }),
      );
    });

    it('counts ok receipts as accepted', async () => {
      mockedPost.mockResolvedValue({
        data: {
          data: [
            { status: 'ok', id: 'exp-push-id-1' },
            { status: 'ok', id: 'exp-push-id-2' },
          ],
        },
      });

      const result = await service.send(makeMessages(2));

      expect(result.accepted).toBe(2);
      expect(result.rejected).toBe(0);
    });

    it('deactivates tokens whose receipt is DeviceNotRegistered', async () => {
      mockedPost.mockResolvedValue({
        data: {
          data: [
            { status: 'ok' },
            {
              status: 'error',
              message: 'not a registered recipient',
              details: { error: 'DeviceNotRegistered' },
            },
          ],
        },
      });

      const result = await service.send(makeMessages(2));

      expect(result.rejected).toBe(1);
      expect(result.invalidTokens).toEqual(['ExponentPushToken[token1]']);
      await Promise.resolve();
      expect(mockRegistry.markInactive).toHaveBeenCalledWith(
        'ExponentPushToken[token1]',
        expect.any(String),
      );
    });

    it('records other receipt errors as push errors without deactivating', async () => {
      mockedPost.mockResolvedValue({
        data: {
          data: [
            {
              status: 'error',
              message: 'something went wrong',
              details: { error: 'InternalError' },
            },
          ],
        },
      });

      const result = await service.send(makeMessages(1));

      expect(result.rejected).toBe(1);
      expect(result.invalidTokens).toEqual([]);
      expect(mockRegistry.markInactive).not.toHaveBeenCalled();
      await Promise.resolve();
      expect(mockRegistry.recordPushError).toHaveBeenCalled();
    });

    it('retries once on a network failure and succeeds', async () => {
      mockedPost
        .mockRejectedValueOnce(networkError())
        .mockResolvedValueOnce({ data: { data: [{ status: 'ok' }] } });

      const result = await service.send(makeMessages(1));

      expect(mockedPost).toHaveBeenCalledTimes(2);
      expect(result.accepted).toBe(1);
    });

    it('throws after the single retry also fails on network error', async () => {
      mockedPost
        .mockRejectedValueOnce(networkError())
        .mockRejectedValueOnce(networkError());

      await expect(service.send(makeMessages(1))).rejects.toThrow();
      expect(mockedPost).toHaveBeenCalledTimes(2);
    });

    it('does not retry on an HTTP error response (4xx/5xx)', async () => {
      mockedPost.mockRejectedValue(httpError());

      await expect(service.send(makeMessages(1))).rejects.toThrow();
      expect(mockedPost).toHaveBeenCalledTimes(1);
    });

    it('throws on a malformed Expo response', async () => {
      mockedPost.mockResolvedValue({ data: {} });

      await expect(service.send(makeMessages(1))).rejects.toThrow();
    });
  });

  describe('sendAlert', () => {
    it('sends nothing when there are no active devices', async () => {
      mockRegistry.getActiveTokens.mockResolvedValue([]);

      const result = await service.sendAlert({
        title: 't',
        body: 'b',
        data: { id: 'q1' },
        priority: 'medium',
      });

      expect(result).toEqual({
        devices: 0,
        accepted: 0,
        rejected: 0,
        invalidTokens: [],
      });
      expect(mockedPost).not.toHaveBeenCalled();
    });

    it('fans out to every active token with channel, sound and priority mapping', async () => {
      mockRegistry.getActiveTokens.mockResolvedValue([
        'ExponentPushToken[a]',
        'ExponentPushToken[b]',
      ]);
      mockedPost.mockResolvedValue({
        data: { data: [{ status: 'ok' }, { status: 'ok' }] },
      });

      const result = await service.sendAlert({
        title: '🌍 M4.2',
        body: 'Hindu Kush',
        data: { id: 'q1' },
        priority: 'critical',
      });

      expect(mockedPost).toHaveBeenCalledTimes(1);
      const sent = mockedPost.mock.calls[0]?.[1] as ExpoPushMessage[];
      expect(sent).toHaveLength(2);
      expect(sent[0]).toMatchObject({
        to: 'ExponentPushToken[a]',
        priority: 'high',
        channelId: 'critical',
        sound: 'default',
        title: '🌍 M4.2',
      });
      expect(result.devices).toBe(2);
      expect(result.accepted).toBe(2);
    });

    it('maps medium priority to Expo normal priority', async () => {
      mockRegistry.getActiveTokens.mockResolvedValue(['ExponentPushToken[a]']);
      mockedPost.mockResolvedValue({ data: { data: [{ status: 'ok' }] } });

      await service.sendAlert({
        title: 't',
        body: 'b',
        data: {},
        priority: 'medium',
      });

      const sent = mockedPost.mock.calls[0]?.[1] as ExpoPushMessage[];
      expect(sent[0]?.priority).toBe('normal');
      expect(sent[0]?.channelId).toBe('medium');
    });
  });
});