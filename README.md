# Badge Completer


---

## What It Farms

| Badge            | How                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| **Game Time**    | Backdated play sessions posted in chunks toward your target (tiers: 1h → 5,000h). 300h runs in seconds. |
| **Game Variety** | Sessions across up to 100 detectable games (tiers: 2 → 100 games).                                      |

---

## How to Run

1. In Discord, enable **Settings → Privacy & Safety → Use data to personalize my Discord experience** - without this, the pipeline ignores all events.
2. Open `%appdata%\discord\settings.json`, add the line below, save, and restart Discord:

   ```json
   "DANGEROUS_ENABLE_DEVTOOLS_ONLY_ENABLE_IF_YOU_KNOW_WHAT_YOURE_DOING": true
   ```

3. Press **Ctrl + Shift + I** to open the console, type `allow pasting`, and press Enter.
4. Paste the full contents of `badge_completer.js` and press Enter.
---

## Notes

- Badges do **not** update instantly - Discord processes the data on a nightly pass, so expect progress within ~24 hours.

---

## Disclaimer

This script for educational purposes only. Use at your own risk.

---

## Sources

- [BadgeFarmer](https://github.com/aboveproof/BadgeFarmer) by aboveproof.
- [discord-quest-auto-completer](https://github.com/power0matin/discord-quest-auto-completer) by power0matin.

---
