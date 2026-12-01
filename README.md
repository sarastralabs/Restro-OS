# Restro OS

Multi-tenant restaurant platform: one system for every restaurant on it. A Super Admin onboards restaurants (tenants); each restaurant has outlets, owners, managers and floor/kitchen staff.

**Phase 0: foundation.** Tenants, outlets, users and roles, email and PIN sign-in, tenant isolation with Postgres Row-Level Security, the Super Admin console and the owner/manager dashboard.

**Phase 1: dine-in MVP.** Menu (sizes, add-ons, GST rate, kitchen station, per-outlet stock-outs), tables with printable QR codes, POS counter, waiter floor screen, kitchen display, guest QR ordering, GST billing, split payments and basic reports. Screens update live over WebSockets.

| Screen | URL | Who |
| --- | --- | --- |
| Guest QR menu | `/t/<table code>` | Anyone at the table (no login) |
| Counter (POS) | `/pos` | Owner, manager, cashier |
| Floor (waiter) | `/waiter` | Owner, manager, waiter (works on a phone) |
| Kitchen display | `/kds` | Owner, manager, kitchen, cashier |
| Dashboard | `/dashboard` | Owner, manager: reports, menu, tables & QR, staff |

How an order flows:

1. A guest scans the table QR and orders. By default staff approve QR items first; an outlet can switch to sending them straight to the kitchen.
2. Accepted items become KOTs, one per kitchen station (kitchen, tandoor, bar), and appear on the kitchen display.
3. Cooks tap New → Cooking → Ready. The waiter's floor and the guest's phone update live.
4. The cashier prints the bill. It gets a GST invoice number, with tax shown as CGST + SGST.
5. Payment is recorded as UPI, card or cash. Several payments split a bill, and cash shows the change. The table frees up once the bill is fully paid.

Pricing rules: prices exclude GST; the discount applies before tax; tax is calculated per line at the dish's GST rate; the optional service charge applies to dine-in only and is not taxed (see Known gaps); the total rounds to the nearest rupee. Clients never send prices: the server reprices every line from the menu.

### Online payment (Razorpay)

Each restaurant connects **its own** Razorpay account under Dashboard → Payments, so money settles straight to the restaurant.

- The Key Secret and webhook secret are encrypted with AES-256-GCM using `PAYMENTS_ENC_KEY` before they are stored. They are never sent back to the browser. Keys are checked with Razorpay before they are saved.
- On the QR page, a guest taps **Pay online**, picks a tip and pays in Razorpay Checkout. The server sets the amount: what's due plus the tip. An open order is billed first, which freezes it, and discounts or reopening are blocked while a payment is in progress.
- A payment is confirmed in either of two ways. In both, re-sending the same confirmation never counts the money twice.
  - The browser callback, which carries a signature made from the order and payment IDs with the Key Secret.
  - The webhook (`POST /webhooks/razorpay`, events `payment.captured` and `payment.failed`), which is signed with the webhook secret. It also covers guests who close the page before returning.
- A payment for the wrong amount is recorded as failed and doesn't close the bill.
- The webhook needs a public HTTPS URL. For local testing, use a tunnel such as `ngrok http 4100`.
- Turn on **auto-capture** in Razorpay (Account & Settings → Payment capture). Otherwise authorized payments are refunded automatically.

`apps/api/test/payments.test.ts` runs the whole flow against a local fake of the Razorpay API, so it needs no network access or real keys.

### Known gaps (next up)

- Staff can't yet show a payment QR from the counter. Counter UPI and card payments are still recorded by hand.
- Online refunds go through the Razorpay dashboard; they aren't built in yet.
- Bills and QR codes print through the browser. Direct ESC/POS thermal-printer printing is still to come.
- The waiter and POS screens are responsive web pages; the native Expo app is still to come.
- No GST is charged on the service charge yet.

## Stack

| Part | Tech |
| --- | --- |
| `apps/api` | Node.js, Express 5, TypeScript, `pg`, zod, JWT |
| `apps/web` | Next.js 16 (App Router), Tailwind CSS 4 |
| `packages/shared` | Roles, permissions and types used by both |
| Database | PostgreSQL 16 in Docker (port 5433) |

## Run it

Needs Node 22+, pnpm and Docker Desktop.

```powershell
pnpm install
copy apps\api\.env.example apps\api\.env
copy apps\web\.env.example apps\web\.env.local
pnpm db:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

- Web: http://localhost:3000
- API: http://localhost:4100 (port 4000 was taken by another container on this machine)

The demo logins are listed at the top of `apps/api/scripts/seed.ts`.

## Apps

| App | Who | Sign-in | Folder |
| --- | --- | --- | --- |
| Web (browser) | Owners, managers | Email on `/r/<restaurant-id>`. **No PIN sign-in in a browser.** | `apps/web` |
| Desktop (Windows/Mac, Electron) | The outlet's billing counter | **The outlet's counter PIN only**, set by the owner under Outlets; no email sign-in | `apps/desktop` |
| Mobile (Android/iOS, Expo) | Waiters | PIN only. The phone is linked to a restaurant and outlet once. | `apps/mobile` |

The API enforces which app each PIN role can use: `/auth/pin-login` takes `device: "mobile" | "desktop"`. Waiter PINs work only on mobile. The desktop app accepts only an outlet's **counter PIN**: a cashier-role "counter" account per outlet (`users.counter_outlet_id`), set by the owner with `PUT /outlets/:id/counter-pin`. Counter accounts are not listed as staff and do not count toward the staff limit. A PIN used in the wrong app is rejected like a wrong PIN.

### Desktop app

```powershell
pnpm --filter @ros/desktop dev
```

- The desktop app is a locked-down window onto the web app: no Node.js access, only the Restro OS address, other links open in the normal browser, and an offline page that retries.
- The server address comes from `apps/desktop/config.json` (`webUrl`), or from the `RESTRO_WEB_URL` env var. Set it to the hosted web URL before building installers.
- Build installers: `pnpm --filter @ros/desktop dist:win` (NSIS `.exe`) or `dist:mac` (`.dmg`, built on a Mac). Output goes to `apps/desktop/dist`. Code signing is not set up yet, so Windows will show a SmartScreen warning.
- `pnpm --filter @ros/desktop smoke` loads the app without showing a window and prints what the page sees.

### Mobile waiter app

The mobile app is installed with npm on its own; it is not part of the pnpm workspace, because Metro works best with a flat `node_modules`.

```powershell
cd apps/mobile
npm install
npx expo start
```

- On a phone, the API address must be the PC's LAN address. Set `EXPO_PUBLIC_API_URL=http://<pc-ip>:4100` in `apps/mobile/.env`, and allow that address through the Windows firewall.
- Screens:
  - First run: restaurant ID, then outlet.
  - PIN keypad.
  - Live floor with guest calls, QR items to accept and "ready" alerts.
  - Table view: add items with sizes, add-ons and notes, send to the kitchen, accept QR items, mark items served, print the bill.
- `npx expo start --web --port 8082` previews it in a browser. Add `http://localhost:8082` to the API's `WEB_ORIGIN`.
- Store builds use EAS (`npx eas-cli build`). The app's IDs are `com.restroos.waiter`.

## Plans, features and branding (Super Admin)

The Super Admin console at `/<ADMIN_PATH>` has three sections: **Overview** (platform totals, revenue, restaurants by plan), **Restaurants** and **Plans & features**.

- **Plans** (`plans` table) each have a monthly price, limits and feature switches:

  | Limits | Features |
  | --- | --- |
  | Outlets, staff accounts, tables per outlet | QR ordering, online payments, kitchen display, waiter app, desktop app, reports, custom branding |

  Editing a plan applies straight away to every restaurant on it. A plan that restaurants are on can't be retired.
- **Per-restaurant switches:** on a restaurant's page, any feature or limit can be overridden. The override is marked "custom" and has a "Reset to plan" link. Effective settings are the plan's settings plus the overrides.
- **Enforcement is in the API** (`apps/api/src/lib/entitlements.ts`), not just the screens:
  - Limits are checked under a lock, so two people adding at the same moment can't both slip past a limit.
  - Switching off reports or the kitchen display removes the matching permissions.
  - With QR ordering off, a table's QR page returns "not found".
  - With the waiter app or desktop app off, PIN sign-in on that app is refused.
  - With online payments off, both the guest Pay button and the Payments settings are blocked.
- **Branding** (`tenant_branding`): a display name, a brand colour and a logo (PNG/JPEG/WebP up to 300 KB; the file type is checked from its bytes, and SVG is refused). It is shown only when the restaurant's plan includes custom branding. Sign-in screens always show Restro OS. After sign-in, the restaurant's branding appears in:
  - **Web dashboard:** brand colours (CSS variables), logo and name.
  - **Desktop app:** window title and taskbar icon.
  - **Waiter app:** theme, logo and name.
  - **Guest QR menu:** logo and name.
- **Desktop installer:** `pnpm --filter @ros/desktop dist:win` builds `apps/desktop/dist/Restro OS Setup <version>.exe`. Owners and managers download it from **Dashboard → Apps** through a signed link that expires after 10 minutes. The API serves the newest installer in that folder, or the file at `DESKTOP_INSTALLER_PATH`. Every restaurant gets the same installer, and the app takes on the restaurant's branding after sign-in. The installer's own icon is always Restro OS; a per-restaurant installer icon would need a separate build per restaurant.

## IDs

| What | Format | Example |
| --- | --- | --- |
| Restaurant number | 2+ digits, unique, assigned in order | 88 |
| Restaurant ID | initials + restaurant number + 4 random digits | **SG883456** (sign-in page `/r/SG883456`, any letter case) |
| Outlet number | 1, 2, 3 … within the restaurant | Indiranagar = 1 |
| Waiter ID | restaurant no. + outlet no. + 3-digit serial | **881001**, 881002 … |
| Counter ID | restaurant no. + outlet no. + 000 | **881000** |

- The Restaurant ID is generated when the Super Admin onboards a restaurant, and can't be changed afterwards.
- Waiter IDs are assigned when a waiter is added under Staff. A waiter works at exactly one outlet. Moving them to another outlet gives them that outlet's next ID.
- Counter IDs are assigned when the owner first sets an outlet's counter PIN.
- Waiters sign in to the phone app with **Waiter ID + PIN** only. After 8 wrong PINs, that Waiter ID is locked for 15 minutes.
- Code: `apps/api/src/lib/ids.ts`, migration `010_hierarchical_ids.sql`. Test: `apps/api/test/ids.test.ts`.

## Desktop computers are locked to an outlet

1. In **Dashboard → Apps**, the owner or manager picks an outlet (and optionally names the computer), then clicks **Download for <outlet>**. This registers a pending computer with a one-time **setup code**: 8 characters, valid for 7 days. Only its hash is stored.
2. The file downloads as `Restro OS Setup - BLR-IND [K7PQ-X9MA].exe`. The installer saves its own file name (`apps/desktop/installer.nsh`).
3. On first launch the app reads the code from that name and exchanges it at `POST /devices/activate` for a device token. The token is stored encrypted with the OS keychain (Electron `safeStorage`). If the file was renamed, the app shows a setup screen and asks for the code; the dashboard shows it after download.
4. From then on the app opens straight to that restaurant with the outlet fixed:
   - Sign-in needs the device token and the counter PIN of that same outlet. Another outlet's counter PIN, staff PINs and email sign-in are all refused.
5. The **Computers** list (Apps tab) shows each computer's status and when it was last used. **Remove** signs it out at once and turns it back into a setup screen.

To try auto-setup without installing: `RESTRO_SETUP_CODE=<code> pnpm --filter @ros/desktop dev`.

## Kitchen display (off for now)

The Kitchen display is switched off in every plan (migration 008). That hides the Kitchen screen and link and removes the kitchen role from staff creation. Waiters and the counter mark dishes **Served** directly. The code is still there: switch **Kitchen display** back on per plan or per restaurant in the Super Admin console.

## Waiter-only ordering

The **Guests order from QR** switch (per plan, or per restaurant in the Super Admin console) controls whether guests can order from the table QR. Turned off:
- The QR page becomes a view-only menu, with a "Your waiter will take your order" banner and Call waiter, Water and Ask for bill buttons.
- `POST /public/t/:token/orders` is refused, so only waiters and the counter take orders.

The **QR table menu** switch, by contrast, hides the QR page entirely.

## Sign-in pages

| Who | Where |
| --- | --- |
| Restaurant owners and managers | `/r/<Restaurant ID>`, e.g. `/r/SG883456`. In a browser it shows email sign-in only; inside the desktop app it shows only the outlet's counter PIN. `/login` asks for the Restaurant ID and forwards there; a device remembers its restaurant. |
| Waiters | The phone app: Waiter ID + PIN. |
| Platform Super Admin | `/<ADMIN_PATH>`, a secret segment set in `apps/web/.env.local` (server-only). Nothing in the app links to it. `/admin` and the internal `/sa` route return 404. If `ADMIN_PATH` is unset, the console can't be reached at all. |

The API enforces the same split. `/auth/login` signs in only users of the named restaurant. `/auth/platform/login` signs in only the Super Admin. A mismatch looks exactly like a wrong password. The hidden URL hides the console; the password is still what protects it.

```powershell
pnpm test
```

The tests check tenant isolation in the database and through the API: cross-tenant reads and writes, Super Admin-only routes, manager limits, PIN sessions locked to one outlet, and suspension blocking sign-in. They also check the order flow: server-side pricing, GST and service charge, KOT routing by station, QR approval, split payments, and void permissions.

## How tenant isolation works

- Every tenant-owned table has `tenant_id`, and Row-Level Security is enabled and forced on all of them.
- The API connects as `ros_app`, which is not a table owner, so RLS always applies. Migrations run as `ros_owner`.
- Each request runs in a transaction that sets `app.tenant_id` (or `app.is_super_admin`) with `set_config(..., true)`, so a pooled connection never carries one tenant's context into another request.
- Sign-in happens before any tenant is known, so it uses narrow `SECURITY DEFINER` functions (`auth_*`) that return only what login needs.
- Staff PINs are stored as `HMAC(PIN_SECRET, tenant_id:pin)`: unique within a restaurant and never stored in plain text.

## Roles

| Role | Scope | Signs in with |
| --- | --- | --- |
| Super Admin | Whole platform | Email + password |
| Owner | Every outlet of their restaurant | Email + password (PIN optional) |
| Manager | Assigned outlets; manages cashier, waiter and kitchen staff there | Email + password (PIN optional) |
| Cashier, Waiter, Kitchen | Assigned outlets; a PIN session is locked to one outlet | PIN on the restaurant's page, after picking the outlet |

Default permissions are in `packages/shared/src/index.ts`. Owners can override them per role under **Roles & permissions**.

## API

| Method | Path | Who |
| --- | --- | --- |
| POST | `/auth/login` (with `tenantSlug`), `/auth/pin-login` | Restaurant users |
| POST | `/auth/platform/login` | Super Admin only |
| GET | `/public/restaurants/:slug` | Anyone (name + outlets for the login page) |
| GET | `/auth/me` | Signed in |
| GET/POST/PATCH | `/admin/tenants`, `/admin/tenants/:id`, `/admin/stats` | Super Admin |
| GET/POST/PATCH | `/outlets` | Restaurant users (manage = owner) |
| GET/POST/PATCH | `/users` | Owner, manager |
| GET, PUT | `/roles`, `/roles/:role` | Owner |
| GET | `/audit-logs` | Owner, manager, Super Admin |
