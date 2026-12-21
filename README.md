# btc-smart-order

BTC/USDT 永续合约 K 线监控终端，前后端分离的全栈工程。

- 前端：深色行情盘面，对齐 AICoin 的视觉口径（绿涨红跌、实心蜡烛、图例回写、收盘倒计时）
- 后端：统一行情适配层，OKCoin 优先、不可用时自动降级 OKX，并把交易所 WebSocket 转成浏览器可直接消费的 SSE
- 标的：**BTC-USDT-SWAP 永续合约**（不是现货），价格、涨跌幅、成交量均按合约口径
- 默认：15 分钟周期、1000 根 K 线、深色主题、绿涨红跌

---

## 1. 技术栈

### 前端（apps/web）

| 维度 | 选型 | 说明 |
| --- | --- | --- |
| 框架 | React 19 | `StrictMode` + 函数组件 |
| 构建 | Vite 8 + TypeScript 5.9 | 开发端口 `5273`（`strictPort`） |
| 路由 | TanStack Router（文件式路由） | `src/routes/`，`tsr generate` 生成 `src/routeTree.gen.ts` |
| 数据请求 | TanStack Query 5 + axios | `src/api/appRequest.ts` 统一实例，`baseURL = /api` |
| 状态管理 | zustand | 主题、涨跌配色、指标配置（`src/stores/preferences.ts`） |
| 样式 | Tailwind CSS v4（`@tailwindcss/vite`） | `src/app.css` 里 `@import "tailwindcss"`，图表盘面用 CSS 变量 + 原生类名 |
| UI 约定 | shadcn 配置（`components.json`） | 保留了 shadcn 的别名与主题约定，当前页面用手写 CSS 类，未引入 shadcn 组件 |
| 字体 | `@fontsource-variable/geist` | 全局 `--font-sans` |
| 图表 | klinecharts 9.8.12 | 见第 6 节 |
| 代码规范 | Biome 2 | `pnpm --filter @btc-smart-order/web fmt` |

### 后端（apps/api）

| 维度 | 选型 | 说明 |
| --- | --- | --- |
| 框架 | NestJS 11 | 全局前缀 `api`，端口默认 `5000` |
| 参数校验 | Zod 4 + 自定义 `ZodValidationPipe` | 查询参数在进入 Controller 前校验 |
| 数据库 | Prisma 6（PostgreSQL） | 仅骨架：`MarketWatch` 模型，未建 migration |
| 交易所连接 | `ws` 8 | 服务端持有 WebSocket，向浏览器转发 SSE |
| 配置 | `@nestjs/config` | 读取 `apps/api/.env` |

### 工程化

- pnpm workspace（`apps/*`），`packageManager: pnpm@11.21.0`
- Node.js 要求 ≥ 22.12（Vite 8 的 engines 限制）
- 根目录统一脚本：`dev` / `build` / `typecheck`

---

## 2. 目录结构

```text
btc-smart-order/
├── package.json                 # workspace 根脚本
├── pnpm-workspace.yaml          # packages: apps/*；pnpm 构建脚本白名单
├── apps/
│   ├── api/                     # NestJS 后端
│   │   ├── .env.example         # 环境变量示例
│   │   ├── prisma/schema.prisma # MarketWatch 模型（骨架）
│   │   └── src/
│   │       ├── main.ts          # 全局前缀 / CORS / 端口
│   │       ├── app.module.ts
│   │       ├── health.controller.ts
│   │       ├── common/zod-validation.pipe.ts
│   │       ├── prisma/          # PrismaModule / PrismaService（连接失败只告警）
│   │       └── market/
│   │           ├── market.controller.ts     # REST + SSE 入口
│   │           ├── market.service.ts        # 数据源探测、缓存、降级
│   │           ├── market-stream.service.ts # 交易所 WS → SSE 广播
│   │           ├── market.module.ts
│   │           ├── types.ts                 # Timeframe / Candle / Ticker / Provider
│   │           ├── timeframes.ts            # 22 档周期 + 聚合
│   │           ├── dto/market-query.schema.ts
│   │           └── providers/
│   │               ├── index.ts             # 数据源优先级
│   │               ├── okx-like.provider.ts # v5 协议实现（OKCoin / OKX 共用）
│   │               ├── okcoin.provider.ts
│   │               ├── okx.provider.ts
│   │               └── aicoin.provider.ts   # AiCoin 占位实现
│   └── web/                     # Vite + React 前端
│       ├── index.html
│       ├── vite.config.ts       # 端口 5273，/api 代理到 5000
│       ├── tsr.config.json      # 路由生成配置
│       ├── components.json      # shadcn 别名约定
│       └── src/
│           ├── main.tsx         # QueryClientProvider + RouterProvider
│           ├── router.tsx       # createRouter
│           ├── queryClient.ts
│           ├── routes/          # 文件式路由（__root.tsx / index.tsx）
│           ├── types/market.ts  # Candle / Ticker / MarketSource / Timeframe
│           ├── api/             # axios 实例 + 行情接口封装
│           ├── stores/preferences.ts
│           ├── utils/cn.ts
│           └── features/market/
│               ├── MarketView.tsx
│               ├── components/  # TopBar / TimeframeBar / ChartPanel / IndicatorSettings
│               ├── hooks/useMarket.ts
│               └── lib/         # chartTheme / indicators / timeframes / format
```

---

## 3. 数据源与行情口径

### 3.1 数据源优先级

1. **OKCoin**：`https://www.okcoin.com/api/v5`，标的 `BTC-USDT-SWAP`
2. **OKX**：`https://www.okx.com/api/v5`，标的 `BTC-USDT-SWAP`（同一永续合约，作为降级源）

逻辑在 `apps/api/src/market/market.service.ts`：

- 按顺序用 `GET /market/ticker` 探测，第一个成功的源生效，其余记为 `degraded`
- 单个请求 6 秒超时（`AbortSignal.timeout`），避免不可达域名拖住接口
- 探测结果缓存 5 分钟；主源请求失败时清空缓存并重新择优重试一次
- 前端顶栏会显示当前源与降级提示，例如 `OKX USDT永续（OKCoin 不可用，已降级）`

### 3.2 合约口径

- 价格：`last`；24h 涨跌幅：`(last - open24h) / open24h`
- 24h 成交量：`volCcy24h`，单位为基础币 **BTC**
- 24h 成交额：`volCcy24h × last`，单位为 **USDT**
- 逐笔成交：`sz` 是张数，服务端用 `GET /public/instruments` 拿 `ctVal`（默认 0.01）换算成 BTC，保证与 K 线成交量口径一致

### 3.3 K 线获取与聚合

- 交易所单页最多 300 根，服务端按时间锚点 `after` 向前翻页，拼够请求的根数（默认 1000）；provider 内部单次最多取 1200 根原生 K 线
- 非原生周期在服务端聚合（见 `apps/api/src/market/timeframes.ts`）
- 22 档周期：`1秒 30秒 1分 5分 10分 15分 30分 45分 1小时 2小时 3小时 4小时 8小时 12小时 日线 2日 3日 周线 15日 月线 1季 1年`
- 默认 `15m`、`1000` 根

---

## 4. 实时推送

链路：**交易所 WebSocket → NestJS（持有连接）→ SSE → 浏览器 EventSource**

- 上游：`wss://ws.okx.com:8443/ws/v5/public`（按当前生效数据源选择 ws 地址）
- 订阅频道：`trades`（逐笔成交）、`tickers`（24h 行情）
- 心跳：每 20 秒发送文本 `ping`
- 断线重连：指数退避 + 随机抖动，最长 12 秒；服务端只在有 SSE 客户端时保持上游连接
- 下行：`GET /api/market/stream`，事件类型

| event | data |
| --- | --- |
| `state` | `"connecting" \| "live" \| "reconnecting" \| "error"` |
| `ticker` | `{ last, changePercent, high24h, low24h, volume24h, quoteVolume24h, ts }` |
| `trade` | `{ price, size, ts }`（`size` 已换算成 BTC） |

前端处理（`apps/web/src/features/market/hooks/useMarket.ts`）：

- `trade` 只更新最后一根未收盘 K 线；跨周期边界时追加新 K 线并裁掉最旧一根
- 月 / 季 / 年线按自然月切分，不用固定毫秒桶
- `ticker` 直接刷新顶栏；另有 20 秒一次的 `/api/market/ticker` 轮询兜底
- `EventSource` 自带断线重连，`state` 事件驱动右上角连接状态

---

## 5. 后端接口

全局前缀 `/api`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | `{ ok: true, db: "up" \| "down" }` |
| GET | `/api/market/source` | `{ id, label, instId, degraded[] }` |
| GET | `/api/market/candles?timeframe=15m&limit=1000` | `{ source, timeframe, candles[] }`；`limit` 50–1000（默认 1000，服务端翻页拼够），`timeframe` 默认 `15m` |
| GET | `/api/market/ticker` | `{ source, ticker }`，带 1.5 秒缓存 |
| GET | `/api/market/stream` | SSE，见第 4 节 |

`Candle` 结构：`{ timestamp(ms), open, high, low, close, volume }`，与 klinecharts 的 `KLineData` 对齐。

缓存：K 线 5 秒、ticker 1.5 秒；实时更新由 SSE 负责。

---

## 6. 图表实现要点（klinecharts）

代码集中在 `apps/web/src/features/market/components/ChartPanel.tsx`，样式在 `src/features/market/lib/chartTheme.ts`。

- 初始化：`init(element, { locale: 'zh-CN', timezone: 'Asia/Shanghai', thousandsSeparator: '', styles })`，卸载时 `dispose(element)`
- 精度：`setPriceVolumePrecision(1, 2)`；价格固定 1 位小数、不做千分位
- 指标：`createIndicator({ name, calcParams, figures, styles }, false, { id, height })`
  - 主图：EMA(5,10,30,60,120) 默认开启；MA、BOLL 可在「指标设置」打开
  - 副图：MACD(12,26,9)、Volume(MA5,MA10) 默认开启；RSI(6,12,24)、KDJ(9,3,3) 可选
  - 副图 pane id：`pane_macd` / `pane_vol` / `pane_rsi` / `pane_kdj`
- 高度：主图 : 单副图 ≈ 3.35 : 1，`setPaneOptions({ id, height, minHeight })` 动态分配；时间轴 22px
- 数据更新：切周期/刷新用 `applyNewData`，实时只对最后一根用 `updateData`
- 十字光标：`subscribeAction(ActionType.OnCrosshairChange)` 取 `dataIndex`
- 图例：关闭 klinecharts 浮动 tooltip（`TooltipShowRule.None`），用 DOM 图例贴在各 pane 左上角；数值通过 `getIndicatorByPaneId(paneId, name)` 读取指标 `result`，保证与画线一致；主图图例额外显示 `距实时价`
- 当前价：关闭内置 `priceMark.last.text`，由 DOM 画右侧色块 + 收盘倒计时 + 橙色成交量标签
- 主题：深色 `#111111` 为默认，浅色为开关；`createChartStyles(theme, colorMode)` 在切换时 `setStyles` 并重建指标
- 联动：主图与所有副图共享同一时间轴；缩放、拖动、pane 拖拽都会触发 `syncOverlay()` 重算叠加层位置

### MACD 柱的自定义实现

- 计算仍用 klinecharts 内置 MACD（参数 12/26/9，MACD = `(DIF-DEA) × 2`，符合国内习惯）
- 内置 bar 图元宽度只有槽位的约 25%，且上涨柱用空心描边，1000 根时会断断续续；这里覆盖了 `figures`：
  - `attrs` 自算矩形：`width = max(1, round(barSpace.bar × 0.7))`，`height = max(1, |零轴 y − 当前值 y|)`
  - `styles` 固定 `PolygonType.Fill`，按正负取涨/跌色
- 零轴：把 MACD 副图 `value = 0` 的像素位置同步到 DOM，画 1px 灰线，随缩放/切周期重算

---

## 7. 本地启动与构建

### 7.1 安装

```bash
cd btc-smart-order
pnpm install
cp apps/api/.env.example apps/api/.env   # 首次运行需要
pnpm db:generate                         # 生成 Prisma Client（首次或改 schema 后）
```

### 7.2 开发

```bash
pnpm dev          # 并行启动 api(5000) + web(5273)
pnpm dev:api      # 只启动后端
pnpm dev:web      # 只启动前端
```

- 前端：http://localhost:5273
- 后端：http://localhost:5000/api
- Vite 代理：`/api` → `http://127.0.0.1:5000`

前端 `dev` 脚本会先执行 `tsr generate` 生成路由树，再启动 Vite。

### 7.3 构建与检查

```bash
pnpm build        # api: nest build；web: tsr generate + tsc --noEmit + vite build
pnpm typecheck    # 两个子项目各跑一次 tsc --noEmit
pnpm fmt          # 前端 Biome 格式化
```

生产启动后端：`pnpm --filter @btc-smart-order/api start`（需要先 `build`）。

### 7.4 数据库（可选）

```bash
pnpm db:migrate   # prisma migrate dev（当前还没有 migration 文件）
pnpm db:generate  # prisma generate
```

行情功能不依赖数据库；Postgres 未启动时 `/api/health` 返回 `db: "down"`，接口照常工作。

---

## 8. 环境变量

后端读取 `apps/api/.env`（已被 `.gitignore` 忽略，示例见 `.env.example`）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `5000` | 后端端口 |
| `CORS_ORIGINS` | 空（放行所有来源） | 逗号分隔的允许来源，本地示例 `http://localhost:5273` |
| `DATABASE_URL` | 示例中的本地 Postgres 连接串 | Prisma 用；不配也能跑行情 |

前端没有环境变量：所有请求走相对路径 `/api`，由 Vite 代理或同域部署转发。

---

## 9. 已实现功能

- BTC/USDT 永续合约 K 线，22 档周期切换，默认 15 分钟、1000 根
- 数据源自动探测与降级（OKCoin → OKX），顶栏标明当前源与降级情况
- 服务端 WebSocket 转 SSE：逐笔成交驱动最后一根 K 线，`tickers` 驱动顶栏
- 顶栏：最新价、24h 涨跌幅、24h 最高/最低、24h 成交量/成交额、连接状态
- 主图指标：EMA（默认 5 条）、MA、BOLL，参数可调
- 副图指标：MACD、成交量（均量线）、RSI、KDJ，独立开关与参数
- 十字光标 + 图例回写（OHLC、涨幅、振幅、距实时价、各指标数值）
- 当前价色块 + 收盘倒计时、成交量橙色标签、最高/最低价标注
- 主题切换（深色/浅色）与涨跌配色切换（绿涨红跌/红涨绿跌），布局不变
- 缩放、拖动、副图拖拽调整高度；窗口尺寸变化自适应
- 指标本地计算（klinecharts 内置），不额外请求行情接口

---

## 10. 已知限制

1. **竖直网格间距**：使用 klinecharts 默认网格（按时间刻度自动生成），没有实现 AICoin 那种固定 66px 的竖线间距；水平网格随价格刻度自适应，颜色按主题固定。
2. **蜡烛几何**：宽度由 klinecharts 按槽位计算，默认 1000 根时实体约 1px，不是固定的「实体 4px / 间隙 2px」；影线 1px。
3. **部分周期为服务端本地聚合**：30秒、10分、45分、3小时、8小时、15日、季线、年线由原生周期聚合而成；月/季/年按自然月切分，时间戳取该周期首根原生 K 线时间。
4. **短周期数据跨度有限**：交易所单页 300 根，1秒 / 30秒 周期取 1000 根需要多次翻页，实际覆盖时间很短。
5. **断线期间只有顶栏在更新**：SSE 断开时 K 线停止增量更新，靠 EventSource 自动重连恢复；20 秒的 ticker 轮询只兜底顶栏行情。
6. **数据库只是骨架**：`PrismaService` 尽力连接，`MarketWatch` 模型没有对应接口，也没有 migration 文件。
7. **未实现的功能**：右侧盘口/买卖胶囊/深度图、左侧画线栏、画线工具、自选与多标的、价格提醒、消息推送。
8. **配置不持久化**：主题、配色、指标参数存在 zustand 内存中，刷新后回到默认值（深色 + 绿涨红跌 + 默认指标 + 15 分钟）。
9. **时区固定**：图表按 `Asia/Shanghai` 渲染时间轴与图例。
10. **没有测试与 CI**：仓库内没有单元测试、E2E 与流水线配置。
