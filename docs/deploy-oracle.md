# Free hosting on Oracle Cloud (Always Free)

Runs the app 24/7 on a free Oracle Cloud server in Sydney, with HTTPS. The database stays on
Supabase (nothing to move). Alarms run inside the server (about 1 s precision), the BetsAPI sync has
no CPU limit, and cron-job.org is only used to email you if the site goes down.

```
Phone / PC ──HTTPS──▶ Caddy (certificates) ──▶ app (Next.js + alarms + sync) ──▶ Supabase
                      └────────── one Oracle server, Docker Compose ──────────┘
```

Time: about an hour. Cost: $0 on a free-only account (Oracle doesn't charge it at all).

---

## 1. Create the Oracle account

1. Sign up at <https://www.oracle.com/cloud/free/>.
2. **Home region: Australia East (Sydney).** It can't be changed later, and free servers can only be made there.
3. Use your real name and address, matching your card (VPNs and prepaid/virtual cards often get rejected).
   The card is only checked; a free-only account is never charged.
4. Don't upgrade to Pay As You Go. Stay free-only: anything over the free limits just doesn't work, so there's no bill.

## 2. Create the server

Console (<https://cloud.oracle.com>) → **☰ → Compute → Instances → Create instance**.

| Setting | Choose |
| --- | --- |
| Name | `tt-alarms` |
| Image | **Change image → Canonical Ubuntu 24.04** (not "Minimal") |
| Shape | **Change shape → Ampere → VM.Standard.A1.Flex**, **1 OCPU, 2 GB memory** (shows "Always Free-eligible"). If 2 GB isn't offered, 3 GB. |
| Networking | Create a new virtual cloud network and **public subnet**; **Assign a public IPv4 address: yes** |
| SSH keys | **Generate a key pair for me → Save private key** (keep this file safe; it's the only way in) |
| Boot volume | Leave the default (~47 GB) |

Click **Create**. After a minute it shows **Running** and a **Public IP address**: note it.

- **"Out of capacity for shape VM.Standard.A1.Flex"**: Sydney's free ARM servers are taken. Try again in a few hours (early morning often works).
- **Why only 2 GB:** Oracle may stop a free server that looks idle for 7 days (CPU, network *and* memory all under 20%).
  The app uses well over 20% of 2 GB, so it never looks idle. Don't pick 12 or 24 GB "because it's free".

## 3. Open ports 80 and 443 in Oracle's firewall

Instance page → **Networking** (or the subnet link) → the **subnet** → **Security** / **Security Lists** →
**Default Security List** → **Add Ingress Rules**, twice:

| Source CIDR | IP protocol | Destination port |
| --- | --- | --- |
| `0.0.0.0/0` | TCP | `80` |
| `0.0.0.0/0` | TCP | `443` |

(Port 22 for SSH is already open.)

## 4. Get a free web address (DuckDNS)

1. Go to <https://www.duckdns.org>, sign in (GitHub/Google).
2. Add a subdomain, e.g. `tt-alarms` → you get `tt-alarms.duckdns.org`.
3. Put the server's **public IP** in **current ip** → **update ip**.

## 5. Log in to the server

On Windows (PowerShell), in the folder with the downloaded key (`ssh-key-….key`):

```powershell
icacls .\ssh-key.key /inheritance:r
icacls .\ssh-key.key /grant:r "$($env:USERNAME):(R)"
ssh -i .\ssh-key.key ubuntu@YOUR_PUBLIC_IP
```

(Use your key's real file name. The two `icacls` lines stop SSH refusing the key with "UNPROTECTED PRIVATE KEY FILE".)
On macOS/Linux: `chmod 600 ssh-key.key && ssh -i ssh-key.key ubuntu@YOUR_PUBLIC_IP`.

## 6. Prepare the server (copy-paste, once)

```bash
# Updates (security updates then install themselves daily: Ubuntu's unattended-upgrades is on by default)
sudo apt update && sudo apt -y upgrade

# 4 GB swap: building the app needs more than 2 GB of memory
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Ubuntu's own firewall on Oracle blocks everything but SSH: allow web traffic too
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save

# Docker
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu
exit
```

Log in again (step 5's `ssh` line) so the Docker permission applies.

## 7. Get the app and its settings

```bash
git clone https://github.com/reflex441/table-tennis.git
cd table-tennis
cp .env.example .env
nano .env
```

Copy every value from **Vercel → your project → Settings → Environment Variables** (click the eye to see each one).
Keep them **exactly the same**, especially:

| Variable | Why it must match Vercel |
| --- | --- |
| `DATABASE_URL`, `DIRECT_URL` | Same Supabase database (all your data) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | New keys would break push notifications |
| `SESSION_SECRET` (if set), `CRON_SECRET`, `ACCESS_CODE`, `BETSAPI_TOKEN`, `STORAGE_LIMIT_MB`, … | Same behaviour as before |

Then add one line at the end:

```
DOMAIN=tt-alarms.duckdns.org
```

(`SCHEDULER_MODE` doesn't matter: the Oracle setup always uses `inprocess`.)
Save in nano with **Ctrl+O, Enter**, quit with **Ctrl+X**.

## 8. Start it

```bash
sh deploy/oracle/update.sh
```

The first build takes about 10–20 minutes on one ARM CPU. Then watch it start:

```bash
docker compose -f deploy/oracle/docker-compose.yml --env-file .env logs -f
```

Look for `Ready` from the app and `certificate obtained successfully` from Caddy (Ctrl+C stops watching; the app keeps running).
Open **https://tt-alarms.duckdns.org**: enter the access code, sign in, done.

## 9. After it works

1. **cron-job.org**: edit the old job (it calls Vercel) →
   URL `https://tt-alarms.duckdns.org/api/health`, every **5 minutes**, no header needed,
   and turn on **notify me when the execution fails**. It's now just a "site is down" email (the alarms run on the server).
2. **Each device**: open the new address, enter the access code, sign in and turn **notifications on again**
   (push permission belongs to the web address).
3. **Windows app**: GitHub → **Actions → Windows app → Run workflow** with the new address (or change the `APP_URL` repository variable), install the new build.
4. **Vercel**: leave it paused, or delete the project. If it ever comes back, it's harmless (alarms are claimed in the database, so nothing is sent twice), but turn off its auto-deploys so it doesn't run up CPU again.

## 10. Check it won't be stopped as idle

A few hours after starting:

```bash
free -m
docker stats --no-stream
```

In `free -m`, **used** should be at least ~25% of **total** (e.g. 500+ of ~1900 MB). It normally is.
If it isn't, nothing breaks; Oracle could just stop the server after 7 quiet days, and the cron-job.org email tells you. Start it again from the console (**Instances → tt-alarms → Start**).

---

## Everyday

| To do | Command (in `~/table-tennis`) |
| --- | --- |
| Update to the latest code | `sh deploy/oracle/update.sh` |
| See logs | `docker compose -f deploy/oracle/docker-compose.yml --env-file .env logs -f --tail 100 web` |
| Restart | `docker compose -f deploy/oracle/docker-compose.yml --env-file .env restart web` |
| Change a setting | `nano .env`, then `sh deploy/oracle/update.sh` |
| Disk space | `df -h /` (old images are pruned by `update.sh`) |

After a reboot (`sudo reboot`, or Oracle maintenance) everything starts by itself (`restart: unless-stopped`).

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Site doesn't load at all | Check both firewalls: step 3 (Oracle security list) and step 6 (`sudo iptables -L INPUT -n --line-numbers` should show ACCEPT for 80 and 443 above the REJECT line). |
| Caddy logs "challenge failed" / no certificate | DuckDNS must point to the server's current public IP (step 4), and port 80 must be open. Caddy retries by itself. |
| Build stops with "Killed" / out of memory | The swap file is missing: `swapon --show` should list `/swapfile` (step 6). |
| `permission denied … docker.sock` | Log out and back in after `usermod` (step 6). |
| Database errors in the logs | `DATABASE_URL` / `DIRECT_URL` must match Vercel's exactly (including the password). A value containing `$` must be in single quotes in `.env` (`'...'`), or Docker treats `$` as a variable. |
| Public IP changed (server was recreated) | Update it on DuckDNS. A stop/start keeps the same IP. |
| Server shows **Stopped** in Oracle | Idle reclaim or maintenance: **Start** it; see step 10. |
