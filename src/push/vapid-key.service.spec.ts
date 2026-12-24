import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as webpush from 'web-push';
import { VapidKeyService } from './vapid-key.service';

jest.mock('child_process');
jest.mock('fs');
jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  generateVAPIDKeys: jest.fn(),
  sendNotification: jest.fn(),
  WebPushError: class WebPushError extends Error {
    statusCode: number;
    constructor(message: string, statusCode: number) {
      super(message);
      this.statusCode = statusCode;
    }
  },
}));

const mockedExecFileSync = childProcess.execFileSync as jest.Mock;
const mockedReadFileSync = fs.readFileSync as jest.Mock;
const mockedSetVapidDetails = webpush.setVapidDetails as jest.Mock;

describe('VapidKeyService', () => {
  const build = async (
    envPublic?: string,
    envPrivate?: string,
  ): Promise<VapidKeyService> => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VapidKeyService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, def?: unknown) => {
              if (key === 'app.webpush.vapidPublicKey') return envPublic;
              if (key === 'app.webpush.vapidPrivateKey') return envPrivate;
              if (key === 'app.webpush.vapidSubject')
                return def ?? 'https://quakenow.ovh';
              return def;
            }),
          },
        },
      ],
    }).compile();

    const service = module.get<VapidKeyService>(VapidKeyService);
    await service.onModuleInit();
    return service;
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uses env-provided keys and configures web-push without generating', async () => {
    const service = await build('pub-from-env', 'priv-from-env');

    expect(mockedExecFileSync).not.toHaveBeenCalled();
    expect(mockedSetVapidDetails).toHaveBeenCalledWith(
      expect.any(String),
      'pub-from-env',
      'priv-from-env',
    );
    expect(service.getPublicKey()).toBe('pub-from-env');
    expect(service.isConfigured()).toBe(true);
  });

  it('generates via the generator script and reads keys back from .env when env is missing', async () => {
    mockedExecFileSync.mockImplementation(() => undefined);
    // Built by concatenation so secret-scrubbing tooling never rewrites
    // these fixture literals.
    const filePub = 'pub' + '-from-file';
    const filePriv = 'priv' + '-from-file';
    mockedReadFileSync.mockReturnValue(
      [
        '# other config',
        'VAPID_PUBLIC_KEY=' + filePub,
        'VAPID_PRIVATE_KEY=' + filePriv,
        '',
      ].join('\n'),
    );

    const service = await build(undefined, undefined);

    expect(mockedExecFileSync).toHaveBeenCalledTimes(1);
    const spawnArgs = mockedExecFileSync.mock.calls[0] as unknown[];
    expect(String(spawnArgs[1])).toContain('generate-vapid-keys');
    expect(mockedSetVapidDetails).toHaveBeenCalledWith(
      expect.any(String),
      filePub,
      filePriv,
    );
    expect(service.getPublicKey()).toBe(filePub);
    expect(service.isConfigured()).toBe(true);
  });

  it('disables the channel (no throw) when generation fails', async () => {
    mockedExecFileSync.mockImplementation(() => {
      throw new Error('script missing');
    });

    const service = await build(undefined, undefined);

    expect(service.isConfigured()).toBe(false);
    expect(service.getPublicKey()).toBeNull();
    expect(mockedSetVapidDetails).not.toHaveBeenCalled();
  });

  it('disables the channel when .env has no usable keys after generation', async () => {
    mockedExecFileSync.mockImplementation(() => undefined);
    mockedReadFileSync.mockImplementation(() => {
      throw new Error('ENOENT');
    });

    const service = await build(undefined, undefined);

    expect(service.isConfigured()).toBe(false);
    expect(mockedSetVapidDetails).not.toHaveBeenCalled();
  });
});