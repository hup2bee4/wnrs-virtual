# We're Not Really Strangers — Virtual Edition

A minimalist, theme-accurate web version of **We're Not Really Strangers** built for playing virtually with friends.

## Features
- **3 Complete Editions:** Classic (All Levels), Friends Edition, and Couples Edition.
- **Authentic WNRS Rules:**
  - **Level 1 (Perception), Level 2 (Connection), Level 3 (Reflection)** with the 15-card milestone nudge per level.
  - **Wildcards** shuffled organically into the deck, with built-in countdown timers on timed prompts.
  - **Dig Deeper Card** overlay available anytime (`D` shortcut or dock button).
  - **Final Card & Sealed Notes:** Write a private note at the end of Level 3 and generate a sealed link your friend can unseal after you hang up.
- **Play Virtually with Friends:**
  - **Screen Share:** Open directly and share on FaceTime, Zoom, or Discord.
  - **Synced Room:** Create a 4-letter Room Code so friends on separate devices share the exact same deck and see cards flip live over peer-to-peer WebRTC (or locally across tabs).
- **Late-Night Mood:** Toggle dark-room ambiance from the top right.

## Running Locally
You can open `index.html` directly in any browser (just double-click it!), or run a local server if you prefer:

```bash
npx serve .
```

## Hosting Free to Play with Friends Anywhere
This is a 100% static site (no backend or build step needed). You can deploy it in seconds on:
- **GitHub Pages**
- **Netlify Drop** (drag and drop this folder)
- **Vercel / Cloudflare Pages**

## Customizing Cards
Edit `cards.js` to add, remove, or tweak questions, wildcards, or editions.
