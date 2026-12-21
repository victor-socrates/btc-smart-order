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
/** 入站静默超过这个时长就认为连接已半开，主动断开重连 */
const IDLE_TIMEOUT_MS = 60_000;
/** 看门狗检查间隔 */
const WATCHDOG_MS = 15_000;

/**
 * 服务端持有交易所 WebSocket，把逐笔成交与 24h 行情通过 SSE 转发给浏览器。
 * 好处：数据源切换只改服务端；浏览器只连本站 /api，不受交易所域名可达性影响。
 */
@Injectable()
export class MarketStreamService implements OnModuleDestroy {
  private readonly logger = new Logger(MarketStreamService.name);
  private readonly clients = new Set<(event: MarketStreamEvent) => void>();

  private socket: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private attempt = 0;
  private connecting = false;
  /** 最近一次收到交易所消息的时间，看门狗用它判断半开连接 */
  private lastInboundAt = 0;
  /** 每个 socket 自己的心跳与看门狗，避免旧连接迟到的 close 清掉新连接的心跳 */
  private readonly timers = new Map<
    WebSocket,
    { heartbeat: NodeJS.Timeout; watchdog: NodeJS.Timeout }
  >();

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
        this.lastInboundAt = Date.now();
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
        const heartbeat = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send('ping');
        }, HEARTBEAT_MS);
        // 看门狗：交易所已半开（没有 close 事件）时，超过 60s 没有入站数据就主动断开
        const watchdog = setInterval(() => {
          if (socket.readyState !== WebSocket.OPEN) return;
          const idle = Date.now() - (this.lastInboundAt || Date.now());
          if (idle < IDLE_TIMEOUT_MS) return;
          this.logger.warn(
            `行情 WebSocket 已 ${Math.round(idle / 1000)}s 没有入站数据，判定连接失效并重连`,
          );
          socket.terminate();
        }, WATCHDOG_MS);
        this.timers.set(socket, { heartbeat, watchdog });
      });

      socket.on('message', (raw) => {
        const text = String(raw);
        this.lastInboundAt = Date.now();
        // OKX 服务端会发文本 ping，必须回 pong，否则会被判为心跳超时断开
        if (text === 'ping') {
          if (socket.readyState === WebSocket.OPEN) socket.send('pong');
          return;
        }
        if (text === 'pong') return;
        this.handleMessage(text, contractValue);
      });

      socket.on('error', (error) => {
        this.logger.warn(`行情 WebSocket 异常：${error.message}`);
      });

      socket.on('close', (code, reason) => {
        if (code !== 1000) {
          this.logger.warn(
            `行情 WebSocket 断开：code=${code} reason=${String(reason) || '-'}`,
          );
        }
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
    // 只清这个 socket 自己的定时器：旧连接迟到的 close 不能打断新连接的心跳
    const owned = this.timers.get(socket);
    if (owned) {
      clearInterval(owned.heartbeat);
      clearInterval(owned.watchdog);
      this.timers.delete(socket);
    }
    if (this.socket === socket) {
      this.socket = null;
    }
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
