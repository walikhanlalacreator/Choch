# AI Market Copilot — Production-Readiness Audit

Audit of Goal 7 (the AI Market Explanation Copilot) against a standalone
Android release build, using only genuine market data. No code in
`src/engine/*` was changed; the only working-tree changes are the ones the
audit itself required (see *Repository state* at the end).

Date: 2026-12-10
Scope: the AI copilot (`/api/ai-explain`, the panel, the chat) on XAU/USD and
BTC/USDT.

---

## Verdict summary

| # | Audit item | Verdict | Basis |
|---|-----------|---------|-------|
| 1 | Standalone Android release APK | **PASS (built), unsigned-for-release** | `./gradlew :app:assembleRelease` → `BUILD SUCCESSFUL`, 120 MB APK, zip integrity OK. Signed with the **debug** key (no release keystore configured). |
| 2 | `/api/ai-explain` outside Metro | **PARTIAL** | PASS when hosted as a standalone Node `http` middleware. **FAIL** from the static web export (`dist/` returns HTTP 501). |
| 3 | Production backend hosting + secure `AI_API_KEY` | **PARTIAL — architectural gap** | Key handling is safe (server-only, never in bundle, never echoed). There is **no production server** and the release APK computes an **empty** server base URL ⇒ remote AI path cannot resolve on device. |
| 4 | Exactly what is transmitted to the AI | **PASS** | Captured at the provider: body is `{question, facts}` only; whitelist enforced; planted `secret` and `candles` stripped; `Authorization: Bearer …` appears only server→provider. |
| 5 | Chart-specific answers grounded in instrument/timeframe/candle | **PASS** | 364 grounding checks: both instruments × 4 timeframes × 3 selected candles, plus targets and all 10 questions. |
| 6 | AI unavailable / timeout / invalid / offline | **PASS** | All four return `source:"local"` with a reason; none throws. |
| 7 | Local fallback never claims remote AI | **PASS** | UI renders: *"The server did not phrase this answer (reason). The deterministic reading above is the answer."* |
| 8 | Candle selection on XAU/USD and BTC/USDT | **PASS** | Same 364-check run; selected-candle explanations carry the selected index and time on both markets. |
| 9 | 776 checks + 84 AI checks still pass | **PASS** | Fresh run: **899 in-chain checks** (0 failures), **84/84** genuine-data AI validation, typecheck clean. |
| 10 | APK tested on a real Android device | **NOT VERIFIABLE** | No physical device and no `/dev/kvm` (no emulator). This cannot be satisfied in this environment. |

**Bottom line:** the copilot logic, grounding, transmission hygiene and
failure handling are production-grade and verified. The **remote-AI path and
the spot data proxy do not work in a standalone release build as currently
architected**, because the only backend is Metro dev middleware and the APK
resolves its server base URL to `""`. The app degrades to the deterministic
local reading (correct, labelled) rather than crashing — but shipping real
remote AI requires hosting the backend and giving the app a real base URL.

---

## Item 1 — Standalone release APK

Built from an `expo prebuild` native project:

```
expo prebuild --platform android --no-install --clean
cd android && ./gradlew :app:assembleRelease -x lint --no-daemon
```

- Result: `BUILD SUCCESSFUL`, artifact
  `android/app/build/outputs/apk/release/app-release.apk` (120 MB).
- Metadata: package `com.anonymous.goldchochdetector`, versionName `1.0.0`,
  minSdk 24, targetSdk 36, ABIs `arm64-v8a, armeabi-v7a, x86, x86_64`.
- Bundle is **Hermes bytecode**; `AI MARKET ANALYSIS`, the fallback sentence
  and the institutional strings are present (feature compiled in).
- `unzip -t` integrity: OK.
- SHA-256: `3d82de7b9e5b394e790a27a0dd3c98bd6788a07230b4222d50b27fc6ebc223ef`.
- Signing: **Android Debug** certificate. This is an installable artifact but
  **not a Play-release-signed APK**; a real release needs a configured keystore.

### Secret scan of the shipped bundle
Searched the extracted `assets/index.android.bundle`:

| Pattern | Matches |
|---------|---------|
| `AI_API_KEY` | 0 |
| `AI_BASE_URL` | 0 |
| `Bearer` | 0 |
| `sk-test` / `sk-live` | 0 |
| `api/ai-explain` | 1 (the client route path only) |

No credential or provider URL ships in the APK.

---

## Item 2 — `/api/ai-explain` outside Metro

- **Standalone server:** wrapping `createAiExplainMiddleware()` in a plain
  `http.createServer` (no Metro) works. Verified responses:
  - no key configured → `{"source":"local","reason":"no model is configured on the server"}`
  - `GET` → 405
  - empty question → 400
  - key + provider present → `{"source":"ai","text":"…","model":"…"}`
- **Static export:** `bun run build:web` produces only static files. Serving
  `dist/` returns **HTTP 501** for `POST /api/ai-explain` and 200 for `/`.
  The API is not part of the export.

The route is a real, portable Node middleware — it is simply not *hosted*
anywhere in production yet.

---

## Item 3 — Production hosting and key security

**Key handling: PASS.**
- `server/aiExplain.js` reads `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` from
  the server environment only (no `EXPO_PUBLIC_` prefix).
- The `Bearer` header is only attached server→provider; never echoed to the
  client and never in the web bundle or APK (scan above).

**Hosting: architectural gap (not currently shippable).**
1. The only backend for `/api/ai-explain` (and the spot candle/quote/stream
   proxy) is `metro.config.js` `server.enhanceMiddleware`. `expo export` does
   not include it; there is no standalone Node server in the repo.
2. `src/data/serverUrl.ts` `resolveServerBaseUrl()` returns `window.location.origin`
   on web, and on native derives the base from `expo-constants`
   `hostUri`/`debuggerHost` — which exist only in a dev build. In a **release
   APK** there is no `window` and no `hostUri` ⇒ it returns **`""`**, so
   `fetch('/api/ai-explain')` becomes a bare relative path that cannot resolve
   on device.
   - Proven by simulation: web → `https://<preview host>`;
     dev native → `http://192.168.x.x:4000`; **prod APK → `""`**.
3. Consequence in the shipped APK:
   - Remote AI path: fails → local deterministic reading (correct, labelled).
   - Primary spot proxy path: fails → the absolute-host fallbacks
     (`api.kraken.com`, `api.twelvedata.com`, Swissquote, Yahoo, OKX,
     TradingView scanner) still work, so candles are not necessarily lost.

**To make remote AI real in production** (requires a decision — not applied):
- Host `createAiExplainMiddleware()` on a reachable HTTPS Node service with
  `AI_API_KEY` in its environment, and
- Give the app a real base URL (e.g. `EXPO_PUBLIC_API_BASE` consumed by
  `resolveServerBaseUrl()`), with `"*"`/preview-host CORS allowed.

Until then, item 3 is **not satisfied** for the remote path.

---

## Item 4 — What is transmitted to the AI

Captured at a mock provider. The request body is exactly:

```json
{ "question": "<the user's question>", "facts": { … } }
```

`sanitizeFacts()` enforces a whitelist. A planted `secret` field and the
`candles` array were **both stripped**. Only these fact keys survive:
`instrument, timeframe, price, dataTimestamp, candlesLoaded, atr, spread,
session, structure, liquidity, events, gaps, mtf, setup, marketState, missing,
deterministic`.

The `Authorization: Bearer sk-test-…` header was visible at the provider only,
never in the client response.

---

## Items 5 & 8 — Grounding per instrument, timeframe, candle

Harness: both instruments × all four timeframes (`5m`, `15m`, `1H`, `4H`) ×
1000 genuine candles, explaining three selected candles each (≈10%, 50%,
second-to-last), plus targets and every suggested question.

- **364/364 checks passed.**
- Per market/timeframe: context instrument id and timeframe match the
  selection; each explanation carries the **selected candle's index and
  time**; before/during context is present; text is non-empty and contains no
  promises.
- Every predicted target maps to a real liquidity level whose price lies
  inside its source candle's range or at a real swing (equal-highs/lows levels
  are averaged across two real swings and can sit between wicks — verified
  inside the candle range).
- All 10 suggested questions return `grounded:true` with no price promise.
- The 84-check genuine-data validator independently confirms the same on
  4000×15m for both markets (`84/84`).

---

## Item 6 — Failure paths

| Condition | Observed result |
|-----------|-----------------|
| No model configured | `{"source":"local","reason":"no model is configured on the server"}` |
| Invalid provider response | `{"source":"local","reason":"the model returned no text"}` |
| Provider timeout (30 s server abort) | `{"source":"local","reason":"This operation was aborted"}` |
| **Offline** (client fetch rejects) | `{"source":"local","reason":"the AI service is not reachable (Network request failed)"}` |

None throws; the deterministic answer is always available.

## Item 7 — Fallback labelling

`src/components/AiChat.tsx`: when no model text is attached it renders
*"The server did not phrase this answer ({reason}). The deterministic reading
above is the answer."* The deterministic reading is set immediately; model
text is only attached when `source === 'ai'`. The fallback never claims remote
AI analysis.

---

## Item 9 — Regression baseline (fresh)

| Suite | Result |
|-------|--------|
| `bun run typecheck` | clean (exit 0) |
| `bun run test` (in-chain) | **899 checks, 0 failures**, exit 0 |
| `bun run ai-analysis:validate` | **84/84** on genuine 4000×15m XAU/USD + BTC/USDT |
| Multi-timeframe grounding audit | **364/364** |

---

## Item 10 — Real-device test

**Not performed and not possible here.**
- No physical Android device is attached.
- No `/dev/kvm`, so no Android emulator can run.
- No EAS auth (`eas whoami` → not logged in), so no cloud build/run.

The APK is built and structurally valid, but **on-device launch, rendering and
network behaviour were not observed**. Per the audit rule, completion is **not**
declared for this item.

---

## How to install / test the APK (for a device you control)

1. Enable **Developer options → USB debugging** on the phone; connect via USB.
2. Install:
   ```bash
   adb install -r android/app/build/outputs/apk/release/app-release.apk
   ```
   (or copy the APK to the phone and allow install from that source).
3. Launch **Gold CHoCH Detector**.
4. Expected in this build:
   - Chart loads (spot data via absolute-host fallbacks), XAU/USD and BTC/USDT.
   - Selecting a candle shows before/during/after and structure analysis.
   - Asking the copilot shows the **deterministic** answer; the AI line will
     note the service is not reachable, because no production backend exists
     yet (item 3).

To rebuild locally:

```bash
export ANDROID_HOME=/path/to/android-sdk ANDROID_SDK_ROOT=$ANDROID_HOME
export JAVA_HOME=/path/to/jdk-17
cd android && ./gradlew :app:assembleRelease -x lint --no-daemon
```

Low-RAM hosts: the build needs swap; on 4 GB this audit enabled a 4 GB
swapfile and set `org.gradle.jvmargs=-Xmx1536m`, `org.gradle.parallel=false`,
`org.gradle.workers.max=1`, `kotlin.daemon.jvmargs=-Xmx1024m` in
`android/gradle.properties`.

---

## Repository state after the audit

- `app.json` — prebuild added `expo.android.package = "com.anonymous.goldchochdetector"`.
- `android/` — generated native project (untracked).
- No source, engine, or test files were modified. Temporary audit scripts were
  removed.
- Nothing was committed.

## Honest limitations

- Item 10 cannot be satisfied here (no device, no KVM).
- Item 3 is not satisfied for remote AI: no hosted backend, empty base URL in
  release builds.
- The APK is debug-signed; a real release needs a keystore.
- The remote AI path degrades gracefully to the deterministic local reading,
  which is the correct, safe behaviour — but it is not "AI in production"
  until the backend is hosted and the base URL is supplied.
