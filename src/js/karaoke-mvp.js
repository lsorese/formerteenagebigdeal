/**
 * Karaoke MVP — standalone Web Audio player for /karaoke.
 *
 * Every track has two "versions" that run in lockstep, and a toggle that
 * crossfades between them, so the switch lands on the same spot in the song:
 *
 *   FULL MIX     mp3 ─────────────────────────────► mixGain ──┐
 *   KARAOKE      instrumental mp3 (if exported) ──► instGain ─┼─► out
 *     fallback:  same mp3 ─► live vocal removal ──► instGain ─┘
 *
 * Live vocal removal cancels what's dead-centre in the stereo field (lead
 * vocals, usually) by playing L−R, and adds back the low end of L+R so the
 * kick and bass survive. It's rough. A real instrumental export replaces it as
 * soon as the track has "instrumental" set in albumData.json.
 */

const FADE_S = 0.06;
const BASS_KEEP_HZ = 150;
const STORAGE_KEY = 'karaoke-mvp-on';

const $ = (id) => document.getElementById(id);
const fmt = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

class KaraokeEngine {
  constructor() {
    this.ctx = null;
    this.mixBuf = null;
    this.instBuf = null;
    this.sources = [];
    this.playing = false;
    this.offset = 0; // song position while paused
    this.startedAt = 0; // ctx time that maps to song position 0
    this.karaoke = false;
    this.loadToken = 0;
    this.onended = () => {};
  }

  ensureContext() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx();
      this.out = this.ctx.createGain();
      this.out.connect(this.ctx.destination);
      this.mixGain = this.ctx.createGain();
      this.instGain = this.ctx.createGain();
      this.mixGain.connect(this.out);
      this.instGain.connect(this.out);
      this.applyGains(0);
    }
    // Browsers only start audio from a user gesture; every caller is one.
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  async fetchDecode(url, token) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    const bytes = await res.arrayBuffer();
    if (token !== this.loadToken) throw new Error('superseded');
    return this.ctx.decodeAudioData(bytes);
  }

  /** Loads a track. Returns { stem: boolean } once it's ready to play. */
  async load(mixUrl, instUrl) {
    this.ensureContext();
    this.stop();
    const token = ++this.loadToken;
    this.mixBuf = this.instBuf = null;

    const [mix, inst] = await Promise.all([
      this.fetchDecode(mixUrl, token),
      instUrl
        ? this.fetchDecode(instUrl, token).catch((err) => {
            if (err.message === 'superseded') throw err;
            console.warn('Instrumental missing, using live vocal removal:', err.message);
            return null;
          })
        : null,
    ]);
    if (token !== this.loadToken) throw new Error('superseded');
    this.mixBuf = mix;
    this.instBuf = inst;
    this.offset = 0;
    return { stem: !!inst };
  }

  get duration() {
    return this.mixBuf?.duration || 0;
  }

  get position() {
    if (!this.playing) return this.offset;
    return Math.min(this.ctx.currentTime - this.startedAt, this.duration);
  }

  // Live "remove the centre" chain fed from the full-mix source.
  buildVocalRemover(src) {
    const c = this.ctx;
    const split = c.createChannelSplitter(2);
    src.connect(split);

    // Side = L − R  (centre-panned vocals cancel), high-passed.
    const side = c.createGain();
    const l = c.createGain();
    const r = c.createGain();
    r.gain.value = -1;
    split.connect(l, 0);
    split.connect(r, 1);
    l.connect(side);
    r.connect(side);
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = BASS_KEEP_HZ;
    side.connect(hp);

    // Mid lows = (L + R) / 2, low-passed — keeps kick + bass.
    const mid = c.createGain();
    const ml = c.createGain();
    const mr = c.createGain();
    ml.gain.value = mr.gain.value = 0.5;
    split.connect(ml, 0);
    split.connect(mr, 1);
    ml.connect(mid);
    mr.connect(mid);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = BASS_KEEP_HZ;
    mid.connect(lp);

    hp.connect(this.instGain);
    lp.connect(this.instGain);
  }

  start(at) {
    this.ensureContext();
    if (!this.mixBuf) return;
    this.stopSources();
    const c = this.ctx;
    const when = c.currentTime + 0.03;
    at = Math.max(0, Math.min(at, this.duration - 0.01));

    const mix = c.createBufferSource();
    mix.buffer = this.mixBuf;
    mix.connect(this.mixGain);
    const srcs = [mix];

    if (this.instBuf) {
      const inst = c.createBufferSource();
      inst.buffer = this.instBuf;
      inst.connect(this.instGain);
      srcs.push(inst);
    } else {
      this.buildVocalRemover(mix);
    }

    // Same `when`, same offset → sample-aligned.
    srcs.forEach((s) => s.start(when, at));
    mix.onended = () => {
      if (this.sources[0] !== mix) return; // stopped on purpose
      this.playing = false;
      this.offset = 0;
      this.sources = [];
      this.onended();
    };
    this.sources = srcs;
    this.startedAt = when - at;
    this.playing = true;
  }

  stopSources() {
    const old = this.sources;
    this.sources = [];
    old.forEach((s) => {
      s.onended = null;
      try { s.stop(); } catch { /* not started */ }
      s.disconnect();
    });
  }

  play() {
    if (!this.playing) this.start(this.offset);
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.position;
    this.stopSources();
    this.playing = false;
  }

  stop() {
    this.stopSources();
    this.playing = false;
    this.offset = 0;
  }

  seek(t) {
    if (this.playing) this.start(t);
    else this.offset = Math.max(0, Math.min(t, this.duration));
  }

  applyGains(fade = FADE_S) {
    const now = this.ctx.currentTime;
    const set = (g, v) => {
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.linearRampToValueAtTime(v, now + fade);
    };
    set(this.mixGain, this.karaoke ? 0 : 1);
    set(this.instGain, this.karaoke ? 1 : 0);
  }

  setKaraoke(on) {
    this.karaoke = on;
    if (this.ctx) this.applyGains();
  }
}

// ---------------------------------------------------------------- UI

const tracks = (window.albumData?.tracks || []).filter((t) => t.enabled !== false);
const engine = new KaraokeEngine();
let current = -1;
let loading = false;

const ui = {
  play: $('kPlay'),
  prev: $('kPrev'),
  next: $('kNext'),
  toggle: $('kToggle'),
  source: $('kSource'),
  bar: $('kBar'),
  fill: $('kFill'),
  time: $('kTime'),
  title: $('kTitle'),
  list: $('kList'),
  lyrics: $('kLyrics'),
};

const mixUrl = (t) => `${t.url}.mp3`;
const instUrl = (t) => {
  if (!t.instrumental) return null;
  if (typeof t.instrumental === 'string') return `${t.instrumental}.mp3`;
  return `/instrumental/mp3/${t.url.replace('/mp3/', '')}.mp3`;
};

function render() {
  const t = tracks[current];
  ui.play.textContent = engine.playing ? 'Pause' : 'Play';
  ui.toggle.setAttribute('aria-pressed', String(engine.karaoke));
  ui.toggle.querySelector('[data-state]').textContent = engine.karaoke ? 'ON' : 'OFF';
  document.body.classList.toggle('is-karaoke', engine.karaoke);
  ui.title.textContent = t ? `${t.id}. ${t.title}` : 'Pick a track';
  ui.list.querySelectorAll('[data-index]').forEach((el) => {
    el.classList.toggle('is-current', Number(el.dataset.index) === current);
  });
  document.querySelectorAll('.k-lyrics__track').forEach((el) => {
    el.hidden = !t || Number(el.dataset.trackId) !== t.id;
  });
  ui.lyrics.querySelector('.k-lyrics__empty').hidden = !!t;
}

function setSource(text) {
  ui.source.textContent = text;
}

async function selectTrack(i, autoplay = true) {
  if (i < 0 || i >= tracks.length) return;
  current = i;
  loading = true;
  render();
  ui.time.textContent = 'Loading…';
  ui.fill.style.width = '0%';
  setSource('—');
  try {
    const { stem } = await engine.load(mixUrl(tracks[i]), instUrl(tracks[i]));
    setSource(stem ? 'Instrumental stem' : 'Live vocal removal (no stem yet)');
    loading = false;
    if (autoplay) engine.play();
  } catch (err) {
    if (err.message === 'superseded') return;
    loading = false;
    ui.time.textContent = 'Load failed';
    console.error(err);
  }
  render();
}

function togglePlay() {
  engine.ensureContext();
  if (current < 0) return selectTrack(0);
  if (loading) return;
  engine.playing ? engine.pause() : engine.play();
  render();
}

function step(dir) {
  const n = current < 0 ? 0 : (current + dir + tracks.length) % tracks.length;
  selectTrack(n, true);
}

function toggleKaraoke() {
  engine.ensureContext();
  engine.setKaraoke(!engine.karaoke);
  try { localStorage.setItem(STORAGE_KEY, String(engine.karaoke)); } catch { /* ignore */ }
  render();
}

function tick() {
  if (!loading && engine.duration) {
    const pos = engine.position;
    ui.fill.style.width = `${(pos / engine.duration) * 100}%`;
    ui.time.textContent = `${fmt(pos)} / ${fmt(engine.duration)}`;
  }
  requestAnimationFrame(tick);
}

function seekFromEvent(e) {
  if (!engine.duration || loading) return;
  const rect = ui.bar.getBoundingClientRect();
  const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  engine.seek(pct * engine.duration);
}

// ---------------------------------------------------------------- wiring

try { engine.karaoke = localStorage.getItem(STORAGE_KEY) === 'true'; } catch { /* ignore */ }

engine.onended = () => step(1);
ui.play.addEventListener('click', togglePlay);
ui.prev.addEventListener('click', () => step(-1));
ui.next.addEventListener('click', () => step(1));
ui.toggle.addEventListener('click', toggleKaraoke);
ui.bar.addEventListener('click', seekFromEvent);
ui.list.addEventListener('click', (e) => {
  const row = e.target.closest('[data-index]');
  if (!row) return;
  engine.ensureContext();
  selectTrack(Number(row.dataset.index));
});
// After a mouse/touch click (detail > 0), drop focus so Space means
// play/pause instead of "press the last-clicked button again".
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (btn && e.detail > 0) btn.blur();
});
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  if (e.code === 'Space') {
    if (e.target.closest('button')) return; // keyboard users pressing a button
    e.preventDefault();
    togglePlay();
  }
  if (e.key === 'k' || e.key === 'K') toggleKaraoke();
  if (e.key === 'ArrowRight' && engine.duration) engine.seek(engine.position + 5);
  if (e.key === 'ArrowLeft' && engine.duration) engine.seek(engine.position - 5);
});

window.karaokeEngine = engine; // handy for debugging
render();
tick();
