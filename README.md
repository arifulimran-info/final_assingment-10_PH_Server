Live Client Link: https://clientfinalassingment10.vercel.app
Live Server Link: https://serverfristfinalassingment10.vercel.app
Repo Client Link: https://github.com/arifulimran-info/final_assingment-10_PH_Client
Repo Server Link: https://github.com/arifulimran-info/frist-final-assingment-10-PH-server

Admin Email: admin@email.com
Admin Password: Aa123456789
Manager Email: manager@email.com
Manager Password: Aa123456789

CaterPro is an online catering marketplace. Customers browse fixed-price catering packages, book events, and **pay only after the service is completed**. Catering managers run their business from a dashboard, and admins govern the whole platform. This repository is the REST API that powers it.

## Purpose
Replace phone calls and chats with one organised system: package discovery, booking requests, event progress tracking, secure pay-after-service payments, analytics dashboards and an AI catering assistant.

## Key features
- **BetterAuth JWT verification** – the API verifies BetterAuth-issued JWTs (EdDSA) against the client's JWKS endpoint with `jose`; the role is always re-read from the database, so tokens can't be used to escalate privileges.
- **RBAC** – `admin`, `manager`, `customer` middleware on every protected route; users can only access their own bookings / packages / transactions.
- **Challenge 1** – package search, category + price-range filter, price sorting and pagination, all in MongoDB queries (`GET /api/packages`).
- **Challenge 2** – `authenticate` + `authorize(...roles)` middleware (JWT + RBAC).
- **Challenge 3** – MongoDB aggregation pipelines (`$facet`, `$group`, `$dateToString`): monthly revenue, status distribution, popular packages, bookings per manager, platform stats, bookings awaiting payment.
- **Booking engine** – total = price/person × guests, calculated on the server from the database price; frontend values are ignored (zod strips them). Date + guest validation. Snapshot of package/price stored so history never changes.
- **Event workflow** – `Pending → Confirmed → Preparation → In Progress → Completed` (strictly sequential, enforced atomically). Managers cannot change prices or mark bookings Paid.
- **Stripe payments (pay after completion)** – checkout is only possible for `Completed` bookings; unique transaction IDs; server-side verification with Stripe; idempotent; a partial unique index guarantees **one successful payment per booking**; duplicate charges are auto-refunded; optional webhook.
- **AI – CaterPro Assistant (Gemini)** – key stays on the server; answers use live package data; budget/guest maths is computed in code; graceful fallback when the AI is down.
- **Notifications, wishlist, reviews, reports/moderation, contact + newsletter**, packages with embedded menu items, soft-delete for packages that have bookings.

## npm packages used
`express`, `cors`, `helmet`, `morgan`, `dotenv`, `mongodb`, `jose`, `zod`, `stripe`, `express-rate-limit`

## Setup
```bash
npm install
cp .env.example .env     # fill in your values
npm run dev              # http://localhost:5000
```
Environment variables are documented in `.env.example` (MongoDB URI, Stripe, Gemini, client URL). **Nothing secret is committed** – `.env` is git-ignored.

### Create the admin / manager accounts
1. Register on the website (normal sign-up → role `customer`).
2. Promote the account:
```bash
npm run set-role -- admin@example.com admin
npm run set-role -- manager@example.com manager
npm run seed -- manager@example.com     # optional: demo packages + categories
```
Afterwards the admin can authorize more managers from the dashboard (`POST /api/admin/managers`).

## Deploy to Vercel
`vercel.json` is included. Import this repo in Vercel, add every variable from `.env.example`, set `CLIENT_URL`/`CLIENT_URLS` to your deployed client URL and `BETTER_AUTH_URL` to the same client URL. CORS is restricted to those origins. If you use the Stripe webhook, add `https://YOUR-SERVER.vercel.app/api/payments/webhook`.

## Client integration contract (BetterAuth lives in the Next.js app)
- Same MongoDB database & `DB_NAME` as the client's BetterAuth MongoDB adapter (collection `user`).
- BetterAuth `jwt()` plugin enabled with `issuer` and `audience` = `BETTER_AUTH_URL`; JWKS at `/api/auth/jwks`.
- User additional fields: `role` (default `customer`, `input: false`), `status`, `phone`, `address`, `businessName`, `businessDescription`, `businessPhone`, `businessAddress`, `businessImage`.
- The client sends `Authorization: Bearer <jwt>` to every protected endpoint.

## API overview
| Area | Endpoints |
|---|---|
| Public | `GET /api/categories`, `/api/packages` (search, category, minPrice, maxPrice, sort, page, limit), `/api/packages/featured`, `/api/packages/meta`, `/api/packages/:id`, `/api/reviews`, `/api/stats/public`, `POST /api/contact`, `/api/newsletter` |
| Account | `GET/PUT /api/me`, `/api/notifications`, `/api/wishlist` |
| Customer | `GET /api/bookings/overview`, `POST /api/bookings`, `GET /api/bookings/my`, `GET /api/bookings/:id`, `PATCH /api/bookings/:id/cancel`, `POST /api/bookings/:id/review`, `/report` |
| Payments | `POST /api/payments/checkout`, `/verify`, `/cancel`, `GET /api/payments/my`, `POST /api/payments/webhook` |
| Manager | `/api/manager/overview`, `/packages` (CRUD), `/bookings`, `PATCH /bookings/:id/decision`, `/events`, `PATCH /events/:id/status`, `/payments` |
| Admin | `/api/admin/overview`, `/managers`, `/customers` (+ role change), `/packages`, `/categories`, `/bookings` (+ moderation), `/transactions` (+ refund), `/awaiting-payments`, `/messages` |
| AI | `POST /api/ai/chat` |

All responses are JSON: `{ success, data?, message?, errors?, pagination? }`.
