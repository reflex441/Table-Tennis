-- CreateTable
CREATE TABLE "TtPlayer" (
    "id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TtPlayer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TtEvent" (
    "id" INTEGER NOT NULL,
    "leagueId" INTEGER NOT NULL,
    "league" TEXT NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL,
    "status" SMALLINT NOT NULL,
    "homeId" INTEGER NOT NULL,
    "awayId" INTEGER NOT NULL,
    "pairLo" INTEGER NOT NULL,
    "pairHi" INTEGER NOT NULL,
    "homeSets" SMALLINT,
    "awaySets" SMALLINT,
    "homePoints" SMALLINT[],
    "awayPoints" SMALLINT[],
    "homeOdds" REAL,
    "awayOdds" REAL,
    "totalLine" REAL,
    "overOdds" REAL,
    "underOdds" REAL,
    "oddsAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TtEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TtSync" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TtSync_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "TtEvent_pairLo_pairHi_time_idx" ON "TtEvent"("pairLo", "pairHi", "time");

-- CreateIndex
CREATE INDEX "TtEvent_status_time_idx" ON "TtEvent"("status", "time");

-- CreateIndex
CREATE INDEX "TtEvent_time_idx" ON "TtEvent"("time");
