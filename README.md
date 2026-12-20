<p align="center">
  <img src="docs/logo-banner.png" alt="SmartWaste" width="720" />
</p>

# SmartWaste — Server

The Express 5 + MongoDB REST API for **SmartWaste**, a smart waste collection and recycling platform. It serves the Next.js client in the [`smart-waste-client`](https://github.com/Nazu3872/smart-waste-client) repository.

## Live links

| Service | URL |
| --- | --- |
| Frontend (Vercel) | https://smart-waste-client.vercel.app |
| Backend API (Vercel) | https://smart-waste-server-rouge.vercel.app |
| Client repository | https://github.com/Nazu3872/smart-waste-client |

## What it does

- Public endpoints for active waste categories, platform impact stats and the EcoBot AI assistant.
- Customer requests with a **price snapshot** per item, so later category price changes never alter an existing request.
- Admin approve/assign, reassign, reject and cancel flows, plus CRUD for categories, operators, areas and recycling centers.
- Operator collection recording, server-side final fee calculation, fee confirmation and recycling processing.
- **Stripe Checkout** as the single payment gateway, with server-side verification, signed webhook handling and idempotent status updates.
- Image uploads through **ImgBB** (preferred when `IMGBB_API_KEY` is set) or **Cloudinary** as a fallback, Gemini-powered EcoBot, and in-app notifications for all three roles.
- Aggregation pipelines for waste by category, recyclable/non-recyclable split, monthly waste, monthly revenue, area-wise performance, recycling-center performance and status distribution.

## Tech stack

- Node.js + Express 5, TypeScript (NodeNext ESM)
- MongoDB + Mongoose 9
- JWT verification with `jose` against the Better Auth JWKS endpoint
- Zod validation, Multer + ImgBB / Cloudinary uploads
- Google Gemini (`@google/genai`) for EcoBot
- Stripe Checkout payments

## Getting started

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
npm run seed:admin          # creates the initial admin from ADMIN_* variables
npm run seed:demo           # optional: categories, areas, centers, demo users and requests
npm run dev                 # http://localhost:5000
```

Health check: `GET http://localhost:5000/api/health`

### Environment

```env
NODE_ENV=development
PORT=5000
SERVER_URL=http://localhost:5000
CLIENT_URL=http://localhost:3000

MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>/smart-waste?retryWrites=true&w=majority
MONGODB_DB=smart-waste

BETTER_AUTH_URL=http://localhost:3000

CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
IMGBB_API_KEY=

GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite

STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=

ADMIN_NAME=SmartWaste Admin
ADMIN_EMAIL=admin@smartwaste.com
ADMIN_PASSWORD=
ADMIN_PHONE=+8801700000000
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGODB_URI`, `MONGODB_DB` | yes | MongoDB connection (must match the client) |
| `CLIENT_URL` | yes | CORS and payment return/cancel redirect URLs |
| `SERVER_URL` | yes | Public API URL used for the Stripe webhook endpoint |
| `BETTER_AUTH_URL` | yes | Better Auth base URL (JWKS source) |
| `IMGBB_API_KEY` | for ImgBB | Image uploads via ImgBB (preferred when set; free key from https://api.imgbb.com) |
| `CLOUDINARY_*` | if no ImgBB | Cloudinary image uploads (fallback when `IMGBB_API_KEY` is absent) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | for AI chat | EcoBot assistant |
| `STRIPE_SECRET_KEY` | for payments | Stripe Checkout secret key (test or live) |
| `STRIPE_WEBHOOK_SECRET` | optional | Verifies signed Stripe webhooks (`whsec_...`) |
| `ADMIN_*` | for seeding | Initial admin account — set a strong `ADMIN_PASSWORD` (at least 8 characters) before running `npm run seed:admin` |

## API map

| Prefix | Purpose |
| --- | --- |
| `/api/public` | Active categories, platform impact stats |
| `/api/me` | Current user profile |
| `/api/uploads` | Image uploads (ImgBB preferred, Cloudinary fallback) |
| `/api/notifications` | In-app notifications |
| `/api/ai` | EcoBot chat (no sign-in needed, rate-limited per IP) |
| `/api/customer` | Requests, dashboard, profile |
| `/api/payments` | Stripe Checkout session, Stripe return/cancel callbacks, signed webhook, payment history |
| `/api/operator` | Assigned requests, schedule, collection, fee, recycling |
| `/api/admin` | Dashboard aggregations and management |

## Workflow

1. Customer submits a request → items store a `unitPrice` snapshot.
2. Admin approves and assigns an active operator (or rejects/cancels/reassigns before collection).
3. Operator confirms the pickup schedule.
4. Operator records actual weights → server computes `finalFee = Σ(actualWeight × saved unitPrice)`.
5. Operator confirms the final fee → request becomes `AWAITING_PAYMENT`.
6. Customer pays via Stripe Checkout → the Stripe return/callback and webhook are verified with the Stripe API, the payment becomes `PAID` and the request `PAID` (idempotent, duplicate successful payments rejected).
7. Operator splits each item into recyclable/non-recyclable weights (must equal the actual weight), optionally selects an active recycling center and marks items `PROCESSED`.
8. When every item is processed, the operator completes the request → `COMPLETED`.

Request statuses: `REQUESTED`, `APPROVED`, `REJECTED`, `SCHEDULED`, `COLLECTED`, `AWAITING_PAYMENT`, `PAID`, `COMPLETED`, `CANCELLED`. Payment statuses: `UNPAID`, `PENDING`, `PAID`, `FAILED`.

## Security

- Exactly three roles: `admin`, `operator`, `customer`. Public registration always creates a customer; only admins create operators; users cannot change their own role.
- Every request verifies the Better Auth JWT and reloads the user, then applies role and ownership checks.
- Operators can only read and mutate their own assigned requests; cross-operator access returns `403`/`404`.
- Price snapshots prevent operators from changing prices; final fees are recalculated server-side.
- Payment callbacks are Stripe-verified and idempotent; duplicate successful payments are rejected.
- Zod validation on every mutating endpoint.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start with `tsx watch` |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server |
| `npm run seed:admin` | Create the initial admin |
| `npm run seed:demo` | Seed categories, areas, centers and demo data |

## Deployment — Vercel (serverless)

The API runs as a Vercel Function from `api/index.js`, which reuses the compiled Express app in `dist/` and keeps the MongoDB connection warm between invocations.

- Root directory: repository root
- Build command: `npm run build` (configured in `vercel.json`)
- Serverless entry: `api/index.js` (rewrites every path to it; `maxDuration` 60s)
- Region: `regions: ["sin1"]` (Singapore, set in `vercel.json`) — keeps function-to-database and function-to-visitor latency low for the Asia-based MongoDB Atlas cluster
- Edge caching: `GET /api/public/categories`, `GET /api/public/categories/:id` and `GET /api/public/stats` send `Cache-Control` / `CDN-Cache-Control` (`s-maxage=60, stale-while-revalidate=300`), so repeat requests are served from the Vercel edge and fresh data appears within a minute
- Health check: `/api/health`
- Add every environment variable from `.env.example`; set `CLIENT_URL` and `BETTER_AUTH_URL` to the client URL (`https://smart-waste-client.vercel.app`) and `SERVER_URL` to the server URL (`https://smart-waste-server-rouge.vercel.app`).
- Seed the admin and demo data with `npm run seed:admin` / `npm run seed:demo` from a machine that can reach the same MongoDB Atlas cluster.
- Payments: set `STRIPE_SECRET_KEY` (and optionally `STRIPE_WEBHOOK_SECRET`) to enable Stripe Checkout. Stripe webhook URL: `https://<server>/api/payments/stripe/webhook` (events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`). Return/cancel URLs are built from `CLIENT_URL`. Check `GET /api/health` for `stripe` and `paymentGateway`.
