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

Commands below that start with `docker compose` run in the repo folder: `/opt/forever-gold-ledger`
on a server, or the repo folder in PowerShell on a PC.

## Option A: a small Linux server (about $5 to $12 a month)

Any Ubuntu 24.04 VPS with **at least 2 GB of RAM** works (4 GB builds faster). The bot only makes
outbound connections, so it needs no domain and no open ports. A US location is a little closer to
Blizzard's US API, but anywhere works.

### 1. Rent the server

Create an Ubuntu 24.04 server at the provider you picked and add your SSH key when it asks (on Windows,
`ssh-keygen` in PowerShell makes one; paste the contents of `C:\Users\<you>\.ssh\id_ed25519.pub`).
Note the server's IP address. Check you can log in: `ssh root@<server ip>`.

### 2. Run the setup script on the server

```bash
curl -fsSL https://raw.githubusercontent.com/clcarlso/forever-gold-ledger/main/deploy/setup-ubuntu.sh | bash
```

It installs Docker, adds 2 GB of swap, turns on the firewall (SSH only) and automatic security
updates, and clones the repo into `/opt/forever-gold-ledger`.

### 3. Copy your `.env` up (from the PC)

First add two lines to the `.env` on your PC:

```
POSTGRES_PASSWORD=<any long random string>
DISCORD_ALLOWED_GUILD_IDS=<your server id>
```

The image runs in production mode, which refuses to start without a guild allowlist. Keep
`DATABASE_URL=pglite://...` as it is: Docker replaces it with the Postgres address. Then, in
PowerShell in the repo folder:

```powershell
scp .env root@<server ip>:/opt/forever-gold-ledger/.env
```

Secrets only travel over SSH this way; never paste them into chat.

### 4. Stop the bot on the PC and copy your data up

Stop `pnpm bot` on the PC (Ctrl+C) so the PGlite folder is not in use, then:

```powershell
scp -r .data\pglite root@<server ip>:/opt/forever-gold-ledger/pglite-import
```

### 5. Start the stack and import the data (on the server)

```bash
cd /opt/forever-gold-ledger
docker compose up -d --build db migrate          # first build takes a few minutes
chmod -R a+rwX pglite-import
docker compose run --rm --no-deps -v ./pglite-import:/import migrate pnpm db:copy --from pglite:///import
docker compose up -d                             # bot, worker, backup
docker compose ps                                # db, bot, worker, backup "Up"; migrate "Exited (0)"
docker compose logs --tail 30 bot
```

`db:copy` prints each table and its row count. Try a few commands in Discord, then delete
`pglite-import` on the server. Keep `.data\pglite` on the PC for a while as a fallback, and don't run
`pnpm bot` on the PC again: two copies of the bot would both answer.

To update later: `cd /opt/forever-gold-ledger && git pull && docker compose up -d --build`.
To keep a copy of the backups on your PC: `scp -r root@<server ip>:/opt/forever-gold-ledger/backups .`

## Option B: a Windows PC at home (free)

Best on a spare PC. Four double-click scripts in `deploy\windows` switch it between
**Server Mode** (awake, bot running, back by itself after a restart) and **PC Mode** (normal desktop).

| Script | What it does |
| --- | --- |
| `Server Mode.cmd` | Saves your power settings, then turns off sleep and hibernate while plugged in (the screen still turns off after 10 minutes), adds a sign-in task that starts Docker Desktop and the bot, and builds and starts the stack now. Asks for admin once. Safe to run again. |
| `PC Mode.cmd` | Stops the bot (data is kept), removes the sign-in task, puts your power settings back, and quits Docker Desktop. |
| `Status.cmd` | Shows which mode the PC is in, whether each service is up, and the latest bot and worker logs. Changes nothing. |
| `Update.cmd` | `git pull`, rebuild and restart, then refresh the slash commands in Discord. |

### 1. One-time setup

1. Install [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) (WSL 2 backend, the installer's default) and [Git for Windows](https://git-scm.com/download/win). Open Docker Desktop once and accept its terms.
2. Clone the repo, e.g. in PowerShell: `cd ~; git clone https://github.com/clcarlso/forever-gold-ledger`
3. Copy `.env` from the PC that ran the bot into the new repo folder (USB stick or network share), and add:
   ```
   POSTGRES_PASSWORD=<any long random string>
   DISCORD_ALLOWED_GUILD_IDS=<your Discord server id>
   ```
   The image runs in production mode, which refuses to start without a guild allowlist. Keep
   `DATABASE_URL=pglite://...` as it is: Docker replaces it with the Postgres address.
4. So the bot comes back after a Windows Update restart or a power cut (the scripts can't set these):
   - **Automatic sign-in:** run `netplwiz`, untick "Users must enter a user name and password", enter your password. If the box is missing, first turn off **Settings > Accounts > Sign-in options > "For improved security, only allow Windows Hello sign-in"**.
   - **BIOS:** set **Restore on AC Power Loss** (or "After Power Failure") to **Power On**.
   - Optional: **Settings > Windows Update > Advanced options > Active hours** so restarts happen overnight.

### 2. Bring your existing data over (once)

Your characters, settings, ledger and stored Blizzard snapshots are in the old PC's `.data\pglite`
folder. Stop `pnpm bot` there, copy that folder into the new repo folder, and rename it `pglite-import`.
Then, in PowerShell in the new repo folder:

```powershell
docker compose up -d --build db migrate
docker compose run --rm --no-deps -v ./pglite-import:/import migrate pnpm db:copy --from pglite:///import
```

It prints each table and its row count. A fresh Postgres is simply filled; one that already has users
asks for `--replace`, which deletes what is in it first. Node and pnpm are not needed on this PC.
Don't run `pnpm bot` on the old PC again, or two copies of the bot will answer.

### 3. Switch on Server Mode

Double-click `deploy\windows\Server Mode.cmd`. When it says **SERVER MODE IS ON**, the bot is live.
Turn the monitor off and leave the PC running. To look at logs, turn the monitor on or connect with
Chrome Remote Desktop (free, works with the monitor off), then double-click `Status.cmd`.

To use the PC normally again, double-click `PC Mode.cmd`; `Server Mode.cmd` brings the bot back.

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
