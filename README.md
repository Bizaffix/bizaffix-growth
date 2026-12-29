# Bizaffix AI Growth Platform

AI-powered lead generation, website intelligence and sales pipeline for Bizaffix.
This repository holds **Release 1 (Foundation)** and **Release 2 (Outreach)**. HR and internal task management stay in Bizaffix's existing tools.

![Website audit report](docs/screenshots/audit-report.png)

## What works today

| Area | Features |
| --- | --- |
| **Auth & roles** | Register/login (JWT), organizations, roles `ADMIN` / `SALES` / `VIEWER`. Every table is scoped by `organizationId`, so the app is ready to become multi-tenant SaaS. |
| **Website Audit Agent** | Enter a URL → background job crawls the site and checks **SEO, security headers, HTTPS, mobile, accessibility, technical (robots/sitemap/broken links/TTFB), content & conversion, images**, plus **Core Web Vitals via Google PageSpeed**. Produces an overall score, category scores, prioritized findings with fixes, recommended Bizaffix services, an AI executive summary and an outreach opener. Print-ready report (Save as PDF). |
| **CRM & pipeline** | Companies, contacts, leads with stages `Discovered → Qualified → Outreach → Interested → Meeting Booked → Proposal → Negotiation → Won/Lost`, priority, deal value, score, notes timeline, table + board views. Duplicate protection by website domain. One click turns an audit into a lead. |
| **Lead Generation (Google Maps Agent)** | Search businesses by type and location (Places API), see opportunity signals (no website, low rating, established), import selected businesses into the CRM. Results are kept for 30 days to match Google's caching rules. **Free alternative: OpenStreetMap** (no key): Nominatim finds the city, then the Overpass API returns matching businesses (plain words like "dentist" or "real estate" map to OSM tags). If the public Overpass servers are busy it falls back to Nominatim (max 40 results). No ratings on OSM. Data © OpenStreetMap contributors (ODbL). Optional `OSM_OVERPASS_URL` (comma-separated) and `OSM_NOMINATIM_URL` override the servers. |
| **Meta Lead Ads (Facebook + Instagram lead forms)** | People who submit a lead form on your Facebook or Instagram ads land in the CRM automatically through Meta's official webhook (`leadgen`): company, contact name, email and phone, source `facebook_lead_ad` or `instagram_lead_ad`, other answers in the lead notes. Research and qualification are queued as for a Lead Generation import. Deliveries are signature-checked and idempotent on Meta's `leadgen_id`; a repeat submission by the same person joins their open lead. Optional `META_SEQUENCE_ID` adds new leads to an outreach sequence (first email still waits for approval). Setup card on the Lead Generation page. No profile scraping: only people who filled in your form. |
| **US Healthcare Providers (NPI Registry)** | Newly registered US physicians, specialists and medical organizations, in every state, from the free CMS NPI Registry (NPPES). Each week the API imports the CMS weekly file automatically (new NPIs from the last 6 months, plus changes and deactivations). Filter by registration date, provider category, specialty (NUCC taxonomy), individual or organization, state, city and name. See practice locations on an OpenStreetMap map (addresses placed with the free US Census Bureau geocoder), export to CSV (Excel-safe), and add providers to the CRM as leads with their NPI, specialty and contact; the AI agents then score them. For older providers, search the live NPI Registry API (up to 1,200 results per search). No keys needed. |
| **Company Research Agent** | Reads the homepage and up to 3 About/Services/Contact pages. Pulls out a summary, services, size, public business emails, social links, website technology, likely needs for Bizaffix services and talking points. The AI profile needs Claude; without it a basic profile is built from rules. |
| **Lead Qualification Agent** | Scores every lead 0–100 (High/Medium/Low) from target industry, target market, website audit score, how reachable they are, Google reviews and research findings. Every point comes with a reason. A new lead scoring 60 or more moves to *Qualified* automatically. |
| **Visitor Analytics** | Connect a Google account (OAuth) and pick a GA4 property and/or Search Console site. Shows visitors, sessions, engagement, real-time users, daily trend, traffic sources, countries/cities, devices, browsers, landing/top pages, new vs returning, and search queries (clicks, impressions, CTR, position). |
| **Team** | Admins add members with a role and temporary password, change roles, and remove members. The last admin can't be removed. |
| **Overview dashboard** | Lead, qualification, meeting, win and revenue totals; audit stats; recent activity. |
| **Agent audit log** | Every agent run is stored (`AgentRun`) with input, output, error and timing, as the base for human-approval workflows. |
| **Autopilot** | Daily rules ("dental clinic" in "Dubai", up to N new businesses/day, min score, sequence, run hour in `OUTREACH_TIMEZONE`). Each run searches (OpenStreetMap or Google), imports new businesses (website first), and the usual agents research, audit and score them. About 10 minutes later, leads scoring at or above the minimum that have an email are added to the rule's sequence. First emails still wait for approval. Failed searches retry in an hour. Funnel per rule: found → qualified → in outreach → replied → interested. |
| **Reply drafts + booking** | When a reply is classified *Interested* or *Question*, the **Reply Writer Agent** drafts the answer (answers the question honestly, no invented prices) with the lead's personal **booking link**, and it waits in Approvals next to their message. **Send reply** goes out right away in the same thread (no unsubscribe footer: it's a 1:1 reply). Any reply can be drafted by hand ("Draft reply with booking link"). The **built-in booking page** (`/book/<signed token>`, no login) shows free slots (`BOOKING_*` settings, `OUTREACH_TIMEZONE`, shown in the visitor's own timezone). Booking saves a Meeting, moves the lead to *Meeting booked*, emails a calendar invite (.ics) to the lead and to our mailbox, and notifies the team. No double-booking; rebooking replaces the earlier meeting; cancelling sends a cancellation invite. Meetings tab in Outreach. |
| **Integrations (n8n, Zapier, Make)** | **Settings → Integrations.** *Outgoing webhooks*: signed JSON (`x-bizaffix-signature: sha256=HMAC(secret, "<timestamp>.<body>")`) for `lead.created`, `lead.stage_changed`, `reply.received`, `reply.interested`, `email.sent`, `meeting.booked`, `meeting.cancelled`, `website.down`, `website.up`, `website.ssl_expiring`, `website.audit_completed`, `autopilot.run_completed` (or all). Queued with 6 retries over about 15 minutes, a delivery log per endpoint, Send test, and auto-pause after 20 failed deliveries in a row. *API keys* (stored hashed, shown once) for `GET /api/v1/me`, `POST /api/v1/leads` (creates a lead; research, audit and scoring run as usual; 409 with `leadId` if the company already has an open lead) and `GET /api/v1/leads?stage=&updatedSince=`. For enquiries people send themselves: `POST /api/v1/inbound/form` (the website's contact forms: `name`, `email`, optional `phone`, `company`, `message`, `page`, `service`) and `POST /api/v1/inbound/compass?key=biz_...` (set it as the Compass service's `LEAD_WEBHOOK_URL`). Both work out the company from the email address, and add someone who writes again to their open lead with a note instead of answering 409. Set `WEBHOOKS_ALLOW_PRIVATE=true` only when n8n is on the same private network. |
| **Uptime monitoring + Slack + WhatsApp** | Each website is probed every 1–60 minutes (default 1): DNS, connection, SSL (validity and expiry date), HTTP status, redirect loops, an optional required text on the page, and response time. After **2 failures in a row** (the second check comes 10 seconds after the first) the site is marked **DOWN**, an incident is opened and an alert goes out with the **exact fault** in plain language (e.g. "HTTP 502 Bad Gateway: the app behind the web server is not responding", "DNS failure", "SSL certificate has expired"). Reminder every hour while down, a **back up** message with the downtime, slow-site and SSL-expiry (14 days) warnings. Alerts go to the bell/push and to **Slack** (Incoming Webhook, set on the My Websites page, stored encrypted), optionally with the daily audit summary, and to **WhatsApp** (up to 5 numbers, set on the same page; needs the `WHATSAPP_*` keys and an approved Utility template, whose text is shown there). The monitor cannot report an outage of the server it runs on. Uptime % (24h / 7d), response-time bars and incident history per site. Checks are kept 30 days. |
| **My Websites (daily site monitor)** | Add websites you look after (yours or clients'). Each is audited right away and then every day at a chosen hour (`OUTREACH_TIMEZONE`). Each check is compared with the previous one: score change, category changes, **new issues**, **fixed issues**, and a prioritized **"what to fix today"** list (new problems first). A "Daily website checks" notification is sent; failed checks notify too. Score trend and links to the full audit report. Daily checks are kept off the Website Audits list. |
| **Notifications** | Bell with unread count (sidebar and mobile bar) plus **browser push** (Web Push, VAPID keys `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`). Events: lead replies (interested ones flagged), new emails waiting for approval (grouped), Autopilot imports, and problems (bounces, failed sends, failed Autopilot searches). Lead events go to the lead owner, others to all Admin and Sales members. Each user turns push on per device and picks which types pop up. iPhone needs the app added to the Home Screen (manifest included). Push needs HTTPS in production (localhost is fine for testing). |
| **Outreach (Release 2)** | Multi-step **sequences** (first message + timed follow-ups) over **email (SMTP)** and **WhatsApp (Meta Cloud API, opted-in contacts only)**. The **Outreach Writer Agent** writes each email from research + audit findings (or you write templates with `{{placeholders}}`). A person **approves every first message**; follow-ups send automatically inside sending hours and a daily limit, threaded as replies. The **IMAP reader** picks up replies and bounces; the **Reply Classifier Agent** sorts them (interested, question, not interested, out of office, unsubscribe, wrong person), **stops the sequence on reply** and moves interested leads to *Interested*. **A/B variants** per step with sent / opened / replied / interested stats. One-click unsubscribe (RFC 8058), suppression list, do-not-contact, postal address footer. Public business emails found by Research become contacts automatically when a lead is enrolled. |

## Architecture

```
apps/
  api/       NestJS 12 · Prisma 7 + PostgreSQL · BullMQ + Redis · Claude API
    src/auth        JWT guard (global), roles guard, register/login
    src/leads       CRM: companies, contacts, leads, activities, pipeline
    src/audit       Website Audit Agent: safe crawler → analyzer → AI summary (queue worker)
    src/llm         Provider-agnostic LLM service (structured JSON output)
    src/agents      AgentRun logging + run log API
    src/dashboard   CEO overview metrics
    src/discovery   Google Maps Agent (Places API New) + import
    src/intel       Company Research + Lead Qualification agents (queue worker)
    src/meta-leads  Meta Lead Ads webhook (Facebook + Instagram lead forms) -> CRM leads
    src/analytics   Google OAuth, GA4 Data/Admin API, Search Console API
    src/team        Members and roles
  web/       Next.js 16 (App Router) · Tailwind CSS 4 · SWR
packages/
  shared/    Constants and types shared by API and web (stages, audit categories, services)
```

It's a modular monolith: each department is a NestJS module, and long-running work runs in BullMQ queues so it can later move to separate worker processes.

### Security notes
- **SSRF protection:** audits fetch user-supplied URLs, so every request (and every redirect hop) is checked. Private and internal IPs, `localhost` and non-standard ports are blocked. Body size and time are capped.
- Passwords are hashed with bcrypt (cost 12). The JWT secret must be at least 32 characters.
- Google refresh tokens are encrypted at rest (AES-256-GCM, `ENCRYPTION_KEY`). The OAuth `state` is a signed token that expires in 10 minutes, which protects the callback.
- Research collects only public **business** contact details published on the company's own website. Contacts have a `doNotContact` flag that the scoring and future outreach respect.
- The AI summary is told to report only findings that the checks actually produced. If no LLM is configured, or a call fails, a deterministic rule-based summary is used.

## Getting started

Requirements: Node 22+, pnpm 10, Docker (or your own PostgreSQL 16+ and Redis 7+).

```bash
pnpm install
docker compose up -d                       # PostgreSQL + Redis
cp .env.example apps/api/.env              # then edit JWT_SECRET, ANTHROPIC_API_KEY, PAGESPEED_API_KEY
echo "NEXT_PUBLIC_API_URL=http://localhost:4000/api" > apps/web/.env.local
pnpm db:migrate                            # creates the database schema
pnpm dev                                   # API on :4000, web on :3000
```

Open http://localhost:3000, create an account (you become the ADMIN of a new organization) and run your first audit.

### Environment variables (`apps/api/.env`)

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `REDIS_URL` | yes | Redis for the job queues |
| `JWT_SECRET` | yes | 32+ random characters (`openssl rand -hex 32`) |
| `WEB_ORIGIN` | yes | Allowed CORS origin(s), comma-separated |
| `LLM_PROVIDER` / `ANTHROPIC_API_KEY` / `LLM_MODEL` | no | AI summaries. Without a key, rule-based summaries are used. |
| `PAGESPEED_API_KEY` | recommended | Google PageSpeed Insights (Core Web Vitals and Lighthouse scores). Without a key Google rate-limits heavily and performance shows "n/a". |
| `ENCRYPTION_KEY` | yes | 64 hex chars (`openssl rand -hex 32`). Encrypts Google tokens. Don't change it after go-live. |
| `GOOGLE_PLACES_API_KEY` | for Lead Generation | Google Places API (New) |
| `GOOGLE_OAUTH_CLIENT_ID` / `_SECRET` / `_REDIRECT_URI` | for Visitor Analytics | OAuth web client; redirect URI = `<api-url>/api/integrations/google/callback` |
| `TARGET_INDUSTRIES` / `TARGET_COUNTRIES` | no | Tune lead scoring (comma-separated, lowercase) |

## Meta Lead Ads (Facebook + Instagram lead forms)

Leads from lead-form ads arrive through Meta's webhook; nothing is scraped. One Facebook Page maps to one organization (`META_PAGE_ID` → `META_ORGANIZATION_ID`). Instagram lead forms belong to the Page the Instagram account is connected to, so they arrive through the same subscription.

1. At developers.facebook.com create a **Business** app (or reuse the WhatsApp one) and add the **Webhooks** product.
2. Give the app the permissions `leads_retrieval`, `pages_manage_metadata` and `pages_show_list` (plus `pages_read_engagement`, which Meta asks for alongside them). For pages you do not administer through the app's own business, these need App Review.
3. Create a **Page access token** for the page with those permissions. Use a System User token from Business Settings so it does not expire. In Business Settings → Integrations → Leads Access, make sure the app/system user is allowed to read the page's leads.
4. Set in the API environment: `META_VERIFY_TOKEN` (any random string), `META_APP_SECRET` (App settings → Basic), `META_PAGE_ACCESS_TOKEN`, `META_PAGE_ID`, `META_ORGANIZATION_ID` (shown in the card on the Lead Generation page) and optionally `META_SEQUENCE_ID`. Restart the API.
5. In the app's Webhooks settings choose the object **Page**, set the callback URL to `<PUBLIC_API_URL>/integrations/meta/webhook` and the verify token to `META_VERIFY_TOKEN`, then subscribe to the **leadgen** field. The URL must be public HTTPS.
6. Subscribe the page to the app: `POST https://graph.facebook.com/v23.0/<PAGE_ID>/subscribed_apps?subscribed_fields=leadgen` with the page access token.
7. Send a test lead with Meta's **Lead Ads Testing Tool** (developers.facebook.com/tools/lead-ads-testing) and check that it appears in Leads.

A delivery that cannot be imported (for example an expired token) is answered with an error so Meta sends it again later; the team gets one "problem" notification. Contacts get a consent note ("Submitted a Facebook lead form on …"). WhatsApp opt-in is **not** assumed from a lead form.
## Deploying (Coolify)

`docker-compose.prod.yml` runs Postgres, Redis, the API (it applies database migrations on start) and the web app.
In Coolify, create a **Docker Compose** resource from this repository, choose `docker-compose.prod.yml`, set the variables listed in that file, and attach domains: e.g. `app.example.com` → `web:3000` and `api.example.com` → `api:4000`.
`PUBLIC_API_URL` must be the public API URL ending in `/api`. It is baked into the web build, so redeploy the web app after changing it.
Also set `PUBLIC_WEB_URL` (booking links), `WEB_ORIGIN` (the web URL, for CORS), the outreach mailbox (`SMTP_*`, `IMAP_*`, `OUTREACH_*`), `VAPID_*` (keep the same keys forever) and the optional `BOOKING_*` / `WHATSAPP_*` / `META_*` values; every variable the API reads is listed in `docker-compose.prod.yml`. Ports are internal only (`expose`): Coolify's proxy serves both apps over HTTPS. Run only one copy of the API per mailbox (stop local `npm run dev`), so replies and sends aren't processed twice.

### Tests

```bash
pnpm --filter @bizaffix/api test     # audit analyzer + SSRF protection unit tests
```

## Roadmap

**Release 1: done.** Polish backlog: server-generated branded PDF, email invites and password reset, httpOnly-cookie sessions, a first-party tracking script for sites without GA4.

**Release 2: done.** AI email outreach (SMTP/IMAP), sequences, approvals, reply classification, WhatsApp for opted-in leads, A/B tests. Settings are listed under "Outreach" in `.env.example`; the in-app **Outreach → Setup** tab shows what is connected. Polish backlog: Gmail OAuth sending, per-user mailboxes and mailbox rotation, click tracking, a reply composer inside the app.
**Release 3:** inbound voice agent, call summaries, meeting booking, workflow automation.
**Release 4:** competitor and market intelligence, AI reporting, attribution.
