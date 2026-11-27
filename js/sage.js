import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';

// First-Person Boy Character "Sage" — Kid Scale, Visible 3D Arms/Striped Shirt/Sneakers & Procedural Poses
export class SagePlayer {
  constructor(scene, camera, domElement, soundEngine) {
    this.scene = scene;
    this.camera = camera;
    this.sound = soundEngine;

    // PointerLockControls for crisp 360 mouse look (including straight down at Sage's hands & feet!)
    // Safely catch Promise rejection if running inside an embedded webview that disallows Pointer Lock
    if (domElement.requestPointerLock) {
      const rawLock = domElement.requestPointerLock.bind(domElement);
      domElement.requestPointerLock = (...args) => {
        try {
          const res = rawLock(...args);
          if (res && typeof res.catch === 'function') res.catch(() => {});
          return res;
        } catch (_) {
          return undefined;
        }
      };
    }

    this.controls = new PointerLockControls(camera, domElement);
    this.controls.minPolarAngle = 0.08;
    this.controls.maxPolarAngle = Math.PI - 0.06;
    this.isActive = false; // Active gameplay state (works with Pointer Lock AND drag-look fallback)

    // Kid-proportioned height (Sage is a small boy ~1.24m tall, eye level 1.18m)
    this.standingEyeHeight = 1.18;
    this.seatedEyeOffset = 0.74; // Clear eye height above coach bench seat

    // Start Sage in the Tank Depot right beside Thomas's smiling face & open-top coach!
    this.position = new THREE.Vector3(-4.0, 0.0, 3.8);
    this.velocity = new THREE.Vector3();
    this.verticalVel = 0;
    this.onGround = true;
    this.currentSurface = 'stone';

    this.walkSpeed = 6.2;
    this.jumpSpeed = 5.4;
    this.gravity = 15.0;

    // Movement & Action Input (Keyboard + Mobile Analog Joystick)
    this.keys = {
      w: false,
      a: false,
      s: false,
      d: false,
      space: false
    };
    this.joyX = 0; // -1 (left) .. +1 (right)
    this.joyY = 0; // -1 (down/reverse) .. +1 (up/forward)
    this.jumpRequested = false;

    // Animation state
    this.isBoarded = false;
    this.lastCoachYaw = 0;
    this.walkCycle = 0;
    this.lastStepHalfCycle = 0;
    this.moveBlend = 0;
    this.boardBlend = 0;
    this.jumpBlend = 0;

    // 3D Body Rig (anchored at Sage's feet/hips in world space, yaws with camera!)
    this.bodyRoot = new THREE.Group();
    this.scene.add(this.bodyRoot);
    this._buildStylizedSageBody();
    this._bindKeyboard();
    this._bindDragLookFallback(domElement);

    // Initialize camera look direction toward Thomas at (0, 1.6, 2.5)
    this.camera.position.set(this.position.x, this.position.y + this.standingEyeHeight, this.position.z);
    this.camera.lookAt(0, 1.65, 2.2);
  }

  _createStripedShirtTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const stripes = 8;
    const stripeH = canvas.height / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#e63e3e' : '#fff7e8'; // Classic cheerful red & cream boy's striped tee!
      ctx.fillRect(0, i * stripeH, canvas.width, stripeH);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  _buildStylizedSageBody() {
    const shirtTex = this._createStripedShirtTexture();
    const shirtMat = new THREE.MeshStandardMaterial({ map: shirtTex, roughness: 0.78 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xffcfa8, roughness: 0.68 });
    const shortsMat = new THREE.MeshStandardMaterial({ color: 0x265999, roughness: 0.82 });
    const sockMat = new THREE.MeshStandardMaterial({ color: 0xf7f7f7, roughness: 0.8 });
    const shoeRedMat = new THREE.MeshStandardMaterial({ color: 0xd93638, roughness: 0.55 });
    const shoeSoleMat = new THREE.MeshStandardMaterial({ color: 0xf5f5f2, roughness: 0.7 });

    // Torso (positioned slightly back from eye centerline so looking down shows Sage's striped chest cleanly!)
    this.pelvisGroup = new THREE.Group();
    this.pelvisGroup.position.set(0, 0.54, -0.06);
    this.bodyRoot.add(this.pelvisGroup);

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.135, 0.42, 14), shirtMat);
    torso.scale.set(1.12, 1, 0.78);
    torso.position.set(0, 0.25, 0);
    torso.castShadow = true;
    this.pelvisGroup.add(torso);

    const shortsWaist = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.14, 14), shortsMat);
    shortsWaist.scale.set(1.1, 1, 0.8);
    shortsWaist.position.set(0, 0.02, 0);
    this.pelvisGroup.add(shortsWaist);

    // Build Left & Right Legs + Sneakers
    this.leftLeg = this._createLeg(shortsMat, skinMat, sockMat, shoeRedMat, shoeSoleMat, -0.095);
    this.rightLeg = this._createLeg(shortsMat, skinMat, sockMat, shoeRedMat, shoeSoleMat, 0.095);
    this.pelvisGroup.add(this.leftLeg.hip, this.rightLeg.hip);

    // Build Left & Right Arms + Hands (in striped short sleeves!)
    this.shoulderMount = new THREE.Group();
    this.shoulderMount.position.set(0, 0.43, 0.02);
    this.pelvisGroup.add(this.shoulderMount);

    this.leftArm = this._createArm(shirtMat, skinMat, -0.195);
    this.rightArm = this._createArm(shirtMat, skinMat, 0.195);
    this.shoulderMount.add(this.leftArm.shoulder, this.rightArm.shoulder);
  }

  _createLeg(shortsMat, skinMat, sockMat, shoeRedMat, shoeSoleMat, xOffset) {
    const hip = new THREE.Group();
    hip.position.set(xOffset, 0, 0.02);

    // Denim shorts leg + upper leg
    const shortLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.062, 0.17, 12), shortsMat);
    shortLeg.position.y = -0.085;
    shortLeg.castShadow = true;
    hip.add(shortLeg);

    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.046, 0.12, 12), skinMat);
    thigh.position.y = -0.20;
    hip.add(thigh);

    // Knee joint
    const knee = new THREE.Group();
    knee.position.set(0, -0.25, 0);
    hip.add(knee);

    const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.039, 0.18, 12), skinMat);
    shin.position.y = -0.09;
    shin.castShadow = true;
    knee.add(shin);

    const sock = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.042, 0.09, 12), sockMat);
    sock.position.y = -0.20;
    knee.add(sock);

    // Stylized Kid's Red-and-White Sneaker pointing forward (+Z)!
    const ankle = new THREE.Group();
    ankle.position.set(0, -0.25, 0);
    knee.add(ankle);

    const sole = new THREE.Mesh(new THREE.BoxGeometry(0.105, 0.032, 0.22), shoeSoleMat);
    sole.position.set(0, -0.024, 0.045);
    sole.castShadow = true;
    ankle.add(sole);

    const upper = new THREE.Mesh(new THREE.BoxGeometry(0.098, 0.062, 0.16), shoeRedMat);
    upper.position.set(0, 0.018, 0.028);
    upper.castShadow = true;
    ankle.add(upper);

    const toeCap = new THREE.Mesh(new THREE.SphereGeometry(0.049, 12, 10), shoeSoleMat);
    toeCap.scale.set(1.0, 0.65, 1.15);
    toeCap.position.set(0, 0.004, 0.115);
    ankle.add(toeCap);

    // White laces detail
    const laces = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.015, 0.06), shoeSoleMat);
    laces.position.set(0, 0.052, 0.045);
    ankle.add(laces);

    return { hip, knee, ankle };
  }

  _createArm(shirtMat, skinMat, xOffset) {
    const shoulder = new THREE.Group();
    shoulder.position.set(xOffset, 0, 0);

    // Striped T-Shirt Short Sleeve
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.05, 0.14, 12), shirtMat);
    sleeve.position.y = -0.065;
    sleeve.castShadow = true;
    shoulder.add(sleeve);

    const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.036, 0.11, 10), skinMat);
    upperArm.position.y = -0.16;
    shoulder.add(upperArm);

    const elbow = new THREE.Group();
    elbow.position.set(0, -0.21, 0);
    shoulder.add(elbow);

    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.031, 0.20, 10), skinMat);
    forearm.position.y = -0.10;
    forearm.castShadow = true;
    elbow.add(forearm);

    const hand = new THREE.Group();
    hand.position.set(0, -0.21, 0);
    elbow.add(hand);

    const palm = new THREE.Mesh(new THREE.SphereGeometry(0.042, 12, 10), skinMat);
    palm.scale.set(0.88, 1.12, 0.68);
    palm.castShadow = true;
    hand.add(palm);

    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.013, 0.025, 4, 6), skinMat);
    thumb.position.set(xOffset < 0 ? 0.034 : -0.034, 0.008, 0.022);
    thumb.rotation.z = xOffset < 0 ? -0.5 : 0.5;
    hand.add(thumb);

    return { shoulder, elbow, hand };
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyW' || e.code === 'ArrowUp') this.keys.w = true;
      if (e.code === 'KeyS' || e.code === 'ArrowDown') this.keys.s = true;
      if (e.code === 'KeyA' || e.code === 'ArrowLeft') this.keys.a = true;
      if (e.code === 'KeyD' || e.code === 'ArrowRight') this.keys.d = true;
      if (e.code === 'Space') this.keys.space = true;
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyW' || e.code === 'ArrowUp') this.keys.w = false;
      if (e.code === 'KeyS' || e.code === 'ArrowDown') this.keys.s = false;
      if (e.code === 'KeyA' || e.code === 'ArrowLeft') this.keys.a = false;
      if (e.code === 'KeyD' || e.code === 'ArrowRight') this.keys.d = false;
      if (e.code === 'Space') this.keys.space = false;
    });
  }

  _bindDragLookFallback(domElement) {
    // Multi-touch & mouse-drag look (tracks a dedicated pointerId so left thumb can use joystick simultaneously!)
    let lookPointerId = null;
    let lastX = 0;
    let lastY = 0;
    const euler = new THREE.Euler(0, 0, 0, 'YXZ');

    domElement.addEventListener('pointerdown', (e) => {
      if (!this.isActive || this.controls.isLocked) return;
      // Ignore touches starting on interactive UI controls (joystick or buttons)
      if (e.target.closest && e.target.closest('.joystick-zone, .mobile-buttons, button')) return;
      if (lookPointerId !== null) return;

      lookPointerId = e.pointerId;
      lastX = e.clientX;
      lastY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
      if (e.pointerId !== lookPointerId || !this.isActive || this.controls.isLocked) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;

      const sensitivity = e.pointerType === 'touch' ? 0.0058 : 0.0045;
      euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
      euler.y -= dx * sensitivity;
      euler.x = THREE.MathUtils.clamp(euler.x - dy * sensitivity, -Math.PI * 0.48, Math.PI * 0.48);
      this.camera.quaternion.setFromEuler(euler);
    });

    const endLook = (e) => {
      if (e.pointerId === lookPointerId) {
        lookPointerId = null;
      }
    };
    window.addEventListener('pointerup', endLook);
    window.addEventListener('pointercancel', endLook);
  }

  setJoystick(x, y) {
    this.joyX = THREE.MathUtils.clamp(x, -1, 1);
    this.joyY = THREE.MathUtils.clamp(y, -1, 1);
  }

  triggerJump() {
    this.jumpRequested = true;
  }

  boardTrain(train) {
    this.isBoarded = true;
    this.verticalVel = 0;
    const anchors = train.getCoachRideAnchors();
    this.lastCoachYaw = anchors.coachYaw;
    // Camera default forward is -Z, so add Math.PI to face +Z toward Thomas & coach front handrail!
    const euler = new THREE.Euler(-0.14, anchors.coachYaw + Math.PI, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(euler);
  }

  exitTrain(train, world) {
    this.isBoarded = false;
    const exitPos = train.getExitPosition(world);
    this.position.copy(exitPos);
    this.verticalVel = 0;
    this.onGround = true;
  }

  // Extract camera horizontal heading & vertical pitch
  _getCameraAngles() {
    const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    // Note: in Three.js camera looks down -Z, so body +Z forward is euler.y + Math.PI!
    return {
      bodyYaw: euler.y + Math.PI,
      pitch: euler.x
    };
  }

  update(dt, world, train) {
    const { bodyYaw } = this._getCameraAngles();

    if (!this.isBoarded) {
      // === ON FOOT MOVEMENT & JUMPING ===
      const forward = new THREE.Vector3();
      this.camera.getWorldDirection(forward);
      forward.y = 0;
      if (forward.lengthSq() > 0.0001) forward.normalize();

      const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();

      const moveDir = new THREE.Vector3();
      let inputMag = 0;
      if (this.isActive || this.controls.isLocked) {
        let fwdAmt = (this.keys.w ? 1 : 0) - (this.keys.s ? 1 : 0) + this.joyY;
        let rightAmt = (this.keys.d ? 1 : 0) - (this.keys.a ? 1 : 0) + this.joyX;
        inputMag = Math.min(1, Math.hypot(fwdAmt, rightAmt));
        if (inputMag > 0.04) {
          moveDir.addScaledVector(forward, fwdAmt).addScaledVector(right, rightAmt);
          if (moveDir.lengthSq() > 0.0001) moveDir.normalize();
        }
      }

      const targetVx = moveDir.x * this.walkSpeed * inputMag;
      const targetVz = moveDir.z * this.walkSpeed * inputMag;
      this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, targetVx, Math.min(1, dt * 14));
      this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, targetVz, Math.min(1, dt * 14));

      this.position.x += this.velocity.x * dt;
      this.position.z += this.velocity.z * dt;

      // Jump with Spacebar or Mobile Action Button
      const wantsJump = this.keys.space || this.jumpRequested;
      this.jumpRequested = false;
      if ((this.isActive || this.controls.isLocked) && wantsJump && this.onGround) {
        this.verticalVel = this.jumpSpeed;
        this.onGround = false;
        this.sound.playJump(false);
      }

      this.verticalVel -= this.gravity * dt;
      this.position.y += this.verticalVel * dt;

      // Resolve world obstacles + train solid hull when on foot
      world.resolvePlayerCollision(this.position, 0.42);
      this._resolveTrainFootCollision(train);

      const surf = world.getWalkableSurface(this.position.x, this.position.z, this.position.y);
      this.currentSurface = surf.surface;

      if (this.position.y <= surf.y) {
        if (!this.onGround && this.verticalVel < -2.5) {
          this.sound.playJump(true);
        }
        this.position.y = surf.y;
        this.verticalVel = 0;
        this.onGround = true;
      } else {
        this.onGround = false;
      }

      const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      const speedNorm = Math.min(1, horizSpeed / this.walkSpeed);
      this.moveBlend = THREE.MathUtils.lerp(this.moveBlend, this.onGround ? speedNorm : 0.25, Math.min(1, dt * 10));
      this.jumpBlend = THREE.MathUtils.lerp(this.jumpBlend, this.onGround ? 0 : 1, Math.min(1, dt * 12));
      this.boardBlend = THREE.MathUtils.lerp(this.boardBlend, 0, Math.min(1, dt * 10));

      if (this.onGround && horizSpeed > 0.35) {
        this.walkCycle += horizSpeed * dt * 2.55;
        const stepIdx = Math.floor(this.walkCycle / Math.PI);
        if (stepIdx !== this.lastStepHalfCycle) {
          this.lastStepHalfCycle = stepIdx;
          this.sound.playFootstep(this.currentSurface);
        }
      }

      // Subtle head-bob synced to Sage's stride
      const headBob = this.onGround ? Math.abs(Math.cos(this.walkCycle)) * 0.038 * this.moveBlend : 0;
      this.camera.position.set(
        this.position.x,
        this.position.y + this.standingEyeHeight + headBob,
        this.position.z
      );

      // Anchor Sage's 3D body at his feet & yaw with camera (spine slightly behind eyes so collar never blocks forward view)
      this.bodyRoot.position.copy(this.position);
      this.bodyRoot.rotation.set(0, bodyYaw, 0);
      this.pelvisGroup.position.set(0, 0.54 + headBob * 0.5, -0.13);

      this._animateWalkingAndJumpingPose();
    } else {
      // === SEATED ABOARD THOMAS'S OPEN-TOP PASSENGER COACH ===
      const anchors = train.getCoachRideAnchors();
      this.position.copy(anchors.seatWorld);

      // Rotate camera yaw smoothly with coach heading around curves while preserving free mouse look!
      const rawDeltaYaw = anchors.coachYaw - this.lastCoachYaw;
      const deltaYaw = Math.atan2(Math.sin(rawDeltaYaw), Math.cos(rawDeltaYaw));
      this.lastCoachYaw = anchors.coachYaw;
      if (Math.abs(deltaYaw) > 0.00001) {
        const camEuler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
        camEuler.y += deltaYaw;
        this.camera.quaternion.setFromEuler(camEuler);
      }

      this.boardBlend = THREE.MathUtils.lerp(this.boardBlend, 1, Math.min(1, dt * 9));
      this.moveBlend = THREE.MathUtils.lerp(this.moveBlend, 0, Math.min(1, dt * 10));
      this.jumpBlend = THREE.MathUtils.lerp(this.jumpBlend, 0, Math.min(1, dt * 10));

      // Place camera at seated eye height right above the coach seat
      this.camera.position.set(
        anchors.seatWorld.x,
        anchors.seatWorld.y + this.seatedEyeOffset,
        anchors.seatWorld.z
      );

      // Orient Sage's seated body with the passenger coach so his legs sit on the bench
      // and his hands grip the coach's front brass safety handrail!
      this.bodyRoot.position.set(anchors.seatWorld.x, anchors.floorWorld.y, anchors.seatWorld.z);
      this.bodyRoot.rotation.set(0, anchors.coachYaw, 0);
      this.pelvisGroup.position.set(0, 0.34, -0.08);

      this._animateSeatedCoachPose();
    }
  }

  _resolveTrainFootCollision(train) {
    // Keep on-foot Sage from walking straight through the middle of Thomas's boiler
    const locoLocal = train.locoRoot.worldToLocal(this.position.clone());
    const halfW = 1.32;
    const halfL = train.locoHalfLength + 0.25;
    if (Math.abs(locoLocal.x) < halfW && Math.abs(locoLocal.z) < halfL && locoLocal.y < 3.2) {
      const pushX = halfW - Math.abs(locoLocal.x);
      const pushZ = halfL - Math.abs(locoLocal.z);
      if (pushX < pushZ) {
        locoLocal.x = Math.sign(locoLocal.x || 1) * halfW;
      } else {
        locoLocal.z = Math.sign(locoLocal.z || 1) * halfL;
      }
      const worldPushed = train.locoRoot.localToWorld(locoLocal);
      this.position.x = worldPushed.x;
      this.position.z = worldPushed.z;
    }
  }

  _animateWalkingAndJumpingPose() {
    const s = Math.sin(this.walkCycle) * this.moveBlend;
    const c = Math.cos(this.walkCycle) * this.moveBlend;
    const j = this.jumpBlend;

    // Legs: opposite swing cycles when walking; bent knees when jumping!
    // Note: around local X on our bodyRoot (+Z forward), negative rotation.x swings limb FORWARD (+Z)!
    const leftHipWalk = -s * 0.68;
    const rightHipWalk = s * 0.68;
    const leftKneeWalk = Math.max(0, c) * 0.62;
    const rightKneeWalk = Math.max(0, -c) * 0.62;

    this.leftLeg.hip.rotation.set(THREE.MathUtils.lerp(leftHipWalk, -0.58, j), 0, 0);
    this.rightLeg.hip.rotation.set(THREE.MathUtils.lerp(rightHipWalk, -0.52, j), 0, 0);
    this.leftLeg.knee.rotation.set(THREE.MathUtils.lerp(leftKneeWalk, 0.98, j), 0, 0);
    this.rightLeg.knee.rotation.set(THREE.MathUtils.lerp(rightKneeWalk, 0.92, j), 0, 0);

    // Arms: natural opposite arm-and-leg swing (left arm forward when right leg is forward!)
    // Slightly pitched forward so looking down or running clearly shows Sage's hands & striped sleeves!
    const leftArmWalk = -0.18 + s * 0.62;
    const rightArmWalk = -0.18 - s * 0.62;
    const leftElbowWalk = -0.32 - Math.max(0, -s) * 0.35;
    const rightElbowWalk = -0.32 - Math.max(0, s) * 0.35;

    // Jumping raises both arms forward/upward!
    this.leftArm.shoulder.rotation.set(
      THREE.MathUtils.lerp(leftArmWalk, -1.05, j),
      0.06,
      THREE.MathUtils.lerp(0.08, 0.24, j)
    );
    this.rightArm.shoulder.rotation.set(
      THREE.MathUtils.lerp(rightArmWalk, -1.05, j),
      -0.06,
      THREE.MathUtils.lerp(-0.08, -0.24, j)
    );
    this.leftArm.elbow.rotation.set(THREE.MathUtils.lerp(leftElbowWalk, -0.45, j), 0, 0);
    this.rightArm.elbow.rotation.set(THREE.MathUtils.lerp(rightElbowWalk, -0.45, j), 0, 0);
  }

  _animateSeatedCoachPose() {
    // Seated pose on the wooden coach bench: thighs horizontal, knees bent with sneakers resting on floorboards!
    this.leftLeg.hip.rotation.set(-1.42, 0.08, 0);
    this.rightLeg.hip.rotation.set(-1.42, -0.08, 0);
    this.leftLeg.knee.rotation.set(1.42, 0, 0);
    this.rightLeg.knee.rotation.set(1.42, 0, 0);

    // Arms extended forward so both of Sage's hands rest right on the coach's front brass safety rail!
    this.leftArm.shoulder.rotation.set(-1.34, -0.06, 0.04);
    this.rightArm.shoulder.rotation.set(-1.34, 0.06, -0.04);
    this.leftArm.elbow.rotation.set(-0.22, 0, 0);
    this.rightArm.elbow.rotation.set(-0.22, 0, 0);
  }
}
