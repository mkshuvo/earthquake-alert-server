import { Injectable, Logger } from '@nestjs/common';
import axios, { AxiosError } from 'axios';
import { DeviceRegistryService } from './device-registry.service';
import {
  AlertPriority,
  ExpoPushMessage,
  ExpoPushReceipt,
  ExpoPushResponse,
  PushFanoutResult,
  PushSendResult,
} from './push.types';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
/** Expo accepts at most 100 messages per request. */
const EXPO_CHUNK_SIZE = 100;
const EXPO_REQUEST_TIMEOUT_MS = 10_000;

export interface PushAlertInput {
  title: string;
  body: string;
  data: Record<string, unknown>;
  priority: AlertPriority;
}

/**
 * Structural network-error detection (axios errors carry isAxiosError=true
 * and no response). Checked structurally instead of via axios.isAxiosError
 * so behavior is identical under module mocking in tests.
 */
function isNetworkError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { isAxiosError?: boolean; response?: unknown };
  return candidate.isAxiosError === true && candidate.response === undefined;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(private readonly deviceRegistry: DeviceRegistryService) {}

  /**
   * Send raw Expo push messages in chunks of <=100, one retry on network
   * failure (no HTTP response). Receipts are aligned 1:1 with messages;
   * DeviceNotRegistered receipts deactivate the token, other errors are
   * recorded on the device document.
   */
  async send(messages: ExpoPushMessage[]): Promise<PushSendResult> {
    if (messages.length === 0) {
      return { accepted: 0, rejected: 0, invalidTokens: [] };
    }

    let accepted = 0;
    let rejected = 0;
    const invalidTokens: string[] = [];

    for (const chunk of this.chunk(messages)) {
      const receipts = await this.postWithRetry(chunk);
      chunk.forEach((message, index) => {
        const receipt: ExpoPushReceipt | undefined = receipts[index];
        if (!receipt) {
          rejected += 1;
          this.logger.warn(
            `Expo returned no receipt for message ${index} of chunk`,
          );
          return;
        }
        if (receipt.status === 'ok') {
          accepted += 1;
          return;
        }
        rejected += 1;
        const errorCode = receipt.details?.error;
        const detail = receipt.message ?? errorCode ?? 'unknown push error';
        if (errorCode === 'DeviceNotRegistered') {
          invalidTokens.push(message.to);
          this.deviceRegistry
            .markInactive(message.to, detail)
            .catch((err: unknown) =>
              this.logger.error(
                `Failed to deactivate unregistered token: ${this.errorMessage(err)}`,
              ),
            );
        } else {
          this.deviceRegistry
            .recordPushError(message.to, detail)
            .catch((err: unknown) =>
              this.logger.error(
                `Failed to record push error: ${this.errorMessage(err)}`,
              ),
            );
        }
      });
    }

    return { accepted, rejected, invalidTokens };
  }

  /**
   * Fan an alert out to every active registered device. critical/high map
   * to Expo 'high' priority (wakes the device); medium maps to 'normal'.
   */
  async sendAlert(input: PushAlertInput): Promise<PushFanoutResult> {
    const tokens = await this.deviceRegistry.getActiveTokens();
    if (tokens.length === 0) {
      return { devices: 0, accepted: 0, rejected: 0, invalidTokens: [] };
    }

    const messages: ExpoPushMessage[] = tokens.map((to) => ({
      to,
      priority: input.priority === 'medium' ? 'normal' : 'high',
      title: input.title,
      body: input.body,
      data: input.data,
      channelId: input.priority,
      sound: 'default',
    }));

    const result = await this.send(messages);
    return { ...result, devices: tokens.length };
  }

  private async postWithRetry(
    chunk: ExpoPushMessage[],
  ): Promise<ExpoPushReceipt[]> {
    try {
      return await this.postChunk(chunk);
    } catch (error) {
      if (isNetworkError(error)) {
        this.logger.warn(
          `Expo push network error (${this.errorMessage(error)}); retrying once`,
        );
        return this.postChunk(chunk);
      }
      throw error;
    }
  }

  private async postChunk(
    chunk: ExpoPushMessage[],
  ): Promise<ExpoPushReceipt[]> {
    const response = await axios.post<ExpoPushResponse>(
      EXPO_PUSH_URL,
      chunk,
      {
        timeout: EXPO_REQUEST_TIMEOUT_MS,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
      },
    );
    const data = response.data?.data;
    if (!data) {
      throw new Error('Malformed Expo push response: missing data field');
    }
    return Array.isArray(data) ? data : [data];
  }

  private chunk<T>(items: T[], size: number = EXPO_CHUNK_SIZE): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}