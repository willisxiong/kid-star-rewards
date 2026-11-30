# Kid Star Rewards

Closed-beta family star chart. A child checks in for stars and redeems rewards. Redemption freezes the stars until a parent approves (stars stay spent) or rejects (stars return). Kid and parent read the same Cloudflare D1 database.

This repository is only this product. It does not call, import, or deploy anything from other projects.

Routes are `/kid` and `/parent`, plus `/` as a door and `/api/*` + `/auth/verify` for the Hono API. There is no bottom navigation and no public signup.

## Demo family

Created by `migrations/0002_seed_demo.sql`. Caps are enforced in the schema: at most **2 parents** and **1 child** per family. One family code can bind any number of child devices.

| | |
|---|---|
| Family code | `STAR-4821` |
| Parents | `willis.parent1@example.com`, `willis.parent2@example.com` |
| Child | 小星 |
| Timezone | `Asia/Hong_Kong` (changeable on `/parent`) |
| Starting stars | 12 |
| Tasks | 自己刷牙 +2, 自己吃饭 +2, 收拾房间 +3, 完成作业 +5 |
| Rewards | 听一集故事 5, 吃冰淇淋 10, 看一集动画片 15, 买一个玩具 50 |

Both parents can approve or reject redemptions and manage tasks and rewards. New tasks and rewards show up on `/kid` (the page polls every few seconds).

A daily task has a check-in count from 1 to 9 (default 1). Each check-in adds that task's stars until the count is full for the family's timezone calendar day. There is no undo. Lowering the count does not take stars back. A Star Burst is awarded once by a parent; the child can see it and cannot mark it complete. After it is awarded it leaves the child's list. Existing tasks migrate to a daily count of 1, including the demo task 自己吃饭.

A parent can also deduct stars. Deduct items live in their own catalog (`deduction_items`), separate from tasks. Archiving an item sets `active` to 0 and keeps the row. A deduction can use a catalog item or be one-time (`item_id` may be null). The confirm sheet can change the stars for that event (1–999) and add an optional note of up to 80 characters. A one-time deduction can also be saved into the catalog. The balance cannot go below 0: if it is already 0, or the cost is greater than the balance, the deduction is rejected and nothing is written. The same item can be deducted more than once in a day. Either parent may do this after they have a passkey. The child does not see the catalog. `/kid` shows today's deductions and a collapsed earlier list, and a banner under the star total until the child taps Got it. Dismissing that banner is stored in the browser only. A parent can undo a deduction from the same local day, before midnight, from a confirm sheet. Undo adds the stars back, keeps the original row, and writes a reversal row. After the day roll, yesterday's records stay visible and cannot be undone. Deduction rows and the catalog are not cleared at midnight. `star_balance` still returns to 0, and pending redemptions are still declined with no refund.

## Stack

- Astro 5 with `@astrojs/cloudflare` on Cloudflare Workers and [static assets](https://developers.cloudflare.com/workers/static-assets/). The adapter writes the Astro Worker under `dist/_worker.js/`. `npm run build` then wraps that entry so `dist/_worker.js/index.js` forwards `fetch` and also exports `scheduled`. Wrangler uploads `./dist` as assets and binds them as `ASSETS`.
- [Hono](https://hono.dev/) for `/api` and `/auth/verify`, mounted from `src/middleware.ts`
- Cloudflare D1 binding `DB`

The API lives in that Worker. `public/.assetsignore` keeps `_worker.js` and the adapter's `_routes.json` out of the asset upload. Workers does not use `_routes.json`; requests that are not static files run the Worker, including `/api` and `/auth`.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:setup:local
npm run dev
```

Open `http://localhost:4321/kid` and `http://localhost:4321/parent`.

The UI defaults to English. The language control (English / 中文) stores the choice in a first-party cookie named `ks_lang`, with value `en` or `zh-CN`. It is not HttpOnly, it is separate from `ks_parent_session`, `ks_child_session`, and `ks_session`, and it works while logged out. A missing or unknown value stays English. The browser `Accept-Language` header is not used. `html lang` is `en` or `zh-CN`. Login emails contain English first and Chinese below, in one message.

Passkeys on this machine only work at `http://localhost:4321`. Do not open `127.0.0.1`: the WebAuthn RP ID for local development is `localhost`, and a different host will not match the key. `astro dev` is pinned to that host and port.

`npm run db:setup:local` applies `migrations/` to the local D1 database. The second migration inserts the demo family and is safe to leave applied. Reset by deleting `.wrangler/state` and running setup again.

With `MAGIC_LINK_DEV_ECHO=1`, requesting a link for an invited parent returns the URL on the page and prints it in the dev server log. Copy it into the same browser. Uninvited addresses get the same sentence and no link.

```bash
npm test
npm run check
npm run build
```

## Environment

Set these in `.dev.vars` locally. On the Worker, set them as secrets (dashboard, or `npx wrangler secret put <NAME>`). Do not put `SESSION_SECRET` in `wrangler.jsonc`. `wrangler secret put` deploys a new version immediately.

| Name | Required | Purpose |
|---|---|---|
| `SESSION_SECRET` | yes | HMAC material for session and magic-link token hashes. At least 16 characters. |
| `MAGIC_LINK_DEV_ECHO` | no | `1` returns the magic link in the JSON response and logs it. Use only while email is not configured. |
| `RESEND_API_KEY` | no | Sends the magic link with [Resend](https://resend.com/). |
| `EMAIL_FROM` | no | From address. Resend's onboarding sender can only mail the Resend account owner until a domain is verified. |
| `MAILCHANNELS` | no | `1` tries the Mailchannels send API when Resend is unset or fails. |
| `APP_ORIGIN` | no | Public origin used inside the email link. On the trial Worker this is `https://kid-star-rewards.xiongwei-fly.workers.dev`. It must match `WEBAUTHN_ORIGIN`. Requests to `http://localhost` ignore it and use that local origin, so a dev magic link is not sent to the trial host. |
| `WEBAUTHN_RP_ID` | yes in production | Relying party ID. Trial value is the full hostname `kid-star-rewards.xiongwei-fly.workers.dev`. Never `workers.dev`, and not the account host `xiongwei-fly.workers.dev`. Localhost uses `localhost` and ignores this. |
| `WEBAUTHN_ORIGIN` | yes in production | Exact origin for passkey ceremonies, `https://kid-star-rewards.xiongwei-fly.workers.dev` on the trial. The hostname must equal `WEBAUTHN_RP_ID`. The request Host is not used as the production RP ID. |

Mail order: Resend, then Mailchannels, then the Worker log. The log line looks like `[kid-star] magic link for parent@example.com: https://...`. `npx wrangler tail` shows it on the deployed Worker. If `MAILCHANNELS=1` and `EMAIL_FROM` is unset, the sender is `noreply@kid-star-rewards.workers.dev`. Set `EMAIL_FROM` to a verified address before relying on that path.

Sessions are HttpOnly, `SameSite=Lax`, host-only cookies, with `Max-Age` and `Expires` set to the same lifetime. `Secure` is set only on https. Parent sessions use `ks_parent_session` and last 14 days. Child device sessions use `ks_child_session` and last 48 hours (database `expires_at` and the cookie). During the cookie split, an old `ks_session` is still accepted once: the server loads that session, sets the new cookie for `sessions.role`, and clears `ks_session`. The two new cookies can both be present. Binding a child device does not log the parent out.

Binding a device is a document `POST` that answers `303` to `/kid` with `Set-Cookie` on that response. `/kid` reads the child cookie while rendering: a valid child session paints the app, and a missing session paints the family-code form. `/parent` and `/kid` HTML, and API responses, use `Cache-Control: private, no-store`. Kid routes reject parent cookies and parent routes reject child cookies.

## Parent passkeys

Parents sign in with a passkey after the first magic-link login. There is no public signup and no password. Children still use the family code only.

1. First login is still `POST /api/auth/request` and `GET /auth/verify` for an email in `parents`. That issues the 14-day parent session and sends the parent to `/parent`.
2. With zero passkeys, `/parent` shows a blocking enrollment screen. The primary button is “Register a passkey” (「登记 Passkey」 in Chinese). The screen warns that this trial is on `workers.dev`: after a move to a custom domain, existing keys stop working and the parent must use the email link to register again.
3. Parent data writes (`/api/parent/tasks`, rewards, redemptions, family timezone) return `403` with `error: "passkey_required"` until at least one key exists. Registration, logout, passkey management, and `GET /api/parent/state` stay available. Deleting the last key locks the dashboard again. The magic link remains the recovery path.
4. Later visits: if the browser supports WebAuthn, `/parent` shows “Sign in with a passkey” (「使用 Passkey 登录」) first and “Email me a login link” (「发送登录链接」) second. There is no public lookup of whether an email has a key. If WebAuthn is missing, the email link is the primary button.
5. Keys may be cloud-synced (iCloud Keychain, Google Password Manager). `residentKey` is `required`, attestation is `none`, user verification is `preferred`, and `authenticatorAttachment` is not set. A backed-up credential is accepted. A sign count is treated as a possible clone only when the key is not backup-eligible and both the stored and new counters are greater than zero and the new counter did not increase.

Challenges live in D1 (`webauthn_challenges`), expire after 5 minutes, and are single-use. `webauthn_attempts` enforces 20 authenticate calls per IP per 15 minutes and 10 register calls per parent per 15 minutes. The magic-link limit (5 unconsumed links per parent per hour) is unchanged.

`/parent` includes “Keys and sign-in” (「密钥与登录」) to list, rename, add, and delete keys.

Migration `migrations/0003_passkeys.sql` creates `parent_passkeys`, `webauthn_challenges`, and `webauthn_attempts`. Do not apply it to the production or preview D1 database until Willis says so. Do not deploy this change until that migration has been applied.

## Deploy to Cloudflare Workers

Do not deploy the passkey change, and do not run `wrangler d1 migrations apply` against the remote or preview database, until Willis has reviewed the pull request. `wrangler.jsonc` pins `APP_ORIGIN`, `WEBAUTHN_RP_ID`, and `WEBAUTHN_ORIGIN` to `https://kid-star-rewards.xiongwei-fly.workers.dev`. Those values take effect on the next deploy only.

This is a Worker with static assets, not a Pages project. Do not run `wrangler pages deploy`.

The checked-in `database_id` and `preview_database_id` are the placeholder `00000000-0000-0000-0000-000000000000`. They are not a database. Replace both with the id printed by `wrangler d1 create` before the first deploy. This repository does not publish a URL from here. There is still no open registration.

The Worker name in `wrangler.jsonc` is `kid-star-rewards`. The live URL is `https://kid-star-rewards.<account-subdomain>.workers.dev` unless you attach a custom domain. Leave the custom domain off if the release should stay on `workers.dev`. The first `wrangler deploy` can ask you to register that account subdomain.

### Wrangler

1. `npx wrangler login` (account that should own this product).
2. `npx wrangler d1 create kid-star-rewards`
3. Put the printed database id into **both** `database_id` and `preview_database_id` in `wrangler.jsonc`. Using one database for production and preview keeps the single demo family in one place. Create a second database and point `preview_database_id` at it if preview deploys should stay isolated, then migrate and seed that database too.
4. `npx wrangler d1 migrations apply kid-star-rewards --remote` only after Willis accepts this passkey change. That command writes to the live D1 database. Do not run it for this pull request.
5. `npx wrangler secret put SESSION_SECRET`
6. Optional: `npx wrangler secret put RESEND_API_KEY`, and the same command for `EMAIL_FROM` and `APP_ORIGIN`. Set `MAGIC_LINK_DEV_ECHO` to `1` only until email works. Anyone who knows an invited address can request a link, and echo puts that link in the HTTP response.
7. `npm run deploy`

`npm run deploy` runs `astro build`, then `wrangler deploy`. The Worker name comes from `wrangler.jsonc`. Build output is `dist`. `main` is `./dist/_worker.js/index.js`, so the build has to finish before deploy. Compatibility date is `2026-11-05`. That date already enables Node.js compatibility, so `nodejs_compat` is not set.

In the dashboard, secrets are **Workers & Pages** → the Worker → **Settings** → **Variables and Secrets** → **Add** → type **Secret**. Non-secret values can be plain variables the same way. `wrangler.jsonc` is the source of truth for the D1 binding when you deploy with Wrangler. After deploy, the Worker should show D1 binding `DB`.

### Workers Builds (Git)

1. In the Cloudflare dashboard, go to **Workers & Pages** → **Create application**, then choose GitHub or GitLab. Authenticate if asked.
2. Select this repository. Set the Worker name to `kid-star-rewards`. It must match `name` in `wrangler.jsonc` or the build fails. Production branch is `main`.
3. Build command: `npm run build`. Deploy command: `npx wrangler deploy`. Leave the deploy command as that default. Do not set it to `npm run deploy` while the build command is also `npm run build` (that builds twice) and do not use `wrangler pages deploy`.
4. Save and deploy. Pushes to `main` build and deploy. Preview builds for other branches stay off until you enable them under **Settings** → **Builds** → **Branch control**. The preview command for a new Worker is `npx wrangler preview`.

To connect the Git repo after a CLI deploy: open the `kid-star-rewards` Worker → **Settings** → **Builds** → **Connect**.

`/api/health` returns `{ "ok": true, "service": "kid-star-rewards" }`.

## Inviting another family

There is no registration API. Insert a family with SQL (remote: `wrangler d1 execute kid-star-rewards --remote --command "..."`). The parent trigger aborts a third parent. `children.family_id` is unique, so a second child row fails.

```sql
INSERT INTO families (id, name, timezone, family_code, star_balance, created_at)
VALUES ('fam_...', '家庭名', 'Asia/Hong_Kong', 'STAR-XXXX', 0, datetime('now'));
INSERT INTO parents (id, family_id, email, created_at) VALUES
  ('par_a', 'fam_...', 'one@example.com', datetime('now')),
  ('par_b', 'fam_...', 'two@example.com', datetime('now'));
INSERT INTO children (id, family_id, display_name, created_at)
VALUES ('chi_...', 'fam_...', '孩子昵称', datetime('now'));
```

Then add tasks and rewards from `/parent`, or with SQL.

## Behavior notes

- Redeem subtracts stars immediately and creates a pending redemption. A parent approve keeps them spent. A parent reject adds them back and sets `resolution_source` to `parent`. At midnight in the family time zone, the star balance returns to 0, including Star Burst stars already added. Pending redemptions requested before that midnight are declined with `resolution_source` `day_roll`, and those stars are not returned. Check-in rows and finished redemptions stay.
- Check-ins use the family timezone, default `Asia/Hong_Kong`. The daily count resets by counting that calendar day. Rows are not deleted. A Star Burst stays one-time: after the balance resets, an awarded task does not come back and cannot be awarded again.
- The first time `star_reset_local_date` is empty, it is set to today's local date and the balance is left alone. The first real reset is the next local midnight. Changing the time zone only moves later midnights. It does not clear the balance or decline pending redemptions.
- Kid and parent poll `GET /api/kid/state` and `GET /api/parent/state` about every 4 seconds. The minute cron that calls the same reset is already deployed. `migrations/0005_daily_star_reset.sql` is already applied. `migrations/0006_parent_deductions.sql` creates the deduction tables only and must not be applied to the remote or preview D1 database until Willis says so. Preview and production share one database id.
- The empty reward form says `Enter a valid reward name and a star cost.` in English and `请输入有效的奖励名称与所需星数` in Chinese. The task form keeps the task wording in that language.
