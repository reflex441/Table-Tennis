import { Prisma, type Bet, type PrismaClient } from "@/generated/prisma/client";
import { ServiceError } from "@/lib/alarms/service-error";
import { combineLegs, computeProfit, defaultStake, round2, type BetResult } from "./profit";
import type { BetInput, BetLegInput, PastBetInput } from "@/lib/validation/match";
import { matchDedupeKey } from "@/lib/matching/dedupe";
import { canBeBot, playTypeFor, selectionName, type Selection } from "@/lib/selection";
import { combineSlipParts } from "./slip-combine";
import { statsOrH2H } from "@/lib/tt/match-stats";
import { mergeParts, readParts, sameBet, type StoredPart } from "./slip-parts";

interface Leg {
  selection: Selection;
  stake: number;
  odds: number | null;
  result: BetResult;
  /** Bot / personal for this pick only; null = the match's play type. */
  playType: PlayType | null;
}

type PlayType = "BOT" | "PERSONAL";

/**
 * Bot plays are Over / Under: a sweep or spread pick that follows a bot match
 * counts as a personal play. One you made a bot play yourself stays one.
 */
function overUnderOnlyBot(legs: Leg[], matchPlayType: PlayType): Leg[] {
  return legs.map((l) => (!canBeBot(l.selection) && l.playType === null && matchPlayType === "BOT" ? { ...l, playType: "PERSONAL" } : l));
}

/** After a match became a bot play: its sweep / spread picks that follow it are made personal plays. */
export async function personalSweepsAndSpreads(prisma: PrismaClient, matchId: string): Promise<void> {
  await prisma.betLeg.updateMany({
    where: { bet: { matchId, match: { playType: "BOT" } }, playType: null, selection: { notIn: ["OVER", "UNDER"] } },
    data: { playType: "PERSONAL" },
  });
}

/**
 * Record that a bet was placed on a match (idempotent: an existing bet is
 * kept, and only the given fields are updated). `legs` splits it over
 * several picks, e.g. 0.5u UNDER + 0.5u SWEEP.
 */
export async function placeBet(
  prisma: PrismaClient,
  userId: string,
  matchId: string,
  input: { stake?: number; odds?: number | null; legs?: BetLegInput[] },
  now = new Date(),
): Promise<Bet> {
  const match = await prisma.match.findFirst({ where: { id: matchId, userId }, select: { stakeUnits: true, odds: true, playType: true, bet: true } });
  if (!match) throw new ServiceError("Match not found.", 404, "not_found");
  if (match.bet) {
    return updateBet(prisma, userId, matchId, { stake: input.stake, odds: input.odds, legs: input.legs });
  }
  if (input.legs?.length) {
    const legs = overUnderOnlyBot(toLegs(input.legs, []), match.playType);
    const totals = combineLegs(legs);
    return prisma.bet.create({
      data: {
        matchId,
        stake: totals.stake,
        odds: null,
        result: totals.result,
        profit: totals.profit,
        placedAt: now,
        settledAt: totals.result === "PENDING" ? null : now,
        legs: { create: legs.map((l, position) => ({ position, ...l, profit: computeProfit(l.stake, l.odds, l.result) })) },
      },
    });
  }
  // Defaults are the stake (units) and odds filled in when the match was uploaded.
  const stake = input.stake ?? defaultStake(match.stakeUnits, match.playType);
  const odds = input.odds !== undefined ? input.odds : match.odds;
  return prisma.bet.create({ data: { matchId, stake, odds: odds ?? null, placedAt: now } });
}

/**
 * Edit stake/odds, split or unsplit the bet, or settle it (or one pick of a
 * split bet). Profit and, for split bets, the totals are recomputed every time.
 * Any change confirms an auto-filled bet.
 */
export async function updateBet(prisma: PrismaClient, userId: string, matchId: string, input: BetInput, now = new Date()): Promise<Bet> {
  const owned = await prisma.match.findFirst({ where: { id: matchId, userId }, select: { playType: true } });
  if (!owned) throw new ServiceError("Match not found.", 404, "not_found");
  const bet = await prisma.bet.findUnique({ where: { matchId }, include: { legs: { orderBy: { position: "asc" } } } });
  if (!bet) {
    // Settling a bet that was never confirmed via the alarm: record it first
    // (the stake defaults like "I've placed the bet" does).
    await placeBet(prisma, userId, matchId, { stake: input.stake, odds: input.odds, legs: input.legs ?? undefined }, now);
    return input.result || input.leg
      ? updateBet(prisma, userId, matchId, { result: input.result, leg: input.leg }, now)
      : prisma.bet.findUniqueOrThrow({ where: { matchId } });
  }

  const current: Leg[] = bet.legs.map((l) => ({ selection: l.selection as Selection, stake: l.stake, odds: l.odds, result: l.result as BetResult, playType: l.playType }));
  let legs = input.legs === null ? [] : input.legs ? toLegs(input.legs, current) : current;
  if (input.leg) {
    if (!legs[input.leg.index]) throw new ServiceError("That pick doesn't exist on this bet.", 400, "invalid_leg");
    const { index, result, playType } = input.leg;
    legs = legs.map((l, i) => (i === index ? { ...l, ...(result ? { result } : {}), ...(playType !== undefined ? { playType } : {}) } : l));
  } else if (input.result && !input.legs) {
    legs = legs.map((l) => ({ ...l, result: input.result! }));
  }
  legs = overUnderOnlyBot(legs, owned.playType);

  if (legs.length) {
    const totals = combineLegs(legs);
    // Stakes, odds or picks changed: the slip bets it was made of no longer add up to it.
    const edited = legs.length !== current.length || legs.some((l, i) => l.selection !== current[i].selection || l.stake !== current[i].stake || l.odds !== current[i].odds);
    return prisma.$transaction(async (tx) => {
      await tx.betLeg.deleteMany({ where: { betId: bet.id } });
      await tx.betLeg.createMany({
        data: legs.map((l, position) => ({ betId: bet.id, position, ...l, profit: computeProfit(l.stake, l.odds, l.result) })),
      });
      return tx.bet.update({
        where: { id: bet.id },
        data: {
          stake: totals.stake,
          odds: null,
          result: totals.result,
          profit: totals.profit,
          settledAt: totals.result === "PENDING" ? null : bet.settledAt ?? now,
          autoFilled: false,
          ...(edited ? { slipParts: Prisma.DbNull } : {}),
        },
      });
    });
  }

  // A single bet (or a split bet being turned back into one).
  const unsplit = current.length > 0;
  const stake = input.stake ?? bet.stake;
  const odds = input.odds !== undefined ? input.odds : bet.odds;
  const result = (input.result ?? (unsplit ? "PENDING" : bet.result)) as BetResult;
  return prisma.$transaction(async (tx) => {
    if (unsplit) await tx.betLeg.deleteMany({ where: { betId: bet.id } });
    return tx.bet.update({
      where: { matchId },
      data: {
        stake,
        odds,
        result,
        profit: computeProfit(stake, odds, result),
        settledAt: result === "PENDING" ? null : bet.settledAt ?? now,
        // Changed by you: no longer just the auto-filled pick.
        autoFilled: false,
        ...(unsplit || stake !== bet.stake || odds !== bet.odds ? { slipParts: Prisma.DbNull } : {}),
      },
    });
  });
}

/** New picks from the editor; a pick keeps its result and bot/personal unless given. */
function toLegs(input: BetLegInput[], current: Leg[]): Leg[] {
  return input.map((l, i) => {
    const same = current[i]?.selection === l.selection ? current[i] : null;
    return {
      selection: l.selection,
      stake: round2(l.stake),
      odds: l.odds ?? null,
      result: l.result ?? same?.result ?? "PENDING",
      playType: l.playType !== undefined ? l.playType : (same?.playType ?? null),
    };
  });
}

export async function deleteBet(prisma: PrismaClient, userId: string, matchId: string) {
  await prisma.bet.deleteMany({ where: { matchId, match: { userId } } });
}

/**
 * Record a bet on a match that has already been played (for the Profit
 * page). It gets no alarm: the match is stored as finished with the bet
 * placed, so it shows in Pending (result not known yet) or Completed.
 */
export async function createPastBet(
  prisma: PrismaClient,
  userId: string,
  input: PastBetInput,
  now = new Date(),
): Promise<{ matchId: string; combined: boolean; samePick?: boolean }> {
  const startsAt = new Date(input.startsAt);
  if (startsAt.getTime() > now.getTime()) {
    throw new ServiceError("That match hasn't started yet - add upcoming matches with Upload or Manual so you get the alarm.", 422, "not_past");
  }
  const dedupeKey = matchDedupeKey(input.player1, input.player2, startsAt);
  const existing = await prisma.match.findUnique({ where: { userId_dedupeKey: { userId, dedupeKey } }, select: { id: true } });
  if (existing) {
    // Added to a match you already have: label it Reflex Pong when asked (never takes the label off).
    if (input.reflexPong) await prisma.match.update({ where: { id: existing.id }, data: { reflexPong: true } });
    return { matchId: existing.id, combined: true, ...(await addPickToMatch(prisma, userId, existing.id, input, now)) };
  }
  const result = input.result as BetResult;
  // Several bets on this pick that settled differently: a split bet (one pick per result).
  const legs = input.legs?.map((l) => ({ selection: input.selection!, stake: round2(l.stake), odds: l.odds ?? null, result: l.result as BetResult, playType: null }));
  const totals = legs ? combineLegs(legs) : null;
  // No O/U stats typed in: the players' H2H before the match gives them.
  const ou = await statsOrH2H(prisma, { ...input, startsAt, ouStats: input.ouStats ?? null, ouHitRate: null });
  const match = await prisma.match.create({
    data: {
      userId,
      player1: input.player1,
      player2: input.player2,
      competition: input.competition,
      startsAt,
      timezone: input.timezone,
      dedupeKey,
      playType: playTypeFor(input.selection, input.playType),
      reflexPong: input.reflexPong ?? false,
      stakeUnits: totals?.stake ?? input.stake,
      odds: totals ? null : input.odds,
      statistics: { create: { selection: input.selection, pointsLine: input.pointsLine, ouStats: ou.ouStats, ouHitRate: ou.ouHitRate } },
      // A finished alarm, already confirmed as placed: never rings.
      alarm: {
        create: { reminderMinutes: 0, fireAt: startsAt, nextAttemptAt: startsAt, status: "COMPLETED", completedAt: now, ackAt: now, ackAction: "placed" },
      },
      bet: {
        create:
          legs && totals
            ? {
                stake: totals.stake,
                odds: null,
                result: totals.result,
                profit: totals.profit,
                placedAt: startsAt,
                settledAt: totals.result === "PENDING" ? null : now,
                legs: { create: legs.map((l, position) => ({ position, ...l, profit: computeProfit(l.stake, l.odds, l.result) })) },
                ...slipPartsData(input),
              }
            : {
                stake: input.stake,
                odds: input.odds,
                result,
                profit: computeProfit(input.stake, input.odds, result),
                placedAt: startsAt,
                settledAt: result === "PENDING" ? null : now,
                ...slipPartsData(input),
              },
      },
    },
    select: { id: true },
  });
  return { matchId: match.id, combined: false };
}

/** The slip bets a past bet from the bet-slip scanner is made of, with its pick. */
function incomingParts(input: PastBetInput): StoredPart[] | null {
  return input.parts?.length ? input.parts.map((p) => ({ pick: input.selection, stake: p.stake, odds: p.odds ?? null, result: p.result as BetResult })) : null;
}

const partsJson = (parts: StoredPart[]) => parts as unknown as Prisma.InputJsonValue;

function slipPartsData(input: PastBetInput): { slipParts?: Prisma.InputJsonValue } {
  const parts = incomingParts(input);
  return parts ? { slipParts: partsJson(parts) } : {};
}

/**
 * A bet on a match you already have. With no bet yet (e.g. uploaded from a
 * screenshot but the alarm was ignored) or only the auto-filled pick, it becomes
 * this match's bet; a bet on a different pick than the match's makes it a
 * personal play on that pick.
 * With a bet already, a different pick (e.g. an UNDER and a SWEEP) makes it a
 * split bet. The same pick again: a new bet from a slip (e.g. a second sweep)
 * is combined into it like bets on one slip are (see combineSlipParts); the
 * same slip bet again, or the same pick added by hand, is refused as a
 * duplicate. Either way the alarm is done.
 * `legs` (one pick settled differently on two lines) adds one pick per result.
 */
async function addPickToMatch(prisma: PrismaClient, userId: string, matchId: string, input: PastBetInput, now: Date): Promise<{ samePick: boolean }> {
  const match = await prisma.match.findFirstOrThrow({
    where: { id: matchId, userId },
    select: {
      playType: true,
      statistics: { select: { selection: true } },
      bet: { select: { stake: true, odds: true, result: true, autoFilled: true, slipParts: true, legs: { orderBy: { position: "asc" } } } },
    },
  });
  // Bet on: the alarm is done (it stops ringing, like "Bet placed").
  const alarmDone = () =>
    prisma.alarm.updateMany({ where: { matchId, status: { not: "COMPLETED" } }, data: { status: "COMPLETED", completedAt: now, ackAt: now, ackAction: "placed" } });
  const pick = input.selection;
  const duplicate = () => new ServiceError("You already have this bet (same match, same pick).", 409, "duplicate", { existingId: matchId });
  const tooMany = () => new ServiceError("A match can have at most 3 picks.", 409, "too_many_picks");
  // Its own Bot / Personal when that differs from the match (e.g. a bot UNDER plus a personal SWEEP).
  const legType = playTypeFor(pick, input.playType);
  const playType = legType === match.playType ? null : legType;
  const parts = input.legs ?? [{ stake: input.stake, odds: input.odds, result: input.result }];
  const newLegs: Leg[] = parts.map((l) => ({ selection: pick!, stake: round2(l.stake), odds: l.odds ?? null, result: l.result as BetResult, playType }));
  const incoming = incomingParts(input);
  // Saved after updateBet (which forgets them when the picks change).
  const saveParts = (all: StoredPart[]) => prisma.bet.update({ where: { matchId }, data: { slipParts: all.length ? partsJson(all) : Prisma.DbNull } });

  if (!match.bet || match.bet.autoFilled) {
    // The match is there (e.g. added for an alarm) but has no bet yet, or only the pick filled in when it started.
    await updateBet(
      prisma,
      userId,
      matchId,
      // The match takes this bet's Bot / Personal below, so its picks follow the match.
      input.legs ? { legs: newLegs.map((l) => ({ ...l, playType: null })) } : { stake: input.stake, odds: input.odds, result: input.result as BetResult },
      now,
    );
    const otherPick = Boolean(pick && match.statistics?.selection && pick !== match.statistics.selection);
    await prisma.match.update({
      where: { id: matchId },
      data: {
        playType: playTypeFor(pick ?? (match.statistics?.selection as Selection | null) ?? null, input.playType),
        // You bet something else than the match's pick: the bet's pick (and line) is what counts.
        ...(otherPick ? { statistics: { update: { selection: pick, pointsLine: input.pointsLine } } } : {}),
        ...(!match.statistics && pick ? { statistics: { create: { selection: pick, pointsLine: input.pointsLine, ouStats: input.ouStats ?? null } } } : {}),
      },
    });
    if (incoming) await saveParts(incoming);
    await personalSweepsAndSpreads(prisma, matchId);
    await alarmDone();
    return { samePick: false };
  }
  if (!pick) throw duplicate();
  const legs: Leg[] | null = match.bet.legs.length
    ? match.bet.legs.map((l) => ({ selection: l.selection as Selection, stake: l.stake, odds: l.odds, result: l.result as BetResult, playType: l.playType }))
    : match.statistics?.selection
      ? [{ selection: match.statistics.selection as Selection, stake: match.bet.stake, odds: match.bet.odds, result: match.bet.result as BetResult, playType: null }]
      : null;
  if (!legs) throw duplicate();
  const stored = readParts(match.bet.slipParts);

  if (!legs.some((l) => l.selection === pick)) {
    if (legs.length + newLegs.length > 3) throw tooMany();
    await updateBet(prisma, userId, matchId, { legs: [...legs, ...newLegs] }, now);
    if (stored || incoming) await saveParts([...(stored ?? []), ...(incoming ?? [])]);
    await alarmDone();
    return { samePick: false };
  }

  // The same pick again. Only bets from slips are combined (one typed in by hand is a duplicate).
  if (!incoming) throw duplicate();
  const mine = legs.filter((l) => l.selection === pick);
  const single = mine.length === 1 ? mine[0] : null;
  let known = stored?.filter((p) => p.pick === pick) ?? [];
  let loose = false;
  if (!known.length) {
    // Saved before the slip bets were kept: it's the same bet only if it's one of these slip bets.
    if (!single || !incoming.some((p) => sameBet(p, single, true))) throw duplicate();
    known = [{ pick, stake: single.stake, odds: single.odds, result: single.result }];
    loose = true;
  } else if (single && single.result !== "PENDING") {
    // Settled since (by you or a slip): its slip bets have that result.
    known = known.map((p) => ({ ...p, result: single.result }));
  }
  const merged = mergeParts(known, incoming, loose);
  if (!merged.changed) throw duplicate();

  const c = combineSlipParts(merged.parts.map((p) => ({ stake: p.stake, odds: p.odds, result: p.result, pointsLine: null })));
  const combined: Leg[] = (c.legs ?? [c]).map((l) => ({ selection: pick, stake: round2(l.stake), odds: l.odds, result: l.result, playType: mine[0].playType }));
  // In the place of the pick's old leg(s).
  const next = legs.filter((l) => l.selection !== pick);
  next.splice(legs.findIndex((l) => l.selection === pick), 0, ...combined);
  if (next.length > 3) throw tooMany();
  if (next.length === 1) await updateBet(prisma, userId, matchId, { legs: null, stake: next[0].stake, odds: next[0].odds, result: next[0].result }, now);
  else await updateBet(prisma, userId, matchId, { legs: next }, now);
  await saveParts([...(stored ?? []).filter((p) => p.pick !== pick), ...merged.parts]);
  await alarmDone();
  return { samePick: true };
}

/**
 * The same bet saved on two entries for one game (see combineMatches): `pick`,
 * read from a bet slip, replaces the match's bet on that pick.
 */
async function replacePick(prisma: PrismaClient, userId: string, matchId: string, pick: PastBetInput, now: Date): Promise<void> {
  const match = await prisma.match.findFirstOrThrow({
    where: { id: matchId, userId },
    select: { playType: true, bet: { select: { stake: true, odds: true, result: true, slipParts: true, legs: { orderBy: { position: "asc" } } } } },
  });
  const bet = match.bet!;
  const sel = pick.selection!;
  const current: Leg[] = bet.legs.length
    ? bet.legs.map((l) => ({ selection: l.selection as Selection, stake: l.stake, odds: l.odds, result: l.result as BetResult, playType: l.playType }))
    : [{ selection: sel, stake: bet.stake, odds: bet.odds, result: bet.result as BetResult, playType: null }];
  const legType = playTypeFor(sel, pick.playType);
  const playType = legType === match.playType ? null : legType;
  const mine: Leg[] = (pick.legs ?? [{ stake: pick.stake, odds: pick.odds, result: pick.result }]).map((l) => ({
    selection: sel,
    stake: round2(l.stake),
    odds: l.odds ?? null,
    result: l.result as BetResult,
    playType,
  }));
  const next = current.filter((l) => l.selection !== sel);
  next.splice(Math.max(0, current.findIndex((l) => l.selection === sel)), 0, ...mine);
  if (next.length > 3) throw new ServiceError("A match can have at most 3 picks.", 409, "too_many_picks");
  if (next.length === 1) await updateBet(prisma, userId, matchId, { legs: null, stake: next[0].stake, odds: next[0].odds, result: next[0].result }, now);
  else await updateBet(prisma, userId, matchId, { legs: next }, now);
  // updateBet forgets the slip bets when the stakes change: the other picks' and this one's.
  const parts = [...(readParts(bet.slipParts) ?? []).filter((p) => p.pick !== sel), ...(pick.parts ?? []).map((p) => ({ pick: sel, ...p }))];
  await prisma.bet.update({ where: { matchId }, data: { slipParts: parts.length ? partsJson(parts) : Prisma.DbNull } });
  await prisma.alarm.updateMany({ where: { matchId, status: { not: "COMPLETED" } }, data: { status: "COMPLETED", completedAt: now, ackAt: now, ackAction: "placed" } });
}

const combinableSelect = {
  player1: true,
  player2: true,
  competition: true,
  startsAt: true,
  timezone: true,
  notes: true,
  playType: true,
  reflexPong: true,
  stakeUnits: true,
  odds: true,
  statistics: true,
  bet: { select: { stake: true, odds: true, result: true, autoFilled: true, slipParts: true, legs: { orderBy: { position: "asc" } } } },
  sources: { select: { screenshotId: true } },
} satisfies Prisma.MatchSelect;

type Combinable = Prisma.MatchGetPayload<{ select: typeof combinableSelect }>;

/** The picks a match's bet is made of, as bets to add to another match (its main pick first). Only a bet you placed: not the auto-filled pick. */
function betPicks(m: Combinable): PastBetInput[] {
  const bet = m.bet;
  if (!bet || bet.autoFilled) return [];
  const main = (m.statistics?.selection as Selection | null) ?? null;
  const stored = readParts(bet.slipParts) ?? [];
  // The slip bets each pick is made of: so the same slip bet on both isn't counted twice.
  const partsFor = (pick: Selection | null) => {
    const parts = stored.filter((p) => p.pick === pick).map(({ stake, odds, result }) => ({ stake, odds, result }));
    return parts.length ? parts : undefined;
  };
  const base = {
    player1: m.player1,
    player2: m.player2,
    competition: m.competition,
    startsAt: m.startsAt.toISOString(),
    timezone: m.timezone,
    ouStats: m.statistics?.ouStats ?? null,
  };
  if (!bet.legs.length) {
    return [{ ...base, selection: main, pointsLine: m.statistics?.pointsLine ?? null, playType: m.playType, stake: bet.stake, odds: bet.odds, result: bet.result, parts: partsFor(main) }];
  }
  // A split bet: one pick per selection (one settled differently on two lines keeps its legs).
  const bySelection = new Map<Selection, typeof bet.legs>();
  for (const l of bet.legs) bySelection.set(l.selection as Selection, [...(bySelection.get(l.selection as Selection) ?? []), l]);
  return [...bySelection]
    .sort(([a], [b]) => Number(b === main) - Number(a === main))
    .map(([selection, legs]) => ({
      ...base,
      selection,
      pointsLine: selection === main ? (m.statistics?.pointsLine ?? null) : null,
      playType: legs[0].playType ?? m.playType,
      stake: round2(legs.reduce((sum, l) => sum + l.stake, 0)),
      odds: legs.length === 1 ? legs[0].odds : null,
      result: legs.length === 1 ? legs[0].result : "PENDING",
      ...(legs.length > 1 ? { legs: legs.map((l) => ({ stake: l.stake, odds: l.odds, result: l.result })) } : {}),
      parts: partsFor(selection),
    }));
}

/**
 * The same game saved twice becomes one: e.g. an alarm added from Matchups and
 * a bet from a slip that showed another time, found when you edit one to the
 * other's time. `from`'s bet joins `into` the way a scanned bet joins a match you
 * already have (in place of the auto-filled pick; a different pick makes a split
 * bet), its Reflex Pong label, notes, screenshots and the stats `into` is missing
 * go with it, and `from` is deleted. Refused before anything changes when both
 * have a bet on the same pick: then one of them has to be deleted by hand.
 */
export async function combineMatches(prisma: PrismaClient, userId: string, fromId: string, intoId: string, now = new Date()): Promise<void> {
  if (fromId === intoId) return;
  const [from, into] = await Promise.all([
    prisma.match.findFirst({ where: { id: fromId, userId }, select: combinableSelect }),
    prisma.match.findFirst({ where: { id: intoId, userId }, select: combinableSelect }),
  ]);
  if (!from || !into) throw new ServiceError("Match not found.", 404, "not_found");

  const picks = betPicks(from);
  const intoBet = into.bet && !into.bet.autoFilled ? into.bet : null;
  const have: (Selection | null)[] = intoBet ? (intoBet.legs.length ? intoBet.legs.map((l) => l.selection as Selection) : [(into.statistics?.selection as Selection | null) ?? null]) : [];
  const intoParts = readParts(intoBet?.slipParts) ?? [];
  const intoSlip = (pick: Selection) => intoParts.some((x) => x.pick === pick);
  const refuse = (why: string) => new ServiceError(`${why} Delete the one you don't want instead.`, 409, "cannot_combine");
  // Checked before anything changes.
  for (const p of picks) {
    if (!intoBet) break;
    if (!p.selection || have.includes(null)) throw refuse("One of the bets has no pick, so they can't be combined.");
    if (have.includes(p.selection) && !p.parts && !intoSlip(p.selection)) {
      throw refuse(`Both have a bet on ${selectionName(p.selection)} and neither was read from a bet slip, so it isn't clear which is right.`);
    }
  }
  if (new Set([...have, ...picks.map((p) => p.selection)]).size > 3) throw new ServiceError("Together they'd have more than 3 picks: a match can have at most 3.", 409, "too_many_picks");

  for (const p of picks) {
    const both = Boolean(intoBet && p.selection && have.includes(p.selection));
    if (both && !(p.parts && intoSlip(p.selection!))) {
      // The same bet saved twice (e.g. recorded from the alarm, and read from the slip): the one from the slip is kept.
      if (p.parts) await replacePick(prisma, userId, intoId, p, now);
      continue;
    }
    try {
      // A new pick (a split bet), the bet in place of the auto-filled pick, or more slip bets on the same pick.
      await addPickToMatch(prisma, userId, intoId, p, now);
    } catch (err) {
      // Both from slips, and the same slip bets: it's there already.
      if (both && err instanceof ServiceError && err.code === "duplicate") continue;
      throw err;
    }
  }

  const after = await prisma.matchStatistics.findUnique({ where: { matchId: intoId } });
  const mine = from.statistics;
  const fill: Record<string, unknown> = {};
  if (mine) {
    // The pair's O/U record, whatever the pick.
    if (after?.ouStats == null && mine.ouStats != null) Object.assign(fill, { ouStats: mine.ouStats, ouHitRate: mine.ouHitRate });
    // Neither had a bet: the pick goes over if the other has none.
    if (!picks.length && !after?.selection && mine.selection) Object.assign(fill, { selection: mine.selection, pointsLine: mine.pointsLine });
    const took = picks.length > 0 && (into.statistics?.selection ?? null) !== (after?.selection ?? null);
    if (took) {
      // Its bet's pick replaced the other's: so do that pick's EDGE and line limit.
      Object.assign(fill, { edge: mine.edge, lineLimit: mine.lineLimit });
    } else if ((fill.selection ?? after?.selection ?? null) === mine.selection) {
      for (const f of ["pointsLine", "edge", "lineLimit"] as const) if (after?.[f] == null && mine[f] != null) fill[f] = mine[f];
    }
  }
  const data: Prisma.MatchUpdateInput = {
    ...(from.reflexPong && !into.reflexPong ? { reflexPong: true } : {}),
    ...(from.notes && from.notes !== into.notes ? { notes: [into.notes, from.notes].filter(Boolean).join("\n").slice(0, 500) } : {}),
    ...(!into.competition && from.competition ? { competition: from.competition } : {}),
    ...(fill.selection ? { playType: playTypeFor(mine?.selection as Selection, from.playType), stakeUnits: from.stakeUnits, odds: from.odds } : {}),
    ...(Object.keys(fill).length ? { statistics: { upsert: { create: fill, update: fill } } } : {}),
  };
  await prisma.$transaction([
    prisma.match.update({ where: { id: intoId }, data }),
    prisma.matchSource.createMany({ data: from.sources.map((s) => ({ matchId: intoId, screenshotId: s.screenshotId })), skipDuplicates: true }),
    prisma.match.delete({ where: { id: fromId } }),
  ]);
}
