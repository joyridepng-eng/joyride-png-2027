# JoyRide PNG — Backend & Multi-App Render Deployment Guide

## Architecture
JoyRide PNG uses **one unified Express + Socket.io backend** (`server.ts`) as the single source of truth for:
- **JoyRide Rider App** (Port Moresby booking, live tracking, PGK payment, ratings, history)
- **JoyRide Driver App** (Go Online/Offline, 30s incoming request alerts, 5s GPS broadcast, wallet/payouts)
- **JoyRide Admin Dashboard** (Live dispatch map, driver approvals, rider moderation, PGK pricing editor, payouts, promos, complaints)

## Fare Formula (Backend Single Source of Truth)
- `base_fare = 5 PGK`
- `per_km = 3 PGK`
- `per_min = 0.50 PGK`
- `min_fare = 15 PGK`
- `driver_earning = 80%`, `admin_commission = 20%` (editable live from Admin Pricing Settings)

## Trip State Machine (Enforced Backend-Only)
`searching -> accepted -> arrived -> started -> completed -> paid` (plus `cancelled` prior to start)

## Render Deployment Steps
1. Create a **Render PostgreSQL** database and apply `joyride/backend/schema.sql`.
2. Create a **Render Web Service** connected to this repository:
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `NODE_ENV=production npx tsx server.ts`
3. Set Environment Variables on Render:
   - `DATABASE_URL` — Internal PostgreSQL connection string from Render
   - `JOYRIDE_JWT_SECRET` — 32+ character random signing secret
   - `JOYRIDE_ADMIN_PASSCODE` — Strong operations password for Admin Console
   - `PORT` — `3000` (or Render's injected `PORT`)
4. For mobile Expo clients (`EXPO_PUBLIC_API_BASE_URL`), point directly to your Render Web Service HTTPS URL.
