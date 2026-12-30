# Libra Library Management System

A multilingual (English, Amharic, and Afaan Oromo) library management application built with React, Vite, Express, Prisma, and PostgreSQL.

## Requirements

- Node.js 20 or later
- npm
- PostgreSQL

## Local setup

1. Install dependencies: `npm install`
2. Create a PostgreSQL database named `library_management` (or choose another name and update `DATABASE_URL`).
3. Copy `.env.example` to `.env`, then set the PostgreSQL connection string, a random `JWT_SECRET` of at least 32 characters, and the school administrator email and password. The seed provisions a Super Admin as `admin@library.com` if platform-owner credentials are not configured; it generates a strong one-time password and prints it only when creating the account. Optionally set `PLATFORM_OWNER_EMAIL` and `PLATFORM_OWNER_PASSWORD` to provide explicit platform-owner credentials.
4. Generate the Prisma client and synchronize the PostgreSQL schema: `npm run db:generate` and `npm run db:push`.
5. Create or update the administrator account: `npm run seed` (or `npm run db:seed`).
6. Start the web app and API: `npm run dev`.

The web app runs at `http://localhost:5173`; the API runs at `http://localhost:4000`. The school administrator signs in with the credentials configured in `.env`; the platform owner can manage schools and global branding from the Super Admin dashboard. Save the generated platform-owner password securely, avoid retaining it in shared/deployed logs, and change it after signing in. The local frontend API URL is set in the ignored `.env.local`; `CLIENT_ORIGIN` can contain a comma-separated list of allowed frontend origins. Do not use development credentials in production.

## Features

- English and Amharic interface with persisted language preference.
- Authenticated librarian/admin workspace, role-aware API, request throttling for sign-in, and audit logs.
- Dashboard statistics, monthly circulation trends, category summaries, and recent activity.
- Dashboard and reports include total book copies and total exam-sheet copies.
- Automatically caches successfully loaded dashboard and data-view responses in browser storage for offline access; views without an initial cache use empty collections and zeroed dashboard metrics.
- Searchable Books, Exam Sheets, student, teacher, and staff media listings with Grid/List view controls; inventory tracking; and student and teacher portals with a combined book/exam-sheet catalog, item-type filters, a dedicated Digital Media tab, and reservation requests for either item type. Digital media uploads and XLSX/DOCX import and export are supported. DOCX imports require a table whose first row contains the exported field names. XLSX uses the patched official SheetJS 0.20.3 release from the SheetJS CDN; the outdated npm registry package is intentionally not used.
- Multi-book circulation transactions and per-book return processing with configurable daily late fees (`FINE_PER_DAY`, default 5 ETB).
- Dedicated active-returns workspace with borrower search, single returns, and atomic batch returns; each return updates availability and calculates late fees.
- Admin-configurable library name, browser app title, and English/Amharic interface text, persisted in PostgreSQL.
- Public, animated landing page with an up-to-date catalog preview; only the Super Admin can manage its logo, copy, contact details, announcement, and copyright from the platform dashboard.
- Persistent global light/dark theme switch and animated page transitions.
- Admin-managed additional fields for books, patrons, and inventory, stored as serialized JSON text separately from typed core fields; fines and asset values use PostgreSQL double-precision fields.
- Fine calculation and payment collection; daily circulation statistics refresh automatically while the dashboard is open.
- Validated PDF/audio uploads and delivery; uploads are limited to PDF and common audio formats and 50 MB. XLSX/DOCX imports are capped at 5 MB and 5,000 rows.
- Categorized digital resources (Textbooks, Reference, Fiction, Research Papers, Course Material, or Other), searchable by students and teachers, with media-type/category filters and staff deletion of media records.
- Staff-only Cloudinary uploads for supported image, PDF, and audio files; PDF files open in the in-app viewer through authenticated backend routes using short-lived, Cloudinary-signed download URLs. Other supported media retain secure Cloudinary URLs, and existing local media remains available through the API file-delivery fallback.
- Camera-based QR/barcode scanning for checkout and returns (requires HTTPS or localhost and camera permission).
- Daily overdue reminder emails with persisted per-book/per-day delivery records; configure SMTP to enable delivery.
- Separate staff and student/teacher sign-in with distinct role tabs; members can use their member code, email, or Ethiopian phone number and are restricted to their personal portal. New student/teacher accounts created with a valid phone number receive a generated temporary password by SMS Ethiopia and must choose a new password at first sign-in. Existing accounts keep their current password and do not require a forced change. Login includes a rate-limited SMS one-time-code password reset. Passwords must contain at least 6 characters and are stored as hashes on linked portal accounts; there is no public account registration.
- Member dashboard with active loans, due dates, currently accrued overdue fines, and returned-loan history; searchable catalog with online reservation requests and cancellation. Staff have a live-refreshing reservation queue to approve, issue (creating an active loan and updating book availability), or cancel requests.
- Student and teacher portals include a searchable Digital Media tab for linked books, exam sheets, PDFs, and other digital resources, with in-app PDF previews delivered through the authenticated backend.

## API outline

All endpoints below (except health, public settings/catalog, sign-in, and password recovery/first-login setup) require `Authorization: Bearer <token>`.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/api/auth/login` | Sign in and receive an 8-hour access token |
| GET | `/api/auth/me` | Read the signed-in account |
| POST | `/api/auth/first-login-change` | Set a permanent password using the short-lived first-login setup token |
| POST | `/api/auth/password-reset/request` | Request a short-lived reset code by registered Ethiopian mobile number |
| POST | `/api/auth/password-reset/verify` | Verify a reset code and receive a short-lived reset token |
| POST | `/api/auth/password-reset/complete` | Set a new password using a verified reset token |
| GET | `/api/public/settings` | Read public library branding and interface text |
| GET | `/api/public/catalog` | Read a small public preview of recently updated books |
| GET, POST, PUT | `/api/admin/settings` | Read or update operational settings and English/Amharic interface text (admin only; platform identity, landing-page content, and footer notices are Super Admin only) |
| GET, PUT | `/api/platform/settings` | Read or update global platform branding and landing-page settings (Super Admin only) |
| GET, PUT | `/api/platform/profile` | Read or update the Super Admin username and email; profile changes require the current password |
| PUT | `/api/platform/profile/password` | Verify the current password and set a new Super Admin password |
| GET | `/api/platform/overview` | Aggregate school, book, and active-member counts (Super Admin only) |
| GET, POST | `/api/platform/tenants` | List schools or create a school with its first administrator (Super Admin only) |
| PUT | `/api/platform/tenants/:id` | Update a school profile or activate/suspend it (Super Admin only) |
| PUT | `/api/settings` | Legacy update route for library settings (admin only) |
| POST, PUT | `/api/admin/change-password` | Verify the current password and set a new administrator password |
| GET | `/api/dashboard` | Dashboard aggregates and circulation charts |
| GET, POST | `/api/books` | Search and create books |
| GET, POST | `/api/exam-sheets` | Search exam sheets (staff and signed-in members) and create records |
| PUT, DELETE | `/api/books/:id` | Update and remove books |
| GET | `/api/push/vapid-public-key` | Read the public Web Push key and configuration state |
| POST, DELETE | `/api/push/subscriptions` | Register or remove the signed-in user's device subscription |
| GET, POST | `/api/patrons` | Search and create students or teachers; create accepts optional `memberCode` and portal `password` |
| PUT, DELETE | `/api/patrons/:id` | Update and remove patrons; update accepts an optional portal `password` to set/reset credentials |
| POST | `/api/patrons/:id/account` | Provision or reset a patron portal password (staff only) |
| GET | `/api/portal/loans` | Read the signed-in patron's own active loans, accrued fines, and history |
| GET, POST | `/api/portal/reservations` | Read the patron's reservations or submit a book or exam-sheet reservation request |
| POST | `/api/portal/reservations/:id/cancel` | Cancel the patron's own active reservation |
| GET, POST | `/api/grade-sections` | List active grade sections or create one; section edits and removals are administrator-only |
| PATCH, DELETE | `/api/grade-sections/:id` | Rename, activate/deactivate, or remove an unused grade section (referenced sections are deactivated) |
| GET | `/api/video-reservations` | Search video-screening reservations; teachers see only their own requests |
| GET | `/api/video-reservations/teachers` | List active teachers for staff reservation forms |
| GET | `/api/video-reservations/availability` | Return occupied periods and sections without exposing reservation details |
| POST, PATCH, DELETE | `/api/video-reservations` | Create, update/cancel, or delete reservations with teacher ownership and staff role checks |
| PATCH | `/api/video-reservations/:id/review` | Approve or reject a pending reservation (administrator or librarian only) |
| GET, PUT | `/api/reservations` | Staff reservation queue and status management; fulfilling a reservation atomically creates a loan and decrements book availability |
| GET, POST | `/api/loans` | Search circulation history and issue multiple books |
| POST | `/api/loans/items/:id/return` | Return an item and calculate late fees |
| POST | `/api/loans/return` | Atomically return 1–100 active items and calculate late fees |
| POST | `/api/loans/scan/return` | Find a book by barcode/ISBN and return its oldest active loan |
| POST | `/api/loans/items/:id/fines/pay` | Record a fine payment |
| GET, POST | `/api/inventory` | Browse and register assets |
| PUT, DELETE | `/api/inventory/:id` | Update and remove assets |
| GET | `/api/media` | Search and list digital resources, including their complete secure file URLs (staff and signed-in members) |
| POST | `/api/media/upload` | Upload a validated PDF or audio resource to Cloudinary with an optional category (staff only) |
| POST | `/api/upload` | Upload an image, PDF, or audio file to Cloudinary and return its secure URL (staff only) |
| DELETE | `/api/media/:id` | Delete a media record and any legacy local file (staff only) |
| GET | `/api/media/:id/file` | Authenticated legacy file delivery or redirect to its Cloudinary URL |
| GET, POST | `/api/custom-fields` | Read fields or (admin only) add fields |
| DELETE | `/api/custom-fields/:id` | Remove a field (admin only) |
| GET | `/api/audit-logs` | Read audit history (admin only) |

`npm run db:reset` drops all data in the configured PostgreSQL database and recreates the schema; use it only when you intend to reset the database. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM` in `.env` to enable daily overdue reminders; reminders are skipped with an explicit warning if SMTP is not configured. Set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` in `.env` to enable staff Cloudinary uploads. Configure `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` on the API server to enable Web Push; generate a key pair with `npx web-push generate-vapid-keys` and use a `mailto:` or HTTPS subject. The private key must remain server-side; only the public key is exposed to authenticated clients. Missing VAPID settings leave reservation creation and updates working, but skip push delivery. The client accepts `VITE_API_URL` as either the deployed API origin or its `/api` root; all frontend API requests, including borrowing and reservation deletes, use this centralized base URL. Configure `CLIENT_ORIGIN`, `UPLOAD_DIR` (for legacy local media), and the database and signing secrets for the deployment environment. For cross-site production frontend/backend domains, set `COOKIE_SAME_SITE=None` and `COOKIE_SECURE=true` on Render; production defaults to `None` and secure cookies, while development defaults to `Lax` and non-secure cookies. `COOKIE_SAME_SITE` accepts `none`, `lax`, or `strict`, and `COOKIE_SECURE` accepts `true`/`false`. Back up the database and Cloudinary assets separately. The browser-only document and spreadsheet parsers are build dependencies; the production API can be installed with `npm ci --omit=dev` after building the client and server.

Configure these API-server environment variables in Render to enable SMS delivery:

- `SMS_ETHIOPIA_API_KEY`: API key from the SMS Ethiopia dashboard.
- `SMS_ETHIOPIA_API_URL`: optional; defaults to `https://smsethiopia.com/api/sms/send`.

Configure an approved sender ID on the SMS Ethiopia account; it is associated with the API key and is not sent as a separate request field. The send API uses the `KEY` request header and a JSON body containing `msisdn` and `text`. Messages use the normalized international digits format (for example, `251911234567`). If the API key is absent or delivery fails, the app logs safe diagnostics and keeps account creation working; the UI reports that the onboarding SMS was not sent. Do not put these credentials in frontend environment variables.

The additive tenant migration creates a `default` school, assigns existing library records to it, and adds tenant-scoped uniqueness without deleting existing tables or records. The password-authentication migration only adds `User.mustChangePassword` with a `false` default and a reset-challenge table; it does not rewrite existing password hashes. The video-reservations migration only adds the `GradeSection` and `VideoReservation` tables, indexes, and relations; it does not modify existing users, passwords, patrons, or circulation records. Generate the Prisma client and apply pending migrations before deploying the updated API. For a database whose migration history is already managed by Prisma, run `npx prisma generate` and `npx prisma migrate deploy` (or `npm run db:generate` and `npm run db:deploy`). For a fresh local database, `npm run db:push` can synchronize the schema before seeding. If an existing database was created with `db:push` and does not have matching Prisma migration history, do not run `db:deploy` blindly; back up the database and baseline its migration history first. Never use `npm run db:reset` to upgrade or migrate an existing library database.

## Notes for production deployment

For a production build, install all dependencies, configure the database URL, run `npm run db:generate`, apply pending migrations using the database's established migration workflow, and run `npm run build`; seed the school admin and, if configured, platform owner before pruning development dependencies. The build emits the static client in `dist/` and the compiled API in `dist-server/`. The API can then run with production dependencies using `npm start`.

Use HTTPS, a managed database, private persistent file storage, and a secret manager. Restrict CORS to the deployed client origin. Back up the database and uploaded media, rotate JWT secrets, and configure monitoring and a trusted SMTP relay. Camera access only works in secure browser contexts. Student/teacher login accounts must be created by library staff; accounts created with a valid mobile number receive an initial password by SMS and require a first-sign-in password change. Push notifications require a supported browser and HTTPS; on iPhone/iPad they require Libra to be installed as a Home Screen app.

## Cloudflare Workers setup (configuration only)

The repository includes a Wrangler configuration with `nodejs_compat` and configures Prisma to use the PostgreSQL driver adapter. Before deploying, add the production values as Worker secrets:

```sh
npx wrangler secret put DATABASE_URL
npx wrangler secret put DIRECT_URL
npx wrangler secret put JWT_SECRET
npx wrangler deploy
```

These commands do not make the existing API Worker-compatible. The configured entrypoint is the current Express server, which calls `app.listen()` and uses Node filesystem-backed uploads; it is not a Workers module handler and cannot run on Workers as-is. Port the API to a Workers-compatible `fetch` entrypoint and replace local-disk uploads with persistent object storage before expecting deployment to work. For PostgreSQL connectivity from Workers, use Cloudflare Hyperdrive and initialize `PrismaPg` with its connection string in the Worker request environment; the current Node-style Prisma initializer reads `DATABASE_URL` and is suitable for local Node execution, not a substitute for wiring a Hyperdrive binding.
