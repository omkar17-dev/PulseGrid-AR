# PulseGrid AR

Mobile-first Web AR multiplayer laser tag game with rear-camera passthrough, Holo Sim fallback, 4 game modes (Solo Practice, Survival, Team Battle, Free Battle), and a WebSocket relay server.

## Repository Structure
- `index.html` — Self-contained game client + embedded `PulseGridNet` WebSocket client
- `server/` — Node.js authoritative WebSocket relay (`server.js`, `package.json`)
- `PROJECT_STATUS.md` — Build status, pending QA, and known constraints

## Deployment (Render)
1. **Multiplayer Relay (Web Service):**
   - Root Directory: `server`
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Health Check Path: `/health`
   - Convert the service URL from `https://` to `wss://` for the in-game Relay URL field.
2. **Game Client (Static Site):**
   - Root Directory: *(blank)*
   - Build Command: *(blank)*
   - Publish Directory: `.`

## Local Server Run
```bash
cd server
npm install
npm start

### 3. `PROJECT_STATUS.md` *(root folder)*
```markdown
# PulseGrid AR — Project Status

## Target Platforms
- Web (Android Chrome, iOS Safari, Desktop fallback) — Active track
- Native Android APK / iOS IPA — Deferred (Capacitor wrap or Unity 6 ARCore/ARKit track)

## Completed (Code Generated — Pending Device QA)
- [x] `index.html` prototype: Rear camera passthrough + Holo Sim grid fallback
- [x] iOS-compatible gyroscope motion prompt (`DeviceOrientationEvent.requestPermission()`)
- [x] Procedural 3D blaster (recoil, muzzle flash, reload tilt) & object pooling
- [x] Enemy drones (Scout, Striker, Heavy) with weak-point critical hits
- [x] 4 game modes: Solo Practice, Survival, Team Battle, Free Battle
- [x] 5-character room-code lobby UI with team switch, bot backfill toggle, and local fallback
- [x] Futuristic HUD (reticle, reload ring, radar, HP/shield, ammo pips, combo pill) & Web Audio SFX
- [x] `manifest.json` & `sw.js` PWA shell for Home Screen install on Android/iOS
- [x] `server/server.js` authoritative WebSocket relay for real cross-device multiplayer rooms

## Pending Work
- [ ] Export `icon-192.png`, `icon-512.png`, and `apple-touch-icon.png` (needed for crisp iOS/Android icons)
- [ ] Host `index.html` over HTTPS and deploy `server.js` behind WSS (`wss://`)
- [ ] Physical-space calibration for same-room PvP (e.g., printed QR/marker anchor or chest badge)
- [ ] Real-device QA on mid-range Android Chrome and iOS Safari (permissions, audio unlock, thermal/FPS)
- [ ] Optional: Wrap web build with Capacitor (APK/IPA) or begin Unity 6 native ARCore/ARKit Phase 2

## Known Constraints & Issues
- Mobile browsers generally block camera (`getUserMedia`) and gyroscope APIs on insecure `http://` URLs; HTTPS is required on phones.
- iOS Safari requires a direct user tap before requesting motion sensors or unlocking Web Audio.
- Server-side `hit_claim` validates fire rate, ammo, alive state, shot credits, and friendly fire; full line-of-sight geometry verification requires shared physical room coordinates.