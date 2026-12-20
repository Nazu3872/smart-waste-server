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

- Public catalog endpoints for waste categories, service areas and recycling centers.
- Customer requests with a **price snapshot** per item, so later category price changes never alter an existing request.
- Admin approve/assign, reassign, reject and cancel flows, plus CRUD for categories, operators, areas and recycling centers.
- Operator collection recording, server-side final fee calculation, fee confirmation and recycling processing.
- Stripe Checkout (preferred when `STRIPE_SECRET_KEY` is set) and SSLCommerz sandbox checkout, both with server-side verification and idempotent callbacks.
- Image uploads through **ImgBB** (preferred when `IMGBB_API_KEY` is set) or **Cloudinary** as a fallback, Gemini-powered EcoBot, and in-app notifications for all three roles.
- Aggregation pipelines for waste by category, recyclable/non-recyclable split, monthly waste, monthly revenue, area-wise performance, recycling-center performance and status distribution.

## Tech stack

- Node.js + Express 5, TypeScript (NodeNext ESM)
- MongoDB + Mongoose 9
- JWT verification with `jose` against the Better Auth JWKS endpoint
- Zod validation, Multer + ImgBB / Cloudinary uploads
- Google Gemini (`@google/genai`) for EcoBot
- Stripe Checkout and SSLCommerz sandbox payments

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

SSLCZ_STORE_ID=
SSLCZ_STORE_PASSWORD=
SSLCZ_IS_SANDBOX=true

STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
PAYMENT_GATEWAY=

ADMIN_NAME=SmartWaste Admin
ADMIN_EMAIL=admin@smartwaste.com
ADMIN_PASSWORD=Admin@12345
ADMIN_PHONE=+8801700000000
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGODB_URI`, `MONGODB_DB` | yes | MongoDB connection (must match the client) |
| `CLIENT_URL` | yes | CORS and SSLCommerz redirect URLs |
| `SERVER_URL` | yes | Public API URL used for gateway callbacks |
| `BETTER_AUTH_URL` | yes | Better Auth base URL (JWKS source) |
| `IMGBB_API_KEY` | for ImgBB | Image uploads via ImgBB (preferred when set; free key from https://api.imgbb.com) |
| `CLOUDINARY_*` | if no ImgBB | Cloudinary image uploads (fallback when `IMGBB_API_KEY` is absent) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | for AI chat | EcoBot assistant |
| `SSLCZ_STORE_ID`, `SSLCZ_STORE_PASSWORD`, `SSLCZ_IS_SANDBOX` | for SSLCommerz | SSLCommerz sandbox fallback |
| `STRIPE_SECRET_KEY` | for Stripe | Stripe Checkout (test or live). Preferred over SSLCommerz when set |
| `STRIPE_WEBHOOK_SECRET` | optional | Verifies signed Stripe webhooks (`whsec_...`) |
| `PAYMENT_GATEWAY` | optional | Force `stripe` or `sslcommerz`; default auto = Stripe if configured, else SSLCommerz |
| `ADMIN_*` | for seeding | Initial admin account |

## API map

| Prefix | Purpose |
| --- | --- |
| `/api/public` | Categories, areas, centers, platform stats |
| `/api/me` | Current user profile |
| `/api/uploads` | Image uploads (ImgBB preferred, Cloudinary fallback) |
| `/api/notifications` | In-app notifications |
| `/api/ai` | EcoBot chat (public, rate-limited) |
| `/api/customer` | Requests, dashboard, payments |
| `/api/payments` | Stripe / SSLCommerz checkout, callbacks, webhook, results |
| `/api/operator` | Assigned requests, schedule, collection, fee, recycling |
| `/api/admin` | Dashboard aggregations and management |

## Workflow

1. Customer submits a request â†’ items store a `unitPrice` snapshot.
2. Admin approves and assigns an active operator (or rejects/cancels/reassigns before collection).
3. Operator confirms the pickup schedule.
4. Operator records actual weights â†’ server computes `finalFee = Î£(actualWeight Ã— saved unitPrice)`.
5. Operator confirms the final fee â†’ request becomes `AWAITING_PAYMENT`.
6. Customer pays via Stripe Checkout or SSLCommerz â†’ the return/callback is verified with the gateway API, the payment becomes `PAID` and the request `PAID` (idempotent, duplicate successful payments rejected).
7. Operator splits each item into recyclable/non-recyclable weights (must equal the actual weight), selects an active center and marks items `PROCESSED`.
8. When every item is processed, the operator completes the request â†’ `COMPLETED`.

Request statuses: `REQUESTED`, `APPROVED`, `REJECTED`, `SCHEDULED`, `COLLECTED`, `AWAITING_PAYMENT`, `PAID`, `COMPLETED`, `CANCELLED`. Payment statuses: `UNPAID`, `PENDING`, `PAID`, `FAILED`.

## Security

- Exactly three roles: `admin`, `operator`, `customer`. Public registration always creates a customer; only admins create operators; users cannot change their own role.
- Every request verifies the Better Auth JWT and reloads the user, then applies role and ownership checks.
- Operators can only read and mutate their own assigned requests; cross-operator access returns `403`/`404`.
- Price snapshots prevent operators from changing prices; final fees are recalculated server-side.
- Payment callbacks are gateway-verified and idempotent; duplicate successful payments are rejected.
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
- Health check: `/api/health`
- Add every environment variable from `.env.example`; set `CLIENT_URL` and `BETTER_AUTH_URL` to the client URL (`https://smart-waste-client.vercel.app`) and `SERVER_URL` to the server URL (`https://smart-waste-server-rouge.vercel.app`).
- Seed the admin and demo data with `npm run seed:admin` / `npm run seed:demo` from a machine that can reach the same MongoDB Atlas cluster.
- Payments: set `STRIPE_SECRET_KEY` (and optionally `STRIPE_WEBHOOK_SECRET`) to enable Stripe Checkout automatically; otherwise SSLCommerz is used. Stripe webhook URL: `https://<server>/api/payments/stripe/webhook` (events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`). Return/cancel URLs are built from `SERVER_URL`. Check `GET /api/health` for `stripe`, `sslcommerz` and `paymentGateway`.
