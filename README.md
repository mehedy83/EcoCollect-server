# EcoCollect — Server

Backend API for **EcoCollect**, a Smart Waste Collection & Recycling Platform
(Assignment 10, Category 0014). Households and businesses request waste
collection; an admin approves and assigns an operator; the operator schedules,
collects and records actual weights; the customer pays the backend-calculated
fee online via SSLCommerz; the operator then records recycling
(recyclable vs non-recyclable) and completes the request.

- **Live API:** _placeholder — add the deployed server URL here_
- **Live client:** _placeholder — add the deployed client URL here_
- **Server repository:** https://github.com/mehedy83/EcoCollect-server
- **Client repository:** https://github.com/mehedy83/EcoCollect-client

## Features

- **Three roles** — Customer, Operator, Admin — with role-based access control
  and resource-ownership checks on every private endpoint.
- **BetterAuth** email/password + Google login, JWT plugin; the client sends
  `Authorization: Bearer <token>`, the server verifies it against the JWKS
  endpoint and loads the fresh role/`isActive` from MongoDB (token claims are
  never trusted for authorization).
- Public registration only ever creates **customers**; operators are created
  by an admin, the admin by a secure seed script. Users cannot change roles.
- **Full workflow:** `REQUESTED → APPROVED → SCHEDULED → COLLECTED →
  AWAITING_PAYMENT → PAID → COMPLETED`, plus `REJECTED` / `CANCELLED`, with a
  separate payment status (`UNPAID / PENDING / PAID / FAILED`) and a
  `statusHistory` timeline on every request.
- Category/area/price **snapshots** on each request, so admin price changes
  never rewrite existing requests. Estimated and final fees are calculated on
  the backend (`Σ kg × saved pricePerKg`); operators cannot enter arbitrary
  amounts.
- **SSLCommerz** payments: backend-created sessions, server-side validation
  API verification (success callback, IPN, and verify endpoint), idempotent
  processing, duplicate-success prevention, failed/cancelled payments stay
  retryable. The frontend success page is never trusted.
- **Gemini AI** waste assistant (`POST /api/ai/chat`) with a system
  instruction that forbids inventing records, payments or statistics.
- **Cloudinary signed uploads** — the client uploads directly with a
  server-issued signature; the API secret never leaves the server.
- **In-app notifications** stored in MongoDB for every workflow event.
- **MongoDB aggregations** for dashboards: monthly requests/revenue, category
  distribution, recycled vs non-recycled, status distribution, area-wise
  statistics and recycling-center performance.
- Search, filtering, sorting and pagination on admin/operator/customer lists.
- Backend validation on all inputs, JSON errors (`{ success: false, message }`),
  404 handler, CORS from a comma-separated `FRONTEND_URL`.

## Tech stack & packages

- Node.js + Express 5
- MongoDB (native `mongodb` driver — collections: `users`, `categories`,
  `areas`, `recyclingCenters`, `requests`, `transactions`, `notifications`)
- BetterAuth + MongoDB adapter + JWT plugin (`better-auth`,
  `@better-auth/mongo-adapter`, `jose` for JWKS verification)
- SSLCommerz (REST session + validation APIs via `fetch`)
- Google Gemini API (via `fetch`)
- Cloudinary signed uploads (SHA-1 signature via Node `crypto`)
- `cors`, `dotenv`; `nodemon` for development; Node's built-in test runner

## Getting started

```bash
npm install
cp .env.example .env   # then fill in real values (never commit .env)
npm run seed           # categories, areas, centers, demo users, sample requests
npm run create-admin   # creates/promotes the admin from ADMIN_EMAIL/ADMIN_PASSWORD
npm run dev            # or: npm start
npm test               # unit tests (fees, recycling, transitions, payments, guards)
npm run check          # syntax-check every file
```

The API listens on `PORT` (default `5000`). `GET /` returns a health text.

## Environment variables

Names only — set real values in `.env` locally and in your host's dashboard
(Render etc.) in production. See `.env.example`.

| Variable | Purpose |
| --- | --- |
| `PORT` | Server port |
| `MONGODB_URI` | MongoDB connection string |
| `DB_NAME` | Database name (e.g. `ecocollect`) |
| `BETTER_AUTH_SECRET` | BetterAuth secret (long random string) |
| `BETTER_AUTH_URL` | Public auth base URL (client origin if the client proxies `/api`, otherwise this server's URL) |
| `FRONTEND_URL` | Client origin(s), comma-separated (CORS + payment redirects) |
| `SERVER_URL` | This server's public URL (SSLCommerz IPN callback) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth (optional; login registers only when both are set) |
| `SSLCOMMERZ_STORE_ID` / `SSLCOMMERZ_STORE_PASSWORD` | SSLCommerz store credentials |
| `SSLCOMMERZ_IS_LIVE` | `true` for live gateway, anything else = sandbox |
| `GEMINI_API_KEY` | Google Gemini API key |
| `GEMINI_MODEL` | Optional, defaults to `gemini-2.0-flash` |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Cloudinary signed uploads |
| `CLOUDINARY_FOLDER` | Optional upload folder, defaults to `ecocollect` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` | Used by `npm run create-admin` |

Missing optional integrations degrade gracefully: payment initiation, AI chat
and upload signatures return `503` with a clear message instead of crashing.

## Demo credentials (after `npm run seed`)

| Role | Email | Password |
| --- | --- | --- |
| Admin | set via `ADMIN_EMAIL` | set via `ADMIN_PASSWORD` |
| Operator | `operator@ecocollect.demo` | `Operator123` |
| Customer | `customer@ecocollect.demo` | `Customer123` |

The seed also creates 6 categories (Plastic ৳30/kg, Paper & Cardboard ৳20,
Glass ৳15, Metal ৳60, E-Waste ৳80, Organic ৳10), 6 Dhaka areas
(Dhanmondi, Uttara, Mirpur, Banani, Mohammadpur, Gulshan), 3 recycling
centers, and sample requests in REQUESTED, APPROVED, SCHEDULED,
AWAITING_PAYMENT, PAID and COMPLETED states with consistent payments.

## API map

Auth is handled by BetterAuth at `/api/auth/*` (sign-up, sign-in, Google,
`/api/auth/token`, `/api/auth/jwks`). All other private routes need
`Authorization: Bearer <token>`.

### Public
- `GET /` — health text
- `GET /api/categories`, `GET /api/categories/:id` — active categories
- `GET /api/areas` — active service areas
- `GET /api/recycling-centers` — active centers
- `POST /api/ai/chat` `{ message, history? }` → `{ reply }`

### Customer
- `POST /api/requests` — create request (multi-category, snapshots, estimated fee)
- `GET /api/requests/my?search&status&sort&page&limit`
- `GET /api/requests/:id` — owner customer, assigned operator, or admin
- `PATCH /api/requests/:id/cancel` — only REQUESTED/APPROVED/SCHEDULED
- `GET /api/payments/my`
- `POST /api/payments/initiate` `{ requestId }` → `{ gatewayUrl }`
- `GET /api/payments/verify/:tranId` — server-side gateway re-validation
- `GET /api/dashboard/customer`

### Operator
- `GET /api/dashboard/operator`
- `GET /api/operator/requests?search&status&sort&page&limit` — assigned only
- `PATCH /api/operator/requests/:id/schedule` `{ scheduledDate, timeSlot }`
- `PATCH /api/operator/requests/:id/collect` `{ items:[{categoryId, actualKg}], proofImage?, collectionNotes? }`
- `GET /api/operator/recycling` — PAID assigned requests
- `PATCH /api/operator/requests/:id/recycling` `{ items:[{categoryId, recyclableKg, nonRecyclableKg}], recyclingCenterId?, processingNotes? }`
- `PATCH /api/operator/requests/:id/complete`

### Admin
- `GET /api/dashboard/admin` — 9 cards + chart aggregations
- Categories CRUD: `GET/POST /api/admin/categories`, `GET/PATCH/DELETE /api/admin/categories/:id`
- Areas CRUD: `/api/admin/areas…`
- Recycling centers CRUD: `/api/admin/recycling-centers…`
- Operators: `GET/POST /api/admin/operators`, `GET/PATCH/DELETE /api/admin/operators/:id`
- `GET /api/admin/requests?search&status&paymentStatus&sort&page&limit`
- `PATCH /api/admin/requests/:id/approve` `{ operatorId }`
- `PATCH /api/admin/requests/:id/reject` `{ reason }`
- `PATCH /api/admin/requests/:id/reassign` `{ operatorId }`
- `GET /api/admin/transactions`

Deleting a category/area/center/operator that is already used in collection
records returns `409` — deactivate it instead, so history stays intact.

### Shared
- `GET/PATCH /api/profile` — name/phone/image; role and email are immutable
- `GET /api/notifications`, `PATCH /api/notifications/:id/read`,
  `PATCH /api/notifications/read-all`
- `POST /api/uploads/signature` — Cloudinary signed-upload parameters

### Payment callbacks (SSLCommerz)
- `POST /api/payments/success|fail|cancel` — gateway callbacks, verified
  server-side, then redirect to the client result page
- `POST /api/payments/ipn` — server-to-server notification

## Workflow

1. Customer creates a request → `REQUESTED`, payment `UNPAID`, admins notified.
2. Admin approves + assigns an active operator → `APPROVED`, both notified
   (or rejects with a reason → `REJECTED`).
3. Operator confirms schedule → `SCHEDULED`, customer notified.
4. Operator records actual kg per category → `COLLECTED`, backend computes
   the final fee from snapshot prices → `AWAITING_PAYMENT`, customer notified.
5. Customer pays via SSLCommerz; only gateway-verified payments become
   `PAID` (request + payment status), customer/operator/admins notified.
6. Operator records recyclable/non-recyclable kg per category (must sum to
   actual, ±0.01) and an optional recycling center.
7. When every category is `PROCESSED`, the operator completes the request →
   `COMPLETED`, customer notified.

## Integration setup notes

- **SSLCommerz:** register a sandbox store at
  https://developer.sslcommerz.com, put the store id/password in env, keep
  `SSLCOMMERZ_IS_LIVE` unset/`false` for sandbox. `SERVER_URL` must be the
  public server URL so the IPN can reach `/api/payments/ipn`. Sandbox test
  cards are listed in the SSLCommerz developer docs.
- **Gemini:** create an API key in Google AI Studio and set `GEMINI_API_KEY`.
- **Cloudinary:** copy cloud name/API key/API secret from the Cloudinary
  dashboard into env; the client uploads with the signature from
  `POST /api/uploads/signature`.
- **Google login:** create an OAuth client, add the BetterAuth callback
  (`<BETTER_AUTH_URL>/api/auth/callback/google`) as an authorized redirect
  URI, and set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`.

## Challenges handled

- **Cross-site auth:** client and server on different origins — SameSite=None
  cookies, database-stored OAuth state, JWT bearer tokens for the API, and
  fresh DB role checks so deactivation/role changes apply immediately.
- **Payment trust:** three independent server-side verification paths
  (callback, IPN, verify endpoint) share one idempotent `markPaid`; unique
  indexes on `tranId`/`requestNumber` back the guarantees in the database.
- **Price integrity:** per-item price snapshots + backend-only fee math.
- **Recycling validation:** recyclable + non-recyclable must equal actual
  weight per category before a request can complete.
- **Aggregation dashboards:** all charts are computed from real records with
  MongoDB pipelines, including area-wise and recycling-center performance.
