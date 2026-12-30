# Orion — Device Intelligence Platform

**by Vortan** · `orion.vortan.io`

Orion is a data-agnostic IoT platform for hardware projects, research systems, industrial deployments, fleet monitoring, telemetry visualization, and remote control. Devices connect over any protocol; data flows in any format; commands go back out in real time.

---

## Architecture

```
orion/
├── apps/
│   ├── api/          Fastify API, Socket.IO, device ingestion, rules, live demo
│   └── web/          React 18 app (Vite, Tailwind, own SVG charts, Google Maps)
├── packages/shared/  TypeScript types and role permissions used by both
├── infra/            nginx and MQTT broker configuration
├── scripts/          the secret check that runs before every commit
└── docs/SERVER.md    putting Orion on a server, keeping it safe, after a break-in
```

| Layer | Technology |
|-------|------------|
| Web | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, Zustand |
| Maps | Google Maps: satellite and Orion Black. Needs a key, see `apps/web/.env.example` |
| API | Fastify 5, TypeScript, Node.js |
| Live updates | Socket.IO for people, WebSocket for devices |
| Database | MongoDB 7 |
| Sign-in | Short-lived tokens, one revocable session per browser, bcrypt |

---

## Quick start

You need Node.js 20.6 or newer (24 LTS recommended), pnpm 9 and a MongoDB on your own computer.

```bash
pnpm install
pnpm dev
```

Open http://localhost:6002 and create an account. The API runs on port 7001.

Without an `apps/api/.env` file the API uses `mongodb://127.0.0.1:27017/orion` and random secrets, so everyone is signed out when it restarts. To keep settings, copy `apps/api/.env.example` to `apps/api/.env` and set `NODE_ENV=development`.

**Live demo.** With `DEMO_ENABLED=true` the sign-in page offers a demo with ten simulated devices. Their readings are always up to date, and visitors cannot change anything except by sending commands to those devices.

**Overseer.** The owner of a server can see every workspace, account and device on it. Put their email in `PLATFORM_ADMIN_EMAILS`, then run `pnpm ops overseer <email>`.

### Checks

```bash
pnpm typecheck
pnpm test            # API tests that need a database run when TEST_MONGODB_URI points at a local MongoDB
pnpm check:secrets   # also runs before every commit and on GitHub
```

---

## Production

See [docs/SERVER.md](docs/SERVER.md). In short: build, let nginx serve the finished files, and never run a development server on a public machine.

---

## Data Ingestion

Every device gets a unique API key on creation. Supported ingestion protocols:

| Protocol | Status | Port / Endpoint |
|----------|--------|-----------------|
| HTTP/HTTPS | ✅ Live | `POST /api/v1/telemetry/ingest` with `X-API-Key` header |
| MQTT | ✅ Live | Broker, topic `/{serial}/data`, with the device key as `api_key` in the message |
| WebSocket | ✅ Live | `ws://host/ws?apiKey=...` |
| TCP | Optional, unencrypted | Port `8883` — line-delimited, API key on first line |
| UDP | Optional, unencrypted | Port `8884` — datagram format: `apiKey\|payload` |
| CoAP | Optional, unencrypted | Port `5683` — `POST coap://host/telemetry` |

### HTTP example

```bash
curl -X POST https://orion.vortan.io/api/v1/telemetry/ingest \
  -H "X-API-Key: your_device_api_key" \
  -H "Content-Type: application/json" \
  -d '{"temperature": 24.3, "humidity": 65.1}'
```

### Payload formats

Orion parses all four formats automatically based on the device's configured `payloadFormat`:

| Format | Example |
|--------|---------|
| JSON | `{"temp": 24.3, "hum": 65}` |
| XML | `<data><temp>24.3</temp><hum>65</hum></data>` |
| CSV | `temp,hum\n24.3,65` |
| Raw key=value | `temp=24.3 hum=65` |

### GPS / Location auto-detection

Orion auto-detects location fields in any payload:

| Field | Accepted names |
|-------|---------------|
| Latitude | `lat`, `latitude`, `Lat`, `Latitude` |
| Longitude | `lng`, `lon`, `long`, `longitude` |
| Altitude | `alt`, `altitude` |
| Speed | `speed`, `spd` |
| Heading | `heading`, `course`, `bearing` |

---

## Command Delivery

Commands are sent from the dashboard and delivered to devices over their registered protocol:

| Protocol | Delivery method |
|----------|----------------|
| MQTT | Published to `/{serial}/commands` |
| WebSocket | Pushed as `{type:"command", ...}` message |
| HTTP | Returned in next ingest response (response mode) or polled via `GET /commands/pending?apiKey=` |
| TCP | Pushed as `CMD:{id}:{json}\n` on the open connection |
| CoAP | Polled via `GET coap://host/commands/pending?apiKey=` |
| UDP | Telemetry-only (stateless — no command delivery) |

ACKs: devices confirm delivery via `POST /api/v1/commands/ack`, the MQTT ACK topic `/{serial}/commands/{id}/ack`, or WebSocket `{type:"ack"}` message.

---

## MQTT Topics

| Direction | Topic pattern | Description |
|-----------|---------------|-------------|
| Device → Server | `/{serial}/data` | Telemetry payload |
| Server → Device | `/{serial}/commands` | Command delivery |
| Device → Server | `/{serial}/commands/{id}/ack` | Command acknowledgement |

---

## API Reference

### Auth

```http
POST  /api/v1/auth/register
POST  /api/v1/auth/login
POST  /api/v1/auth/refresh
POST  /api/v1/auth/logout
GET   /api/v1/auth/me
PATCH /api/v1/auth/me           # Update display name
PATCH /api/v1/auth/password     # Change password
```

### Devices

```http
GET    /api/v1/devices
GET    /api/v1/devices/stats
GET    /api/v1/devices/:id
POST   /api/v1/devices
PATCH  /api/v1/devices/:id
DELETE /api/v1/devices/:id
POST   /api/v1/devices/:id/regenerate-key
```

### Telemetry

```http
POST /api/v1/telemetry/ingest            # Device ingestion (API key auth)
GET  /api/v1/telemetry                   # Query telemetry
GET  /api/v1/telemetry/latest            # Latest reading
GET  /api/v1/telemetry/series            # Time-series for a field
GET  /api/v1/telemetry/location-history  # GPS route history
```

### Commands

```http
GET  /api/v1/commands
POST /api/v1/commands
POST /api/v1/commands/:id/cancel
POST /api/v1/commands/ack                # Device ACK
GET  /api/v1/commands/pending?apiKey=    # Device polling
```

### Alerts & Rules

```http
GET  /api/v1/alerts
POST /api/v1/alerts/:id/acknowledge
POST /api/v1/alerts/:id/resolve
GET    /api/v1/rules
POST   /api/v1/rules
PATCH  /api/v1/rules/:id
DELETE /api/v1/rules/:id
POST   /api/v1/rules/:id/toggle
```

### Dashboards

```http
GET    /api/v1/dashboards
GET    /api/v1/dashboards/:id
POST   /api/v1/dashboards
PATCH  /api/v1/dashboards/:id
DELETE /api/v1/dashboards/:id
```

### Organization

```http
GET   /api/v1/org
PATCH /api/v1/org     # Admin only
```

### Users

```http
GET    /api/v1/users
POST   /api/v1/users/invite
PATCH  /api/v1/users/:id
DELETE /api/v1/users/:id
```

### OTA

```http
GET    /api/v1/firmware
POST   /api/v1/firmware
PATCH  /api/v1/firmware/:id
DELETE /api/v1/firmware/:id
GET    /api/v1/ota/check
GET    /api/v1/ota-jobs
POST   /api/v1/ota-jobs
POST   /api/v1/ota-jobs/:id/stop
```

### Health

```http
GET /health
```

---

## Realtime — Dashboard (Socket.IO)

```javascript
import { io } from 'socket.io-client';

const socket = io('https://orion.vortan.io', {
  auth: { token: 'your-jwt-token' },
  path: '/socket.io',
});

socket.emit('subscribe:device', 'device-id');

socket.on('telemetry.update',   (e) => { /* new reading */ });
socket.on('device.online',      (e) => { /* device connected */ });
socket.on('device.offline',     (e) => { /* device disconnected */ });
socket.on('alert.created',      (e) => { /* alert fired */ });
socket.on('location.update',    (e) => { /* GPS update */ });
socket.on('command.executed',   (e) => { /* command ACKed */ });
```

## Realtime — Device WebSocket

```javascript
const ws = new WebSocket('wss://orion.vortan.io/ws?apiKey=your_key');

// Send telemetry
ws.send(JSON.stringify({ type: 'telemetry', payload: { temp: 24.3 } }));

// Receive command
ws.onmessage = (msg) => {
  const { type, commandId, name, payload } = JSON.parse(msg.data);
  if (type === 'command') {
    // execute command ...
    ws.send(JSON.stringify({ type: 'ack', commandId, status: 'success' }));
  }
};
```

---

## Role-Based Access Control

| Role | Capabilities |
|------|-------------|
| `super_admin` | Full access to its workspace; the overseer console only when also listed in `PLATFORM_ADMIN_EMAILS` |
| `admin` | Full org access, manage users and settings |
| `operator` | Devices, commands, dashboards, rules |
| `researcher` | Read data, dashboards, reports |
| `technician` | Devices, commands, OTA |
| `viewer` | Read-only |

---

## Device Categories

`tracker` · `environmental` · `energy` · `water` · `pump` · `gateway` · `mobile` · `fixed` · `research` · `industrial` · `telemetry` · `custom`

---

## Project Conventions

- Shared types → `packages/shared/src/types/`
- API routes → `apps/api/src/routes/`
- Frontend pages → `apps/web/src/pages/`
- Use `cn()` from `@/lib/utils` for conditional classnames
- Use TanStack Query for all data fetching
- Socket events use `RealtimeEventType` from `@orion/shared`

---

## Brand

**Product**: Orion  
**Brand**: Vortan  
**Domain**: orion.vortan.io

---

© 2025 Vortan Technologies. All rights reserved.
