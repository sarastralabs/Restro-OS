# Restro OS

Multi-tenant restaurant platform: one system for every restaurant on it. A Super Admin onboards restaurants (tenants); each restaurant has outlets, owners, managers and floor/kitchen staff.

**Phase 0: foundation.** Tenants, outlets, users and roles, email and PIN sign-in, tenant isolation with Postgres Row-Level Security, the Super Admin console and the owner/manager dashboard.

**Phase 1: dine-in MVP.** Menu (sizes, add-ons, GST rate, kitchen station, per-outlet stock-outs), tables with printable QR codes, POS counter, waiter floor screen, kitchen display, guest QR ordering, GST billing, split payments and basic reports. Screens update live over WebSockets.

| Screen | URL | Who |
| --- | --- | --- |
| Guest QR menu | `/t/<table code>` | Anyone at the table (no login) |
| Counter (POS) | `/pos` | Owner, manager, counter: takeaway and delivery orders; every table live; bills and payments |
| Floor | `/waiter` | Owner, manager, counter, waiter (also the waiter app): table orders |
| Live tables | `/live` | Owner, manager, counter: every running table and order at a glance (also a Dashboard tab) |
| Kitchen display | `/kds` | Owner, manager, kitchen (only at outlets with the kitchen screen on) |
| Dashboard | `/dashboard` | Owner, manager: live tables, reports, menu, tables & QR, staff |

How an order flows:

1. A waiter taps a table on the **Floor**, picks dishes and sends them, or a guest orders from the table QR. More rounds go on the same order until it's paid. On the **Counter** screen a table is its bill only; table orders are taken on the Floor, which the counter computer has too. There is no approval step: every order goes **straight to the kitchen**, as KOTs, one per station (kitchen, tandoor, bar).
2. The food's status depends on whether the outlet has a kitchen screen (see [Kitchen screen](#kitchen-screen-optional-per-outlet)):
   - **No kitchen screen:** In kitchen → **Served**, tapped by the waiter or the counter.
   - **Kitchen screen on:** In kitchen → Cooking → Ready (cooks tap these) → **Served** (floor staff).
3. The status shows live on the counter, the waiter app, the guest's QR page and the dashboard's **Live tables** tab. Ready food makes the counter beep and the waiter's phone buzz.
4. The waiter taps **Request bill** (or the guest taps Ask for bill on the QR page). The table turns amber on the Counter with "Bill requested" and a beep. The cashier opens it, can add a discount, and prints the bill. It gets a GST invoice number, with tax shown as CGST + SGST.
5. Payment is recorded as UPI, card or cash. Several payments split a bill, and cash shows the change. The table frees up once the bill is fully paid.

Until the kitchen starts on a dish (status "In kitchen"), a waiter can still cancel it, e.g. a guest's QR mistake. After that, voiding needs a manager.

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
- QR codes, the day-end report, and bills at outlets with no bill printer print through the browser. KOTs and bills print directly on thermal printers once they're set up (see [Thermal printing](#thermal-printing)).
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

For demos of the Monthly and Feedback dashboards, `pnpm db:seed:history` adds 13 months of Spice Garden sales: about 17,000 orders, busier at weekends and at dinner, with guest ratings on about 3 in 10 of them. The data is the same on every run. `pnpm db:seed:history --remove` takes them out again; it removes only rows tagged `demo-history`. `pnpm test` clears the Koramangala outlet's orders, so run `--remove` and then the seed again after testing.

## Apps

| App | Who | Sign-in | Folder |
| --- | --- | --- | --- |
| Web (browser) | Owners, managers | Email on `/r/<restaurant-id>`. **No PIN sign-in in a browser.** | `apps/web` |
| Desktop (Windows/Mac, Electron) | Day-to-day running of the outlet: the counter PIN opens **Counter, Floor and Live tables**; the kitchen PIN opens the Kitchen screen. The owner's other work (menu, staff, reports, settings) stays on the web | **The outlet's counter PIN or kitchen PIN only**, set by the owner under Outlets; no email sign-in | `apps/desktop` |
| Mobile (Android/iOS, Expo) | Waiters | PIN only. The phone is linked to a restaurant and outlet once. | `apps/mobile` |

The API enforces which app each PIN role can use: `/auth/pin-login` takes `device: "mobile" | "desktop"`. Waiter PINs work only on mobile. The desktop app accepts only an outlet's **counter PIN** (opens the Counter) or **kitchen PIN** (opens the Kitchen screen). Each is an account tied to the outlet, not a person: a cashier-role counter account (`users.counter_outlet_id`, set with `PUT /outlets/:id/counter-pin`) and a kitchen-role account (`users.kitchen_outlet_id`, `PUT /outlets/:id/kitchen-pin`). The two must differ. These accounts are not listed as staff and do not count toward the staff limit. A PIN used in the wrong app is rejected like a wrong PIN.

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

## Time-based menus and channel prices

- **Serving hours per category** (Dashboard → Menu → **Hours**): all day, or from–to on chosen weekdays, in each outlet's own time zone. Windows can run past midnight (22:00–02:00).
  - Outside the hours, the category is hidden from the guest QR menu and greyed out ("Not served now · 07:00–11:00") on the counter and in the waiter app.
  - The API refuses those dishes in orders.
  - Code: `menu_category_open()` in migration `011`.
- **Channel prices** (dish editor): an optional takeaway and/or delivery price for a dish, or for each size. Dine-in always uses the normal price.
  - The server prices every line for its order's type. Items added to a takeaway order later are also priced as takeaway.
  - Order of precedence: channel price, then the outlet's price override, then the normal price.
- Demo: Spice Garden's **Breakfast** (07:00–11:00) has Masala Dosa at ₹120, ₹130 for takeaway and ₹140 for delivery.

## Dish photos and allergens

- **Photos** (dish editor):
  - The browser shrinks a photo to about 900 px JPEG before upload.
  - The API checks the real file type (PNG/JPEG/WebP only, no SVG) and stores it up to 600 KB.
  - Photos are served at `/public/menu-photos/<dish>?v=<version>`. The version changes on every upload, so the URL can be cached forever.
  - Shown on the guest QR menu, the counter's picker, the waiter app and the menu editor.
- **Allergens:** tree nuts, peanuts, dairy, gluten, egg, soy, shellfish, sesame, mustard.
- **Diet tags:** Jain, vegan, chef's special, new.
- **Spice level:** 0–3.
- **Guest QR menu:** Jain and Vegan filters, plus "Allergies?", which hides dishes that contain the chosen allergens. Guests are reminded to tell their waiter about serious allergies.
- **Staff apps:** show "Contains …" under each dish.
- Code: migration `012`, `apps/api/src/lib/images.ts` (shared with logo uploads). Test: `apps/api/test/photos.test.ts`.

## Upsell suggestions ("goes well with")

- **Owner / manager (Menu tab):**
  - Each dish has "Goes well with", up to 6 dishes, in order.
  - Each category has "Suggestions", which apply to every dish in it (e.g. a drink with every main course).
- **What is shown:** the dish's own list first, then its category's. Up to 4, never the dish itself. Sold-out, hidden and not-served-now dishes and anything already on the order are skipped.
- **Where:**
  - Guest QR menu: a "Goes well with …" strip after adding a dish, and "Add something to go with it?" in the cart.
  - Counter: "Suggest to the guest" chips under the new items.
  - Waiter app: "Suggest to the table" chips under the new items.
  - Dishes with sizes or add-ons open the options sheet first.
- **Tracking:** a line added from a suggestion is saved with `upsell_of` (the dish that suggested it). Reports has an **Upsells** card showing sales, quantity, orders, share of food sales and the top pairs, counting paid orders only.
- **Demo data:**
  - Butter Chicken / Paneer Butter Masala → naans
  - Dal Makhani → Tandoori Roti, Butter Naan
  - Biryanis → Masala Chaas, Gulab Jamun
  - Main Course → Masala Chaas, Fresh Lime Soda
- Code: migration `013`, `PUT /menu/items/:id/suggestions`, `PUT /menu/categories/:id/suggestions`. Test: `apps/api/test/upsell.test.ts`.

## Combos and set meals

- **What a combo is:** a dish with one price that covers choice groups, e.g. Veg Thali ₹299 = Curry (pick 1) + Breads (pick 2) + Gulab Jamun.
  - Each group has a name, "pick at least / at most", and its dishes.
  - A dish can carry an extra charge (+₹40 for Paneer Butter Masala).
  - A group with one dish and "pick 1" is a fixed part: always included, nothing to choose.
- **Setting one up (Menu tab → dish editor → "Combo / set meal"):** add groups and search dishes into them. Clearing all groups makes it a normal dish again.
- **Rules (checked by the API):**
  - A combo has no sizes.
  - No combos inside combos.
  - Dishes with sizes can't go in a combo, so the kitchen always knows what to make.
  - A dish inside a combo can't get sizes.
- **Ordering (guest QR, counter, waiter app):** tapping a combo opens its choices. Sold-out dishes are greyed out, and Add stays off until every group is filled.
- **Pricing:** done on the server: combo price (dine-in, takeaway or delivery) + extra charges. GST uses the combo's own rate.
  - The line is non-veg if any dish picked in it is non-veg.
- **Stock:** a combo shows as sold out when a group can't be filled from what's in stock. A dish inside a combo is offered even outside its own category's serving hours.
- **Kitchen and bills:** the picks are saved on the order line (`order_items.combo`) and shown on the ticket, the bill and the guest's order. The whole combo goes to the combo's own kitchen station.
- **Demo data:** a "Combos" category with Veg Thali (₹299) and Biryani Meal (₹329: biryani + Masala Chaas or Cold Coffee +₹30).
- Code: migration `014`, `PUT /menu/items/:id/combo`. Test: `apps/api/test/combos.test.ts`.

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
   - Sign-in needs the device token and the counter or kitchen PIN of that same outlet. Another outlet's PINs, staff PINs and email sign-in are all refused.
5. The **Computers** list (Apps tab) shows each computer's status and when it was last used. **Remove** signs it out at once and turns it back into a setup screen.

To try auto-setup without installing: `RESTRO_SETUP_CODE=<code> pnpm --filter @ros/desktop dev`.

## Kitchen screen (optional per outlet)

Many restaurants have no screen in the kitchen, so it's a switch per outlet:

- **Dashboard → Outlets → Kitchen screen.** The owner turns it on per outlet, then sets that outlet's **kitchen PIN**. The switch appears only when the plan includes **Kitchen display**. That feature is off in the standard plans (migration 008); turn it on per plan or per restaurant in the Super Admin console.
- **Kitchen screen on:** a kitchen computer runs the same desktop installer. Typing the kitchen PIN opens the Kitchen screen; the counter PIN on the same kind of computer opens the Counter. Cooks tap Cooking and Ready, or **Bump** a whole ticket. Floor staff can mark a dish **Served** only once it is Ready (**Serve all ready** does the whole table).
- **Off:** orders still go to the kitchen as KOTs. Waiters and the counter mark dishes **Served**, one at a time or with **All served**. The kitchen PIN stops working, and the API refuses the Cooking and Ready steps.

Demo data: Spice Garden Indiranagar has the kitchen screen on with kitchen PIN **7777**; Koramangala has it off.

## Day close

Each outlet works in **business days**. A day opens with the first order or the first shift, and stays open past midnight until someone closes it. Orders, invoices and reports are counted on the business day, not on the calendar date.

- **Shifts** (counter → **Day close**): the cashier starts a shift with the cash already in the drawer. The first shift sets the day's opening float. Only one shift runs at a time.
- **Handover:** the outgoing cashier counts the drawer. The shift ends with expected vs counted cash, and the next cashier's shift starts with the counted cash as its float.
- **Cash in / cash out:** petty cash, bank drops and change top-ups, each with a reason. They need a running shift.
- **Closing the day:** count the cash (UPI and card optional, checked against terminal slips). It's compared with the system's totals per payment method: cash, UPI, card, online.
  - Bills still running, and online payments still in progress, block the close and are listed.
  - Expected cash = opening float + cash payments + cash in − cash out. Change given back is not counted.
  - A close waits for orders still being created, so no order lands on a day that has just closed.
- **A closed day is locked:** no new orders, items, bills, discounts, payments, cancels or QR orders on it. A Razorpay payment confirmed after the close is still recorded, and flagged on the report.
- **Reopening:** owner only (`day.reopen`), only the latest closed day, with a reason that goes to the activity log.
- **Day-end report** (Dashboard → **Day close**): sales, GST (CGST + SGST), discounts, tips, payment methods (system vs counted), cash reconciliation, shifts, cash entries, channels and voids. Printable.

Safeguards:

- **Blind count:** people without `reports.view` (counter cashiers) are never sent what the drawer should hold, or any open-day sales figure it could be worked out from. Owners and managers see everything. Closed days show everything.
- **Allowed cash difference** per outlet (owner only, default ₹50, Dashboard → Day close). A handover or close further off than this needs a note. The refusal never reveals the amount. Each refused count is logged (`day.count_refused`) and counted on the day-end report, so repeated guessing shows up. The limit in force at close is kept on the day.
- **Forgotten days:** a day still open from an earlier date shows a warning on the counter and in the Day close panel, because new bills keep landing on its old date.

Permissions: `cash.manage` (shifts, cash entries, handover), `day.close`, `day.reopen`. The **Day close** plan feature (on in every plan) removes all three when switched off.

Code: migrations `016`, `017`, `apps/api/src/lib/dayclose.ts`, `apps/api/src/routes/dayclose.ts`. Test: `apps/api/test/dayclose.test.ts`.

## Monthly analytics

Dashboard → **Monthly** (owner or manager, `reports.view`, plan feature **Reports**). Pick a month, and optionally one outlet. Every figure is compared with the **month before** and the **same month last year**.

- **The month that's still running is month to date.** On 5 December, 1–5 December is compared with 1–5 November and 1–5 December last year, never with whole months.
- **Headline:** net sales, paid orders, average bill and sales per dine-in guest, each with its change on last month and last year. A change is shown with an arrow and a sign as well as a colour.
- **Charts:**
  - net sales for the last 12 months;
  - net sales by day, this month against last month;
  - when orders come in (weekday × hour);
  - average sales by weekday.

  Every chart has hover details and a **Show as table** view.
- **Outlets compared:** share of sales, changes on last month and last year, orders, average bill, **table turns per day** (dine-in bills ÷ (tables × trading days)) and **average dine-in time** (seated to paid; bills settled within 5 minutes are left out).
- **Channels** (dine-in, takeaway, delivery), **payment methods**, and **where orders came from** (counter, waiter app, guest QR).
- **Best dishes**, by sales. **Slowest dishes**: dishes on the menu for at least 7 days that earned least, including ones nobody ordered, never one of the best sellers.
- **Definitions:** sales are paid orders on their business day (the Day close day), including GST. Hours and weekdays are in each outlet's own time zone.
- **PDF export:** **Download PDF** creates an A4 report with the same figures. Amounts print as `Rs.`, because the PDF's built-in fonts have no `₹`.
- **Monthly email** (owner, `settings.manage`):
  - **Setup:** turn it on and list up to 10 addresses. Last month's report is emailed from **08:00 on the 1st**, in the restaurant's time zone: the headline figures in the message, and the PDF attached.
  - **Reliability:** each month is sent once, even with two API servers running. A failed send is tried again an hour later, 3 tries in all.
  - **Sending by hand:** **Email the … report now** sends any month. Every send is listed with its result.
  - **Server setup:** email needs `SMTP_URL` and `MAIL_FROM` set on the server (see `apps/api/.env.example`). Any SMTP provider works. Without them, the settings are saved and the dashboard says email isn't set up yet.
  - **WhatsApp:** delivery needs a WhatsApp Business provider and is not built yet.

Code: migration `019`, `apps/api/src/lib/analytics.ts`, `reportPdf.ts`, `monthlyReports.ts`, `mailer.ts`, `apps/api/src/routes/analytics.ts`, `apps/web/src/components/dashboard/MonthlyTab.tsx`, `apps/web/src/components/charts.tsx`. Test: `apps/api/test/analytics.test.ts` (figures checked against hand-computed numbers).

## Offline mode (desktop counter)

When the internet drops, the desktop app switches to a built-in **offline counter**, with a red **OFFLINE** banner. The counter keeps taking orders, printing and taking payments; everything uploads when the connection is back.

- **What works offline:** takeaway, delivery and table orders, with sizes, add-ons and notes. **Send to kitchen** prints a KOT per station; **Print bill** prints the GST bill; payments are cash (with change), card or UPI. Orders can be cancelled before payment, and a bill or receipt can be printed again. Combos, discounts and voiding dishes already sent to the kitchen need the internet.
- **How it stays ready:** while online, the app keeps a copy of the outlet's menu (this outlet's prices, stock and serving hours), tables, its own printers and the open business day. The copy is refreshed on start and every 5 minutes, and saved encrypted with the OS keychain. Offline orders are saved the same way, written atomically.
- **When it switches:** two missed checks in a row (5 seconds apart), or the page failing to load. A computer that has never been online shows "can't connect" instead.
- **Numbers that never clash:** each computer has its own offline series at its outlet (D1, D2…). Orders are `#D1-12` and KOTs `D1-K7`, and invoices are numbered per business day in that series, e.g. `BLR-IND/261205/D1-0003`. They're unique against the server and against other computers, and each series runs in order. A computer that's set up again gets a new series starting at 0001. A reinstalled computer carries on past the highest numbers the server has seen from it.
- **When the connection returns:**
  - Paid and cancelled orders upload by themselves.
  - Running orders upload when the cashier taps **Return to Restro OS**, so an order being typed is never locked. They then carry on in the normal counter.
  - The upload keeps the printed bill as the guest paid it: invoice number, totals and payments; change isn't counted as money in. Nothing prints again.
  - The same order sent twice is recognised by its own id and not created twice. A reused number for a different order is refused and stays on the computer with the reason.
  - **Noted on the order** (shown in the counter's order panel): a price that differs from the menu now, totals that don't add up, a closed business day. If the table had another running order meanwhile, the offline order is saved without the table, named after it ("Table T1 (offline)"), for the counter to move or settle.
- **While a counter is offline** (the outlet's computers were working in the last 12 hours and none has answered for 90 seconds), the guest QR page pauses ordering and online payment, with a banner, because nobody would see or print those orders. Waiters keep taking orders on the phone app.
- **Day close** won't close while a computer has offline orders not uploaded: their money isn't in the totals. The Day close panel names the computer.
- **Same results online and offline:** the desktop runs its own copy of the pricing, the serving-hours check and the KOT/bill layouts (`apps/desktop/offline/`). The API tests check them against the server's: totals on 2,000 random orders, serving hours against the database's own check, and tickets byte for byte.
- **For tests:** `RESTRO_USER_DATA=<folder>` gives an app instance its own data folder.

Code: migration `022`, `apps/api/src/lib/offline.ts`, `apps/api/src/routes/offline.ts`, `apps/desktop/offline/*.cjs`, `apps/desktop/offline-counter.html/.js`; `computeTotals` in `packages/shared` is the single totals definition. Test: `apps/api/test/offline.test.ts`.

## Staff management

Rosters, attendance, leave, tip pooling, staff performance and payroll. The plan feature is **Staff management** (on in every plan).

- **Staff clock** (counter → **Staff clock**, `staff.clock`):
  - **Who:** staff type their own PIN. It identifies them, and they must work at this outlet. The outlet's counter and kitchen PINs are not people and don't work.
  - **What they can do:** clock in or out, see their shifts for the next 7 days, ask for leave (casual, sick, earned or unpaid; whole days or a half day), and cancel a request still waiting.
  - **Privacy:** nothing stays signed in. The screen clears 5 seconds after clocking in or out, and after 30 seconds without a tap.
  - **Mistyped PINs:** 8 wrong PINs lock the clock on that counter for 15 minutes. A wrong PIN never signs the counter itself out.
- **Dashboard → Team** (owner or manager, `staff.manage`):
  - **Roster:** a week as a staff × days grid. Shifts can run past midnight; overlapping shifts and shifts on approved leave are refused. **Copy last week** skips anything that would clash and lists it. Leave shows in the grid.
  - **Attendance:**
    - hours per person, split into regular and overtime;
    - starts more than 10 minutes after the rostered start;
    - clock-ins with no clock-out after 16 hours;
    - rostered shifts nobody clocked in for.

    Managers add missed time or correct an entry, always with a note. The old and new times go to the activity log. Entries can't overlap, can't be in the future, and can't be longer than 24 hours.
  - **Leave:** requests waiting for a decision come first, with a count on the tab. Managers approve, or turn down with a reason; nobody decides their own leave. A manager can also enter leave for someone, approved straight away. Requests show whether they have rostered shifts on those days.
  - **Tips:** an outlet's tips for a period, shared by hours clocked × a weight per role (default waiter 1, cashier 0.5, kitchen 0.5, manager 0). Shares are rounded to the paisa and always add up to the total exactly. **Share and lock** finalises a period, which then feeds payroll. Locked periods can't overlap; **Undo** reopens one, and the undo is logged.
  - **Performance**, per person:
    - paid orders they took or entered, sales, average bill, hours, and sales per hour;
    - dishes they voided after the kitchen had them;
    - discounts they gave: paid orders whose final discount they set, and the amount;
    - orders they cancelled;
    - the guest service rating on their tables (from Guest feedback).
  - **Payroll:** days worked, regular and overtime hours, hourly rate, regular and overtime pay, tips (locked shares), and paid and unpaid leave days. **Download CSV** exports it for the accountant; cells that look like spreadsheet formulas are exported as text. Pay is worked out only for staff with an hourly rate (set on the Payroll view).
  - **Settings** (owner only): overtime starts after N hours a day (default 9), paid at N× (default 2×, as many states set under the Shops & Establishments Acts); tip weights per role.
- **Definitions:** a shift's hours belong to the day it started, in the outlet's time zone. Overtime is each day's hours past the threshold.
- **Not built yet:** clocking in from the waiter's phone app. Waiters use the counter's Staff clock.

Code: migration `021`, `apps/api/src/lib/staff.ts`, `apps/api/src/routes/staff.ts`, `apps/web/src/components/StaffClock.tsx`, `apps/web/src/components/dashboard/TeamTab.tsx`. Test: `apps/api/test/staff.test.ts`.

## Guest feedback

After paying, guests rate **food**, **service** and, if they ate in, **ambience**, on 1–5 stars. They can also tap 👍 or 👎 on the dishes they had, leave a comment, and add their name or phone number.

- **Where guests are asked:**
  - **The table's QR page,** for 45 minutes after the bill is paid, until someone rates it or the table orders again.
  - **The bill:** a short link and a QR code to `/f/<token>`, on thermal bills (an ESC/POS QR code) and on the on-screen bill and receipt.

  Each order has its own unguessable link. A rating is accepted once per order, only after payment, and for up to 7 days.
- **Low ratings** (any score of 2 stars or less) open an alert:
  - a red count on the dashboard's **Feedback** tab, which updates live;
  - an email to the owner and that outlet's managers, if email is set up;
  - the manager resolves it with a note ("called the guest, refunded the dal"), which is kept.
- **Google reviews:** each outlet can save its Google review link (Dashboard → Feedback → settings).
  - **Happy guests** (every score 4 or more, average 4.5 or more) are asked prominently to review on Google.
  - **Every other guest** can still reach the link. Google's rules forbid offering reviews only to happy customers ("review gating"), so the link is never hidden from unhappy guests.
  - Taps on the link are counted.
- **Dashboard → Feedback** (owner or manager, `feedback.manage`):
  - open alerts;
  - overall rating, response rate, share of happy guests, low ratings, and taps through to Google;
  - average food, service and ambience scores, and their weekly trend;
  - **by waiter** (service score, low ratings);
  - **by dish** (👍 and 👎, and the food score of the visits that included it);
  - the latest comments.
- **Switches:** feedback can be turned off per outlet. The plan feature **Guest feedback** (on in every plan) turns it off for the whole restaurant.

Code: migration `020`, `apps/api/src/lib/feedback.ts`, `apps/api/src/routes/feedback.ts`, `apps/web/src/app/f/[token]/page.tsx`, `apps/web/src/components/dashboard/FeedbackTab.tsx`. Test: `apps/api/test/feedback.test.ts`.

## Thermal printing

KOTs and bills print directly on ESC/POS thermal printers (58 mm or 80 mm) through the **desktop app** at the outlet.

- **Setup** (Dashboard → **Printers**, owner or manager, `printers.manage`). For each printer, choose:
  - **How it's connected:**
    - **Network** (LAN or Wi-Fi): its IP address and port (usually 9100). Any Restro OS computer at the outlet prints to it, unless it's tied to one computer.
    - **USB or Bluetooth:** a printer installed on one computer, with its driver. That computer reports its installed printers, so the dashboard offers them in a list. The list refreshes every 2 minutes.
  - **What it prints:** KOTs for one or more kitchen stations (kitchen, tandoor, bar…), and/or bills.
  - Paper width, copies (1–3), and on/off.
- **Test print:** from the dashboard, or by the counter (`billing.collect`).
- **What prints, and when:**
  - **KOT:** when an order or more items go to the kitchen, from any source (counter, waiter app, guest QR). Each station's KOT goes to that station's printers. A station with no printer prints nothing; the kitchen screen still shows it.
  - **VOID slip:** when a dish the kitchen already has is voided, or the order is cancelled. It goes to that station's printers.
  - **Bill:** when the counter bills an order. A bill printed again after a reopen is marked **DUPLICATE**.
  - **Reprints:** **KOT n · Reprint** on any dish in the order panel (marked **REPRINT**), and **Print on bill printer** on the bill or receipt (marked **DUPLICATE**). The browser's print is still offered.
- **How it works:** every print is a job in the database (`print_jobs`). The API builds the ESC/POS bytes when the job is created, so a ticket prints as it was at that moment. The desktop app's print agent (`apps/desktop/printing.cjs`):
  - asks for its jobs every 2 seconds, signed in with the computer's device token, so it prints even when nobody is signed in;
  - sends network jobs over raw TCP;
  - sends USB/Bluetooth jobs through the OS spooler: Windows via `winspool` (a PowerShell script, no native modules), macOS/Linux via `lp -o raw`.
- **Reliability:**
  - Two computers never print the same job (`for update skip locked`).
  - A job whose computer stops answering for a minute is handed out again, up to 3 tries.
  - A failed send is retried once after 2 seconds, then reported.
  - Jobs waiting more than 30 minutes are not printed late; they're marked failed, for staff to reprint.
- **At the counter:** prints that failed, or that no computer has picked up after 20 seconds, show in a red box with the reason, **Retry** and **Dismiss**. The Printers tab shows recent prints and whether each computer's agent is running.
- **Text:** thermal printers only print their built-in characters, so tickets are plain ASCII: `₹` prints as `Rs.`, accents are dropped, and other scripts (e.g. Hindi dish names) print as `?`.
- **Not checked by the API:** with a USB/Bluetooth printer, Windows accepts the job into its print queue even if the printer is off. The ticket prints when the printer comes back, and errors show in the Windows queue, not in Restro OS. Network printers report errors straight away.

Code: migration `018`, `apps/api/src/lib/escpos.ts`, `apps/api/src/lib/printing.ts`, `apps/api/src/routes/printing.ts`, `apps/desktop/printing.cjs`. Test: `apps/api/test/printing.test.ts` (includes the desktop agent printing to a fake network printer).

## Waiter-only ordering

The **Guests order from QR** switch (per plan, or per restaurant in the Super Admin console) controls whether guests can order from the table QR. Turned off:
- The QR page becomes a view-only menu, with a "Your waiter will take your order" banner and Call waiter, Water and Ask for bill buttons.
- `POST /public/t/:token/orders` is refused, so only waiters and the counter take orders.

The **QR table menu** switch, by contrast, hides the QR page entirely.

## Sign-in pages

| Who | Where |
| --- | --- |
| Restaurant owners and managers | `/r/<Restaurant ID>`, e.g. `/r/SG883456`. In a browser it shows email sign-in only; inside the desktop app it asks only for the outlet's counter or kitchen PIN. `/login` asks for the Restaurant ID and forwards there; a device remembers its restaurant. |
| Waiters | The phone app: Waiter ID + PIN. |
| Platform Super Admin | `/<ADMIN_PATH>`, a secret segment set in `apps/web/.env.local` (server-only). Nothing in the app links to it. `/admin` and the internal `/sa` route return 404. If `ADMIN_PATH` is unset, the console can't be reached at all. |

The API enforces the same split. `/auth/login` signs in only users of the named restaurant. `/auth/platform/login` signs in only the Super Admin. A mismatch looks exactly like a wrong password. The hidden URL hides the console; the password is still what protects it.

```powershell
pnpm test
```

The tests check tenant isolation in the database and through the API: cross-tenant reads and writes, Super Admin-only routes, manager limits, PIN sessions locked to one outlet, and suspension blocking sign-in. They also check the order flow: server-side pricing, GST and service charge, KOT routing by station, guest QR orders going straight to the kitchen, the kitchen screen and kitchen PIN, split payments, and void permissions.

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
| GET | `/day/current`, `/day`, `/day/:id/report` | `cash.manage` / `day.close` / `reports.view` |
| POST | `/day/shifts`, `/day/cash-entries`, `/day/handover` | `cash.manage` |
| POST | `/day/close` | `day.close` |
| POST | `/day/:id/reopen` | `day.reopen` (owner) |
| GET, PUT | `/day/settings` | Read: day-close users; change: owner (`settings.manage`) |
| GET, POST, PUT, DELETE | `/printers`, `/printers/:id` | `printers.manage` (owner, manager) |
| POST | `/printers/:id/test` | `printers.manage` or `billing.collect` |
| GET | `/print/status` (counter alerts), `/print/jobs` (log) | Staff / `printers.manage` |
| POST | `/print/kots/:id`, `/print/orders/:id/bill` (reprints), `/print/jobs/:id/retry` or `/dismiss` | Staff |
| POST | `/print/agent/hello`, `/print/agent/claim`, `/print/agent/jobs/:id/result` | Desktop print agent (`x-device-token`) |
| GET | `/analytics/monthly?month=YYYY-MM[&outletId=]`, `/analytics/monthly.pdf` | `reports.view` |
| GET, PUT | `/analytics/report-settings` | Owner (`settings.manage`) |
| POST | `/analytics/report-settings/send` | Owner (`settings.manage`) |
| GET, POST | `/public/feedback/:token`, `/public/feedback/:token/google` | Guests (the link on their bill) |
| GET | `/feedback/summary`, `/feedback/list`, `/feedback/alerts/count`, `/feedback/settings` | `feedback.manage` (owner, manager) |
| POST, PUT | `/feedback/:id/resolve`, `/feedback/settings` | `feedback.manage` |
| POST | `/staff/clock/identify`, `/staff/clock`, `/staff/clock/leave`, `/staff/clock/leave/:id/cancel` | `staff.clock` (the counter), with the person's PIN |
| GET, PUT, POST, PATCH, DELETE | `/staff/people`, `/staff/roster…`, `/staff/attendance…`, `/staff/leave…`, `/staff/tips…`, `/staff/performance`, `/staff/payroll` | `staff.manage` (owner, manager) |
| GET, PUT | `/staff/settings` | Read: `staff.manage`; change: owner |
| GET, POST | `/offline/snapshot`, `/offline/sync`, `/offline/status` | Desktop computer (`x-device-token`) |
