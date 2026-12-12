# Dead Drop

Offline, decentralised communication and navigation over sound. SpyHack 2026, side challenge **Going Dark**.

When the internet, the power grid and the phone network fail, Dead Drop lets laptops and phones pass short encrypted messages to each other as audio, relay them hop by hop, share rally points with bearing and distance, and fall back to Morse light or a spoken numbers-station broadcast.

## Run it

- **Quickest:** open `dist/dead_drop.html` in Chrome. It is one self-contained file and works with no network.
- **While developing:** `npm run serve`, then open http://localhost:8000 (the microphone and GPS need a local file or localhost).

Give each device a different callsign and the same passphrase, click **Start listening**, and transmit.

## Build and test

```bash
npm run build        # inlines src/ and vendor/ into dist/dead_drop.html
npm run test:modem   # 48 modem round trips in Node.js
python3 tests/browser_test.py   # headless Chrome: relay, replay, numbers station (needs playwright)
```

## Project layout

```
index.html         page shell for development (loads src/ and vendor/)
src/app.js         all app logic
src/styles.css     styles
vendor/ggwave.js   acoustic modem (WebAssembly, inlined)
build.js           produces dist/dead_drop.html
tests/             modem and browser tests
dist/              the single-file build to run or share
```

## How it works

1. A message becomes `type|callsign|minute|body` (types: M message, W rally point, S SOS).
2. With a passphrase it is encrypted with AES-GCM (key from PBKDF2-SHA256, 60,000 iterations).
3. It is framed as `DD` + hop limit + `E`/`O` + base64url, then turned into tones by ggwave and played.
4. Listeners decode, fingerprint the payload (SHA-256), drop duplicates, decrypt if they hold the key, and re-broadcast after a random 2.5 to 6.5 s with the hop limit reduced by one.
5. Devices without the key still relay the sealed payload.

## Security features

| Threat | Defence |
| --- | --- |
| Eavesdropping | AES-GCM encryption with a shared passphrase |
| Tampering | GCM authentication tag |
| Replay | Messages older than 10 minutes are rejected and flagged; seen IDs persist across reloads |
| Jamming | Alert when the input is loud for 8 s with no valid decode for 15 s |
| Loss of all devices | Numbers-station mode: groups read aloud, decoded by hand with a pad page |

Known gaps: anyone with the passphrase can claim any callsign (signing is on the roadmap), traffic patterns are visible, and the log is stored unencrypted in the browser (use Clear log).

## Numbers-station mode

Text is mapped to two-digit codes (A=01 to Z=26, 0-9 = 30-39, space = 00), a pad page of digits is added digit by digit without carrying, and the result is read aloud in five-digit groups. Pad pages are derived from the passphrase with HMAC-SHA256 so both sides hold the same pad; for a true one-time pad, print random pages in advance and never reuse a page.

## Credits

- [ggwave](https://github.com/ggerganov/ggwave) by Georgi Gerganov (MIT) for the acoustic modem.
- Browser APIs: Web Audio, Web Crypto, Geolocation, Device Orientation, Speech Synthesis.
