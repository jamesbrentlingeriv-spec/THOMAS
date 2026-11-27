# Sage's Sodor Railway Adventure

An installable **Progressive Web App (PWA)** 3D first-person Three.js railway exploration game built for **Sage** on **mobile (iPhone / Android / iPad)** and **desktop**, featuring Thomas the Tank Engine (`./thomas.glb`), Thomas's real steam whistle (`./whistle.mp3`), 14 personalized Thomas voice lines (`./voices/*.mp3`), and full **offline support** via Service Worker (`./sw.js`).

## Controls

### Mobile / Touch
- **Left Virtual Joystick:** Walk around on foot (360° analog speed) or control Forward / Reverse train throttle while aboard.
- **Swipe Screen:** Look freely in 360° (look down to see Sage's striped shirt, hands, and sneakers!).
- **Button 1 (Green/Blue Action Button):** Context-aware — **BOARD** when near Thomas's coach, **SWITCH** near track/turntable levers, **EXIT** while riding, or **JUMP** on foot.
- **Button 2 (Red `PEEP!` Button):** Blows Thomas's real steam whistle with a burst of steam and makes Thomas talk to Sage!

### Desktop (Keyboard & Mouse)
- `W, A, S, D` — Walk on foot / Forward & Reverse throttle when aboard
- `Mouse` — Look around
- `Spacebar` — Jump (on foot) / Steam brake (aboard)
- `E` — Board / Exit train & pull track switches
- `H` — Blow Thomas's whistle
- `T` — Talk to Thomas

## Deploying to GitHub & Vercel

1. **Push to GitHub:**
   ```bash
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
2. **Deploy on Vercel:**
   - Go to [vercel.com/new](https://vercel.com/new) and import your GitHub repository.
   - Leave default settings (`vercel.json` automatically configures static serving + `.glb` and `.mp3` headers with zero build step) and click **Deploy**.
