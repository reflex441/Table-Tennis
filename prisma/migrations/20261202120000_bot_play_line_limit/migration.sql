-- Bot plays from the Matchups page: the last line the over still holds at.
ALTER TABLE "MatchStatistics" ADD COLUMN "lineLimit" DOUBLE PRECISION;
