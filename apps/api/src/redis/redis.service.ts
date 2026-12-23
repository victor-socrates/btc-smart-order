import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import Redis from 'ioredis';

/**
 * Redis 作为 L2 共享缓存（跨进程/重启复用）：
 * - 连接失败时所有读写静默降级为 null/no-op，业务回退到 Postgres 或交易所；
 * - 不阻塞请求：关闭离线队列，设置短连接超时。
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;
  private connected = false;

  get isReady(): boolean {
    return this.connected && this.client !== null;
  }

  async onModuleInit() {
    const url = process.env.REDIS_URL?.trim() || 'redis://127.0.0.1:6379';
    const client = new Redis(url, {
      lazyConnect: true,
      connectTimeout: 1_500,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (times) => Math.min(times * 200, 2_000),
    });
    this.client = client;
    client.on('ready', () => {
      this.connected = true;
    });
    client.on('error', (error) => {
      if (this.connected) {
        this.logger.warn(`Redis 连接异常：${error.message}`);
      }
      this.connected = false;
    });
    client.on('close', () => {
      this.connected = false;
    });

    try {
      await client.connect();
      this.connected = true;
      this.logger.log(`Redis 已连接：${url}`);
    } catch (error) {
      this.connected = false;
      this.logger.warn(
        `Redis 连接失败（缓存降级为仅数据库）：${(error as Error).message}`,
      );
    }
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (!this.isReady || !this.client) return null;
    try {
      const raw = await this.client.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch (error) {
      this.logger.warn(`Redis 读取失败（${key}）：${(error as Error).message}`);
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (!this.isReady || !this.client) return;
    try {
      await this.client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      this.logger.warn(`Redis 写入失败（${key}）：${(error as Error).message}`);
    }
  }

  async onModuleDestroy() {
    if (!this.client) return;
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
    this.client = null;
    this.connected = false;
  }
}
