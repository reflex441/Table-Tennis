/**
 * Integration tests against a real PostgreSQL database. They run only when
 * TEST_DATABASE_URL points to a disposable, migrated database:
 *
 *   TEST_DATABASE_URL=postgresql://... npx prisma migrate deploy   (with DATABASE_URL set to it)
 *   TEST_DATABASE_URL=postgresql://... npm test
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { createPrismaStore } from "@/lib/alarms/prisma-store";
import { dispatchDueAlarms, type PushSender } from "@/lib/alarms/dispatcher";
import { acknowledgeAlarm, applyDefaultReminder, changeAlarmState, createMatchWithAlarm, fillStatsFromH2H, listRingingAlarms, toMatchDTO, updateMatch } from "@/lib/alarms/service";
import { matchInputSchema } from "@/lib/validation/match";
import { getGeminiApiKey, getSettings, updateSettings } from "@/lib/settings";
import { createPastBet, deleteBet, updateBet } from "@/lib/bets/service";
import { listBetRows } from "@/lib/bets/queries";
import { lookupPair, searchPlayers } from "@/lib/tt/queries";
import { summarize, summarizeBy } from "@/lib/bets/profit";
import { authenticate, registerUser, setPassword, updateDisplayName } from "@/lib/auth/accounts";
import { createInvite, deleteInvite, listInvites } from "@/lib/auth/invites";
import { getMatch, listMatches } from "@/lib/alarms/queries";
import { deleteMatch } from "@/lib/alarms/service";
import { getLeaderboard } from "@/lib/leaderboard";
import { deleteOldScreenshots, storageLimitMb, storageUsage } from "@/lib/storage";
import { createHmac } from "node:crypto";
import { SESSION_MAX_AGE_S, getSessionSecret, verifySessionToken } from "@/lib/auth/session";
import { deleteExpiredAuthRows, endSession, resolveSession, revokeOtherSessions, startSession } from "@/lib/auth/sessions";
import { createResetKey, resetPasswordWithKey } from "@/lib/auth/password-reset";
import { rateLimited } from "@/lib/auth/rate-limit";
import { LOCAL_PACE, ONLINE_PACE, storeEvents, syncStatus, syncTableTennis } from "@/lib/tt/sync";
import { getMatchDetail, listUpcoming } from "@/lib/tt/queries";
import { historyMeetings, meetings, newPairHistory, type Pair } from "@/lib/tt/pair-history";
import { BetsApiError, type BetsApi, type ParsedOdds } from "@/lib/tt/betsapi";
import { copyBets, getTailProfile, getTailedAccount } from "@/lib/tailing";
import { setAvatar, toPublicUser } from "@/lib/auth/accounts";
import { capitalizeStoredCompetitions, shortenStoredPlayerNames } from "@/lib/matching/tidy-names";
import { guessCompetition, ownerLeagueIndex } from "@/lib/bets/league-guess";
import { getPublicProfile } from "@/lib/profiles";
import { listReflexPong, sortReflexPong } from "@/lib/bets/reflex-sort";
import { findSlipReferences } from "@/lib/bets/slip-match";
import { slipPlayType } from "@/lib/bets/slip-play";
import { createNbaBet, deleteNbaBet, listNbaBets, updateNbaBet } from "@/lib/nba/service";
import { gradePendingNbaBets } from "@/lib/nba/grading-service";
import { fakeEspn } from "./fixtures/espn";
import { matchDedupeKey } from "@/lib/matching/dedupe";
import { nbaDedupeKey } from "@/lib/nba/parse";
import { autoFillBets } from "@/lib/bets/auto-fill";
import { deleteIdleMatches } from "@/lib/alarms/idle-matches";
import { recordUsage, usageLast30Days } from "@/lib/usage/meter";
import { listAccounts, setNbaTailing } from "@/lib/auth/account-list";
import { recordVisit } from "@/lib/auth/last-seen";
import { pastBetSuggestions } from "@/lib/bets/past-games-query";
import { applyNameFixes, checkNames, editDistance } from "@/lib/matching/name-check";
import { fillMissingStats } from "@/lib/tt/fill-stats";
import { Client } from "pg";
import { copyDatabase } from "@/lib/db-copy";
import { copyNbaBets, getNbaTail } from "@/lib/nba/tailing";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("PostgreSQL integration", () => {
  let prisma: PrismaClient;
  let other: PrismaClient;
  let userId: string;

  // Sessions are signed with a fixed secret here: one generated and cached by the module would outlive the
  // AppSecret row that every test truncates (the test of that generated secret removes this one itself).
  const savedSecret = process.env.SESSION_SECRET;
  beforeAll(() => {
    process.env.SESSION_SECRET ??= "integration-test-session-secret";
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    other = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });

  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = savedSecret;
    await prisma?.$disconnect();
    await other?.$disconnect();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      `TRUNCATE "BetLeg", "Bet", "NotificationDelivery", "InAppNotification", "Alarm", "MatchStatistics", "MatchSource", "Match", "PushSubscription", "Settings", "Screenshot", "User", "AppSecret", "UsageDay", "RateLimit", "TtEvent", "TtPlayer", "TtSync" CASCADE`,
    );
    userId = (await prisma.user.create({ data: { email: "owner@example.com", name: "Owner" } })).id;
  });

  const input = (over: Record<string, unknown> = {}) =>
    matchInputSchema.parse({
      player1: "Varcl J",
      player2: "Jan S",
      competition: "Czech Liga Pro",
      startsAt: "2030-09-21T18:00:00Z",
      timezone: "Europe/Prague",
      reminderMinutes: 5,
      selection: "OVER",
      ouStats: "20/9",
      ouHitRate: 69,
      edge: 47,
      ...over,
    });

  it("creates a match with statistics and an alarm at startsAt - reminder", async () => {
    const res = await createMatchWithAlarm(prisma, userId, input(), new Date("2030-09-21T12:00:00Z"));
    expect(res.status).toBe("created");
    if (res.status !== "created") return;
    expect(res.match.alarm?.fireAt.toISOString()).toBe("2030-09-21T17:55:00.000Z");
    expect(res.match.statistics?.edge).toBe(47);
  });

  it("a bot play from the Matchups page keeps the last line it holds at", async () => {
    const res = await createMatchWithAlarm(prisma, userId, input({ playType: "BOT", stakeUnits: 1.5, pointsLine: 74.5, lineLimit: 77.5 }), new Date("2030-09-21T12:00:00Z"));
    expect(res.status).toBe("created");
    if (res.status !== "created") return;
    const dto = toMatchDTO(res.match);
    expect(dto).toMatchObject({ playType: "BOT", stakeUnits: 1.5, statistics: { selection: "OVER", pointsLine: 74.5, lineLimit: 77.5 } });
    // Editing something else keeps it; anything added without one has none.
    const edited = await updateMatch(prisma, userId, res.match.id, { notes: "checked" });
    expect(toMatchDTO(edited).statistics.lineLimit).toBe(77.5);
    const plain = await createMatchWithAlarm(prisma, userId, input({ player1: "Other A", player2: "Other B" }), new Date("2030-09-21T12:00:00Z"));
    expect(plain.status === "created" && toMatchDTO(plain.match).statistics.lineLimit).toBeNull();
  });

  it("prevents duplicate alarms (exact and same players in either order)", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    expect((await createMatchWithAlarm(prisma, userId, input(), now)).status).toBe("created");
    expect((await createMatchWithAlarm(prisma, userId, input({ player1: "Jan S", player2: "Varcl J" }), now)).status).toBe("duplicate");
    expect((await createMatchWithAlarm(prisma, userId, input({ startsAt: "2030-09-21T19:00:00Z" }), now)).status).toBe("similar");
    expect((await createMatchWithAlarm(prisma, userId, input({ startsAt: "2030-09-21T19:00:00Z", allowSimilar: true }), now)).status).toBe("created");
    // Concurrent identical requests: the unique constraint lets only one through.
    const results = await Promise.all([1, 2, 3].map(() => createMatchWithAlarm(prisma, userId, input({ startsAt: "2030-09-22T18:00:00Z" }), now)));
    expect(results.filter((r) => r.status === "created")).toHaveLength(1);
  });

  it("claims each due alarm exactly once across concurrent dispatchers", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    for (let i = 0; i < 10; i++) {
      await createMatchWithAlarm(prisma, userId, input({ player1: `Player ${i}`, startsAt: `2030-09-21T18:${String(i).padStart(2, "0")}:00Z` }), now);
    }
    await prisma.pushSubscription.create({ data: { endpoint: "https://push.example/1", p256dh: "k", auth: "a", userId } });
    const sent: string[] = [];
    const push: PushSender = {
      async send(_sub, payload) {
        sent.push(payload.tag);
        return { ok: true };
      },
    };
    const at = () => new Date("2030-09-21T18:00:00Z");
    const reports = await Promise.all([
      dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: at, batchSize: 4 }),
      dispatchDueAlarms({ store: createPrismaStore(other), push, now: at, batchSize: 4 }),
      dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: at, batchSize: 4 }),
    ]);
    // Second round picks up whatever the first round's batch limits left behind.
    await dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: at });
    expect(new Set(sent).size).toBe(sent.length);
    // Matches at 18:00-18:05 are due at 18:00 (5 min reminder).
    expect(sent).toHaveLength(6);
    expect(reports.reduce((n, r) => n + r.claimed, 0)).toBeLessThanOrEqual(6);
    expect(await prisma.inAppNotification.count()).toBe(6);
    expect(await prisma.notificationDelivery.count({ where: { status: "SENT" } })).toBe(6);
  });

  it("stores the Gemini key server-side and never exposes it in settings", async () => {
    const key = "AIzaSyD-test-key-for-integration-0000";
    const saved = await updateSettings(prisma, userId, { geminiApiKey: key });
    expect(saved.geminiKeySource).toBe("settings");
    expect(saved.geminiKeyHint).toBe("…0000");
    expect(JSON.stringify(await getSettings(prisma, userId))).not.toContain(key);
    expect(await getGeminiApiKey(prisma, userId)).toBe(key);
    const removed = await updateSettings(prisma, userId, { geminiApiKey: null });
    expect(removed.geminiKeySource).toBe("none");
  });

  it("rings until confirmed: repeats are claimed once and stop after 'bet placed'", async () => {
    const now = new Date("2030-09-21T17:00:00Z");
    const res = await createMatchWithAlarm(prisma, userId, input(), now);
    if (res.status !== "created") throw new Error("not created");
    await prisma.pushSubscription.create({ data: { endpoint: "https://push.example/laptop", p256dh: "k", auth: "a", deviceType: "desktop", userId } });
    await prisma.pushSubscription.create({ data: { endpoint: "https://push.example/phone", p256dh: "k", auth: "a", deviceType: "mobile", userId } });
    const sent: { endpoint: string; requireAck: boolean }[] = [];
    const push: PushSender = {
      async send(sub, payload) {
        sent.push({ endpoint: sub.endpoint, requireAck: Boolean(payload.requireAck) });
        return { ok: true };
      },
    };
    await dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: () => new Date("2030-09-21T17:55:00Z") });
    expect(sent).toHaveLength(2);
    expect((await listRingingAlarms(prisma, userId, new Date("2030-09-21T17:55:05Z"))).map((m) => m.id)).toEqual([res.match.id]);

    // Two dispatchers race for the same repeat: only one sends it, and only to the laptop.
    const at = () => new Date("2030-09-21T17:55:31Z");
    await Promise.all([
      dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: at }),
      dispatchDueAlarms({ store: createPrismaStore(other), push, now: at }),
    ]);
    expect(sent.slice(2)).toEqual([{ endpoint: "https://push.example/laptop", requireAck: true }]);

    const alarmId = res.match.alarm!.id;
    const acked = await acknowledgeAlarm(prisma, userId, alarmId, "placed", new Date("2030-09-21T17:55:40Z"));
    expect(acked.alarm?.ackAction).toBe("placed");
    expect(await listRingingAlarms(prisma, userId, new Date("2030-09-21T17:55:45Z"))).toEqual([]);
    await dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: () => new Date("2030-09-21T17:56:30Z") });
    expect(sent).toHaveLength(3);

    // The bet is placed (Pending): rescheduling doesn't make it ring again.
    const updated = await updateMatch(prisma, userId, res.match.id, { reminderMinutes: 4 }, new Date("2030-09-21T17:55:50Z"));
    expect(updated.alarm).toMatchObject({ ackAction: "placed", reminderMinutes: 4 });
    expect(updated.alarm?.ackAt).not.toBeNull();
    await dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: () => new Date("2030-09-21T17:57:30Z") });
    expect(sent).toHaveLength(3);
  });

  it("classifies bot/personal plays and tracks bet profit in units", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const botRes = await createMatchWithAlarm(prisma, userId, input({ stakeUnits: 2 }), now);
    const personalRes = await createMatchWithAlarm(prisma, userId, input({ player1: "Novak P", player2: "Kral T", selection: null, startsAt: "2030-09-21T19:00:00Z" }), now);
    if (botRes.status !== "created" || personalRes.status !== "created") throw new Error("not created");
    expect(botRes.match.playType).toBe("BOT");
    expect(personalRes.match.playType).toBe("PERSONAL");

    // "I've placed the bet" records the bet; the stake defaults to the one set at upload.
    const acked = await acknowledgeAlarm(prisma, userId, botRes.match.alarm!.id, "placed", now, { odds: 1.9 });
    expect(acked.bet).toMatchObject({ stake: 2, odds: 1.9, result: "PENDING", profit: null });
    // Acknowledging again keeps a single bet.
    await acknowledgeAlarm(prisma, userId, botRes.match.alarm!.id, "placed", now);
    expect(await prisma.bet.count()).toBe(1);

    const won = await updateBet(prisma, userId, botRes.match.id, { result: "WON" }, now);
    expect(won.profit).toBe(1.8);
    expect(won.settledAt).not.toBeNull();

    // Settling a match without a recorded bet records it with the default stake: 1u, personal plays too.
    const lost = await updateBet(prisma, userId, personalRes.match.id, { result: "LOST" }, now);
    expect(lost).toMatchObject({ stake: 1, profit: -1 });

    // Skipping does not record a bet.
    const skipRes = await createMatchWithAlarm(prisma, userId, input({ player1: "X", player2: "Y", startsAt: "2030-09-21T20:00:00Z" }), now);
    if (skipRes.status !== "created") throw new Error("not created");
    expect((await acknowledgeAlarm(prisma, userId, skipRes.match.alarm!.id, "skipped", now)).bet).toBeNull();

    const rows = await listBetRows(prisma, userId);
    // Existing bets get their matchups from the stored O/U record (20/9 -> 29).
    expect(rows.every((r) => r.matchups === 29)).toBe(true);
    expect(summarize(rows.filter((r) => r.playType === "BOT")).profit).toBe(1.8);
    expect(summarize(rows.filter((r) => r.playType === "PERSONAL")).profit).toBe(-1);
    expect((await listBetRows(prisma, userId, { playType: "PERSONAL" })).map((r) => r.matchId)).toEqual([personalRes.match.id]);

    // Re-classifying a match moves its bet to the other group.
    await updateMatch(prisma, userId, personalRes.match.id, { playType: "BOT" }, now);
    expect((await listBetRows(prisma, userId, { playType: "BOT" })).length).toBe(2);

    // Odds filled in at upload (the average odds) become the bet's odds.
    const withOdds = await createMatchWithAlarm(prisma, userId, input({ player1: "S", player2: "T", startsAt: "2030-09-21T22:00:00Z", stakeUnits: 1, odds: 1.85 }), now);
    if (withOdds.status !== "created") throw new Error("not created");
    expect(withOdds.match.odds).toBe(1.85);
    const placed = await acknowledgeAlarm(prisma, userId, withOdds.match.alarm!.id, "placed", now);
    expect(placed.bet).toMatchObject({ stake: 1, odds: 1.85 });
    expect((await updateBet(prisma, userId, withOdds.match.id, { result: "WON" }, now)).profit).toBe(0.85);
    // Changing the average-odds setting later never touches existing bets.
    await updateSettings(prisma, userId, { useAverageOdds: true, averageOdds: 1.5 });
    await updateSettings(prisma, userId, { useAverageOdds: false });
    expect(await prisma.bet.findUnique({ where: { matchId: withOdds.match.id } })).toMatchObject({ odds: 1.85, profit: 0.85 });
    expect(await prisma.bet.findUnique({ where: { matchId: botRes.match.id } })).toMatchObject({ odds: 1.9, profit: 1.8 });
    await deleteBet(prisma, userId, withOdds.match.id);

    await deleteBet(prisma, userId, botRes.match.id);
    expect(await prisma.bet.count()).toBe(1);
  });

  it("reschedules on edit and ignores cancelled alarms", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const res = await createMatchWithAlarm(prisma, userId, input(), now);
    if (res.status !== "created") throw new Error("not created");
    const updated = await updateMatch(prisma, userId, res.match.id, { reminderMinutes: 15 }, now);
    expect(updated.alarm?.fireAt.toISOString()).toBe("2030-09-21T17:45:00.000Z");
    expect(updated.alarm?.generation).toBe(2);

    await changeAlarmState(prisma, userId, res.match.id, "cancel", now);
    const report = await dispatchDueAlarms({ store: createPrismaStore(prisma), push: null, now: () => new Date("2030-09-21T17:50:00Z") });
    expect(report.claimed).toBe(0);

    const reactivated = await changeAlarmState(prisma, userId, res.match.id, "reactivate", now);
    expect(reactivated.alarm?.status).toBe("SCHEDULED");
  });

  it("first account takes over data created before accounts; later accounts start empty", async () => {
    await prisma.user.deleteMany();
    const orphan = await prisma.match.create({ data: { player1: "A", player2: "B", startsAt: new Date("2030-09-21T18:00:00Z"), timezone: "UTC", dedupeKey: "orphan" } });
    await prisma.settings.create({ data: { unitSize: 25 } });
    const first = await registerUser(prisma, { email: " Will@Example.com ", name: "Will", password: "correct horse" });
    expect(first.email).toBe("will@example.com");
    expect((await prisma.match.findUnique({ where: { id: orphan.id } }))!.userId).toBe(first.id);
    expect((await getSettings(prisma, first.id)).unitSize).toBe(25);
    // Everyone after the first account needs an invite key from the owner.
    const second = await registerUser(prisma, { email: "sam@example.com", name: "Sam", password: "another one", inviteKey: (await createInvite(prisma, first.id)).code });
    expect(await listMatches(prisma, second.id, null)).toEqual([]);
    expect((await getSettings(prisma, second.id)).unitSize).toBe(10);
    // Each account has its own Gemini key.
    await updateSettings(prisma, first.id, { geminiApiKey: "AIzaSyFirstUsersKey000000000000000" });
    expect(await getGeminiApiKey(prisma, second.id)).toBe("");

    await expect(registerUser(prisma, { email: "WILL@example.com", name: "x", password: "whatever1", inviteKey: (await createInvite(prisma, first.id)).code })).rejects.toMatchObject({ status: 409 });
    expect((await authenticate(prisma, "will@example.com", "correct horse"))?.id).toBe(first.id);
    expect(await authenticate(prisma, "will@example.com", "wrong")).toBeNull();
    expect(await authenticate(prisma, "nobody@example.com", "correct horse")).toBeNull();
  });

  it("new accounts need a one-time invite key from the owner", async () => {
    // userId is the first account: the owner.
    const reg = (email: string, inviteKey?: string) => registerUser(prisma, { email, name: email.split("@")[0], password: "password123", inviteKey });
    await expect(reg("a@example.com")).rejects.toMatchObject({ status: 403, code: "invite_required" });
    await expect(reg("a@example.com", "TT-AAAA-BBBB-CCCC")).rejects.toMatchObject({ status: 403, code: "invite_invalid" });

    const key = await createInvite(prisma, userId);
    expect(key.code).toMatch(/^TT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    // Typed loosely (lower case, no dashes) still works - once.
    const amy = await reg("amy@example.com", key.code.toLowerCase().replace(/-/g, " "));
    await expect(reg("bob@example.com", key.code)).rejects.toMatchObject({ code: "invite_invalid" });
    expect((await listInvites(prisma, userId)).find((k) => k.id === key.id)).toMatchObject({ usedBy: "amy", usedAt: expect.any(String) });

    // A sign-up that fails (email taken) doesn't use the key up.
    const spare = await createInvite(prisma, userId);
    await expect(reg("AMY@example.com", spare.code)).rejects.toMatchObject({ status: 409 });
    expect((await listInvites(prisma, userId)).find((k) => k.id === spare.id)?.usedAt).toBeNull();

    // Two people with the same key at the same moment: only one gets in.
    const race = await Promise.allSettled([reg("c1@example.com", spare.code), reg("c2@example.com", spare.code)]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);

    // Only the owner makes, sees or cancels keys; used keys can't be cancelled.
    await expect(createInvite(prisma, amy.id)).rejects.toMatchObject({ status: 403 });
    await expect(listInvites(prisma, amy.id)).rejects.toMatchObject({ status: 403 });
    await expect(deleteInvite(prisma, userId, key.id)).rejects.toMatchObject({ status: 409 });
    const unused = await createInvite(prisma, userId);
    await deleteInvite(prisma, userId, unused.id);
    await expect(reg("d@example.com", unused.code)).rejects.toMatchObject({ code: "invite_invalid" });

    // An account without a password can't be taken over with an invite key and its
    // email: the key isn't used up, and the owner makes that account a password reset key instead.
    const noPassword = await prisma.user.create({ data: { email: "g@example.com", name: "Gee" } });
    const invite = await createInvite(prisma, userId);
    await expect(reg("G@example.com", invite.code)).rejects.toMatchObject({ status: 409, code: "email_taken" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: noPassword.id } })).passwordHash).toBeNull();
    expect((await listInvites(prisma, userId)).find((k) => k.id === invite.id)?.usedAt).toBeNull();

    // Setting / changing a password.
    const nopass = await prisma.user.create({ data: { email: "n@example.com", name: "N" } });
    await setPassword(prisma, nopass.id, { password: "first-pass" });
    await expect(setPassword(prisma, nopass.id, { currentPassword: "wrong", password: "second-pass" })).rejects.toMatchObject({ status: 403 });
    await setPassword(prisma, nopass.id, { currentPassword: "first-pass", password: "second-pass" });
    expect((await authenticate(prisma, "n@example.com", "second-pass"))?.id).toBe(nopass.id);
  });

  it("keeps each account's matches, alarms and devices separate", async () => {
    const bob = (await prisma.user.create({ data: { email: "bob@example.com", name: "Bob" } })).id;
    const now = new Date("2030-09-21T12:00:00Z");
    const mine = await createMatchWithAlarm(prisma, userId, input(), now);
    // The same match is not a duplicate for another account.
    const his = await createMatchWithAlarm(prisma, bob, input(), now);
    if (mine.status !== "created" || his.status !== "created") throw new Error("not created");

    expect((await listMatches(prisma, bob, null)).map((m) => m.id)).toEqual([his.match.id]);
    expect(await getMatch(prisma, bob, mine.match.id)).toBeNull();
    await expect(updateMatch(prisma, bob, mine.match.id, { notes: "hacked" }, now)).rejects.toMatchObject({ status: 404 });
    await expect(changeAlarmState(prisma, bob, mine.match.id, "cancel", now)).rejects.toMatchObject({ status: 404 });
    await expect(acknowledgeAlarm(prisma, bob, mine.match.alarm!.id, "placed", now)).rejects.toMatchObject({ status: 404 });
    await expect(updateBet(prisma, bob, mine.match.id, { result: "WON" }, now)).rejects.toMatchObject({ status: 404 });
    await expect(deleteMatch(prisma, bob, mine.match.id)).rejects.toMatchObject({ status: 404 });
    expect(await getMatch(prisma, userId, mine.match.id)).not.toBeNull();

    // Alarms go only to the owner's devices, using the owner's settings.
    await prisma.pushSubscription.create({ data: { endpoint: "https://push.example/mine", p256dh: "k", auth: "a", userId } });
    await prisma.pushSubscription.create({ data: { endpoint: "https://push.example/bob", p256dh: "k", auth: "a", userId: bob } });
    await updateSettings(prisma, bob, { inAppEnabled: false });
    const sent: string[] = [];
    const push: PushSender = {
      async send(sub) {
        sent.push(sub.endpoint);
        return { ok: true };
      },
    };
    await dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: () => new Date("2030-09-21T17:55:00Z") });
    expect(sent.sort()).toEqual(["https://push.example/bob", "https://push.example/mine"]);
    const inApp = await prisma.inAppNotification.findMany({ select: { userId: true } });
    expect(inApp).toEqual([{ userId }]); // Bob turned in-app notifications off
  });

  it("ranks everyone by units, and by ROI only with enough settled bets", async () => {
    const mk = async (email: string, name: string) => (await prisma.user.create({ data: { email, name } })).id;
    const ann = await mk("ann@example.com", "Ann");
    const ben = await mk("ben@example.com", "Ben");
    const cat = await mk("cat@example.com", "Cat");
    let n = 0;
    const bets = async (owner: string, list: { stake: number; profit: number; result: "WON" | "LOST" | "VOID"; type?: "BOT" | "PERSONAL" }[]) => {
      for (const b of list) {
        n++;
        await prisma.match.create({
          data: {
            userId: owner,
            player1: `P${n}`,
            player2: `Q${n}`,
            startsAt: new Date(Date.UTC(2030, 0, 1, 0, n)),
            timezone: "UTC",
            dedupeKey: `k${n}`,
            playType: b.type ?? "BOT",
            bet: { create: { stake: b.stake, odds: 2, result: b.result, profit: b.profit } },
          },
        });
      }
    };
    // Ann: +3u from 10u staked (ROI 30%). Ben: +4u from 20u (ROI 20%). Cat: only 2 bets.
    await bets(ann, [{ stake: 5, profit: 5, result: "WON" }, { stake: 5, profit: -2, result: "LOST" }, { stake: 1, profit: 0, result: "VOID", type: "PERSONAL" }]);
    await bets(ben, [{ stake: 10, profit: 10, result: "WON" }, { stake: 10, profit: -6, result: "LOST" }, { stake: 1, profit: 0, result: "VOID" }]);
    await bets(cat, [{ stake: 1, profit: 50, result: "WON" }, { stake: 1, profit: 50, result: "WON" }]);

    const board = await getLeaderboard(prisma, { currentUserId: cat, minBets: 3 });
    // Units: no minimum, so Cat (2 bets) leads. ROI: only accounts with enough bets.
    expect(board.byProfit.map((r) => [r.name, r.profit, r.rank])).toEqual([["Cat", 100, 1], ["Ben", 4, 2], ["Ann", 3, 3]]);
    expect(board.byRoi.map((r) => [r.name, r.roi])).toEqual([["Ann", 30], ["Ben", 20]]);
    expect(board.me).toMatchObject({ name: "Cat", bets: 2, rankProfit: 1, rankRoi: null, hidden: false });
    expect(JSON.stringify(board)).not.toContain("@example.com");

    // Emails in LEADERBOARD_ALWAYS_SHOW are ranked by ROI below the minimum (others still need it).
    process.env.LEADERBOARD_ALWAYS_SHOW = "someone@else.com, CAT@example.com";
    try {
      const withCat = await getLeaderboard(prisma, { currentUserId: cat, minBets: 3 });
      expect(withCat.byRoi.map((r) => r.name)).toEqual(["Cat", "Ann", "Ben"]);
      expect(withCat.me).toMatchObject({ rankProfit: 1, rankRoi: 1 });
      expect(JSON.stringify(withCat)).not.toContain("@example.com");
    } finally {
      delete process.env.LEADERBOARD_ALWAYS_SHOW;
    }

    // A new display name shows on the leaderboard straight away.
    await updateDisplayName(prisma, ben, "  Benny  ");
    expect((await getLeaderboard(prisma, { currentUserId: cat, minBets: 3 })).byProfit[1].name).toBe("Benny");

    // Opting out hides the account; filtering by play type uses only those bets.
    await updateSettings(prisma, ben, { showOnLeaderboard: false });
    expect((await getLeaderboard(prisma, { currentUserId: ann, minBets: 3 })).byProfit.map((r) => r.name)).toEqual(["Cat", "Ann"]);
    expect((await getLeaderboard(prisma, { currentUserId: ann, minBets: 1, playType: "PERSONAL" })).byProfit.map((r) => r.name)).toEqual(["Ann"]);
    expect((await getLeaderboard(prisma, { currentUserId: ann })).minBets).toBe(100);

    // A split bet on a bot match: a bot UNDER (+1u) and a personal SWEEP (-0.5u). Each tab counts its own pick.
    await prisma.match.create({
      data: {
        userId: cat,
        player1: "Split",
        player2: "Bet",
        startsAt: new Date(Date.UTC(2030, 1, 1)),
        timezone: "UTC",
        dedupeKey: "split-1",
        playType: "BOT",
        bet: {
          create: {
            stake: 1.5,
            odds: 1.33,
            result: "WON",
            profit: 0.5,
            legs: {
              create: [
                { position: 0, selection: "UNDER", stake: 1, odds: 2, result: "WON", profit: 1 },
                { position: 1, selection: "SWEEP", stake: 0.5, odds: 3, result: "LOST", profit: -0.5, playType: "PERSONAL" },
              ],
            },
          },
        },
      },
    });
    const all = await getLeaderboard(prisma, { currentUserId: cat, minBets: 1 });
    expect(all.me).toMatchObject({ bets: 3, profit: 100.5, staked: 3.5 });
    const bot = await getLeaderboard(prisma, { currentUserId: cat, minBets: 1, playType: "BOT" });
    expect(bot.me).toMatchObject({ bets: 3, won: 3, profit: 101, staked: 3 });
    const personal = await getLeaderboard(prisma, { currentUserId: cat, minBets: 1, playType: "PERSONAL" });
    expect(personal.me).toMatchObject({ bets: 1, lost: 1, profit: -0.5, staked: 0.5 });
    expect(personal.byProfit.map((r) => r.name)).toEqual(["Ann", "Cat"]);

    // The old Reflex Pong label doesn't take a play out of Bot or Personal any more.
    await prisma.match.updateMany({ where: { userId: cat, player1: "Split" }, data: { reflexPong: true } });
    const botNow = await getLeaderboard(prisma, { currentUserId: cat, minBets: 1, playType: "BOT" });
    expect(botNow.me).toMatchObject({ bets: 3, profit: 101 });
    expect((await getLeaderboard(prisma, { currentUserId: cat, minBets: 1 })).me).toMatchObject({ bets: 3, profit: 100.5 });
  });

  it("password reset keys: made by the owner for one account, work once and sign it out everywhere", async () => {
    const nopass = await prisma.user.create({ data: { email: "g@example.com", name: "Gee" } });
    const other = await prisma.user.create({ data: { email: "o@example.com", name: "O" } });
    // Only the owner, never for themselves, and only for an account that exists.
    await expect(createResetKey(prisma, other.id, nopass.id)).rejects.toMatchObject({ status: 403 });
    await expect(createResetKey(prisma, userId, userId)).rejects.toMatchObject({ status: 400 });
    await expect(createResetKey(prisma, userId, "nobody")).rejects.toMatchObject({ status: 404 });

    const first = await createResetKey(prisma, userId, nopass.id);
    const key = await createResetKey(prisma, userId, nopass.id);
    expect(key.code).toMatch(/^PR-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    // A newer key replaces the older one.
    await expect(resetPasswordWithKey(prisma, first.code, "new-password-1")).rejects.toMatchObject({ status: 403, code: "reset_invalid" });

    const before = await startSession(prisma, nopass.id);
    // Typed loosely still works - once; it keeps the account and its data.
    const back = await resetPasswordWithKey(prisma, key.code.toLowerCase().replace(/-/g, " "), "new-password-1");
    expect(back).toMatchObject({ id: nopass.id, name: "Gee" });
    expect((await authenticate(prisma, "g@example.com", "new-password-1"))?.id).toBe(nopass.id);
    expect(await resolveSession(prisma, before.token)).toBeNull();
    await expect(resetPasswordWithKey(prisma, key.code, "new-password-2")).rejects.toMatchObject({ code: "reset_invalid" });

    // Expired keys don't work; two people with the same key at once: only one gets in.
    const late = await createResetKey(prisma, userId, other.id, new Date(Date.now() - 8 * 86_400_000));
    await expect(resetPasswordWithKey(prisma, late.code, "whatever-1")).rejects.toMatchObject({ code: "reset_invalid" });
    const race = await createResetKey(prisma, userId, other.id);
    const both = await Promise.allSettled([resetPasswordWithKey(prisma, race.code, "racer-one-1"), resetPasswordWithKey(prisma, race.code, "racer-two-2")]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("sign-ins are stored: signing out ends one, a password change or 'sign out other devices' ends the rest", async () => {
    const now = new Date();
    const phone = await startSession(prisma, userId, now);
    const laptop = await startSession(prisma, userId, now);
    expect(verifySessionToken(phone.token, await getSessionSecret(prisma))).toEqual({ kind: "session", sessionId: phone.sessionId });
    expect((await resolveSession(prisma, phone.token))?.user.id).toBe(userId);

    // Signing out on the phone: its cookie stops working, even if it was copied; the laptop stays signed in.
    await endSession(prisma, phone.token);
    expect(await resolveSession(prisma, phone.token)).toBeNull();
    expect(await resolveSession(prisma, laptop.token)).toMatchObject({ sessionId: laptop.sessionId });

    // A cookie from before sessions were stored keeps working until the account's sessions are revoked.
    const secret = await getSessionSecret(prisma);
    const payload = `v2.${userId}.${Math.floor(now.getTime() / 1000) + SESSION_MAX_AGE_S}`;
    const legacy = `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
    expect(await resolveSession(prisma, legacy)).toMatchObject({ user: { id: userId }, sessionId: null });

    const desk = await startSession(prisma, userId, now);
    expect(await revokeOtherSessions(prisma, userId, desk.sessionId, new Date(now.getTime() + 1000))).toBe(1);
    expect(await resolveSession(prisma, laptop.token)).toBeNull();
    expect(await resolveSession(prisma, legacy)).toBeNull();
    expect(await resolveSession(prisma, desk.token)).toMatchObject({ sessionId: desk.sessionId });

    // Deleted accounts and expired sessions are gone; housekeeping removes expired rows.
    const old = await startSession(prisma, userId, new Date(now.getTime() - 31 * 86_400_000));
    await prisma.session.update({ where: { id: old.sessionId }, data: { expiresAt: new Date(now.getTime() - 1000) } });
    await deleteExpiredAuthRows(prisma, now);
    expect(await prisma.session.findUnique({ where: { id: old.sessionId } })).toBeNull();
    expect(await prisma.session.findUnique({ where: { id: desk.sessionId } })).not.toBeNull();
  });

  it("rate limits are shared by every server instance (counted in the database)", async () => {
    const t0 = new Date("2026-12-01T10:00:00Z");
    const at = (s: number) => new Date(t0.getTime() + s * 1000);
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await rateLimited(i % 2 ? other : prisma, "login:someone@example.com", 5, 60_000, at(i)));
    expect(results).toEqual([false, false, false, false, false, true]);
    // Counted once each even when they arrive at the same moment.
    const burst = await Promise.all(Array.from({ length: 10 }, () => rateLimited(prisma, "login:burst", 5, 60_000, t0)));
    expect(burst.filter(Boolean)).toHaveLength(5);
    // A new window starts once the last one is over; other keys are separate; nothing readable is stored.
    expect(await rateLimited(prisma, "login:someone@example.com", 5, 60_000, at(61))).toBe(false);
    expect(await rateLimited(prisma, "login:else@example.com", 5, 60_000, at(1))).toBe(false);
    expect((await prisma.rateLimit.findMany()).some((r) => r.key.includes("@"))).toBe(false);
  });

  it("table tennis: BetsAPI matches are synced (pages, missing set scores, history; no odds) and give the H2H", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const t = (minutes: number) => String(Math.floor(now.getTime() / 1000) + minutes * 60);
    const ev = (id: number, minutes: number, status: number, league: { id: string; name: string }, home: number, away: number, sets?: [string, string][]) => ({
      id: String(id),
      sport_id: "92",
      time: t(minutes),
      time_status: String(status),
      league,
      home: { id: String(home), name: `Player ${home}` },
      away: { id: String(away), name: `Player ${away}` },
      ss: sets ? `${sets.filter(([h, a]) => +h > +a).length}-${sets.filter(([h, a]) => +h < +a).length}` : null,
      ...(sets ? { scores: Object.fromEntries(sets.map(([home, away], i) => [String(i + 1), { home, away }])) } : {}),
    });
    const cup = { id: "29128", name: "TT Cup" };
    const liga = { id: "22742", name: "Czech Liga Pro" };
    const other = { id: "1", name: "Setka Cup" };
    // 60 upcoming TT Cup matches (two pages), one between players 1 and 2, a Czech Liga Pro one, and a league that isn't followed.
    const upcoming = [ev(900, 30, 0, cup, 1, 2), ...Array.from({ length: 59 }, (_, i) => ev(1000 + i, 40 + i, 0, cup, 10 + i, 200 + i)), ev(999, 35, 0, other, 7, 8), ev(998, 45, 0, liga, 3, 4)];
    const results = [
      ev(500, -60 * 24, 3, cup, 2, 1, [["11", "9"], ["11", "7"], ["11", "5"]]), // 2 beat 1 3-0, 54 pts (player 2 at home)
      ev(501, -60 * 30, 3, cup, 1, 2, [["11", "13"], ["11", "8"], ["9", "11"], ["11", "6"], ["12", "10"]]), // 1 won 3-2, 102 pts
      { ...ev(502, -60 * 50, 3, liga, 1, 2), ss: "3-1" }, // listed without set scores: read from the event view
    ];
    const viewed = ev(502, -60 * 50, 3, liga, 1, 2, [["11", "5"], ["7", "11"], ["11", "8"], ["11", "9"]]);
    const calls: string[] = [];
    let used = 0;
    const page = <T,>(list: T[], p = 1) => ({ results: list.slice((p - 1) * 50, p * 50), total: list.length });
    const api: BetsApi = {
      async events(kind, { leagueId, day, page: p }) {
        used++;
        calls.push(`${kind}:${leagueId ?? "all"}:${day ?? ""}:${p ?? 1}`);
        if (kind === "upcoming") return page(leagueId ? upcoming.filter((e) => e.league.id === String(leagueId)) : upcoming, p);
        return page(results.filter((e) => e.league.id === String(leagueId) && (!day || day === "20261127")), p);
      },
      async view(ids) {
        used++;
        calls.push(`view:${ids.join(",")}`);
        return ids.includes(502) ? [viewed] : [];
      },
      async odds(id): Promise<ParsedOdds> {
        used++;
        calls.push(`odds:${id}`);
        return id === 900 ? { homeOdds: 2.3, awayOdds: 1.53, totalLine: 74.5, overOdds: 1.833, underOdds: 1.909 } : { homeOdds: null, awayOdds: null, totalLine: null, overOdds: null, underOdds: null };
      },
      remaining: () => 3000,
      used: () => used,
    };

    const first = await syncTableTennis(prisma, { api, now, maxRequests: 200, budgetMs: 60_000 });
    expect(first.error).toBeUndefined();
    // Leagues found from the upcoming list of all table tennis; the other league is ignored.
    const status = await syncStatus(prisma, now);
    expect(status.leagues.map((l) => l.league).sort()).toEqual(["CZECH LIGA PRO", "TT CUP"]);
    expect(await prisma.ttEvent.count({ where: { leagueId: 1 } })).toBe(0);
    // Both pages of upcoming TT Cup matches were read.
    expect(calls).toContain("upcoming:29128::2");
    expect(await prisma.ttEvent.count({ where: { status: 0 } })).toBe(61);
    // The match listed without set scores got them from the event view.
    expect(calls).toContain("view:502");
    expect(await prisma.ttEvent.findUniqueOrThrow({ where: { id: 502 } })).toMatchObject({ homeSets: 3, awaySets: 1, homePoints: [11, 7, 11, 11], awayPoints: [5, 11, 8, 9] });
    // Odds aren't read (they cost server time and aren't needed).
    expect(calls.some((c) => c.startsWith("odds:"))).toBe(false);
    expect(await prisma.ttEvent.findUniqueOrThrow({ where: { id: 900 } })).toMatchObject({ homeOdds: null, totalLine: null });
    // The history goes back day by day, a little each run.
    expect(status.historyProgress).toBeGreaterThan(0);
    expect(status.matches).toBe(64);

    // The list: H2H of players 1 and 2 from player 1's side (2 wins out of 3, a 3-0 loss, a 3-2 and a 3-1 win).
    const list = await listUpcoming(prisma, now);
    const m900 = list.find((m) => m.id === 900)!;
    expect(m900).toMatchObject({ home: { name: "Player 1" }, away: { name: "Player 2" }, line: 74.5, league: "TT CUP" });
    expect(m900.summary).toMatchObject({ matches: 3, aWins: 2, bWins: 1, lastPoints: 54, sweep: { n: 1, of: 3 }, fiveSets: { n: 1 } });
    expect(m900.edge).toBeNull(); // fewer than 5 meetings
    expect(list.find((m) => m.id === 1001)?.summary.matches).toBe(0);
    const detail = (await getMatchDetail(prisma, 900, now))!;
    expect(detail.h2h.map((h) => [h.id, h.aSets, h.bSets])).toEqual([
      [500, 0, 3],
      [501, 3, 2],
      [502, 3, 1],
    ]);
    expect(detail.h2h[0]).toMatchObject({ aPoints: [9, 7, 5], bPoints: [11, 11, 11] });

    // Within 5 minutes nothing is due again except more history; another sync can't run at the same time.
    calls.length = 0;
    await syncTableTennis(prisma, { api, now: new Date(now.getTime() + 60_000), maxRequests: 5, budgetMs: 60_000 });
    expect(calls.every((c) => c.startsWith("ended:"))).toBe(true);
    await prisma.ttSync.update({ where: { key: "lock" }, data: { value: new Date(now.getTime() + 600_000).toISOString() } });
    expect((await syncTableTennis(prisma, { api, now: new Date(now.getTime() + 120_000) })).skipped).toBe("another sync is running");

    // Saving the same match again keeps its set scores when the new copy has none; no token, no sync.
    await storeEvents(prisma, [{ id: 502, leagueId: 22742, league: "CZECH LIGA PRO", time: new Date(), status: 3, home: { id: 1, name: "Player 1" }, away: { id: 2, name: "Player 2" }, homeSets: null, awaySets: null, homePoints: [], awayPoints: [] }]);
    expect(await prisma.ttEvent.findUniqueOrThrow({ where: { id: 502 } })).toMatchObject({ homeSets: 3, homePoints: [11, 7, 11, 11] });
    expect((await syncTableTennis(prisma, { api: null })).skipped).toBe("BETSAPI_TOKEN is not set");
  });

  it("table tennis history loads several pages at a time and picks up where the earlier version stopped", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const league = (id: string, name: string) => ({ id, name });
    const cup = league("29128", "TT Cup");
    const liga = league("22742", "Czech Liga Pro");
    let id = 100;
    const match = (lg: { id: string; name: string }, day: string, i: number) => ({
      id: String(id++),
      sport_id: "92",
      time: String(Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T12:00:00Z`) / 1000 + i * 60),
      time_status: "3",
      league: lg,
      home: { id: String(1 + (i % 7)), name: `P${1 + (i % 7)}` },
      away: { id: String(20 + (i % 5)), name: `Q${20 + (i % 5)}` },
      ss: "3-0",
      scores: { "1": { home: "11", away: "5" }, "2": { home: "11", away: "6" }, "3": { home: "11", away: "7" } },
    });
    // The earlier version had read part of 28 Nov; that day is read again in full. 27 Nov: 120 TT Cup + 60 Liga Pro matches.
    const days: Record<string, unknown[]> = {
      "20261128": [...Array.from({ length: 30 }, (_, i) => match(cup, "20261128", i))],
      "20261127": [...Array.from({ length: 120 }, (_, i) => match(cup, "20261127", i)), ...Array.from({ length: 60 }, (_, i) => match(liga, "20261127", i))],
    };
    await prisma.ttSync.createMany({
      data: [
        { key: "leagues", value: JSON.stringify([{ id: 29128, league: "TT CUP" }, { id: 22742, league: "CZECH LIGA PRO" }]) },
        { key: "leaguesAt", value: now.toISOString() },
        { key: "upcomingAt", value: now.toISOString() },
        { key: "resultsAt", value: now.toISOString() },
        { key: "backfill", value: JSON.stringify({ day: "20261128", leagueIndex: 1, page: 1, done: false }) },
      ],
    });
    let used = 0;
    let inFlight = 0;
    let most = 0;
    const read: string[] = [];
    const api: BetsApi = {
      async events(_kind, { leagueId, day, page = 1 }) {
        used++;
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight--;
        read.push(`${day}:${leagueId}:${page}`);
        const list = (days[day ?? ""] ?? []).filter((e) => (e as { league: { id: string } }).league.id === String(leagueId));
        return { results: list.slice((page - 1) * 50, page * 50), total: list.length };
      },
      view: async () => [],
      odds: async () => ({ homeOdds: null, awayOdds: null, totalLine: null, overOdds: null, underOdds: null }),
      remaining: () => 3000,
      used: () => used,
    };
    const r = await syncTableTennis(prisma, { api, now, maxRequests: 30, budgetMs: 60_000 });
    expect(r.error).toBeUndefined();
    // Both leagues' first pages together, then TT Cup's other pages together.
    expect(most).toBeGreaterThan(1);
    expect(read).toEqual(expect.arrayContaining(["20261128:29128:1", "20261128:22742:1", "20261127:29128:1", "20261127:29128:2", "20261127:29128:3", "20261127:22742:2"]));
    // Each page once: 28 Nov (2 leagues x 1 page) + 27 Nov (3 + 2 pages) + one empty page per league for each older day.
    expect(read.filter((x) => x.startsWith("20261127:")).sort()).toEqual(["20261127:22742:1", "20261127:22742:2", "20261127:29128:1", "20261127:29128:2", "20261127:29128:3"]);
    expect(await prisma.ttEvent.count()).toBe(210);
    // 30 requests, 3 kept for set scores: it stops part-way and carries on from there next time.
    expect(used).toBeLessThanOrEqual(30);
    const state = JSON.parse((await prisma.ttSync.findUniqueOrThrow({ where: { key: "backfill" } })).value);
    expect(state.day < "20261127").toBe(true);
    expect(state.done).toBe(false);
  });

  it("table tennis history: a page that times out doesn't lose the pages that arrived", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const cup = { id: "29128", name: "TT Cup" };
    const liga = { id: "22742", name: "Czech Liga Pro" };
    let id = 5000;
    const match = (lg: { id: string; name: string }, i: number) => ({
      id: String(id++),
      sport_id: "92",
      time: String(Date.parse("2026-11-27T12:00:00Z") / 1000 + i * 60),
      time_status: "3",
      league: lg,
      home: { id: String(1 + (i % 7)), name: `P${1 + (i % 7)}` },
      away: { id: String(20 + (i % 5)), name: `Q${20 + (i % 5)}` },
      ss: "3-0",
      scores: { "1": { home: "11", away: "5" }, "2": { home: "11", away: "6" }, "3": { home: "11", away: "7" } },
    });
    // 27 Nov: 120 TT Cup matches (3 pages) and 60 Liga Pro (2 pages).
    const day = [...Array.from({ length: 120 }, (_, i) => match(cup, i)), ...Array.from({ length: 60 }, (_, i) => match(liga, i))];
    await prisma.ttSync.createMany({
      data: [
        { key: "leagues", value: JSON.stringify([{ id: 29128, league: "TT CUP" }, { id: 22742, league: "CZECH LIGA PRO" }]) },
        { key: "leaguesAt", value: now.toISOString() },
        { key: "upcomingAt", value: now.toISOString() },
        { key: "resultsAt", value: now.toISOString() },
        { key: "backfill", value: JSON.stringify({ day: "20261127", next: {}, totals: {}, done: false }) },
      ],
    });
    let used = 0;
    let slow = true;
    const read: string[] = [];
    const api: BetsApi = {
      async events(_kind, { leagueId, day: d, page = 1 }) {
        used++;
        // TT Cup's page 2 doesn't answer the first time.
        if (slow && leagueId === 29128 && page === 2) {
          slow = false;
          throw new BetsApiError("BetsAPI didn't answer within 20 seconds - it's tried again next minute.");
        }
        read.push(`${d}:${leagueId}:${page}`);
        const list = d === "20261127" ? day.filter((e) => e.league.id === String(leagueId)) : [];
        return { results: list.slice((page - 1) * 50, page * 50), total: list.length };
      },
      view: async () => [],
      odds: async () => ({ homeOdds: null, awayOdds: null, totalLine: null, overOdds: null, underOdds: null }),
      remaining: () => 3000,
      used: () => used,
    };
    const first = await syncTableTennis(prisma, { api, now, maxRequests: 30, budgetMs: 60_000 });
    expect(first.error).toMatch(/didn't answer/);
    // Everything else that arrived is kept: TT Cup pages 1 and 3 and both Liga Pro pages.
    expect(await prisma.ttEvent.count()).toBe(50 + 20 + 60);
    const saved = JSON.parse((await prisma.ttSync.findUniqueOrThrow({ where: { key: "backfill" } })).value);
    expect(saved).toMatchObject({ day: "20261127", next: { "29128": 2, "22742": 0 } });

    // Next run: from TT Cup's page 2, then on to older days; the error clears.
    const second = await syncTableTennis(prisma, { api, now, maxRequests: 30, budgetMs: 60_000 });
    expect(second.error).toBeUndefined();
    expect(await prisma.ttEvent.count()).toBe(180);
    expect(read.filter((x) => x === "20261127:29128:2")).toHaveLength(1);
    expect(read.filter((x) => x === "20261127:22742:1")).toHaveLength(1);
    expect(JSON.parse((await prisma.ttSync.findUniqueOrThrow({ where: { key: "backfill" } })).value).day < "20261127").toBe(true);
    expect((await prisma.ttSync.findUniqueOrThrow({ where: { key: "error" } })).value).toBe("");
  });

  it("table tennis: a match id BetsAPI no longer takes (PARAM_INVALID) is skipped, not an error every minute", async () => {
    const now = new Date("2026-12-01T10:00:00Z");
    const elite = { id: "29128", name: "TT Elite" };
    const ev = (id: number, minutes: number, status: string, extra: Record<string, unknown> = {}) => ({
      id: String(id), sport_id: "92", time: String(now.getTime() / 1000 + minutes * 60), time_status: status, league: elite,
      home: { id: String(id + 1), name: `Home ${id}` }, away: { id: String(id + 2), name: `Away ${id}` }, ...extra,
    });
    const points = { "1": { home: "11", away: "5" }, "2": { home: "11", away: "6" }, "3": { home: "9", away: "11" }, "4": { home: "11", away: "7" } };
    // Finished today but listed without set points; 9102 is one BetsAPI no longer takes.
    const ended = [9100, 9102, 9104].map((id, i) => ev(id, -60 - i, "3", { ss: "3-1" }));
    const upcoming = [ev(9000, 60, "0"), ev(9010, 90, "0")];
    await prisma.ttSync.createMany({
      data: [
        { key: "leagues", value: JSON.stringify([{ id: 29128, league: "TT ELITE" }]) },
        { key: "leaguesAt", value: now.toISOString() },
        { key: "backfill", value: JSON.stringify({ day: "20241201", next: {}, totals: {}, done: true }) },
      ],
    });
    const invalid = () => new BetsApiError("BetsAPI error: PARAM_INVALID (event_id)", undefined, "PARAM_INVALID");
    let used = 0;
    const views: string[][] = [];
    let oddsAsked = 0;
    const api: BetsApi = {
      async events(kind, { day }) {
        used++;
        if (kind === "upcoming") return { results: upcoming, total: upcoming.length };
        return day === "20261201" ? { results: ended, total: ended.length } : { results: [], total: 0 };
      },
      async view(ids) {
        used++;
        views.push(ids.map(String));
        if (ids.includes(9102)) throw invalid();
        return ended.filter((e) => ids.includes(Number(e.id))).map((e) => ({ ...e, scores: points }));
      },
      async odds() {
        used++;
        oddsAsked++;
        return { homeOdds: 1.8, awayOdds: 2, totalLine: 74.5, overOdds: 1.85, underOdds: 1.85 };
      },
      remaining: () => 3000,
      used: () => used,
    };
    const report = await syncTableTennis(prisma, { api, now, maxRequests: 50, budgetMs: 60_000 });
    expect(report.error).toBeUndefined();
    // The ten (here three) together, then one at a time: the other two get their set points.
    expect(views).toEqual([["9100", "9102", "9104"], ["9100"], ["9102"], ["9104"]]);
    const stored = await prisma.ttEvent.findMany({ where: { id: { in: [9100, 9102, 9104] } }, orderBy: { id: "asc" } });
    expect(stored.map((e) => [e.id, e.homePoints.length])).toEqual([[9100, 4], [9102, 0], [9104, 4]]);
    // Odds aren't read (they cost server time and aren't needed).
    expect(oddsAsked).toBe(0);
    expect((await prisma.ttSync.findUniqueOrThrow({ where: { key: "error" } })).value).toBe("");
  });

  it("generates and keeps a session secret when SESSION_SECRET is not set", async () => {
    const saved = process.env.SESSION_SECRET;
    delete process.env.SESSION_SECRET;
    try {
      const secret = await getSessionSecret(prisma);
      expect(secret.length).toBeGreaterThanOrEqual(32);
      expect((await prisma.appSecret.findUnique({ where: { name: "session" } }))?.value).toBe(secret);
      expect(await getSessionSecret(other)).toBe(secret);
    } finally {
      if (saved !== undefined) process.env.SESSION_SECRET = saved;
    }
  });

  it("stores alarm volume/sound per account and keeps notifications private", async () => {
    expect(await getSettings(prisma, userId)).toMatchObject({ alarmVolume: 15, alarmSound: "siren" });
    expect(await updateSettings(prisma, userId, { alarmVolume: 40, alarmSound: "chime" })).toMatchObject({ alarmVolume: 40, alarmSound: "chime" });
    const bob = (await prisma.user.create({ data: { email: "bob@example.com", name: "Bob" } })).id;
    const mine = await prisma.inAppNotification.create({ data: { userId, title: "a", body: "", url: "/" } });
    await prisma.inAppNotification.create({ data: { userId: bob, title: "b", body: "", url: "/" } });
    // Bob can't delete my notification; clearing his own leaves mine.
    expect((await prisma.inAppNotification.deleteMany({ where: { id: mine.id, userId: bob } })).count).toBe(0);
    await prisma.inAppNotification.deleteMany({ where: { userId: bob } });
    expect(await prisma.inAppNotification.count({ where: { userId } })).toBe(1);
  });

  it("'Bet placed' early records the bet, skips the notification and moves the match to Pending", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const res = await createMatchWithAlarm(prisma, userId, input({ stakeUnits: 1, odds: 1.87 }), now);
    if (res.status !== "created") throw new Error("not created");
    await prisma.pushSubscription.create({ data: { endpoint: "https://push.example/early", p256dh: "k", auth: "a", userId } });

    // Recording the bet early doesn't move it: still Upcoming, the alarm will still ring.
    await updateBet(prisma, userId, res.match.id, { stake: 1, odds: 1.87 }, now);
    expect((await listMatches(prisma, userId, "upcoming")).map((m) => m.id)).toEqual([res.match.id]);
    expect(await listMatches(prisma, userId, "pending")).toEqual([]);

    // "Bet placed" with the units and the odds you actually got.
    const done = await changeAlarmState(prisma, userId, res.match.id, "placed", now, { stake: 1.5, odds: 1.92 });
    expect(done.alarm).toMatchObject({ status: "COMPLETED", ackAction: "placed" });
    expect(done.bet).toMatchObject({ stake: 1.5, odds: 1.92, result: "PENDING" });

    const sent: string[] = [];
    const push: PushSender = { async send(sub) { sent.push(sub.endpoint); return { ok: true }; } };
    await dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: () => new Date("2030-09-21T17:55:00Z") });
    expect(sent).toEqual([]);
    expect(await prisma.inAppNotification.count()).toBe(0);
    // Pending never rings: not after editing the match's time or reminder, nor via Reactivate.
    await updateMatch(prisma, userId, res.match.id, { startsAt: "2030-09-21T18:30:00Z", reminderMinutes: 10 }, now);
    expect((await prisma.alarm.findFirstOrThrow({ where: { matchId: res.match.id } })).status).toBe("COMPLETED");
    await expect(changeAlarmState(prisma, userId, res.match.id, "reactivate", now)).rejects.toMatchObject({ status: 409 });
    await dispatchDueAlarms({ store: createPrismaStore(prisma), push, now: () => new Date("2030-09-21T18:20:00Z") });
    expect(sent).toEqual([]);

    // "Bet placed" -> Pending; marking it Won moves it to Completed.
    expect((await listMatches(prisma, userId, "pending")).map((m) => m.id)).toEqual([res.match.id]);
    expect(await listMatches(prisma, userId, "completed")).toEqual([]);
    await updateBet(prisma, userId, res.match.id, { result: "WON" }, now);
    expect(await listMatches(prisma, userId, "pending")).toEqual([]);
    expect((await listMatches(prisma, userId, "completed")).map((m) => m.id)).toEqual([res.match.id]);
  });

  it("tailing: everyone tails the owner's account and can copy its upcoming bets", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    // `userId` (created first) is the owner everyone tails.
    const sam = (await prisma.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    expect((await getTailedAccount(prisma))?.id).toBe(userId);

    const a = await createMatchWithAlarm(prisma, userId, input({ odds: 2.1, selection: "UNDER" }), now);
    const b = await createMatchWithAlarm(prisma, userId, input({ player1: "Kosmal D.", player2: "Minda M.", startsAt: "2030-09-21T19:00:00Z", selection: "SWEEP" }), now);
    const old = await prisma.match.create({
      data: { userId, player1: "Old", player2: "Match", startsAt: new Date("2030-09-20T10:00:00Z"), timezone: "UTC", dedupeKey: "old",
        bet: { create: { stake: 1, odds: 2, result: "WON", profit: 1 } } },
    });
    if (a.status !== "created" || b.status !== "created") throw new Error("not created");

    // Sam (anyone else) sees the owner's page automatically.
    const profile = (await getTailProfile(prisma, sam, now))!;
    expect(profile).toMatchObject({ isSelf: false, account: { id: userId, name: "Owner", upcoming: 2, summary: { profit: 1, won: 1 } } });
    expect(profile.upcoming.map((m) => m.player1)).toEqual(["Varcl J.", "Kosmal D."]);
    expect(profile.bets.map((r) => r.matchId)).toEqual([old.id]);
    expect(JSON.stringify(profile)).not.toMatch(/@example\.com|screenshot/i);

    // The owner sees a preview and can't copy their own bets.
    expect((await getTailProfile(prisma, userId, now))!.isSelf).toBe(true);
    await expect(copyBets(prisma, userId, null, now)).rejects.toMatchObject({ status: 400 });

    // Copy one, then all: the second run skips the one already copied.
    await updateSettings(prisma, sam, { defaultReminderMinutes: 10, useAverageOdds: true, averageOdds: 1.85 });
    expect(await copyBets(prisma, sam, [a.match.id], now)).toEqual({ copied: 1, skipped: [] });
    const all = await copyBets(prisma, sam, null, now);
    expect(all.copied).toBe(1);
    expect(all.skipped).toHaveLength(1);
    const copies = await listMatches(prisma, sam, "upcoming");
    expect(copies).toHaveLength(2);
    expect(copies[0]).toMatchObject({ player1: "Varcl J.", copiedFrom: { id: userId, name: "Owner" }, stakeUnits: 1, odds: 1.85, playType: "BOT" });
    expect(copies[0].alarm?.reminderMinutes).toBe(10);
    expect(copies[1].statistics.selection).toBe("SWEEP");
    expect((await getTailProfile(prisma, sam, now))!.upcoming.every((m) => m.copied)).toBe(true);
    expect((await listMatches(prisma, userId, null)).length).toBe(3); // the owner's matches are untouched

    // The play's units carry over: a 1.5U bot play shows and copies as 1.5u.
    const big = await createMatchWithAlarm(prisma, userId, input({ player1: "Pawlik C.", player2: "Oracz J.", startsAt: "2030-09-21T21:00:00Z", stakeUnits: 1.5 }), now);
    if (big.status !== "created") throw new Error("not created");
    expect((await getTailProfile(prisma, sam, now))!.upcoming.find((m) => m.id === big.match.id)?.stakeUnits).toBe(1.5);
    expect((await getTailProfile(prisma, sam, now))!.upcoming.find((m) => m.id === a.match.id)?.stakeUnits).toBe(1);
    await copyBets(prisma, sam, [big.match.id], now);
    expect((await listMatches(prisma, sam, "upcoming")).find((m) => m.player1 === "Pawlik C.")?.stakeUnits).toBe(1.5);

    // A bet you already have (scanned yourself: players swapped, a few minutes off) isn't copied again.
    const c = await createMatchWithAlarm(prisma, userId, input({ player1: "Lamparski M.", player2: "Kolek M.", startsAt: "2030-09-21T20:00:00Z" }), now);
    if (c.status !== "created") throw new Error("not created");
    await createMatchWithAlarm(prisma, sam, input({ player1: "kolek m", player2: "Lamparski M.", startsAt: "2030-09-21T20:05:00Z" }), now);
    expect((await getTailProfile(prisma, sam, now))!.upcoming.find((m) => m.id === c.match.id)?.copied).toBe(true);
    expect(await copyBets(prisma, sam, null, now)).toMatchObject({ copied: 0 });
    expect(await listMatches(prisma, sam, "upcoming")).toHaveLength(4);

    // A rematch of the same players at a different time is a different match: it can be copied.
    const rematch = await createMatchWithAlarm(prisma, userId, input({ player1: "Lamparski M.", player2: "Kolek M.", startsAt: "2030-09-21T22:00:00Z", allowSimilar: true }), now);
    if (rematch.status !== "created") throw new Error("not created");
    expect((await getTailProfile(prisma, sam, now))!.upcoming.find((m) => m.id === rematch.match.id)?.copied).toBe(false);
    expect(await copyBets(prisma, sam, [rematch.match.id], now)).toMatchObject({ copied: 1, skipped: [] });
    expect(await listMatches(prisma, sam, "upcoming")).toHaveLength(5);

    // TAILING_ACCOUNT_EMAIL picks a different account.
    process.env.TAILING_ACCOUNT_EMAIL = "SAM@example.com";
    try {
      expect((await getTailedAccount(prisma))?.id).toBe(sam);
      const board = await getLeaderboard(prisma, { currentUserId: userId, minBets: 1 });
      expect(board.byProfit.find((r) => r.userId === userId)?.tailable).toBe(false);
    } finally {
      delete process.env.TAILING_ACCOUNT_EMAIL;
    }
    expect((await getLeaderboard(prisma, { currentUserId: sam, minBets: 1 })).byProfit.find((r) => r.userId === userId)?.tailable).toBe(true);
  });

  it("split bets: half on UNDER and half on SWEEP, each pick settled on its own", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const res = await createMatchWithAlarm(prisma, userId, input({ selection: "UNDER", pointsLine: 74.5 }), now);
    if (res.status !== "created") throw new Error("not created");
    const matchId = res.match.id;

    // Placed from the alarm screen as a split bet.
    const acked = await acknowledgeAlarm(prisma, userId, res.match.alarm!.id, "placed", now, {
      legs: [
        { selection: "UNDER", stake: 0.5, odds: 1.85 },
        { selection: "SWEEP", stake: 0.5, odds: 3.2 },
      ],
    });
    expect(acked.bet).toMatchObject({ stake: 1, odds: null, result: "PENDING", profit: null });
    expect(acked.bet!.legs.map((l) => [l.selection, l.stake, l.result])).toEqual([["UNDER", 0.5, "PENDING"], ["SWEEP", 0.5, "PENDING"]]);
    expect((await listMatches(prisma, userId, "pending")).map((m) => m.id)).toEqual([matchId]);

    // One pick settled: still pending.
    await updateBet(prisma, userId, matchId, { leg: { index: 1, result: "WON" } }, now);
    let m = (await getMatch(prisma, userId, matchId))!;
    expect(m.bet).toMatchObject({ result: "PENDING", profit: null });
    expect(m.bet!.legs[1]).toMatchObject({ result: "WON", profit: 1.1 });

    // Both settled: the totals move it to Completed.
    await updateBet(prisma, userId, matchId, { leg: { index: 0, result: "LOST" } }, now);
    m = (await getMatch(prisma, userId, matchId))!;
    expect(m.bet).toMatchObject({ stake: 1, result: "WON", profit: 0.6 });
    expect((await listMatches(prisma, userId, "pending")).length).toBe(0);
    await expect(updateBet(prisma, userId, matchId, { leg: { index: 2, result: "WON" } }, now)).rejects.toMatchObject({ status: 400 });

    // Profit page: one row per pick, adding up to the bet.
    const rows = await listBetRows(prisma, userId);
    expect(rows.map((r) => [r.selection, r.stake, r.result, r.profit, r.split, r.pointsLine])).toEqual([
      ["UNDER", 0.5, "LOST", -0.5, { index: 0, of: 2 }, 74.5],
      ["SWEEP", 0.5, "WON", 1.1, { index: 1, of: 2 }, null],
    ]);
    expect(summarize(rows)).toMatchObject({ bets: 2, won: 1, lost: 1, staked: 1, profit: 0.6 });
    // Leaderboard uses the bet's totals.
    expect((await getLeaderboard(prisma, { currentUserId: userId, minBets: 1 })).byProfit[0]).toMatchObject({ profit: 0.6, bets: 1 });

    // Settling "all" resets every pick; editing keeps results of unchanged picks.
    await updateBet(prisma, userId, matchId, { result: "PENDING" }, now);
    expect((await getMatch(prisma, userId, matchId))!.bet!.legs.every((l) => l.result === "PENDING")).toBe(true);
    await updateBet(prisma, userId, matchId, { leg: { index: 0, result: "WON" } }, now);
    await updateBet(prisma, userId, matchId, { legs: [{ selection: "UNDER", stake: 0.6, odds: 1.85 }, { selection: "OVER", stake: 0.4 }] }, now);
    m = (await getMatch(prisma, userId, matchId))!;
    expect(m.bet!.legs.map((l) => [l.selection, l.stake, l.result])).toEqual([["UNDER", 0.6, "WON"], ["OVER", 0.4, "PENDING"]]);
    expect(m.bet).toMatchObject({ stake: 1, result: "PENDING" });

    // Back to one pick.
    await updateBet(prisma, userId, matchId, { stake: 1, odds: 1.9, legs: null }, now);
    m = (await getMatch(prisma, userId, matchId))!;
    expect(m.bet).toMatchObject({ stake: 1, odds: 1.9, result: "PENDING", legs: [] });
    expect(await prisma.betLeg.count()).toBe(0);
  });

  it("a new default alarm time moves upcoming alarms", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const mk = async (player1: string, startsAt: string, reminderMinutes: number) => {
      const r = await createMatchWithAlarm(prisma, userId, input({ player1, startsAt, reminderMinutes }), now);
      if (r.status !== "created") throw new Error("not created");
      return r.match.id;
    };
    const a = await mk("A", "2030-09-21T18:00:00Z", 5);
    const custom = await mk("B", "2030-09-21T19:00:00Z", 10);
    const past = await prisma.match.create({
      data: { userId, player1: "Old", player2: "Match", startsAt: new Date("2030-09-21T10:00:00Z"), timezone: "UTC", dedupeKey: "old-default",
        alarm: { create: { reminderMinutes: 5, fireAt: new Date("2030-09-21T09:55:00Z"), nextAttemptAt: new Date("2030-09-21T09:55:00Z") } } },
    });
    const reminder = async (id: string) => (await prisma.alarm.findFirstOrThrow({ where: { matchId: id } })).reminderMinutes;

    // 5 -> 30: only alarms on the old default move, and are rescheduled.
    expect(await applyDefaultReminder(prisma, userId, 5, 30, now)).toBe(1);
    expect(await reminder(a)).toBe(30);
    expect((await prisma.alarm.findFirstOrThrow({ where: { matchId: a } })).fireAt.toISOString()).toBe("2030-09-21T17:30:00.000Z");
    expect(await reminder(custom)).toBe(10);
    expect(await reminder(past.id)).toBe(5);
    // "Use for all upcoming alarms".
    expect(await applyDefaultReminder(prisma, userId, null, 30, now)).toBe(1);
    expect(await reminder(custom)).toBe(30);
    expect(await applyDefaultReminder(prisma, userId, null, 30, now)).toBe(0);
  });

  it("past bets: added without an alarm, straight to the profit page", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { player2: "Krcil F.", competition: "TT Elite", timezone: "Australia/Sydney", playType: "BOT" as const, selection: "OVER" as const, pointsLine: 73.5 };
    const won = await createPastBet(prisma, userId, { ...base, player1: "Warpas B.", startsAt: "2030-09-20T06:55:00Z", stake: 1.5, odds: 1.8, result: "WON" }, now);
    await createPastBet(prisma, userId, { ...base, player1: "Kolek M.", startsAt: "2030-09-20T08:00:00Z", stake: 1, odds: 1.87, result: "LOST" }, now);
    const open = await createPastBet(prisma, userId, { ...base, player1: "Open O.", startsAt: "2030-09-21T11:00:00Z", stake: 1, odds: null, result: "PENDING" }, now);
    // Settled ones are Completed, the unsettled one Pending; no alarm ever rings.
    expect((await listMatches(prisma, userId, "completed")).map((m) => m.player1).sort()).toEqual(["Kolek M.", "Warpas B."]);
    expect((await listMatches(prisma, userId, "pending")).map((m) => m.id)).toEqual([open.matchId]);
    expect(await listMatches(prisma, userId, "upcoming")).toEqual([]);
    const rows = await listBetRows(prisma, userId);
    expect(summarize(rows)).toMatchObject({ bets: 3, won: 1, lost: 1, pending: 1, profit: 0.2 });
    expect(rows.find((r) => r.matchId === won.matchId)).toMatchObject({ stake: 1.5, odds: 1.8, profit: 1.2, selection: "OVER", playType: "BOT" });
    expect(rows.every((r) => r.matchups === null)).toBe(true); // no O/U record on these
    // Same match twice, or a match that hasn't happened yet, is refused.
    await expect(createPastBet(prisma, userId, { ...base, player1: "Warpas B.", startsAt: "2030-09-20T06:55:00Z", stake: 1, odds: 1.8, result: "WON" }, now)).rejects.toMatchObject({ status: 409 });
    await expect(createPastBet(prisma, userId, { ...base, player1: "Later L.", startsAt: "2030-09-21T13:00:00Z", stake: 1, odds: 1.8, result: "WON" }, now)).rejects.toMatchObject({ status: 422 });
  });

  it("a game BetsAPI doesn't list can be looked up by its players' names", async () => {
    await prisma.ttPlayer.createMany({ data: [{ id: 901, name: "Michal Minda" }, { id: 902, name: "Adam Linek" }, { id: 903, name: "Marek Mindak" }] });
    const ev = (id: number, time: string, homeId: number, awayId: number, a: number[], b: number[]) => ({
      id, leagueId: 29128, league: "TT ELITE", time: new Date(time), status: 3, homeId, awayId, pairLo: Math.min(homeId, awayId), pairHi: Math.max(homeId, awayId),
      homeSets: 3, awaySets: 1, homePoints: a, awayPoints: b,
    });
    // 22 meetings, all 80 points; Minda's latest match was in TT ELITE.
    await prisma.ttEvent.createMany({
      data: Array.from({ length: 22 }, (_, i) => ev(5000 + i, `2030-08-${String(1 + i).padStart(2, "0")}T10:00:00Z`, i % 2 ? 901 : 902, i % 2 ? 902 : 901, [11, 9, 11, 11], [9, 11, 9, 9])),
    });
    // By surname (whole ones first), the start of one, or "Surname F." (that player only).
    expect((await searchPlayers(prisma, "Minda")).map((p) => p.name)).toEqual(["Michal Minda", "Marek Mindak"]);
    expect((await searchPlayers(prisma, "mind")).map((p) => p.name).sort()).toEqual(["Marek Mindak", "Michal Minda"]);
    expect(await searchPlayers(prisma, "Minda M.")).toEqual([{ id: 901, name: "Michal Minda", league: "TT ELITE" }]);
    expect(await searchPlayers(prisma, "m")).toEqual([]);

    // Looked up as a game at the bookmaker's time: the same data as a listed match's sheet.
    const detail = await lookupPair(prisma, 901, 902, new Date("2030-09-22T06:35:00Z"), null, new Date("2030-09-22T03:00:00Z"));
    expect(detail?.match).toMatchObject({ home: { name: "Michal Minda" }, away: { name: "Adam Linek" }, league: "TT ELITE", time: "2030-09-22T06:35:00.000Z" });
    expect(detail?.h2h).toHaveLength(22);
    expect(detail?.match.summary.over).toMatchObject({ n: 22, of: 22 });
    expect(await lookupPair(prisma, 901, 999, new Date("2030-09-22T06:35:00Z"), null)).toBeNull();
    expect(await lookupPair(prisma, 901, 901, new Date("2030-09-22T06:35:00Z"), null)).toBeNull();
  });

  it("fill missing stats: every match without O/U stats gets the H2H as it was at its start, a batch at a time", async () => {
    await prisma.ttPlayer.createMany({ data: [{ id: 11, name: "Michal Minda" }, { id: 12, name: "Adam Linek" }] });
    const ev = (id: number, time: string, points: number) => ({
      id, leagueId: 29128, league: "TT ELITE", time: new Date(time), status: 3, homeId: 11, awayId: 12, pairLo: 11, pairHi: 12,
      homeSets: 3, awaySets: 1,
      // 4 sets: 80 points (over 74.5) or 60 (under).
      homePoints: points === 80 ? [11, 9, 11, 11] : [11, 4, 11, 11], awayPoints: points === 80 ? [9, 11, 9, 9] : [3, 11, 4, 5],
    });
    // Before 10 Sept: 6 overs, 2 unders (75%). After it: 10 unders, which must not count for a match on 10 Sept.
    await prisma.ttEvent.createMany({
      data: [
        ...Array.from({ length: 8 }, (_, i) => ev(8000 + i, `2030-09-0${1 + i}T10:00:00Z`, i < 6 ? 80 : 60)),
        ...Array.from({ length: 10 }, (_, i) => ev(8100 + i, `2030-09-${11 + i}T10:00:00Z`, 60)),
      ],
    });
    const now = new Date("2030-09-25T12:00:00Z");
    const bet = { competition: "TT Elite", timezone: "UTC", playType: "PERSONAL" as const, selection: "SWEEP" as const, pointsLine: null, stake: 1, odds: 2.5, result: "WON" as const };
    // Added by hand on 10 Sept, then its stats cleared (as if saved before stats were filled in).
    const sept10 = await createPastBet(prisma, userId, { ...bet, player1: "Minda M.", player2: "Linek A.", startsAt: "2030-09-10T10:00:00Z" }, now);
    await prisma.matchStatistics.update({ where: { matchId: sept10.matchId }, data: { ouStats: null, ouHitRate: null } });
    // No H2H: a player BetsAPI doesn't have.
    await createPastBet(prisma, userId, { ...bet, player1: "Nobody N.", player2: "Linek A.", startsAt: "2030-09-10T11:00:00Z" }, now);
    // From a screenshot that said 70%: compared, not changed.
    const shot = await prisma.screenshot.create({ data: { filename: "a.png", mimeType: "image/png", sizeBytes: 1, sha256: "x", data: new Uint8Array([1]), userId } });
    const fromShot = await createPastBet(prisma, userId, { ...bet, player1: "Minda M.", player2: "Linek A.", startsAt: "2030-09-10T12:00:00Z", ouStats: "7/3" }, now);
    await prisma.matchStatistics.update({ where: { matchId: fromShot.matchId }, data: { ouHitRate: 70 } });
    await prisma.matchSource.create({ data: { matchId: fromShot.matchId, screenshotId: shot.id } });

    const batches: Awaited<ReturnType<typeof fillMissingStats>>[] = [];
    let after: string | null = null;
    do {
      const b = await fillMissingStats(prisma, userId, after, 2);
      batches.push(b);
      after = b.next;
    } while (after);
    expect(batches[0].total).toBe(3);
    const sum = (k: "checked" | "filled" | "noH2H") => batches.reduce((n, b) => n + b[k], 0);
    expect([sum("checked"), sum("filled"), sum("noH2H")]).toEqual([3, 1, 1]);
    // 75% at the time (not the 30% it would be with the later unders); the screenshot's 70% was 5 points off.
    expect((await getMatch(prisma, userId, sept10.matchId))?.statistics).toMatchObject({ ouStats: "6/2", ouHitRate: 75 });
    expect(batches.flatMap((b) => b.diffs)).toEqual([5]);
    expect((await getMatch(prisma, userId, fromShot.matchId))?.statistics).toMatchObject({ ouStats: "7/3", ouHitRate: 70 });
    // Run again: nothing left to fill, and the filled one isn't compared with itself.
    const again = await fillMissingStats(prisma, userId, null, 10);
    expect(again).toMatchObject({ checked: 3, filled: 0, noH2H: 1, diffs: [5], next: null });
  });

  it("player names that fit no BetsAPI player: suggested fixes, renamed only when chosen", async () => {
    expect([editDistance("cesraz", "cesarz"), editDistance("kurek", "kurak"), editDistance("minda", "minda")]).toEqual([1, 1, 0]);
    await prisma.ttPlayer.createMany({
      data: [
        { id: 1, name: "Mateusz Cesarz" },
        { id: 2, name: "Pawel Kurek" },
        { id: 3, name: "Marek Cesar" },
        { id: 4, name: "Michal Minda" },
        { id: 5, name: "Adam Linek" },
      ],
    });
    const ev = (id: number, a: number, b: number) => ({
      id, leagueId: 29128, league: "TT ELITE", time: new Date(`2030-08-${String(1 + (id % 28)).padStart(2, "0")}T10:00:00Z`), status: 3,
      homeId: a, awayId: b, pairLo: Math.min(a, b), pairHi: Math.max(a, b), homeSets: 3, awaySets: 1, homePoints: [11, 9, 11, 11], awayPoints: [9, 11, 9, 9],
    });
    // Cesarz has played Kurek 6 times; Cesar never has.
    await prisma.ttEvent.createMany({ data: Array.from({ length: 6 }, (_, i) => ev(7000 + i, 1, 2)) });
    const now = new Date("2030-09-21T12:00:00Z");
    const bet = { competition: "TT Elite", timezone: "UTC", playType: "PERSONAL" as const, selection: "SWEEP" as const, pointsLine: null, odds: 2.45, result: "LOST" as const };
    // The same game twice: misspelt from a slip, and right (from Matchups).
    const typo = await createPastBet(prisma, userId, { ...bet, player1: "Cesraz M.", player2: "Kurek P.", startsAt: "2030-09-20T10:50:00Z", stake: 0.91, parts: [{ stake: 0.91, odds: 2.45, result: "LOST" }] }, now);
    const right = await prisma.match.create({
      data: {
        userId, player1: "Cesarz M.", player2: "Kurek P.", startsAt: new Date("2030-09-20T10:50:00Z"), timezone: "UTC", dedupeKey: matchDedupeKey("Cesarz M.", "Kurek P.", new Date("2030-09-20T10:50:00Z")),
        playType: "PERSONAL", reflexPong: true, statistics: { create: { selection: "SWEEP" } },
        alarm: { create: { reminderMinutes: 5, fireAt: new Date("2030-09-20T10:45:00Z"), nextAttemptAt: new Date("2030-09-20T10:45:00Z"), status: "COMPLETED" } },
      },
    });
    await createPastBet(prisma, userId, { ...bet, player1: "Cesraz M.", player2: "Kurek P.", startsAt: "2030-09-19T08:00:00Z", stake: 1 }, now);
    // A wrong initial, and a name nothing is close to.
    await createPastBet(prisma, userId, { ...bet, player1: "Minda K.", player2: "Linek A.", startsAt: "2030-09-19T09:00:00Z", stake: 1 }, now);
    await createPastBet(prisma, userId, { ...bet, player1: "Zzyzx Q.", player2: "Linek A.", startsAt: "2030-09-19T10:00:00Z", stake: 1 }, now);

    const { checked, issues } = await checkNames(prisma, userId);
    expect(checked).toBe(6);
    expect(issues).toEqual([
      // Cesarz first: he's played Kurek; Cesar is as close but never has.
      { name: "Cesraz M.", matches: 2, opponents: ["Kurek P."], suggestions: [{ name: "Cesarz M.", meetings: 6 }, { name: "Cesar M.", meetings: 0 }] },
      { name: "Minda K.", matches: 1, opponents: ["Linek A."], suggestions: [{ name: "Minda M.", meetings: 0 }] },
      { name: "Zzyzx Q.", matches: 1, opponents: ["Linek A."], suggestions: [] },
    ]);
    // Nothing changes until you choose.
    expect(await prisma.match.count({ where: { userId, player1: "Cesraz M." } })).toBe(2);

    const res = await applyNameFixes(prisma, userId, [{ from: "Cesraz M.", to: "Mateusz Cesarz" }, { from: "Minda K.", to: "Minda M." }], now);
    // The misspelt copy of the Matchups game is combined into it; the other two are renamed.
    expect(res).toEqual({ renamed: 2, combined: 1, skipped: [] });
    expect(await prisma.match.findUnique({ where: { id: typo.matchId } })).toBeNull();
    expect(await getMatch(prisma, userId, right.id)).toMatchObject({ bet: { stake: 0.91, odds: 2.45, result: "LOST" } });
    expect((await prisma.match.findMany({ where: { userId }, orderBy: { startsAt: "asc" } })).map((m) => m.player1)).toEqual(["Cesarz M.", "Minda M.", "Zzyzx Q.", "Cesarz M."]);
    expect((await checkNames(prisma, userId)).issues.map((i) => i.name)).toEqual(["Zzyzx Q."]);
  });

  it("matches without O/U stats get them from the players' H2H (past bets, by hand, or on request)", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    await prisma.ttPlayer.createMany({ data: [{ id: 801, name: "Pawel Slosarczyk" }, { id: 802, name: "Kacper Adamus" }] });
    // A 3-1 with `total` points: the home player wins 11-x, loses 9-11, wins 11-y and 11-z.
    const meeting = (id: number, time: string, total: number, homeId = 801) => {
      const rest = total - 53;
      const x = Math.floor(rest / 3);
      return {
        id, leagueId: 29128, league: "TT ELITE", time: new Date(time), status: 3, homeId, awayId: homeId === 801 ? 802 : 801, pairLo: 801, pairHi: 802,
        homeSets: 3, awaySets: 1, homePoints: [11, 9, 11, 11], awayPoints: [x, 11, x, rest - 2 * x],
      };
    };
    // 30 earlier meetings: 21 with 80 points, 9 with 70 (70% over 74.5); then the match itself (70 points), Adamus at home.
    const rows = Array.from({ length: 30 }, (_, i) => meeting(1000 + i, `2030-08-${String(1 + (i % 28)).padStart(2, "0")}T0${i % 9}:00:00Z`, i < 21 ? 80 : 70));
    await prisma.ttEvent.createMany({ data: [...rows, meeting(1100, "2030-09-20T11:55:00Z", 70, 802)] });
    const base = { player1: "Slosarczyk P.", player2: "Adamus K.", competition: "TT Elite", startsAt: "2030-09-20T11:55:00Z", timezone: "Australia/Sydney", stake: 1, odds: 3.33, result: "WON" as const };

    // A past sweep: the O/U record at 74.5 from the 30 meetings before it.
    const sweep = await createPastBet(prisma, userId, { ...base, playType: "PERSONAL", selection: "SWEEP", pointsLine: null }, now);
    expect(await prisma.matchStatistics.findUnique({ where: { matchId: sweep.matchId } })).toMatchObject({ ouStats: "21/9", ouHitRate: 70 });
    expect((await listBetRows(prisma, userId)).find((r) => r.matchId === sweep.matchId)?.matchups).toBe(30);
    // An over at 80.5: at its own line (none of them went over 80.5).
    const over = await createPastBet(prisma, userId, { ...base, player1: "Adamus K.", player2: "Slosarczyk P.", startsAt: "2030-09-20T11:56:00Z", playType: "BOT", selection: "OVER", pointsLine: 80.5, odds: 1.85 }, now);
    expect(await prisma.matchStatistics.findUnique({ where: { matchId: over.matchId } })).toMatchObject({ ouStats: "0/30", ouHitRate: 0 });

    // Added by hand before BetsAPI lists it: found by name, every meeting so far (31, the last one 70 points).
    const ahead = await createMatchWithAlarm(prisma, userId, input({ player1: "Slosarczyk P.", player2: "Adamus K.", startsAt: "2030-09-22T10:00:00Z", ouStats: null, ouHitRate: null, edge: null }), now);
    expect(ahead.status === "created" && toMatchDTO(ahead.match).statistics).toMatchObject({ ouStats: "21/10", ouHitRate: 68 });
    // Stats read from a screenshot stay as they were.
    const shot = await createMatchWithAlarm(prisma, userId, input({ player1: "Slosarczyk P.", player2: "Adamus K.", startsAt: "2030-09-23T10:00:00Z" }), now);
    expect(shot.status === "created" && toMatchDTO(shot.match).statistics).toMatchObject({ ouStats: "20/9", ouHitRate: 69 });

    // On request (the match page's "Fill from H2H"); unknown players say so.
    const unknown = await createMatchWithAlarm(prisma, userId, input({ player1: "Nobody X.", player2: "Adamus K.", startsAt: "2030-09-24T10:00:00Z", ouStats: null, ouHitRate: null }), now);
    if (unknown.status !== "created") throw new Error("not created");
    expect(toMatchDTO(unknown.match).statistics.ouStats).toBeNull();
    await expect(fillStatsFromH2H(prisma, userId, unknown.match.id)).rejects.toMatchObject({ status: 404 });
    await prisma.match.update({ where: { id: unknown.match.id }, data: { player1: "Slosarczyk P." } });
    expect(toMatchDTO(await fillStatsFromH2H(prisma, userId, unknown.match.id)).statistics).toMatchObject({ ouStats: "21/10", ouHitRate: 68 });
  });

  it("old Reflex Pong plays: listed pick by pick and sorted into Bot or Personal by hand", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { player2: "Krcil F.", competition: "TT Elite", timezone: "Australia/Sydney", selection: "OVER" as const, pointsLine: 74.5 };
    // Saved while the label existed: an O/U saved as personal, a sweep, a split bet (bot UNDER + sweep), and a plain bet.
    const ou = await createPastBet(prisma, userId, { ...base, player1: "Reflex R.", playType: "PERSONAL", startsAt: "2030-09-20T06:55:00Z", stake: 1, odds: 1.85, result: "WON" }, now);
    const sw = await createPastBet(prisma, userId, { ...base, player1: "Sweep S.", playType: "PERSONAL", selection: "SWEEP", pointsLine: null, startsAt: "2030-09-20T07:30:00Z", stake: 1, odds: 3.5, result: "LOST" }, now);
    const sp = await createPastBet(prisma, userId, { ...base, player1: "Split S.", playType: "BOT", selection: "UNDER", startsAt: "2030-09-20T08:30:00Z", stake: 1, odds: 1.9, result: "WON" }, now);
    await createPastBet(prisma, userId, { ...base, player1: "Split S.", playType: "PERSONAL", selection: "SWEEP", pointsLine: null, startsAt: "2030-09-20T08:30:00Z", stake: 0.5, odds: 3.5, result: "LOST" }, now);
    const plain = await createPastBet(prisma, userId, { ...base, player1: "Plain P.", playType: "BOT", startsAt: "2030-09-20T09:00:00Z", stake: 1, odds: 1.85, result: "LOST" }, now);
    await prisma.match.updateMany({ where: { id: { in: [ou.matchId, sw.matchId, sp.matchId] } }, data: { reflexPong: true } });

    const rows = await listReflexPong(prisma, userId);
    expect(rows.map((r) => [r.player1, r.leg, r.selection, r.playType, r.suggested, r.canBeBot])).toEqual([
      ["Split S.", 0, "UNDER", "BOT", "BOT", true],
      ["Split S.", 1, "SWEEP", "PERSONAL", "PERSONAL", false],
      ["Sweep S.", null, "SWEEP", "PERSONAL", "PERSONAL", false],
      ["Reflex R.", null, "OVER", "PERSONAL", "BOT", true],
    ]);
    expect(rows.some((r) => r.matchId === plain.matchId)).toBe(false);

    // Every pick of a split bet has to be chosen together.
    await expect(sortReflexPong(prisma, userId, [{ matchId: sp.matchId, leg: 0, playType: "PERSONAL" }])).rejects.toMatchObject({ code: "incomplete" });
    // Someone else's can't be sorted.
    const other = (await prisma.user.create({ data: { email: "rp@example.com", name: "Rp" } })).id;
    await expect(sortReflexPong(prisma, other, [{ matchId: ou.matchId, leg: null, playType: "BOT" }])).rejects.toMatchObject({ code: "stale" });

    const res = await sortReflexPong(prisma, userId, [
      { matchId: ou.matchId, leg: null, playType: "BOT" },
      // A sweep can't be a bot play: it stays personal.
      { matchId: sw.matchId, leg: null, playType: "BOT" },
      { matchId: sp.matchId, leg: 0, playType: "PERSONAL" },
      { matchId: sp.matchId, leg: 1, playType: "PERSONAL" },
    ]);
    expect(res).toEqual({ sorted: 3, bot: 1, personal: 3 });
    expect(await listReflexPong(prisma, userId)).toEqual([]);
    const byType = async (t: "BOT" | "PERSONAL") => (await listBetRows(prisma, userId, { playType: t })).map((r) => `${r.player1} ${r.selection}`).sort();
    expect(await byType("BOT")).toEqual(["Plain P. OVER", "Reflex R. OVER"]);
    expect(await byType("PERSONAL")).toEqual(["Split S. SWEEP", "Split S. UNDER", "Sweep S. SWEEP"]);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: sp.matchId } })).playType).toBe("PERSONAL");
  });

  it("split bets: each pick can be a bot or a personal play", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const res = await createMatchWithAlarm(prisma, userId, input({ selection: "UNDER", pointsLine: 74.5 }), now);
    if (res.status !== "created") throw new Error("not created");
    const matchId = res.match.id;
    expect(res.match.playType).toBe("BOT");
    await updateBet(prisma, userId, matchId, { legs: [{ selection: "UNDER", stake: 1, odds: 1.85 }, { selection: "SWEEP", stake: 0.75, odds: 3.65 }, { selection: "SET_SPREAD", stake: 0.5, odds: 1.75 }] }, now);
    // The UNDER follows the match (bot); the sweep and the spread are personal plays (bot plays are Over / Under only).
    const types = async () => (await listBetRows(prisma, userId)).map((r) => [r.selection, r.playType]);
    expect(await types()).toEqual([["UNDER", "BOT"], ["SWEEP", "PERSONAL"], ["SET_SPREAD", "PERSONAL"]]);
    expect((await listBetRows(prisma, userId, { playType: "PERSONAL" })).map((r) => r.selection)).toEqual(["SWEEP", "SET_SPREAD"]);
    expect((await listBetRows(prisma, userId, { playType: "BOT" })).map((r) => r.selection)).toEqual(["UNDER"]);
    // Settling or editing the picks keeps it.
    await updateBet(prisma, userId, matchId, { leg: { index: 1, result: "WON" } }, now);
    await updateBet(prisma, userId, matchId, { legs: [{ selection: "UNDER", stake: 1, odds: 1.85 }, { selection: "SWEEP", stake: 1, odds: 3.65 }, { selection: "SET_SPREAD", stake: 0.5, odds: 1.75 }] }, now);
    expect(await types()).toEqual([["UNDER", "BOT"], ["SWEEP", "PERSONAL"], ["SET_SPREAD", "PERSONAL"]]);
    expect((await listBetRows(prisma, userId)).find((r) => r.selection === "SWEEP")).toMatchObject({ result: "WON", stake: 1 });
    // Picks that follow the match change with it.
    await prisma.match.update({ where: { id: matchId }, data: { playType: "PERSONAL" } });
    expect(await types()).toEqual([["UNDER", "PERSONAL"], ["SWEEP", "PERSONAL"], ["SET_SPREAD", "PERSONAL"]]);
    // Past bets: a personal SWEEP added to a bot UNDER keeps its own type.
    const past = { player1: "Molenda D.", player2: "Zelezik J.", competition: "TT ELITE", timezone: "UTC", startsAt: "2030-09-20T06:55:00Z", pointsLine: null };
    const under = await createPastBet(prisma, userId, { ...past, playType: "BOT", selection: "UNDER", stake: 1, odds: 1.85, result: "WON" }, now);
    await createPastBet(prisma, userId, { ...past, playType: "PERSONAL", selection: "SWEEP", stake: 0.75, odds: 3.65, result: "WON" }, now);
    const rows = (await listBetRows(prisma, userId)).filter((r) => r.matchId === under.matchId);
    expect(rows.map((r) => [r.selection, r.playType])).toEqual([["UNDER", "BOT"], ["SWEEP", "PERSONAL"]]);
  });

  it("scanned slips take Bot / Personal from the same match on your dashboard or the owner's", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const sam = (await prisma.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    // userId is the owner. Their uploads: a bot UNDER and a personal play.
    const at = (h: number) => new Date(Date.UTC(2030, 8, 21, h, 0));
    const mk = (owner: string, player1: string, startsAt: Date, playType: "BOT" | "PERSONAL", selection: "UNDER" | "OVER" | null) =>
      prisma.match.create({
        data: {
          userId: owner, player1, player2: "Minda M.", startsAt, timezone: "UTC", dedupeKey: matchDedupeKey(player1, "Minda M.", startsAt), playType,
          statistics: { create: { selection, ouStats: "11/3" } },
          alarm: { create: { reminderMinutes: 5, fireAt: startsAt, nextAttemptAt: startsAt, status: "TRIGGERED" } },
        },
      });
    const ownersBot = await mk(userId, "Kosmal D.", at(8), "BOT", "UNDER");
    await mk(userId, "Varcl J.", at(9), "PERSONAL", "OVER");
    // The same players again later that day (a rematch): the closest one counts.
    await mk(userId, "Kosmal D.", at(11), "PERSONAL", "OVER");
    const samsOwn = await mk(sam, "Kosmal D.", at(8), "BOT", "UNDER");

    const slip = (player1: string, h: number, timeKnown = true) => ({ player1, player2: "Minda M.", startsAt: new Date(at(h).getTime() + 10 * 60_000), timeKnown });
    const [own, owners, personal, none, noTime] = await findSlipReferences(prisma, sam, [slip("Kosmal D.", 8), slip("Varcl J.", 9), slip("Kosmal D.", 11), slip("Nobody N.", 8), slip("Varcl J.", 3, false)]);
    expect(own).toMatchObject({ source: "yours", matchId: samsOwn.id, playType: "BOT", selection: "UNDER" });
    expect(owners).toMatchObject({ source: "owner", playType: "PERSONAL", selection: "OVER" });
    expect(personal).toMatchObject({ source: "owner", playType: "PERSONAL" });
    expect(none).toBeNull();
    expect(noTime).toMatchObject({ source: "owner" }); // no time on the slip: the same day
    // The owner's own slip finds their own match.
    expect((await findSlipReferences(prisma, userId, [slip("Kosmal D.", 8)]))[0]).toMatchObject({ source: "yours", matchId: ownersBot.id });
    // Bot only when the bot's pick was bet.
    expect(slipPlayType(own!, "UNDER")).toBe("BOT");
    expect(slipPlayType(own!, "SWEEP")).toBe("PERSONAL");
    expect(slipPlayType(own!, null)).toBe("BOT");
    expect(slipPlayType(owners!, "OVER")).toBe("PERSONAL");
    expect(slipPlayType(null, "UNDER")).toBe("PERSONAL"); // no bot play at that time

    // Adding it to the match on your dashboard: no copy, the bet is that match's, the alarm stops.
    const base = { player1: own!.player1, player2: own!.player2, competition: null, startsAt: own!.startsAt, timezone: "UTC", pointsLine: 74.5, ouStats: "11/3" };
    const res = await createPastBet(prisma, sam, { ...base, playType: "BOT", selection: "UNDER", stake: 1, odds: 1.85, result: "WON" }, now);
    expect(res).toEqual({ matchId: samsOwn.id, combined: true, samePick: false });
    expect(await prisma.match.count({ where: { userId: sam } })).toBe(1);
    const after = await prisma.match.findUniqueOrThrow({ where: { id: samsOwn.id }, include: { alarm: true, bet: true, statistics: true } });
    expect(after).toMatchObject({ playType: "BOT", alarm: { status: "COMPLETED", ackAction: "placed" }, bet: { result: "WON", stake: 1, profit: 0.85 }, statistics: { selection: "UNDER" } });
    expect((await listMatches(prisma, sam, "completed")).map((m) => m.id)).toEqual([samsOwn.id]);

    // A different pick than the bot's on a match with no bet yet: that pick, as a personal play.
    const other = await mk(sam, "Prokop T.", at(10), "BOT", "UNDER");
    await createPastBet(prisma, sam, { ...base, player1: "Prokop T.", startsAt: at(10).toISOString(), playType: "PERSONAL", selection: "SWEEP", pointsLine: null, stake: 0.5, odds: 3.5, result: "LOST" }, now);
    expect(await prisma.match.findUniqueOrThrow({ where: { id: other.id }, include: { statistics: true } })).toMatchObject({ playType: "PERSONAL", statistics: { selection: "SWEEP" } });

    // A new past bet keeps the O/U record it was given (for the matchups stats).
    const fresh = await createPastBet(prisma, sam, { ...base, player1: "Fresh F.", startsAt: at(7).toISOString(), playType: "BOT", selection: "OVER", stake: 1, odds: 1.8, result: "WON" }, now);
    expect((await listBetRows(prisma, sam)).find((r) => r.matchId === fresh.matchId)?.matchups).toBe(14);
  });

  it("a started match with a pick and no bet recorded gets the pick as its bet", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const at = (min: number) => new Date(now.getTime() + min * 60_000);
    const mk = (player1: string, startsAt: Date, opts: { selection?: "OVER" | null; alarm?: Record<string, unknown>; owner?: string } = {}) =>
      prisma.match.create({
        data: {
          userId: opts.owner ?? userId, player1, player2: "Minda M.", startsAt, timezone: "UTC", dedupeKey: matchDedupeKey(player1, "Minda M.", startsAt),
          playType: "BOT", stakeUnits: 1.5, odds: 1.85,
          statistics: { create: { selection: opts.selection === undefined ? "OVER" : opts.selection } },
          alarm: { create: { reminderMinutes: 5, fireAt: startsAt, nextAttemptAt: startsAt, status: "COMPLETED", ...opts.alarm } },
        },
      });
    const ignored = await mk("Madej B.", at(-60));
    const edited = await mk("Rus M.", at(-30));
    const removed = await mk("Lamr P.", at(-20), { alarm: { status: "TRIGGERED" } });
    // Not filled in: no pick, alarm skipped or cancelled, not started, too long ago, turned off.
    await mk("Nopick N.", at(-60), { selection: null });
    await mk("Kosmal D.", at(-60), { alarm: { ackAt: at(-70), ackAction: "skipped" } });
    await mk("Varcl J.", at(-60), { alarm: { status: "CANCELLED" } });
    await mk("Prokop T.", at(30), { alarm: { status: "SCHEDULED" } });
    await mk("Old O.", at(-3 * 24 * 60));
    const off = (await prisma.user.create({ data: { email: "off@example.com", name: "Off", settings: { create: { autoRecordBets: false } } } })).id;
    await mk("Madej B.", at(-60), { owner: off });

    expect(await autoFillBets(prisma, now)).toBe(3);
    expect(await autoFillBets(prisma, now)).toBe(0);
    expect(await prisma.bet.count()).toBe(3);
    expect(await getMatch(prisma, userId, ignored.id)).toMatchObject({ bet: { stake: 1.5, odds: 1.85, result: "PENDING", autoFilled: true }, alarm: { ackAction: "placed" } });
    expect((await listMatches(prisma, userId, "pending")).map((m) => m.id).sort()).toEqual([ignored.id, edited.id, removed.id].sort());

    // Scanning the bet slip replaces it with the real bet ("you already have this bet" is only for your own bets).
    const slip = { player1: "Madej B.", player2: "Minda M.", competition: null, startsAt: at(-60).toISOString(), timezone: "UTC", playType: "BOT" as const, selection: "OVER" as const, pointsLine: 74.5, stake: 2, odds: 1.9, result: "WON" as const };
    expect(await createPastBet(prisma, userId, slip, now)).toEqual({ matchId: ignored.id, combined: true, samePick: false });
    expect((await getMatch(prisma, userId, ignored.id))?.bet).toMatchObject({ stake: 2, odds: 1.9, result: "WON", profit: 1.8, autoFilled: false, legs: [] });
    // Now it's your bet: another pick on a second slip splits it, the same pick again is a duplicate.
    await createPastBet(prisma, userId, { ...slip, playType: "PERSONAL", selection: "SWEEP", pointsLine: null, stake: 0.5, odds: 3.5, result: "LOST" }, now);
    expect((await getMatch(prisma, userId, ignored.id))?.bet?.legs).toHaveLength(2);
    await expect(createPastBet(prisma, userId, slip, now)).rejects.toMatchObject({ status: 409 });

    // Settling it by hand confirms it; deleting it doesn't bring it back.
    await updateBet(prisma, userId, edited.id, { result: "LOST" }, now);
    expect((await getMatch(prisma, userId, edited.id))?.bet).toMatchObject({ result: "LOST", profit: -1.5, autoFilled: false });
    await deleteBet(prisma, userId, removed.id);
    expect(await autoFillBets(prisma, at(5))).toBe(0);
    expect((await getMatch(prisma, userId, removed.id))?.bet).toBeNull();
  });

  it("finished matches with no bet registered are deleted 3 days after they started", async () => {
    const now = new Date();
    const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);
    type BetKind = "none" | "registered" | "auto" | "autoSettled";
    const bets: Record<BetKind, object | null> = {
      none: null,
      registered: { stake: 1, result: "WON", odds: 1.9, profit: 0.9 },
      auto: { stake: 1.5, autoFilled: true },
      // An auto-filled bet you then marked won is yours (autoFilled is cleared on any change).
      autoSettled: { stake: 1.5, odds: 1.9, result: "WON", profit: 1.35 },
    };
    const mk = (player1: string, startsAt: Date, status: "COMPLETED" | "CANCELLED" | "TRIGGERED", bet: BetKind = "none") =>
      prisma.match.create({
        data: {
          userId, player1, player2: "Minda M.", startsAt, timezone: "UTC", dedupeKey: matchDedupeKey(player1, "Minda M.", startsAt),
          alarm: { create: { reminderMinutes: 5, fireAt: startsAt, nextAttemptAt: startsAt, status } },
          ...(bets[bet] ? { bet: { create: bets[bet] as { stake: number } } } : {}),
        },
      });
    await mk("Idle I.", ago(80), "COMPLETED");
    await mk("Cancel C.", ago(80), "CANCELLED");
    await mk("Auto A.", ago(80), "COMPLETED", "auto"); // filled in, never confirmed: no bet registered
    const withBet = await mk("Bet B.", ago(80), "COMPLETED", "registered");
    const settled = await mk("Settled S.", ago(80), "COMPLETED", "autoSettled");
    const recent = await mk("Recent R.", ago(30), "COMPLETED", "auto"); // still time to scan the slip
    const ringing = await mk("Ring R.", ago(80), "TRIGGERED");
    // Nothing changed on them for 3 days...
    await prisma.$executeRaw`UPDATE "Match" SET "updatedAt" = ${ago(75)}`;
    await prisma.$executeRaw`UPDATE "Alarm" SET "updatedAt" = ${ago(75)}`;
    // ...except this one, edited an hour ago.
    const edited = await mk("Edited E.", ago(80), "COMPLETED");

    expect(await deleteIdleMatches(prisma, now)).toBe(3);
    const left = (await prisma.match.findMany({ select: { id: true } })).map((m) => m.id).sort();
    expect(left).toEqual([withBet.id, settled.id, recent.id, ringing.id, edited.id].sort());
    expect(await prisma.bet.count()).toBe(3);
  });

  it("past bets: one pick settled differently on two lines is a split bet by result", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { player1: "Heczko D.", player2: "Byrtus S.", competition: null, timezone: "Australia/Sydney", playType: "PERSONAL" as const, selection: "OVER" as const, pointsLine: 75.5, odds: null, result: "LOST" as const };
    const legs = [{ stake: 1, odds: 1.73, result: "WON" as const }, { stake: 1.25, odds: 1.8, result: "LOST" as const }];
    const fresh = await createPastBet(prisma, userId, { ...base, startsAt: "2030-09-20T15:30:00Z", stake: 2.25, legs }, now);
    const bet = await prisma.bet.findUniqueOrThrow({ where: { matchId: fresh.matchId }, include: { legs: { orderBy: { position: "asc" } } } });
    expect(bet).toMatchObject({ stake: 2.25, odds: null, result: "LOST", profit: -0.52 });
    expect(bet.legs.map((l) => [l.selection, l.stake, l.odds, l.result, l.profit])).toEqual([
      ["OVER", 1, 1.73, "WON", 0.73],
      ["OVER", 1.25, 1.8, "LOST", -1.25],
    ]);

    // Onto a match with an auto-filled bet: replaces it.
    const startsAt = new Date("2030-09-21T10:00:00Z");
    const m = await prisma.match.create({
      data: {
        userId, player1: "Heczko D.", player2: "Byrtus S.", startsAt, timezone: "UTC", dedupeKey: matchDedupeKey("Heczko D.", "Byrtus S.", startsAt), playType: "BOT",
        statistics: { create: { selection: "OVER", pointsLine: 74.5 } },
        alarm: { create: { reminderMinutes: 5, fireAt: startsAt, nextAttemptAt: startsAt, status: "COMPLETED", ackAt: startsAt, ackAction: "placed" } },
        bet: { create: { stake: 1.5, autoFilled: true } },
      },
    });
    expect(await createPastBet(prisma, userId, { ...base, playType: "BOT", startsAt: startsAt.toISOString(), stake: 2.25, legs }, now)).toEqual({ matchId: m.id, combined: true, samePick: false });
    expect((await getMatch(prisma, userId, m.id))?.bet).toMatchObject({ stake: 2.25, result: "LOST", profit: -0.52, autoFilled: false, legs: [{ result: "WON", playType: null }, { result: "LOST", playType: null }] });
  });

  it("sweep and spread picks start as personal plays; making one a bot play yourself sticks", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { player2: "Bot B.", competition: null, timezone: "UTC", playType: "BOT" as const, pointsLine: null, odds: 1.9, result: "WON" as const, stake: 1 };
    const pickOf = async (matchId: string) => (await listBetRows(prisma, userId)).filter((r) => r.matchId === matchId).map((r) => [r.selection, r.playType]);

    // Bot play: 1st pick OVER (bot), 2nd pick SWEEP -> the sweep is personal, the over stays bot.
    const split = await createPastBet(prisma, userId, { ...base, player1: "Split S.", startsAt: "2030-09-20T01:00:00Z", selection: "OVER" }, now);
    await createPastBet(prisma, userId, { ...base, player1: "Split S.", startsAt: "2030-09-20T01:00:00Z", selection: "SWEEP", odds: 3.5, result: "LOST" }, now);
    expect(await pickOf(split.matchId)).toEqual([["OVER", "BOT"], ["SWEEP", "PERSONAL"]]);
    // Making the sweep a bot play yourself sticks, also when it's settled or the picks are edited.
    await updateBet(prisma, userId, split.matchId, { leg: { index: 1, playType: "BOT" } }, now);
    expect(await pickOf(split.matchId)).toEqual([["OVER", "BOT"], ["SWEEP", "BOT"]]);
    await updateBet(prisma, userId, split.matchId, { leg: { index: 1, result: "WON" } }, now);
    await updateBet(prisma, userId, split.matchId, { legs: [{ selection: "OVER", stake: 1, odds: 1.9 }, { selection: "SWEEP", stake: 0.5, odds: 3.5 }] }, now);
    expect(await pickOf(split.matchId)).toEqual([["OVER", "BOT"], ["SWEEP", "BOT"]]);
    // And back; the over can be switched too.
    await updateBet(prisma, userId, split.matchId, { leg: { index: 1, playType: "PERSONAL" } }, now);
    await updateBet(prisma, userId, split.matchId, { leg: { index: 0, playType: "PERSONAL" } }, now);
    expect(await pickOf(split.matchId)).toEqual([["OVER", "PERSONAL"], ["SWEEP", "PERSONAL"]]);

    // A single bet on a spread or sweep, however it's added.
    const spread = await createPastBet(prisma, userId, { ...base, player1: "Spread S.", startsAt: "2030-09-20T02:00:00Z", selection: "POINTS_SPREAD", pointsLine: -4.5 }, now);
    expect(await pickOf(spread.matchId)).toEqual([["POINTS_SPREAD", "PERSONAL"]]);
    const upload = await createMatchWithAlarm(prisma, userId, input({ player1: "Upload U.", selection: "SET_SPREAD", pointsLine: 1.5, playType: "BOT" }), now);
    if (upload.status !== "created") throw new Error("not created");
    expect(upload.match.playType).toBe("PERSONAL");
    // A bot OVER edited to a SWEEP becomes personal; making it a bot play yourself sticks, also
    // when the match is edited again (with the same pick).
    const over = await createMatchWithAlarm(prisma, userId, input({ player1: "Edit E.", selection: "OVER", playType: "BOT" }), now);
    if (over.status !== "created") throw new Error("not created");
    expect(over.match.playType).toBe("BOT");
    expect((await updateMatch(prisma, userId, over.match.id, { selection: "SWEEP" }, now)).playType).toBe("PERSONAL");
    expect((await updateMatch(prisma, userId, over.match.id, { playType: "BOT" }, now)).playType).toBe("BOT");
    expect((await updateMatch(prisma, userId, over.match.id, { selection: "SWEEP", notes: "edited" }, now)).playType).toBe("BOT");
    expect((await updateMatch(prisma, userId, over.match.id, { selection: "UNDER", playType: "PERSONAL" }, now)).playType).toBe("PERSONAL");
  });

  it("adds up the server time used per day and over the last 30 days", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
    await recordUsage(prisma, 1500, 3, now);
    await recordUsage(prisma, 500, 1, now);
    await recordUsage(prisma, 2000, 10, daysAgo(29));
    await recordUsage(prisma, 9999, 99, daysAgo(30)); // too long ago
    expect(await prisma.usageDay.findUnique({ where: { day: "2030-09-21" } })).toMatchObject({ cpuMs: 2000, requests: 4 });
    expect(await usageLast30Days(prisma, now)).toEqual({ cpuMs: 4000, requests: 14 });
  });

  it("only the owner sees the accounts list, and decides who can tail their NBA picks", async () => {
    // userId is the owner (the first account).
    const lyu = (await prisma.user.create({ data: { email: "lyu@example.com", name: "Lyu" } })).id;
    // Newest first: a second later, so the two aren't made in the same millisecond (then their order is random).
    const sam = (await prisma.user.create({ data: { email: "sam@example.com", name: "Sam", createdAt: new Date(Date.now() + 1000) } })).id;
    const now = new Date("2030-09-21T12:00:00Z");
    const pick = { tipster: "ADP", market: "MONEYLINE" as const, game: null, team: "Knicks", player: null, stat: null, line: null, side: null, bookmaker: "Sportsbet", dateKind: "GAME" as const };
    const open = await createNbaBet(prisma, userId, { ...pick, pick: "Knicks ML", stake: 1.5, odds: 1.9, placedAt: "2030-09-22T00:00:00Z", result: "PENDING", notes: "my own note" }, now);
    await createNbaBet(prisma, userId, { ...pick, pick: "Celtics ML", team: "Celtics", stake: 1, odds: 2, placedAt: "2030-09-20T00:00:00Z", result: "WON", notes: null }, now);
    // Futures aren't shared.
    const future = await createNbaBet(prisma, userId, { ...pick, market: "FUTURE", pick: "Knicks to win the title", team: null, stake: 1, odds: 8, placedAt: "2030-09-22T00:00:00Z", result: "PENDING", notes: null }, now);
    await createPastBet(prisma, lyu, { player1: "Kolek M.", player2: "Lamparski M.", competition: null, startsAt: "2030-09-20T06:55:00Z", timezone: "UTC", playType: "PERSONAL", selection: "OVER", pointsLine: 74.5, stake: 1, odds: 1.9, result: "WON" }, now);

    const accounts = await listAccounts(prisma, userId);
    expect(accounts.map((a) => [a.name, a.bets, a.nbaBets, a.nbaTailing, a.isOwner])).toEqual([
      ["Sam", 0, 0, false, false],
      ["Lyu", 1, 0, false, false],
      ["Owner", 0, 3, false, true],
    ]);
    expect(accounts[0].email).toBe("sam@example.com");
    await expect(listAccounts(prisma, lyu)).rejects.toMatchObject({ status: 403 });
    await expect(setNbaTailing(prisma, lyu, sam, true)).rejects.toMatchObject({ status: 403 });

    // Nobody but the owner sees the NBA picks until the owner turns it on.
    expect(await getNbaTail(prisma, lyu)).toBeNull();
    await expect(copyNbaBets(prisma, lyu, null, now)).rejects.toMatchObject({ status: 403 });
    expect((await getNbaTail(prisma, userId))?.isSelf).toBe(true);
    expect((await getNbaTail(prisma, userId))?.bets.map((b) => b.pick)).not.toContain("Knicks to win the title");
    await setNbaTailing(prisma, userId, lyu, true);
    const seen = (await getNbaTail(prisma, lyu))!;
    expect(seen.bets.map((b) => [b.pick, b.result, b.copied, b.notes])).toEqual([
      ["Knicks ML", "PENDING", false, null], // the owner's notes stay private
      ["Celtics ML", "WON", false, null],
    ]);
    expect(await getNbaTail(prisma, sam)).toBeNull();

    // Copying: open picks only, same units and odds; never twice.
    expect(await copyNbaBets(prisma, lyu, null, now)).toEqual({ copied: 1, skipped: 0 });
    expect(await listNbaBets(prisma, lyu)).toMatchObject([{ pick: "Knicks ML", tipster: "ADP", stake: 1.5, odds: 1.9, result: "PENDING", team: "Knicks", notes: null }]);
    expect((await getNbaTail(prisma, lyu))!.bets[0]).toMatchObject({ id: open.id, copied: true });
    expect(await copyNbaBets(prisma, lyu, [open.id], now)).toEqual({ copied: 0, skipped: 1 });
    expect(await copyNbaBets(prisma, lyu, [future.id], now)).toEqual({ copied: 0, skipped: 0 });
    expect(await listNbaBets(prisma, lyu)).toHaveLength(1);
    await expect(copyNbaBets(prisma, userId, null, now)).rejects.toMatchObject({ status: 400 });

    // Turned off again: gone.
    await setNbaTailing(prisma, userId, lyu, false);
    expect(await getNbaTail(prisma, lyu)).toBeNull();
  });

  it("notes when each account last used the site, at most every 10 minutes", async () => {
    const t0 = new Date("2030-09-21T12:00:00Z");
    const at = (min: number) => new Date(t0.getTime() + min * 60_000);
    expect(await recordVisit(prisma, userId, t0)).toBe(true);
    expect(await recordVisit(prisma, userId, at(5))).toBe(false); // a few minutes later: not saved again
    expect(await recordVisit(prisma, userId, at(11))).toBe(true);
    expect((await listAccounts(prisma, userId, at(20)))[0]).toMatchObject({ lastSeenAt: at(11).toISOString(), online: true });
    expect((await listAccounts(prisma, userId, at(60)))[0]).toMatchObject({ lastSeenAt: at(11).toISOString(), online: false });
  });

  it("past bets: a different pick on the same match becomes a split bet", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { player1: "Warpas B.", player2: "Krcil F.", competition: "TT Elite", timezone: "Australia/Sydney", playType: "PERSONAL" as const, pointsLine: 73.5, startsAt: "2030-09-20T06:55:00Z" };
    const under = await createPastBet(prisma, userId, { ...base, selection: "UNDER", stake: 0.5, odds: 1.88, result: "WON" }, now);
    expect(under.combined).toBe(false);
    const sweep = await createPastBet(prisma, userId, { ...base, selection: "SWEEP", stake: 1, odds: 3.75, result: "LOST" }, now);
    expect(sweep).toEqual({ matchId: under.matchId, combined: true, samePick: false });
    const bet = await prisma.bet.findUniqueOrThrow({ where: { matchId: under.matchId }, include: { legs: { orderBy: { position: "asc" } } } });
    expect(bet.legs.map((l) => [l.selection, l.stake, l.odds, l.result])).toEqual([
      ["UNDER", 0.5, 1.88, "WON"],
      ["SWEEP", 1, 3.75, "LOST"],
    ]);
    expect(bet).toMatchObject({ stake: 1.5, profit: -0.56 });
    const rows = await listBetRows(prisma, userId);
    expect(rows.map((r) => [r.selection, r.profit])).toEqual(expect.arrayContaining([["UNDER", 0.44], ["SWEEP", -1]]));
    expect(rows).toHaveLength(2);
    expect(await prisma.match.count({ where: { userId } })).toBe(1);
    // The same pick again is still a duplicate.
    await expect(createPastBet(prisma, userId, { ...base, selection: "UNDER", stake: 1, odds: 1.9, result: "WON" }, now)).rejects.toMatchObject({ status: 409 });
    await expect(createPastBet(prisma, userId, { ...base, selection: "SWEEP", stake: 1, odds: 3.5, result: "LOST" }, now)).rejects.toMatchObject({ status: 409 });
  });

  it("the same game saved twice: editing one to the other's time says what the other is, and can combine them", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const startsAt = "2030-09-21T10:50:00Z";
    // A sweep from Matchups; its pick was recorded as the bet when the game started.
    const alarm = await createMatchWithAlarm(
      prisma,
      userId,
      input({ player1: "Cesarz M.", player2: "Kurek P.", competition: "TT Elite", startsAt, selection: "SWEEP", playType: "PERSONAL", stakeUnits: 1, ouStats: "5/13", ouHitRate: 28, edge: null }),
      new Date("2030-09-21T10:00:00Z"),
    );
    if (alarm.status !== "created") throw new Error(alarm.status);
    const into = alarm.match.id;
    await prisma.alarm.update({ where: { matchId: into }, data: { status: "TRIGGERED", triggeredAt: new Date("2030-09-21T10:45:00Z") } });
    expect(await autoFillBets(prisma, now)).toBe(1);
    // The bet slip showed another time (10:47): a second entry, with the real bet.
    const slip = { player1: "Cesarz M.", player2: "Kurek P.", competition: "TT Elite", timezone: "UTC", playType: "PERSONAL" as const, selection: "SWEEP" as const, pointsLine: null };
    const scanned = await createPastBet(prisma, userId, { ...slip, startsAt: "2030-09-21T10:47:00Z", stake: 0.91, odds: 2.45, result: "LOST", parts: [{ stake: 0.91, odds: 2.45, result: "LOST" }] }, now);
    expect(scanned.combined).toBe(false);
    expect(await listBetRows(prisma, userId)).toHaveLength(2);

    // Moving it to the alarm's time is refused, saying what the other one is.
    await expect(updateMatch(prisma, userId, scanned.matchId, { startsAt }, now)).rejects.toMatchObject({
      status: 409,
      code: "duplicate",
      message: "You already have Cesarz M. vs Kurek P. at this time (SWEEP).",
      details: { existingId: into },
    });
    // Combined: the slip's bet takes the place of the recorded pick, with the note typed in the same edit; this entry goes.
    const one = await updateMatch(prisma, userId, scanned.matchId, { startsAt, notes: "From the slip", combine: true }, now);
    expect(one.id).toBe(into);
    expect(one).toMatchObject({
      playType: "PERSONAL",
      notes: "From the slip",
      statistics: { selection: "SWEEP", ouStats: "5/13", ouHitRate: 28 },
      bet: { stake: 0.91, odds: 2.45, result: "LOST", profit: -0.91, autoFilled: false },
      alarm: { status: "COMPLETED", ackAction: "placed" },
    });
    expect(await prisma.match.findUnique({ where: { id: scanned.matchId } })).toBeNull();
    expect((await listBetRows(prisma, userId)).map((r) => [r.selection, r.profit])).toEqual([["SWEEP", -0.91]]);
  });

  it("combining: another pick makes a split bet; on the same pick, the bet read from a slip is kept", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const past = { player1: "Bot B.", player2: "Split S.", competition: "TT Cup", timezone: "UTC", pointsLine: 74.5 };
    const at = "2030-09-20T08:00:00Z";
    const over = await createPastBet(prisma, userId, { ...past, startsAt: at, playType: "BOT", selection: "OVER", stake: 1, odds: 1.85, result: "WON" }, now);
    const sweep = await createPastBet(prisma, userId, { ...past, startsAt: "2030-09-20T08:04:00Z", playType: "PERSONAL", selection: "SWEEP", pointsLine: null, stake: 0.5, odds: 3.5, result: "LOST" }, now);
    await expect(updateMatch(prisma, userId, sweep.matchId, { startsAt: at }, now)).rejects.toMatchObject({ message: "You already have Bot B. vs Split S. at this time (OVER, 1u bet)." });
    const split = await updateMatch(prisma, userId, sweep.matchId, { startsAt: at, combine: true }, now);
    expect(split).toMatchObject({ id: over.matchId, playType: "BOT", statistics: { selection: "OVER", pointsLine: 74.5 } });
    expect(split.bet?.legs.map((l) => [l.selection, l.stake, l.odds, l.result, l.playType])).toEqual([
      ["OVER", 1, 1.85, "WON", null],
      ["SWEEP", 0.5, 3.5, "LOST", "PERSONAL"],
    ]);

    // An OVER typed in on both: it isn't clear which is right, so nothing changes.
    const typed = await createPastBet(prisma, userId, { ...past, startsAt: "2030-09-20T08:06:00Z", playType: "BOT", selection: "OVER", stake: 2, odds: 1.9, result: "LOST" }, now);
    await expect(updateMatch(prisma, userId, typed.matchId, { startsAt: at, combine: true }, now)).rejects.toMatchObject({
      status: 409,
      code: "cannot_combine",
      message: "Both have a bet on OVER and neither was read from a bet slip, so it isn't clear which is right. Delete the one you don't want instead.",
    });
    expect(await prisma.match.count({ where: { userId } })).toBe(2);
    expect((await getMatch(prisma, userId, over.matchId))?.bet?.legs).toHaveLength(2);

    // The OVER read from a slip replaces the one typed in (the same bet saved twice); the sweep stays.
    const slip = await createPastBet(prisma, userId, { ...past, startsAt: "2030-09-20T08:07:00Z", playType: "BOT", selection: "OVER", stake: 1.2, odds: 1.83, result: "WON", parts: [{ stake: 1.2, odds: 1.83, result: "WON" }] }, now);
    const kept = await updateMatch(prisma, userId, slip.matchId, { startsAt: at, combine: true }, now);
    expect(kept.bet?.legs.map((l) => [l.selection, l.stake, l.odds, l.result])).toEqual([
      ["OVER", 1.2, 1.83, "WON"],
      ["SWEEP", 0.5, 3.5, "LOST"],
    ]);
    expect(kept.bet?.slipParts).toEqual([{ pick: "OVER", stake: 1.2, odds: 1.83, result: "WON" }]);
    expect(await prisma.match.count({ where: { userId } })).toBe(2);
  });

  it("past bets: another slip bet on a pick you have is combined into it (three sweeps)", async () => {
    const now = new Date("2030-11-01T12:00:00Z");
    // Total Exact Sets 3 $50 @ 2.40, Petas 3-0 $50 @ 2.50 and Petas -2.5 $45.45 @ 2.65, all won ($200 = 1u).
    const base = { player1: "Petas K.", player2: "Adamiak G.", competition: "Czech Liga Pro", timezone: "Australia/Sydney", playType: "PERSONAL" as const, startsAt: "2030-10-31T07:30:00Z" };
    const sweep = { ...base, selection: "SWEEP" as const, pointsLine: null };
    const under = await createPastBet(prisma, userId, { ...base, playType: "BOT", selection: "UNDER", pointsLine: 74.5, stake: 1, odds: 1.85, result: "WON" }, now);
    // The first sweep (its own row) is a second pick on the match.
    const first = await createPastBet(prisma, userId, { ...sweep, stake: 0.25, odds: 2.4, result: "WON", parts: [{ stake: 0.25, odds: 2.4, result: "WON" }] }, now);
    expect(first).toEqual({ matchId: under.matchId, combined: true, samePick: false });
    // The other two (combined on the slip list) are combined into it.
    const twoMore = [{ stake: 0.25, odds: 2.5, result: "WON" as const }, { stake: 0.2273, odds: 2.65, result: "WON" as const }];
    const second = await createPastBet(prisma, userId, { ...sweep, stake: 0.48, odds: 2.5714, result: "WON", parts: twoMore }, now);
    expect(second).toEqual({ matchId: under.matchId, combined: true, samePick: true });
    const legs = async () =>
      (await prisma.betLeg.findMany({ where: { bet: { matchId: under.matchId } }, orderBy: { position: "asc" } })).map((l) => [l.selection, l.stake, l.odds, l.result, l.profit]);
    // $145.45 paid $365.44: 0.73u @ 2.5125, +1.10u.
    expect(await legs()).toEqual([
      ["UNDER", 1, 1.85, "WON", 0.85],
      ["SWEEP", 0.73, 2.5125, "WON", 1.1],
    ]);
    // Scanning the slips again (all three in one row, or just one) adds nothing.
    const all3 = [{ stake: 0.25, odds: 2.4, result: "WON" as const }, ...twoMore];
    await expect(createPastBet(prisma, userId, { ...sweep, stake: 0.73, odds: 2.5125, result: "WON", parts: all3 }, now)).rejects.toMatchObject({ status: 409, code: "duplicate" });
    await expect(createPastBet(prisma, userId, { ...sweep, stake: 0.25, odds: 2.5, result: "WON", parts: [twoMore[0]] }, now)).rejects.toMatchObject({ status: 409 });
    // Typed in by hand (no slip bets): still a duplicate.
    await expect(createPastBet(prisma, userId, { ...sweep, stake: 0.5, odds: 2.2, result: "WON" }, now)).rejects.toMatchObject({ status: 409 });
    // A fourth sweep that lost: the pick becomes a split by result (won 0.73u, lost 0.25u).
    expect(await createPastBet(prisma, userId, { ...sweep, stake: 0.25, odds: 2.6, result: "LOST", parts: [{ stake: 0.25, odds: 2.6, result: "LOST" }] }, now)).toMatchObject({ samePick: true });
    expect(await legs()).toEqual([
      ["UNDER", 1, 1.85, "WON", 0.85],
      ["SWEEP", 0.73, 2.5125, "WON", 1.1],
      ["SWEEP", 0.25, 2.6, "LOST", -0.25],
    ]);
    expect(await prisma.bet.findUniqueOrThrow({ where: { matchId: under.matchId } })).toMatchObject({ stake: 1.98, result: "WON", profit: 1.7 });
    expect(await prisma.match.count({ where: { userId } })).toBe(1);
  });

  it("past bets: combining slip bets into a pick saved before (no slip bets kept), a settled rescan, and edits", async () => {
    const now = new Date("2030-11-01T12:00:00Z");
    const base = { player1: "Petas K.", player2: "Adamiak G.", competition: null, timezone: "Australia/Sydney", playType: "PERSONAL" as const, startsAt: "2030-10-31T07:30:00Z", selection: "SWEEP" as const, pointsLine: null };
    // Saved before the slip bets were kept: 0.25u @ 2.40.
    const old = await createPastBet(prisma, userId, { ...base, stake: 0.25, odds: 2.4, result: "WON" }, now);
    expect((await prisma.bet.findUniqueOrThrow({ where: { matchId: old.matchId } })).slipParts).toBeNull();
    // A row that doesn't include it is refused (can't tell it apart); one that does is combined.
    await expect(createPastBet(prisma, userId, { ...base, stake: 0.25, odds: 2.5, result: "WON", parts: [{ stake: 0.25, odds: 2.5, result: "WON" }] }, now)).rejects.toMatchObject({ status: 409 });
    const parts = [{ stake: 0.25, odds: 2.4, result: "WON" as const }, { stake: 0.25, odds: 2.5, result: "WON" as const }, { stake: 0.2273, odds: 2.65, result: "WON" as const }];
    expect(await createPastBet(prisma, userId, { ...base, stake: 0.73, odds: 2.5125, result: "WON", parts }, now)).toMatchObject({ samePick: true });
    const bet = () => prisma.bet.findUniqueOrThrow({ where: { matchId: old.matchId }, include: { legs: true } });
    expect(await bet()).toMatchObject({ stake: 0.73, odds: 2.5125, result: "WON", profit: 1.1, legs: [] });
    await expect(createPastBet(prisma, userId, { ...base, stake: 0.73, odds: 2.5125, result: "WON", parts }, now)).rejects.toMatchObject({ status: 409 });

    // Scanned while open, then again once settled with one more bet: settled and combined.
    const over = { ...base, player1: "Kolek M.", selection: "OVER" as const, pointsLine: 74.5 };
    const open = await createPastBet(prisma, userId, { ...over, stake: 0.5, odds: 1.9, result: "PENDING", parts: [{ stake: 0.5, odds: 1.9, result: "PENDING" }] }, now);
    await createPastBet(prisma, userId, { ...over, stake: 1, odds: 1.85, result: "WON", parts: [{ stake: 0.5, odds: 1.9, result: "WON" }, { stake: 0.5, odds: 1.8, result: "WON" }] }, now);
    expect(await prisma.bet.findUniqueOrThrow({ where: { matchId: open.matchId } })).toMatchObject({ stake: 1, odds: 1.85, result: "WON", profit: 0.85 });
    // Settling by hand keeps the slip bets; changing the stake forgets them (the same pick is then a duplicate).
    await updateBet(prisma, userId, open.matchId, { result: "LOST" }, now);
    expect((await prisma.bet.findUniqueOrThrow({ where: { matchId: open.matchId } })).slipParts).not.toBeNull();
    await expect(createPastBet(prisma, userId, { ...over, stake: 0.5, odds: 1.8, result: "LOST", parts: [{ stake: 0.5, odds: 1.8, result: "LOST" }] }, now)).rejects.toMatchObject({ status: 409 });
    await updateBet(prisma, userId, open.matchId, { stake: 1.2 }, now);
    expect((await prisma.bet.findUniqueOrThrow({ where: { matchId: open.matchId } })).slipParts).toBeNull();
    await expect(createPastBet(prisma, userId, { ...over, stake: 0.3, odds: 1.7, result: "LOST", parts: [{ stake: 0.3, odds: 1.7, result: "LOST" }] }, now)).rejects.toMatchObject({ status: 409 });
  });

  it("NBA bookmakers are saved with one spelling", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { tipster: "ADP", market: "MONEYLINE" as const, game: null, team: null, player: null, stat: null, line: null, side: null, stake: 1, odds: 1.9, dateKind: "GAME" as const, result: "PENDING" as const, notes: null };
    const a = await createNbaBet(prisma, userId, { ...base, pick: "Knicks ML", bookmaker: "PointsBet", placedAt: "2030-09-22T00:00:00Z" }, now);
    const b = await createNbaBet(prisma, userId, { ...base, pick: "Celtics ML", bookmaker: "pointsbet", placedAt: "2030-09-22T00:00:00Z" }, now);
    expect([a.bookmaker, b.bookmaker]).toEqual(["Pointsbet", "Pointsbet"]);
    expect((await updateNbaBet(prisma, userId, a.id, { bookmaker: "TAB" }, now)).bookmaker).toBe("Tab");
  });

  it("NBA picks: P / R / A written out when added, edited and in picks already saved", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { tipster: "A1", market: "PLAYER_PROP" as const, game: null, team: null, player: "Scottie Barnes", line: 24.5, side: "OVER" as const, stake: 0.5, odds: 1.87, bookmaker: "Sportsbet", dateKind: "GAME" as const, result: "PENDING" as const, notes: null };
    const added = await createNbaBet(prisma, userId, { ...base, pick: "Scottie Barnes o24.5 P", stat: "P", placedAt: "2030-09-22T00:00:00Z" }, now);
    expect([added.pick, added.stat]).toEqual(["Scottie Barnes o24.5 PTS", "PTS"]);
    // Added again written out: the same bet.
    await expect(createNbaBet(prisma, userId, { ...base, pick: "Scottie Barnes o24.5 PTS", stat: "PTS", placedAt: "2030-09-22T00:00:00Z" }, now)).rejects.toMatchObject({ status: 409 });
    expect((await updateNbaBet(prisma, userId, added.id, { pick: "Scottie Barnes o8.5 R", stat: "R" }, now))).toMatchObject({ pick: "Scottie Barnes o8.5 REB", stat: "REB" });
    // Saved before this: tidied by the hourly housekeeping (duplicate key too).
    const old = await prisma.nbaBet.create({
      data: { userId, tipster: "A1", pick: "Scottie Barnes o5.5 1Q P", market: "PLAYER_PROP", player: "Scottie Barnes", stat: "1Q P", line: 5.5, side: "OVER", stake: 0.5, odds: 1.77, placedAt: new Date("2030-09-23T00:00:00Z"), dateKind: "GAME", result: "PENDING", dedupeKey: "old-key" },
    });
    const { expandStoredStatShorthand } = await import("@/lib/nba/service");
    expect(await expandStoredStatShorthand(prisma)).toBe(1);
    const tidied = await prisma.nbaBet.findUniqueOrThrow({ where: { id: old.id } });
    expect([tidied.pick, tidied.stat, tidied.dedupeKey]).toEqual(["Scottie Barnes o5.5 1Q PTS", "1Q PTS", nbaDedupeKey("A1", "Scottie Barnes o5.5 1Q PTS", old.placedAt)]);
    expect(await expandStoredStatShorthand(prisma)).toBe(0); // nothing left to do
  });

  it("NBA bets: added, settled, edited and kept apart from table tennis", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { tipster: "ADP", market: "FUTURE" as const, game: null, team: null, player: null, stat: null, line: null, side: null, bookmaker: "Sportsbet", notes: null, placedAt: "2030-09-20T08:52:00Z", dateKind: "GAME" as const };
    const knicks = await createNbaBet(prisma, userId, { ...base, pick: "Knicks to record 8+ consecutive wins", stake: 1.5, odds: 1.72, result: "PENDING" }, now);
    const celtics = await createNbaBet(prisma, userId, { ...base, pick: "Celtics to record 8+ consecutive wins", stake: 1, odds: 1.62, result: "PENDING" }, now);
    await createNbaBet(prisma, userId, { ...base, tipster: "Tyvan", market: "PLAYER_PROP", pick: "De'Aaron Fox Over 1.5 3PM", player: "De'Aaron Fox", stat: "3PM", line: 1.5, side: "OVER", bookmaker: "Sportsbet", stake: 0.5, odds: 2.38, result: "WON" }, now);
    // The same pick again (e.g. the screenshot scanned twice) is refused.
    await expect(createNbaBet(prisma, userId, { ...base, pick: "Knicks to record 8+ consecutive wins", stake: 1.5, odds: 1.72, result: "PENDING" }, now)).rejects.toMatchObject({ status: 409 });
    expect(await updateNbaBet(prisma, userId, knicks.id, { result: "WON" }, now)).toMatchObject({ result: "WON", profit: 1.08, settledAt: now.toISOString() });
    expect(await updateNbaBet(prisma, userId, celtics.id, { result: "LOST" }, now)).toMatchObject({ profit: -1 });
    // Changing the units keeps the result and works the profit out again.
    expect(await updateNbaBet(prisma, userId, knicks.id, { stake: 2 }, now)).toMatchObject({ result: "WON", stake: 2, profit: 1.44 });
    const bets = await listNbaBets(prisma, userId);
    expect(summarizeBy(bets, (b) => b.tipster).map((t) => [t.key, t.summary.won, t.summary.lost, t.summary.profit])).toEqual([
      ["Tyvan", 1, 0, 0.69],
      ["ADP", 1, 1, 0.44],
    ]);
    // Not on the table tennis Profit page or the leaderboard.
    expect(await listBetRows(prisma, userId)).toEqual([]);
    // Only the owner can change or delete it.
    const sam = (await prisma.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    await expect(updateNbaBet(prisma, sam, knicks.id, { result: "LOST" }, now)).rejects.toMatchObject({ status: 404 });
    await expect(deleteNbaBet(prisma, sam, knicks.id)).rejects.toMatchObject({ status: 404 });
    expect(await listNbaBets(prisma, sam)).toEqual([]);
    await deleteNbaBet(prisma, userId, celtics.id);
    expect((await listNbaBets(prisma, userId)).map((b) => b.pick)).toEqual(["De'Aaron Fox Over 1.5 3PM", "Knicks to record 8+ consecutive wins"]);
    // Tipster / bookmaker lists: built-in until edited.
    expect((await getSettings(prisma, userId)).nbaTipsters).toEqual([{ match: "Winible", name: "ADP" }]);
    await updateSettings(prisma, userId, { nbaTipsters: [{ match: "Winible", name: "ADP" }, { match: "Tyvan", name: "TY" }] });
    expect((await getSettings(prisma, userId)).nbaTipsters).toHaveLength(2);
  });

  it("NBA bets are settled from ESPN once their game is final", async () => {
    const posted = new Date("2026-06-13T08:00:00Z");
    // An hour after the Knicks @ Spurs game (tip-off 00:40, so over by about 03:10).
    const now = new Date("2026-06-14T04:15:00Z");
    const base = { tipster: "Tyvan", game: null, team: null, player: null, stat: null, line: null, side: null, bookmaker: "Sportsbet", notes: null, odds: 2.38, stake: 0.5, result: "PENDING" as const, dateKind: "GAME" as const };
    const fox = await createNbaBet(prisma, userId, { ...base, market: "PLAYER_PROP", pick: "De'Aaron Fox Over 1.5 3PM", player: "De'Aaron Fox", stat: "3PM", line: 1.5, side: "OVER", game: "New York Knicks @ San Antonio Spurs", placedAt: "2026-06-14T00:40:00Z" }, posted);
    const tatum = await createNbaBet(prisma, userId, { ...base, market: "PLAYER_PROP", pick: "Tatum O25.5 pts", player: "Jayson Tatum", stat: "PTS", line: 25.5, side: "OVER", placedAt: "2026-06-14T02:00:00Z" }, posted);
    const knicks = await createNbaBet(prisma, userId, { ...base, tipster: "ADP", market: "MONEYLINE", pick: "Knicks ML", team: "Knicks", odds: 1.9, stake: 1, placedAt: posted.toISOString(), dateKind: "POSTED" }, posted);
    const future = await createNbaBet(prisma, userId, { ...base, tipster: "ADP", market: "FUTURE", pick: "Knicks 8+ wins", placedAt: posted.toISOString() }, posted);
    const later = await createNbaBet(prisma, userId, { ...base, market: "PLAYER_PROP", pick: "Fox later", player: "De'Aaron Fox", stat: "PTS", line: 20.5, placedAt: "2026-06-20T00:00:00Z" }, posted);

    const espn = fakeEspn();
    expect(await gradePendingNbaBets(prisma, { espn, now })).toMatchObject({ checked: 3, settled: 2, waiting: 1, failed: 0 });
    const byId = async (id: string) => prisma.nbaBet.findUniqueOrThrow({ where: { id } });
    expect(await byId(fox.id)).toMatchObject({ result: "WON", profit: 0.69, autoGraded: true, gradeNote: "De'Aaron Fox: 3 threes (line 1.5).", espnEventId: "401" });
    // Posted the day before: once the game is found, the date becomes the game's.
    expect(await byId(knicks.id)).toMatchObject({ result: "LOST", profit: -1, autoGraded: true, dateKind: "GAME", placedAt: new Date("2026-06-14T00:40:00Z") });
    // Tatum's game (tip-off 02:00) isn't over an hour yet: only its time is looked up.
    expect(await byId(tatum.id)).toMatchObject({
      result: "PENDING",
      autoGraded: false,
      gameStartsAt: new Date("2026-06-14T02:00:00Z"),
      gradeNote: "Result checked automatically from about Sun 3:30 PM (an hour after the game) - or press Check results.",
    });
    // Futures and games that haven't come yet aren't looked up.
    expect(await byId(future.id)).toMatchObject({ result: "PENDING", gradeNote: null });
    expect(await byId(later.id)).toMatchObject({ result: "PENDING", gradeNote: null });

    // Checked at most every 20 minutes, unless you press "Check results".
    const again = fakeEspn();
    expect(await gradePendingNbaBets(prisma, { espn: again, now: new Date(now.getTime() + 5 * 60_000) })).toMatchObject({ checked: 0 });
    expect(again.calls).toEqual([]);
    // "Check results" looks right away: the game is still on.
    expect(await gradePendingNbaBets(prisma, { espn: again, now: new Date(now.getTime() + 2 * 60_000), force: true, userId })).toMatchObject({ checked: 1, waiting: 1 });
    expect(await byId(tatum.id)).toMatchObject({ gradeNote: expect.stringMatching(/Waiting for the final score/) });
    // On its own it isn't looked at again until an hour after the game (05:30).
    expect(await gradePendingNbaBets(prisma, { espn: again, now: new Date("2026-06-14T05:20:00Z") })).toMatchObject({ checked: 0 });
    expect(await gradePendingNbaBets(prisma, { espn: again, now: new Date("2026-06-14T05:31:00Z") })).toMatchObject({ checked: 1 });

    // Months later: only "Check results" still looks (e.g. testing it on a past game).
    const old = await createNbaBet(prisma, userId, { ...base, market: "MONEYLINE", pick: "Spurs ML", team: "Spurs", odds: 1.5, stake: 1, placedAt: "2026-06-14T05:00:00Z" }, posted);
    const months = new Date("2026-10-13T00:00:00Z");
    expect(await gradePendingNbaBets(prisma, { espn: fakeEspn(), now: months, userId })).toMatchObject({ checked: 0 });
    expect(await gradePendingNbaBets(prisma, { espn: fakeEspn(), now: months, userId, force: true })).toMatchObject({ settled: 1 });
    expect(await byId(old.id)).toMatchObject({ result: "WON", profit: 0.5, autoGraded: true });

    // Settling by hand turns "auto" off, and the auto check never overrides it.
    expect(await updateNbaBet(prisma, userId, fox.id, { result: "LOST" }, now)).toMatchObject({ result: "LOST", autoGraded: false });
    expect(await updateNbaBet(prisma, userId, tatum.id, { result: "WON" }, now)).toMatchObject({ result: "WON" });
    expect(await gradePendingNbaBets(prisma, { espn: fakeEspn(), now: new Date(now.getTime() + 3_600_000) })).toMatchObject({ checked: 0 });

    // ESPN down: stays pending, tries again later.
    const sam = (await prisma.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    const down = await createNbaBet(prisma, sam, { ...base, market: "MONEYLINE", pick: "Spurs ML", team: "Spurs", placedAt: "2026-06-14T00:40:00Z" }, posted);
    const broken = { scoreboard: async () => Promise.reject(new Error("ESPN returned 503")), boxScore: async () => [] };
    expect(await gradePendingNbaBets(prisma, { espn: broken, now, userId: sam })).toMatchObject({ checked: 1, failed: 1 });
    expect(await byId(down.id)).toMatchObject({ result: "PENDING", gradeNote: "Couldn't reach ESPN (ESPN returned 503) - will try again." });
  });

  it("other accounts' profit pages: only the owner can open them, any account's", async () => {
    // userId is the first account, i.e. the owner everyone tails.
    const sam = (await prisma.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    const hidden = (await prisma.user.create({ data: { email: "hid@example.com", name: "Hid", settings: { create: { showOnLeaderboard: false } } } })).id;
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { player2: "Krcil F.", competition: "TT ELITE", timezone: "UTC", playType: "BOT" as const, selection: "OVER" as const, pointsLine: 73.5, startsAt: "2030-09-20T06:55:00Z" };
    await createPastBet(prisma, sam, { ...base, player1: "Warpas B.", stake: 1, odds: 1.8, result: "WON" }, now);
    await createPastBet(prisma, hidden, { ...base, player1: "Kolek M.", stake: 1, odds: 1.8, result: "WON" }, now);
    const profile = await getPublicProfile(prisma, userId, sam);
    expect(profile).toMatchObject({ account: { id: sam, name: "Sam", summary: { bets: 1, profit: 0.8 } } });
    expect(profile!.bets.map((b) => b.player1)).toEqual(["Warpas B."]);
    expect(JSON.stringify(profile)).not.toContain("sam@example.com");
    // The owner sees accounts hidden from the leaderboard too.
    expect((await getPublicProfile(prisma, userId, hidden))!.bets.map((b) => b.player1)).toEqual(["Kolek M."]);
    expect(await getPublicProfile(prisma, userId, "nobody")).toBeNull();
    // Nobody else can open anyone's.
    expect(await getPublicProfile(prisma, sam, hidden)).toBeNull();
    expect(await getPublicProfile(prisma, hidden, sam)).toBeNull();
  });

  it("bet slip league guesses come only from the owner's matches", async () => {
    // userId is the first account, i.e. the owner everyone tails.
    const sam = (await prisma.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    const at = new Date("2030-09-20T06:55:00Z");
    await prisma.match.create({ data: { userId, player1: "Kovtanyuk D.", player2: "Pavlov A.", competition: "TT CUP", startsAt: at, timezone: "UTC", dedupeKey: "k1" } });
    await prisma.match.create({ data: { userId: sam, player1: "Varcl J.", player2: "Prokop T.", competition: "CZECH LIGA PRO", startsAt: at, timezone: "UTC", dedupeKey: "k2" } });
    const index = await ownerLeagueIndex(prisma);
    expect(guessCompetition("Komorowicz J.", "Dmytro Kovtanyuk", index)).toBe("TT CUP");
    // Sam's own matches aren't used, not even for Sam.
    expect(guessCompetition("Varcl J.", null, index)).toBeNull();
  });

  it("past bet form: suggests the players of your and the owner's matches, never anyone else's", async () => {
    const now = new Date("2030-11-12T12:00:00Z");
    const sam = (await prisma.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    const lee = (await prisma.user.create({ data: { email: "lee@example.com", name: "Lee" } })).id;
    const at = (h: number) => new Date(now.getTime() - h * 3_600_000);
    let k = 0;
    const game = (userId: string, player1: string, player2: string, startsAt: Date, competition: string | null) =>
      prisma.match.create({ data: { userId, player1, player2, competition, startsAt, timezone: "UTC", dedupeKey: `g${k++}` } });
    // The owner's games, Sam's own and Lee's.
    await game(userId, "Jablonski K.", "Staniczek A.", at(3), "TT ELITE");
    await game(userId, "Jablonski K.", "Kubik P.", at(30), "TT ELITE");
    await game(userId, "JABLONSKI K.", "Nowak J.", at(24 * 60), "TT Cup"); // older spelling
    await game(sam, "Staniczek A.", "Jablonski K.", at(5), null);
    await game(lee, "Secret S.", "Hidden H.", at(2), "TT CUP");

    const { players } = await pastBetSuggestions(prisma, sam);
    const jablonski = players.filter((p) => p.name.toLowerCase().startsWith("jablonski"));
    expect(jablonski).toHaveLength(1);
    expect(jablonski[0].name).toBe("Jablonski K."); // the latest spelling
    expect(jablonski[0].games).toBe(4);
    expect(Object.fromEntries(jablonski[0].leagues.map(([league, n]) => [league, n]))).toEqual({ "TT ELITE": 2, "TT CUP": 1 });
    expect(players.some((p) => p.name === "Secret S.")).toBe(false);
  });

  it("raising the unit size keeps the old one for earlier bets", async () => {
    const t0 = new Date("2030-11-18T04:00:00Z");
    // Setting it up with no bets yet: nothing to remember.
    expect((await updateSettings(prisma, userId, { unitSize: 200 }, t0)).unitSizeHistory).toEqual([]);
    await createPastBet(prisma, userId, { player1: "Petas K.", player2: "Adamiak G.", competition: null, startsAt: "2030-11-17T07:30:00Z", timezone: "UTC", playType: "BOT", selection: "OVER", pointsLine: 74.5, stake: 1, odds: 1.9, result: "WON" }, t0);
    const later = new Date(t0.getTime() + 86_400_000);
    const raised = await updateSettings(prisma, userId, { unitSize: 300 }, later);
    expect(raised).toMatchObject({ unitSize: 300, unitSizeHistory: [{ until: later.toISOString(), unitSize: 200 }] });
    // Other settings leave it alone.
    expect((await updateSettings(prisma, userId, { currency: "A$" }, later)).unitSizeHistory).toHaveLength(1);
    // Edited by hand in Settings: the list as given.
    const edited = await updateSettings(prisma, userId, { unitSizeHistory: [{ until: "2030-11-10T00:00:00Z", unitSize: 150 }] }, later);
    expect(edited.unitSizeHistory).toEqual([{ until: "2030-11-10T00:00:00.000Z", unitSize: 150 }]);
    expect((await updateSettings(prisma, userId, { unitSizeHistory: [] }, later)).unitSizeHistory).toEqual([]);
    // NBA tipsters with their own unit size.
    const nba = await updateSettings(prisma, userId, { nbaUnitSizes: [{ tipster: " ADP ", unitSize: 200, since: "2030-11-19T00:00:00Z", history: [] }, { tipster: "Tyvan", unitSize: 300, since: "1970-01-01T00:00:00Z", history: [] }] }, later);
    expect(nba.nbaUnitSizes).toEqual([
      { tipster: "ADP", unitSize: 200, since: "2030-11-19T00:00:00.000Z", history: [] },
      { tipster: "Tyvan", unitSize: 300, since: "1970-01-01T00:00:00.000Z", history: [] },
    ]);
    expect((await updateSettings(prisma, userId, { nbaUnitSizes: [] }, later)).nbaUnitSizes).toEqual([]);
  });

  it("set over / under picks are saved, personal plays by default, and split like any other pick", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { player1: "Kosmal D.", player2: "Minda M.", competition: "TT ELITE", timezone: "UTC", playType: "BOT" as const, startsAt: "2030-09-20T06:55:00Z" };
    const first = await createPastBet(prisma, userId, { ...base, selection: "SET_OVER", pointsLine: 18.5, stake: 0.75, odds: 1.85, result: "WON" }, now);
    const match = await prisma.match.findUniqueOrThrow({ where: { id: first.matchId }, include: { statistics: true } });
    expect([match.playType, match.statistics?.selection, match.statistics?.pointsLine]).toEqual(["PERSONAL", "SET_OVER", 18.5]);
    await createPastBet(prisma, userId, { ...base, selection: "SET_UNDER", pointsLine: 19.5, stake: 0.5, odds: 1.9, result: "LOST" }, now);
    const rows = await listBetRows(prisma, userId);
    expect(rows.map((r) => [r.selection, r.profit])).toEqual(expect.arrayContaining([["SET_OVER", 0.64], ["SET_UNDER", -0.5]]));
  });

  it("spread picks are saved and split like any other pick", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const base = { player1: "Kosmal D.", player2: "Minda M.", competition: "TT ELITE", timezone: "UTC", playType: "PERSONAL" as const, startsAt: "2030-09-20T06:55:00Z" };
    const first = await createPastBet(prisma, userId, { ...base, selection: "POINTS_SPREAD", pointsLine: -4.5, stake: 1, odds: 1.9, result: "WON" }, now);
    const second = await createPastBet(prisma, userId, { ...base, selection: "SET_SPREAD", pointsLine: 1.5, stake: 0.5, odds: 1.5, result: "LOST" }, now);
    expect(second).toEqual({ matchId: first.matchId, combined: true, samePick: false });
    const rows = await listBetRows(prisma, userId);
    expect(rows.map((r) => [r.selection, r.profit])).toEqual(expect.arrayContaining([["POINTS_SPREAD", 0.9], ["SET_SPREAD", -0.5]]));
    expect((await prisma.matchStatistics.findFirstOrThrow({ where: { matchId: first.matchId } })).pointsLine).toBe(-4.5);
  });

  it("full player names already stored are shortened to 'Surname F.'", async () => {
    const at = new Date("2030-09-20T06:55:00Z");
    const mk = (player1: string, player2: string, startsAt = at) =>
      prisma.match.create({ data: { userId, player1, player2, startsAt, timezone: "UTC", dedupeKey: matchDedupeKey(player1, player2, startsAt) } });
    const full = await mk("Mariusz Koczyba", "Grzegorz Jurowicz");
    const short = await mk("Sobel A.", "Sulkowski B.");
    // Same players and minute as a match already stored short: left alone.
    await mk("Varcl J.", "Prokop T.", new Date("2030-09-21T10:00:00Z"));
    const clash = await mk("Jiri Varcl", "Tomas Prokop", new Date("2030-09-21T10:00:00Z"));
    expect(await shortenStoredPlayerNames(prisma)).toEqual({ renamed: 1, skipped: 1 });
    const renamed = await prisma.match.findUniqueOrThrow({ where: { id: full.id } });
    expect(renamed).toMatchObject({ player1: "Koczyba M.", player2: "Jurowicz G.", dedupeKey: matchDedupeKey("Koczyba M.", "Jurowicz G.", at) });
    expect((await prisma.match.findUniqueOrThrow({ where: { id: short.id } })).player1).toBe("Sobel A.");
    expect((await prisma.match.findUniqueOrThrow({ where: { id: clash.id } })).player1).toBe("Jiri Varcl");
    // Running it again changes nothing.
    expect(await shortenStoredPlayerNames(prisma)).toEqual({ renamed: 0, skipped: 1 });

    // Leagues: one spelling, in capitals.
    await prisma.match.update({ where: { id: full.id }, data: { competition: "TT Cup" } });
    await prisma.match.update({ where: { id: short.id }, data: { competition: "TT Elite Series" } });
    await prisma.match.update({ where: { id: clash.id }, data: { competition: "Setka Cup" } });
    expect(await capitalizeStoredCompetitions(prisma)).toBe(2);
    const leagues = await prisma.match.findMany({ where: { userId }, select: { competition: true } });
    expect(leagues.map((m) => m.competition).sort()).toEqual(["Setka Cup", "TT CUP", "TT ELITE", null]);
  });

  it("screenshots are deleted a day after their match; matches and bets stay", async () => {
    const now = new Date("2030-09-21T12:00:00Z");
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
    const match = (player1: string, startsAt: Date) =>
      prisma.match.create({ data: { userId, player1, player2: "X", startsAt, timezone: "UTC", dedupeKey: player1, bet: { create: { stake: 1, odds: 2, result: "WON", profit: 1 } } } });
    const shot = (name: string, createdAt: Date, matchIds: string[]) =>
      prisma.screenshot.create({
        data: { userId, filename: name, mimeType: "image/png", sizeBytes: 1000, sha256: name, data: Buffer.from("png"), createdAt, sources: { create: matchIds.map((matchId) => ({ matchId })) } },
      });
    const played = await match("Played", hoursAgo(30));
    const recent = await match("Recent", hoursAgo(3));
    const upcoming = await match("Upcoming", hoursAgo(-5));
    await shot("old-match", hoursAgo(40), [played.id]);
    await shot("mixed", hoursAgo(40), [played.id, recent.id]); // waits for the later match
    await shot("upcoming", hoursAgo(40), [upcoming.id]);
    await shot("never-used-old", hoursAgo(30), []);
    await shot("never-used-new", hoursAgo(1), []);

    expect(await deleteOldScreenshots(prisma, now)).toBe(2);
    expect((await prisma.screenshot.findMany({ orderBy: { filename: "asc" } })).map((s) => s.filename)).toEqual(["mixed", "never-used-new", "upcoming"]);
    // The match and its bet are untouched.
    expect(await prisma.match.count({ where: { id: played.id } })).toBe(1);
    expect((await listBetRows(prisma, userId)).length).toBe(3);

    const usage = await storageUsage(prisma);
    expect(usage.usedBytes).toBeGreaterThan(0);
    // 500 MB on Supabase, else none (STORAGE_LIMIT_MB overrides both; see storage-limit.test.ts).
    expect(usage).toMatchObject({ limitBytes: storageLimitMb() * 1024 * 1024, screenshots: 3, screenshotBytes: 3000 });
  });

  it("new accounts see the tutorial until it is finished", async () => {
    const fresh = await prisma.user.create({ data: { email: "new@example.com", name: "New" } });
    expect(toPublicUser(fresh).onboarded).toBe(false);
    const done = await prisma.user.update({ where: { id: fresh.id }, data: { onboardedAt: new Date() } });
    expect(toPublicUser(done).onboarded).toBe(true);
  });

  it("stores a profile picture and exposes only a versioned URL", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const user = await setAvatar(prisma, userId, { data: png, mime: "image/png" }, new Date("2030-01-01T00:00:00Z"));
    expect(toPublicUser(user).avatarUrl).toBe(`/api/users/${userId}/avatar?v=${Date.parse("2030-01-01T00:00:00Z")}`);
    expect(Buffer.from((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).avatar!)).toEqual(png);
    expect(toPublicUser(await setAvatar(prisma, userId, null)).avatarUrl).toBeNull();
  });
  it("Matchups keeps the H2H in memory and reads only what changed, with the same result as a full read", async () => {
    const t0 = Date.parse("2026-12-15T10:00:00Z");
    const at = (min: number) => new Date(t0 + min * 60_000);
    const player = (id: number) => ({ id, name: `P${id}` });
    const ev = (id: number, home: number, away: number, min: number, sets: [number, number] | null, status = 3) => ({
      id,
      leagueId: 29128,
      league: "TT CUP" as const,
      time: at(min),
      status,
      home: player(home),
      away: player(away),
      homeSets: sets?.[0] ?? null,
      awaySets: sets?.[1] ?? null,
      homePoints: sets ? [11, 11, 11].slice(0, sets[0] + sets[1]) : [],
      awayPoints: sets ? [5, 6, 7].slice(0, sets[0] + sets[1]) : [],
    });
    await storeEvents(
      prisma,
      [
        ev(1, 1, 2, -300, [3, 0]),
        ev(2, 2, 1, -200, [1, 3]),
        ev(3, 1, 2, -100, [3, 2]),
        ev(4, 3, 4, -250, [3, 1]),
        ev(5, 4, 3, -150, [0, 3]),
        ev(6, 5, 6, -120, [3, 0]),
        ev(8, 1, 2, 30, null, 0),
        ev(9, 3, 4, 40, null, 0),
      ],
      at(-60),
    );
    const ids = (m: Map<string, { id: number }[]>) => Object.fromEntries([...m].map(([k, v]) => [k, v.map((e) => e.id)]));
    const listed: Pair[] = [
      [1, 2],
      [3, 4],
    ];
    const history = newPairHistory();
    const first = await historyMeetings(prisma, history, listed, at(0), t0);
    expect(ids(first)).toEqual({ "1:2": [3, 2, 1], "3:4": [5, 4] });
    expect(ids(first)).toEqual(ids(await meetings(prisma, listed, at(0))));

    // Ten minutes on: a new result, a cancelled one, a corrected score; and a result the sync stamped
    // before the last read but saved after it (a sync run takes a while).
    await storeEvents(prisma, [ev(10, 2, 1, 5, [3, 1]), ev(2, 2, 1, -200, null, 5), ev(4, 3, 4, -250, [1, 3])], at(10));
    await storeEvents(prisma, [ev(11, 3, 4, -2, [3, 0])], at(-1));
    // A row changed without being saved again isn't read again: only what changed is.
    await prisma.$executeRaw`DELETE FROM "TtEvent" WHERE "id" = 5`;
    const listed2: Pair[] = [...listed, [5, 6]];
    const second = await historyMeetings(prisma, history, listed2, at(20), t0 + 20 * 60_000);
    expect(ids(second)).toEqual({ "1:2": [10, 3, 1], "3:4": [11, 5, 4], "5:6": [6] });
    expect(second.get("3:4")!.find((e) => e.id === 4)).toMatchObject({ homeSets: 1, awaySets: 3 });
    await storeEvents(prisma, [ev(5, 4, 3, -150, [0, 3])], at(-60));
    expect(ids(second)).toEqual(ids(await meetings(prisma, listed2, at(20))));

    // A pair that's no longer listed is dropped.
    await historyMeetings(prisma, history, [[5, 6]], at(25), t0 + 25 * 60_000);
    expect([...history.pairs.keys()]).toEqual(["5:6"]);

    // The Matchups list is the same either way.
    const fresh = newPairHistory();
    expect(await listUpcoming(prisma, at(20), undefined, fresh)).toEqual(await listUpcoming(prisma, at(20)));
    expect(await listUpcoming(prisma, at(21), undefined, fresh)).toEqual(await listUpcoming(prisma, at(21)));
  });

  it("after the app was off for days, the results it missed are read before the history", async () => {
    // Off from 3 Dec 08:00 until 10 Dec 12:00: today and yesterday come from the results refresh,
    // 3-8 Dec (3 Dec after 08:00 wasn't read) from the catch-up. The two-year history is complete.
    const now = new Date("2026-12-10T12:00:00Z");
    const day = (d: string) => Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T09:00:00Z`) / 1000;
    const read: string[] = [];
    let used = 0;
    const api: BetsApi = {
      async events(kind, { day: d }) {
        used++;
        if (kind === "upcoming") return { results: [], total: 0 };
        read.push(d!);
        const id = 7000 + Number(d!.slice(6));
        return {
          results: [{ id: String(id), sport_id: "92", time: String(day(d!)), time_status: "3", league: { id: "29128", name: "TT Cup" }, home: { id: "1", name: "A" }, away: { id: "2", name: "B" }, ss: "3-0", scores: { "1": { home: "11", away: "5" }, "2": { home: "11", away: "6" }, "3": { home: "11", away: "7" } } }],
          total: 1,
        };
      },
      async view() {
        used++;
        return [];
      },
      async odds() {
        used++;
        return { homeOdds: null, awayOdds: null, totalLine: null, overOdds: null, underOdds: null };
      },
      remaining: () => 3000,
      used: () => used,
    };
    await prisma.ttSync.createMany({
      data: [
        { key: "leagues", value: JSON.stringify([{ id: 29128, league: "TT CUP" }]) },
        { key: "leaguesAt", value: now.toISOString() },
        { key: "upcomingAt", value: now.toISOString() },
        { key: "resultsAt", value: "2026-12-03T08:00:00.000Z" },
        { key: "backfill", value: JSON.stringify({ day: "20241201", next: {}, totals: {}, done: true }) },
      ],
    });
    // A small run (3 requests are kept for set scores): the results refresh, then part of the catch-up;
    // the page says how much is left.
    await syncTableTennis(prisma, { api, now, maxRequests: 8, budgetMs: 60_000, pace: ONLINE_PACE });
    expect(read).toEqual(["20261210", "20261209", "20261208", "20261207", "20261206"]);
    expect((await syncStatus(prisma, now)).catchUpDays).toBe(3);
    // The next minute it finishes, newest first, down to the day of the last results read; nothing older.
    read.length = 0;
    await syncTableTennis(prisma, { api, now: new Date(now.getTime() + 60_000), maxRequests: 50, budgetMs: 60_000, pace: ONLINE_PACE });
    expect(read).toEqual(["20261205", "20261204", "20261203"]);
    expect((await syncStatus(prisma, now)).catchUpDays).toBe(0);
    const days = (await prisma.ttEvent.findMany({ orderBy: { id: "asc" }, select: { id: true } })).map((e) => e.id - 7000);
    expect(days).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    // Done: nothing more is read, and a results refresh a day after the last one queues nothing.
    read.length = 0;
    await syncTableTennis(prisma, { api, now: new Date(now.getTime() + 120_000), maxRequests: 50, budgetMs: 60_000, pace: ONLINE_PACE });
    expect(read).toEqual([]);
    await syncTableTennis(prisma, { api, now: new Date(now.getTime() + 86_400_000), maxRequests: 50, budgetMs: 60_000, pace: ONLINE_PACE });
    expect(read).toEqual(["20261211", "20261210"]);
    expect((await syncStatus(prisma, now)).catchUpDays).toBe(0);
  });
  // Needs a second migrated database: TEST_COPY_DATABASE_URL.
  it.skipIf(!process.env.TEST_COPY_DATABASE_URL)("db:copy copies every table exactly, in one go, and only replaces data when asked", async () => {
    const png = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    await setAvatar(prisma, userId, { data: png, mime: "image/png" }, new Date("2030-01-01T00:00:00Z"));
    const res = await createMatchWithAlarm(prisma, userId, input({ playType: "BOT", stakeUnits: 1.5, pointsLine: 74.5, lineLimit: 77.5 }), new Date("2030-09-21T12:00:00Z"));
    expect(res.status).toBe("created");
    // More screenshots than one page of them (5), with every byte value.
    for (let i = 0; i < 12; i++) {
      const shot = await prisma.screenshot.create({
        data: { userId, filename: `s${i}.png`, mimeType: "image/png", sizeBytes: 256, sha256: `h${i}`, data: png, capturedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, i, 123)), status: "EXTRACTED" },
      });
      await prisma.extraction.create({
        data: { screenshotId: shot.id, model: "m", durationMs: i, rawResponse: { text: 'quote " back \\ slash \u00e9 ✓', list: [1, 2.5, null, { a: [] }] }, result: [i], warnings: ["w1", "w,2"] },
      });
    }
    // More matches than one page (2000), with set points.
    const events = Array.from({ length: 2101 }, (_, i) => ({
      id: 100_000 + i, leagueId: 29128, league: "TT CUP" as const, time: new Date(Date.UTC(2026, 0, 1) + i * 60_000), status: 3,
      home: { id: 1 + (i % 9), name: `P${1 + (i % 9)}` }, away: { id: 20 + (i % 4), name: `Q${20 + (i % 4)}` },
      homeSets: 3, awaySets: i % 3, homePoints: [11, 11, 11, 9].slice(0, 3 + (i % 3)), awayPoints: [5, 9, 13, 11].slice(0, 3 + (i % 3)),
    }));
    await storeEvents(prisma, events, new Date("2026-12-01T00:00:00Z"));
    await prisma.ttSync.create({ data: { key: "backfill", value: JSON.stringify({ day: "20241201", done: true }) } });

    const source = new Client({ connectionString: url! });
    const target = new Client({ connectionString: process.env.TEST_COPY_DATABASE_URL! });
    await source.connect();
    await target.connect();
    try {
      const snapshot = async (c: Client) => {
        const { rows } = await c.query<{ name: string }>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY 1`);
        const out: Record<string, string[]> = {};
        for (const { name } of rows) out[name] = (await c.query<{ r: string }>(`SELECT row_to_json(t)::text AS r FROM "${name}" t ORDER BY 1`)).rows.map((x) => x.r).sort();
        return out;
      };
      const report = await copyDatabase(source, target, { replace: true });
      expect(report.tables.find((t) => t.name === "TtEvent")?.rows).toBe(2101);
      expect(report.tables.find((t) => t.name === "Screenshot")?.rows).toBe(12);
      // Parents before the tables that refer to them.
      const order = report.tables.map((t) => t.name);
      expect(order.indexOf("User")).toBeLessThan(order.indexOf("Screenshot"));
      expect(order.indexOf("Screenshot")).toBeLessThan(order.indexOf("Extraction"));
      expect(order.indexOf("Match")).toBeLessThan(order.indexOf("Alarm"));
      const copied = await snapshot(target);
      expect(copied).toEqual(await snapshot(source));
      expect(copied.User[0]).toContain('"avatar":"\\\\x000102');

      // A target with data is refused unless asked to replace it, and a failed copy changes nothing.
      await expect(copyDatabase(source, target)).rejects.toThrow(/already has data/);
      await prisma.ttSync.create({ data: { key: "extra", value: "x" } });
      await target.query(`ALTER TABLE "TtSync" ADD CONSTRAINT copy_test_check CHECK ("key" <> 'extra')`);
      try {
        await expect(copyDatabase(source, target, { replace: true })).rejects.toThrow(/copy_test_check/);
      } finally {
        await target.query(`ALTER TABLE "TtSync" DROP CONSTRAINT copy_test_check`);
      }
      expect(await snapshot(target)).toEqual(copied);
      await copyDatabase(source, target, { replace: true });
      expect(await snapshot(target)).toEqual(await snapshot(source));
    } finally {
      await source.end();
      await target.end();
    }
  });
  it("on your own computer, upcoming matches and today's results every 2 minutes; slower when BetsAPI has few requests left", async () => {
    const now = new Date("2026-12-15T10:00:00Z");
    const at = (min: number) => new Date(now.getTime() + min * 60_000);
    const sec = (min: number) => String(Math.floor(at(min).getTime() / 1000));
    const lg = { id: "29128", name: "TT Cup" };
    const p = (id: number) => ({ id: String(id), name: `P${id}` });
    // Two finished matches listed without set points (read once from the event view), one upcoming.
    const ended = [
      { id: "801", sport_id: "92", time: sec(-50), time_status: "3", league: lg, home: p(1), away: p(2), ss: "3-1" },
      { id: "802", sport_id: "92", time: sec(-30), time_status: "3", league: lg, home: p(3), away: p(4), ss: "3-0" },
    ];
    const scores: Record<string, unknown> = {
      "801": { "1": { home: "11", away: "5" }, "2": { home: "9", away: "11" }, "3": { home: "11", away: "7" }, "4": { home: "11", away: "8" } },
      "802": { "1": { home: "11", away: "5" }, "2": { home: "11", away: "6" }, "3": { home: "11", away: "7" } },
    };
    const calls: string[] = [];
    let left = 3000;
    let used = 0;
    const api: BetsApi = {
      async events(kind, { day }) {
        used++;
        calls.push(`${kind}:${day ?? ""}`);
        if (kind === "upcoming") return { results: [{ id: "900", sport_id: "92", time: sec(30), time_status: "0", league: lg, home: p(1), away: p(2) }], total: 1 };
        return day === "20261215" ? { results: ended, total: ended.length } : { results: [], total: 0 };
      },
      async view(ids) {
        used++;
        calls.push(`view:${ids.join(",")}`);
        return ended.filter((e) => ids.includes(Number(e.id))).map((e) => ({ ...e, scores: scores[e.id] }));
      },
      async odds() {
        used++;
        return { homeOdds: null, awayOdds: null, totalLine: null, overOdds: null, underOdds: null };
      },
      remaining: () => left,
      used: () => used,
    };
    await prisma.ttSync.createMany({
      data: [
        { key: "leagues", value: JSON.stringify([{ id: 29128, league: "TT CUP" }]) },
        { key: "leaguesAt", value: now.toISOString() },
        { key: "resultsAt", value: at(-5).toISOString() },
        { key: "backfill", value: JSON.stringify({ day: "20241201", next: {}, totals: {}, done: true }) },
      ],
    });
    const run = async (min: number) => {
      calls.length = 0;
      await syncTableTennis(prisma, { api, now: at(min), maxRequests: 50, budgetMs: 60_000, pace: LOCAL_PACE });
      return [...calls];
    };

    // Upcoming and today's results (the full results refresh isn't due); set points read once.
    expect(await run(0)).toEqual(["upcoming:", "ended:20261215", "view:801,802"]);
    expect(await prisma.ttEvent.findUniqueOrThrow({ where: { id: 801 } })).toMatchObject({ homePoints: [11, 9, 11, 11], awayPoints: [5, 11, 7, 8] });
    // Two minutes on: both again, but set points stored already aren't asked for again (nor lost).
    expect(await run(2)).toEqual(["upcoming:", "ended:20261215"]);
    expect(await prisma.ttEvent.findUniqueOrThrow({ where: { id: 801 } })).toMatchObject({ homePoints: [11, 9, 11, 11], awayPoints: [5, 11, 7, 8] });
    // A minute later nothing is due.
    expect(await run(3)).toEqual([]);
    expect(await syncStatus(prisma, at(3))).toMatchObject({ requestsLeft: 3000, pace: "local", reloadSeconds: 60 });

    // BetsAPI says few requests are left: from the next run, the online pace (5 and 30 minutes) until that changes.
    left = 1000;
    expect(await run(4)).toEqual(["upcoming:", "ended:20261215"]);
    expect(await syncStatus(prisma, at(4))).toMatchObject({ requestsLeft: 1000, pace: "saving", reloadSeconds: 300 });
    expect(await run(6)).toEqual([]);
    expect(await run(8)).toEqual([]);
    expect(await run(9)).toEqual(["upcoming:"]);
    // An old reading isn't used: past 15 minutes the local pace is back.
    expect(await syncStatus(prisma, at(25))).toMatchObject({ requestsLeft: null, pace: "local" });

    // In the first hour of a UTC day, yesterday's last results are read with today's.
    left = 3000;
    calls.length = 0;
    await prisma.ttSync.update({ where: { key: "resultsAt" }, data: { value: "2026-12-16T00:00:00.000Z" } });
    await syncTableTennis(prisma, { api, now: new Date("2026-12-16T00:10:00Z"), maxRequests: 50, budgetMs: 60_000, pace: LOCAL_PACE });
    expect(calls.filter((c) => c.startsWith("ended:"))).toEqual(["ended:20261216", "ended:20261215"]);
  });
});
