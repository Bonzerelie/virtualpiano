// ===============================
// Audio + Utilities
// ===============================
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
const masterGain = audioCtx.createGain();
masterGain.gain.value = 0.5;
masterGain.connect(audioCtx.destination);

function ensureAudio() {
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
}

// Notes on the keyboard (C4 → C5 inclusive)
const NOTES = [
  "C4","C#4","D4","D#4","E4","F4","F#4","G4","G#4","A4","A#4","B4","C5"
];

// Frequencies for sine synth
const noteFreq = {
  "C4": 261.63,  "C#4": 277.18, "D4": 293.66, "D#4": 311.13,
  "E4": 329.63,  "F4": 349.23,  "F#4": 369.99, "G4": 392.0,
  "G#4": 415.3,  "A4": 440.0,   "A#4": 466.16, "B4": 493.88,
  "C5": 523.25
};

// ===============================
// Instrument State & UI
// ===============================
let currentInstrument = 'piano'; // 'piano' | 'sine'

function setInstrument(name) {
  currentInstrument = name;

  // Visual cue on the instrument buttons (if present)
  document.querySelectorAll('.instrument-btn').forEach(btn => {
    const isSelected = btn.dataset.instrument === name;
    btn.classList.toggle('selected', isSelected);
    btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
  });

  // Preload samples when switching to piano
  if (name === 'piano') {
    preloadPiano();
  }

  // Hard stop anything currently ringing
  stopAllVoices();
}

// ===============================
// MONOPHONIC VOICE MANAGEMENT
// ===============================

// SINE voice stopper (Web Audio)
let currentSineStopper = null;

/** Fade & stop any active SINE voice */
function stopSineVoice(fadeSec = 0.12) {
  if (!currentSineStopper) return;
  try { currentSineStopper(fadeSec); } catch {}
  currentSineStopper = null;
}

// PIANO samples registry (HTMLAudio)
const allPianoEls = new Set();

/** Fade out a single <audio> element smoothly, then pause & reset */
function fadeOutHtmlAudio(el, fadeMs = 120) {
  const startVol = el.volume ?? 1.0;
  if (el.paused || startVol === 0) return;

  const dur = Math.max(16, fadeMs);
  const start = performance.now();

  function step(ts) {
    const t = Math.min(1, (ts - start) / dur);
    const v = startVol * (1 - t);
    el.volume = v;
    if (t < 1) {
      requestAnimationFrame(step);
    } else {
      try {
        el.pause();
        el.currentTime = 0;
      } catch {}
      el.volume = startVol; // restore for next use
    }
  }
  requestAnimationFrame(step);
}

/** Fade out every tracked piano sample (except an optional one) */
function stopAllPianoExcept(exceptEl = null, fadeMs = 120) {
  for (const el of allPianoEls) {
    if (el !== exceptEl) fadeOutHtmlAudio(el, fadeMs);
  }
}

/** Convenience: stop every voice of both instruments */
function stopAllVoices() {
  stopSineVoice(0.12);
  stopAllPianoExcept(null, 120);
}

// ===============================
// PIANO (Samples via <audio>)
// ===============================
const pianoPools = new Map(); // note -> { audios: HTMLAudioElement[], idx: number }
const POOL_SIZE = 6;          // allow fast retriggers of the same note

function fileForNote(note) {
  // Maps: C#4 → audio/pianocsharp4.mp3, A4 → audio/pianoa4.mp3
  const base = note.toLowerCase().replace('#', 'sharp');
  return `audio/piano${base}.mp3`;
}

function makeAudio(url) {
  const a = new Audio(url);
  a.preload = 'auto';
  // Intentionally omit crossOrigin to avoid local CORS noise
  a.volume = 1.0;
  allPianoEls.add(a);
  return a;
}

function ensurePianoPool(note) {
  if (pianoPools.has(note)) return pianoPools.get(note);

  const url = fileForNote(note);
  const pool = { audios: [], idx: 0 };
  for (let i = 0; i < POOL_SIZE; i++) {
    pool.audios.push(makeAudio(url));
  }
  pianoPools.set(note, pool);
  return pool;
}

function preloadPiano() {
  NOTES.forEach(n => {
    const pool = ensurePianoPool(n);
    // Touch load() once to encourage eager fetch when idle
    pool.audios.forEach(a => { try { a.load(); } catch {} });
  });
}

function playNotePiano(note) {
  ensureAudio();

  // Strictly monophonic across both instruments:
  // - stop any sine voice
  // - fade out every other piano sample (except the one we’re about to play)
  stopSineVoice(0.12);

  const pool = ensurePianoPool(note);
  const a = pool.audios[pool.idx];
  pool.idx = (pool.idx + 1) % pool.audios.length;

  // Fade out all other samples now
  stopAllPianoExcept(a, 120);

  // Make sure the target element is fresh & audible
  a.volume = 1.0;
  try {
    a.pause();
    a.currentTime = 0;
  } catch {}

  // Play
  a.play().catch(() => {
    ensureAudio();
    a.play().catch(() => {
      console.warn('Audio play failed for sample', note);
    });
  });
}

// ===============================
// SINE (Web Audio Oscillator)
// ===============================
function playNoteSine(note) {
  ensureAudio();

  const freq = noteFreq[note];
  if (!freq) return;

  // Strictly monophonic across both instruments
  stopAllPianoExcept(null, 120);
  stopSineVoice(0.12);

  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;

  osc.connect(g);
  g.connect(masterGain);

  const now = audioCtx.currentTime;
  // Tiny attack to avoid clicks
  g.gain.setValueAtTime(0.0001, now);
  g.gain.exponentialRampToValueAtTime(0.32, now + 0.01);

  // Start
  osc.start(now);

  // Build stopper that fades & stops smoothly
  currentSineStopper = function (fadeSec = 0.12) {
    const tNow = audioCtx.currentTime;
    try {
      g.gain.cancelScheduledValues(tNow);
      g.gain.setTargetAtTime(0.0001, tNow, Math.max(0.01, fadeSec / 4));
      osc.stop(tNow + Math.max(0.03, fadeSec / 2));
    } catch {}
    osc.onended = () => { currentSineStopper = null; };
  };

  // Also schedule a natural release in case no new key is pressed
  const maxDur = 1.0; // seconds
  g.gain.exponentialRampToValueAtTime(0.0001, now + maxDur);
  try { osc.stop(now + maxDur + 0.05); } catch {}
  osc.onended = () => { currentSineStopper = null; };
}

// ===============================
// Unified trigger
// ===============================
function playNote(note) {
  if (!note || note === 'none') return;
  if (currentInstrument === 'piano') {
    playNotePiano(note);
  } else {
    playNoteSine(note);
  }
}

// ===============================
// DOM wiring
// ===============================
document.querySelectorAll('.key').forEach(key => {
  key.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return; // left mouse only
    const note = key.dataset.note;
    playNote(note);
  });
});

// Instrument buttons (if present)
document.querySelectorAll('.instrument-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    ensureAudio();
    setInstrument(btn.dataset.instrument);
  });
  btn.addEventListener('dragstart', (e) => e.preventDefault());
});

// Init default instrument
setInstrument(currentInstrument);
