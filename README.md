# Mehfil

Mehfil is a personal, terminal-based music player built with Node.js. It streams music from YouTube and plays it alongside a looping local ambient sound (rain, thunder, forest, ocean waves, fireplace, etc.), mixed into a single audio output.

```bash
mehfil "Perfect Ed Sheeran" rain
```

## Core idea

The user gets music and ambience **at the same time**, from one command, without opening a browser. Music and ambience are two separate sources with **independent volume controls**, combined into one output.

## Features

- Search for songs directly from the terminal
- Stream music without permanently downloading the complete song
- Play local ambient sounds alongside the music
- Loop ambient sounds continuously
- Mix music and ambience through FFmpeg
- Control music volume and ambient volume independently
- Pause, resume, stop and check playback status from the terminal
- Build a looping, reorderable song queue while music is playing
- Map a local video to an ambient sound, played once in full screen when the song starts
- No browser interaction required

## Tech stack

| Technology | Responsibility |
|---|---|
| Node.js | Runtime and process orchestration |
| JavaScript (ES Modules) | Language and module system |
| Commander.js | CLI commands, arguments and options |
| yt-dlp | YouTube search and audio stream retrieval |
| FFmpeg | Audio processing, mixing and playback |
| Local audio files | Ambient sound sources, e.g. `rain.wav` |
| Local video files | Optional full-screen visuals mapped to ambient sounds, e.g. `rain.mp4` |

## How it works

```text
mehfil "<song name>" <bg name>
                 |
          Parse command (Commander.js)
                 |
        +--------+---------+
        |                  |
  Search YouTube      Resolve local
    (yt-dlp)          ambient file
        |                  |
  Get audio stream    Loop continuously
        |                  |
   Music volume       Ambient volume
        |                  |
        +--------+---------+
                 |
            Mix (FFmpeg)
                 |
        Single audio output
```

1. The user provides a song query and, optionally, an ambient sound.
2. yt-dlp searches YouTube and retrieves an available audio stream.
3. Mehfil resolves the ambient name to a local file (`rain` -> `rain.wav`).
4. FFmpeg reads both sources, loops the ambience, applies a separate volume to each and mixes them.
5. The mixed audio is played as a single output while the user controls playback from the terminal.

## Queue

The queue is a looping playlist. Add songs at any time with `n`, type a query and press `enter`; new songs always go to the end of the queue.

- `↑` / `↓` selects a queued song
- `[` / `]` moves the selected song up or down
- When a song finishes naturally, it is appended to the end of the queue and the next song starts
- When the queue is empty, the current song loops by itself
- `r` replays the current song without clearing the queue

## Ambient videos

A local video can be mapped to an ambient sound, for example `rain` -> `rain.mp4`.

- If the selected ambient sound has a mapped video, the video plays in full screen when the song starts.
- The video plays once and does not loop. Music and ambient audio continue after it ends.
- If no video is mapped, nothing happens and playback continues as audio only.

## Usage

Primary command:

```bash
mehfil "<song name>" <bg name>
```

Examples:

```bash
mehfil "Perfect Ed Sheeran" rain
mehfil "Kun Faya Kun" thunder
mehfil "Yellow Coldplay" ocean
```

Playback controls include **pause**, **resume**, **stop**, **status**, queue management (`n`, arrows, `[` / `]`) and separate **music** and **ambient** volume adjustment.

## Requirements

- Node.js
- yt-dlp, available on `PATH`
- FFmpeg, available on `PATH`
- Local audio files for the ambient sounds
- Local video files for ambient sounds that should have a visual (optional)
- An internet connection for music search and streaming

## Design principles

1. **Terminal-first.** Every user-facing feature must be usable from the CLI, with no browser or GUI dependency (the optional full-screen ambient video is the only visual element).
2. **Stream, don't download.** Never require saving the complete song permanently.
3. **Independent audio controls.** Changing music volume must not change ambient volume, and vice versa.
4. **Ambience is local and looping.** Ambient sounds come from files on disk and repeat for as long as playback needs them.
5. **One mixed output.** Music and ambience are combined through FFmpeg into a single output.
6. **Personal and simple.** This is a personal tool. Prefer straightforward solutions over unnecessary abstraction, services or infrastructure.
