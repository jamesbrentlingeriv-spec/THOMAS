// Web Audio API Sound Engine + Real Uploaded Thomas Whistle MP3 + Standard British Voice Lines for Sage

export const THOMAS_VOICE_LINES = {
  // On-foot & general greetings
  hello_how_are_you: {
    id: 'hello_how_are_you',
    pool: 'greet',
    text: "Hello there, Sage! How are you today? It's lovely to see you at the depot!"
  },
  peep_peep_hi: {
    id: 'peep_peep_hi',
    pool: 'greet',
    text: 'Peep peep! Hello, Sage! How are you feeling today? Ready for an adventure?'
  },
  splendid_day: {
    id: 'splendid_day',
    pool: 'greet',
    text: 'Bust my buffers, Sage! What a splendid day for a ride around the Island of Sodor!'
  },
  really_useful: {
    id: 'really_useful',
    pool: 'both',
    text: 'You and I make a really useful team, Sage! Where shall we chug off to next?'
  },
  // Aboard & driving lines
  lets_go_sage: {
    id: 'lets_go_sage',
    pool: 'aboard',
    text: "All aboard, Sage! Let's go! Full steam ahead!"
  },
  how_are_you_doing: {
    id: 'how_are_you_doing',
    pool: 'aboard',
    text: 'How are you doing back there, Sage? Hold tight to the handrail!'
  },
  race_down_line: {
    id: 'race_down_line',
    pool: 'aboard',
    text: "Come on, Sage, let's go! Let's see how fast my wheels can spin down the main line!"
  },
  best_driver: {
    id: 'best_driver',
    pool: 'aboard',
    text: "Fizzling fireboxes! You're the best engine driver on Sodor, Sage!"
  },
  // Contextual milestone reactions
  board_welcome: {
    id: 'board_welcome',
    pool: 'event',
    text: "Hop aboard, Sage! Let's go on a grand adventure!"
  },
  exit_bye: {
    id: 'exit_bye',
    pool: 'event',
    text: 'Cheerio for now, Sage! Come back and ride with me anytime!'
  },
  stop_bridge: {
    id: 'stop_bridge',
    pool: 'event',
    text: "Look down there, Sage! We're crossing the Countryside Bridge over the river!"
  },
  stop_station: {
    id: 'stop_station',
    pool: 'event',
    text: 'Mind the platform, Sage! Welcome to the Busy Station, right on time!'
  },
  stop_docks: {
    id: 'stop_docks',
    pool: 'event',
    text: 'Smell that sea breeze, Sage! Here we are at the Coastal Docks by the lighthouse!'
  },
  stop_depot: {
    id: 'stop_depot',
    pool: 'event',
    text: 'Back at the Tank Depot! Well driven, Sage!'
  }
};

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.idleGain = null;
    this.waterGain = null;
    this.initialized = false;

    // Uploaded real Thomas whistle MP3 buffer
    this.whistleBuffer = null;
    this.whistleLoading = false;
    this.whistleHtmlFallback = new Audio('./whistle.mp3');
    this.whistleHtmlFallback.preload = 'auto';

    // Uploaded Main Menu & Gameplay Background Music (music.mp3)
    this.bgmAudio = new Audio('./music.mp3');
    this.bgmAudio.loop = true;
    this.bgmAudio.preload = 'auto';
    this.bgmAudio.volume = 0.52;
    this.musicMuted = false;
    this.inMenu = true;
    this._setupAutoMusicStart();

    // Pre-decoded British voice buffers + real-time voice amplitude analyser
    this.voiceBuffers = new Map();
    this.voiceGain = null;
    this.voiceAnalyser = null;
    this.voiceFreqData = null;
    this.currentVoiceSource = null;
    this.isSpeaking = false;
    this.lastRandomId = null;
    this.onSpeechStart = null;
    this.onSpeechEnd = null;

    this.lastChugStep = 0;
    this.railDistAccum = 0;
    this.whistleActiveUntil = 0;
  }

  init() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.62;
    this.master.connect(this.ctx.destination);

    // Voice bus + AnalyserNode so Thomas's real voice plays untouched and animates his face/body!
    this.voiceGain = this.ctx.createGain();
    this.voiceGain.gain.value = 1.15;
    this.voiceAnalyser = this.ctx.createAnalyser();
    this.voiceAnalyser.fftSize = 128;
    this.voiceFreqData = new Uint8Array(this.voiceAnalyser.frequencyBinCount);
    this.voiceGain.connect(this.voiceAnalyser);
    this.voiceAnalyser.connect(this.master);

    // Unlock iOS Safari / Android mobile Web Audio with a 1-sample silent buffer
    const silent = this.ctx.createBuffer(1, 1, 22050);
    const silentSrc = this.ctx.createBufferSource();
    silentSrc.buffer = silent;
    silentSrc.connect(this.ctx.destination);
    silentSrc.start(0);

    // Pre-generate 2 seconds of pink-ish noise for steam chugs, footsteps & water
    const sampleRate = this.ctx.sampleRate;
    const length = sampleRate * 2;
    this.noiseBuffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.0990460;
      b1 = 0.96300 * b1 + white * 0.2965164;
      b2 = 0.57000 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.22;
    }

    // Subtle continuous boiler steam simmer
    const simmerSrc = this.ctx.createBufferSource();
    simmerSrc.buffer = this.noiseBuffer;
    simmerSrc.loop = true;

    const simmerFilter = this.ctx.createBiquadFilter();
    simmerFilter.type = 'bandpass';
    simmerFilter.frequency.value = 950;
    simmerFilter.Q.value = 1.2;

    this.idleGain = this.ctx.createGain();
    this.idleGain.gain.value = 0.0;

    simmerSrc.connect(simmerFilter);
    simmerFilter.connect(this.idleGain);
    this.idleGain.connect(this.master);
    simmerSrc.start();

    // Gentle river / ocean water ambiance
    const waterSrc = this.ctx.createBufferSource();
    waterSrc.buffer = this.noiseBuffer;
    waterSrc.loop = true;

    const waterFilter = this.ctx.createBiquadFilter();
    waterFilter.type = 'lowpass';
    waterFilter.frequency.value = 420;

    this.waterGain = this.ctx.createGain();
    this.waterGain.gain.value = 0.0;

    waterSrc.connect(waterFilter);
    waterFilter.connect(this.waterGain);
    this.waterGain.connect(this.master);
    waterSrc.start();

    this.initialized = true;

    // Decode the uploaded whistle.mp3 & British voice clips into Web Audio buffers
    this._loadWhistleBuffer();
    this._preloadVoiceBuffers();
    this.ensureMusicPlaying();
  }

  _setupAutoMusicStart() {
    // Try starting Main Menu music immediately; if browser blocks until first gesture, start on very first touch/click/key!
    this.ensureMusicPlaying();
    const unlockMusic = () => {
      this.ensureMusicPlaying();
    };
    window.addEventListener('pointerdown', unlockMusic, { passive: true });
    window.addEventListener('touchstart', unlockMusic, { passive: true });
    window.addEventListener('keydown', unlockMusic, { passive: true });
  }

  ensureMusicPlaying() {
    if (!this.bgmAudio || this.musicMuted) return;
    if (this.bgmAudio.paused) {
      this.bgmAudio.play().catch(() => {
        // Will automatically start on first user tap/click if autoplay was blocked
      });
    }
  }

  setMenuMode(isMenu) {
    this.inMenu = isMenu;
    this.ensureMusicPlaying();
  }

  toggleMusicMute() {
    this.musicMuted = !this.musicMuted;
    if (this.bgmAudio) {
      this.bgmAudio.muted = this.musicMuted;
      if (!this.musicMuted) {
        this.ensureMusicPlaying();
      }
    }
    return this.musicMuted;
  }

  async _loadWhistleBuffer() {
    if (this.whistleBuffer || this.whistleLoading || !this.ctx) return;
    this.whistleLoading = true;
    try {
      const res = await fetch('./whistle.mp3');
      if (res.ok) {
        const arr = await res.arrayBuffer();
        this.whistleBuffer = await this.ctx.decodeAudioData(arr);
      }
    } catch (err) {
      console.warn('Whistle MP3 decode fallback:', err);
    } finally {
      this.whistleLoading = false;
    }
  }

  async _preloadVoiceBuffers() {
    if (!this.ctx) return;
    const entries = Object.values(THOMAS_VOICE_LINES);
    await Promise.all(
      entries.map(async (item) => {
        try {
          const res = await fetch(`./voices/${item.id}.mp3`);
          if (res.ok) {
            const arr = await res.arrayBuffer();
            const decoded = await this.ctx.decodeAudioData(arr);
            this.voiceBuffers.set(item.id, decoded);
          }
        } catch (_) {
          // Will fall back to SpeechSynthesis en-GB if missing
        }
      })
    );
  }

  // Play the user's real Thomas the Tank Engine whistle MP3!
  playWhistle() {
    this.init();
    if (!this.ctx) return false;
    const now = this.ctx.currentTime;
    if (now < this.whistleActiveUntil) return false;
    this.whistleActiveUntil = now + 0.65;

    if (this.whistleBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.whistleBuffer;
      const g = this.ctx.createGain();
      g.gain.value = 1.1;
      src.connect(g);
      g.connect(this.master);
      src.start(now);
      return this.whistleBuffer.duration;
    }

    // Immediate HTMLAudio playback if clicked while AudioBuffer is still decoding in the first 100ms
    try {
      this.whistleHtmlFallback.currentTime = 0;
      this.whistleHtmlFallback.volume = 0.9;
      this.whistleHtmlFallback.play().catch(() => this._playSynthWhistleFallback());
      return 2.0;
    } catch (_) {
      return this._playSynthWhistleFallback();
    }
  }

  _playSynthWhistleFallback() {
    if (!this.ctx) return false;
    const now = this.ctx.currentTime;
    [0.0, 0.3].forEach((start, idx) => {
      const len = idx === 0 ? 0.24 : 0.44;
      const t0 = now + start;
      const t1 = t0 + len;
      [783.99, 987.77].forEach((f, fIdx) => {
        const osc = this.ctx.createOscillator();
        osc.type = fIdx === 0 ? 'triangle' : 'sawtooth';
        osc.frequency.value = f;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.15, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t1 + 0.1);
        osc.connect(g);
        g.connect(this.master);
        osc.start(t0);
        osc.stop(t1 + 0.12);
      });
    });
    return 0.8;
  }

  // Speak a specific British Thomas voice line (or pick a context-appropriate line for Sage!)
  async speakLine(lineId, { interrupt = true } = {}) {
    this.init();
    const line = THOMAS_VOICE_LINES[lineId];
    if (!line) return false;

    if (this.isSpeaking && !interrupt) return false;

    // Stop any previous active line cleanly
    if (this.currentVoiceSource) {
      try {
        this.currentVoiceSource.onended = null;
        this.currentVoiceSource.stop();
      } catch (_) {}
      this.currentVoiceSource = null;
    }
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }

    // Lazy-fetch if buffer hasn't finished preloading yet
    if (!this.voiceBuffers.has(lineId) && this.ctx) {
      try {
        const res = await fetch(`./voices/${lineId}.mp3`);
        if (res.ok) {
          const arr = await res.arrayBuffer();
          const decoded = await this.ctx.decodeAudioData(arr);
          this.voiceBuffers.set(lineId, decoded);
        }
      } catch (_) {}
    }

    const buffer = this.voiceBuffers.get(lineId);
    if (buffer && this.ctx) {
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.voiceGain);

      this.currentVoiceSource = src;
      this.isSpeaking = true;
      if (this.onSpeechStart) this.onSpeechStart(line.text);

      src.onended = () => {
        if (this.currentVoiceSource === src) {
          this.currentVoiceSource = null;
          this.isSpeaking = false;
          if (this.onSpeechEnd) this.onSpeechEnd();
        }
      };
      src.start(0);
      return true;
    }

    // Fallback to browser SpeechSynthesis (preferring any en-GB British voice)
    if (window.speechSynthesis) {
      const utter = new SpeechSynthesisUtterance(line.text);
      utter.lang = 'en-GB';
      utter.pitch = 1.12;
      utter.rate = 1.04;
      const voices = window.speechSynthesis.getVoices();
      const ukMale =
        voices.find((v) => /en-GB/i.test(v.lang) && /male|thomas|ryan|george|oliver|daniel/i.test(v.name)) ||
        voices.find((v) => /en-GB/i.test(v.lang));
      if (ukMale) utter.voice = ukMale;

      this.isSpeaking = true;
      if (this.onSpeechStart) this.onSpeechStart(line.text);
      utter.onend = () => {
        this.isSpeaking = false;
        if (this.onSpeechEnd) this.onSpeechEnd();
      };
      window.speechSynthesis.speak(utter);
      return true;
    }

    return false;
  }

  // Pick a varied, non-repeating British line tailored to whether Sage is on foot or driving!
  speakRandomChat({ isBoarded = false, speed = 0 } = {}) {
    let candidates;
    if (isBoarded) {
      candidates =
        Math.abs(speed) > 6
          ? ['how_are_you_doing', 'best_driver', 'race_down_line', 'really_useful']
          : ['lets_go_sage', 'how_are_you_doing', 'race_down_line', 'really_useful', 'splendid_day'];
    } else {
      candidates = ['hello_how_are_you', 'peep_peep_hi', 'splendid_day', 'really_useful', 'lets_go_sage'];
    }

    const filtered = candidates.filter((id) => id !== this.lastRandomId);
    const pick = filtered[Math.floor(Math.random() * filtered.length)] || candidates[0];
    this.lastRandomId = pick;
    return this.speakLine(pick, { interrupt: true });
  }

  // Real-time 0..1 voice envelope for animating Thomas's face & excited bounce while speaking!
  getVoiceAmplitude() {
    if (!this.isSpeaking) return 0;
    if (!this.voiceAnalyser || !this.voiceFreqData || !this.currentVoiceSource) {
      return 0.45 + Math.sin(performance.now() * 0.025) * 0.25;
    }
    this.voiceAnalyser.getByteFrequencyData(this.voiceFreqData);
    let sum = 0;
    const bins = Math.min(24, this.voiceFreqData.length);
    for (let i = 2; i < bins; i++) {
      sum += this.voiceFreqData[i];
    }
    return Math.min(1, (sum / ((bins - 2) * 255)) * 2.4);
  }

  // Synthesize rhythmic steam locomotive chug synced to wheel quarter-turns
  playChug(intensity = 0.5, accent = false) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    // Slightly duck chugs while Thomas is talking so his voice is crystal clear!
    const speechDuck = this.isSpeaking ? 0.55 : 1.0;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.85 + Math.random() * 0.2;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(accent ? 310 : 250, now);
    bp.frequency.exponentialRampToValueAtTime(115, now + 0.16);
    bp.Q.value = 1.4;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900 + intensity * 900;

    const gain = this.ctx.createGain();
    const peak = (0.10 + intensity * 0.20) * (accent ? 1.2 : 0.9) * speechDuck;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16 + intensity * 0.06);

    src.connect(bp);
    bp.connect(lp);
    lp.connect(gain);
    gain.connect(this.master);

    src.start(now, Math.random() * 1.2, 0.26);

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 76 : 66, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.09);

    const thumpGain = this.ctx.createGain();
    thumpGain.gain.setValueAtTime(peak * 0.42, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);

    osc.connect(thumpGain);
    thumpGain.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playRailClack(speedRatio = 0.5) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const gap = Math.max(0.055, 0.13 - speedRatio * 0.06);
    const speechDuck = this.isSpeaking ? 0.55 : 1.0;

    [0, gap].forEach((offset, idx) => {
      const t = now + offset;
      const osc = this.ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(idx === 0 ? 620 : 540, t);
      osc.frequency.exponentialRampToValueAtTime(140, t + 0.035);

      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 280;

      const gain = this.ctx.createGain();
      const vol = (0.042 + speedRatio * 0.06) * speechDuck;
      gain.gain.setValueAtTime(vol, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.04);

      osc.connect(hp);
      hp.connect(gain);
      gain.connect(this.master);
      osc.start(t);
      osc.stop(t + 0.045);
    });
  }

  playFootstep(surface = 'gravel') {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = surface === 'wood' ? 1.35 : 0.95 + Math.random() * 0.25;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = surface === 'wood' ? 520 : surface === 'stone' ? 880 : 1150;
    filter.Q.value = 1.3;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.075, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start(now, Math.random() * 1.2, 0.09);
  }

  playJump(isLanding = false) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    if (isLanding) {
      osc.frequency.setValueAtTime(125, now);
      osc.frequency.exponentialRampToValueAtTime(48, now + 0.09);
    } else {
      osc.frequency.setValueAtTime(140, now);
      osc.frequency.exponentialRampToValueAtTime(240, now + 0.08);
    }
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.09, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playSwitchClunk() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    [0, 0.08].forEach((d, idx) => {
      const t = now + d;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(idx === 0 ? 220 : 340, t);
      osc.frequency.exponentialRampToValueAtTime(90, t + 0.07);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.16, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t);
      osc.stop(t + 0.085);
    });
  }

  update({ wheelAngle, speed, throttle, distToTrain, distToWater, dt }) {
    if (!this.initialized || !this.ctx) return;

    const absSpeed = Math.abs(speed);
    const chugStep = Math.floor(wheelAngle / (Math.PI * 0.5));
    if (chugStep !== this.lastChugStep) {
      const stepDelta = Math.abs(chugStep - this.lastChugStep);
      this.lastChugStep = chugStep;
      if (absSpeed > 0.25 && stepDelta <= 4) {
        const proximity = Math.max(0.12, 1 - distToTrain / 95);
        const effort = Math.min(1, (absSpeed / 14) * 0.55 + Math.abs(throttle) * 0.55);
        const accent = ((chugStep % 4) + 4) % 4 === 0;
        this.playChug(effort * proximity, accent);
      }
    }

    this.railDistAccum += absSpeed * dt;
    if (this.railDistAccum >= 9.5) {
      this.railDistAccum %= 9.5;
      if (distToTrain < 75 && absSpeed > 0.8) {
        const proximity = Math.max(0.15, 1 - distToTrain / 75);
        this.playRailClack(Math.min(1, absSpeed / 15) * proximity);
      }
    }

    if (this.idleGain) {
      const targetSimmer = Math.max(0, 1 - distToTrain / 26) * (0.025 + Math.abs(throttle) * 0.03);
      this.idleGain.gain.setTargetAtTime(targetSimmer, this.ctx.currentTime, 0.1);
    }

    if (this.waterGain) {
      const targetWater = Math.max(0, 1 - distToWater / 55) * 0.055;
      this.waterGain.gain.setTargetAtTime(targetWater, this.ctx.currentTime, 0.2);
    }

    // Smoothly balance background music volume (louder on Main Menu, pleasant in-game, ducked when Thomas speaks!)
    if (this.bgmAudio && !this.musicMuted) {
      const targetBgm = this.isSpeaking ? 0.09 : this.inMenu ? 0.52 : 0.25;
      this.bgmAudio.volume += (targetBgm - this.bgmAudio.volume) * Math.min(1, dt * 6.0);
    }
  }
}
