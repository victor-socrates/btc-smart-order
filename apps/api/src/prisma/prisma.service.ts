import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma 连接为「尽力而为」：本地未起 Postgres 时只告警，不影响行情接口。
 * 后续接入自选/提醒等持久化功能时，把业务查询放在这里的客户端上即可。
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  private connected = false;

  get isConnected() {
    return this.connected;
  }

  async onModuleInit() {
    try {
      await this.$connect();
      this.connected = true;
    } catch (error) {
      this.connected = false;
      this.logger.warn(
        `数据库连接失败（行情接口不受影响）：${(error as Error).message}`,
      );
    }
  }

  async onModuleDestroy() {
    if (!this.connected) return;
    await this.$disconnect();
  }
}
