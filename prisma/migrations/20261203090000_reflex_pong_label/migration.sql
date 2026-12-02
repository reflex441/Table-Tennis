-- Plays added from a bot play on the Matchups page: labelled "Reflex Pong play".
ALTER TABLE "Match" ADD COLUMN "reflexPong" BOOLEAN NOT NULL DEFAULT false;
