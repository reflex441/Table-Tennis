# TT Alarms — screenshot-to-alarm reminders for table tennis matches

Upload screenshots of upcoming table tennis matches, selections and statistics. Google Gemini reads them, you review and correct the extracted data next to the original image, and the app schedules server-side reminders that arrive as browser push and in-app notifications before each match starts.

| Review (screenshot beside extracted data) | Dashboard + in-app notification | Mobile |
| --- | --- | --- |
| ![Review](docs/screenshots/review.png) | ![Dashboard](docs/screenshots/dashboard-notification.png) | ![Mobile](docs/screenshots/mobile-dashboard.png) |

*(Screenshots come from the automated end-to-end run, which uses a mocked Gemini API and generated sample screenshots.)*

## Features

- **Upload**: drag and drop, multi-select or paste from the clipboard. Image previews, per-file upload progress and duplicate-upload detection (by SHA-256 hash).
- **Gemini extraction**: structured JSON output (`responseJsonSchema`) for player 1/2, competition, start time text, OVER/UNDER, points line, O/U record, O/U %, EDGE % and the status-bar clock. Every value is re-validated on the server. Invalid values become `null` with a warning and are never "repaired" by guessing.
- **Review**: each screenshot is shown beside its extracted matches. Every field can be edited. One screenshot can produce several alarms. Matches can be added manually.
- **Combining screenshots**: if two screenshots appear to show the same match (same players in either order), the app suggests combining them. Nothing is merged until you click **Combine**. Conflicting values are shown so you can pick one.
- **Time recognition**: `Today at 6:00 PM`, `Tomorrow at 10:30 AM`, `21/09/2026 at 15:00`, `Starts in 45 minutes`, `18:00 CET`, `UTC+2` offsets, weekday names, ISO and month-name dates. Anything uncertain is flagged for confirmation (see [Time handling](#time-handling)).
- **Alarms**: preset reminders of 1, 3, 5, 10, 15 or 30 minutes, or a custom value (0–1440 min). There is a default reminder plus a per-match override. You can edit, cancel, reactivate, mark done and delete alarms. Duplicates are refused.
- **Dashboard**: a compact dark layout with live countdowns, colour-coded OVER/UNDER, O/U and EDGE progress bars, and Upcoming / Triggered / Completed / Cancelled sections. It is responsive on desktop and mobile.
- **Notifications**: Web Push through a service worker (works when the app is closed), plus an in-app notification centre with pop-ups and an optional chime. Clicking a notification opens that match.
- **Reliable scheduling**: alarms are stored in PostgreSQL and dispatched by a server-side loop that claims work atomically. Retries, crash recovery and de-duplication are covered in [Scheduling](#scheduling-architecture).
- **Settings**: default reminder, timezone, date order, push/in-app/sound/statistics preferences, device subscriptions, test notification and server status.
- **Optional password protection** for internet-facing deployments.
- **Bot vs personal plays + profit tracking**: rows with an OVER/UNDER pick badge are bot plays, the rest are personal plays. Bets are tracked in units, and the **Profit** page compares the two (see [Profit tracking](#profit-tracking)).

## Tech stack

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · PostgreSQL · Prisma 7 (with `@prisma/adapter-pg`) · `@google/genai` (Gemini 3.5 Flash-Lite, with Gemini 3.8 Flash as automatic backup) · `web-push` (VAPID) · Zod 4 · Luxon · Vitest.

## NBA (separate from table tennis)

The **NBA** page tracks tipsters' NBA picks - no alarms, just profit:

- **Tutorial:** the first time you open the NBA page (after the main tutorial), a short walkthrough explains scanning picks, tipsters and bookmaker codes, the game date and details, automatic results and the stats. Replay it with **How it works** on the NBA page or **Settings → NBA → Show the NBA tutorial**.

- **Scan picks:** screenshot a tipster's message (e.g. Discord). Gemini reads every bet in it: the pick, units ("1.5u"), odds, bookmaker and when it was posted. American odds are turned into decimal (+138 = 2.38). Stat shorthand is written out: **P** = PTS, **R** = REB, **A** = AST ("Scottie Barnes o24.5 P" is saved as "o24.5 PTS", "P+R+A" as PRA) - also for picks added or edited by hand, and picks already saved are tidied by the hourly housekeeping. **Whose pick** comes from the sender: names listed in **Settings → NBA** are mapped (Winible → ADP); anyone else is tracked under the name they post with (Tyvan). **Bookmaker codes** are mapped the same way (FD → Sportsbet, "All on Sportsbet" applies to every bet; with several odds listed, the first bookmaker counts). The bookmaker is picked from a list - **Bet365, Ladbrokes, Tab, Sportsbet, Pointsbet** - and always saved with that one spelling ("PointsBet", "points bet" and "PB" are all Pointsbet), so each bookmaker has one row in the stats. Discord timestamps ("Yesterday at 6:52 PM", "6/13/2026 5:00 AM") are read in your timezone. Check the rows, then add them; the same pick from the same tipster at the same time isn't added twice.
- **Add bet** types one in by hand; every bet can be edited or deleted.
- **Settling:** Won / Lost / Void on each pending bet (and back to pending). Profit is in units with your unit size, like table tennis.
- **Unit size per tipster:** if you stake some tipsters differently (e.g. ADP $200 a unit, Tyvan and A1 $300), set it in **Settings → NBA → Unit size per tipster**. Their bets' money amounts (each bet, the tipster table, the NBA and combined totals, the charts and calendar, the Tailing page's NBA tab) use it; tipsters not listed use your unit size. It applies from when you set it (their earlier bets keep what they paid), or to all their bets with **Also for their earlier bets**; changing it later keeps the old amount for their earlier bets, like your own unit size. Units, ROI and win rate don't change.
- **Stats:** NBA, table tennis and **combined** totals at the top; each **tipster's** bets, record, win rate, ROI and profit (click one to see only their picks); running profit (NBA or combined), Daily P/L calendar and a by-bookmaker table.
- **Automatic results (ESPN):** player props, moneylines, spreads and totals are settled by themselves once the game is final, from ESPN's free public scores and box scores (no key or account). On its own (from the same cron call as the alarms, every 10 minutes per server) it first looks up when the bet's game tips off, then leaves it until about an hour after the game should be over (tip-off + 3½ hours), then checks every 20 minutes until it's final; **Check results** looks right away. It finds the game by team (or, for a player prop with no team, through that day's box scores), waits for "Final", then settles: props from the player's stat against the line (didn't play = void, exactly on the line = push/void), moneylines from the winner, spreads from the margin plus the spread, totals from both scores. The bet shows **auto** and what was found ("De'Aaron Fox: 3 threes (line 1.5)"); settling it yourself always wins. Futures, parlays and anything unclear (no line, team not found after 2 days, postponed games) are left for you, with a note saying why. ESPN's data is unofficial: if it changes or doesn't answer, bets just stay pending ("Couldn't reach ESPN - will try again"). The details each bet needs (player / stat / line / side, or the team and spread) are read from the screenshot and can be edited. `NBA_STATS_BASE_URL` (optional) points the checks at another ESPN-compatible address.
- **Game date:** read from a slip when it shows the game ("SAT 8:40PM ET"); typed in, it's the day the game is played where you are (a 7 PM ET game is the next morning in Sydney; the time of day doesn't matter, and the US date works too). A scanned pick with no game shown is set to **tomorrow** (picks sent today are for tonight's US games, which are tomorrow in Sydney); change it in the review if the game is another day. NBA dates are just the day (no time). **Check results** also looks at bets up to a year old, so you can test it on a past game, and its message lists why each unsettled bet wasn't settled (the same note shows under the bet). ESPN is asked like a browser, with a second ESPN address as a backup, and a day with no games is asked again for preseason games.
- NBA bets never appear on the table tennis Profit page, the leaderboard or Tailing.

## H2H (table tennis stats from BetsAPI)

The **Matchups** page (`/h2h`) lists the upcoming TT Cup, TT Elite and Czech Liga Pro matches (the next 24 hours, with "Tomorrow" under the time when it is; up to 1,000; games that have started stay for 10 minutes, faded with a red **LIVE** tag, and games starting within the hour say "in 12m", so you can see where the upcoming ones begin) with each pair of players' head-to-head: number of meetings, the last meeting's points and date, sweep %, first set over 18.5 %, sets past 11 (per match · % of sets), the O/U record and % at **74.5**, the average total points (**Avg**), split % (1-1 after two sets), 5-set % and an **EDGE** bar: how strongly the H2H leans one way at 74.5, 0-100 (needs 5+ meetings with scores; no odds needed). The side is the one more meetings went (a tie is Under). Each signal's rate toward that side scores (rate − 50%) × 2, 0 when it points the other way, and EDGE is their weighted average × 100: the overall O/U rate (×2.5), the sample size (meetings ÷ 80, at most 1; ×1.5), the last 20 (×1.5), 10 (×1) and 5 (×0.75) meetings, fewer sweeps (×0.5), splits (×0.5), first set over 18.5 (×0.5) and 5-setters in the last 20 (×0.25), each pointing Over when high (sweeps: Under), and each of those four only with 5+ meetings of data. The bar is green at 70+, gold at 50-69 and grey below; hover it for the signals, and the sheet shows them under **EDGE** (at the line on screen, for the period picked). More than half the weight is the O/U rate and sample size, so a pair with few meetings can't score high. Added alarms keep the EDGE when it's on the side of their pick. BetsAPI's own total points line isn't shown: it's usually another bookmaker's and doesn't match Ladbrokes or Sportsbet. Colours (matching the reference screenshots): the O/U record is green at 60%+, red under 40% and grey between; the H2H count is always tan and first sets over 18.5 tan at 50%+; splits are yellow at 33%+ and sets past 11 when 20%+ of sets are; 5-setters yellow at 35%+ and green at 50%+; sweeps yellow at 45%+ and green at 60%+; everything else is plain (the thresholds are in `src/lib/tt/stat-tones.ts`). Odds are shown American style (+130 / -189). **Any H2H / 10+ games / 20+ games** at the top shows only the matches whose players have met at least that often, and **Table / Cards** next to it switches to compact cards (players and odds, start, league, H2H / O/U / sweep / last points and the EDGE bar); the choice is remembered on that device. Click a match for its sheet: it slides in from the right (from the bottom on a phone, where you can drag it down to close), the arrows or ← / → slide to the previous / next match, and Esc closes it. The list is worked out at most once per refresh per server and shared by every account, and an open Matchups page reloads it that often: every minute on your own computer, every 5 minutes online (Vercel's server time). To save database egress, each server keeps the pairs' meetings in memory: it reads a pair's whole history once, then only the matches saved since its last read.
- **Period:** All time / this year (2026) / Last 6 months, with how many meetings each has; every number in the sheet (head-to-head, key stats, windows, spread, correct scores, moneyline, history, Add alarm) is worked out again from just those meetings.

- **Head-to-head:** wins each, win rate, total meetings, last played and its points.
- **Key stats:** a **line slider** (74.5 to start, anywhere from 58.5 to 90.5 (16 either side), with − / + and a button back to 74.5) - O/U %, first set over 18.5, sweep and split rate all follow it.
- **Rolling windows:** O/U at the line, average points, sweep, split and first set over 18.5 over the last 5 / 10 / 20 / 50 meetings; a % under 30 is red and 70 or more green.
- **Spread adjuster:** pick a player and a points handicap (-15.5 to +15.5): how often they covered (points won minus points lost over the match, plus the spread), pushes, the average margin and how the margins were spread out.
- **Correct score predictor:** how often each player won 3-0, 3-1 and 3-2; the most common result is highlighted.
- **Moneyline analysis:** one win probability from the bookmaker's odds (margin removed, counts double), all meetings and the last 10 (small samples pulled towards 50%), plus the last 5 results.
- **Match history:** every meeting with its date, points, OVER / UNDER at the line and each set's score (20 at a time).
- **Add alarm** puts the match on your dashboard (as a bot play when it is one at the line set, see below; otherwise as a personal play): the players ("Surname F."), start, league, your default reminder, the O/U record and % at the line on screen and the pick it points to (OVER above 50%, UNDER below). BetsAPI's odds are only used if the line happens to be the one they're for; otherwise your average odds (if you use them), so the alarm never carries odds for another line.

**Add all bot plays to alarms** (on Matchups, above the list) adds every bot play that hasn't started, in the league chosen at the top, to your alarms in one go, each the way a sheet's Add alarm saves it (a bot play, or a personal play for a sweep, with the bot's units and line, the O/U record at 74.5, the line limit, your default reminder; the book's odds when its line is 74.5, else your average odds when ticked). A game with an O/U play and a sweep play gets the O/U alarm, with the sweep in its notes. It lists them for you to confirm first, and games already on your dashboard are skipped, so it's safe to press again later for the new ones.

**A game missing?** BetsAPI doesn't list every match your bookmaker has. **Look it up** (on Matchups): type the two players (suggestions come from the stored matches: the whole surname first, "Surname F." works too), the bookmaker's start time and the league (Auto: the first player's latest), and it opens like any listed game: the H2H from both players' stored meetings, the bot play check with its line limit, and Add alarm.

**Bot plays** are highlighted on Matchups (a gold **BOT 1U O74.5 · up to 77.5** pill and outline, a violet **BOT 1U SWEEP · player** pill; **Bot plays** at the top shows only those). The rule is in `src/lib/tt/bot.ts`, every number in `BOT_RULE` / `SWEEP_RULE`, and each was picked on 899 settled bets (2 Oct - 1 Dec 2026), scored with the H2H as it was when each was played and checked in both halves of the period:
- **A score for the over at 74.5:** the O/U % from several windows, weighted past year ×30, every meeting stored ×28, last 50 ×15, last 20 ×10, last 10 ×7, last 5 ×5, last 6 months ×5; sweep, split and first set over 18.5 (past year) add or take 3 each (a low sweep rate, 15% or less, a high split rate, 55%+, and a high O18.5, 58%+, are good for an over; 30%+ / 45% or less / 48% or less count against it); 20-24 meetings take 4 points off, 25-39 take 2, 60-99 add 2, 100+ add 4.
- **An over scoring 74+ with 20+ meetings (15+ in the past year) is a bot play, 1U.** The bot's overs scoring 74+ won 66% of 179, +19.5% a unit (+21% before 9 November, +18% after), more than any other threshold (70+: +15.9%, 78+: +14.2%). Without the sweep / split / O18.5 points it fell to +13%, without the meeting points to +14%; higher scores didn't win more, so it's a flat 1U.
- **Up to a line:** the highest line still scoring 74+. Bookmakers move lines, so past it, it's no longer a bot play (bets placed past the limit won 38%). In a game's sheet, set the **Bookmaker's line** to the one shown: it says **Bet 1U O76.5** or **Past 76.5: skip**, with every window's %, the supporting stats and the score at that line. **Add alarm** on a bot play always adds a **bot play**: at the line set while it holds there, else at 74.5 with its limit. The card, the alarm screen and the notification say how far it holds ("bot play up to 76.5").
- **Unders aren't bot plays:** scored the same way round, they made money before 9 November and lost after it at every threshold (-7% to -22%). `BOT_RULE.unders` turns them back on (1U at most, half when the clear underdog has already beaten the favourite 2+ times today).
- **Sweep bot plays:** one player won 3-0 in 40%+ of 20+ meetings and in 40%+ of the last 10. Your sweep bets where that held won 49%, +75% a unit (47 bets, both halves), against 30% (+15%) for the rest, so 1U. Added from the game sheet as a personal sweep (like every sweep), with "Sweep bot play: player 3-0" in its notes.
- **Hot streak sweep plays:** a player sweeping lately, whatever his record over every meeting: 3-0 in 50%+ of the last 10 meetings and 40%+ of the last 5 (so the streak is still going), with 10+ meetings. Also 1U, but shown as **1U SWEEP (streak)** and saved with "Sweep bot play (streak): player 3-0" in its notes, as it isn't backed by past results like the rule above (which comes first when both hold): you can see how they do on their own. The sheet says how close the best record and the hottest streak are when neither holds. The thresholds are `SWEEP_RULE` and `SWEEP_STREAK_RULE` in `src/lib/tt/bot.ts`.
- Each player's won-lost against anyone in the 6 hours before the match shows next to his name, for information.

**O/U stats for matches added by hand:** a match saved without an O/U record (added by hand, a past bet, a scanned slip, a screenshot without them) gets it from the two players' H2H in the BetsAPI matches, as it was when the match was played: the record and % at the pick's line for an over / under, at 74.5 for anything else. The players are found by name (surname and initial, either way round, accents ignored) in the BetsAPI match closest to the start time, else by name alone when each name fits one player. A match that already has none can get them with **Fill from H2H** on its page. Stats read from a screenshot are never replaced.

**Reflex Pong plays (removed):** plays added from Matchups used to get a Reflex Pong label and a section of their own. That category is gone: plays from Matchups are bot plays (a sweep is a personal play, like every sweep) and count under Bot or Personal everywhere (Profit, leaderboard, Tailing). Plays that still have the old label are listed in **Settings → Sort your Reflex Pong plays**, pick by pick (a split bet's picks one by one) with a suggestion (Over / Under as Bot, anything else as Personal): choose Bot or Personal for each and press **Sort**. Until then they count as the type they were saved as. A sweep or other non Over / Under pick can only be Personal.

**Setting it up:** add your BetsAPI token as `BETSAPI_TOKEN` (Vercel → Settings → Environment Variables, then redeploy). The app keeps its own copy of the matches, so opening a match costs **no** API requests: from the alarm checker it reads the upcoming matches and today's results every 2 minutes on your own computer (every 5 and 30 minutes online, where server time is limited), today's and yesterday's results in full every 30 minutes (odds aren't read: they aren't needed), and the history backwards a day at a time until **two years** are stored, reading several pages at once (about 4 hours at first; the page shows how far it has got). At most 90 requests a minute; the history waits when fewer than 400 of the hour's 3600 are left, and the 2-minute pace goes back to 5 and 30 minutes while fewer than 1,500 are left (BetsAPI says how many with each answer; Matchups shows it), so the live parts (a few hundred an hour, under ~1,000 at the 2-minute pace) always have enough. Set points BetsAPI's lists leave out are read once from the match itself, not again on every refresh. `TT_SYNC_PACE=online` or `local` overrides the pace. Each request gets 20 seconds; if one doesn't answer, the pages that did arrive are kept, progress is saved after every batch and only the missing page is read again the next minute. Matches older than two years are deleted hourly (two years is about 100-150 MB). The results refresh only reads today and yesterday, so when the app was off (or its sync failing) for longer, it queues the days in between and reads them first, newest first, before the history; Matchups shows how many days are left. The league ids are looked up again every hour, from up to 2,000 of table tennis's soonest upcoming matches (at most 40 requests, ~12 s), so a new one BetsAPI adds is followed the same hour; **Leagues** under the sync line on Matchups shows the ones followed and every table tennis league BetsAPI listed at the last check. `BETSAPI_LEAGUE_IDS` can fix the league ids if finding them by name ever goes wrong.

## Accounts and leaderboard

**Access code (optional):** set `ACCESS_CODE` (e.g. on Vercel → Environment Variables) and every visitor must enter it before they see anything, including the login page. Each device asks once (it's remembered for a year); changing the code makes everyone enter the new one. Codes ignore upper/lower case. The alarm checker (`/api/cron/dispatch`) keeps working without it.

**First-run tutorial:** after signing up, a short tutorial asks where your picks come from. **Upload** reads screenshots of your picks (plus a free Gemini key); without pick screenshots you can get the picks from **Tailing**. It then asks which bookmaker you use and fills in **League links** for you: **Ladbrokes** (recommended: you rarely get limited, and it has Czech Liga Pro) or **Sportsbet** (you get limited extremely fast; TT Cup and TT Elite only). Next you choose when the alarm goes off. Ladbrokes publishes Over/Under points lines 5 minutes before a match and Sportsbet 30 minutes before, so picking a bookmaker pre-selects that time. After that it covers notifications, unit size (1u should be 1-2% of your bankroll) and how alarms and profit tracking work. It also shows what to do when the alarm goes off: click the players' names to open the league on your bookmaker, then bet in the **Total** market (Over/Under). It can't be skipped the first time and shows once per account; replay it (and close it any time) from **Settings → Account → Show the tutorial again**.

- **You need an account to use the app.** Sign up with an **invite key**, a display name, email and password. The very first account (the owner) needs no key; after that every new account needs one, and each key works **once**. The owner makes keys in **Settings → Invite keys** (generate, copy, cancel unused ones, and see who used which). **Settings → Accounts** (owner only) lists every registered account, newest first: name, email, when they joined and their **last visit** (when they last used the site while signed in - saved at most every 10 minutes, "online now" within 15; hover it for the exact time and their last sign-in), and how many table tennis and NBA bets they have, with the NBA tailing switch. A key is used up in the same step that creates the account, so it can't be used twice (and isn't lost if the sign-up fails). Passwords can be changed in **Settings → Account**.
- **Forgotten password (or an account with none):** the owner clicks **Reset key** next to that account in **Settings → Accounts** and sends the link it makes. It opens **/reset** (also linked from the sign-in page as "Use a reset key"), works **once within 7 days**, sets the new password, keeps everything in the account and signs it out on every other device. A newer key for the same account replaces an older one. Signing up again with an email that already has an account is always refused, so an invite key can't be used to take over someone else's account.
- **Signing out** ends that browser's session on the server (a copied cookie stops working too). **Settings → Account → Sign out other devices** ends every other sign-in of your account; changing your password does the same. Sign-ins from before sessions were stored keep working until they expire (30 days) or until one of those is used.
- **Each account is separate:** its own uploads, alarms, bets, Profit page, devices, settings and **Gemini API key** (Settings → Gemini API). Alarm notifications go only to the devices of the account that created the match. Signing out also stops that browser getting your notifications.
- **Upgrading an existing install:** the first account created takes over all matches, bets and settings that existed before accounts were added.
- **Leaderboard:** ranks accounts by **most units profited** (everyone with a settled bet) and **highest ROI** (only accounts with at least **100 settled bets**; until then the page shows how many more you need). Only settled bets count. Emails listed in `LEADERBOARD_ALWAYS_SHOW` (in `.env`, comma-separated) are ranked by ROI regardless of the minimum. You can filter to Bot or Personal plays; a split bet counts each pick in its own tab (a bot UNDER + a personal SWEEP is one Bot and one Personal pick), like the Profit page. Only display names are shown, never emails. Only the owner (the account everyone tails) can see other accounts' bets: as the owner, click a name (or a name in **Settings → Accounts**, which lists every account, hidden from the leaderboard or not) to open that account's profit page (read-only: its bets, graph, calendar and stats). Everyone else sees only names and totals; their own name opens their Profit page and the tailed account's opens Tailing. Turn off **Settings → Account → Show me on the leaderboard** to hide yourself from it.

## Tailing and profile pictures

- **Profile picture:** Settings → Account → **Add profile picture**. The browser crops and shrinks it to a small square before uploading. It shows in the account menu, on the Leaderboard and on the Tailing pages. Only signed-in users can load it.
- **Tailing** (menu item between Leaderboard and Settings): every account automatically tails **one account** - the app owner's (the first account created, or the one whose email is in `TAILING_ACCOUNT_EMAIL` in `.env`). The page shows that account's **upcoming bets** and a read-only **profit page** (all the filters and charts). The owner sees a preview of what everyone else sees. **NBA tailing:** accounts the owner allows (Settings → Accounts → NBA tailing; it starts on for Lyu only) also get a **Table tennis / NBA** switch there, showing the owner's NBA record (overall and per tipster), open picks and settled picks. Open picks can be copied to your own NBA page (one at a time or all), with the same units and odds, and are settled from ESPN like your own; a pick can't be copied twice. Futures aren't included (not shown, counted or copied). The owner's notes stay private.
- **Only tail bot (or personal) plays:** the **All plays / Bot only / Personal only** switch on the Tailing page filters the upcoming picks, and **Copy bets** copies only those. It's saved to your account.
- **Copy bets:** **Copy** adds one upcoming bet to your dashboard and **Copy bets** adds all of them. Copies get your default reminder, the same units as the play (e.g. 1.5u for a "1.5U OVER" bot pick) and your average odds (if ticked, otherwise the owner's odds). Bets already on your dashboard (same players, either order, within 5 minutes) are never copied again; a rematch of the same players at a different time can be copied and show as "On your dashboard". Copied matches show a "from <name>" tag. Emails and screenshots are never shared.

## Dashboard sections

**Upcoming → Triggered → Pending → Completed.** A match moves to **Pending** only when you confirm the bet is placed (**I've placed the bet** on the alarm, or the **Bet placed** button on the card), and moves to **Completed** when you mark the bet **Won / Lost / Void**. **Record bet** just notes the stake/odds early: the match stays where it is and its alarm still rings. Finished or cancelled matches without a pending bet are in **Completed**.

Didn't record the bet? When a match with a pick (e.g. 1.5U OVER) starts with no bet recorded, the pick is filled in as its bet (the match's units and odds) and the match moves to Pending, marked **Auto-filled**. Not when you skipped or cancelled the alarm. Scanning the bet slip later replaces it with what you actually bet; marking it won/lost or editing it confirms it. Until then it doesn't count towards profit. Turn it off in **Settings → Bets you don't record**. Finished matches with **no bet registered** (none, or only an auto-filled one never confirmed) are deleted 3 days after they started (unless edited in that time), so the dashboard doesn't fill up - long enough to scan the slips first, which need the match to tell bot plays from personal ones. Bets you registered are never deleted.

Placed the bet before the reminder? Click **Bet placed** on the card: the units are filled in from the play (e.g. 1.5U), you enter the odds you actually got (required), the alarm won't go off, and the match moves to Pending. Confirming on the alarm screen also requires the odds. Each card shows the play's units next to the pick.

## Match cards: screenshot and bookmaker links

- **Click a match card** (anywhere except its buttons) to see the screenshot it came from, full size. Arrow keys move between screenshots when a match was combined from several; Esc closes it. Matches without a screenshot open their details instead (also reachable with **Edit**).
- **Click the player names** to open that league's betting page (e.g. Ladbrokes or Sportsbet table tennis) in a new tab. Set one link per league in **Settings → League links** (TT Cup, TT Elite and Czech Liga Pro are listed to start with; add any others). League names match ignoring capitals and spaces. The alarm pop-up also has an **Open … on the bookmaker** button.

## Credentials and external services you need to configure

| What | Required? | Where to get it | Env variable(s) |
| --- | --- | --- | --- |
| PostgreSQL 14+ database | **Yes** | Local install, Docker (`docker compose`), or a hosted service (Neon, Supabase, Railway, RDS…) | `DATABASE_URL` |
| Google Gemini API key | **Yes**, for scanning (one per user) | <https://aistudio.google.com/apikey> (free tier available) | None: each user enters their own key in **Settings → Gemini API** (with the model and backup model) |
| VAPID key pair for Web Push | **Yes**, for background push | Run `npm run vapid` locally. No account is needed. | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| Cron secret | Only for `SCHEDULER_MODE=external` | `openssl rand -hex 32` | `CRON_SECRET` |
| Session secret | Optional (one is generated and stored in the database if unset) | `openssl rand -hex 32` | `SESSION_SECRET` |
| External cron service | Only on serverless hosts (Vercel etc.) | cron-job.org, Upstash QStash, Vercel Cron (Pro) | — |

All secrets stay on the server. The browser only receives the VAPID **public** key, from `/api/push/config` at runtime. `.env` is git-ignored, and `.env.example` documents every variable.

## Local setup

Prerequisites: Node.js 20.19+ (22 recommended) and PostgreSQL.

```bash
# 1. Install dependencies (also generates the Prisma client)
npm install

# 2. Configure environment
cp .env.example .env
#    - set DATABASE_URL
#    - npm run vapid  -> paste both keys into VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY

# 3. Create the database schema
npx prisma migrate deploy        # or: npm run db:migrate:dev while developing

# 4. Run
npm run dev                      # http://localhost:3000
```

Then:

1. Open the dashboard and confirm your timezone (a banner offers your browser's timezone).
2. Click **Enable** on the notifications banner, or use Settings → *Enable notifications*. Then use **Send test notification** to check that push works.
3. Open **Upload**, drop your screenshots and click **Scan Screenshots**. Review and correct the results, confirm any flagged times, choose reminders and click **Create alarms**.

No Postgres installed? Run `docker compose up -d db` and set
`DATABASE_URL=postgresql://tt:tt@localhost:5433/table_tennis?schema=public` (the compose file publishes it on port 5433 of this computer only, so it doesn't clash with a Postgres on 5432). To run the whole app on your own computer instead of Vercel + Supabase, see [On your own computer](#on-your-own-computer-no-vercel-or-supabase).

### Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js development / production build / production server |
| `npm run worker` | Standalone alarm scheduler process |
| `npm test` | Vitest test suite (add `TEST_DATABASE_URL` to include the Postgres integration tests) |
| `npm run lint` / `npm run typecheck` | ESLint / TypeScript |
| `npm run db:migrate` | Apply migrations (`prisma migrate deploy`) |
| `npm run db:migrate:dev` | Create/apply migrations during development |
| `npm run db:studio` | Browse the database |
| `npm run db:copy -- --from <url> --to <url> [--replace]` | Copy all the data to another database, e.g. Supabase ⇄ your computer ([Moving your data](#moving-your-data-between-supabase-and-your-computer)) |
| `npm run vapid` | Generate VAPID keys |

## Scheduling architecture

Browser timers alone cannot be trusted: tabs sleep, phones lock and servers restart. Instead:

1. **Alarms live in Postgres.** Each alarm stores `fireAt = startsAt − reminderMinutes`, a `status` and `nextAttemptAt`. Nothing is held only in memory, so alarms survive restarts and deploys.
2. **A dispatcher claims due alarms atomically.** It uses `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING id`, so several dispatchers (web server, worker, cron) can run at once and none of them processes the same alarm twice.
3. **Delivery is de-duplicated.** There is a unique delivery row per `(alarm, generation, subscription)`, a unique in-app notification per `(alarm, generation)`, and a notification `tag` so the OS replaces rather than stacks notifications. Editing an alarm bumps `generation`, so a rescheduled alarm is delivered again.
4. **Failures are handled.**
   - Transient push errors (429/5xx/network) are retried with backoff until the match starts, without re-sending to devices that already received the push.
   - `404`/`410` deactivate the expired subscription.
   - A crashed dispatcher's lock is reclaimed after 2 minutes.
   - After downtime, alarms are still delivered if the match started less than 5 minutes ago. Otherwise they are marked *Failed – missed*.
   - Pushes carry a TTL that ends when the match starts, so a device that was offline doesn't get a stale reminder.
5. **After the match starts**, triggered alarms move to *Completed* automatically.

### Choosing a scheduler mode (`SCHEDULER_MODE`)

| Mode | Use when | How it runs | Precision |
| --- | --- | --- | --- |
| `inprocess` (default) | One long-running Node server (`npm start` on a VPS, Railway, Render, Fly.io) | `src/instrumentation.ts` starts the loop inside the Next.js server | ~1 s (polls every `SCHEDULER_INTERVAL_MS`, and also wakes when the next alarm is due) |
| `worker` | Docker/VPS with a separate process (**recommended**) | `npm run worker` (the `worker` service in `docker-compose.yml`) | ~1 s for existing alarms; up to one poll interval for alarms created less than 10 s before they're due |
| `external` | Serverless (Vercel, Netlify) where background processes aren't allowed | A cron service calls `GET /api/cron/dispatch` with `Authorization: Bearer $CRON_SECRET` | Up to the cron interval (typically 1 min) |

**Recommendation:** the most reliable setup for minute-level reminders is a long-running host (Docker Compose on a small VPS, Railway, Render or Fly.io) with the `worker` or `inprocess` mode. On Vercel you need an external every-minute trigger:

- **Vercel Cron:** Hobby plans only allow daily jobs, so this needs the Pro plan. Add `vercel.json` with `{"crons":[{"path":"/api/cron/dispatch","schedule":"* * * * *"}]}`. Vercel sends `Authorization: Bearer $CRON_SECRET` automatically when `CRON_SECRET` is set.
- **cron-job.org** (free): call `https://your-app/api/cron/dispatch` every minute with the header `Authorization: Bearer <CRON_SECRET>`.
- GitHub Actions schedules are best-effort and often delayed by several minutes, so they are not suitable for 1–5 minute reminders.

Running more than one mode at the same time is safe because claims are atomic.

## Deployment

The same code runs both ways, and nothing in it has to change to switch: online (Vercel + Supabase + cron-job.org, below) or on your own computer. It picks its mode from where it runs (`SCHEDULER_MODE` defaults to `external` on Vercel, `inprocess` elsewhere) and which database `DATABASE_URL` points to. `npm run db:copy` moves your data between the two.

### On your own computer (no Vercel or Supabase)

Everything runs on your computer: the website, the alarm checker and the BetsAPI sync (every minute, inside the app: no cron-job.org), and the database. Only BetsAPI, Gemini and the push services are on the internet.

- **No hosting limits:** no Vercel server time, no Supabase egress or 500 MB, no 4.5 MB upload limit. BetsAPI (3,600 requests an hour) and Gemini's free tier still apply.
- **Faster:** the database is next to the app.
- **Alarms ring only while the computer is on and the app is running.** If it sleeps, nothing rings and no phone gets a push. After a break, the sync reads the results it missed (Matchups shows "Catching up…"), so the H2H has no gaps.
- **Phones still get push notifications anywhere** (your server sends them through the push services), as long as each phone subscribed while signed in to this server. Opening the app on a phone needs it to reach your computer: the same Wi-Fi works for viewing, but push and the service worker need HTTPS, so use a tunnel (Tailscale, Cloudflare Tunnel) for a phone.

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or PostgreSQL installed yourself) and, for option B, Node.js 22. In `.env` (copy `.env.example`):
- `BETSAPI_TOKEN`, and the **same** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` and `SESSION_SECRET` as on Vercel (Vercel → Settings → Environment Variables), so devices' push subscriptions and sign-ins keep working;
- leave `SCHEDULER_MODE`, `CRON_SECRET` and `DIRECT_URL` empty.

**A. All in Docker** (starts again by itself with Docker Desktop):
```bash
docker compose up -d --build
```
Open <http://localhost:3000>. To update: `git pull`, then `docker compose up -d --build` again.

**B. Database in Docker, app with Node:**
```bash
docker compose up -d db
```
Set `DATABASE_URL="postgresql://tt:tt@localhost:5433/table_tennis?schema=public"` in `.env`, then:
```bash
npm ci
```
```bash
npm run db:migrate
```
```bash
npm run build
```
```bash
npm start
```
Keep `npm start` running (use `npm run build` again after `git pull`). Don't use `npm run dev` day to day: it's slower and uses more CPU.

**Your data:** copy it from Supabase once, before using the app here (next section). Without it you start empty: the BetsAPI history fills in by itself (about 4 hours), but your matches, bets and accounts are only in Supabase.

**Desktop app:** point it at `http://localhost:3000`: run the **Windows app** workflow (GitHub → Actions) with that address and install the new `.exe` (or, to try it, `TT_APP_URL=http://localhost:3000 npm start` in `desktop/`).

**Turn the online copy off**, or both servers ring the same alarms twice: disable the job in cron-job.org, and in Vercel pause the project (Settings → General). Vercel keeps your environment variables and Supabase keeps the data for when you go back (a free Supabase project that isn't used for a while is paused: restore it from its dashboard).

### Moving your data between Supabase and your computer

`npm run db:copy` copies every table (accounts, matches, alarms, bets, settings, screenshots and the stored BetsAPI matches) from one database to another:
- it first brings the target's tables up to date (`prisma migrate deploy`); the target may be newer than the source, not older;
- it reads the source in one consistent snapshot and changes nothing there;
- it writes the target in one transaction: if anything fails, the target is left as it was;
- a target that already has data is refused unless you add `--replace` (which deletes it).

For Supabase, use the **Session pooler** address (Supabase → Connect, port 5432 - the same as `DIRECT_URL`), not the Transaction pooler (6543). Stop the app (and the cron job) first, so nothing changes while it copies. Copying out of Supabase counts as egress (about the size of the database); if Supabase is restricting the project for going over its quota, the copy can fail until the quota resets.

**Supabase → your computer:** start only the database (`docker compose up -d db`), copy, then start the app (option A or B above). It needs Node.js and `npm ci` in this folder, also for option A.
```bash
npm run db:copy -- --from "postgresql://postgres.PROJECT:PASSWORD@aws-0-REGION.pooler.supabase.com:5432/postgres" --to "postgresql://tt:tt@localhost:5433/table_tennis"
```
If the app already ran here (it syncs BetsAPI matches straight away), the target has data: add `--replace`.

On Windows (PowerShell), the addresses are safest in environment variables, in single quotes: then nothing in the password is changed on the way (`$`, `%`, `^`, `&`...).
```powershell
$env:FROM_DATABASE_URL = 'postgresql://postgres.PROJECT:PASSWORD@aws-0-REGION.pooler.supabase.com:5432/postgres'
$env:TO_DATABASE_URL = 'postgresql://tt:tt@localhost:5433/table_tennis'
npm run db:copy
```
Add `$env:COPY_REPLACE = '1'` to replace what the target has. A password with `@ # / ? :` in it must be URL-encoded in the address (e.g. `@` as `%40`); Supabase's Connect page already gives it that way.

**Back online later** (your computer → Supabase):
1. Stop the app on your computer (`docker compose stop web worker`, or stop `npm start`).
2. Copy over what Supabase has:
   ```bash
   npm run db:copy -- --from "postgresql://tt:tt@localhost:5433/table_tennis" --to "postgresql://postgres.PROJECT:PASSWORD@aws-0-REGION.pooler.supabase.com:5432/postgres" --replace
   ```
3. In Vercel, resume the project and redeploy (Deployments → Redeploy); enable the cron-job.org job again.
4. Point the desktop app back at the Vercel address (run the workflow with it), and open the site once on each phone so it subscribes to the Vercel server.

### Free hosting: Vercel + Supabase + cron-job.org

All three have free plans. Together they run the app 24/7 with your PC off.

1. **Database: Supabase** (supabase.com)
   - Create a project. Choose the region closest to you (e.g. Sydney) and save the database password.
   - Click **Connect → Direct** and copy two connection strings. In each, replace `[YOUR-PASSWORD]` with your password and add `?sslmode=require` to the end.
     - The **Transaction pooler** string (port **6543**) is your `DATABASE_URL`, used by the app.
     - The **Session pooler** string (port **5432**) is your `DIRECT_URL`, used only for database migrations during builds.
   - Don't use the Session pooler for `DATABASE_URL`: it allows only ~15 connections, and Vercel's instances use them up ("max clients reached in session mode").
2. **App: Vercel** (vercel.com)
   - Sign in with GitHub and choose **Add New → Project**. Import this repository; the Next.js settings are detected.
   - Under **Environment Variables**, add the values from your `.env`, with these changes:
     - `DATABASE_URL` = the Supabase Transaction pooler string (port 6543)
     - `DIRECT_URL` = the Supabase Session pooler string (port 5432)
     - `APP_URL` = your Vercel address, e.g. `https://tt-alarms.vercel.app` (you can add it after the first deploy, then redeploy)
     - `CRON_SECRET` = a long random password (`openssl rand -hex 32`)
     - keep your `VAPID_*` keys and `SESSION_SECRET`
     - you don't need `SCHEDULER_MODE`: on Vercel it defaults to `external`
   - Click **Deploy**. The `vercel-build` script applies the database migrations, then builds the app.
   - `vercel.json` runs the app in Vercel's Sydney region (`syd1`), next to a Sydney Supabase database. If your database is elsewhere, change it to the matching region (e.g. `sin1`, `iad1`, `fra1`). A server far from the database adds a noticeable delay to every click.
3. **Alarms: cron-job.org**
   - Create a cron job that runs **every minute**.
   - URL: `https://<your-app>.vercel.app/api/cron/dispatch`.
   - Under **Advanced → Headers**, add `Authorization` = `Bearer <your CRON_SECRET>`.

**Free plan limits:**
- Alarms are checked once a minute, so one can be up to about a minute late.
- Uploads over ~3.8 MB are re-encoded as JPEG in the browser (Vercel's request limit is 4.5 MB).
- Supabase's free database holds 500 MB; screenshots use most of that space.
- Vercel's free plan is for non-commercial use.
- Vercel's free plan includes 4 hours of server CPU a month (**Fluid Active CPU**); past that it pauses the project (alarms stop, new pushes don't deploy) until usage drops. To stay under it, open apps check for notifications every 30 s and reload the dashboard every minute, only while on screen (computers also check for ringing alarms every 30 s), and the alarm check that open apps can run as a backup only runs while the cron service looks stopped. On top of that the app measures the server CPU it uses itself (every request, page and fresh start, saved per day) and adds up the last 30 days against the allowance (`CPU_BUDGET_HOURS`, default 4): at **35%, 55% and 75%** open apps check less and less often - notifications every 1, 2 then 5 minutes, the dashboard every 3, 10 minutes then only when an alarm goes off, the computer alarm every 30, 45 then 60 seconds (pushes still ring it straight away) - so it slows down long before the limit. The cron's alarm check is never slowed. **Settings → Server status** shows the server time used and the saving step; it's an estimate, **Vercel → Usage** has the exact figure.

**Updating:** push to GitHub. Vercel rebuilds and redeploys automatically (about 1–2 minutes) and runs new database migrations. Browsers and the desktop app pick up the new version on their next reload. The desktop app also reloads by itself when it is reopened after being in the tray for 30+ minutes.

### Windows desktop app (.exe)

`desktop/` is a small Electron app: an installable Windows program that opens your hosted app in its own window.
- It sits in the tray when closed, so alarms still ring and Windows notifications still show.
- It starts with Windows (untick **Start with Windows** in the tray menu to stop that).
- Bookmaker links open in your normal browser.

App changes reach it automatically (it loads your server). You only need a new installer when `desktop/` itself changes.

**Build the installer on GitHub (no setup):**
1. Go to **Actions → Windows app → Run workflow** and enter your app's address, e.g. `https://tt-alarms.vercel.app`. Or set it once as the `APP_URL` repository variable under Settings → Secrets and variables → Actions → Variables.
2. When the run finishes (about 5 minutes), download **TT-Alarms-Setup** under **Artifacts**. It is a zip containing `TT-Alarms-Setup-1.0.0.exe`.
3. Share the `.exe` (Google Drive, Discord...). Pushing a tag such as `desktop-v1.0.0` also attaches it to a GitHub Release.

**Or build on a Windows PC:**
```powershell
cd desktop
# put your address in config.json: { "appUrl": "https://tt-alarms.vercel.app" }
npm install
npm run dist        # -> desktop\dist\TT-Alarms-Setup-1.0.0.exe
```
Use `npm start` to try it without installing. `TT_APP_URL=http://localhost:3000 npm start` points it at a local server.

The installer isn't code-signed, so Windows SmartScreen shows "Windows protected your PC" the first time. Click **More info → Run anyway**. Removing the warning needs a paid code-signing certificate.

Web Push isn't available inside Electron. The desktop app shows its own Windows notifications while it's running (including from the tray); phones keep using Web Push.

### Docker Compose (Postgres + web + worker)

```bash
cp .env.example .env     # fill in the VAPID keys
docker compose up -d --build
# open http://localhost:3000 (put it behind HTTPS for push - see below)
```

The web container applies migrations on start (`prisma migrate deploy`).

### Any Node host

```bash
npm ci && npm run build
npx prisma migrate deploy
npm start                  # SCHEDULER_MODE=inprocess
# or: SCHEDULER_MODE=worker npm start  +  npm run worker  (two processes)
```

**HTTPS is required for service workers and push** everywhere except `localhost`. Use your platform's TLS or a reverse proxy such as Caddy, nginx or Cloudflare Tunnel.

## Alarm until the bet is placed (computers) vs one notification (phones)

Each device that enables notifications is marked as a **computer** or a **phone** (auto-detected; switchable in Settings → devices).

- **Computer:** when a reminder fires, every open TT Alarms tab shows a full-screen alert and plays a **continuous siren** until you click **"I've placed the bet"** (or **Skip**). The system notification stays on screen with **✅ Bet placed / Skip** buttons and is re-sent every 15/30/60 s (Settings) until you confirm or the match starts.
- **Phone:** one normal notification. No siren, no repeats.
- Confirming on any device stops the alarm everywhere. The match card then shows **Bet placed ✓** or **Skipped**.
- The siren can only play from an open browser tab (it can be in the background). Keep a TT Alarms tab open on the computer. Browsers block sound until you've clicked the page once; use **Settings → Test alarm sound**.
- Turn it off with **Settings → Alarm on computers → Ring until I confirm the bet**.
- **Alarm volume and sound:** in the same section. The volume slider defaults to 15% (much quieter than the original siren), and you can pick Siren, Alarm clock, Chime, Pulse or Rising. Clicking a sound plays a short preview. Both also apply to the in-app notification chime.

## Profit tracking

- **Bot play vs personal play:** a match whose screenshot shows an OVER / UNDER / SWEEP pick badge (e.g. `1U OVER (12/17, 71%)`) is a **bot play**. A match without one is a **personal play**; its pick comes from the O/U %: over 50% is **OVER**, under 50% is **UNDER** (exactly 50% is left for you to choose). Scans never pick **SWEEP** (it is easily misread from the SWEEP statistic): a SWEEP read from a screenshot is replaced by the O/U rule (a `1U SWEEP` badge still makes it a bot play). Choose SWEEP yourself when you want it. The badge stake (`1U`, `2U`) is read too. You can switch the type on the review screen or on the match page.
- **Recording a bet:** "I've placed the bet" on the computer alarm asks for the stake (in units) and the decimal odds, pre-filled with what was set when the match was uploaded. You can also click **Record bet** on any match card. Then mark it **Won / Lost / Void**.
- **Profit:** won = stake × (odds − 1), lost = −stake, void = 0. A win without odds is not counted until you add the odds.
- **Defaults when you upload:** every new match starts with the badge's units (e.g. 1.5U), else **1u**, bot or personal (also for matches added by hand, past bets, auto-filled bets and slips that show no stake). Tick **Settings → Average odds** and new uploads also get your average odds (e.g. 1.85). Both can be changed on the review screen before you create the alarms, and they are used when you click "I've placed the bet". Changing the setting later never changes matches or bets you already have.
- **Profit page:** everything is shown in **units**, with the money amount to the right (units × the unit size). Set what 1 unit is worth (and the currency symbol) in **Settings → Units**. **Raising your unit size doesn't change old bets:** the app remembers what a unit was worth before the change, and every money amount (each bet, the totals, charts, the calendar, players, NBA) uses the unit size of the bet's match day - so after going from $200 to $300 a unit, an old +1u win still shows the $200 it paid, and money totals add up what the bets really paid. Scanned bet slips are turned into units with the unit size of the slip's date. **Settings → Units** lists when each unit size applied; an entry can be removed, or one added (if you changed it before this was kept). Units, ROI and win rate never depend on it. The page has:
  - a Bot vs Personal comparison (profit, ROI, win rate, record, staked);
  - a **Picks** comparison: OVER, UNDER and SWEEP cards (profit, ROI, win rate, record). Click a card, or use the **Pick** filter, to see only that pick everywhere on the page;
  - **Running profit → By pick** draws one line each for OVER, UNDER and SWEEP so you can compare them over time;
  - a **running profit graph** for the chosen period (7D / 30D / 90D / All): a smooth line, green above 0 and red below, over a soft wash, with the period's total in a pill - hover or use the arrow keys to read any day (total so far and that day's profit);
  - a **daily P/L calendar** (green/red by the day's result). Click a day to list that day's bets;
  - **Players**: which players make you the most money - each player's bets, record, win rate, ROI and profit (a bet counts for both players of its match; names are grouped however they're spelled). **Pairs** does the same for two players meeting (in either order). Sort by most profit, least profit, ROI (players with fewer than 3 settled bets listed last) or most bets; find a player by name; it follows the page's filters. Click a player or pair to list their bets in the Bets table;
  - **storage:** screenshots are deleted automatically a day after their match (uploads that never became a match: a day after uploading); finished matches with no bet registered go 3 days after they started; matches with a bet, and their stats, are kept. **Settings → Server status** shows how much of the database is used (limit `STORAGE_LIMIT_MB`, default 500 MB - Supabase's free plan, which turns read-only when full);
- **matchups:** how often the two players have met before, from the O/U record (11/3 = 14). The **Matchups** filter (Under 10 / 10–20 / Over 20) narrows everything on the page, and three cards show the profit of each group. It works for bets you already have, as long as they have O/U stats; each row shows its matchups;
- **bet calculator:** **Bet calculator** on the Profit page is for the same bet placed on several accounts at different odds: add each stake and its odds ($100 @ 1.90, $80 @ 1.87) and it shows the stake in units, the odds the total pays out at ((100 × 1.90 + 80 × 1.87) / 180 = 1.8867), what it pays and the profit if it wins. The unit size starts as yours and can be changed (e.g. for a tipster you stake differently). Nothing is saved;
- **past bets:** **Add past bet** records a bet on a match that has already been played (players, date, Bot/Personal, pick, line, units, odds, result). **Stake in units or money:** type the units, or the amount you staked in the box next to it and it's turned into units with what a unit was worth on the match's day ($150 at $300 a unit = 0.5u). **The same bet on several accounts at different odds** (+ Another account): enter each one ($100 @ 1.90, $80 @ 1.87) and they're added as one bet - the total stake in units, at the odds the total pays out at ((100 × 1.90 + 80 × 1.87) / 180 = 1.8867); the single bets are kept, so scanning those slips later doesn't count them twice. **+ Another account** splits the amount you typed evenly over two bets ($300 -> $150 + $150, both at your odds), and each bet has its own **Hit / Lost / Void** (Hit to start with): if they differ - one line hits, the other loses - it's added as a split bet, one pick per result, so the profit is exactly what the accounts made. As you type a player, **matching player names come up to click** (from your matches and the owner's, which the Tailing page shows anyway; never other accounts'), with the leagues they've played in. The typed surname has to start the name and a single letter is the initial, so "Jablonski K." shows just Jablonski K. **The league is picked from the players' past matches** (the same guess as bet-slip scans, from your and the owner's matches) until you choose one yourself. The names are loaded once when the form opens and searched in the browser, so typing costs no server time. **Scan bet slips** reads screenshots of your settled bets from Ladbrokes or Sportsbet with Gemini: **Win** counts as won, **No Return** as lost, a player at -2.5 sets (e.g. "Dawid Kosmal (-2.5)", "Line 2.5"), a "Correct Score" of 3-0 and "Total Exact Sets" 3 are all read as the SWEEP, and the stake is turned into units with your unit size. The League is picked from TT ELITE, TT CUP or CZECH LIGA PRO (leagues are always stored in capitals, and ones saved as "TT Cup" etc. are converted by the hourly housekeeping, so each league is counted once): taken from the slip when it shows one, else guessed from where either player has played before in the owner's matches (the account everyone tails; for every account, matched by name or surname, marked "From past matches"). **Bot or personal:** a slip says neither, so each bet is matched to the same game (same players, within 45 minutes of the slip's time, or the same day if it shows no time) on your dashboard, else in the owner's uploads. If it lines up with a **bot play** and you bet the bot's pick, it's a Bot play; a different pick, a game uploaded as a personal play, or no game found is a Personal play (the switch above the rows changes the ones with no game found). Each row says why. When the game is on your dashboard the bet goes on that match (filling in its bet, or replacing the auto-filled one) instead of adding a copy, and its alarm stops. **Several bets on the same pick** of one game (e.g. Over 75.5 $250 @ 1.80 and Over 74.5 $200 @ 1.73) are combined into one bet: the stakes are added up (2.25u at $200 a unit) and the odds are what the total paid out ((450 + 346) / 450 = 1.7689), so the profit is exactly what you got (+$346). Over/Under combine whatever the lines, and sweeps whatever the slip calls them (a 3-0, a -2.5 line and exact sets 3 are one sweep bet); other picks only on the same line and player. If they settled differently (one line won, the other lost) they're added as a split bet, one pick per result, so the profit still nets out right. The same bet showing on two overlapping screenshots is counted once. Check the rows (you can change the league and the date and time), then add them. Past bets get no alarm and count towards profit straight away. A second bet on the same match with a different pick (e.g. an UNDER and a SWEEP) is added to that match as a split bet. **A slip bet on a pick you already have** (e.g. a second sweep, scanned after the first was added) is combined into that pick the same way: each saved pick remembers the slip bets it's made of, so a new one is added in and the same one scanned again is refused as a duplicate (a slip bet scanned while open and again once settled settles it). The same pick typed in by hand, or on a pick whose stake or odds you've since changed, is still refused as a duplicate;
- **filling missing stats:** **Settings → Fill missing stats** gives every match with no O/U stats (added by hand, from a slip, or saved before stats were filled in) the two players' H2H as it was when the match started: only finished games before its start count, never later ones. It runs in batches of 25 matches (the page keeps going until all are done; run it again after an error to carry on). Stats from screenshots are kept, but the H2H is worked out for them too and compared: "how close" shows how often the H2H at the time was within 5 and 10 points of the screenshot's O/U % (only matches with a screenshot, yours or the tailed account's). Matches with no H2H (a name that fits no BetsAPI player, a game BetsAPI doesn't list, or before its history) are counted and left empty;
- **fixing misspelt names:** **Settings → Player names → Check names** lists the player names in your matches that fit no BetsAPI player (so those games get no H2H, O/U stats or bot check), with up to 3 suggestions each: the closest real names by spelling (a letter or two off, swapped letters, a wrong initial), the ones that have played the opponents in those matches first ("played them 6x"). Those are ticked to start with; the rest you tick yourself, pick another suggestion or type the name. Names with nothing close are folded away. Nothing is renamed until you press **Fix** and confirm; then the name is changed in all your matches, and a game that turns out to be saved twice is combined into one (see Duplicate prevention);
- **player names:** names are stored as "Surname F." (e.g. "Koczyba M."), the way pick screenshots write them. Full names from bet slips or typed in ("Mariusz Koczyba") are shortened when saved, and matches already stored with full names are renamed by the hourly housekeeping (skipped if that would duplicate another match);
- **dates:** dates are typed and shown day first (DD/MM/YYYY, e.g. 07/10/2026 = 7 October), with the day written out underneath and a calendar button;
- **picks:** OVER, UNDER, SWEEP, POINTS SPREAD, SET SPREAD, ML (a player to win the match), and SET OVER / SET UNDER (over / under the points of one set, e.g. SET OVER 18.5; personal plays by default, like sweeps and spreads - bot plays are the match's Over / Under). Scanned bet slips: one set's total ("1st Set Total Points", "Over 18.5") is a SET OVER / SET UNDER on that line, and keeps which set it was so two sets' bets aren't combined. Scanned bet slips: "Match Betting" is the ML, and a "Correct Score" of 3-0 (e.g. "Mateusz Sikon 3-0") is the SWEEP (other correct scores get no pick). The ML card shows on the Profit page once you have an ML bet. A spread's line is the handicap with its sign (e.g. POINTS SPREAD -4.5, SET SPREAD +1.5). Scanned bet slips: a player at -2.5 sets is the SWEEP, other set handicaps (up to 2.5) are SET SPREAD and bigger ones POINTS SPREAD. The Profit page shows a card per pick (the spread cards once you have a bet on one);
- **split bets:** one play can be split over 2-3 picks, e.g. 0.5u UNDER + 0.5u SWEEP (**Split between picks** on the alarm screen or in a match's bet editor). Each pick has its own stake, odds and Won/Lost/Void. The play stays Pending until every pick is settled, then counts as won or lost by its net profit. On the Profit page each pick is its own row ("split 1/2"), so the Over/Under/Sweep stats count each part. Each pick can be a **Bot** or **Personal** play on its own (the switch next to the pick; it follows the match's Bot/Personal until changed), and counts towards that side on the Profit page. A past bet added to a match you already have keeps its own Bot/Personal. The leaderboard counts the play once, with its net profit;
- clicking **Bot** or **Personal** (the filter or the comparison cards) limits the graph, the calendar and the list to those plays. In the bets list, click a row's BOT / PERSONAL chip to switch it (just that pick for a split bet). **Sweeps, spreads and ML start as personal plays:** when added, or when they follow a bot match in a split bet (e.g. a bot OVER + SWEEP: the OVER stays bot, the SWEEP counts as personal). You can still make one a bot play yourself - with the chip here, the pick's Bot / Personal switch on the match page, or the match's switch - and that choice stays (also when it's settled or edited);
  - a breakdown per competition;
  - a sortable bet list (date / stake / odds / profit);
  - period and play-type filters at the top that apply to the whole page.
- **API:** `PUT/DELETE /api/matches/:id/bet` (`{stake, odds, result}`).

## Notifications: what browsers and phones can and cannot do

These are **notifications, not native phone alarms**:

- They do not ring continuously. They respect Do Not Disturb/Focus and silent mode, and the OS decides how they are shown.
- **iPhone/iPad:** Web Push only works on iOS/iPadOS 16.4+ **after adding the app to the Home Screen** (Share → Add to Home Screen) and enabling notifications from the installed app. Safari tabs cannot receive push.
- **Android:** Chrome, Edge and Firefox deliver push in the background. Battery saver or aggressive vendor battery optimisation can delay delivery.
- **Desktop:** the browser usually needs to be running (it can be in the background or minimised). On macOS, notifications must also be allowed for the browser in System Settings.
- Private/incognito windows generally cannot receive push. Blocked permissions can only be re-enabled from the browser's site settings.
- In-app notifications and the chime only work while the app is open. Browsers may block sound until you have interacted with the page.
- Delivery depends on the browser vendor's push service (FCM, Mozilla autopush, Apple). The app records failures per device on the Settings page.

## Time handling

Gemini only **transcribes** the time text it sees. All date arithmetic is done by deterministic code (`src/lib/time/resolve.ts`):

- **Capture time** is taken from, in order: EXIF `DateTimeOriginal` (with its offset if present), then the file's last-modified time, then nothing. A file-modified time counts as reliable only when it matches the clock visible in the screenshot's status bar (within 3 minutes). Otherwise it is flagged. On the review screen you can enter the capture time or click *Taken just now*.
- **Timezone** comes from a label printed in the screenshot (`CET`, `UTC+2`, …) if there is one. Otherwise your confirmed timezone from Settings is used. If your timezone is not confirmed, every time needs confirmation.
- The app **never guesses**. These cases are shown in amber and need an explicit "I checked this start time" tick or a manual edit:
  - relative times without a reliable capture time
  - ambiguous dates such as `03/04/2026` (the alternative reading is shown)
  - missing years
  - time-only text
  - weekday names
  - times in the past
  - live matches

  If no time is visible at all, the field stays empty and you enter it yourself.
- Confirmed times are stored as UTC (`timestamptz`) together with the IANA timezone used, so alarms trigger correctly across DST changes.

## Duplicate prevention

- **Uploads:** an identical image (same SHA-256 hash) reuses the existing screenshot and its scan, so Gemini isn't called again unless you click *Rescan*.
- **Scanning:** a screenshot that is already *processing* can't be scanned twice at the same time.
- **Matches:** a unique `dedupeKey` (normalised player names in any order + start minute) is enforced by the database. If the same players already have a match within ±3 hours, you are asked to confirm before another one is created.
- **The same game saved twice** (e.g. an alarm, and a bet slip that showed another time): editing one to the other's players and time says what the other one has ("You already have Cesarz M. vs Kurek P. at this time (SWEEP, 1u bet)") and offers **Combine them** and **Open the other one**. Combining moves this one's bet onto the other the way a scanned slip joins a game you have: it replaces an auto-filled pick, and a different pick makes a split bet. On the same pick, the bet read from a bet slip is kept (a bet recorded from the alarm is the same bet), two slips' bets are combined like slip bets are, and two bets neither read from a slip are refused (nothing changes: delete the one you don't want). Its notes, screenshots and any O/U stats the other is missing go with it, and this one is deleted.
- **Alarms:** each match has exactly one alarm (unique `matchId`), and delivery is de-duplicated as described above.

## Testing

```bash
npm test                                   # unit tests (Gemini API mocked)
TEST_DATABASE_URL=postgresql://... npm test  # + PostgreSQL integration tests (database must be migrated)
# + TEST_COPY_DATABASE_URL=postgresql://... (a second migrated database) for the db:copy test
```

The suites cover:

- `tests/gemini-extraction.test.ts`: request shape (image, JSON schema, default temperature), validation and coercion, nulls for missing data, rejected/invalid output, API error handling. `@google/genai` is mocked.
- `tests/time-resolve.test.ts`: all required time formats, timezones, DST, ambiguous dates, and every "needs confirmation" path.
- `tests/alarm-scheduling.test.ts`: the 17:55 trigger time for an 18:00 match with a 5-min reminder, concurrent dispatchers, retries, expired subscriptions, missed alarms, crash recovery, edits during sending, auto-completion, and notification text.
- `tests/duplicates-and-validation.test.ts`: name normalisation, duplicate keys, merge suggestions and merging, candidate validation, API schemas, image type sniffing and session tokens.
- `tests/db-integration.test.ts`: real Postgres. Covers duplicate prevention under concurrent requests, `SKIP LOCKED` claiming across connections, rescheduling and cancelling.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, all tests against a Postgres service, and a production build.

## Project structure

```
prisma/
  schema.prisma              # database schema
  migrations/                # SQL migrations
public/
  sw.js                      # service worker: push display + click-to-open
  icons/                     # PWA / notification icons
src/
  app/                       # App Router pages and API routes
    page.tsx                 # dashboard
    upload/                  # upload + review
    matches/[id]/, matches/new/
    settings/, login/
    api/                     # screenshots, extract, matches, alarms, push, notifications, settings, cron, auth, health
  components/                # UI (dashboard, match card, review forms, providers)
  lib/
    gemini/                  # prompt, JSON schema, client call, server-side validation
    time/resolve.ts          # deterministic time resolution
    alarms/                  # schedule maths, dispatcher, Prisma store, service layer, notification text
    matching/dedupe.ts       # duplicate keys + merge suggestions
    review/candidate.ts      # review-screen model, merge and validation
    push/, scheduler/        # web-push sender, scheduler loop
    validation/              # Zod schemas
  instrumentation.ts         # starts the in-process scheduler
  proxy.ts                   # optional password protection
  worker/index.ts            # standalone scheduler worker
tests/                       # Vitest suites
```

## Security notes

- Gemini, VAPID private, cron and session secrets are read only on the server (`src/lib/env.ts`). None of them are `NEXT_PUBLIC_*`.
- Uploads are capped at 8 MB. Their type is detected from magic bytes (PNG/JPEG/WebP/HEIC only), and images are served with `nosniff`.
- All API input is validated with Zod. Gemini output is treated as untrusted.
- Every page and API route needs a signed-in account, and every query is limited to that account's own data. Passwords are hashed with scrypt; sessions are signed, HTTP-only cookies pointing to a stored session, so signing out or changing the password really ends them. Sign-in, sign-up, password, reset-key and access-code attempts are rate-limited in the database, so the limit holds across every server instance (only hashes of the email / IP address are stored).
- Each user's Gemini key is stored on the server and never sent back to the browser.

## Troubleshooting

- **"Cannot reach the database" banner:** check `DATABASE_URL` and run `npx prisma migrate deploy`.
- **"Gemini is overloaded" / 503:** Google's servers are busy. The app tries the main model and then the backup model straight away, and repeats that up to 3 rounds. If all fail, wait a minute and press **Retry**, or pick a different model in **Settings → Gemini API**. You can enter several backup models separated by commas.
- **"Gemini model not found" (404):** the model name is wrong for your key. Press **Test current key** in Settings: it lists the models your key can use. Click one to use it.
- **Scan fails with `gemini_not_configured`:** add your Gemini API key in **Settings → Gemini API** (every account needs its own). With `gemini_unavailable` (429/5xx), wait and click *Rescan*.
- **No push notifications:**
  - Check Settings → Server status (VAPID keys) and the permission state.
  - Use *Send test notification*.
  - Make sure the site is served over HTTPS.
  - On iOS, install the app to the Home Screen first.
- **Alarms not firing:** make sure a scheduler is running. Look for `[scheduler] started` in the server logs, check that `npm run worker` is running, or that your cron service calls `/api/cron/dispatch`.

## Note on the reference screenshots

The two reference screenshots mentioned in the original brief did not arrive with the request. The dashboard design follows the written description (compact dark cards, `OVER | O/U: 20/9 - 69% | EDGE: 47%` line, colour-coded selections, progress bars). The Gemini prompt is layout-agnostic. Once real screenshots are available, scan them and adjust `src/lib/gemini/schema.ts` if any field needs extra guidance.
