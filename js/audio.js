/**
 * audio.js — procedural soundscape for "Pelican Ride · 鹈鹕骑行".
 *
 * All sound is synthesised at runtime with the Web Audio API (no audio files,
 * no network requests, no imports). The scene drives the engine from its loop:
 *
 *   const audio = createAudioEngine();
 *   await audio.init();      // once, from a user gesture
 *   audio.setSpeed(1.2);     // 0..2  (1 = cruise) -> wind + pedal-click rate
 *   audio.setNight(0.8);     // 0..1  (dusk -> night) -> waves soften
 *   audio.bell();            // one-shots: bell() / gull() / splash()
 *   audio.pedal(phase);      // 0..1 stroke phase, throttled to <= 3 clicks/s
 *   audio.setEnabled(false); // mute (fades out and suspends the context)
 *   audio.dispose();         // tear everything down
 *
 * Getters: enabled, ready. Sound starts OFF (enabled === false) to match the
 * page's muted-by-default speaker button: the first setEnabled(true) fades the
 * master bus from silence up to a gentle ~0.25. Every method is a no-op before
 * init(), when audio is unavailable, or after dispose(), and none throw. Graph:
 * layers -> master gain -> soft limiter -> destination (plain nodes only).
 */
const MASTER_LEVEL = 0.25; // gentle cruising level once the scene ramps in
const PEDAL_MAX_RATE = 3; // hard cap for chain/pedal clicks per second

/** Clamp a possibly bogus number into [min, max], using `fallback` if invalid. */
function clampNumber(value, fallback, min, max) {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
}
const rand = (min, max) => min + Math.random() * (max - min);

/** Find a Web Audio constructor in the current environment. */
function getAudioContextCtor() {
  try {
    if (typeof window !== 'undefined') {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (typeof Ctor === 'function') return Ctor;
    }
    if (typeof AudioContext !== 'undefined') return AudioContext;
  } catch (_) { /* no Web Audio */ }
  return null;
}

/** Loopable mono noise buffer ("pink" or "brown") with faded edges (no click). */
function makeNoiseBuffer(ac, seconds, kind) {
  const length = Math.max(1, Math.floor(ac.sampleRate * seconds));
  const buffer = ac.createBuffer(1, length, ac.sampleRate);
  const data = buffer.getChannelData(0);
  if (kind === 'brown') {
    let last = 0;
    for (let i = 0; i < length; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      data[i] = last * 3.2;
    }
  } else { // pink noise (Paul Kellet's refined filter): warmer than white noise
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
  }
  let peak = 0; // normalise the peak, then fade both edges so the loop is smooth
  for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(data[i]));
  const norm = peak > 1e-5 ? 0.85 / peak : 1;
  const fade = Math.min(2048, Math.floor(length * 0.02));
  for (let i = 0; i < length; i++) {
    let g = norm;
    if (i < fade) g *= i / fade;
    else if (i > length - fade) g *= (length - i) / fade;
    data[i] *= g;
  }
  return buffer;
}

/** Silent engine returned when Web Audio is unavailable. */
function createNoopEngine() {
  return {
    init: () => Promise.resolve(), setEnabled: () => {}, get enabled() { return false; },
    setSpeed: () => {}, setNight: () => {}, bell: () => {}, pedal: () => {}, gull: () => {},
    splash: () => {}, get ready() { return false; }, dispose: () => {},
  };
}

/** Create the soundscape engine. Safe to call even outside a browser. */
export function createAudioEngine() {
  const AudioCtor = getAudioContextCtor();
  if (!AudioCtor) return createNoopEngine();
  const state = {
    ctx: null, master: null, limiter: null, noise: null,
    speed: 1, night: 0, enabled: false, fadedIn: false, hidden: false,
    initDone: false, disposed: false, initPromise: null,
    lastPedal: -1, sources: [], cricketTimer: 0, wakeTimer: 0, visibility: null,
  };
  const layers = { ocean: null, wind: null, pad: null };
  // Tiny node factories keep the layer / one-shot code below declarative.
  const mk = {
    gain(ac, value) { const g = ac.createGain(); g.gain.value = value; return g; },
    filter(ac, type, freq, q) {
      const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f;
    },
    osc(ac, type, freq) { const o = ac.createOscillator(); o.type = type; o.frequency.value = freq; return o; },
    noise(ac, buffer, rate) {
      const s = ac.createBufferSource(); s.buffer = buffer; s.playbackRate.value = rate || 1; return s;
    },
  };

  /** Short attack/decay envelope (values stay positive for exp ramps). */
  function burst(ac, peak, when, attack, decay) {
    const g = mk.gain(ac, 0.0001);
    try {
      g.gain.setValueAtTime(0.0001, when);
      g.gain.linearRampToValueAtTime(peak, when + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, when + attack + decay);
    } catch (_) { /* suspended context */ }
    return g;
  }
  function setParam(param, value, t) { try { param.setValueAtTime(value, t); } catch (_) { /* ignore */ } }
  function rampParam(param, value, t, tc) {
    try { param.setTargetAtTime(Math.max(value, 0.0001), t, tc); } catch (_) { /* ignore */ }
  }

  /** True when a one-shot may sound right now. */
  function canPlay() {
    if (state.disposed || !state.ctx || !state.initDone || !state.enabled || state.hidden) return false;
    if (state.ctx.state !== 'running') { wake(); return false; }
    return true;
  }
  /** Disconnect a one-shot's nodes once its final source has finished. */
  function reap(nodes, lastSource) {
    if (!lastSource) return;
    lastSource.onended = () => {
      for (let i = 0; i < nodes.length; i++) {
        try { nodes[i].disconnect(); } catch (_) { /* already gone */ }
      }
    };
  }
  /** Start a looping noise source and remember it for dispose(). */
  function startLoop(ac, buffer, offset) {
    const src = mk.noise(ac, buffer);
    src.loop = true;
    src.start(0, offset % buffer.duration);
    state.sources.push(src);
    return src;
  }
  /** Start a long-running oscillator/LFO and remember it for dispose(). */
  function startNode(node) { node.start(0); state.sources.push(node); return node; }

  /** Fade the master bus to `target` (0.0001 is our practical zero). */
  function setMasterTarget(target, timeConstant) {
    const ac = state.ctx;
    if (!ac || !state.master) return;
    const gain = state.master.gain, now = ac.currentTime;
    try {
      if (typeof gain.cancelAndHoldAtTime === 'function') gain.cancelAndHoldAtTime(now);
      else gain.cancelScheduledValues(now);
      gain.setTargetAtTime(Math.max(target, 0.0001), now, timeConstant || 0.2);
    } catch (_) { /* context closing */ }
  }
  /** Restore (or mute) the master bus according to enabled + visibility. */
  function updateMaster(timeConstant) {
    setMasterTarget(state.enabled && !state.hidden ? MASTER_LEVEL : 0.0001, timeConstant);
  }
  /** Resume the context after a mute/visibility suspend, if still wanted. */
  function wake() {
    if (state.wakeTimer) { clearTimeout(state.wakeTimer); state.wakeTimer = 0; }
    const ac = state.ctx;
    if (!ac || state.disposed || !state.enabled || state.hidden) return;
    try {
      if (ac.state === 'suspended') {
        const p = ac.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_) { /* ignore */ }
  }
  /** Fade out first, then suspend the context to save CPU while silent. */
  function armSuspend() {
    if (state.wakeTimer) clearTimeout(state.wakeTimer);
    state.wakeTimer = setTimeout(() => {
      state.wakeTimer = 0;
      const ac = state.ctx;
      if (!ac || state.disposed || (state.enabled && !state.hidden)) return;
      try {
        if (ac.state === 'running') {
          const p = ac.suspend();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      } catch (_) { /* ignore */ }
    }, 1400);
  }

  // ------------------------------------------------------------ layer setup
  /** Build every long-running layer plus the master chain. */
  function buildGraph(ac) {
    // Shared 3 s pink-noise buffer: waves, wind and every noise accent read it.
    state.noise = makeNoiseBuffer(ac, 3, 'pink');
    // Master chain: gain -> soft limiter -> destination. Starts effectively silent.
    const master = mk.gain(ac, 0.0001), limiter = ac.createDynamicsCompressor();
    limiter.threshold.value = -14; limiter.knee.value = 20; limiter.ratio.value = 8;
    limiter.attack.value = 0.004; limiter.release.value = 0.25;
    master.connect(limiter); limiter.connect(ac.destination);
    state.master = master; state.limiter = limiter;
    // Ocean waves: two decorrelated filtered noise loops (rumble + wash), both
    // breathing under one very slow LFO that sweeps level and low-pass cutoff.
    const oceanGain = mk.gain(ac, 0.52), oceanFilter = mk.filter(ac, 'lowpass', 430, 0.7);
    const swellFilter = mk.filter(ac, 'bandpass', 820, 0.5), swellGain = mk.gain(ac, 0.34);
    oceanGain.connect(master); oceanFilter.connect(oceanGain);
    swellFilter.connect(swellGain); swellGain.connect(oceanGain);
    startLoop(ac, state.noise, 0).connect(oceanFilter);
    startLoop(ac, state.noise, 1.37).connect(swellFilter);
    const swellLfo = mk.osc(ac, 'sine', 0.075), swellDepth = mk.gain(ac, 0.15), sweepDepth = mk.gain(ac, 165);
    swellLfo.connect(swellDepth); swellDepth.connect(swellGain.gain);
    swellLfo.connect(sweepDepth); sweepDepth.connect(oceanFilter.frequency);
    startNode(swellLfo);
    layers.ocean = { gain: oceanGain, filter: oceanFilter, swellGain };
    // Wind: bandpass noise whose level/cutoff track setSpeed(). A slow LFO adds
    // light gusting on top of the speed-driven base gain.
    const windFilter = mk.filter(ac, 'bandpass', 940, 0.8), windGain = mk.gain(ac, 0.0001);
    windFilter.connect(windGain); windGain.connect(master);
    startLoop(ac, state.noise, 2.11).connect(windFilter);
    const gustLfo = mk.osc(ac, 'sine', 0.19), gustDepth = mk.gain(ac, 0.018);
    gustLfo.connect(gustDepth); gustDepth.connect(windGain.gain);
    startNode(gustLfo);
    layers.wind = { gain: windGain, filter: windFilter };
    // Distant shimmer pad: two quiet detuned oscillators through a lowpass with
    // a slow tremolo. Barely audible, it just warms the sunset air.
    const padFilter = mk.filter(ac, 'lowpass', 1500, 0.4), padGain = mk.gain(ac, 0.0001);
    padFilter.connect(padGain); padGain.connect(master);
    const padA = mk.osc(ac, 'triangle', 220), padB = mk.osc(ac, 'sine', 329.63);
    padA.detune.value = -6; padB.detune.value = 7; // soft chorused fifth
    padA.connect(padFilter); padB.connect(padFilter);
    startNode(padA); startNode(padB);
    const padLfo = mk.osc(ac, 'sine', 0.11), padDepth = mk.gain(ac, 0.004);
    padLfo.connect(padDepth); padDepth.connect(padGain.gain);
    startNode(padLfo);
    layers.pad = { gain: padGain };
    // Honour anything the scene set before init() was called.
    state.speed = clampNumber(state.speed, 1, 0, 2);
    state.night = clampNumber(state.night, 0, 0, 1);
    applySpeed(true);
    applyNight(true);
  }

  /** Apply the current speed to the wind layer, optionally without a ramp. */
  function applySpeed(immediate) {
    const wind = layers.wind;
    if (!state.ctx || !wind) return;
    const t = state.ctx.currentTime;
    const gainTarget = 0.018 + state.speed * 0.05, freqTarget = 620 + state.speed * 320;
    if (immediate) {
      setParam(wind.gain.gain, gainTarget, t); setParam(wind.filter.frequency, freqTarget, t);
    } else {
      rampParam(wind.gain.gain, gainTarget, t, 0.35);
      rampParam(wind.filter.frequency, freqTarget, t, 0.35);
    }
  }
  /** Apply night amount: waves soften and darken, pad and crickets grow. */
  function applyNight(immediate) {
    if (!state.ctx) return;
    const t = state.ctx.currentTime, n = state.night, ocean = layers.ocean, pad = layers.pad;
    const oceanG = 0.52 - 0.22 * n, oceanF = 430 - 160 * n;
    const swellG = 0.34 - 0.14 * n, padG = 0.012 + 0.009 * n;
    if (ocean) {
      if (immediate) {
        setParam(ocean.gain.gain, oceanG, t); setParam(ocean.filter.frequency, oceanF, t);
        setParam(ocean.swellGain.gain, swellG, t);
      } else {
        rampParam(ocean.gain.gain, oceanG, t, 0.6); rampParam(ocean.filter.frequency, oceanF, t, 0.6);
        rampParam(ocean.swellGain.gain, swellG, t, 0.6);
      }
    }
    if (pad) {
      if (immediate) setParam(pad.gain.gain, padG, t);
      else rampParam(pad.gain.gain, padG, t, 0.8);
    }
  }

  // --------------------------------------------------------- night crickets
  /** Sparse scheduler: chirps only fire when the scene is dark and audible. */
  function startCrickets() {
    if (state.cricketTimer || state.disposed) return;
    const tick = () => {
      state.cricketTimer = 0;
      if (state.disposed) return;
      if (canPlay() && state.night > 0.4) chirpCricket();
      state.cricketTimer = setTimeout(tick, rand(420, 1600));
    };
    state.cricketTimer = setTimeout(tick, rand(700, 1500));
  }
  function stopCrickets() {
    if (state.cricketTimer) { clearTimeout(state.cricketTimer); state.cricketTimer = 0; }
  }
  /** One cricket chirp: a few very short high sine pulses. */
  function chirpCricket() {
    const level = 0.03 * clampNumber((state.night - 0.4) / 0.6, 0, 0, 1);
    if (!canPlay() || level < 0.002) return;
    const ac = state.ctx, t = ac.currentTime + 0.01;
    const pulses = 3 + (Math.random() < 0.5 ? 1 : 0), freq = rand(3800, 4600), nodes = [];
    let last = null;
    for (let i = 0; i < pulses; i++) {
      const when = t + i * 0.032, osc = mk.osc(ac, 'sine', freq * rand(0.97, 1.03));
      const env = burst(ac, level, when, 0.003, 0.017);
      osc.connect(env); env.connect(state.master);
      osc.start(when); osc.stop(when + 0.028);
      nodes.push(osc, env); last = osc;
    }
    reap(nodes, last);
  }

  // ------------------------------------------------------------- one-shots
  /** One bell strike: inharmonic sine partials + a bright struck-metal tick. */
  function strikeBell(when, pitch, level) {
    const ac = state.ctx, bus = mk.gain(ac, level), nodes = [bus];
    const partials = [[1.0, 0.55, 0.55], [2.32, 0.3, 0.36], [4.25, 0.16, 0.22], [5.9, 0.08, 0.15]];
    let last = null, lastEnd = 0;
    bus.connect(state.master);
    for (let i = 0; i < partials.length; i++) {
      const ratio = partials[i][0], amp = partials[i][1], dur = partials[i][2];
      const osc = mk.osc(ac, 'sine', 2250 * pitch * ratio), env = burst(ac, amp, when, 0.005, dur - 0.005);
      osc.connect(env); env.connect(bus);
      osc.start(when); osc.stop(when + dur + 0.02);
      nodes.push(osc, env);
      if (dur > lastEnd) { lastEnd = dur; last = osc; }
    }
    const tick = mk.noise(ac, state.noise, 1.4), tickHp = mk.filter(ac, 'highpass', 3800, 0.8);
    const tickEnv = burst(ac, level * 0.18, when, 0.002, 0.028);
    tick.connect(tickHp); tickHp.connect(tickEnv); tickEnv.connect(bus);
    tick.start(when, rand(0.1, 2.4)); tick.stop(when + 0.05);
    nodes.push(tick, tickHp, tickEnv);
    reap(nodes, last);
  }
  /** One gull cry: bandpassed triangle with a fast pitch glide and vibrato. */
  function cryGull(when, pitch) {
    const ac = state.ctx, dur = rand(0.26, 0.34), f0 = 880 * pitch;
    const carrier = mk.osc(ac, 'triangle', f0);
    carrier.frequency.setValueAtTime(f0, when);
    carrier.frequency.exponentialRampToValueAtTime(f0 * 1.65, when + 0.07);
    carrier.frequency.exponentialRampToValueAtTime(f0 * 0.68, when + dur);
    const vib = mk.osc(ac, 'sine', rand(22, 30)), vibDepth = mk.gain(ac, 24 * pitch);
    vib.connect(vibDepth); vibDepth.connect(carrier.frequency);
    const bp = mk.filter(ac, 'bandpass', 1500, 0.9), env = burst(ac, 0.12, when, 0.015, dur - 0.015);
    carrier.connect(bp); bp.connect(env); env.connect(state.master);
    carrier.start(when); carrier.stop(when + dur + 0.02);
    vib.start(when); vib.stop(when + dur + 0.02);
    reap([carrier, vib, vibDepth, bp, env], carrier);
  }

  // -------------------------------------------------------------- public API
  /** Lazily create/resume the AudioContext. Idempotent, never rejects. */
  function init() {
    if (state.disposed) return Promise.resolve();
    if (state.initPromise) {
      const ac = state.ctx;
      if (ac && ac.state === 'suspended' && state.enabled && !state.hidden) wake();
      return state.initPromise;
    }
    state.initPromise = (async () => {
      try {
        const ac = new AudioCtor();
        state.ctx = ac;
        buildGraph(ac);
        if (typeof document !== 'undefined') {
          state.hidden = !!document.hidden;
          state.visibility = onVisibilityChange;
          document.addEventListener('visibilitychange', onVisibilityChange);
        }
        // Browsers may hand back a suspended context even inside a gesture.
        try {
          if (ac.state !== 'running') {
            const p = ac.resume();
            if (p && typeof p.then === 'function') {
              await Promise.race([p.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 350))]);
            }
          }
        } catch (_) { /* autoplay policy: stay silent */ }
        if (state.disposed) return;
        state.initDone = true;
        fadeIn();
        if (state.enabled && !state.hidden) state.fadedIn = true;
        startCrickets();
      } catch (_) {
        // Constructor/analysis failure: stay a silent, non-throwing engine.
        try { if (state.ctx) state.ctx.close().catch(() => {}); } catch (_) { /* ignore */ }
        state.ctx = null; state.initDone = false; state.initPromise = null;
      }
    })();
    return state.initPromise;
  }
  /** Fade in from silence to the gentle cruising level (~0.25). */
  function fadeIn() {
    const ac = state.ctx;
    if (!ac || !state.master) return;
    const gain = state.master.gain, now = ac.currentTime;
    const target = state.enabled && !state.hidden ? MASTER_LEVEL : 0.0001;
    try {
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(0.0001, now);
      gain.exponentialRampToValueAtTime(Math.max(target, 0.0001), now + 2.2);
    } catch (_) { /* ignore */ }
  }
  function onVisibilityChange() {
    if (state.disposed) return;
    state.hidden = typeof document !== 'undefined' ? !!document.hidden : false;
    updateMaster(0.2);
    if (state.hidden) { stopCrickets(); armSuspend(); }
    else { wake(); startCrickets(); }
  }
  function setEnabled(on) {
    state.enabled = !!on;
    if (!state.ctx) return;
    if (state.enabled && !state.hidden && state.initDone && !state.fadedIn) {
      state.fadedIn = true;
      fadeIn(); // first unmute: slow, gentle ramp from silence to ~0.25
    } else {
      updateMaster(0.15);
    }
    if (state.enabled && !state.hidden) wake();
    else armSuspend();
  }
  function setSpeed(value) { state.speed = clampNumber(value, 1, 0, 2); applySpeed(false); }
  function setNight(value) { state.night = clampNumber(value, 0, 0, 1); applyNight(false); }

  /** Bright bicycle bell: two quick strikes, "ding-ding". */
  function bell() {
    if (!canPlay()) return;
    try {
      const t = state.ctx.currentTime + 0.012;
      strikeBell(t, 1.0, 0.5);
      strikeBell(t + 0.15, 1.006, 0.36);
    } catch (_) { /* never let audio break the scene */ }
  }
  /** Chain/pedal click on a stroke. Internally throttled to <= 3 clicks per s. */
  function pedal(phase) {
    if (!canPlay()) return;
    try {
      const ac = state.ctx, t = ac.currentTime;
      const rate = Math.min(PEDAL_MAX_RATE, 0.6 + state.speed * 1.5);
      if (t - state.lastPedal < 1 / Math.max(rate, 0.4)) return;
      state.lastPedal = t;
      const p = clampNumber(phase, 0.5, 0, 1), when = t + 0.005;
      // Chain tick: short highpassed noise burst...
      const src = mk.noise(ac, state.noise, rand(0.9, 1.15));
      const hp = mk.filter(ac, 'highpass', 1500 + p * 800, 0.8);
      const env = burst(ac, 0.05 + p * 0.035, when, 0.003, 0.037);
      src.connect(hp); hp.connect(env); env.connect(state.master);
      src.start(when, rand(0, 2.2)); src.stop(when + 0.06);
      // ...plus a tiny metallic ring from the chainring.
      const ping = mk.osc(ac, 'sine', 2700 + p * 900);
      const pingEnv = burst(ac, 0.016 + p * 0.01, when, 0.002, 0.043);
      ping.connect(pingEnv); pingEnv.connect(state.master);
      ping.start(when); ping.stop(when + 0.05);
      reap([hp, env, src, pingEnv, ping], src);
    } catch (_) { /* ignore */ }
  }
  /** Occasional seagull cry (one call, sometimes two). */
  function gull() {
    if (!canPlay()) return;
    try {
      const t = state.ctx.currentTime + 0.015;
      cryGull(t, rand(0.92, 1.08));
      if (Math.random() < 0.5) cryGull(t + rand(0.16, 0.26), rand(0.95, 1.1));
    } catch (_) { /* ignore */ }
  }
  /** Water accent: bandpassed noise sweeping down plus a low droplet thump. */
  function splash() {
    if (!canPlay()) return;
    try {
      const ac = state.ctx, when = ac.currentTime + 0.01;
      const src = mk.noise(ac, state.noise), bp = mk.filter(ac, 'bandpass', 2600, 0.9);
      bp.frequency.setValueAtTime(2600, when);
      bp.frequency.exponentialRampToValueAtTime(280, when + 0.5);
      const env = burst(ac, 0.1, when, 0.008, 0.542);
      src.connect(bp); bp.connect(env); env.connect(state.master);
      src.start(when, rand(0, 1.8)); src.stop(when + 0.6);
      const drop = mk.osc(ac, 'sine', 200), dropEnv = burst(ac, 0.05, when, 0.01, 0.24);
      drop.frequency.setValueAtTime(200, when);
      drop.frequency.exponentialRampToValueAtTime(70, when + 0.22);
      drop.connect(dropEnv); dropEnv.connect(state.master);
      drop.start(when); drop.stop(when + 0.28);
      reap([bp, env, src, dropEnv, drop], src);
    } catch (_) { /* ignore */ }
  }
  /** Stop every source, drop listeners/timers and close the context. */
  function dispose() {
    if (state.disposed) return;
    state.disposed = true;
    stopCrickets();
    if (state.wakeTimer) { clearTimeout(state.wakeTimer); state.wakeTimer = 0; }
    if (state.visibility && typeof document !== 'undefined') {
      try { document.removeEventListener('visibilitychange', state.visibility); } catch (_) { /* ignore */ }
      state.visibility = null;
    }
    for (let i = 0; i < state.sources.length; i++) {
      const src = state.sources[i];
      try { src.stop(); } catch (_) { /* already stopped */ }
      try { src.disconnect(); } catch (_) { /* already gone */ }
    }
    state.sources.length = 0;
    try { if (state.master) state.master.disconnect(); } catch (_) { /* ignore */ }
    try { if (state.limiter) state.limiter.disconnect(); } catch (_) { /* ignore */ }
    const ac = state.ctx;
    state.ctx = null; state.master = null; state.limiter = null; state.noise = null;
    state.initDone = false;
    layers.ocean = layers.wind = layers.pad = null;
    try {
      if (ac && ac.state !== 'closed') {
        const p = ac.close();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_) { /* ignore */ }
  }

  return {
    init,
    setEnabled,
    get enabled() { return state.enabled; },
    setSpeed,
    setNight,
    bell,
    pedal,
    gull,
    splash,
    get ready() { return !state.disposed && state.initDone && !!state.ctx; },
    dispose,
  };
}

export default createAudioEngine;
