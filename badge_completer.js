/*
 * BadgeCompleter — Discord Game Time & Game Variety badge farmer
 * Author: woobbie — https://github.com/Woobb1e
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Mechanism derived from aboveproof/BadgeFarmer (GPL-3.0-or-later),
 * https://github.com/aboveproof/BadgeFarmer — the /science event schemas,
 * analytics-token flow and chunked backdated-session strategy follow that
 * project's documented approach. This file is therefore released under
 * GPL-3.0-or-later as well.
 *
 * How it works:
 *   Discord's desktop client reports detected games via `launch_game` and
 *   `running_game_heartbeat` events on the /science analytics endpoint.
 *   The badge pipeline ingests those events nightly and adds the durations
 *   to your Game Time / Game Variety badge totals.
 *
 *   This script:
 *     1. Loads Discord's public detectable-games catalog (~25k titles).
 *     2. Posts realistic launch + heartbeat sessions for those games,
 *        paced and chunked the same way a genuine play session would be.
 *     3. Shows live credited totals in a small glass dashboard.
 *
 *   Discord processes analytics nightly, so expect badges to level up
 *   within ~24 hours of a run.
 *
 * Requirements:
 *   - Discord DESKTOP app (game tracking is desktop-only).
 *   - User Settings > Privacy & Safety > "Use data to personalize my
 *     Discord experience" must be ON or the pipeline ignores events.
 *
 * Run it the same way as quest_completer.js: paste into the Discord
 * desktop console (Ctrl + Shift + I).
 */

(async () => {
  "use strict";

  /* ── config (safe for users to edit) ────────────────────────── */

  const CONFIG = {
    NAME: "BadgeCompleter",
    VERSION: "v1.2.0",
    THEME: "#5865F2",
    SUCCESS: "#3BA55C",
    WARN: "#faa61a",
    ERR: "#f04747",

    /* farmer pacing */
    REQUEST_DELAY_MS: 600,
    RETRY_DELAY_MS: 3000,
    MAX_FAILED_BURSTS: 5,
    MAX_RETRIES: 3,

    /* session shaping */
    DEFAULT_CHUNK_HOURS: 24,
    MAX_CHUNK_HOURS: 500,
    DEFAULT_VARIETY_MINUTES: 2,
    DEFAULT_VARIETY_GAMES: 100,
    MAX_VARIETY_GAMES: 100,
    MAX_TIME_HOURS: 1000000,

    MIN_DURATION_MS: 60 * 1000,
    MAX_BACKDATE_MS: 24 * 60 * 60 * 1000,
    TOKEN_MAX_AGE: 12 * 60 * 60 * 1000,

    MAX_LOG_ITEMS: 60,
  };

  /* ── internal system limits (DO NOT EDIT) ───────────────────── */

  const SYS = Object.freeze({
    REQUEST_TIMEOUT: 20 * 1000,
    IS_DESKTOP:
      typeof window.DiscordNative !== "undefined",
  });

  /* mutable runtime state */
  const RUNTIME = {
    running: true,
    cleanups: new Set(),
    sleepTimers: new Map(),
  };

  /* ── small utils ────────────────────────────────────────────── */

  const sleep = (ms) =>
    new Promise(
      (resolve) => {
        if (
          ms > 0 &&
          RUNTIME.running
        ) {
          const id = setTimeout(
            () => {
              RUNTIME.sleepTimers.delete(
                id,
              );

              resolve();
            },
            ms,
          );

          RUNTIME.sleepTimers.set(
            id,
            resolve,
          );
        } else {
          resolve();
        }
      },
    );

  const wakeAll = () => {
    for (const wake of [
      ...RUNTIME.sleepTimers.values(),
    ]) {
      try {
        wake();
      } catch (_) {}
    }

    RUNTIME.sleepTimers.clear();
  };

  const rnd = (min, max) =>
    Math.floor(
      Math.random() * (max - min + 1),
    ) + min;

  const esc = (text) =>
    String(text ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );

  const fmtHours = (ms) => {
    const hours = ms / 3_600_000;

    return hours >= 10
      ? Math.round(hours).toLocaleString()
      : hours.toFixed(1);
  };

  async function withTimeout(
    promise,
    ms,
    label,
  ) {
    let timer;

    const timeout = new Promise(
      (_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `${label} timed out after ${Math.round(
                  ms / 1000,
                )}s`,
              ),
            ),
          ms,
        );
      },
    );

    try {
      return await Promise.race(
        [promise, timeout],
      );
    } finally {
      clearTimeout(timer);
    }
  }

  function shuffled(items) {
    const pool = [...items];

    for (
      let index = pool.length - 1;
      index > 0;
      index--
    ) {
      const picked = Math.floor(
        Math.random() * (index + 1),
      );

      [pool[index], pool[picked]] = [
        pool[picked],
        pool[index],
      ];
    }

    return pool;
  }

  /* ── audio cue ──────────────────────────────────────────────── */

  const Sound = {
    _ctx: null,

    play(type) {
      try {
        const Ctx =
          window.AudioContext ||
          window.webkitAudioContext;

        if (!Ctx) return;

        if (
          !this._ctx ||
          this._ctx.state === "closed"
        ) {
          this._ctx = new Ctx();
        }

        const ctx = this._ctx;
        const o = ctx.createOscillator();
        const g = ctx.createGain();

        o.connect(g);
        g.connect(ctx.destination);
        o.type = "sine";

        const t0 = ctx.currentTime;

        if (type === "done") {
          o.frequency.setValueAtTime(
            523.25,
            t0,
          );

          o.frequency.setValueAtTime(
            659.25,
            t0 + 0.12,
          );

          o.frequency.setValueAtTime(
            783.99,
            t0 + 0.24,
          );

          g.gain.setValueAtTime(
            0.55,
            t0,
          );

          g.gain.exponentialRampToValueAtTime(
            0.001,
            t0 + 0.55,
          );

          o.start(t0);
          o.stop(t0 + 0.6);
        } else {
          o.frequency.value = 880;

          g.gain.setValueAtTime(
            0.45,
            t0,
          );

          g.gain.exponentialRampToValueAtTime(
            0.001,
            t0 + 0.18,
          );

          o.start(t0);
          o.stop(t0 + 0.2);
        }
      } catch (_) {}
    },
  };

  /* ── icons ──────────────────────────────────────────────────── */

  const ICONS = {
    STOP: `<svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor"><rect x="1" y="1" width="8" height="8" rx="1.5"/></svg>`,

    TROPHY: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M18 2H6v2H3v3c0 2.6 1.9 4.4 4.4 4.9A6 6 0 0 0 11 15.9V19H8v3h8v-3h-3v-3.1a6 6 0 0 0 3.6-3.99C19.1 11.4 21 9.6 21 7V4h-3V2zM5 7V6h1v3.8A2.7 2.7 0 0 1 5 7zm14 0a2.7 2.7 0 0 1-1 2.8V6h1v1z"/></svg>`,

    GITHUB: `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>`,

    DISCORD: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>`,
  };

  /* log category tags → padded bracket labels */

  const LOG_TAGS = {
    System: ["SYS", "tag-sys"],
    Time: ["TIME", "tag-time"],
    Variety: ["VAR", "tag-var"],
    Catalog: ["CAT", "tag-cat"],
    Farmer: ["FARM", "tag-farm"],
    Network: ["NET", "tag-net"],
  };

  /* ── logger / UI ────────────────────────────────────────────── */

  const Logger = {
    root: null,
    bubble: null,
    keyHandler: null,
    dragging: null,

    init() {
      this.root =
        document.getElementById(
          "bc-ui",
        ) ?? document.createElement("div");

      this.root.id = "bc-ui";

      if (this.root.dataset.built) {
        return;
      }

      this.root.innerHTML = `
        <style>
            #bc-ui,
            #bc-bubble {
              --bc-bg: #313338;
              --bc-elev: #2b2d31;
              --bc-deep: #1e1f22;
              --bc-line: rgba(255, 255, 255, .06);
              --bc-text: #dbdee1;
              --bc-muted: #949ba4;
              --bc-accent: #5865f2;
              font-family: 'gg sans', 'Noto Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            }

            #bc-ui {
              position: fixed;
              top: 32px;
              right: 20px;
              width: 380px;
              max-height: 78vh;
              display: flex;
              flex-direction: column;
              overflow: hidden;
              z-index: 1002;

              background: var(--bc-bg);
              color: var(--bc-text);
              border: 1px solid rgba(0, 0, 0, .4);
              border-radius: 8px;
              box-shadow: 0 8px 16px rgba(0, 0, 0, .24);

              animation: bcIn .15s ease both;
              user-select: none;
            }

            @keyframes bcIn {
              from { opacity: 0; }
              to { opacity: 1; }
            }

            #bc-head {
              flex: 0 0 48px;
              height: 48px;
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 8px;
              padding: 0 12px 0 16px;
              border-bottom: 1px solid var(--bc-line);
              cursor: grab;
              transition: background .15s ease;
            }

            #bc-head.dragging {
              cursor: grabbing;
              background: rgba(88, 101, 242, .08);
            }

            #bc-title {
              display: flex;
              align-items: center;
              gap: 8px;
              font-size: 15px;
              font-weight: 600;
              line-height: 1;
              color: #f2f3f5;
              white-space: nowrap;
            }

            #bc-title svg {
              color: var(--bc-accent);
            }

            .title-stack {
              display: flex;
              flex-direction: column;
              justify-content: center;
              gap: 3px;
              min-width: 0;
            }

            .title-credit {
              padding-left: 1px;
              font-size: 10px;
              font-weight: 500;
              line-height: 1;
              color: var(--bc-muted);
              white-space: nowrap;
            }

            .title-credit span {
              color: #dbdee1;
            }

            .version-badge {
              padding: 2px 6px;
              border-radius: 3px;
              background: var(--bc-elev);
              font-size: 10px;
              font-weight: 600;
              line-height: 1.4;
              color: var(--bc-muted);
              white-space: nowrap;
            }

            #bc-controls {
              display: flex;
              align-items: center;
              gap: 8px;
            }

            .ctrl-btn {
              display: flex;
              align-items: center;
              gap: 5px;
              padding: 6px 10px;
              border: none;
              border-radius: 4px;
              background: var(--bc-elev);
              font-size: 11px;
              font-weight: 600;
              color: #b5bac1;
              cursor: pointer;
              transition: background .15s ease, color .15s ease;
            }

            .ctrl-btn:hover {
              background: #35373c;
              color: #fff;
            }

            .ctrl-stop {
              color: #f23f43;
              background: rgba(242, 63, 67, .1);
            }

            .ctrl-stop:hover {
              background: rgba(242, 63, 67, .2);
              color: #f23f43;
            }

            #bc-body {
              flex: 1 1 auto;
              min-height: 0;
              overflow-y: auto;
              display: flex;
              flex-direction: column;
              gap: 12px;
              padding: 14px 16px;
            }

            #bc-ui ::-webkit-scrollbar {
              width: 8px;
            }

            #bc-ui ::-webkit-scrollbar-track {
              background: transparent;
            }

            #bc-ui ::-webkit-scrollbar-thumb {
              background: #1a1b1e;
              border-radius: 4px;
            }

            .bc-note {
              padding: 10px 12px;
              border-radius: 8px;
              background: var(--bc-elev);
              font-size: 11px;
              font-weight: 500;
              line-height: 1.5;
              color: #b5bac1;
            }

            .bc-note strong {
              color: #f2f3f5;
              font-weight: 600;
            }

            .bc-stats {
              display: grid;
              grid-template-columns: 1fr 1fr;
              gap: 8px;
            }

            .bc-stat {
              box-sizing: border-box;
              height: 78px;
              padding: 10px 12px;
              border-radius: 8px;
              background: var(--bc-elev);
              overflow: hidden;
            }

            .bc-stat-label {
              display: flex;
              align-items: center;
              gap: 6px;
              font-size: 10px;
              font-weight: 700;
              text-transform: uppercase;
              color: var(--bc-muted);
            }

            .bc-stat-value {
              margin-top: 6px;
              height: 24px;
              line-height: 24px;
              font-size: 18px;
              font-weight: 700;
              color: #f2f3f5;
              font-variant-numeric: tabular-nums;
            }

            .bc-stat-sub {
              margin-top: 2px;
              height: 14px;
              line-height: 14px;
              font-size: 10px;
              font-weight: 500;
              color: var(--bc-muted);
              white-space: nowrap;
              overflow: hidden;
              text-overflow: ellipsis;
            }

            .bc-controls {
              display: flex;
              flex-direction: column;
              gap: 8px;
            }

            .bc-row {
              box-sizing: border-box;
              height: 44px;
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 10px;
              padding: 0 12px;
              border-radius: 8px;
              background: var(--bc-elev);
            }

            .bc-row-label {
              font-size: 12px;
              font-weight: 500;
              color: var(--bc-text);
            }

            .bc-row input {
              box-sizing: border-box;
              width: 92px;
              height: 32px;
              padding: 0 8px;
              border: 1px solid transparent;
              border-radius: 4px;
              background: var(--bc-deep);
              color: #f2f3f5;
              font-size: 14px;
              font-weight: 600;
              text-align: center;
              outline: none;
              font-family: inherit;
              font-variant-numeric: tabular-nums;
              transition: border-color .15s ease;
            }

            .bc-row input:focus {
              border-color: var(--bc-accent);
            }

            .bc-row input::-webkit-outer-spin-button,
            .bc-row input::-webkit-inner-spin-button {
              -webkit-appearance: none;
              margin: 0;
            }

            .bc-actions {
              display: flex;
              gap: 8px;
            }

            .bc-btn {
              flex: 1;
              box-sizing: border-box;
              height: 40px;
              display: flex;
              align-items: center;
              justify-content: center;
              gap: 7px;
              padding: 0 12px;
              border: none;
              border-radius: 8px;
              font-size: 13px;
              font-weight: 600;
              cursor: pointer;
              font-family: inherit;
              color: #fff;
              transition: background .15s ease, opacity .15s ease;
            }

            .bc-btn.time {
              background: var(--bc-accent);
            }

            .bc-btn.time:hover:not(:disabled) {
              background: #4752c4;
            }

            .bc-btn.variety {
              background: #248046;
            }

            .bc-btn.variety:hover:not(:disabled) {
              background: #1a6334;
            }

            .bc-btn:disabled {
              opacity: .5;
              cursor: not-allowed;
            }

            #bc-logs {
              flex: 0 0 172px;
              box-sizing: border-box;
              min-height: 0;
              overflow-y: auto;
              padding: 10px 16px 12px;
              border-top: 1px solid var(--bc-line);
              background: var(--bc-deep);
              font-family: 'JetBrains Mono', 'Fira Code', Consolas, monospace;
              font-size: 10.5px;
              line-height: 1.7;
            }

            #bc-logs::before {
              content: "SYSTEM LOG";
              display: block;
              margin: 0 0 6px;
              padding-bottom: 5px;
              border-bottom: 1px solid var(--bc-line);
              font-size: 9px;
              font-weight: 700;
              letter-spacing: .04em;
              color: var(--bc-muted);
            }

            .log-item {
              display: flex;
              gap: 8px;
              white-space: pre-wrap;
              word-break: break-word;
            }

            .log-ts {
              flex-shrink: 0;
              color: rgba(255, 255, 255, .28);
              font-size: 9.5px;
              line-height: 1.8;
            }

            .log-tag {
              flex-shrink: 0;
              font-weight: 700;
              white-space: pre;
              margin-right: 1px;
            }

            .tag-sys { color: #8ea1e1; }
            .tag-time { color: #23a55a; }
            .tag-var { color: #00a8fc; }
            .tag-cat { color: #f0b232; }
            .tag-farm { color: #b5bac1; }
            .tag-net { color: #faa61a; }

            .log-msg {
              flex: 1 1 auto;
              min-width: 0;
            }

            .log-count {
              flex: 0 0 auto;
              margin-top: 2px;
              padding: 1px 5px;
              border-radius: 3px;
              background: #35373c;
              font-size: 8px;
              font-weight: 700;
              line-height: 1.6;
              color: #dbdee1;
            }

            .log-divider {
              margin: 5px 0 3px;
              padding-top: 4px;
              border-top: 1px solid var(--bc-line);
              text-align: center;
              font-size: 9px;
              font-weight: 700;
              letter-spacing: .04em;
              color: var(--bc-muted);
            }

            .c-info { color: #b5bac1; }
            .c-success { color: #23a55a; }
            .c-warn { color: #f0b232; }
            .c-err { color: #f23f43; }

            #bc-footer {
              flex: 0 0 36px;
              height: 36px;
              display: flex;
              align-items: stretch;
              gap: 0;
              border-top: 1px solid var(--bc-line);
              background: var(--bc-bg);
            }

            .bc-link {
              flex: 1 1 0;
              display: flex;
              align-items: center;
              justify-content: center;
              gap: 7px;
              font-size: 12px;
              font-weight: 600;
              color: var(--bc-muted);
              text-decoration: none;
              transition: background .15s ease, color .15s ease;
            }

            .bc-link svg {
              width: 14px;
              height: 14px;
              flex: 0 0 auto;
            }

            .bc-link + .bc-link {
              border-left: 1px solid var(--bc-line);
            }

            .bc-link:hover {
              background: rgba(88, 101, 242, .1);
              color: #dbdee1;
            }

            .bc-link:hover svg {
              color: var(--bc-accent);
            }

            #bc-bubble {
              position: fixed;
              top: 32px;
              right: 20px;
              z-index: 1002;
              display: none;
              align-items: center;
              gap: 7px;
              padding: 10px 14px;
              border: 1px solid rgba(0, 0, 0, .4);
              border-radius: 8px;
              background: var(--bc-bg);
              color: #f2f3f5;
              font-size: 13px;
              font-weight: 600;
              cursor: pointer;
              box-shadow: 0 8px 16px rgba(0, 0, 0, .24);
            }

            #bc-bubble.show {
              display: flex;
              animation: bcIn .15s ease both;
            }

            #bc-bubble svg {
              color: var(--bc-accent);
            }

        </style>

        <div id="bc-head">
          <div class="title-stack">
            <span id="bc-title">
              ${ICONS.TROPHY}
              ${CONFIG.NAME}
              <span class="version-badge">
                ${CONFIG.VERSION}
              </span>
            </span>

            <span class="title-credit">
              by <span>woobbie</span>
            </span>
          </div>

          <div id="bc-controls">
            <span
              class="ctrl-btn ctrl-stop"
              id="bc-stop"
              title="Stop script"
            >
              ${ICONS.STOP} STOP
            </span>

            <span
              class="ctrl-btn"
              id="bc-close"
              title="Hide — reopen via the bubble or Shift + ."
            >
              HIDE
            </span>
          </div>
        </div>

        <div id="bc-body">
          <div class="bc-note">
            Requires the <strong>desktop app</strong> and
            <strong>Settings → Privacy &amp; Safety → Use data to personalize
            my Discord experience</strong> turned ON. Badges
            update on Discord's nightly pass (~24h).
          </div>

          <div class="bc-stats">
            <div class="bc-stat">
              <div class="bc-stat-label">
                Game Time
              </div>

              <div
                class="bc-stat-value"
                id="bc-time-value"
              >
                0h
              </div>

              <div
                class="bc-stat-sub"
                id="bc-time-sub"
              >
                idle — not running
              </div>
            </div>

            <div class="bc-stat">
              <div class="bc-stat-label">
                Variety
              </div>

              <div
                class="bc-stat-value"
                id="bc-variety-value"
              >
                0
              </div>

              <div
                class="bc-stat-sub"
                id="bc-variety-sub"
              >
                games credited this run
              </div>
            </div>
          </div>

          <div class="bc-controls">
            <div class="bc-row">
              <span class="bc-row-label">
                Game Time target (hours)
              </span>

              <input
                type="number"
                id="bc-time-target"
                value="300"
                min="1"
              >
            </div>

            <div class="bc-row">
              <span class="bc-row-label">
                Variety games
              </span>

              <input
                type="number"
                id="bc-games"
                value="${CONFIG.DEFAULT_VARIETY_GAMES}"
                min="1"
                max="${CONFIG.MAX_VARIETY_GAMES}"
              >
            </div>

            <div class="bc-row">
              <span class="bc-row-label">
                Minutes per game
              </span>

              <input
                type="number"
                id="bc-minutes"
                value="${CONFIG.DEFAULT_VARIETY_MINUTES}"
                min="1"
                max="60"
              >
            </div>
          </div>

          <div class="bc-actions">
            <button
              type="button"
              class="bc-btn time"
              id="bc-time-btn"
            >
              <span id="bc-time-btn-text">
                TIME
              </span>
            </button>

            <button
              type="button"
              class="bc-btn variety"
              id="bc-variety-btn"
            >
              <span id="bc-variety-btn-text">
                VARIETY
              </span>
            </button>
          </div>
        </div>

        <div id="bc-logs"></div>

        <div id="bc-footer">
          <a
            class="bc-link"
            href="https://github.com/Woobb1e"
            target="_blank"
            rel="noreferrer noopener"
          >
            ${ICONS.GITHUB}
            GitHub
          </a>

          <a
            class="bc-link"
            href="https://discord.gg/GBUZU7saue"
            target="_blank"
            rel="noreferrer noopener"
          >
            ${ICONS.DISCORD}
            Discord
          </a>
        </div>
      `;

      this.root.dataset.built = "1";

      document.body.appendChild(
        this.root,
      );

      /* floating reopen pill (shown when panel is hidden) */

      document
        .getElementById("bc-bubble")
        ?.remove();

      this.bubble =
        document.createElement("div");

      this.bubble.id = "bc-bubble";

      this.bubble.innerHTML = `
        ${ICONS.TROPHY}
        <span>BadgeCompleter</span>
      `;

      this.bubble.addEventListener(
        "click",
        () => this.toggle(),
      );

      document.body.appendChild(
        this.bubble,
      );

      this.bindChrome();
      this.bindControls();
      this.startTicker();
    },

    bindChrome() {
      const head =
        document.getElementById("bc-head");

      let collapsed = false;

      head.addEventListener(
        "dblclick",
        (e) => {
          if (
            e.target.closest(".ctrl-btn")
          ) {
            return;
          }

          collapsed = !collapsed;

          this.root.style.height = collapsed
            ? "50px"
            : "";
        },
      );

      head.addEventListener(
        "mousedown",
        (e) => {
          if (
            e.target.closest(".ctrl-btn")
          ) {
            return;
          }

          head.classList.add("dragging");

          const startX = e.clientX;
          const startY = e.clientY;

          const rect =
            this.root.getBoundingClientRect();

          this.root.style.left =
            `${rect.left}px`;

          this.root.style.top =
            `${rect.top}px`;

          this.root.style.right = "auto";

          e.preventDefault();

          const onMouseMove = (ev) => {
            this.root.style.left =
              `${Math.max(
                0,
                Math.min(
                  window.innerWidth - 100,
                  rect.left + ev.clientX - startX,
                ),
              )}px`;

            this.root.style.top =
              `${Math.max(
                0,
                Math.min(
                  window.innerHeight - 40,
                  rect.top + ev.clientY - startY,
                ),
              )}px`;
          };

          const onMouseUp = () => {
            head.classList.remove(
              "dragging",
            );

            document.removeEventListener(
              "mousemove",
              onMouseMove,
            );

            document.removeEventListener(
              "mouseup",
              onMouseUp,
            );
          };

          document.addEventListener(
            "mousemove",
            onMouseMove,
          );

          document.addEventListener(
            "mouseup",
            onMouseUp,
          );

          this.dragging = onMouseUp;
        },
      );

      document.getElementById(
        "bc-close",
      ).onclick = () => this.toggle();

      document.getElementById(
        "bc-stop",
      ).onclick = () => this.shutdown();

      this.keyHandler = (e) =>
        ((e.code === "Period" &&
          e.shiftKey) ||
          e.key === ">") &&
        this.toggle();

      document.addEventListener(
        "keydown",
        this.keyHandler,
      );

      RUNTIME.cleanups.add(() => {
        document.removeEventListener(
          "keydown",
          this.keyHandler,
        );
      });
    },

    bindControls() {
      /* number fields are type-only: no spinner stepping,
         no arrow keys, no mouse-wheel changes */
      for (const input of document.querySelectorAll(
        '#bc-body input[type="number"]',
      )) {
        input.addEventListener(
          "keydown",
          (e) => {
            if (
              e.key === "ArrowUp" ||
              e.key === "ArrowDown"
            ) {
              e.preventDefault();
            }
          },
        );

        input.addEventListener(
          "wheel",
          (e) => e.preventDefault(),
          { passive: false },
        );
      }

      document.getElementById(
        "bc-time-btn",
      ).onclick = async () => {
        const target = Math.max(
          1,
          Math.floor(
            Number(
              document.getElementById(
                "bc-time-target",
              ).value,
            ) || 300,
          ),
        );

        await Farmer.startGameTime(
          target,
        );
      };

      document.getElementById(
        "bc-variety-btn",
      ).onclick = async () => {
        const games = Math.min(
          CONFIG.MAX_VARIETY_GAMES,
          Math.max(
            1,
            Math.floor(
              Number(
                document.getElementById(
                  "bc-games",
                ).value,
              ) ||
                CONFIG.DEFAULT_VARIETY_GAMES,
            ),
          ),
        );

        const minutes = Math.min(
          60,
          Math.max(
            1,
            Math.floor(
              Number(
                document.getElementById(
                  "bc-minutes",
                ).value,
              ) ||
                CONFIG.DEFAULT_VARIETY_MINUTES,
            ),
          ),
        );

        await Farmer.startVariety(
          games,
          minutes,
        );
      };
    },

    startTicker() {
      this.tickerId = setInterval(() => {
        if (!RUNTIME.running) return;

        const mode = Farmer.mode;

        if (mode === "GAME_TIME") {
          this.setStat(
            "time",
            `${fmtHours(
              Farmer.hoursCreditedMs,
            )}h`,
            `farming ${esc(
              Farmer.activeGameName,
            )}…`,
          );
        } else if (mode === "VARIETY") {
          this.setStat(
            "variety",
            String(Farmer.gamesCredited),
            `next: ${esc(
              Farmer.activeGameName,
            )}…`,
          );
        }
      }, 1000);
    },

    setStat(key, value, sub) {
      const valueEl =
        document.getElementById(
          key === "time"
            ? "bc-time-value"
            : "bc-variety-value",
        );

      const subEl =
        document.getElementById(
          key === "time"
            ? "bc-time-sub"
            : "bc-variety-sub",
        );

      if (valueEl && value != null) {
        valueEl.textContent = value;
      }

      if (subEl && sub != null) {
        subEl.innerHTML = sub;
      }
    },

    setButtons(mode) {
      const timeBtn =
        document.getElementById("bc-time-btn");

      const varietyBtn =
        document.getElementById(
          "bc-variety-btn",
        );

      const timeText =
        document.getElementById(
          "bc-time-btn-text",
        );

      const varietyText =
        document.getElementById(
          "bc-variety-btn-text",
        );

      timeBtn.disabled = mode !== null;
      varietyBtn.disabled = mode !== null;

      timeText.textContent =
        mode === "GAME_TIME"
          ? "FARMING…"
          : "TIME";

      varietyText.textContent =
        mode === "VARIETY"
          ? "FARMING…"
          : "VARIETY";
    },

    log(msg, type = "info") {
      const colors = {
        info: "#b5bcde",
        success: "#4ade80",
        warn: "#fbbf24",
        err: "#f87171",
      };

      const source = String(msg ?? "");

      /* split a leading "[Tag]" so it renders
         as its own aligned bracket token:
         [10:40:11] [TIME  ] message…        */
      let tag = null;
      let body = source;

      const match = source.match(
        /^\[([A-Za-z]+)\]\s*/,
      );

      if (match) {
        const mapped =
          LOG_TAGS[match[1]];

        tag = mapped ?? [
          match[1]
            .toUpperCase()
            .slice(0, 6)
            .padEnd(6, " "),
          "",
        ];

        body = source.slice(match[0].length);
      }

      try {
        const box =
          document.getElementById("bc-logs");

        if (!box) return;

        const key = `${type}|${source}`;

        /* collapse consecutive duplicates
           with a small ×N counter */
        if (
          this._lastEntry &&
          this._lastEntry.key === key
        ) {
          this._lastEntry.count++;

          this._lastEntry.countEl.textContent =
            `×${this._lastEntry.count}`;
        } else {
          const el =
            document.createElement("div");

          el.className = `log-item c-${type}`;

          const time = new Date()
            .toLocaleTimeString()
            .split(" ")[0];

          el.innerHTML = `
            <span class="log-ts">[${time}]</span>

            ${
              tag
                ? `<span class="log-tag ${
                    tag[1]
                  }">[${esc(tag[0])}]</span>`
                : ""
            }

            <span class="log-msg">${esc(body)}</span>

            <span
              class="log-count"
              style="display:none"
            >
              ×1
            </span>
          `;

          box.appendChild(el);

          this._lastEntry = {
            key,
            count: 1,
            countEl: el.querySelector(
              ".log-count",
            ),
          };
        }

        box.scrollTop = box.scrollHeight;

        while (
          box.children.length >
          CONFIG.MAX_LOG_ITEMS
        ) {
          box.firstChild.remove();

          this._lastEntry = null;
        }
      } catch (_) {}

      try {
        console.log(
          `%c[${CONFIG.NAME}]%c ${source}`,
          `color:${CONFIG.THEME};font-weight:bold`,
          `color:${colors[type] ?? colors.info}`,
        );
      } catch (_) {}
    },

    divider(label) {
      try {
        const box =
          document.getElementById("bc-logs");

        if (!box) return;

        const el =
          document.createElement("div");

        el.className = "log-divider";

        el.textContent = label;

        box.appendChild(el);

        box.scrollTop = box.scrollHeight;

        this._lastEntry = null;

        while (
          box.children.length >
          CONFIG.MAX_LOG_ITEMS
        ) {
          box.firstChild.remove();

          this._lastEntry = null;
        }
      } catch (_) {}
    },

    toggle() {
      const hidden =
        this.root.style.display === "none";

      this.root.style.display = hidden
        ? "flex"
        : "none";

      if (this.bubble) {
        this.bubble.classList.toggle(
          "show",
          !hidden,
        );
      }

      if (hidden) this.root.dataset.built = "1";
    },

    shutdown() {
      if (!RUNTIME.running) return;

      RUNTIME.running = false;

      this.log(
        "[System] Stopping BadgeCompleter & cleaning up...",
        "warn",
      );

      Farmer.abort();

      if (this.tickerId) {
        clearInterval(this.tickerId);

        this.tickerId = null;
      }

      for (const cleanupFn of [
        ...RUNTIME.cleanups,
      ]) {
        try {
          cleanupFn();
        } catch (_) {}
      }

      RUNTIME.cleanups.clear();

      this.bubble?.remove();
      this.bubble = null;

      this.root?.remove();
      this.root = null;

      wakeAll();

      this.log(
        "[System] Stopped. Safe to close the console.",
        "info",
      );

      console.log(
        `%c[${CONFIG.NAME}]%c stopped & cleaned up.`,
        "color:#5865F2;font-weight:bold",
        "color:inherit",
      );
    },
  };

  /* ── webpack module discovery ───────────────────────────────── */

  const Mods = {
    API: null,
    Dispatcher: null,
    RunningGameStore: null,
    SuperProps: null,
  };

  function discoverMods() {
    if (
      typeof webpackChunkdiscord_app ===
      "undefined"
    ) {
      throw new Error(
        "Webpack chunk not found — is this running inside the Discord desktop app?",
      );
    }

    let req;

    webpackChunkdiscord_app.push([
      [Symbol()],
      {},
      (r) => {
        const cur = Object.keys(
          req?.c || {},
        ).length;

        const incoming = Object.keys(
          r?.c || {},
        ).length;

        if (incoming > cur) {
          req = r;
        }
      },
    ]);

    webpackChunkdiscord_app.pop();

    if (!req?.c) {
      throw new Error(
        "Module registry not available — Discord build incompatible",
      );
    }

    const modules = Object.values(req.c);

    function findStore(storeName) {
      for (const m of modules) {
        try {
          const exp = m?.exports;

          if (
            !exp ||
            typeof exp !== "object"
          ) {
            continue;
          }

          for (const key of Object.keys(
            exp,
          )) {
            const prop = exp[key];

            if (
              prop &&
              typeof prop === "object" &&
              prop.__proto__?.constructor
                ?.displayName === storeName
            ) {
              return prop;
            }
          }
        } catch (_) {}
      }

      return undefined;
    }

    function findDispatcher() {
      for (const m of modules) {
        try {
          const exp = m?.exports;

          if (
            !exp ||
            typeof exp !== "object"
          ) {
            continue;
          }

          for (const key of Object.keys(
            exp,
          )) {
            const prop = exp[key];

            if (
              prop &&
              prop._subscriptions &&
              typeof prop.subscribe ===
                "function" &&
              typeof prop.dispatch ===
                "function" &&
              typeof prop.__proto__
                ?.flushWaitQueue === "function"
            ) {
              return prop;
            }
          }
        } catch (_) {}
      }

      return undefined;
    }

    function findAPI() {
      for (const m of modules) {
        try {
          const exp = m?.exports;

          if (
            !exp ||
            typeof exp !== "object"
          ) {
            continue;
          }

          for (const key of Object.keys(
            exp,
          )) {
            const prop = exp[key];

            if (
              prop &&
              typeof prop.get === "function" &&
              typeof prop.post === "function" &&
              typeof prop.del === "function" &&
              !prop._dispatcher
            ) {
              return prop;
            }
          }
        } catch (_) {}
      }

      return undefined;
    }

    function findSuperProps() {
      for (const m of modules) {
        try {
          const exp = m?.exports;

          if (
            !exp ||
            typeof exp !== "object"
          ) {
            continue;
          }

          for (const key of Object.keys(
            exp,
          )) {
            const prop = exp[key];

            if (
              prop &&
              typeof prop.getSuperProperties ===
                "function"
            ) {
              return prop;
            }
          }
        } catch (_) {}
      }

      return undefined;
    }

    Mods.API = findAPI();
    Mods.Dispatcher = findDispatcher();
    Mods.RunningGameStore =
      findStore("RunningGameStore");
    Mods.SuperProps = findSuperProps();

    if (!Mods.API) {
      throw new Error(
        "REST API module not found — Discord build incompatible",
      );
    }
  }

  /* ── science endpoint layer ─────────────────────────────────── */

  const Science = {
    _token: "",
    _tokenAt: 0,
    sequence: Math.floor(
      Math.random() * 100_000,
    ),

    _fingerprints: new Map(),

    async getAnalyticsToken() {
      if (
        this._token &&
        Date.now() - this._tokenAt <
          CONFIG.TOKEN_MAX_AGE
      ) {
        return this._token;
      }

      const res = await withTimeout(
        Mods.API.get({
          url: "/users/@me",
          query: {
            with_analytics_token: true,
          },
        }),
        SYS.REQUEST_TIMEOUT,
        "GET analytics token",
      );

      const token =
        res?.body?.analytics_token;

      if (typeof token !== "string") {
        throw new Error(
          "Discord returned no analytics_token",
        );
      }

      this._token = token;
      this._tokenAt = Date.now();

      return this._token;
    },

    clientSession() {
      let properties = {};

      try {
        properties =
          Mods.SuperProps?.getSuperProperties() ??
          {};
      } catch (_) {}

      return {
        heartbeatSession:
          properties.client_heartbeat_session_id ??
          (globalThis.crypto?.randomUUID?.() ??
            `bc-${Date.now()}-${rnd(1000, 9999)}`),
        launchSignature:
          properties.launch_signature ??
          (globalThis.crypto?.randomUUID?.() ??
            `bc-launch-${Date.now()}`),
        locale:
          properties.system_locale ?? "en-US",
      };
    },

    uuid() {
      return (
        globalThis.crypto?.randomUUID?.() ??
        `bc-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2)}` +
        `-${rnd(1000, 9999)}`
      );
    },

    fingerprintFor(gameId) {
      const known =
        this._fingerprints.get(gameId);

      if (known != null) return known;

      let detected = [];

      try {
        detected = [
          ...Mods.RunningGameStore.getRunningGames(),
          ...Mods.RunningGameStore.getGamesSeen(
            true,
          ),
        ];
      } catch (_) {}

      const fingerprint =
        detected.find(
          (game) =>
            game?.id === gameId &&
            game?.executableFingerprint,
        )?.executableFingerprint ?? "";

      if (fingerprint !== "") {
        this._fingerprints.set(
          gameId,
          fingerprint,
        );
      }

      return fingerprint;
    },

    buildLaunch(game, fingerprint, at) {
      const {
        heartbeatSession,
        launchSignature,
        locale,
      } = this.clientSession();

      const properties = {
        client_track_timestamp: at,
        client_heartbeat_session_id:
          heartbeatSession,
        event_sequence_number:
          ++this.sequence,
        game: game.name,
        game_id: game.id,
        verified: true,
        elevated: false,
        is_launcher: false,
        game_platform: "desktop",
        detection_method: "verified_game",
        is_overlay_enabled: false,
        is_overlay_game_enabled: true,
        is_overlay_game_source:
          "OOP_DEFAULT_DATABASE",
        fullscreen_type: "UNKNOWN",
        hardware_display_count: 1,
        overlay_method: "Disabled",
        activity_status_enabled: true,
        activity_status_shared_guilds: [],
        current_user_status: "online",
        game_detection_enabled: true,
        executable_path: game.exeName,
        voice_channel_id: null,
        voice_channel_type: null,
        voice_channel_bitrate: null,
        voice_channel_guild_id: null,
        hidden_by_distributor: false,
        game_metadata: null,
        client_performance_cpu: null,
        client_performance_memory: null,
        cpu_core_count: null,
        accessibility_features: 0,
        rendered_locale: locale,
        launch_signature: launchSignature,
        client_rtc_state: null,
        client_app_state: "focused",
        client_send_timestamp: at,
      };

      if (fingerprint !== "") {
        properties.executable_fingerprint =
          fingerprint;
      }

      return {
        type: "launch_game",
        properties,
      };
    },

    buildHeartbeat(
      game,
      durationMs,
      gameSessionId,
      initial,
      at,
    ) {
      const {
        heartbeatSession,
        launchSignature,
      } = this.clientSession();

      return {
        type: "running_game_heartbeat",
        properties: {
          client_track_timestamp: at,
          client_heartbeat_session_id:
            heartbeatSession,
          event_sequence_number:
            ++this.sequence,
          game_id: game.id,
          game_name: game.name,
          game_metadata: null,
          game_executable: game.exeName,
          game_detection_enabled: true,
          initial_heartbeat: initial,
          final_heartbeat: !initial,
          game_session_id: gameSessionId,
          duration_tracked_ms: Math.floor(
            durationMs,
          ),
          rtc_connection_id: null,
          media_session_id: null,
          launch_signature: launchSignature,
          client_app_state: "focused",
          client_send_timestamp: at,
        },
      };
    },

    async creditPlaytime(
      game,
      durationMs,
      startedAt,
    ) {
      const duration = Math.floor(
        durationMs,
      );

      if (duration < CONFIG.MIN_DURATION_MS) {
        return;
      }

      const token =
        await this.getAnalyticsToken();

      const gameSessionId = this.uuid();

      const now = Date.now();

      const start = Math.max(
        startedAt ?? now - duration,
        now - CONFIG.MAX_BACKDATE_MS,
      );

      const fingerprint =
        this.fingerprintFor(game.id);

      await withTimeout(
        Mods.API.post({
          url: "/science",
          body: {
            token,
            events: [
              this.buildHeartbeat(
                game,
                0,
                gameSessionId,
                true,
                start,
              ),

              this.buildLaunch(
                game,
                fingerprint,
                start,
              ),

              this.buildHeartbeat(
                game,
                duration,
                gameSessionId,
                false,
                start + duration,
              ),
            ],
          },
        }),
        SYS.REQUEST_TIMEOUT,
        "POST /science",
      );
    },
  };

  /* ── detectable games catalog ───────────────────────────────── */

  const Catalog = {
    games: [],

    executableFor(app) {
      const executables =
        app.executables ?? [];

      const executable =
        executables.find(
          (entry) =>
            entry.os === "win32" &&
            entry.is_launcher !== true,
        ) ??
        executables.find(
          (entry) => entry.os === "win32",
        ) ??
        executables[0];

      return (
        executable?.name
          .replace(/^>/, "")
          .replace(/^.*[\\/]/, "") ??
        `${app.name}.exe`
      );
    },

    async load() {
      const res = await withTimeout(
        Mods.API.get({
          url: "/applications/detectable",
        }),
        SYS.REQUEST_TIMEOUT,
        "GET detectable games",
      );

      const list = Array.isArray(res?.body)
        ? res.body
        : [];

      this.games = list
        .filter(
          (app) =>
            app?.id && app?.name,
        )
        .map((app) => ({
          id: String(app.id),
          name: app.name,
          exeName: this.executableFor(app),
        }));

      return this.games.length;
    },
  };

  /* ── farmer engine ──────────────────────────────────────────── */

  const Farmer = {
    mode: null,
    activeGameName: "—",
    gamesCredited: 0,
    hoursCreditedMs: 0,
    abortToken: 0,
    cursor: 0,

    showGame(game) {
      this.activeGameName = game.name;

      Logger.setStat(
        "time",
        `${fmtHours(this.hoursCreditedMs)}h`,
        `farming ${esc(game.name)}…`,
      );

      try {
        Mods.Dispatcher?.dispatch({
          type: "RUNNING_GAME_SET_DEBUG_GAME",
          game: {
            id: game.id,
            name: game.name,
            exeName: game.exeName,
            exePath: `c:/program files/${game.name
              .replace(/[<>:"/\\|?*]/g, "")
              .toLowerCase()}/${game.exeName}`,
            cmdLine: `c:/program files/${game.name
              .replace(/[<>:"/\\|?*]/g, "")
              .toLowerCase()}/${game.exeName}`,
            processName: game.name,
            pid: rnd(10_000, 50_000),
            pidPath: [rnd(10_000, 50_000)],
            start: Date.now(),
            lastFocused: Math.floor(
              Date.now() / 1000,
            ),
            lastLaunched: Date.now(),
            nativeProcessObserverId: -1,
            hidden: false,
            isLauncher: false,
            elevated: false,
            sandboxed: false,
          },
        });
      } catch (_) {}
    },

    clearGame() {
      this.activeGameName = "—";

      try {
        Mods.Dispatcher?.dispatch({
          type: "RUNNING_GAME_SET_DEBUG_GAME",
          game: null,
        });
      } catch (_) {}
    },

    nextSlot(durationMs) {
      const end = this.cursor;

      const start = end - durationMs;

      this.cursor = start;

      return start;
    },

    async withRetry(label, action) {
      for (
        let attempt = 0;
        attempt < CONFIG.MAX_RETRIES &&
        RUNTIME.running;
        attempt++
      ) {
        try {
          await action();

          return true;
        } catch (e) {
          Logger.log(
            `${label} failed (attempt ${
              attempt + 1
            }/${CONFIG.MAX_RETRIES}): ${
              e?.message ?? e
            }`,
            "warn",
          );

          if (
            attempt <
            CONFIG.MAX_RETRIES - 1
          ) {
            await sleep(
              CONFIG.RETRY_DELAY_MS,
            );
          }
        }
      }

      return false;
    },

    async runGameTime(
      game,
      targetHours,
    ) {
      let creditedMs = 0;

      let failedBursts = 0;

      const chunkMs =
        Math.min(
          CONFIG.MAX_CHUNK_HOURS,
          Math.max(
            1,
            CONFIG.DEFAULT_CHUNK_HOURS,
          ),
        ) *
        3_600_000;

      const targetMs =
        targetHours * 3_600_000;

      while (
        RUNTIME.running &&
        creditedMs < targetMs
      ) {
        const chunk = Math.min(
          chunkMs,
          targetMs - creditedMs,
        );

        const start =
          this.nextSlot(chunk);

        const ok = await this.withRetry(
          `Game time chunk (${fmtHours(chunk)}h of ${game.name})`,
          () =>
            Science.creditPlaytime(
              game,
              chunk,
              start,
            ),
        );

        if (!ok) {
          if (
            ++failedBursts >=
            CONFIG.MAX_FAILED_BURSTS
          ) {
            Logger.log(
              "[Farmer] Stopped after repeated failures.",
              "err",
            );

            return;
          }

          continue;
        }

        failedBursts = 0;

        creditedMs += chunk;

        this.hoursCreditedMs = creditedMs;

        Logger.log(
          `[Time] +${fmtHours(chunk)}h → ${game.name} (total ${fmtHours(
            creditedMs,
          )}h)`,
          "success",
        );

        await sleep(
          CONFIG.REQUEST_DELAY_MS,
        );
      }
    },

    async runVariety(
      games,
      minutesPerGame,
    ) {
      let failedBursts = 0;

      const minutesMs =
        minutesPerGame * 60_000;

      for (const game of games) {
        if (!RUNTIME.running) return;

        this.showGame(game);

        const start = this.nextSlot(
          minutesMs,
        );

        const ok = await this.withRetry(
          `Variety session (${game.name})`,
          () =>
            Science.creditPlaytime(
              game,
              minutesMs,
              start,
            ),
        );

        if (!ok) {
          if (
            ++failedBursts >=
            CONFIG.MAX_FAILED_BURSTS
          ) {
            Logger.log(
              "[Farmer] Stopped after repeated failures.",
              "err",
            );

            return;
          }

          continue;
        }

        failedBursts = 0;

        this.gamesCredited++;

        Logger.log(
          `[Variety] ${this.gamesCredited}/${
            games.length
          } → ${game.name}`,
          "success",
        );

        Logger.setStat(
          "variety",
          String(this.gamesCredited),
          `next: ${esc(
            games[
              this.gamesCredited
            ]?.name ?? "—",
          )}`,
        );

        await sleep(
          CONFIG.REQUEST_DELAY_MS,
        );
      }
    },

    async startGameTime(targetHours) {
      if (this.mode) {
        Logger.log(
          "[Farmer] Already running.",
          "warn",
        );

        return;
      }

      if (!Catalog.games.length) {
        Logger.log(
          "[Catalog] No games loaded yet — wait for initialization.",
          "err",
        );

        return;
      }

      this.mode = "GAME_TIME";
      this.gamesCredited = 0;
      this.hoursCreditedMs = 0;
      this.cursor = Date.now();

      Logger.setButtons("GAME_TIME");

      Logger.divider(
        `TIME FARM — TARGET ${targetHours.toLocaleString()}H`,
      );

      Logger.log(
        `[Time] Starting Game Time farm — target ${targetHours.toLocaleString()}h on "${esc(
          Catalog.games[0].name,
        )}".`,
        "info",
      );

      try {
        await this.runGameTime(
          Catalog.games[0],
          targetHours,
        );

        if (RUNTIME.running) {
          Logger.log(
            `[Time] Done — ${fmtHours(
              this.hoursCreditedMs,
            )}h credited. Badge levels up on Discord's next nightly pass (≤24h).`,
            "success",
          );

          Sound.play("done");
        }
      } finally {
        this.finish();
      }
    },

    async startVariety(
      games,
      minutesPerGame,
    ) {
      if (this.mode) {
        Logger.log(
          "[Farmer] Already running.",
          "warn",
        );

        return;
      }

      if (!Catalog.games.length) {
        Logger.log(
          "[Catalog] No games loaded yet — wait for initialization.",
          "err",
        );

        return;
      }

      const list = shuffled(
        Catalog.games,
      ).slice(0, games);

      this.mode = "VARIETY";
      this.gamesCredited = 0;
      this.hoursCreditedMs = 0;
      this.cursor = Date.now();

      Logger.setButtons("VARIETY");

      Logger.divider(
        `VARIETY FARM — ${list.length} GAMES × ${minutesPerGame}M`,
      );

      Logger.log(
        `[Variety] Starting Variety farm — ${list.length} games × ${minutesPerGame}m each.`,
        "info",
      );

      try {
        await this.runVariety(
          list,
          minutesPerGame,
        );

        if (RUNTIME.running) {
          Logger.log(
            `[Variety] Done — ${this.gamesCredited} games credited. Badge levels up on Discord's next nightly pass (≤24h).`,
            "success",
          );

          Sound.play("done");
        }
      } finally {
        this.finish();
      }
    },

    finish() {
      this.mode = null;

      this.clearGame();

      Logger.setButtons(null);

      Logger.setStat(
        "time",
        `${fmtHours(this.hoursCreditedMs)}h`,
        "done — waiting",
      );

      Logger.setStat(
        "variety",
        String(this.gamesCredited),
        "games credited this run",
      );
    },

    abort() {
      this.abortToken++;
      this.clearGame();
      wakeAll();
    },
  };

  /* ── test hook (preview harnesses) ──────────────────────────── */

  if (globalThis.__BADGECOMPLETER_TEST__) {
    globalThis.__BadgeCompleterHooks = {
      CONFIG,
      SYS,
      RUNTIME,
      Logger,
      Farmer,
      Catalog,
      Science,
      Mods,
    };

    return;
  }

  /* ── boot ───────────────────────────────────────────────────── */

  async function main() {
    Logger.init();

    Logger.log(
      `[System] ${CONFIG.NAME} ${CONFIG.VERSION} initialized.`,
      "success",
    );

    if (!SYS.IS_DESKTOP) {
      Logger.log(
        "[System] Not running inside the desktop app — game tracking only works on desktop.",
        "err",
      );
    }

    try {
      discoverMods();

      Logger.log(
        "[System] Client modules hooked (API, stores, dispatcher).",
        "success",
      );
    } catch (e) {
      Logger.log(
        `[System] ${e.message}`,
        "err",
      );

      return;
    }

    try {
      const count = await Catalog.load();

      Logger.log(
        `[Catalog] ${count.toLocaleString()} detectable games loaded.`,
        "success",
      );
    } catch (e) {
      Logger.log(
        `[Catalog] Could not load games: ${
          e?.message ?? e
        }`,
        "err",
      );
    }

    Logger.log(
      "[System] Ready. TIME + VARIETY run anytime. Discord applies progress nightly (~24h).",
      "info",
    );
  }

  main().catch((e) => {
    console.error(
      `[${CONFIG.NAME}] fatal:`,
      e,
    );
  });
})();
