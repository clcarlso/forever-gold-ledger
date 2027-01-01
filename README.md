# Forever Gold Ledger

A private, Discord-first market companion and trading ledger for WoW Forever (Normal Horde US), with a web dashboard that reads the same backend. It is a read-only decision aid: it never posts, bids, buys or plays for you.

This repository is the P0 MVP (PRD milestones M1 and M2): market adapters, depth-aware quotes, deal and craft ranking, a constrained `/invest` planner, an integer-copper ledger with audit trail and undo, all P0 slash commands, and a minimal dashboard.

> **Data note.** By default the bot uses real data: the item and recipe catalog comes from Umbral Market (loaded on first start, refreshed with `pnpm catalog:sync`) and prices from the live providers in `LIVE_PROVIDERS`. To remove sample data left in an older database, stop the bot and run `pnpm db:purge-fixture` (it backs up the database folder first and never deletes ledger records). The bundled sample data in `packages/market/fixtures/normal-horde-us.json` is used only with `MARKET_PROVIDER=fixture` (tests and `pnpm demo`) and is **illustrative**. Prices, supply, recipe definitions and the item IDs 900001+ (the Appendix A Skyforged items) are made up or approximate. Nothing here is a live quote.

## Quick start (no accounts needed)

Requires Node 22+ and pnpm 10 (`corepack enable`).

```bash
pnpm install
pnpm test          # 113 tests (PGlite in-memory Postgres; no server needed)
pnpm typecheck
pnpm demo          # runs a full buy → craft → list → sell cycle through the real command handlers
pnpm cli "/price item:Copper Bar quantity:55"
pnpm cli           # interactive: type slash commands
```

`pnpm cli` uses an in-memory database unless `DATABASE_URL` is set. Set `DATABASE_URL=pglite://./.data/pglite` to keep data between runs.

Dashboard locally (signs you in as a fixed Discord user id, development only):

```bash
cp .env.example .env              # then set DASHBOARD_DEV_USER_ID=cli-user
pnpm demo                          # records a cycle into ./.data/pglite as cli-user
pnpm web:dev                       # http://localhost:3000 shows the same balances
```

The root `.env` is read by the CLI, bot, worker and dashboard, and a relative `pglite://` path is resolved from the repository root, so they share one database. PGlite allows one process per data directory at a time: stop the CLI before starting the dashboard, or use Postgres (below) to run everything together.

## Full stack with Docker

```bash
cp .env.example .env   # fill in the Discord values and POSTGRES_PASSWORD (see below)
docker compose up -d --build
```

This starts Postgres, runs migrations and loads the catalog, then starts the bot, the hourly market worker and a nightly backup into `./backups`. Everything restarts by itself after a crash or reboot. Add `--profile dashboard` for the dashboard on http://localhost:3000. **[HOSTING.md](HOSTING.md)** covers running it 24/7 on a Windows PC or a small server, and `pnpm db:copy` moves an existing PGlite database into Postgres.

## Layout

| Path | What it does |
| --- | --- |
| `packages/core` | Integer-copper money (`parseMoney("1g 20s")`, `formatMoney`), America/Chicago time and DST helpers, env schema |
| `packages/engine` | Pure trading logic: book-walking quotes, 5% AH cut, max buy price, freshness, deals, crafts, `/invest` planner |
| `packages/db` | Drizzle schema, migrations (`packages/db/migrations`), Postgres or PGlite client |
| `packages/market` | Provider adapters (fixture, Blizzard, Forever AH placeholder), validation, idempotent ingestion, TTL purge, item search |
| `packages/ledger` | Ledger service: buy, craft, list, unlist, sell, cash adjust, undo, portfolio, profit, reconciliation, export/import |
| `packages/commands` | Slash-command specs and handlers shared by the bot, the CLI and tests; one portfolio read model for Discord and web |
| `apps/bot` | discord.js client, guild command registration, invite link, market worker, CLI harness, provider probe |
| `apps/web` | Next.js dashboard: portfolio with profit and cash charts, full ledger (filters, paging, CSV), item price pages (30-day chart, listings, your trades), record buy/sell, undo, export/import, Discord OAuth sign-in |

## Commands

All replies are ephemeral (only you see them); every screen with something to show has a 📣 Share button to post a copy for the channel. Money accepts `1g 20s`, `74s40c`, `1.5g` or plain copper (`140`).

| Command | Does |
| --- | --- |
| `/setup` | Guided first-run setup: auction house, character, gold, two watchlist items (one card per step, each skippable) |
| `/menu` | Buttons for every view: deals, crafts, plan, portfolio, profit, market, settings |
| `/panel` | Posts and pins a picture panel in the channel: your house, the market's last 48 hours, the top 3 deals as icons, and icon-only buttons. `gold:True` also shows your gold on it (everyone in the channel sees it) |
| `/help [command]` | One example per command, a pick list for each command's card, and a Try it button that runs it (or opens the form for it) |
| `/search [item] [quantity]` | Type any part of a name, typos and word order don't matter (`coper bar`, `bar copper`); shows the closest item's price at once, other close matches as buttons. With no item it opens a form |
| `/ping` | Database, provider and data freshness |
| `/price item quantity` | Walks the book for the exact quantity; says whether the price is cheap, normal or pricey against the last 30 days, with a trend chart; shows supply and data age, plus the order book (units per price, 🧱 walls), the spread between the cheapest listing and the typical price, and competition (listings near the cheapest, undercuts since the last scan) |
| `/timing item` | Best hours and weekdays to buy and to list the item, in your time zone, with a chart (also the ⏰ Best times button on `/price`) |
| `/character [name] [show]` | Picture of a character's gear with enchants and stats; buttons for the stats, enchants and effects of every worn item (added up, with set bonuses), for the talent trees with professions and reputations, and for gear upgrades. Without a name it shows the character linked in `/settings`. Upgrades are the best item per slot from the auction house (that your tracked gold covers) and from quests the character hasn't done |
| `/source item` | Where an item comes from: quests, drops, chests, vendors, crafting. An item from a quest shows the whole quest chain in order, where it begins (giver, zone, coordinates) and which quests your character has done. Also takes a quest name |
| `/market` | House, data age, top movers, data gaps |
| `/deals [budget]` | Ranked flips and vendor flips with cap price, units, cost, target listing price, profit, and plain tips like "Sells fast" or "Risky: little price history" |
| `/economy` | Forever Commodity Index: an S&P 500-style index of 64 everyday raw materials, with inflation, gold buying power, sectors, what moved it, and an economy health score (0-100), with a chart. Also on the dashboard's Economy page |
| `/backtest [budget] [days]` | Track record: replays /deals once a day over the stored hourly prices (only what was known that day) and reports how many suggestions sold within 3 days at the listing price, profit against what the bot expected, typical time to sell, and results by confidence |
| `/craft opportunities [profession] [crafts]` | Crafts your skill allows; known vs. not-yet-confirmed recipes; owned stock used first |
| `/craft record recipe [crafts] [output]` | Consumes materials and moves their cost to the output |
| `/invest [budget] [horizon]` | Shopping plan: 20% reserve, 25% position cap, 4/3/3/2 bucket split, no-trade when nothing qualifies |
| `/buy item quantity price` | Records a purchase |
| `/list item quantity price [deposit]` | Records a listing; never a sale |
| `/unlist listing reason` | Cancelled or expired listing; the deposit becomes an expense |
| `/sell item quantity price [fee] [listing]` | Records a sale, 5% cut by default, returns listing deposits |
| `/portfolio`, `/profit [days]` | Cash, positions, listings, realized P&L and clearly labelled projections |
| `/undo [transaction]` | Audited correction; blocked when later transactions depend on the same stock |
| `/settings view|set|cash|learn` | Reserve, caps, ROI, AH cut, time zone, skills, tracked cash, known recipes |
| `/watch add item price`, `/watch remove item`, `/watch list` | Watchlist: a DM when the cheapest listing is at or below your price |
| `/alerts view`, `/alerts flips [on] [min_profit]`, `/alerts stoploss [on] [drop]`, `/alerts digest [on] [hour]`, `/alerts quiet start end` | Alert panel; DM when `/deals` finds a flip worth at least `min_profit` (default 50s); DM when something you hold sells `drop`% (default 15) below what you paid; a morning digest DM (default 8 AM); hours with no DMs |

### Alerts (DMs)

After each hourly market download (in the bot with PGlite, or in `pnpm worker` with Postgres) the bot checks every user's alerts against the newest snapshot of their auction house and queues DMs in `alert_events`. The bot sends them within 30 seconds, so alerts work whichever process does the download.

- **Watchlist**: one DM per dip. It fires when the cheapest listing is at or below the target, then waits until the price goes back above the target before it can fire again (and at most once every 3 hours).
- **Flips**: the same search as `/deals` (your cash, reserve and position cap), medium or high confidence only, up to 3 per DM. The same item isn't sent again for 6 hours.
- **Stop-loss**: for each item in your portfolio, a DM when the cheapest listing is at least `drop`% below your average cost. It shows what selling everything now would bring after the AH cut, whether your own listing is undercut, and whether the price looks like a dip compared with the week. The same holding is flagged again only after 24 hours, or sooner if it falls another full step. Nothing is sold for you.
- **Never from stale data**, never during your quiet hours, and an alert not sent within 2 hours is dropped.
- **Morning digest** (opt-in, `/alerts digest`): one DM a day at your hour (default 8 AM, your `/settings` time zone) with your portfolio value and its change since the last digest, how each watched item moved in the last 24 hours (items at target first), and the top 3 flips. It is sent with the first hourly check at or after your hour (up to 3 hours late, never twice a day) and ignores quiet hours. With stale data it still sends portfolio and watchlist but skips flips.
- DMs have 💤 Snooze 24h and 🔕 Stop buttons. The `/alerts` panel has 📨 Test DM; if it never arrives, turn on Direct Messages from server members in the server's Privacy Settings.

### Buttons, menus and forms

Replies carry buttons so most things need no typing (the settings panel has its own, see `/settings`). Run `pnpm bot:register` once after updating so Discord learns new commands (`/menu`, `/search`, `/help`, `/watch`, `/alerts`, `/timing`, `/backtest`, `/economy`, `/character`, `/source`).

- **Pinned panel** (`/panel`): one bot message per channel with a picture card and two rows of icon buttons (🗂️ browse, 💰 deals, 📦 portfolio, ⚒️ crafts, 🔔 alerts, 🏪 vendor flips, 📈 profit, 🧭 plan, ⚙️ settings, 🔄 redraw). Every tap answers privately; only 🔄 changes the panel. The bot redraws every panel at :12 past each hour. It pins the panel if it has the Pin Messages permission; otherwise long-press the panel and tap Pin. Running `/panel` again in the same channel replaces the old one. Run `pnpm bot:register` once so Discord learns `/panel`.
- **First-run setup**: someone's very first command also shows a 👋 welcome card with 🚀 Start setup (also on `/menu` and as `/setup`). Four short steps: pick the house from a menu, link the character (form), type your gold (form, recorded like `/settings cash`, so `/undo` reverses it), and name up to two items to watch with the most you'd pay (blank = 10% under today's cheapest). Watched items are the same price alerts `/watch` uses. Run `pnpm bot:register` once so Discord learns `/setup`.
- **Every reply** ends with a row of "what next" buttons (for example, after /sell: Profit, Portfolio, Deals, Menu). They are set in one place, `packages/commands/src/next-steps.ts`.
- **Price card**: 🔄 Refresh, 🔢 Quantity (form), 🛒 I bought it (form prefilled with the quantity and average price).
- **Several items match**: `/price` and `/search` show the closest one right away, with up to four other matches as one-tap buttons. Matching forgives typos, missing words and word order (`packages/market/src/search.ts`, `rankItems`).
- **/deals**: "Bought one? Record it…" menu opens a purchase form prefilled from the deal; 🔄 Refresh; 💰 Change budget (form); 🧪 Track record (/backtest).
- **/portfolio**: "Sold something?" and "Put something up?" menus open sale and listing forms; 🔄 Refresh; 📈 Profit.
- **/character**: 🛡️ Gear, 📊 Item stats, 📜 Talents & rep and ⬆️ Upgrades switch pages; menus open a worn item's source, what a talent does, an upgrade's price, or a quest reward's chain.
- **📍 Where from** (price card): opens the item's `/source` card. ❗ menus open a quest chain; 📍 All sources goes back.
- **Weapons and armor** (`/browse`): 📊 Show stats switches the table from prices to what each item does: item level, required level, class limits, weapon damage and speed, stats, random suffixes listed now with their prices, on-hit, equip and use effects, set bonuses and the item's description. 💰 Show prices switches back. Tapping an item in the stats view puts all of it on top of its price card.
- **📣 Share** (price, browse tables and the market board, character pages, item sources and quest chains, deals, vendor flips, crafts, track record, best times, market, economy, portfolio, plan, profit): posts a copy in the channel, without buttons, marked "Shared by" you. Your private reply stays as it is. Shared deals, vendor flips and track records show prices and return % only (no budget, quantities, totals or gold profit), upgrades leave out the gold you track, and quest chains leave out your own progress. Portfolio, plan and profit ask first: 🙈 Hide gold (returns in percent) or 💰 Show everything. Settings, alerts, the watchlist and trade receipts can't be shared. If sharing fails, only you see why.

Every form submission is recorded once (the interaction id is the idempotency key), and buttons only open read-only views; anything that records a trade goes through a form you submit. Button ids carry everything they need (`packages/commands/src/ids.ts`), so old buttons keep working after a restart.

## Accounting rules

- Currency is integer copper everywhere (`bigint` columns). No floating point touches money.
- Purchases debit cash and update weighted-average cost atomically.
- Crafts move the exact cost of consumed units to the output: output cost + remaining stock cost = cost before the craft.
- Listings never book revenue. Deposits are held; returned on sale; lost (an expense) on cancel or expiry.
- Realized P&L = net sale proceeds − cost of units sold − realized expenses. Unsold stock is never profit.
- Every write carries the Discord interaction id; a retried interaction is recognised and not applied twice.
- Undo appends a reversal and keeps the original. `Ledger.reconcile()` recomputes everything from the log; tests run it after every scenario, including 120 random operations.

## Market data rules

- Every market response shows the market, snapshot time (Central) and source.
- Snapshots are rejected if region, faction, ruleset, house or namespace differ from the configured market.
- Duplicate snapshots (same provider, market and observation time) are ignored. Duplicate auction ids and impossible quantities are dropped. Bid-only listings never count toward buyout quotes.
- Data older than `STALE_AFTER_MINUTES` (default 120) is stale: quotes still show with a warning, but `/deals`, `/craft opportunities` and `/invest` return an explanation and no recommendations.
- Provider data expires after its TTL (30 days for Blizzard) and is purged by the hourly ingest (the bot with PGlite, the worker with Postgres). Your ledger is never purged.

## Market data providers

The app reads market data from several providers through two kinds of adapter, and never treats one provider as the only source of truth.

- **Snapshot providers** (`MARKET_PROVIDER`): whole-market order books we may store and analyse, for at most 30 days. Blizzard, the fixture for tests and demos, or `none` (the default: live prices only). Order-book depth (needed to walk the book for a quote or a deal) only comes from here.
- **Live providers** (`LIVE_PROVIDERS`): queried when a command needs them, cached in memory for no longer than the provider allows, and never written to the database. AHledger, AHPrice, AuctionHouse.fyi and Umbral Market.

**Price history.** Each hourly Blizzard snapshot stores every item's lowest buyout and listed supply. `/price` charts the last 30 days of those hourly prices (Blizzard allows 30 days of storage; older rows are purged) and compares the current lowest buyout with them: *cheap* means at least 10% under the 30-day median and in the cheapest quarter of hours, *very cheap* at least 30% under and in the cheapest tenth (and the mirror image for *pricey*). A verdict needs a day of history. The chart is a PNG drawn by the bot (resvg with bundled DejaVu Sans), credited to Blizzard; the reply also carries a one-line text trend for when images are off. To keep the database small, full listings are kept for 24 hours only; older snapshots keep just their per-item price points. AHledger and AHPrice data are never stored, so they are not part of the history.

**Forever Commodity Index (`/economy`).** A fixed basket of 64 raw materials in six sectors (ore and metal, cloth, herbs, leather, enchanting, potions; `packages/engine/src/economy.ts`). Each item's daily price is the median of its hourly lowest buyouts. Items are weighted by gold traded (estimated sales) once there are 3 days of sales estimates, otherwise by gold listed (price × units on the auction house, like a market cap); no item may weigh more than 8%. The index is chained day to day (weighted average log change of the items priced on both days), so a missing item sits out instead of jerking it, and 100 = the first day of the stored 30 days. Gold buying power is 100 ÷ index. The health score (0-100) mixes price stability (7-day move), calm (typical daily move), trading activity (gold traded against a typical day) and supply (units listed against typical). It is rebuilt from stored prices each time and keeps nothing past Blizzard's 30 days.

**Best times (`/timing`).** From the same 30 days of hourly prices, `/timing` finds when an item is usually cheapest (buy) and priciest (list). Each hourly price is compared with the median of the 24 hours around it, and each day's median with the week around it, so a price that rises or falls all month is not mistaken for a daily pattern. Hours and weekdays are in the user's `/settings` time zone (daylight saving included). It names the cheapest and priciest 3-hour window and weekday, and the hours with the fewest units listed (less undercutting). A pattern is shown only when the gap is at least 3% (weak) or 6% (clear) and well above the item's normal hour-to-hour noise; otherwise it says there is no real best time. Hours need 5 days of history and weekdays 14. `/price` adds a one-line hint when there is a pattern.

For each item, `/price` gathers every source, scores each observation on freshness (decays to zero at the stale threshold), provider reliability (drops after failures), completeness (book, lowest price, typical price, history, volume) and agreement with independent sources, picks the best one, and shows a cross-check. Blizzard, AuctionHouse TK and Umbral Market count as one source in cross-checks because TK and Umbral Market republish Blizzard's snapshots. `/deals`, `/craft opportunities`, `/invest` and portfolio valuations use AHledger's 7-day median and estimated sales per day when it is enabled; deals still need a stored order book.

Each provider's limits are encoded in `packages/market/src/providers/policy.ts` and enforced in code: retention (live providers can't be stored; Blizzard data is purged after 30 days), our own rate limiter under the published limits, `Retry-After` back-off, and credits. Every reply that shows AHledger data includes a "Prices from AHledger" link, and the dashboard marks it `rel="nofollow"`, as AHledger's terms require.

| Provider | Covers US Normal Horde | Key | Free limits | Keep data | Credit | Status here |
| --- | --- | --- | --- | --- | --- | --- |
| Blizzard Battle.net | Expected house 114, unverified | Required (client credentials) | 36,000/hour | 30 days | Not stated | Snapshot adapter, offline tests |
| AHledger | Yes (`forever.normal.horde.us`) | Optional, free | 30/min (300 with key); price table 60/hour | Only for the response's cache time (1 min); archives and model training need a Data licence | Link required, nofollow | Live adapter, offline tests |
| AHPrice | Yes (`us-normal-horde`) | Optional (Pro) | 10/hour, 100/day | Not stated (we keep ≤ 1 hour) | Not stated (we credit) | Live adapter, offline tests |
| AuctionHouse.fyi | Yes (`forever.normal.horde.us`, US only) | Optional; contributor or premium for live, depth, volume | Hourly answers, 7 days history | Not stated (we keep ≤ 1 hour) | Not stated (we credit) | Live adapter, offline tests |
| Umbral Market | Yes (set `B` "PvE", Horde house 114) | None | 200/min per endpoint; asks for about one call per house per hour (we cap at 30/min) | Not stated; no resale or republishing as our own feed (we keep ≤ 1 hour) | Visible "Data by Umbral Market" link; item names link to its item page | Live adapter, tested against real answers |
| AuctionHouse TK | Yes (`us-2-114`) | None | Poll at most hourly | Not stated (Blizzard-derived, so we use 30 days) | Link appreciated | Not enabled: response fields need checking |

Enable a live provider by adding it to `LIVE_PROVIDERS` in `.env` (and its key if you have one), for example `LIVE_PROVIDERS=ahledger,umbral-market`. Nothing is called until you do.

AHPrice runs in **batch mode** by default (`AHPRICE_BATCH_MINUTES=15`): every 15 minutes the bot downloads every priced item of the market in one call (`/api/v1/export/prices.csv`, free tier) and answers `/price`, `/deals` and `/invest` from that download until the next one, so commands never spend AHPrice's budget. 15 minutes is 96 calls a day, inside the free 100 (and 4 an hour of 10); the bot refuses a pace that would not fit. AHPrice's own data changes about hourly, so roughly one download in four brings new prices. The download lives only in the bot's memory and expires after an hour; it is never written to the database, and a failed download keeps the previous one until then. `/ping` shows when the last download ran. Set `AHPRICE_BATCH_MINUTES=0` to call AHPrice per command instead.

Umbral Market needs no key. It gives Blizzard's hourly prices for every item in one call (`/items`), which `/deals`, `/invest` and valuations use as a reference; `/price` asks for the single item. It has no per-listing data, so book walks still come from a stored snapshot. Its `/houses` answer maps Normal Horde US to house 114, matching the Blizzard house id this project expected.

## Discord setup (you do this)

1. Go to https://discord.com/developers/applications and choose **New Application** (for example "Forever Gold Ledger").
2. **General Information:** copy the Application ID into `DISCORD_APPLICATION_ID`.
3. **Bot:** choose **Reset Token** and put the token in `DISCORD_TOKEN`. Turn **Public Bot** off. Leave all three Privileged Gateway Intents off; the bot only uses the Guilds intent and never reads messages.
4. **Installation:** under Installation Contexts keep **Guild Install** only. You can set Install Link to None; `pnpm bot:invite-url` prints the link.
5. **OAuth2:** copy the Client Secret into `DISCORD_CLIENT_SECRET` and add the redirect `<DASHBOARD_URL>/api/auth/callback` (locally `http://localhost:3000/api/auth/callback`). The dashboard only asks for the `identify` scope.
6. In the Discord app, turn on **Settings → Advanced → Developer Mode**. Right-click your test server and copy its ID into `DISCORD_GUILD_ID` and `DISCORD_ALLOWED_GUILD_IDS`. Right-click yourself and copy your user ID into `DISCORD_ALLOWED_USER_IDS`.
7. Generate `SESSION_SECRET` (for example `openssl rand -base64 48`).
8. Run `pnpm bot:invite-url`, open the link, pick your test server and authorize. It asks for the `bot` and `applications.commands` scopes and one permission, **Pin Messages**, so `/panel` can pin itself.
9. Run `pnpm bot:register` (registers in `DISCORD_GUILD_ID` and every server in `DISCORD_ALLOWED_GUILD_IDS`, appear instantly; `--dry-run` prints the payload), then `pnpm bot` and try `/ping`.

### Add the bot to another server

1. Copy the new server's ID (right-click it with Developer Mode on) and add it to `DISCORD_ALLOWED_GUILD_IDS`, comma-separated, for example `DISCORD_ALLOWED_GUILD_IDS=316341274166820866,123456789012345678`.
2. Run `pnpm bot:invite-url`, open the link, pick the new server and authorize. You need **Manage Server** there. (`pnpm bot:invite-url -- --guild <id>` prints a link locked to one server, handy to send to that server's owner.)
3. Run `pnpm bot:register`. It registers the commands in every allowed server and tells you if the bot isn't in one yet.
4. Restart `pnpm bot` so it reads the new allowlist.
5. If `DISCORD_ALLOWED_USER_IDS` is set, only those people can use the bot. Add your friends' user IDs, or leave it empty to let everyone in the allowed servers use it.

For a channel in a server the bot is already in, nothing is needed: commands work in every channel the bot can see. For a private channel, add **Forever Gold Ledger** in the channel's **Permissions**.

`pnpm bot:register -- --global` registers the commands once for every server the bot is in instead, and removes the per-server copies so nothing shows twice. Discord can take up to an hour to show global commands, and the allowlist still decides where they work.

## Blizzard Battle.net setup (you do this)

1. Sign in at https://develop.battle.net, open **API Access** and create a client. No redirect URL is needed (the app uses the client-credentials flow). Review the Blizzard Developer API Terms of Use before using the data; the 30-day retention limit is already enforced.
2. Put the client ID and secret in `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET`. Keep them out of git.
3. The WoW Forever route is **not verified**. The PRD's observation is namespace `dynamic-forever-us`, ruleset 2, Horde house 114. The path is configurable with `BLIZZARD_AUCTIONS_PATH` (default `/data/wow/auctions/{houseId}`; the Classic-style form is `/data/wow/connected-realm/<realmId>/auctions/{houseId}`).
4. Run `MARKET_PROVIDER=blizzard pnpm market:probe 2840 2589 <a gear item id>`. It fetches one snapshot, prints counts and the cost of 20 Copper Bar and Linen Cloth, and stores nothing. Compare with in-game prices, then set `MARKET_PROVIDER=blizzard`. With PGlite (the default) the bot ingests a snapshot at start and at :05 past every hour by itself, so `pnpm bot` is all you run; with Postgres run `pnpm worker` alongside it (`MARKET_INGEST_IN_BOT` overrides this).
5. Item icons come with the same client: `/price`, `/buy`, `/list`, `/sell`, `/craft record` show the item's icon at the top right, and `/deals` and `/craft opportunities` show the top pick's. Icons come from `/data/wow/media/item/{id}`; Forever's static namespace isn't documented, so `BLIZZARD_MEDIA_NAMESPACES` lists the ones to try in order (default `static-forever-us,static-classic1x-us,static-classic-us`; `none` turns icons off). Each icon is fetched once and kept in memory; a reply waits at most 0.8 s for one, and goes without it if Blizzard is slow.

## Testing

`pnpm test` runs 113 tests, including provider parsing (from each provider's documented formats), caching and rate limits, source selection and cross-checks, and: integer currency, partial sales, crafting cost conservation, insufficient stock, duplicate and concurrent interaction ids, stale data blocking buy signals, book-walking quotes, the 74s 40c worked example, America/Chicago DST, market mismatch rejection, ingestion idempotency, TTL purge, Blizzard payload normalization (mocked fetch), the full buy → craft → list → sell cycle reconciling between `/portfolio` and the dashboard view, command registration payloads and session cookies.

Ledger tests can also run against real Postgres:

```bash
TEST_DATABASE_URL=postgres://fgl:fgl@localhost:5432/fgl_test pnpm vitest run packages/ledger
```

## Known gaps

- No live market data yet: every provider adapter is tested offline against its documented format only. Blizzard's route and house mapping need checking; AHledger's single-item JSON nesting and AuctionHouse.fyi's item key are inferred from the docs; AuctionHouse TK needs one look at a real response before its parser is written.
- AuctionHouse.fyi says WoW Forever has no Blizzard auction API, while AuctionHouse TK says it reads Blizzard's hourly snapshots for house 114. `pnpm market:probe` with a Blizzard key settles it.
- The catalog comes from Umbral Market: every item seen on the Normal Horde US auction house plus profession recipes. Reagents never listed there get a placeholder name (`Item <id>`), so searching for them by name does not work.
- Vendor sell prices (Vendor flips) come from the game's item table on [Wago Tools](https://wago.tools), downloaded weekly. Forever's table lacks about 40% of auction items, so those use Classic Era's price and are marked "check vendor price". About 3% of auction items are in neither and never show.
- Quest chains, quest givers and drops come from [QuestieDB](https://github.com/Questie/QuestieDB), a community database, joined with Blizzard's own quest pages for rewards. The bot downloads them at first start and then weekly; none of it is in this repository, because QuestieDB's license isn't settled. New Forever quests can be missing or have no giver yet. `GAME_DATA=none` turns `/source` and upgrades off.
- Gear upgrades compare stats with simple weights per class and main talent tree (`packages/market/src/gear-score.ts`). They are not a simulation, and enchants, set bonuses and special effects don't count. Stats come from the game's tables on Wago Tools, which matched worn gear on about 97-99% of the items that can be judged, and the finalists are checked against Blizzard's item pages. Classic items without a random suffix ("of the Bear") can't be judged, because Forever changed them and nobody publishes their new stats; the reply says how many were left out.
- Talent trees (`packages/market/src/talents.ts`) come from Blizzard's talent-tree pages and are kept for a day. If they can't be loaded in time, the page lists the talents by name instead.
- Item effects (`packages/market/src/item-effects.ts`) are put together from the game's spell tables. Of 178 worn items with effects, 161 read exactly as in Blizzard's own tooltip; most of the others differ because the number grows with the wearer's level. Classic items without a random suffix show effects but no stats, and "about" before their damage.
- Demand and time-to-sell are heuristics from listed supply, labelled as such. Sales per day on /price are estimated from listings that vanish between hourly scans.
- Alerts cover watchlist prices, flips, stop-loss and a morning digest, not the PRD's supply, trend or risk signals yet. /backtest replays /deals over stored hourly prices.
- Dashboard: no web forms for crafting or listing yet (Discord has them), and Discord OAuth sign-in has not been run against a real application.
- The Docker stack (Postgres, migrations, worker, backups, `pnpm db:copy`) has been built and run, but the bot has not yet connected to Discord from inside Docker.
