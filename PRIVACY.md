# Privacy Policy — wtHAIL

**Last updated:** December 5, 2026

This Privacy Policy explains what data **wtHAIL** (*What The Hell Am I Listening To?*) collects, how it is used, and how you can remove it at any time.

## 1. Opt-In Only
wtHAIL does **not** passively monitor server members. Automatic listening detection is strictly opt-in and only activates for users who explicitly run the `/unirse` command.

## 2. Data We Collect
When you opt in using `/unirse`, wtHAIL stores only the minimum operational state required to function:
- Your **Discord User ID**.
- Your bot preferences (`active` status, `muted` state, and selected search `mode`).
- Temporary playback state (`lastTrackId`, `lastProcessedArtistId`, and per-artist cooldown timestamps) to prevent duplicate posts and spam.

## 3. Data We Do NOT Collect
- wtHAIL does **not** read, store, or log Discord message content.
- wtHAIL does **not** request Spotify OAuth logins, tokens, passwords, or email addresses.
- wtHAIL does **not** sell, rent, or share user data with advertisers or data brokers.

## 4. Third-Party Services
To look up and summarize public articles about an artist, wtHAIL sends **only the artist's name and public search terms** (never your Discord User ID or personal identifiers) to:
- **Brave Search API** and/or **Google Custom Search API** (web search).
- **Google Gemini API** (relevance filtering and natural-language summarization).

## 5. Data Control & Deletion
You are in full control of your data at all times:
- Run **`/mute`** to pause presence tracking without deleting your preferences.
- Run **`/unmute`** to resume tracking.
- Run **`/salir`** to immediately opt out and **permanently delete** your user record and cooldown history from storage.

## 6. Contact
If you have privacy questions or data removal requests, please open an issue at [github.com/imronet/wtHAIL](https://github.com/imronet/wtHAIL).