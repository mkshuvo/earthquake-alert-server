import {
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import * as path from 'path';
import * as webpush from 'web-push';

/**
 * Resolves the STABLE VAPID keypair used for web-push:
 *  1. env/config (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY via .env or compose)
 *  2. otherwise runs scripts/generate-vapid-keys.js (umask 077, mode 0600)
 *     and reads the keys back from .env.
 *
 * If neither path yields keys, the web-push channel is disabled (logged,
 * never thrown) so the rest of the alerting pipeline keeps working.
 * Key material is never logged.
 */
@Injectable()
export class VapidKeyService implements OnModuleInit {
  private readonly logger = new Logger(VapidKeyService.name);
  private publicKey: string | null = null;
  private configured = false;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    this.resolveKeys();
  }

  getPublicKey(): string | null {
    return this.publicKey;
  }

  isConfigured(): boolean {
    return this.configured;
  }

  private resolveKeys(): void {
    let publicKey = this.configService.get<string>(
      'app.webpush.vapidPublicKey',
    );
    let privateKey = this.configService.get<string>(
      'app.webpush.vapidPrivateKey',
    );

    if (!publicKey || !privateKey) {
      const generated = this.generateAndReadFromEnvFile();
      publicKey = publicKey ?? generated?.publicKey;
      privateKey = privateKey ?? generated?.privateKey;
    }

    if (!publicKey || !privateKey) {
      this.logger.error(
        'VAPID keys unavailable — web-push channel DISABLED (expo push and MQTT still active). Set VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY or run scripts/generate-vapid-keys.js',
      );
      return;
    }

    const subject = this.configService.get<string>(
      'app.webpush.vapidSubject',
      'https://quakenow.ovh',
    );
    webpush.setVapidDetails(subject, publicKey, privateKey);
    this.publicKey = publicKey;
    this.configured = true;
    this.logger.log('Web-push VAPID keys configured');
  }

  /**
   * Runs the generator script (which persists keys to .env under umask
   * 077) and parses them back. Returns null on any failure — the caller
   * disables the channel instead of crashing boot.
   */
  private generateAndReadFromEnvFile(): {
    publicKey: string;
    privateKey: string;
  } | null {
    try {
      const scriptPath = path.join(
        __dirname,
        '..',
        '..',
        'scripts',
        'generate-vapid-keys.js',
      );
      execFileSync(process.execPath, [scriptPath], {
        cwd: process.cwd(),
        stdio: 'ignore',
        timeout: 30_000,
      });

      const content = readFileSync(path.join(process.cwd(), '.env'), 'utf8');
      const publicKey = this.parseKey(content, 'VAPID_PUBLIC_KEY');
      const privateKey = this.parseKey(content, 'VAPID_PRIVATE_KEY');
      if (publicKey && privateKey) {
        this.logger.log('Generated VAPID keypair via scripts/generate-vapid-keys.js');
        return { publicKey, privateKey };
      }
      this.logger.error(
        'VAPID generator ran but .env contains no usable keypair',
      );
      return null;
    } catch (error) {
      this.logger.error(
        `VAPID key generation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private parseKey(content: string, name: string): string | null {
    const match = content.match(new RegExp(`^${name}=(\\S+)`, 'm'));
    return match?.[1] ?? null;
  }
}