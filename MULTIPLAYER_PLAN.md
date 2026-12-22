# G-Race Multiplayer Plan (revision 2)

**Goal:** friends race each other by opening a link, e.g. `https://antodippo.com/g-race/#room=K7P2QX`.

**Constraints:** no accounts, no database, no frontend build step. The game stays a static PWA on GitHub Pages, and single-player never depends on the backend.

## 1. Decisions

| Topic | Decision |
|---|---|
| Netcode | Each browser simulates its own car. One browser, the *host*, also runs the AI cars. |
| Remote cars | **Extrapolated to now**, not drawn 80–100 ms in the past |
| Weather, wind | Sent once at race start, then computed locally by everyone |
| Host leaves | The next player takes over the AI cars, even mid-race |
| Backend | A small WebSocket relay with no physics and no database |
| Hosting | **Cloudflare Durable Objects** (decided). The Cloud Run comparison is kept for reference. |
| Measurement | PostHog events for multiplayer, live before the feature is announced |
| Deployment | GitHub Actions deploys `relay/` on merge to `main`. The game still deploys through GitHub Pages. |

**Accepted trade-off:** each client is trusted with its own car, so cheating is possible (section 9). That is fine for private rooms, and tolerable for casual public races with basic checks. Only competitive, ranked play would need server-side physics, which is out of scope.

### What changed from revision 1

- Extrapolation replaces delayed interpolation (section 2).
- Weather, wind and clock are no longer streamed.
- Host handover works mid-race, and reconnection moves into the MVP.
- Pit stops lose their 5-second timer.
- The message cap goes from 2 KB to 16 KB, and room codes from 4 to 6 characters.
- Costs are corrected and extended to 10-player rooms (section 6).
- Deployment on merge is added (section 5).
- PostHog measurement has its own milestone (section 8).
- The ways to cheat are listed (section 9), and a public "Quick race" is an optional milestone (section 10).

## 2. Netcode

### Who owns what

| Data | Owner | Sent |
|---|---|---|
| A human's car | That player's browser | 20 times/s |
| AI cars | Host | 20 times/s, in the same packet as the host's own car |
| Weather, wind | Nobody: computed from `race_init` | Once |
| Lap and finish times | The car's owner | When they happen |
| Final classification | Host | Once, so every screen agrees |
| Who is host, who is connected | Relay | On change |
| Skid marks, spray, sounds | Each browser | Never |

### Messages

Plain JSON. The relay prefixes each message with the sender's ID, so players can't impersonate each other. Clients ignore host-only messages from anyone but the current host.

| Message | From | Content |
|---|---|---|
| `roster` | Relay | Players, seats, current host |
| `lobby` | Host | Track (ID, or data for custom tracks), laps, difficulty, seats |
| `race_init` | Host | Grid, `pat`, `rain`, `wxC`, initial wind angle |
| `go` | Host | Starting tyres are chosen: begin the lights |
| `state` | Everyone | Race time `t`, plus one array per owned car |
| `lap` | Car owner | Seat, lap, last, best, `fin` |
| `result` | Host | Final order, times, points |

Car array, about 60 bytes: `[seat, x, y, a, vx, vy, prog, laps, fuel, tyre, dmg, tyreType, flags]`.

### Extrapolate remote cars

Cars collide when their centres are 15 px apart. Drawing rivals 100 ms late puts them 15–21 px behind their true position, so contacts would be felt by one player only and both players could believe they are ahead.

Instead, move each remote car forward from its last snapshot:

```js
const age = clamp(G.t - s.t, 0, 0.25);   // seconds since the snapshot, in race time
const x = s.x + s.vx * age, y = s.y + s.vy * age;
```

Blend towards that point over about 100 ms, so corrections don't look like jumps.

Position error, measured by running AI races on all 8 built-in circuits:

| Data age | Drawn late: median / 95th percentile | Extrapolated: median / 95th percentile |
|---|---|---|
| 100 ms | 15–21 px / 22–25 px | about 1 px / 2 px |
| 150 ms | 22–31 px / 33–38 px | 1–3 px / 5 px |
| 200 ms | 29–41 px / 43–51 px | 3–4 px / 8–9 px |

Human driving is less smooth than the AI, so expect somewhat larger errors. Milestone 2 checks this with real players.

### Weather and clock

- `startRace()` already decides all weather up front (`pat`, `rain`, `wxC`), and wind depends only on its starting angle and `G.t`. Every client can run the existing code.
- Each client times its own race from its own lights-out. Never overwrite `G.t` from the network: that would add jitter to lap times.
- `frame()` discards time beyond 0.1 s per frame. Online it must catch up instead, or a stuttering browser gets a slower race clock.

### Collisions

Each client resolves contacts only for the cars it owns, against the extrapolated others. It applies its own half of the push and its own damage. The existing collision code changes both cars, so it needs an ownership check.

### Disconnects and handover

- **Player gone, or silent for 3 s:** the host's `ai()` takes over from the last known state.
- **Host gone, or silent for 3 s:** the relay names the longest-connected player as host, and that browser starts running `ai()`. Everyone already has the state of every car.
- **Player returns:** a random token in `sessionStorage` reclaims the seat and the car, mid-race included.
- **Hidden tabs:** `requestAnimationFrame` stops in the background. *Every* client, not only the host, should step the game from a small Web Worker timer while hidden. Phones may still suspend the page, and the takeover rules cover that.

## 3. Changes to the game

### Engine

1. **Split `c.me` into two ideas.**
   - `c.human`: driven by a person. Used for physics and the pit limiter.
   - `c.me`: this browser's player. Used for HUD, sound and the yellow ring.
   - Add `c.owned`: simulated here. `step()` drives only owned cars, and the rest get extrapolation plus `locate()`.
2. **Names.** Show nicknames in the tower and results, and "You" only for the local player.
3. **Pit stops that don't pause the race.**
   - Pre-select `recommendTyre()` and start refuelling, repair and tyre fitting as soon as the car stops.
   - Keys `1`–`5` or a tap change the choice, which restarts the 2.2 s fitting.
   - Show the choices in a compact strip. Don't use arrow keys there, because Up is throttle and releases the car.
4. **Starting tyres.** Everyone chooses at once, with a 10 s limit and the recommendation as default.
5. **Finish.** Finished players spectate. The race ends when all humans finish, or 25 s after the first human or AI car does.
6. **Disabled online:** pause, instant restart, and auto-pause on blur (blur still releases the keys).

### Lobby

A "Multiplayer" panel in the garage: create or join, nickname, seat picker, copy link, start button for the host. Empty seats go to AI. Anyone arriving mid-race watches until the next one.

**Factory cars only in the MVP.** `applyTeam()` modifies the shared `CARS` and team-mates share one spec, so custom setups would clash. Build online cars from `FACTORY`, because `CARS` may already contain the player's local edits.

### Treat everything received as untrusted

- Names are inserted with `innerHTML`, so run `cleanName()` on every name **on receipt**, not only on input.
- Pass custom tracks through `cleanTrack()`.
- Check that numbers in `state` are finite, and ignore cars the sender doesn't own.

### Version check

Clients send a protocol number when joining. On a mismatch, show "New version available, please refresh". Bump it only when messages change incompatibly.

## 4. The relay

```text
relay/
  worker.js       router and RaceRoom Durable Object
  wrangler.toml
  package.json    wrangler and ws as dev dependencies, with a lockfile
  smoke.js        two fake players exchange one message
```

Every player in a room connects to the same Durable Object, which forwards messages to the others.

**Rules**

- Route: `/v1/room/<CODE>`, 6 characters without lookalikes such as `0/O` and `1/I`. The `v1` allows an incompatible relay later without breaking open tabs.
- Joining an unknown room returns "room not found". Only creating or reconnecting may open one.
- Limits: 10 players plus 10 spectators, 16 KB per message, 60 messages/s per socket. A maximum-size custom track is about 3.3 KB encoded.
- Rate-limit joins and room creation per IP address.
- Check `Origin`. This only stops other websites; scripts can fake it.
- Close rooms after 10 idle minutes, or after 3 hours.

**Hibernation, which keeps idle lobbies free**

- Use `ctx.acceptWebSocket()`, not `accept()`.
- An object can hibernate after about 10 idle seconds and then loses its memory. Store each player's ID, seat, token and join time with `serializeAttachment()`.
- Use alarms for timeouts. A pending `setTimeout` prevents hibernation.
- Use `setWebSocketAutoResponse()` for keep-alives.

**`relay/wrangler.toml`**

```toml
name = "g-race-relay"
main = "worker.js"
compatibility_date = "2026-12-01"

[vars]
ALLOWED_ORIGINS = "https://antodippo.com"

[[durable_objects.bindings]]
name = "ROOMS"
class_name = "RaceRoom"

[exports.RaceRoom]
type = "durable-object"
storage = "sqlite"          # required on the free plan

[[ratelimits]]
name = "JOIN_LIMIT"
namespace_id = "1001"
simple = { limit = 20, period = 60 }

[observability.logs]
enabled = true
invocation_logs = false     # otherwise every relayed message may be logged
```

This uses the newer `exports` syntax instead of `migrations`. Once deployed with it, a Worker can't go back to `migrations`.

For local development, put `ALLOWED_ORIGINS=http://localhost:8000,https://antodippo.com` in `relay/.dev.vars` and add that file to `.gitignore`.

## 5. Deploy on merge

One merge to `main` triggers two independent deployments:

```mermaid
flowchart LR
    PR["Pull request"] --> T["Test relay locally"]
    T --> M["Merge to main"]
    M --> P["GitHub Pages: game"]
    M -->|"only if relay/ changed"| D["GitHub Actions: relay"]
    D --> S["Smoke test on the live relay"]
```

**Rules that keep this safe**

- **Deploy the relay only when `relay/` changes.** A relay deploy can disconnect live races, and most merges only touch the game.
- **The two deployments finish in any order.** When a feature needs both, merge the relay change first and keep it compatible with the current game.
- **Clients reconnect automatically**, so a deploy during a race should be a short hiccup.
- **To undo, revert the pull request.** The pipeline then redeploys the previous version.

### Cloudflare (chosen)

**One-time setup**

1. Create a Cloudflare account and open *Workers & Pages* once, to get a `*.workers.dev` subdomain.
2. Create an API token from the **Edit Cloudflare Workers** template, limited to that account.
3. In GitHub, go to *Settings → Environments* and create `production`, restricted to the `main` branch.
4. In that environment add the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and the variable `RELAY_URL` (`wss://g-race-relay.<subdomain>.workers.dev`).
5. Set the same URL as a constant in `index.html`. It is public, not a secret.

**`.github/workflows/relay.yml`**

```yaml
name: Relay
on:
  pull_request:
    paths: ['relay/**', '.github/workflows/relay.yml']
  push:
    branches: [main]
    paths: ['relay/**', '.github/workflows/relay.yml']
  workflow_dispatch:

permissions:
  contents: read

defaults:
  run:
    working-directory: relay

jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npx wrangler deploy --dry-run
      - name: Smoke test against a local relay
        run: |
          npx wrangler dev --port 8787 &
          for i in $(seq 30); do curl -s -o /dev/null localhost:8787 && break; sleep 1; done
          node smoke.js ws://localhost:8787

  deploy:
    needs: test
    if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    environment: production
    concurrency:
      group: relay-production
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npx wrangler deploy
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      - name: Smoke test the live relay
        run: node smoke.js "$RELAY_URL"
        env:
          RELAY_URL: ${{ vars.RELAY_URL }}
```

**`relay/smoke.js`**

```js
// usage: node smoke.js wss://host   (two players join a room, one message must cross)
import WebSocket from 'ws';
const room = Array.from({ length: 6 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[Math.random() * 31 | 0]).join('');
const join = () => new Promise((ok, no) => {
  const ws = new WebSocket(`${process.argv[2]}/v1/room/${room}`, { origin: 'https://antodippo.com' });
  ws.on('open', () => ok(ws)).on('error', no);
});
setTimeout(() => { console.error('smoke test timed out'); process.exit(1); }, 15000);
const a = await join(), b = await join();
b.on('message', (m) => { if (String(m).includes('ping-smoke')) { console.log('relay OK'); process.exit(0); } });
a.send('ping-smoke');
```

It must be extended with the create/join handshake once that exists.

> Cloudflare's own Git integration, *Workers Builds*, is a no-YAML alternative with a root directory and watch paths. GitHub Actions is preferred here because the pipeline stays in the repo and runs the smoke tests.

### Google Cloud Run (not chosen, kept for reference)

Skip this section unless the decision changes. It would replace Cloudflare, not run beside it: two live relays would split players. The game code would be identical, but `worker.js` is replaced by a small Node `server.js` using `ws` that listens on `$PORT`, with a `start` script in `package.json`.

**One-time setup**

1. Enable the Cloud Run, Cloud Build, Artifact Registry and IAM Credentials APIs.
2. Do the first deployment by hand. It creates the service and makes it public, so the pipeline never needs permission to change access:

   ```bash
   gcloud run deploy g-race-relay --source ./relay --region=europe-west1 \
     --allow-unauthenticated --cpu=1 --memory=512Mi \
     --min-instances=0 --max-instances=1 --concurrency=1000 --timeout=3600
   ```

3. Create a deployer service account with `roles/run.sourceDeveloper` and `roles/serviceusage.serviceUsageConsumer` on the project, and `roles/iam.serviceAccountUser` on the service's runtime account. The Cloud Build service account needs `roles/run.builder`.
4. Let GitHub sign in without a stored key, using Workload Identity Federation limited to this repo's `main` branch:

   ```bash
   gcloud iam workload-identity-pools create github \
     --project="$PROJECT_ID" --location=global
   ```

   ```bash
   gcloud iam workload-identity-pools providers create-oidc g-race \
     --project="$PROJECT_ID" --location=global --workload-identity-pool=github \
     --issuer-uri="https://token.actions.githubusercontent.com" \
     --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
     --attribute-condition="assertion.repository == 'antodippo/g-race' && assertion.ref == 'refs/heads/main'"
   ```

   ```bash
   gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER_EMAIL" \
     --project="$PROJECT_ID" --role=roles/iam.workloadIdentityUser \
     --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/antodippo/g-race"
   ```

5. In the GitHub `production` environment add the variables `GCP_PROVIDER` (the provider's full resource name), `GCP_DEPLOYER` (the service account email) and `RELAY_URL`.

**Changes to `relay.yml`**

In `test`, drop the dry run and start the relay with `PORT=8787 node server.js &`. Replace `deploy` with:

```yaml
  deploy:
    needs: test
    if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request'
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment: production
    concurrency:
      group: relay-production
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v7
      - uses: google-github-actions/auth@v3
        with:
          workload_identity_provider: ${{ vars.GCP_PROVIDER }}
          service_account: ${{ vars.GCP_DEPLOYER }}
      - uses: google-github-actions/deploy-cloudrun@v3
        with:
          service: g-race-relay
          region: europe-west1
          source: ./relay
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci && node smoke.js "$RELAY_URL"
        env:
          RELAY_URL: ${{ vars.RELAY_URL }}
```

**Limits specific to Cloud Run**

- Rooms live in one container's memory. `--max-instances=1` can be briefly exceeded, and during a deploy old connections can stay on the old version while new ones reach the new one. Either can split a room, so deploy when nobody is playing.
- Each connection lasts at most 60 minutes, and the reconnect logic covers that.
- Each source deploy stores a container image. Add an Artifact Registry clean-up policy.

## 6. Costs

Prices checked on 22 December 2026, in USD, before tax.

**Assumptions:** 20 updates/s per player and 3.5 minutes per race. Ten-lap AI races took 2.3–3.7 minutes across the 8 circuits.

| Per race | 4 players | 10 players |
|---|---|---|
| Messages into the relay | 17,220 | 42,420 |
| Cloudflare billed requests (20 messages = 1) | 861 | 2,121 |
| Cloudflare duration, at most | 27 GB-s | 27 GB-s |
| Traffic out of the relay | 9–12 MB | 28–53 MB |

### Monthly estimate

| Races/month | Cloudflare, 4 players | Cloud Run, 4 players | Cloudflare, 10 players | Cloud Run, 10 players |
|---|---|---|---|---|
| 1,000 | $5 | $1–2 | $5.30 | $3–6 |
| 10,000 | $6 | $10–50 | $8 | $31–100 |
| 50,000 | $11–24 | $90–125 | $21–33 | $195–340 |

- **Cloudflare:** $5/month minimum, including 1M requests and 400,000 GB-s. Extra usage costs $0.15 per million requests and $12.50 per million GB-s, each rounded up to the next million. Outgoing messages are free. The low figures assume the gaps between messages aren't billed.
- **Cloud Run:** about $0.07 per hour with any socket open, after roughly 67 free hours, assuming instance-based billing as Google's WebSocket page states. That is about $44/month running non-stop. Traffic costs about $0.12/GiB to Europe and North America, and more to some regions. The ranges reflect how much races overlap and whether packet overhead is billed.

### Two warnings about Cloudflare's free plan

1. **The 20:1 discount isn't confirmed for it.** With the discount the 100,000 daily requests allow about 116 four-player races; without it, **about 6**. Test this in milestone 3.
2. **It stops when exhausted.** Operations fail until 00:00 UTC. Upgrade to the $5 plan *before* promoting multiplayer.

### Why Cloudflare

Most of a relay's traffic is outgoing, which Cloudflare doesn't charge for and Google does. Each room is also its own object, so there is no single server to outgrow. As a reference, a test Node relay used about 80–85% of one CPU core with 1,000 players in 250 rooms, so a single Cloud Run instance would have little headroom at that size.

## 7. Being ready for success

- **Fail gracefully.** If the relay is down or over quota, show "Multiplayer is full, try again later". Single-player is unaffected.
- **Watch spending.** Set billing alerts, and remember they warn but don't cap.
- **Measure.** See the next section.
- **First lever:** drop from 20 to 15 updates/s. That cuts requests by 25%, and extrapolation hides the difference.
- **Not now:** binary messages, rankings, server-side physics. Casual public races are an optional later milestone (section 10).

## 8. Measuring multiplayer with PostHog

The goal is to answer "what went wrong, for whom, and how often?" without watching anyone play. It extends the existing `track()` function and keeps the current privacy settings (cookieless, no profiles).

### Extend the existing events

Online races also send `race_start`, `race_finish` and `race_quit`, so current charts keep working. They gain these properties:

| Property | Meaning |
|---|---|
| `online` | `true` for multiplayer. Filter on it to separate the two modes. |
| `race_id` | Random ID made by the host for each race. Links the events of all its players. |
| `humans` | Number of human players at the start |
| `is_host` | Whether this browser was the host |
| `proto` | Protocol version |

### New events

| Event | When | Properties |
|---|---|---|
| `mp_room_create` | Room opened | |
| `mp_room_join` | Joined a room | `via` (link or code), `as` (driver or spectator), `connect_ms` |
| `mp_join_fail` | Could not create or join | `reason`: `not_found`, `full`, `rate_limited`, `version`, `relay_down`, `timeout` |
| `mp_lobby_leave` | Left before any race started | `wait_s`, `humans` |
| `mp_disconnect` | Connection lost | `phase` (lobby, race, results), `close_code`, `hidden` (tab in background) |
| `mp_reconnect` | Reconnection finished | `ok`, `away_ms`, `attempts` |
| `mp_host_change` | This browser became host | `phase`, `reason` (left, silent) |
| `mp_net_summary` | Once per player at the end of a race, or on leaving it | See below |
| `mp_error` | Unexpected error in the multiplayer code | `where`, `code`. Fixed names only, never raw messages. |

**`mp_net_summary`** is the one that shows whether racing feels right:

| Property | Shows |
|---|---|
| `rtt_p50`, `rtt_p95` | Delay to the relay and back, in ms |
| `age_p50`, `age_p95` | How old rivals' data was when used, in ms |
| `corr_p95` | How far rivals jumped when corrected, in px. Above 15 px, contacts look wrong. |
| `gaps` | Times a rival sent nothing for more than 0.5 s |
| `fps_p50` | Whether the device was the problem, not the network |
| `takeovers` | Cars the AI took over |
| `hidden_s` | Seconds spent in the background |
| `rejected` | Messages dropped by validation |

### Rules

- **One summary per race, never an event per message.** Expect about 4–5 events per player per race. PostHog includes 1 million events a month, then charges $0.00005 each, so 10,000 four-player races use roughly 160,000–200,000 events.
- **Never send room codes, nicknames, tokens or IP addresses.** Room codes are in the page address after `#`. PostHog drops that part with the current `defaults: '2026-08-30'`, but set `disable_capture_url_hashes: true` explicitly so a later change can't expose them.
- Send the summary with the existing `BEACON` option when the page closes, or the worst sessions go missing.
- Analytics only run on `antodippo.com`. Locally, make `track()` print to the console so events can be checked while developing.
- Players who block analytics are invisible. The relay's Cloudflare logs cover part of that gap: log room opened and closed, host changes, rejected joins and errors, without codes or names.

### Dashboard: "Multiplayer health"

| Question | Chart | Investigate when |
|---|---|---|
| Can people get in? | `mp_join_fail` by `reason`, against `mp_room_join` | Over 5% of attempts fail |
| Do lobbies become races? | Funnel: room created → race started → race finished | Under half of the rooms start a race |
| Do races finish? | Online `race_finish` against `race_start` | Much lower than single-player |
| Do connections hold? | `mp_disconnect` per race, and the share of `mp_reconnect` with `ok` | Under 90% recover |
| Does it feel fair? | `corr_p95` and `rtt_p95`, by device type and country | `corr_p95` over 15 px |
| Is it popular? | Distinct `race_id` per day, by `humans` | Several at once: consider "Quick race" |

These thresholds are starting guesses. Adjust them after the first weeks.

Add a PostHog alert on `mp_join_fail` with reason `relay_down`: it is the first sign that the relay is broken or over quota.

## 9. Cheating

The relay forwards messages without judging them, and each browser is believed about its own car. Anyone who can open the browser console can exploit that. `window.__kgp.g()` already exposes the whole race state, but hiding it would only slow a cheater down.

### What a player could do

| Cheat | How | Basic check by the other browsers |
|---|---|---|
| Endless fuel, fresh tyres, no damage | Edit their own car's state | Partial: fuel, tyres and damage may only improve during a pit stop |
| Too much speed or grip | Edit the car's stats or the physics | Partial: reject speeds clearly above the car's maximum, including slipstream |
| Teleporting, cutting the track | Send false positions | Yes: reject jumps larger than the speed allows, allowing for lag |
| False lap or finish time | Send a false `lap` message | Yes: compare with the laps and time they observed |
| Slowing down their race clock | Run the game slower than real time | Yes: compare the sender's `t` with elapsed time |
| Skipping pit service time | Edit the service timer | Partial: compare the time spent stopped with the service received |
| Ramming without consequences | Ignore their own damage, or place their car on others | Partial: the jump check stops the worst cases |
| Automatic driving | Let a script press the keys, or use the built-in `autopilot` | No |
| Dropping out on purpose | Disconnect so the AI drives | No, and it gains little |

### What the host could also do

| Cheat | Basic check |
|---|---|
| Slow down the AI cars, or use them to block | No reliable check |
| Send a false final classification | Yes: compare with the `lap` messages everyone received |
| Choose favourable weather or grid positions | No in private rooms. In public races the relay can choose them. |

### What nobody can do through the relay

- Drive another player's car or speak in their name, because the relay stamps the sender's ID on every message.
- Send host-only messages without being the host.
- Run code in another player's browser, **as long as** received names and tracks are cleaned as described in section 3.

### Policy

- **Private rooms:** no anti-cheat. Friends can sort it out, and strict checks would punish bad connections.
- **Public races:** apply the checks above. After repeated violations, each browser reports the player, and the relay removes them when most of the other humans agree. With only two humans there is no majority, so each can only leave.
- **Rankings or prizes:** not with this architecture. These checks stop casual cheating, not a determined person.

## 10. Optional: public "Quick race"

One button that puts strangers in the same race. It has no accounts and no rankings, so there is little to gain by cheating.

**What it needs**

- **Matchmaker:** one extra Durable Object listing open public rooms. It places a player in a waiting room or creates one. Rooms report when they open, fill up, start and close.
- **Automatic start:** a 20-second countdown from the first player, with AI in the empty seats. Nobody has to press start.
- **Fixed settings:** the matchmaker picks a built-in circuit, 5 laps and one difficulty. The relay picks the weather and grid. No custom tracks.
- **Cheating checks:** those in section 9.
- **Protection from strangers:** preset nicknames instead of free text, no chat, and removal of players idle for 20 s, whose cars go to the AI.
- **Distance:** a room runs near the player who creates it, so prefer rooms on the same continent.

**When to build it**

The hard part is having enough players at the same moment. A thousand races a month is only about 58 hours of racing, so if they never overlapped a race would be running 8% of the time. Most people would find nobody and race the AI.

Build it only when the PostHog data shows several private rooms active at the same time during normal hours. If it launches and nobody is waiting, say so honestly: "No one else is waiting, starting with AI rivals".

**What competitive play would take instead**

Physics and AI running on the server, game code shared between browser and server, prediction and correction in the browser, plus accounts and a database for rankings. That breaks two of this project's constraints, so treat it as a separate project.

## 11. Roadmap

Each milestone is one or more small pull requests that leave single-player working.

1. **Engine split.** `human` / `me` / `owned`, nicknames, non-blocking pit stops, new finish rules.
   *Done when* single-player plays as before.
2. **Netcode without a backend.** Two side-by-side windows connected by `BroadcastChannel`, with artificial delay and jitter.
   *Done when* wheel-to-wheel racing feels fair at 150 ms. This is the riskiest part, so test it before building anything else.
3. **Relay and pipeline.** `relay/`, the workflow, and the smoke test.
   *Done when* merging a relay change deploys it, and the 20:1 question is answered.
4. **Online MVP.** Lobby, room links, reconnection, host handover, spectators, version check, error states.
   *Done when* four people on different networks, one on a phone, finish a race in which the host leaves midway.
5. **Measurement** (section 8). PostHog events, the "Multiplayer health" dashboard and the `relay_down` alert.
   *Done when* a test race with a forced disconnect, a host change and a failed join shows up correctly in PostHog, with no room codes or nicknames in any event. **Don't announce multiplayer before this is live.**
6. **Championship.**
   - Sync the calendar by track ID. `CH.tracks` stores indices, which differ between players with custom tracks.
   - Qualify simultaneously, with other humans shown as ghosts.
   - The host sends the full `CH` after each session, so standings survive a handover.
   - Add a "ready" counter between rounds.
7. **Optional: public "Quick race"** (section 10). Matchmaker, automatic start, cheating checks, preset nicknames.
   *Start when* several private rooms are regularly active at once. *Done when* a lone player is racing within 20 seconds and two strangers land in the same race.
8. **Later, if people play:** custom setups, name tags, choosing pit tyres before stopping.

## 12. Open questions

- Does the 20:1 discount apply to Cloudflare's free plan? (Milestone 3)
- Is the rate-limit binding available on the free plan? The docs don't say. If not, limit inside the Worker. (Milestone 3)
- How strict can the cheating checks be before they punish players with bad connections? (Milestone 7)
- Is 3 s the right silence threshold before AI takes over? (Milestone 4)

## Sources

- Cloudflare: [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/), [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), [class exports and migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/), [rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), [GitHub Actions](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/), [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)
- PostHog: [pricing](https://posthog.com/pricing). Cloudflare: [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
- Google Cloud: [Cloud Run pricing](https://cloud.google.com/run/pricing), [network pricing](https://cloud.google.com/vpc/network-pricing), [WebSockets](https://docs.cloud.google.com/run/docs/triggering/websockets), [maximum instances](https://docs.cloud.google.com/run/docs/configuring/max-instances), [deploying from source](https://docs.cloud.google.com/run/docs/deploying-source-code), [auth action](https://github.com/google-github-actions/auth), [deploy-cloudrun action](https://github.com/google-github-actions/deploy-cloudrun)
