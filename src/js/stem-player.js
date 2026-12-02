import { Howl } from 'howler';

/**
 * Plays one album track, optionally with a sample-locked instrumental stem.
 *
 * Two modes:
 *   - "stream": a single html5 Howl for the full mix. Starts fast, streams,
 *               uses no extra memory. This is what everyone gets until they
 *               turn karaoke on.
 *   - "stems":  two Web Audio Howls (full mix + instrumental) started at the
 *               same AudioContext instant, so they stay sample-aligned. Both
 *               always run; karaoke just crossfades their volumes. Swapping
 *               is instant and lands on the exact same spot in the song.
 *
 * The first time karaoke is turned on mid-song, the player "upgrades" from
 * stream to stems: it loads both stems, then hands off at the current time.
 *
 * Exposes the subset of the Howl API AlbumPlayer uses:
 * play / pause / stop / unload / seek / duration / playing / volume.
 */
const FADE_MS = 60;

export default class StemPlayer {
  constructor({ vocalSrc, instSrc, useStems, karaoke, volume = 1, onload, onloaderror, onend, onstemchange }) {
    this.vocalSrc = vocalSrc;
    this.instSrc = instSrc || null;
    this.karaoke = !!karaoke;
    this.masterVolume = volume;
    this.onload = onload || (() => {});
    this.onloaderror = onloaderror || (() => {});
    this.onend = onend || (() => {});
    this.onstemchange = onstemchange || (() => {});

    this.stream = null;
    this.vocal = null;
    this.inst = null;
    this.mode = null;
    this.wantPlaying = false;
    this.upgrading = false;
    this.destroyed = false;

    if (useStems && this.instSrc) {
      this.mode = 'stems';
      this.loadStems(() => this.onload(), () => this.loadStream());
    } else {
      this.loadStream();
    }
  }

  get hasInstrumental() {
    return !!this.instSrc;
  }

  // Instrumental is audible only when karaoke is on AND this track has one.
  get instAudible() {
    return this.karaoke && this.hasInstrumental && this.mode === 'stems';
  }

  loadStream() {
    this.mode = 'stream';
    this.stream = new Howl({
      src: this.vocalSrc,
      html5: true,
      preload: true,
      volume: this.masterVolume,
      onload: () => this.onload(),
      onloaderror: (id, err) => this.onloaderror(err),
      onend: () => this.onend(),
    });
  }

  loadStems(ready, onFail) {
    let pending = 2;
    let failed = false;
    const done = () => {
      if (this.destroyed || failed) return;
      if (--pending === 0) ready();
    };
    const fail = (err) => {
      if (failed || this.destroyed) return;
      failed = true;
      console.warn('Instrumental stem failed to load, staying on full mix:', err);
      this.vocal?.unload();
      this.inst?.unload();
      this.vocal = this.inst = null;
      this.instSrc = null; // treat this track as having no karaoke version
      onFail();
    };

    this.vocal = new Howl({
      src: this.vocalSrc,
      html5: false,
      preload: true,
      volume: 0,
      onload: done,
      onloaderror: (id, err) => fail(err),
      onend: () => this.handleStemEnd(),
    });
    this.inst = new Howl({
      src: this.instSrc,
      html5: false,
      preload: true,
      volume: 0,
      onload: done,
      onloaderror: (id, err) => fail(err),
    });
  }

  handleStemEnd() {
    // The full mix is the master clock. Stop the instrumental so a slightly
    // longer export can't keep ringing into the next track.
    this.inst?.stop();
    this.wantPlaying = false;
    this.onend();
  }

  targetVolumes() {
    const v = this.masterVolume;
    return this.instAudible ? { vocal: 0, inst: v } : { vocal: v, inst: 0 };
  }

  applyVolumes(fadeMs = 0) {
    if (this.mode !== 'stems') {
      this.stream?.volume(this.masterVolume);
      return;
    }
    const t = this.targetVolumes();
    if (fadeMs > 0 && this.vocal.playing()) {
      this.vocal.fade(this.vocal.volume(), t.vocal, fadeMs);
      this.inst.fade(this.inst.volume(), t.inst, fadeMs);
    } else {
      this.vocal.volume(t.vocal);
      this.inst.volume(t.inst);
    }
  }

  // Start both stems in the same JS tick: Howler schedules each on
  // AudioContext "now", which is identical for both within one task.
  startStemsAt(time) {
    this.applyVolumes(0);
    this.vocal.seek(time);
    this.inst.seek(time);
    this.vocal.play();
    this.inst.play();
  }

  play() {
    this.wantPlaying = true;
    if (this.mode === 'stream') {
      if (!this.stream.playing()) this.stream.play();
      return;
    }
    if (this.vocal.playing()) return;
    this.startStemsAt(this.vocal.seek() || 0);
  }

  pause() {
    this.wantPlaying = false;
    if (this.mode === 'stream') {
      this.stream?.pause();
    } else {
      // Read one clock, park both on it, so resume is aligned too.
      const t = this.vocal.seek() || 0;
      this.vocal.pause();
      this.inst.pause();
      this.vocal.seek(t);
      this.inst.seek(t);
    }
  }

  stop() {
    this.wantPlaying = false;
    this.stream?.stop();
    this.vocal?.stop();
    this.inst?.stop();
  }

  unload() {
    this.destroyed = true;
    this.stream?.unload();
    this.vocal?.unload();
    this.inst?.unload();
  }

  playing() {
    if (this.mode === 'stream') return this.stream.playing();
    return this.vocal.playing();
  }

  duration() {
    if (this.mode === 'stream') return this.stream.duration();
    return this.vocal.duration();
  }

  seek(time) {
    const clock = this.mode === 'stream' ? this.stream : this.vocal;
    if (time === undefined) return clock.seek() || 0;
    if (this.mode === 'stream') {
      this.stream.seek(time);
      return;
    }
    if (this.vocal.playing()) {
      // Re-start both on the same tick rather than seeking them one by one.
      this.vocal.stop();
      this.inst.stop();
      this.startStemsAt(time);
    } else {
      this.vocal.seek(time);
      this.inst.seek(time);
    }
  }

  volume(v) {
    if (v === undefined) return this.masterVolume;
    this.masterVolume = v;
    this.applyVolumes(0);
  }

  /**
   * Turn karaoke on/off. Returns a promise that resolves once the change is
   * audible (immediately when stems are already loaded).
   */
  setKaraoke(on) {
    this.karaoke = !!on;
    if (!this.hasInstrumental) {
      this.onstemchange();
      return Promise.resolve();
    }
    if (this.mode === 'stems') {
      this.applyVolumes(FADE_MS);
      this.onstemchange();
      return Promise.resolve();
    }
    return this.upgradeToStems();
  }

  // stream -> stems handoff at the current playback position. The html5
  // stream stays the live clock (mode stays 'stream') until both stems have
  // decoded; then we read its position and start the stems right there.
  upgradeToStems() {
    if (this.upgrading) return this.upgradePromise;
    this.upgrading = true;

    this.upgradePromise = new Promise((resolve) => {
      this.loadStems(() => {
        if (this.destroyed) return resolve();
        const stream = this.stream;
        const t = stream.seek() || 0;
        const wasPlaying = this.wantPlaying;
        stream.unload();
        this.stream = null;
        this.mode = 'stems';
        this.upgrading = false;
        if (wasPlaying) {
          this.startStemsAt(t);
        } else {
          this.vocal.seek(t);
          this.inst.seek(t);
          this.applyVolumes(0);
        }
        this.onstemchange();
        resolve();
      }, () => {
        this.upgrading = false;
        this.onstemchange();
        resolve();
      });
    });
    return this.upgradePromise;
  }
}
