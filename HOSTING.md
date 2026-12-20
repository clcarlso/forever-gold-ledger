# Running the bot 24/7

`pnpm bot` in a PowerShell window stops when the window closes. For 5 to 10 friends, run the
Docker stack instead. It starts Postgres, the Discord bot, the hourly market worker and a nightly
backup, restarts any of them that crash, and comes back by itself after a reboot.

| Service | What it does |
| --- | --- |
| `db` | Postgres 16. Data lives in the `pgdata` Docker volume, so rebuilding never loses it. |
| `migrate` | Applies migrations and loads the item catalog, then exits. |
| `bot` | The Discord bot. |
| `worker` | Hourly Blizzard snapshot download and 30-day purge (the bot no longer does this itself). |
| `backup` | `pg_dump` once a day into `./backups`, keeping the newest 14. |
| `web` | Optional dashboard (`--profile dashboard`). Off by default. |

## Option A: an always-on Windows PC (free)

### 1. Install Docker Desktop

1. Install [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) with the WSL 2 backend (the installer's default).
2. Open Docker Desktop, then **Settings > General**: turn on **Start Docker Desktop when you sign in to your computer**.
3. Check it works: `docker version` in PowerShell shows a Server section.

### 2. Keep the PC awake

- **Settings > System > Power**: set "When plugged in, put my device to sleep after" to **Never**. The screen can still turn off.
- Docker Desktop starts when you sign in, so after a Windows Update restart the bot is down until someone signs in. Either sign in after updates, or set active hours under **Settings > Windows Update > Advanced options** so restarts happen when you are around.

### 3. Add two lines to `.env`

In `C:\Users\<you>\GitHub\forever-gold-ledger\.env` (the same file the bot already uses):

```
POSTGRES_PASSWORD=<any long random string>
DISCORD_ALLOWED_GUILD_IDS=<your server id>
```

The image runs in production mode, which refuses to start without a guild allowlist.
Keep `DATABASE_URL=pglite://...` as it is: Docker replaces it with the Postgres address, and
`pnpm bot` outside Docker keeps working with PGlite if you ever need it.

If `MARKET_PROVIDER=blizzard`, the worker downloads the order books every hour at :05.
`MARKET_INGEST_IN_BOT` is ignored in Docker (the worker always owns the download).

### 4. Stop the old bot and start the stack

Close the PowerShell window running `pnpm bot` (or press Ctrl+C), then in the repo folder:

```powershell
docker compose up -d --build
docker compose ps          # db, bot, worker, backup: "Up"; migrate: "Exited (0)"
docker compose logs -f bot # Ctrl+C stops following; the bot keeps running
```

The first build takes a few minutes.

### 5. Bring your existing data over (once)

Your characters, settings, ledger and stored Blizzard snapshots are in the PGlite folder `.data\pglite`.
Copy them into Postgres while the bot is stopped:

```powershell
docker compose stop bot worker
pnpm db:copy --from pglite://./.data/pglite --to postgres://fgl:<POSTGRES_PASSWORD>@localhost:5432/fgl
docker compose start bot worker
```

It prints each table and its row count. A fresh Postgres is simply filled. If the Postgres
already has users (someone used the Docker bot before the copy), it stops and asks for `--replace`,
which deletes what is in Postgres first. Keep `.data\pglite` until you have checked the bot in Discord.

## Everyday commands

```powershell
docker compose ps                       # what is running
docker compose logs --tail 50 bot       # recent bot output (also: worker, migrate, backup)
docker compose restart bot              # restart after editing .env
git pull; docker compose up -d --build  # update to the latest code
docker compose exec bot pnpm bot:register   # re-register slash commands after an update that adds some
docker compose exec bot pnpm catalog:sync   # refresh the item catalog
docker compose down                     # stop everything (data is kept)
```

Never run `docker compose down -v`: `-v` deletes the database volume.

## Backups and restore

A dump lands in `backups\fgl-YYYYMMDD-HHMM.dump` at start and every 24 hours after. Copy that folder
somewhere else (OneDrive is fine for the dumps, just not for a live database). To restore one:

```powershell
docker compose stop bot worker
docker compose exec backup pg_restore -d fgl --clean --if-exists /backups/fgl-20261220-1943.dump
docker compose start bot worker
```

## Option B: a small Linux server

The same files run unchanged on any Linux VPS with Docker (Ubuntu 24.04: `curl -fsSL https://get.docker.com | sh`).
The bot only makes outbound connections, so no ports need opening; Postgres stays bound to the server's
own localhost. Copy the repo and `.env` over, run `docker compose up -d --build`, and to move data
from the PC, restore the newest dump from `backups` as above. 1 GB of RAM is too tight for the build;
pick 2 GB or more.
