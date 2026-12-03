# Hexlands on a VPS: production + staging, deployed over SSH

This is a step-by-step guide. Every command is written out, with a note on what it does, so you can type them yourself and understand the result. Run everything as **root** on the VPS unless a step says otherwise. Replace `YOURDOMAIN.com` with your real domain and `YOUR_VPS` with the server's address.

## What you are building

```
friends' laptops ──ssh──▶ user hexlands_deploy (can only run one script) ──▶ builds a release
browsers ──https──▶ nginx ──▶ 127.0.0.1:3000  hexlands.service          (runs as hexlands)
                          └─▶ 127.0.0.1:3001  hexlands-staging.service  (runs as hexlands_staging)
```

Three users, each with as little power as possible:

| User | What it does | What it can write to |
|---|---|---|
| `hexlands` | runs the production game | `/opt/hexlands/data/prod` only |
| `hexlands_staging` | runs the staging game | `/opt/hexlands/data/staging` only |
| `hexlands_deploy` | receives friends' SSH commands, pulls and builds | `/opt/hexlands/deploy` only |

Everything lives in one folder, `/opt/hexlands`:

```
/opt/hexlands/                 owned by root
  admin/                       root   the deploy scripts, and the file of friends' SSH keys
    keys/hexlands_deploy
  backups/                     root   a backup of a game's data, made before each restart (mode 700)
  data/prod/                   hexlands          production games (mode 700)
  data/staging/                hexlands_staging  staging games (mode 700)
  deploy/                      hexlands_deploy
    repo/                      a clone of the GitHub repository
    releases/<commit>/         one built copy per commit, never edited afterwards
    live/prod    -> releases/… the release production runs
    live/staging -> releases/… the release staging runs
    state/                     what is deployed where, by whom, and when
```

**Why root owns the top folders.** Whoever owns a folder can rename or delete anything inside it, even files owned by someone else. The deploy user runs code from the repository (the build), so it must never own `/opt/hexlands` or `admin/`, or a bad commit could replace the scripts that run as root. It only owns `deploy/`.

**What this protects, and what it doesn't.** Anyone who can push to the GitHub repository can run code on this VPS as `hexlands_deploy` and the two game users. These steps stop that from becoming root, and from touching your other sites. They don't stop it from damaging the game's own data, which is why backups are made. Only give repository write access to people you trust with the game.

## Before you start

- **This guide has not been run on a real VPS.** The deploy scripts were tested with stand-ins for `sudo`, `npm` and `systemctl`, and the real `sshd` and `visudo` accepted the config files below. Everything else (users, systemd, nginx, certbot) is untested. If something doesn't work, "If something doesn't work" at the end lists the likeliest causes.
- You need a VPS with **systemd and nginx already installed**, root access, and **two DNS names** pointing at the VPS: `hexlands.YOURDOMAIN.com` and `staging.hexlands.YOURDOMAIN.com`.
- Keep an SSH session to the VPS **open** while you do step 6, so a mistake in the SSH settings can't lock you out.

---

## 1. Check the prerequisites

```bash
node -v && command -v node
```
Prints Node's version and where it lives. You need **22 or newer** (the code was developed on 26), at `/usr/bin/node` or `/usr/local/bin/node`. Node installed with nvm only exists inside one user's shell, so systemd and the deploy user couldn't find it. If it's missing, install it system-wide (for example NodeSource's packages, or unpack the official tarball into `/usr/local`).

```bash
nginx -v && systemctl --version | head -n 1
```
Confirms nginx and systemd are there.

```bash
apt update
apt install -y git curl util-linux sudo openssh-client
```
Installs what the scripts use: `git` (fetch the code), `curl` (health checks), `util-linux` (`flock`, which stops two deploys running at once, and `runuser`, which runs a command as another user), `sudo` (`visudo` checks the sudo rule), and `openssh-client` (`ssh-keygen`). These commands are for Debian and Ubuntu; use your distribution's package manager otherwise.

## 2. Create the three users

```bash
useradd --system --no-create-home --shell /usr/sbin/nologin hexlands
useradd --system --no-create-home --shell /usr/sbin/nologin hexlands_staging
```
Makes the two game users. `--system` gives them a low user ID and no password expiry, `--no-create-home` skips a home folder they don't need, and `--shell /usr/sbin/nologin` means nobody can log in as them.

```bash
useradd --create-home --shell /bin/bash hexlands_deploy
passwd -l hexlands_deploy
```
Makes the deploy user. It needs a real shell (`/bin/bash`) because SSH runs the forced command through the user's shell. `passwd -l` locks its password, so the only way in is an SSH key.

## 3. Create the folders

```bash
install -d -o root -g root -m 755 /opt/hexlands
install -d -o root -g root -m 755 /opt/hexlands/admin
install -d -o root -g root -m 755 /opt/hexlands/admin/keys
install -d -o root -g root -m 700 /opt/hexlands/backups
install -d -o root -g root -m 755 /opt/hexlands/data
install -d -o hexlands         -g hexlands         -m 700 /opt/hexlands/data/prod
install -d -o hexlands_staging -g hexlands_staging -m 700 /opt/hexlands/data/staging
install -d -o hexlands_deploy -g hexlands_deploy -m 755 /opt/hexlands/deploy
install -d -o hexlands_deploy -g hexlands_deploy -m 755 /opt/hexlands/deploy/releases /opt/hexlands/deploy/state /opt/hexlands/deploy/live
```
`install -d` creates a folder and sets its owner (`-o`), group (`-g`) and permissions (`-m`) in one go. The permission numbers: **755** means the owner can read, write and enter it, and everyone else can only read and enter. **700** means only the owner can do anything. So each game's data is private to its own user, the backups are private to root, and the folders that hold scripts can't be changed by anyone but root.

Check the result:
```bash
ls -ld /opt/hexlands /opt/hexlands/* /opt/hexlands/data/* /opt/hexlands/deploy/*
```
`/opt/hexlands`, `admin`, `backups` and `data` must say `root root`; `data/prod` must say `hexlands`; `data/staging` must say `hexlands_staging`; and everything under `deploy` must say `hexlands_deploy`.

## 4. Give the deploy user read-only access to GitHub

```bash
install -d -o hexlands_deploy -g hexlands_deploy -m 700 /home/hexlands_deploy/.ssh
runuser -u hexlands_deploy -- ssh-keygen -t ed25519 -N '' -C hexlands-vps -f /home/hexlands_deploy/.ssh/github_deploy
```
Makes the deploy user's `.ssh` folder (private to it), then creates a key pair there as that user. `-N ''` means no passphrase, since the script has to use it unattended. `runuser -u NAME -- COMMAND` runs one command as another user.

```bash
ssh-keyscan -t ed25519 github.com | runuser -u hexlands_deploy -- tee -a /home/hexlands_deploy/.ssh/known_hosts
```
Fetches GitHub's server key and records it as trusted, so the deploy user's first connection doesn't stop to ask. (This trusts whatever answers right now. To be stricter, compare the key with the fingerprints GitHub publishes in its documentation.)

```bash
cat > /home/hexlands_deploy/.ssh/config <<'EOF'
Host github.com
    IdentityFile /home/hexlands_deploy/.ssh/github_deploy
    IdentitiesOnly yes
EOF
chown hexlands_deploy:hexlands_deploy /home/hexlands_deploy/.ssh/config
chmod 600 /home/hexlands_deploy/.ssh/config
```
Tells SSH to use that key whenever the deploy user connects to GitHub. (Written as root, so the `chown` and `chmod` hand it to the deploy user and keep it private.)

```bash
cat /home/hexlands_deploy/.ssh/github_deploy.pub
```
Prints the **public** half of the key. On GitHub, open the repository, then **Settings → Deploy keys → Add deploy key**, paste it, and leave **"Allow write access" unticked**. A read-only deploy key can fetch the code but can't change the repository.

```bash
runuser -u hexlands_deploy -- ssh -T git@github.com
```
Tests the connection. It should say `Hi simaomenesesjoao/Hexlands! You've successfully authenticated, but GitHub does not provide shell access.`

```bash
runuser -u hexlands_deploy -- git clone git@github.com:simaomenesesjoao/Hexlands.git /opt/hexlands/deploy/repo
```
Clones the repository into `deploy/repo`, as the deploy user.

## 5. Install the scripts, the services and the sudo rule

These are the files that run with root's authority, so **read them first**, and install a copy that only root can change:

```bash
cp -r /opt/hexlands/deploy/repo/deploy /root/hexlands-files
chown -R root:root /root/hexlands-files
```
The repository was cloned by the deploy user, so its files could change between you reading them and installing them. Copying to a folder only root can write closes that gap. Everything below uses that copy.

```bash
less /root/hexlands-files/hexlands-ctl
less /root/hexlands-files/hexlands-deploy
less /root/hexlands-files/sudoers.example
less /root/hexlands-files/hexlands.service
```
`hexlands-ctl` is the only script the deploy user can run as root, and it is about 50 lines. It takes fixed words (`restart prod`, `logs staging`, `clone-data`) and never a path or free text.

```bash
install -o root -g root -m 755 /root/hexlands-files/hexlands-deploy /opt/hexlands/admin/hexlands-deploy
install -o root -g root -m 755 /root/hexlands-files/hexlands-ctl    /opt/hexlands/admin/hexlands-ctl
```
Copies the two scripts into `admin/`, owned by root and runnable by everyone but writable only by root. `hexlands-deploy` is what friends' SSH logins run (as the deploy user). `hexlands-ctl` is what the deploy user may run as root.

```bash
install -o root -g root -m 644 /root/hexlands-files/hexlands.service         /etc/systemd/system/hexlands.service
install -o root -g root -m 644 /root/hexlands-files/hexlands-staging.service /etc/systemd/system/hexlands-staging.service
```
Installs the two systemd service files, which tell systemd how to start each game: which user, which folder, which command, which port and which sandbox limits. (Each unit only lets the game write to its own data folder.)

```bash
visudo -cf /root/hexlands-files/sudoers.example
```
Checks that the sudo rule has valid syntax. It must print `parsed OK`. **Never install a sudoers file that fails this check**: a broken one can lock everyone out of `sudo`.

```bash
install -o root -g root -m 440 /root/hexlands-files/sudoers.example /etc/sudoers.d/hexlands-deploy
```
Installs the rule. It says the deploy user may run exactly five commands as root, without a password, and nothing else: `hexlands-ctl restart prod`, `restart staging`, `logs prod`, `logs staging` and `clone-data`. Mode 440 means read-only even for root, as sudo requires.

```bash
systemctl daemon-reload
systemctl enable hexlands hexlands-staging
```
`daemon-reload` makes systemd re-read its service files. `enable` makes both services start at every boot. They don't start yet, because there is no code to run until the first deploy.

## 6. SSH: friends can run the deploy script, and nothing else

```bash
touch /opt/hexlands/admin/keys/hexlands_deploy
chmod 644 /opt/hexlands/admin/keys/hexlands_deploy
```
Creates the file that will list the friends' public keys. It lives under `admin/`, owned by root, **not** in the deploy user's home folder. If it were in the home folder, a malicious commit (built as the deploy user) could add its own key with no restrictions and get a shell.

Now tell sshd to use that file for the deploy user only. First see whether your sshd reads a drop-in folder:
```bash
grep -n '^Include' /etc/ssh/sshd_config
```
If it prints a line with `sshd_config.d` (the default on current Debian and Ubuntu), do this:
```bash
cat > /etc/ssh/sshd_config.d/50-hexlands.conf <<'EOF'
Match User hexlands_deploy
    AuthorizedKeysFile /opt/hexlands/admin/keys/hexlands_deploy
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    AllowTcpForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTTY no
EOF
```
If it printed nothing, append the same block to the **end** of `/etc/ssh/sshd_config` instead (for example `nano /etc/ssh/sshd_config`), after making a backup with `cp /etc/ssh/sshd_config /etc/ssh/sshd_config.bak`.

What each line does: `Match User hexlands_deploy` applies the lines below it to that user only. `AuthorizedKeysFile` points at the root-owned key list. The other lines turn off passwords, port forwarding, agent and X11 forwarding, and terminals.

```bash
sshd -t
```
Checks the whole sshd configuration for errors. It prints nothing if all is well. **Don't continue if it prints an error.**

```bash
sshd -T -C user=hexlands_deploy,host=localhost,addr=127.0.0.1 | grep -i -E 'authorizedkeysfile|permittty|passwordauthentication'
sshd -T -C user=nobody,host=localhost,addr=127.0.0.1         | grep -i -E 'authorizedkeysfile|permittty|passwordauthentication'
```
Asks sshd what settings it would use for each user. The first must show `/opt/hexlands/admin/keys/hexlands_deploy`, `permittty no` and `passwordauthentication no`. The second (an ordinary user) must show the normal defaults, proving the `Match` block affects only the deploy user.

```bash
systemctl reload ssh
```
Applies the change without dropping existing connections. (On some systems the service is called `sshd`: `systemctl reload sshd`.) Keep your current session open until you've tested a login in step 9.

### Adding a friend

Each friend creates a key pair on their own computer (`ssh-keygen -t ed25519`) and sends you the **public** key, which is the one line in `~/.ssh/id_ed25519.pub`. You then append one line to the key file:

```bash
echo 'command="/opt/hexlands/admin/hexlands-deploy alice",restrict ssh-ed25519 AAAAC3Nz...their-key... alice' >> /opt/hexlands/admin/keys/hexlands_deploy
```
Use only the first two fields from their file (the type and the long key data), then the name. What the line means:
- `command="…/hexlands-deploy alice"` forces that script to run **whatever** the friend types, and tells the script who is calling (that name shows in the deploy log).
- `restrict` switches off everything else: shells, port forwarding, agent forwarding.
- The trailing `alice` is just a label.

Rules: paste **only** a plain public key (never a line that starts with options such as `command=`, since those would replace yours), and don't register the same key under two names, because sshd always uses the first matching line.

To remove a friend, delete their line:
```bash
sed -i '/hexlands-deploy alice"/d' /opt/hexlands/admin/keys/hexlands_deploy
```
To see who has access: `cut -c1-70 /opt/hexlands/admin/keys/hexlands_deploy`.

Add your own key the same way, so you can run the first deploy.

## 7. nginx and HTTPS

```bash
sed 's/hexlands\.example\.com/hexlands.YOURDOMAIN.com/g' /root/hexlands-files/nginx-hexlands.conf > /etc/nginx/sites-available/hexlands
```
Takes the example nginx file, replaces the placeholder domain with yours (this covers both the production and the `staging.` name) and saves it as a new site. If your nginx uses `/etc/nginx/conf.d/` instead of `sites-available`, write to `/etc/nginx/conf.d/hexlands.conf` and skip the next command.

```bash
ln -s /etc/nginx/sites-available/hexlands /etc/nginx/sites-enabled/hexlands
```
Enables the site (a symbolic link into `sites-enabled`).

```bash
nginx -t && systemctl reload nginx
```
`nginx -t` checks all the configuration, including your other sites, and the `&&` means nginx is only reloaded if the check passes. A mistake therefore can't take your other sites down.

What the site file does: for each hostname, it passes every request on to the game listening on `127.0.0.1` (port 3000 for production, 3001 for staging). The three lines `proxy_http_version 1.1`, `Upgrade` and `Connection` are what let the game's live connection (a WebSocket) through. **Without them the page loads but the game never connects.**

```bash
apt install -y certbot python3-certbot-nginx
certbot --nginx -d hexlands.YOURDOMAIN.com -d staging.hexlands.YOURDOMAIN.com
```
Gets free HTTPS certificates from Let's Encrypt and edits the site to use them, renewing automatically. This only works once both DNS names point at the VPS. (If you already use certbot for your other sites, this is the same step.)

## 8. Firewall

Only three ports should be reachable from the internet: 22 (SSH), 80 and 443 (nginx). The game's own ports, 3000 and 3001, listen on `127.0.0.1` only.
```bash
ufw status
```
If ufw is active:
```bash
ufw allow OpenSSH
ufw allow 'Nginx Full'
```
Allow SSH **first**, so you can't lock yourself out. If you use a different firewall, or your provider has one in its control panel, check the same three ports there.

## 9. First deploy

From **your own computer** (not the VPS), using the key you added in step 6:

```bash
ssh hexlands_deploy@YOUR_VPS status
```
Should print "nothing deployed yet" for both environments and say whether each is answering.

```bash
ssh hexlands_deploy@YOUR_VPS deploy staging
```
Builds the `main` branch and starts the staging game. This is the first run of the build, so it takes a minute or two (`npm ci` downloads the dependencies). Then open `https://staging.hexlands.YOURDOMAIN.com`, create a room, add bots and play a few turns.

```bash
ssh hexlands_deploy@YOUR_VPS deploy production
```
Builds `main` again, runs the type check and unit tests, and starts production. Open `https://hexlands.YOURDOMAIN.com`.

Finally, prove it survives a reboot once: run `reboot` on the VPS, wait a minute, and check both sites come back.

## 10. Verify the setup

Run these on the VPS whenever you want to be sure nothing has drifted:

```bash
ls -ld /opt/hexlands /opt/hexlands/admin
```
Both must be owned by `root`, and the first column must not show a `w` for group or others (`drwxr-xr-x`).

```bash
find /opt/hexlands/admin \( ! -user root -o -perm /022 \)
```
Lists anything under `admin/` not owned by root or writable by anyone else. **It must print nothing.**

```bash
visudo -cf /etc/sudoers.d/hexlands-deploy
systemctl is-enabled hexlands hexlands-staging
systemctl status hexlands hexlands-staging --no-pager
nginx -t
```
The sudo rule parses, both services start at boot, both are running, and nginx's configuration is valid.

---

## Daily use (friends)

```bash
ssh hexlands_deploy@YOUR_VPS status                           # what is live where, and who deployed it
ssh hexlands_deploy@YOUR_VPS deploy staging feature/my-idea   # any branch, to look at it
ssh hexlands_deploy@YOUR_VPS deploy production                # always the main branch
ssh hexlands_deploy@YOUR_VPS rollback staging                 # or production: back one release
ssh hexlands_deploy@YOUR_VPS logs production                  # or staging
ssh hexlands_deploy@YOUR_VPS clone-data                       # copy production's games into staging
```

- **Try a change:** push your branch to GitHub, then `deploy staging your-branch`, and open the staging site. If your change affects saved games, run `clone-data` first so staging holds copies of the real games, and watch for a "DIVERGED" warning.
- **Ship it:** merge into `main`, then `deploy production`. A commit already tried on staging is not rebuilt: production gets exactly the same release. Production runs the type check and unit tests first and refuses to go live if they fail.
- **A deploy rolls back by itself** if the new server doesn't answer within about 30 seconds.
- **There is only one staging slot.** A deploy to staging replaces whatever was there, so look at `status` first.
- **Deploying restarts the game.** Players reload by themselves, but turn clocks restart, so avoid deploying to production in the middle of someone's turn.
- **Before each restart,** the game's data folder is backed up to `/opt/hexlands/backups` (the newest 20 per environment are kept).

## Maintenance

**Update the scripts, services or nginx file.** Deploys never update the files in `admin/` or `/etc`, on purpose, because they run as root. To change them: pull the repository on the VPS, copy the `deploy/` folder to a place only root can write, review it, and repeat the relevant parts of steps 5 and 7.
```bash
runuser -u hexlands_deploy -- git -C /opt/hexlands/deploy/repo pull
rm -rf /root/hexlands-files && cp -r /opt/hexlands/deploy/repo/deploy /root/hexlands-files && chown -R root:root /root/hexlands-files
diff -r /root/hexlands-files /opt/hexlands/admin        # compare, read what changed, then install the files you want
```

**Logs.** `journalctl -u hexlands -f` shows the production game's output live (use `hexlands-staging` for staging). Each game also keeps an `ops.log` in its data folder.

**Restore a backup.** Backups are `/opt/hexlands/backups/hexlands-prod-DATE.tgz` and contain the folder `prod/` (or `staging/`):
```bash
systemctl stop hexlands                                           # stop the game first
rm -rf /opt/hexlands/data/prod                                    # remove the current data
tar -xzf /opt/hexlands/backups/hexlands-prod-DATE.tgz -C /opt/hexlands/data   # unpack the backup
chown -R hexlands:hexlands /opt/hexlands/data/prod                # give it back to the game user
chmod 700 /opt/hexlands/data/prod
systemctl start hexlands
```
(For staging, use `staging`, `hexlands-staging` and `hexlands_staging`.) The backups are on the same disk as the games, so copy them somewhere else now and then.

**Disk space.** Each release is about 130 MB. The newest five plus the live ones are kept. Check with `df -h`.

**Remove everything.**
```bash
systemctl disable --now hexlands hexlands-staging
rm /etc/systemd/system/hexlands.service /etc/systemd/system/hexlands-staging.service
rm /etc/sudoers.d/hexlands-deploy /etc/ssh/sshd_config.d/50-hexlands.conf
rm /etc/nginx/sites-enabled/hexlands /etc/nginx/sites-available/hexlands
systemctl daemon-reload && systemctl reload ssh && systemctl reload nginx
rm -rf /opt/hexlands /root/hexlands-files
userdel hexlands; userdel hexlands_staging; userdel -r hexlands_deploy
```

## Rules that keep it safe

- **Never run the game as root.**
- **Never widen the sudo rule.** No wildcards, no `systemctl *`, no `systemd-run`. A broad rule lets the deploy user run anything as root.
- **Never make anything under `/opt/hexlands/admin`, or `/opt/hexlands` itself, writable by anyone but root.** The check in step 10 catches this.
- **Never add a friend's key without `command=` and `restrict`.** Without them it is a normal login.
- **Never put the deploy key or any token in the repository.**
- **The game has no passwords.** Anyone who finds a room code can join. Both sites are public on the internet, so share the addresses only with friends.

## If something doesn't work

| Symptom | Likely cause and fix |
|---|---|
| A site shows **502 Bad Gateway** | The game isn't running. `systemctl status hexlands`, then `journalctl -u hexlands -n 50`. It also shows 502 until the first deploy has run. |
| The page loads but the game never connects | The nginx `Upgrade` and `Connection` lines are missing from the site file. |
| The service starts and stops at once | Often the sandbox. The journal shows what was refused. Look for `EACCES` or `EROFS`: something tried to write outside `ReadWritePaths=`. Add the folder there, then `systemctl daemon-reload && systemctl restart hexlands`. If the journal says `Cannot find module .../packages/server/dist/main.js`, the release was not built (`npm run build` makes it). |
| `env: node: No such file or directory` in the journal | Node isn't on systemd's `PATH`. It must be in `/usr/bin` or `/usr/local/bin`. |
| `Permission denied (publickey)` when a friend runs an ssh command | Their key isn't in `/opt/hexlands/admin/keys/hexlands_deploy`, or the `Match` block isn't active: rerun the two `sshd -T` commands in step 6. |
| `could not fetch branch` | The branch isn't pushed to GitHub, or the deploy key is missing: `runuser -u hexlands_deploy -- git -C /opt/hexlands/deploy/repo fetch`. |
| `sudo: a password is required` | The sudo rule doesn't match the exact command. Run `visudo -cf /etc/sudoers.d/hexlands-deploy` and compare it with `sudoers.example`. |
| `npm: command not found` during a deploy | A forced command runs with a minimal `PATH`. Link `node` and `npm` into `/usr/local/bin`. |
| `another deploy is running right now` | Someone else is deploying. A crashed deploy releases the lock by itself. |
| Port already in use | A game started by hand is still running: `ss -ltnp \| grep 300`. |
| certbot fails | DNS doesn't point at the VPS yet. Try again when both names resolve to it. |

## What has and hasn't been tested

**Tested** (as a normal user in a temporary folder, with stand-ins for `sudo`, `npm`, `curl` and `systemctl`): the deploy script (staging and production deploys, unsafe branch names, rollback after a failed health check, the lock, unknown commands) and `hexlands-ctl` (backup, clone-data, bad arguments). The real `sshd` accepted the `Match` block and applied it to `hexlands_deploy` only, and the real `visudo` accepted the sudo rule.

**Not tested, because it needs a real VPS:** the commands in this guide themselves (creating users and folders, ownership), systemd running the services with their sandbox, the sudo rule in use, a real SSH login with the forced command, nginx and certbot, the firewall, and a reboot.
