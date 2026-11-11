# Badge Completer

<div align="center">

[![GitHub](https://img.shields.io/badge/GitHub-Woobb1e-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Woobb1e)
[![Discord](https://img.shields.io/badge/Discord-Join%20Server-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/GBUZU7saue)

</div>

A userscript for the **Discord desktop app** that farms the Game Time, Game Variety, and Streaming profile badges by sending game-session data through the same analytics pipeline the Discord client uses. Built by **woobbie**.

---

## What It Farms

| Badge            | How                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| **Game Time**    | Backdated play sessions posted in chunks toward your target (tiers: 1h → 5,000h). 300h runs in seconds. |
| **Game Variety** | Sessions across up to 100 detectable games (tiers: 2 → 100 games).                                      |
| **Streaming**    | Attaches to your real live stream and claims hours against the genuine session.                         |

---

## How to Run

1. In Discord, enable **Settings → Privacy & Safety → Use data to personalize my Discord experience** — without this, the pipeline ignores all events.
2. Open `%appdata%\discord\settings.json`, add the line below, save, and restart Discord:

   ```json
   "DANGEROUS_ENABLE_DEVTOOLS_ONLY_ENABLE_IF_YOU_KNOW_WHAT_YOURE_DOING": true
   ```

3. Press **Ctrl + Shift + I** to open the console, type `allow pasting`, and press Enter.
4. Paste the full contents of `badge_completer.js` and press Enter.
5. A panel appears in the top-right corner — set a target and press **TIME**, **VARIETY**, or **STREAM**.

**Streaming requirement:** you must be live — join a voice channel, press Go Live, and have at least one viewer watching (an alt account works).

---

## Notes

- Badges do **not** update instantly — Discord processes the data on a nightly pass, so expect progress within ~24 hours.
- For the Streaming badge, the default claim rate (10h per minute) is conservative. Test with a small target first; if the badge registers after the nightly pass, raise `STREAM_HOURS_PER_TICK` in the config.

---

## Disclaimer

This script automates badge progression, which conflicts with the Discord Terms of Service. Provided for educational purposes only. Use at your own risk.

---

## Sources

- [BadgeFarmer](https://github.com/aboveproof/BadgeFarmer) by aboveproof.
- [discord-quest-auto-completer](https://github.com/power0matin/discord-quest-auto-completer) by power0matin.

---
