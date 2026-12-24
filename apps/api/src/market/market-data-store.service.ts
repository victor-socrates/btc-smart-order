import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { Candle, Timeframe } from './types';

export interface StoredFundingPoint {
  ts: number;
  rate: number;
  source: string;
}

export interface StoredMetricPoint {
  ts: number;
  value: number;
  label: string | null;
  source: string;
}

const BATCH_SIZE = 1000;

@Injectable()
export class MarketDataStoreService {
  private readonly logger = new Logger(MarketDataStoreService.name);

  constructor(private readonly prisma: PrismaService) {}

  get available(): boolean {
    return this.prisma.isConnected;
  }

  async loadCandles(
    symbol: string,
    timeframe: Timeframe,
    fromMs: number,
    toMs?: number,
  ): Promise<Candle[] | null> {
    if (!this.available) return null;
    try {
      const rows = await this.prisma.marketCandle.findMany({
        where: {
          symbol,
          timeframe,
          ts: {
            gte: new Date(fromMs),
            ...(toMs !== undefined ? { lte: new Date(toMs) } : {}),
          },
        },
        orderBy: { ts: 'asc' },
        select: {
          ts: true,
          open: true,
          high: true,
          low: true,
          close: true,
          volume: true,
        },
      });
      return rows.map((row) => ({
        timestamp: row.ts.getTime(),
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        volume: row.volume,
      }));
    } catch (error) {
      this.logger.warn(`读取 K 线缓存失败：${(error as Error).message}`);
      return null;
    }
  }

  async upsertCandles(
    symbol: string,
    timeframe: Timeframe,
    source: string,
    candles: Candle[],
  ): Promise<boolean> {
    if (!this.available || !candles.length) return false;
    try {
      for (let index = 0; index < candles.length; index += BATCH_SIZE) {
        const chunk = candles.slice(index, index + BATCH_SIZE);
        await this.prisma.marketCandle.createMany({
          data: chunk.map((candle) => ({
            symbol,
            timeframe,
            ts: new Date(candle.timestamp),
            open: candle.open,
            high: candle.high,
            low: candle.low,
            close: candle.close,
            volume: candle.volume,
            source,
          })),
          skipDuplicates: true,
        });
      }
      await this.markSyncState(
        `candle:${timeframe}`,
        symbol,
        candles[0]?.timestamp ?? null,
        candles[candles.length - 1]?.timestamp ?? null,
      );
      return true;
    } catch (error) {
      this.logger.warn(`写入 K 线缓存失败：${(error as Error).message}`);
      return false;
    }
  }

  async loadFundingRates(
    symbol: string,
    fromMs?: number,
  ): Promise<StoredFundingPoint[] | null> {
    if (!this.available) return null;
    try {
      const rows = await this.prisma.fundingRate.findMany({
        where: {
          symbol,
          ...(fromMs !== undefined ? { ts: { gte: new Date(fromMs) } } : {}),
        },
        orderBy: { ts: 'asc' },
        select: { ts: true, rate: true, source: true },
      });
      const byTs = new Map<number, StoredFundingPoint>();
      rows.forEach((row) => {
        const ts = row.ts.getTime();
        const existing = byTs.get(ts);
        // 同一结算点 OKX 优先，Binance 仅补齐
        if (existing && existing.source === 'OKX' && row.source !== 'OKX') return;
        byTs.set(ts, { ts, rate: row.rate, source: row.source });
      });
      return [...byTs.values()].sort((a, b) => a.ts - b.ts);
    } catch (error) {
      this.logger.warn(`读取资金费率缓存失败：${(error as Error).message}`);
      return null;
    }
  }

  async upsertFundingRates(
    symbol: string,
    points: StoredFundingPoint[],
  ): Promise<boolean> {
    if (!this.available || !points.length) return false;
    try {
      for (let index = 0; index < points.length; index += BATCH_SIZE) {
        const chunk = points.slice(index, index + BATCH_SIZE);
        await this.prisma.fundingRate.createMany({
          data: chunk.map((point) => ({
            symbol,
            ts: new Date(point.ts),
            rate: point.rate,
            source: point.source,
          })),
          skipDuplicates: true,
        });
      }
      return true;
    } catch (error) {
      this.logger.warn(`写入资金费率缓存失败：${(error as Error).message}`);
      return false;
    }
  }

  async loadMetricPoints(
    metric: string,
    source?: string,
  ): Promise<StoredMetricPoint[] | null> {
    if (!this.available) return null;
    try {
      const rows = await this.prisma.metricPoint.findMany({
        where: { metric, ...(source ? { source } : {}) },
        orderBy: { ts: 'asc' },
        select: { ts: true, value: true, label: true, source: true },
      });
      return rows.map((row) => ({
        ts: row.ts.getTime(),
        value: row.value,
        label: row.label,
        source: row.source,
      }));
    } catch (error) {
      this.logger.warn(`读取指标缓存失败：${(error as Error).message}`);
      return null;
    }
  }

  async upsertMetricPoints(
    metric: string,
    source: string,
    points: { ts: number; value: number; label?: string | null }[],
  ): Promise<boolean> {
    if (!this.available || !points.length) return false;
    try {
      for (let index = 0; index < points.length; index += BATCH_SIZE) {
        const chunk = points.slice(index, index + BATCH_SIZE);
        await this.prisma.metricPoint.createMany({
          data: chunk.map((point) => ({
            metric,
            ts: new Date(point.ts),
            value: point.value,
            label: point.label ?? null,
            source,
          })),
          skipDuplicates: true,
        });
      }
      return true;
    } catch (error) {
      this.logger.warn(`写入指标缓存失败：${(error as Error).message}`);
      return false;
    }
  }

  private async markSyncState(
    dataset: string,
    symbol: string,
    fromTs: number | null,
    toTs: number | null,
  ): Promise<void> {
    try {
      const existing = await this.prisma.syncState.findUnique({
        where: { dataset_symbol: { dataset, symbol } },
      });
      const nextFrom =
        existing?.fromTs && fromTs !== null
          ? new Date(Math.min(existing.fromTs.getTime(), fromTs))
          : fromTs !== null
            ? new Date(fromTs)
            : existing?.fromTs ?? null;
      const nextTo =
        existing?.toTs && toTs !== null
          ? new Date(Math.max(existing.toTs.getTime(), toTs))
          : toTs !== null
            ? new Date(toTs)
            : existing?.toTs ?? null;
      await this.prisma.syncState.upsert({
        where: { dataset_symbol: { dataset, symbol } },
        create: {
          dataset,
          symbol,
          fromTs: nextFrom,
          toTs: nextTo,
          status: 'ok',
          lastSyncAt: new Date(),
        },
        update: {
          fromTs: nextFrom,
          toTs: nextTo,
          status: 'ok',
          lastSyncAt: new Date(),
        },
      });
    } catch (error) {
      this.logger.warn(`更新同步状态失败：${(error as Error).message}`);
    }
  }
}
