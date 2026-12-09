# Matchday Pool

Friends stake GNOT on football results. Winners split the pot — on-chain, no middleman.

Built for the **Gnome Tavern Hackathon** (Gno.land, DoraHacks). Live on the Gno.land **Onyx testnet** (chain `onyx-1`).

## Live links

- **Realm (on-chain):** https://onyx.testnets.gno.land/r/g1clssatltfvu0f89nnfdhq4qygrg0jrc0zfem7m/matchdaypool
- **Web app:** https://oceanwavye.github.io/matchday-pool/ — static page in `frontend/`, no build step, hosted on GitHub Pages

## How it works

1. Anyone creates a match: home team, away team, kickoff time.
2. Friends place bets in GNOT on home win, draw, or away win.
3. After kickoff, the match creator settles it with the final result.
4. Everyone who picked the winning outcome splits the whole pot, pro-rata by stake.
5. If nobody picked the winning outcome, every bettor is refunded in full.

## Verified live on testnet (9 Dec 2026)

Real transactions on Onyx, not a local simulation:

| Step | Result |
|---|---|
| Deploy realm | OK, height 1734704, tx `FG7qNYD4W+dkdOiqLwuVi7z96cJlAn75KTMYcxOryOs=` |
| Create match: Arsenal vs Chelsea | OK, height 1734722 |
| Two bets of 100 ugnot (home + away) | OK, heights 1734724 / 1734726 |
| Settle: home win | OK, height 1734789 — home bettor received the full 200 ugnot pot |
| Realm balance after settlement | 0 — the pot was paid out in full |

The web front end reads the same live realm and shows the settled Arsenal vs Chelsea match, its 200 ugnot pot, the outcome bars and both bets.

## Try it

**In the browser (Adena wallet):** open the web app, connect Adena on the Onyx network, and use Create / Place bet / Settle. Every form also shows the exact `gnokey` command for the same action, so you can do it from the terminal instead.

**From the terminal** (needs the Gno toolchain and testnet GNOT from the Onyx faucet):

```sh
# Create a match (kickoff as a Unix timestamp — 1797778800 = 20 Dec 2026, 15:00 UTC)
gnokey maketx call -pkgpath "gno.land/r/g1clssatltfvu0f89nnfdhq4qygrg0jrc0zfem7m/matchdaypool" \
  -func CreateMatch -args '"Arsenal"' -args '"Chelsea"' -args 1797778800 \
  -gas-fee 50000ugnot -gas-wanted 5000000 -chainid onyx-1 \
  -remote https://rpc.onyx.testnets.gno.land:443 <your-key>

# Bet 100 ugnot on a home win (outcome 0 = home, 1 = draw, 2 = away)
gnokey maketx call -pkgpath "gno.land/r/g1clssatltfvu0f89nnfdhq4qygrg0jrc0zfem7m/matchdaypool" \
  -func PlaceBet -args 1 -args 0 -send 100ugnot \
  -gas-fee 50000ugnot -gas-wanted 5000000 -chainid onyx-1 \
  -remote https://rpc.onyx.testnets.gno.land:443 <your-key>

# Settle (only the match creator can do this; result 0 = home win)
gnokey maketx call -pkgpath "gno.land/r/g1clssatltfvu0f89nnfdhq4qygrg0jrc0zfem7m/matchdaypool" \
  -func SettleMatch -args 1 -args 0 \
  -gas-fee 50000ugnot -gas-wanted 5000000 -chainid onyx-1 \
  -remote https://rpc.onyx.testnets.gno.land:443 <your-key>
```

## Project layout

```
app/
  matchdaypool.gno       # the realm: CreateMatch, PlaceBet, SettleMatch, Render
  matchdaypool_test.gno  # 6 tests
  gnomod.toml
frontend/
  index.html             # single page: matches, create / bet / settle forms
  app.js                 # vanilla JS, reads the live realm via the public RPC
  styles.css             # mobile-first, no framework
```

## Tests

```sh
cd app
gno test ./...
```

6/6 pass: create, bet, settle with winners, settle with no winner (refund), dust stays in the realm, render.

## Honest notes

- **Settlement is trust-based in v1.** The match creator reports the result — there is no oracle. Pools are for friends who trust the creator to settle honestly.
- **Adena actions are wired but not yet tested end-to-end in a real browser.** The wallet flow (connect, switch to Onyx, sign) is implemented; the terminal commands above are the verified fallback.
- **Dust:** pro-rata payouts use integer division, so a few ugnot of remainder can stay in the realm after a settlement. Never more than a few ugnot.
- **Testnet only.** This is a hackathon entry on Onyx. No real funds are involved.
