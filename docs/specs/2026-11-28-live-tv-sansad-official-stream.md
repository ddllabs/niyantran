# Spec: Live TV — Sansad TV from the official NIC stream (F425)

> **Status: Living.** Corrected in place while F425 is built; becomes Historical (dated) when it is released.

## Current state (executed 2026-11-28)

- Sansad TV does not play on the Live TV page. The server finds its YouTube live stream ("Sansad TV 2 | LIVE |
  Rajya Sabha", `drzF8Tldkik`) and YouTube's data says it may be embedded, but the player refuses it ("This
  video is unavailable · Watch on YouTube", error 150) on youtube-nocookie.com and youtube.com, and through
  the channel's `live_stream` address. Sansad TV has turned embedding off; nothing on our side can change it.
- The lookup also picks one of Sansad TV's two parliamentary streams (the one that started first).
- The NIC webcast service (webcast.gov.in, National Informatics Centre) lists the official HLS streams on its
  homepage, each with its own JW Player page:
  `https://playhls.media.nic.in/hls/live/lstv/lstv.m3u8` (Sansad TV 1, Lok Sabha; 720p and 360p) and
  `https://playhls.media.nic.in/hls/live/rstv/rstv.m3u8` (Sansad TV 2, Rajya Sabha; 1080p and 360p). Both
  answered 200 with `Access-Control-Allow-Origin: *` and `application/vnd.apple.mpegurl`, and both played in a
  page on another origin with hls.js 1.5.17 (1920 × 1080, `readyState` 4, no errors). They are not region-locked
  (they played from a network outside India, where sansadtv.nic.in did not answer).
- The site sends no Content-Security-Policy header. The fact-check server accepts any `video_id` of 1-32
  characters `[A-Za-z0-9_-]` (`supabase/functions/factcheck/start.ts`, the database checks), so no migration.
- Embedding refusals re-tested the same day on the live videos the site found: WION, CNBC-TV18, India Today,
  Aaj Tak, Zee News, News18 India, The Lallantop, CNBC Awaaz, Zee Business, Zee 24 Taas and News18 Bihar
  Jharkhand refuse; CNN-News18 and Moneycontrol answered "not available in your country" (cannot be judged
  from a network outside India); PTC News now plays.

## Owner decisions (2026-11-28)

Sansad TV will not provide a feed. Play Sansad TV from the official NIC streams with an HLS player, as two
channels, and add the page fixes for channels that play only on YouTube.

## Expected outcome

1. **Two channels.** `sansad-tv` becomes "Sansad TV 1 · Lok Sabha" (keeps its id, so follows and past sessions
   stay attached) and a new `sansad-tv-2` "Sansad TV 2 · Rajya Sabha"; both in the lists `sansad-tv` has today
   (Top Hindi and Parliament), next to each other, same colour and desk.
2. **Played from the NIC stream, in the page.** For these channels the page plays the HLS stream in a `<video>`
   element (hls.js where needed, loaded only when such a channel is chosen; native HLS where the browser has it,
   e.g. Safari), muted on start as the YouTube embeds are, with the page's own Pause/Mute/Fullscreen/Reload
   working. No YouTube lookup is made for them.
3. **Fact-check works as today.** The session's video id is the stream's id (`nic-lstv`, `nic-rstv`), the kind is
   live, the tab audio is captured as today; the verdict strip, the pill and the panel behave as for a YouTube
   live channel. Re-analysing a past block is not offered (no rewind on these streams).
4. **Credit.** The now-playing row says "Source: Sansad TV via NIC webcast" with a link to webcast.gov.in.
5. **Status.** The server checks each stream's playlist (a plain HTTP GET, cached ~60 s, no YouTube quota):
   reachable → the channel is live; not reachable → it shows as offline with the page's offline card, which
   offers Sansad TV's YouTube channel as the way to watch. A fatal player error while playing shows the same card.
6. **Channels that play only on YouTube.** The eleven channels confirmed to refuse embedding carry a server flag
   (`playsOnYouTubeOnly`). For them the page does not try the embed: the player area shows "<Channel> plays only
   on YouTube" with "Watch on YouTube" (the live video when known, else the channel), and the channel list marks
   them "On YouTube" instead of LIVE. Runtime refusals (error 100/101/150) keep the existing handling for every
   other channel (CNN-News18 and Moneycontrol included), and a channel refused at runtime also shows "On YouTube"
   in the list for the rest of the page's life.

## Acceptance

- In a browser page built from the real components: choosing Sansad TV 1 or 2 plays the NIC stream (video
  dimensions above 0, `readyState` ≥ 3) with no YouTube request for that channel; Mute/Pause/Fullscreen work.
- The fact-check start sends `video_id` `nic-lstv` / `nic-rstv`, kind `live`.
- The two channels appear in the lists with their names; following `sansad-tv` still works.
- A blocked stream (simulated) shows the offline card with the YouTube link.
- The eleven flagged channels show the "plays only on YouTube" card and the "On YouTube" list mark; DD News and
  PTC News still play embedded.
- The bundle loads hls.js only when an HLS channel is chosen (a separate chunk).

## Scope

Server and data: `server/liveTvApi.mjs`, `server/liveTvChannels.mjs`, `src/lib/liveTvChannelNames.js` and their
tests. Page and player: `package.json`/`package-lock.json` (hls.js, exact version), a new
`src/shell/liveTv/useHlsPlayer.js`, `src/shell/LiveTvPage.jsx`, `src/shell/liveTv.css`,
`src/shell/liveTv/channelView.js`, `src/shell/liveTv/ChannelBar.jsx`/`ChannelCard.jsx` (the list mark) and tests.

## Exclusions

Other channels on HLS (DD News also has an NIC stream; not switched); recorded videos and rewind; any server-side
proxy or re-streaming.

## Risks

- A government server with no service level: the address or its open CORS header can change. The offline card
  and the YouTube link are the fallback; the status check notices within a minute.
- Use of the NIC streams: they are published openly with an embeddable player page and an open CORS header;
  the owner accepted showing them (2026-11-28).
- The static list of YouTube-only channels goes stale when a channel changes its setting; runtime refusals still
  catch new ones, and the list can be re-tested with the method above.
