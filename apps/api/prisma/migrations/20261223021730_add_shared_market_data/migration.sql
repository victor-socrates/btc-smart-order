-- CreateTable
CREATE TABLE "market_watches" (
    "id" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "timeframe" TEXT NOT NULL DEFAULT '1h',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "market_watches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "market_candles" (
    "id" BIGSERIAL NOT NULL,
    "symbol" TEXT NOT NULL,
    "timeframe" TEXT NOT NULL,
    "ts" TIMESTAMPTZ(3) NOT NULL,
    "open" DOUBLE PRECISION NOT NULL,
    "high" DOUBLE PRECISION NOT NULL,
    "low" DOUBLE PRECISION NOT NULL,
    "close" DOUBLE PRECISION NOT NULL,
    "volume" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "market_candles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "funding_rates" (
    "id" BIGSERIAL NOT NULL,
    "symbol" TEXT NOT NULL,
    "ts" TIMESTAMPTZ(3) NOT NULL,
    "rate" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "funding_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "metric_points" (
    "id" BIGSERIAL NOT NULL,
    "metric" TEXT NOT NULL,
    "ts" TIMESTAMPTZ(3) NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "label" TEXT,
    "source" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "metric_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_states" (
    "id" BIGSERIAL NOT NULL,
    "dataset" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "fromTs" TIMESTAMPTZ(3),
    "toTs" TIMESTAMPTZ(3),
    "lastSyncAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "note" TEXT,

    CONSTRAINT "sync_states_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "market_watches_symbol_timeframe_key" ON "market_watches"("symbol", "timeframe");

-- CreateIndex
CREATE INDEX "market_candles_symbol_timeframe_ts_idx" ON "market_candles"("symbol", "timeframe", "ts");

-- CreateIndex
CREATE UNIQUE INDEX "market_candles_symbol_timeframe_ts_key" ON "market_candles"("symbol", "timeframe", "ts");

-- CreateIndex
CREATE INDEX "funding_rates_symbol_ts_idx" ON "funding_rates"("symbol", "ts");

-- CreateIndex
CREATE UNIQUE INDEX "funding_rates_symbol_ts_source_key" ON "funding_rates"("symbol", "ts", "source");

-- CreateIndex
CREATE INDEX "metric_points_metric_ts_idx" ON "metric_points"("metric", "ts");

-- CreateIndex
CREATE UNIQUE INDEX "metric_points_metric_ts_source_key" ON "metric_points"("metric", "ts", "source");

-- CreateIndex
CREATE UNIQUE INDEX "sync_states_dataset_symbol_key" ON "sync_states"("dataset", "symbol");
