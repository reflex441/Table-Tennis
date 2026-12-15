-- Matchups reads only the meetings saved since its last read (less database egress).
CREATE INDEX "TtEvent_updatedAt_idx" ON "TtEvent"("updatedAt");
