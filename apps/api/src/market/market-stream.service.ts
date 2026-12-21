import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Observable } from 'rxjs';
import WebSocket from 'ws';
import { MarketService } from './market.service';
import type { MarketStreamEvent, Ticker } from './types';

interface TickerRow {
  last: string;
  open24h: string;
  high24h: string;
  low24h: string;
  volCcy24h: string;
  ts: string;
}

const HEARTBEAT_MS = 20_000;

/**
 * 服务端持有交易所 WebSocket，把逐笔成交与 24h 行情通过 SSE 转发给浏览器。
 * 好处：数据源切换只改服务端；浏览器只连本站 /api，不受交易所域名可达性影响。
 */
@Injectable()
export class MarketStreamService implements OnModuleDestroy {
  private readonly logger = new Logger(MarketStreamService.name);
  private readonly clients = new Set<(event: MarketStreamEvent) => void>();

  private socket: WebSocket | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private attempt = 0;
  private connecting = false;

  constructor(private readonly market: MarketService) {}

  subscribe(): Observable<MarketStreamEvent> {
    return new Observable<MarketStreamEvent>((subscriber) => {
      const client = (event: MarketStreamEvent) => subscriber.next(event);
      this.clients.add(client);
      if (this.clients.size === 1) void this.connect();

      return () => {
        this.clients.delete(client);
        if (!this.clients.size) this.teardown();
      };
    });
  }

  onModuleDestroy() {
    this.clients.clear();
    this.teardown();
  }

  private broadcast(event: MarketStreamEvent) {
    this.clients.forEach((client) => client(event));
  }

  private async connect() {
    if (this.connecting || this.socket) return;
    this.connecting = true;

    try {
      const { provider } = await this.market.resolve();
      if (!this.clients.size) return;

      const contractValue = await provider.getContractValue();
      if (!this.clients.size) return;

      const socket = new WebSocket(provider.stream.wsUrl);
      this.socket = socket;

      socket.on('open', () => {
        this.attempt = 0;
        this.broadcast({ type: 'state', data: 'live' });
        socket.send(
          JSON.stringify({
            op: 'subscribe',
            args: [
              { channel: 'trades', instId: provider.instId },
              { channel: 'tickers', instId: provider.instId },
            ],
          }),
        );
        this.heartbeat = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send('ping');
        }, HEARTBEAT_MS);
      });

      socket.on('message', (raw) => {
        this.handleMessage(String(raw), contractValue);
      });

      socket.on('error', (error) => {
        this.logger.warn(`行情 WebSocket 异常：${error.message}`);
      });

      socket.on('close', () => {
        this.clearSocket(socket);
        this.scheduleReconnect();
      });
    } catch (error) {
      this.logger.warn(
        `建立行情 WebSocket 失败：${(error as Error).message}`,
      );
      this.broadcast({ type: 'state', data: 'error' });
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private handleMessage(raw: string, contractValue: number) {
    let message: {
      arg?: { channel?: string };
      data?: Record<string, string>[];
    };

    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      // 心跳回包等非 JSON 消息直接忽略
      return;
    }

    const channel = message.arg?.channel;
    if (channel === 'trades') {
      message.data?.forEach((trade) => {
        this.broadcast({
          type: 'trade',
          data: {
            price: Number(trade.px),
            // 逐笔成交的张数换算成 BTC，与 K 线成交量口径一致
            size: Number(trade.sz) * contractValue,
            ts: Number(trade.ts),
          },
        });
      });
      return;
    }

    if (channel === 'tickers') {
      const row = message.data?.[0] as unknown as TickerRow | undefined;
      if (row) this.broadcast({ type: 'ticker', data: this.toTicker(row) });
    }
  }

  private toTicker(row: TickerRow): Ticker {
    const last = Number(row.last);
    const open24h = Number(row.open24h);
    const baseVolume = Number(row.volCcy24h) || 0;
    return {
      last,
      changePercent: open24h ? ((last - open24h) / open24h) * 100 : 0,
      high24h: Number(row.high24h),
      low24h: Number(row.low24h),
      volume24h: baseVolume,
      quoteVolume24h: baseVolume * last,
      ts: Number(row.ts),
    };
  }

  private scheduleReconnect() {
    if (!this.clients.size || this.reconnectTimer) return;

    this.attempt += 1;
    const delay =
      Math.min(800 * 2 ** Math.min(this.attempt - 1, 4), 12_000) +
      Math.random() * 500;
    this.broadcast({ type: 'state', data: 'reconnecting' });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private clearSocket(socket: WebSocket) {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    if (this.socket === socket) this.socket = null;
  }

  private teardown() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.attempt = 0;

    const socket = this.socket;
    if (socket) {
      this.clearSocket(socket);
      socket.removeAllListeners();
      // 关闭阶段（尤其是握手未完成时）可能异步抛出 error，
      // 这里补一个空监听，避免未捕获异常把整个进程打崩
      socket.on('error', () => undefined);
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      else socket.close();
    }
  }
}
