# Former Teenage Big Deal

## Karaoke mode

**MVP / wireframe:** `/karaoke` (`src/pages/karaoke.astro` + `src/js/karaoke-mvp.js`)
is a standalone, plain-styled page that does the whole flow: track list, lyrics,
play/pause/seek, and a karaoke toggle (also the `K` key). Tracks that don't have
an exported instrumental yet fall back to **live vocal removal**: it cancels the
centre of the stereo mix (L−R) and keeps the bass below 150 Hz. That's rough, but
it means every track works today. Exported stems (see below) replace it per
track. The page shows which source it's using.

**Main site:**

The player has a **KARAOKE** button that swaps a song to its instrumental
version at the same spot in the song. Click it again to bring the vocals back.

**Adding an instrumental:**

1. Export the instrumental with the **same start point and length** as the full
   mix. Bounce it from the same session with the vocal tracks muted.
2. Encode it **the same way as the full-mix MP3** (same encoder and settings), so
   both files have the same encoder padding at the start. For example:
   `ffmpeg -i inst.wav -codec:a libmp3lame -b:a 192k out.mp3`
3. Save it as `src/instrumental/mp3/<same filename as the track's mp3>.mp3`,
   e.g. `src/instrumental/mp3/01-the-future-is-stupid.mp3`.
4. In `src/data/albumData.json`, add `"instrumental": true` to that track. You
   can also give a path without the extension, e.g.
   `"instrumental": "/instrumental/mp3/some-other-name"`.

The button only shows up once at least one track has `"instrumental"` set.
Tracks without an instrumental show `KARAOKE: N/A` and play the full mix.

**How it works** (`src/js/stem-player.js`): visitors who never turn on karaoke
stream the full mix with html5 audio, the same as before. When karaoke is on,
the full mix and the instrumental are both decoded with Web Audio and started
on the same audio-clock tick, so they stay sample-aligned. Both keep running,
and the toggle crossfades between them over 60 ms. The first time karaoke is
turned on mid-song, the player loads both stems and then hands off at the
current position. The setting is saved in localStorage.

---

# Astro Starter Kit: Minimal

```sh
npm create astro@latest -- --template minimal
```

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/withastro/astro/tree/latest/examples/minimal)
[![Open with CodeSandbox](https://assets.codesandbox.io/github/button-edit-lime.svg)](https://codesandbox.io/p/sandbox/github/withastro/astro/tree/latest/examples/minimal)
[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/withastro/astro?devcontainer_path=.devcontainer/minimal/devcontainer.json)

> **Seasoned astronaut?** Delete this file. Have fun!

## Project Structure

Inside of your Astro project, you'll see the following folders and files:

```text
/
├── public/
├── src/
│   └── pages/
│       └── index.astro
└── package.json
```

Astro looks for `.astro` or `.md` files in the `src/pages/` directory. Each page is exposed as a route based on its file name.

There's nothing special about `src/components/`, but that's where we like to put any Astro/React/Vue/Svelte/Preact components.

Any static assets, like images, can be placed in the `public/` directory.

## Commands

All commands are run from the root of the project, from a terminal:

| Command                   | Action                                           |
| :------------------------ | :----------------------------------------------- |
| `npm install`             | Installs dependencies                            |
| `npm run dev`             | Starts local dev server at `localhost:4321`      |
| `npm run build`           | Build your production site to `./dist/`          |
| `npm run preview`         | Preview your build locally, before deploying     |
| `npm run astro ...`       | Run CLI commands like `astro add`, `astro check` |
| `npm run astro -- --help` | Get help using the Astro CLI                     |

## Want to learn more?

Feel free to check [our documentation](https://docs.astro.build) or jump into our [Discord server](https://astro.build/chat).
