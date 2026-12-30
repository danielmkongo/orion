# Running Orion on a server

For whoever looks after the server. Examples use Ubuntu, the folder `/srv/orion` and the name `orion.example.com`.

## After a break-in

Do this first, in this order. A hacked server cannot be trusted again, even if it looks clean.

1. **Create a new server** from a fresh image. Copy nothing from the old one except data you have checked. Never copy programs, `.env` files, cron jobs or SSH keys.
2. **Replace every secret** the old server or this repository's history has held: the MongoDB user and password, `JWT_SECRET`, `JWT_REFRESH_SECRET`, the SMS, email, Google and Gemini keys, MQTT passwords and SSH keys.
3. **In MongoDB Atlas**, delete database users you don't recognise and limit Network Access to the new server's address. Remove `0.0.0.0/0`.
4. **Close old access in Orion**, on the new server:
   ```bash
   pnpm ops security-check          # accounts with a published password, and all super admins
   pnpm ops set-password <email>    # for each account it lists
   pnpm ops sign-out-everyone
   ```
5. **Make new device keys** (device page, Regenerate key) for any device whose key may have been read.
6. Switch the old server off. Keep a disk snapshot if you want to investigate.

## Install

```bash
sudo adduser --system --group --home /srv/orion orion
sudo -u orion git clone <repository> /srv/orion && cd /srv/orion
sudo -u orion cp apps/api/.env.example apps/api/.env
sudo -u orion chmod 600 apps/api/.env      # then fill it in
sudo -u orion cp apps/web/.env.example apps/web/.env   # Google Maps key
sudo -u orion pnpm install --frozen-lockfile
sudo -u orion pnpm build
```

The API refuses to start in production with missing, short or published secrets, and says which.

Keep it running with `/etc/systemd/system/orion-api.service`, then `sudo systemctl enable --now orion-api`:

```ini
[Unit]
Description=Orion API
After=network-online.target

[Service]
User=orion
WorkingDirectory=/srv/orion/apps/api
ExecStart=/usr/bin/node dist/index.js
Restart=always
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/srv/orion/apps/api/uploads

[Install]
WantedBy=multi-user.target
```

Create the uploads folder first: `sudo -u orion mkdir -p apps/api/uploads`.

For the website, copy `infra/nginx/site.conf` to `/etc/nginx/sites-enabled/orion.conf`, change the name in it, get a certificate with certbot, and run `sudo nginx -t` before reloading.

## The rule that matters most

**Never run `pnpm dev`, `vite` or `vite preview` on a public server.** Vite's development server has had several published faults that let visitors read files from the machine, `.env` included. In production, nginx serves the finished files in `apps/web/dist`, and no web development tool runs at all.

## Close the doors

```bash
sudo ufw default deny incoming
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw allow 1883/tcp        # only if devices use MQTT
sudo ufw enable
sudo apt install -y unattended-upgrades fail2ban
```

- SSH: keys only (`PasswordAuthentication no`), no root sign-in.
- Port 7001 stays private: keep `HOST=127.0.0.1`.
- MongoDB and MQTT administration are never reachable from the internet.
- Docker publishes ports past ufw. The supplied compose file only publishes MQTT, plus the website to the machine itself.
- Turn on database backups, and try restoring one.

## MQTT

The broker needs a password for Orion and one for each device. A device's user name is its serial number, and it can only reach its own topics.

```bash
touch infra/mosquitto.passwd
mosquitto_passwd infra/mosquitto.passwd orion
mosquitto_passwd infra/mosquitto.passwd <serial number>
```

Devices already in the field may send without a key. Once all of them send `api_key`, set `MQTT_REQUIRE_KEY=true`.

## Docker instead

```bash
cp apps/api/.env.example .env      # fill it in, including MONGO_PASSWORD and MQTT_PASSWORD
# also add VITE_GOOGLE_MAPS_API_KEY to .env
docker compose up -d --build
docker compose exec api node dist/cli.js overseer <email>
```

The website then answers on `127.0.0.1:8080`. Put nginx or another HTTPS proxy in front of it.

## Updates

```bash
sudo -u orion git pull
sudo -u orion pnpm install --frozen-lockfile
sudo -u orion pnpm audit --prod
sudo -u orion pnpm build
sudo systemctl restart orion-api
curl -f http://127.0.0.1:7001/health
```
