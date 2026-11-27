import * as THREE from 'three';
import { SoundEngine } from './audio.js';
import { SodorWorld } from './world.js';
import { ThomasTrain } from './train.js';
import { SagePlayer } from './sage.js';

// DOM Elements
const container = document.getElementById('canvas-container');
const loadingScreen = document.getElementById('loading-screen');
const loadingStatus = document.getElementById('loading-status');
const loadingBar = document.getElementById('loading-bar');
const overlay = document.getElementById('overlay');
const playBtn = document.getElementById('play-btn');
const installPwaBtn = document.getElementById('install-pwa-btn');
const iosPwaHint = document.getElementById('ios-pwa-hint');
const menuMusicBtn = document.getElementById('menu-music-btn');
const hudMusicBtn = document.getElementById('hud-music-btn');
const hud = document.getElementById('hud');

const locationNameEl = document.getElementById('location-name');
const locationDescEl = document.getElementById('location-desc');
const modeBadgeEl = document.getElementById('player-mode-badge');
const promptBoxEl = document.getElementById('prompt-box');
const promptTextEl = document.getElementById('prompt-text');
const thomasSpeechEl = document.getElementById('thomas-speech');
const thomasSpeechTextEl = document.getElementById('thomas-speech-text');

const trainHudEl = document.getElementById('train-hud');
const speedValueEl = document.getElementById('speed-value');
const speedBarFillEl = document.getElementById('speed-bar-fill');
const throttleStateEl = document.getElementById('throttle-state');
const throttleFillEl = document.getElementById('throttle-fill');

// Mobile Joystick & Two Buttons DOM
const joystickZoneEl = document.getElementById('joystick-zone');
const joystickBaseEl = document.getElementById('joystick-base');
const joystickKnobEl = document.getElementById('joystick-knob');
const btnActionEl = document.getElementById('btn-action');
const btnActionMainEl = document.getElementById('btn-action-main');
const btnActionSubEl = document.getElementById('btn-action-sub');
const btnWhistleEl = document.getElementById('btn-whistle');

const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

// Three.js Scene, Camera & Renderer
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.06, 800);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
container.appendChild(renderer.domElement);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Initialize Systems
const sound = new SoundEngine();
const world = new SodorWorld(scene);
const train = new ThomasTrain(scene, world.trackCurve);
const sage = new SagePlayer(scene, camera, renderer.domElement, sound);

// Connect Thomas's speech bubble UI to SoundEngine callbacks
let speechHideTimeout = null;
sound.onSpeechStart = (text) => {
  if (speechHideTimeout) clearTimeout(speechHideTimeout);
  thomasSpeechTextEl.textContent = `"${text}"`;
  thomasSpeechEl.classList.remove('hidden');
};
sound.onSpeechEnd = () => {
  speechHideTimeout = setTimeout(() => {
    thomasSpeechEl.classList.add('hidden');
  }, 900);
};

window.__SODOR_GAME__ = { scene, camera, world, train, sage, sound };

let greetedSageOnce = false;
let lastAnnouncedStop = 'The Tank Depot';

// Pointer Lock (Desktop) + Touch Mode (Mobile) Lifecycle
function syncMusicButtons() {
  const label = sound.musicMuted ? 'Music: OFF' : 'Music: ON';
  if (menuMusicBtn) menuMusicBtn.textContent = label;
  if (hudMusicBtn) hudMusicBtn.textContent = label;
}

if (menuMusicBtn) {
  menuMusicBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    sound.toggleMusicMute();
    syncMusicButtons();
  });
}
if (hudMusicBtn) {
  hudMusicBtn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    sound.toggleMusicMute();
    syncMusicButtons();
  });
}

function enterPlayMode() {
  sound.init();
  sound.setMenuMode(false);
  sage.isActive = true;
  overlay.classList.add('hidden');
  hud.classList.remove('hidden');
  playBtn.blur();

  if (!isTouchDevice && window.innerWidth > 900) {
    sage.controls.lock();
  }

  // Warm greeting from Thomas to Sage (if music's own 4-sec spoken intro is currently playing, wait until it finishes!)
  if (!greetedSageOnce) {
    greetedSageOnce = true;
    let delayMs = 350;
    if (sound.bgmAudio && !sound.bgmAudio.paused && !sound.musicMuted && sound.bgmAudio.currentTime < 4.1) {
      delayMs = Math.max(400, (4.3 - sound.bgmAudio.currentTime) * 1000);
    }
    setTimeout(() => {
      sound.speakLine('hello_how_are_you', { interrupt: false });
    }, delayMs);
  }
}

function pausePlayMode() {
  sage.isActive = false;
  sage.setJoystick(0, 0);
  sound.setMenuMode(true);
  overlay.classList.remove('hidden');
}

playBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  enterPlayMode();
});

renderer.domElement.addEventListener('click', () => {
  if (!sage.isActive) {
    enterPlayMode();
  } else if (!isTouchDevice && !sage.controls.isLocked && window.innerWidth > 900) {
    sound.init();
    sage.controls.lock();
  }
});

sage.controls.addEventListener('lock', () => {
  sage.isActive = true;
  overlay.classList.add('hidden');
  hud.classList.remove('hidden');
});

sage.controls.addEventListener('unlock', () => {
  if (!isTouchDevice) {
    pausePlayMode();
  }
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && sage.isActive && !sage.controls.isLocked) {
    pausePlayMode();
  }
});

// Shared Interaction Actions (used by both Keyboard & Mobile Two Buttons!)
function performInteractOrBoard() {
  sound.init();
  if (sage.isBoarded) {
    sage.exitTrain(train, world);
    updateModeHUD();
    sound.speakLine('exit_bye', { interrupt: true });
    return true;
  }

  const sw = world.findNearestSwitch(sage.position, 3.3);
  if (sw) {
    sw.toggle();
    sound.playSwitchClunk();
    return true;
  }

  if (train.distanceToPlayer(sage.position) < 5.6) {
    sage.boardTrain(train);
    updateModeHUD();
    sound.speakLine('board_welcome', { interrupt: true });
    return true;
  }

  return false;
}

function triggerWhistle() {
  sound.init();
  const played = sound.playWhistle();
  if (played) {
    train.triggerWhistleSteam();
  }
}

// =========================================================
// MOBILE CONTROLS: VIRTUAL ANALOG JOYSTICK + TWO BUTTONS
// =========================================================
function setupMobileControls() {
  let joyPointerId = null;
  const maxRadius = 38;

  const updateStickFromEvent = (e) => {
    const rect = joystickBaseEl.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const dist = Math.hypot(dx, dy);

    if (dist > maxRadius) {
      dx = (dx / dist) * maxRadius;
      dy = (dy / dist) * maxRadius;
    }

    joystickKnobEl.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    // Screen -dy (pushing up) maps to +joyY (forward)!
    sage.setJoystick(dx / maxRadius, -dy / maxRadius);
  };

  const resetStick = () => {
    joyPointerId = null;
    joystickKnobEl.style.transform = 'translate(0px, 0px)';
    sage.setJoystick(0, 0);
  };

  joystickZoneEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    sound.init();
    if (joyPointerId !== null) return;
    joyPointerId = e.pointerId;
    if (joystickZoneEl.setPointerCapture) {
      try { joystickZoneEl.setPointerCapture(e.pointerId); } catch (_) {}
    }
    updateStickFromEvent(e);
  });

  joystickZoneEl.addEventListener('pointermove', (e) => {
    if (e.pointerId !== joyPointerId) return;
    e.preventDefault();
    updateStickFromEvent(e);
  });

  joystickZoneEl.addEventListener('pointerup', (e) => {
    if (e.pointerId === joyPointerId) resetStick();
  });
  joystickZoneEl.addEventListener('pointercancel', (e) => {
    if (e.pointerId === joyPointerId) resetStick();
  });

  // BUTTON 1 (Primary Context Action: BOARD / HOP OFF / SWITCH / JUMP)
  btnActionEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    btnActionEl.classList.add('pressed');
    sound.init();

    // Try contextual interaction first (Exit if aboard, Pull Switch, or Board Train); otherwise Jump!
    const interacted = performInteractOrBoard();
    if (!interacted) {
      sage.triggerJump();
    }
  });
  const clearBtnAction = () => btnActionEl.classList.remove('pressed');
  btnActionEl.addEventListener('pointerup', clearBtnAction);
  btnActionEl.addEventListener('pointercancel', clearBtnAction);

  // BUTTON 2 (Whistle + Thomas Voice Line to Sage!)
  btnWhistleEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    btnWhistleEl.classList.add('pressed');
    sound.init();

    // Blow Thomas's real whistle MP3 + steam puff, then have Thomas speak to Sage!
    triggerWhistle();
    setTimeout(() => {
      sound.speakRandomChat({ isBoarded: sage.isBoarded, speed: train.speed });
    }, 550);
  });
  const clearBtnWhistle = () => btnWhistleEl.classList.remove('pressed');
  btnWhistleEl.addEventListener('pointerup', clearBtnWhistle);
  btnWhistleEl.addEventListener('pointercancel', clearBtnWhistle);
}

setupMobileControls();

// Desktop Keyboard Shortcuts (H = Whistle, T = Talk, E = Board/Exit/Switch)
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;

  if (e.code === 'KeyH') {
    if (sage.isBoarded || train.distanceToPlayer(sage.position) < 28) {
      triggerWhistle();
    }
  }

  if (e.code === 'KeyT') {
    if (sage.isBoarded || train.distanceToPlayer(sage.position) < 28) {
      sound.speakRandomChat({ isBoarded: sage.isBoarded, speed: train.speed });
    }
  }

  if (e.code === 'KeyE') {
    performInteractOrBoard();
  }
});

function updateModeHUD() {
  if (sage.isBoarded) {
    modeBadgeEl.textContent = 'ABOARD — NO. 1 THOMAS';
    modeBadgeEl.classList.remove('on-foot');
    modeBadgeEl.classList.add('aboard');
    trainHudEl.classList.remove('hidden');
  } else {
    modeBadgeEl.textContent = 'ON FOOT — SAGE';
    modeBadgeEl.classList.remove('aboard');
    modeBadgeEl.classList.add('on-foot');
    trainHudEl.classList.add('hidden');
  }
}

function updateHUD() {
  // Location Banner + Automatic Thomas Stop Announcements while riding with Sage!
  const focusPos = sage.isBoarded ? train.locoRoot.position : sage.position;
  const stop = world.getCurrentStop(focusPos);
  if (locationNameEl.textContent !== stop.name) {
    locationNameEl.textContent = stop.name;
    locationDescEl.textContent = stop.subtitle;

    if (sage.isBoarded && stop.name !== 'Sodor Mainline Loop' && stop.name !== lastAnnouncedStop) {
      lastAnnouncedStop = stop.name;
      const stopLineMap = {
        'The Countryside Bridge': 'stop_bridge',
        'The Busy Station': 'stop_station',
        'The Coastal Docks': 'stop_docks',
        'The Tank Depot': 'stop_depot'
      };
      const lineId = stopLineMap[stop.name];
      if (lineId) {
        sound.speakLine(lineId, { interrupt: false });
      }
    }
  }

  // Update Mobile Action Button 1 Label & Desktop Prompt dynamically!
  const nearbySwitch = !sage.isBoarded ? world.findNearestSwitch(sage.position, 3.3) : null;
  const canBoard = !sage.isBoarded && !nearbySwitch && train.distanceToPlayer(sage.position) < 5.6;

  if (sage.isBoarded) {
    btnActionMainEl.textContent = 'EXIT';
    btnActionSubEl.textContent = 'HOP OFF';
    btnActionEl.classList.add('highlight-interact');
  } else if (nearbySwitch) {
    btnActionMainEl.textContent = 'SWITCH';
    btnActionSubEl.textContent = 'PULL LEVER';
    btnActionEl.classList.add('highlight-interact');
  } else if (canBoard) {
    btnActionMainEl.textContent = 'BOARD';
    btnActionSubEl.textContent = 'HOP ABOARD';
    btnActionEl.classList.add('highlight-interact');
  } else {
    btnActionMainEl.textContent = 'JUMP';
    btnActionSubEl.textContent = 'ON FOOT';
    btnActionEl.classList.remove('highlight-interact');
  }

  let prompt = null;
  if (sage.isBoarded) {
    prompt = '[T] Talk   •   [H] Whistle   •   [E] Exit';
  } else if (nearbySwitch) {
    prompt = `[E] ${nearbySwitch.label}`;
  } else if (canBoard) {
    prompt = '[E] Board Train   •   [T] Talk   •   [H] Whistle';
  } else if (train.distanceToPlayer(sage.position) < 18) {
    prompt = '[T] Talk to Thomas   •   [H] Blow Whistle';
  }

  if (prompt) {
    promptTextEl.textContent = prompt;
    promptBoxEl.classList.remove('hidden');
  } else {
    promptBoxEl.classList.add('hidden');
  }

  // Train Throttle & Speedometer Gauge
  if (sage.isBoarded) {
    const kmh = Math.abs(train.speed) * 3.6;
    speedValueEl.textContent = kmh.toFixed(1);
    const pct = Math.min(100, (Math.abs(train.speed) / train.maxForwardSpeed) * 100);
    speedBarFillEl.style.width = `${pct.toFixed(1)}%`;

    if (train.braking) {
      throttleStateEl.textContent = 'STEAM BRAKE';
      throttleStateEl.style.color = '#ff6b6b';
    } else if (train.throttle > 0.08) {
      throttleStateEl.textContent = `FWD ${Math.round(train.throttle * 100)}%`;
      throttleStateEl.style.color = '#3bd671';
    } else if (train.throttle < -0.08) {
      throttleStateEl.textContent = `REV ${Math.round(Math.abs(train.throttle) * 100)}%`;
      throttleStateEl.style.color = '#f5c242';
    } else {
      throttleStateEl.textContent = 'COAST / IDLE';
      throttleStateEl.style.color = '#cfe4ff';
    }

    if (train.throttle >= 0) {
      throttleFillEl.style.left = '50%';
      throttleFillEl.style.width = `${(train.throttle * 50).toFixed(1)}%`;
      throttleFillEl.style.background = '#3bd671';
    } else {
      const w = Math.abs(train.throttle) * 50;
      throttleFillEl.style.left = `${(50 - w).toFixed(1)}%`;
      throttleFillEl.style.width = `${w.toFixed(1)}%`;
      throttleFillEl.style.background = '#f5c242';
    }
  }
}

// Load ./thomas.glb and Start Render Loop
async function start() {
  loadingBar.style.width = '20%';
  await train.loadModel((ratio) => {
    const pct = 20 + Math.round(ratio * 75);
    loadingBar.style.width = `${pct}%`;
  });

  loadingBar.style.width = '100%';
  loadingStatus.textContent = 'All aboard!';

  setTimeout(() => {
    loadingScreen.classList.add('hidden');
    overlay.classList.remove('hidden');
    hud.classList.remove('hidden');
  }, 200);

  const clock = new THREE.Clock();
  let elapsed = 0;

  function animate() {
    requestAnimationFrame(animate);

    const dt = Math.min(clock.getDelta(), 0.05);
    elapsed += dt;

    // Update Thomas & Coach spline physics + procedural animations
    const driveInput = sage.isBoarded
      ? {
          forward: sage.keys.w,
          reverse: sage.keys.s,
          analogThrottle: sage.joyY,
          brake: sage.keys.space
        }
      : null;

    train.voiceAmplitude = sound.getVoiceAmplitude();
    train.update(dt, elapsed, driveInput, sage.position);

    // Update Sage character physics & procedural body animations
    sage.update(dt, world, train);

    // Update World (sunlight shadows, turntable, switches, water waves, clouds)
    const focusPos = sage.isBoarded ? train.locoRoot.position : sage.position;
    world.update(dt, elapsed, focusPos);

    // Update Web Audio Engine
    const distToTrain = sage.isBoarded ? 1.0 : train.distanceToPlayer(sage.position);
    const distToWater = world.getDistanceToWater(focusPos.x, focusPos.z);
    sound.update({
      wheelAngle: train.wheelAngle,
      speed: train.speed,
      throttle: train.throttle,
      distToTrain,
      distToWater,
      dt
    });

    updateHUD();
    renderer.render(scene, camera);
  }

  animate();
}

start();

// =========================================================
// PROGRESSIVE WEB APP (PWA): SERVICE WORKER & INSTALL PROMPT
// =========================================================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Service Worker registration skipped:', err);
    });
  });
}

let deferredInstallPrompt = null;
const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches ||
  window.navigator.standalone === true;

if (!isStandalone) {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installPwaBtn) installPwaBtn.classList.remove('hidden');
  });

  if (installPwaBtn) {
    installPwaBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installPwaBtn.classList.add('hidden');
    });
  }

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    if (installPwaBtn) installPwaBtn.classList.add('hidden');
  });

  // Show Add-to-Home-Screen tip on iOS Safari when not yet installed
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  if (isIOS && iosPwaHint) {
    iosPwaHint.classList.remove('hidden');
  }
}
