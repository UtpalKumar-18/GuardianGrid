# GuardianGrid — Intelligent Real-Time Emergency Response & Personal Safety Network

GuardianGrid is a web-based real-time emergency response coordination platform built with Express, Mongoose, Socket.io, and React + Vite + Leaflet.

## Architecture

- **`backend/`** — Express REST API, Socket.io real-time server, MongoDB/Mongoose models, responder ranking, atomic acceptance, tiered escalation worker, multi-signal abuse detection, Bayesian reputation scoring, and privacy-preserving analytics.
- **`frontend/`** — Citizen & Responder SPA (SOS trigger with countdown & GPS fallback, trusted contacts, responder hub, live Leaflet map, timeline, post-resolution ratings, and safety reporting).
- **`admin/`** — Safety Authority Admin SPA (live incidents monitor & status override, responder verification queue, users & abuse review, safety reports queue, scorecards, privacy-preserving heatmap, statistical hotspots, and audit logs).

## Prerequisites & Reproducible Nix Setup

This repository uses a Nix flake ([flake.nix](flake.nix)) providing `nodejs_22`, `mongodb-ce`, `mongosh`, `git`, `openssl`, and `curl`, with `MONGOMS_SYSTEM_BINARY` and `MONGOMS_VERSION` configured automatically in the `devShell`.

```bash
# Enter the devShell (or prefix commands with `nix develop --command ...`)
nix develop
```

Install dependencies inside the devShell:

```bash
nix develop --command npm --prefix backend install
nix develop --command npm --prefix frontend install
nix develop --command npm --prefix admin install
```

## Environment Configuration

Copy [backend/.env.example](backend/.env.example) to `backend/.env` and supply local development values (never commit `.env` or real secrets):

```env
PORT=5000
MONGODB_URI=mongodb://127.0.0.1:27017/guardiangrid
JWT_ACCESS_SECRET=your_jwt_access_secret_key_here
JWT_REFRESH_SECRET=your_jwt_refresh_secret_key_here
ACCESS_TOKEN_EXPIRY=15m
REFRESH_TOKEN_EXPIRY=7d
CORS_ALLOWED_ORIGINS=http://localhost:5173,http://localhost:5174
NODE_ENV=development
```

Optional escalation/abuse tuning environment variables:
- `ESCALATION_TIER2_SECONDS` (default `60`)
- `ESCALATION_TIER3_SECONDS` (default `120`)
- `ESCALATION_EXPIRE_SECONDS` (default `300`)
- `SOS_RATE_LIMIT_MAX` (default `3`)
- `POST_DISPATCH_CANCEL_MAX` (default `3`)
- `RESPONDER_ABANDON_MAX` (default `3`)

## Running Locally

Start a local MongoDB instance (inside `nix develop`, `mongod` is on `PATH`), seed demo data if desired, and launch the three apps in separate terminals:

```bash
# Seed deterministic synthetic demo users, responders, and incidents
nix develop --command npm run seed:demo

# Backend API + Socket.io server (port 5000)
nix develop --command npm run dev:backend

# Citizen / Responder Frontend (port 5173)
nix develop --command npm run dev:frontend

# Safety Authority Admin Console (port 5174)
nix develop --command npm run dev:admin
```

Demo accounts created by `seed:demo` (all use password `DemoPassword123!`):
- Admin: `admin@demo.guardiangrid.local`
- Citizens: `citizen1@demo.guardiangrid.local` – `citizen4@demo.guardiangrid.local`
- Verified Responders: `responder1@demo.guardiangrid.local` – `responder3@demo.guardiangrid.local`
- Pending Responder: `responder4@demo.guardiangrid.local`

## Tests & Production Builds

```bash
# Run full backend Jest test suite (uses mongodb-memory-server)
nix develop --command npm --prefix backend test

# Build Citizen/Responder Frontend
nix develop --command npm --prefix frontend run build

# Build Admin Console
nix develop --command npm --prefix admin run build
```

## Project Boundaries & Known Limitations

- **Web-based platform:** GuardianGrid is a responsive web application, not a native Android/iOS mobile app.
- **Role separation:** Trusted contacts (chosen by a citizen) and verified responders (approved by an admin) are distinct roles.
- **Best-effort dispatch:** The platform coordinates nearby verified responders and escalates unaccepted incidents, but cannot guarantee a responder will accept every SOS.
- **No external emergency-service integration:** Escalation expands the responder pool and alerts Safety Authority admins inside the platform; it does not directly contact police or 911/112 dispatch centers.
- **Permission-based, active-incident location sharing:** Live coordinates are subject to browser geolocation permission and `privacySettings.shareLiveLocationDuringIncident`, and expire for non-owners immediately upon `RESOLVED`, `CANCELLED`, or `EXPIRED`.
- **Statistical hotspot analysis:** Heatmap cells suppress small counts (`k < 3`) to protect privacy, and hotspot detection uses statistical Z-score thresholding rather than machine learning.
