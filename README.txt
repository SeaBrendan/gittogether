# GitTogether

A phone-first web app for planning family get-togethers from WhatsApp:

- **RSVPs by household:** one person replies for the whole family (Going / Maybe / No, plus a Child flag).
- **Potluck categories:** each dish shows who it's from, and "Still needed" shows what's missing.
- **Simple RSVP page:** guests see the event, then 👍 / 👎 / ❓ for each person in their household, and **Send RSVP**. **Who’s coming** and **Bring a dish** open more of the page; those buttons stay pinned at the top. Nothing is saved until **Send RSVP**. Each household in Who’s coming has an **RSVP for** button, so anyone can reply for another household.
- **Open editing with no sign-in:** anyone with an event link can update any RSVP. Saves merge, so two people editing at once don't overwrite each other.
- **Tell the group:** after every save, a ready-written WhatsApp update lists what changed and links back to the event.
- **Planners:** you (the owner) and anyone you give a planner to can create events, guest lists and saved (repeatable) events.
- **Who can edit an event:** when setting up an event, choose **Anyone invited** or **Only me**. With **Only me**, guests can still RSVP and add dishes, but only you can change the event. You can also **Allow co-planners** with a PIN: another planner taps **Co-planner** on the event page, enters the PIN, and can then edit the event too. Change this, or remove co-planners, in Edit event (only the planner who made the event sees these settings).
- **Controlled hand-outs:** only you can give someone a planner. Each person gets their own planner link; their first device works straight away, and every other device or browser waits for your approval. You can remove devices or turn a planner off.

```
 phone (web page) ──►  Cloudflare Worker  ──►  Cloudflare D1
   web/                  worker/ (the gatekeeper:     (your data)
                         checks every request)
```

The page never sees the database key. The Worker enforces the rules: owner-only planner links, your approval for each extra device, planners that can be turned off, and merge-only saves. It also serves the page and adds a proper WhatsApp preview (event name, date, place, headcount) to event links.

## Setting it up

Everything runs on **Cloudflare** (free plan): the Worker serves the page and keeps the data in a Cloudflare **D1** database. You need a GitHub account and a Cloudflare account.

1. **GitHub:** this repository holds everything: `web/` (the page) and `worker/` (the gatekeeper). No keys are in the code.
2. **Cloudflare D1:** in the Cloudflare dashboard, go to **Storage & Databases → D1 SQL Database → Create**. Name it `gittogether` and create it. Copy its **Database ID** into `worker/wrangler.toml` (replace `PASTE-YOUR-D1-DATABASE-ID-HERE`). The table is created automatically on first use.
3. **Cloudflare Worker:** go to **Workers & Pages → Create → Import a repository**. Connect GitHub and pick the repository. Set the **root directory** to `worker` and the **deploy command** to `npx wrangler deploy`.
4. **Owner code:** open the Worker's **Settings → Variables and Secrets**. Add a **Secret** named `OWNER_SETUP_CODE` whose value is a long random phrase only you know.
5. **Become the owner:** on your phone, open `https://<your worker address>/?start=<your OWNER_SETUP_CODE>`. Enter your name, then bookmark the page or add it to your Home Screen. This is **your link**: open it on any of your devices (iPad, computer, Home Screen app) and it works straight away. Don't give it out. If it ever leaks, change `OWNER_SETUP_CODE` under the Worker's **Settings → Variables and Secrets** and remove any devices you don't recognise in **Share the planner → Your devices**. In a Home Screen app, tap **Have a planner link? Paste it here** and paste your link.

Prefer the command line? From `worker/`, run `npx wrangler login`, `npx wrangler d1 create gittogether` (paste the ID it prints into `wrangler.toml`), `npx wrangler secret put OWNER_SETUP_CODE` and `npx wrangler deploy`.

Upstash still works instead of D1: remove the `[[d1_databases]]` block from `wrangler.toml` and add `UPSTASH_URL` and `UPSTASH_TOKEN` secrets.

## How it behaves

- **Event links** (`…/?e=AbC123…`) are random and unguessable. Anyone with the link can view the event and update RSVPs and dishes. Event details can be changed by anyone too, unless the event is set to **Only me**. There's no sign-in, and names are whatever people tap or type.
- **Planners** can create events, guest lists and saved events. Only the owner can give out planner links and approve devices. A turned-off planner can't create anything, but its events keep working.
- **Planner links** are personal and reusable. The first device is set up straight away; any other device or browser shows up on your Home under **Waiting for your approval**. Remove devices or show someone's link again in **Share the planner**.
- **Data:** events are deleted automatically about six months after their date. Guest lists and saved events stay until deleted.
- **Updates:** the page checks for changes every 15 seconds and whenever you come back to it.

## Optional: host the page on GitHub Pages

The Worker already serves the page, so this is optional. If you'd like the page on GitHub Pages:

1. In the repository: **Settings → Pages → Source: GitHub Actions.** The included workflow publishes `web/`. GitHub Pages needs a public repository on the free plan.
2. In `web/config.js`, set `window.POTLUCK_API` to your Worker's address.
3. In `worker/wrangler.toml`, set `ALLOWED_ORIGIN` to your Pages address (e.g. `https://seabrendan.github.io`).

Event links shared from the Pages copy get a generic WhatsApp preview, because only the Worker can fill in event details.

## Developing

```bash
cd worker
npm test                 # rule tests, no network needed
npx wrangler dev         # runs the Worker + page at http://localhost:8787 with an in-memory database
                         # (first: cp .dev.vars.example .dev.vars; uses an in-memory database)
```

Then open `http://localhost:8787/?start=local-owner-code` to become the local owner.

| Path | What it is |
|---|---|
| `web/index.html`, `web/app.js` | The page: event screen, RSVP / dish / event / guest-list windows, WhatsApp messages |
| `web/config.js` | Where the Worker is (empty = same address) |
| `worker/src/index.js` | The gatekeeper: API, rules, merging of simultaneous edits, WhatsApp previews |
| `worker/src/store.js` | Database access: Cloudflare D1, or Upstash Redis, plus an in-memory version for tests |
| `worker/test/` | Tests for the rules and the database calls |
