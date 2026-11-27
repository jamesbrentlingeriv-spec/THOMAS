import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TRACK_GAUGE, RAIL_TOP_OFFSET } from './world.js';

export class ThomasTrain {
  constructor(scene, trackCurve) {
    this.scene = scene;
    this.trackCurve = trackCurve;
    this.trackLength = trackCurve.getLength();

    // Precompute arc-length lookup table for exact linear speed along spline
    this.lutSteps = 1200;
    this.uSamples = this.trackCurve.getSpacedPoints(this.lutSteps);

    // Train state along spline (start parked right on the Tank Depot front apron!)
    this.distance = this._findDistanceNearestTo(new THREE.Vector3(0, 0, 2.5));
    this.speed = 0;          // meters / second (+ forward, - reverse)
    this.maxForwardSpeed = 16.5;
    this.maxReverseSpeed = 8.5;
    this.throttle = 0;       // -1 .. +1
    this.braking = false;
    this.accelSmoothed = 0;

    // Procedural animation state
    this.wheelRadius = 0.60;
    this.wheelAngle = 0;
    this.coachWheelRadius = 0.36;
    this.coachWheelAngle = 0;

    this.wheelTargets = [];       // Rigged wheel bones or static wheel pivots
    this.rodTargets = [];         // Coupling / side rods
    this.eyeTargets = [];         // Optional subtle eye controllers if present
    this.faceTarget = null;       // Face controller for expressive talking animation!
    this.voiceAmplitude = 0;      // 0..1 live voice level from SoundEngine
    this.coachWheelMeshes = [];

    // Root scene groups
    this.locoRoot = new THREE.Group();     // Follows spline position + tangent
    this.chassisPivot = new THREE.Group(); // Sinusoidal rocking & idle vibration
    this.locoRoot.add(this.chassisPivot);
    this.scene.add(this.locoRoot);

    this.funnelLocalPos = new THREE.Vector3(0, 3.25, 2.05);
    this.whistleLocalPos = new THREE.Vector3(0, 3.15, -0.45);
    this.locoHalfLength = 3.5;

    // Coupled Open-Top Wooden Passenger Coach
    this.coachHalfLength = 2.25;
    this.couplingGap = 0.95;
    this.coachRoot = new THREE.Group();
    this.coachBodyPivot = new THREE.Group();
    this.coachRoot.add(this.coachBodyPivot);
    this.scene.add(this.coachRoot);

    // Articulated drawbar coupling between Thomas and Coach
    this.drawbarMesh = null;

    // Funnel & Whistle Steam Particle Pool
    this.smokeParticles = [];
    this.smokeSpawnAccum = 0;
    this.whistleBurstTimer = 0;

    this._buildPassengerCoach();
    this._buildCouplingDrawbar();
    this._initSmokePool();
    this._updateSplineTransforms(0);
  }

  _findDistanceNearestTo(targetVec) {
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i <= this.lutSteps; i++) {
      const d = this.uSamples[i].distanceToSquared(targetVec);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    return (bestIdx / this.lutSteps) * this.trackLength;
  }

  async loadModel(onProgress) {
    const loader = new GLTFLoader();
    const urls = ['./thomas.glb', './thomas_the_tank_engine_rigged.glb'];
    let gltf = null;
    let lastErr = null;

    for (const url of urls) {
      try {
        gltf = await new Promise((resolve, reject) => {
          loader.load(
            url,
            (res) => resolve(res),
            (evt) => {
              if (onProgress && evt.total > 0) {
                onProgress(evt.loaded / evt.total);
              }
            },
            (err) => reject(err)
          );
        });
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!gltf) {
      console.warn('Could not load ./thomas.glb, using fallback locomotive mesh:', lastErr);
      this._buildFallbackThomas();
      return;
    }

    const model = gltf.scene;

    // 1. Enable shadow casting/receiving on all solid child meshes; hide baked shadow quads
    model.traverse((child) => {
      if (child.isMesh) {
        const matName = child.material?.name || '';
        const isShadowPlane = /shadow/i.test(child.name) || /shadow/i.test(matName);
        if (isShadowPlane) {
          child.visible = false;
          child.castShadow = false;
          child.receiveShadow = false;
        } else {
          child.castShadow = true;
          child.receiveShadow = true;
          child.frustumCulled = false; // Prevent SkinnedMesh culling at grazing camera angles
          if (child.material) {
            child.material.roughness = THREE.MathUtils.clamp(child.material.roughness ?? 0.55, 0.25, 0.85);
          }
        }
      }
    });

    // 2. Compute accurate skinned/world bounding box (excluding hidden helper planes)
    model.updateMatrixWorld(true);
    const rawBox = new THREE.Box3();
    model.traverse((child) => {
      if (child.isMesh && child.visible) {
        const meshBox = new THREE.Box3().setFromObject(child, true);
        rawBox.union(meshBox);
      }
    });

    const rawSize = new THREE.Vector3();
    const rawCenter = new THREE.Vector3();
    rawBox.getSize(rawSize);
    rawBox.getCenter(rawCenter);

    // 3. Auto-orient if model's long axis were X instead of Z, then normalize scale to TRACK_GAUGE!
    const normWrapper = new THREE.Group();
    normWrapper.add(model);

    if (rawSize.x > rawSize.z * 1.25) {
      model.rotation.y = Math.PI * 0.5;
      model.updateMatrixWorld(true);
      rawBox.makeEmpty();
      model.traverse((child) => {
        if (child.isMesh && child.visible) {
          rawBox.union(new THREE.Box3().setFromObject(child, true));
        }
      });
      rawBox.getSize(rawSize);
      rawBox.getCenter(rawCenter);
    }

    // Standard locomotive body-to-track-gauge proportion (~1.56x gauge width so wheel treads sit on rails)
    const targetBodyWidth = TRACK_GAUGE * 1.56; // ~2.34m
    const scaleFactor = rawSize.x > 0.001 ? targetBodyWidth / rawSize.x : 1.0;

    normWrapper.scale.setScalar(scaleFactor);
    // Center X and Z; align bottom of wheels (rawBox.min.y) cleanly to y = 0 (rail head)
    model.position.set(
      -rawCenter.x,
      -rawBox.min.y,
      -rawCenter.z
    );

    this.chassisPivot.add(normWrapper);
    this.chassisPivot.updateMatrixWorld(true);

    // Measure normalized dimensions in chassisPivot space
    const normBox = new THREE.Box3();
    model.traverse((child) => {
      if (child.isMesh && child.visible) {
        normBox.union(new THREE.Box3().setFromObject(child, true));
      }
    });
    // Convert world box corners to chassisPivot local
    const minLocal = this.chassisPivot.worldToLocal(normBox.min.clone());
    const maxLocal = this.chassisPivot.worldToLocal(normBox.max.clone());
    const normHeight = Math.abs(maxLocal.y - minLocal.y);
    const normLength = Math.abs(maxLocal.z - minLocal.z);
    this.locoHalfLength = normLength * 0.5;

    // 4. Traverse scene graph to auto-detect wheels, axles, coupling rods & funnel!
    this._detectProceduralRigTargets(model, scaleFactor, minLocal, maxLocal, normHeight);

    this._updateSplineTransforms(0);
  }

  _detectProceduralRigTargets(model, scaleFactor, minLocal, maxLocal, normHeight) {
    const wheelNodes = [];
    const rodNodes = [];
    let funnelNode = null;

    model.traverse((node) => {
      const n = node.name || '';
      // Detect rigged wheel control bones/nodes (e.g. wheel_a_ctrl, wheel_b_ctrl, wheel_c_ctrl)
      if (/wheel.*ctrl|axle.*ctrl|^wheel_[abc]/i.test(n)) {
        wheelNodes.push(node);
      } else if (/chain_bar|side_rod|coupling.*rod|rod.*ctrl/i.test(n)) {
        rodNodes.push(node);
      } else if (/smokestack|funnel|chimney|smoke_stack/i.test(n)) {
        funnelNode = node;
      } else if (/eye_[lr]_ctrl/i.test(n)) {
        this.eyeTargets.push({ node, baseRotY: node.rotation.y, baseRotZ: node.rotation.z });
      } else if (/face_ctrl/i.test(n)) {
        this.faceTarget = {
          node,
          basePosY: node.position.y,
          baseScaleX: node.scale.x,
          baseScaleY: node.scale.y,
          baseScaleZ: node.scale.z
        };
      }
    });

    if (wheelNodes.length > 0) {
      // Rigged bone/controller setup (exact match for thomas.glb + general rigged locomotives)
      const wp = new THREE.Vector3();
      wheelNodes[0].getWorldPosition(wp);
      const wheelLocal = this.chassisPivot.worldToLocal(wp.clone());
      // Wheel radius = height of axle center above bottom of wheel!
      this.wheelRadius = Math.max(0.28, wheelLocal.y - minLocal.y);

      for (const wn of wheelNodes) {
        this.wheelTargets.push({
          type: 'bone',
          node: wn,
          baseRotX: wn.rotation.x
        });
      }

      for (const rn of rodNodes) {
        const parentIsWheel = wheelNodes.includes(rn.parent);
        this.rodTargets.push({
          type: parentIsWheel ? 'childCounterRotate' : 'crankTranslate',
          node: rn,
          baseRotX: rn.rotation.x,
          basePosY: rn.position.y,
          basePosZ: rn.position.z,
          crankRadius: 0.16 / Math.max(0.1, scaleFactor)
        });
      }
    } else {
      // Static unrigged GLB fallback: find wheel/rim/axle meshes or low cylindrical meshes & wrap in axle pivots!
      const staticWheelMeshes = [];
      const staticRodMeshes = [];
      model.traverse((child) => {
        if (!child.isMesh || !child.visible || child.isSkinnedMesh) return;
        const name = child.name || '';
        if (/rod|coupling|link/i.test(name)) {
          staticRodMeshes.push(child);
        } else if (/wheel|axle|rim|tire/i.test(name)) {
          staticWheelMeshes.push(child);
        } else {
          // Geometry heuristic: check if mesh sits at the bottom and has roughly equal Y and Z extents
          const b = new THREE.Box3().setFromObject(child, true);
          const lMin = this.chassisPivot.worldToLocal(b.min.clone());
          const lMax = this.chassisPivot.worldToLocal(b.max.clone());
          const dy = Math.abs(lMax.y - lMin.y);
          const dz = Math.abs(lMax.z - lMin.z);
          if (lMin.y < minLocal.y + 0.12 && dy > 0.35 && dy < normHeight * 0.55 && Math.abs(dy - dz) < dy * 0.25) {
            staticWheelMeshes.push(child);
          }
        }
      });

      for (const mesh of staticWheelMeshes) {
        mesh.geometry.computeBoundingBox();
        const center = new THREE.Vector3();
        mesh.geometry.boundingBox.getCenter(center);
        const size = new THREE.Vector3();
        mesh.geometry.boundingBox.getSize(size);

        const pivot = new THREE.Group();
        mesh.parent.add(pivot);
        pivot.position.copy(mesh.position).add(center);
        pivot.rotation.copy(mesh.rotation);
        pivot.scale.copy(mesh.scale);

        mesh.geometry = mesh.geometry.clone();
        mesh.geometry.translate(-center.x, -center.y, -center.z);
        mesh.position.set(0, 0, 0);
        mesh.rotation.set(0, 0, 0);
        mesh.scale.set(1, 1, 1);
        pivot.add(mesh);

        this.wheelTargets.push({
          type: 'pivot',
          node: pivot,
          baseRotX: pivot.rotation.x
        });
        this.wheelRadius = Math.max(0.28, (size.y * scaleFactor) * 0.5);
      }

      for (const rMesh of staticRodMeshes) {
        this.rodTargets.push({
          type: 'crankTranslate',
          node: rMesh,
          basePosY: rMesh.position.y,
          basePosZ: rMesh.position.z,
          crankRadius: 0.14 / Math.max(0.1, scaleFactor)
        });
      }
    }

    // Funnel position: use detected smokestack locator if available, else top-front of bounding box!
    if (funnelNode) {
      const fp = new THREE.Vector3();
      funnelNode.getWorldPosition(fp);
      this.chassisPivot.worldToLocal(fp);
      this.funnelLocalPos.set(fp.x, fp.y + 0.12, fp.z);
    } else {
      this.funnelLocalPos.set(0, normHeight * 0.97, maxLocal.z * 0.58);
    }
    this.whistleLocalPos.set(0, normHeight * 0.88, maxLocal.z * 0.1);
  }

  _buildFallbackThomas() {
    // Only used if ./thomas.glb is missing
    const blue = new THREE.MeshStandardMaterial({ color: 0x1e78d6, roughness: 0.45 });
    const red = new THREE.MeshStandardMaterial({ color: 0xe03a3c, roughness: 0.5 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x22262c, roughness: 0.6 });

    const boiler = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 3.8, 20), blue);
    boiler.rotation.x = Math.PI * 0.5;
    boiler.position.set(0, 1.55, 0.5);
    boiler.castShadow = true;

    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.1, 2.2, 2.0), blue);
    cab.position.set(0, 1.9, -1.5);
    cab.castShadow = true;

    const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.2, 0.85, 14), dark);
    funnel.position.set(0, 2.65, 1.9);
    funnel.castShadow = true;

    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.35, 5.8), red);
    frame.position.set(0, 0.65, -0.2);
    frame.castShadow = true;

    this.chassisPivot.add(boiler, cab, funnel, frame);
    this.funnelLocalPos.set(0, 3.1, 1.9);
    this.locoHalfLength = 2.9;
  }

  // Procedurally build an open-top wooden Sodor passenger coach coupled right behind Thomas
  _buildPassengerCoach() {
    const teakMat = new THREE.MeshStandardMaterial({ color: 0xa6632e, roughness: 0.72 });
    const creamMat = new THREE.MeshStandardMaterial({ color: 0xf5ebd2, roughness: 0.65 });
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x6c472a, roughness: 0.88 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x252a30, roughness: 0.45, metalness: 0.65 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xeabf4b, roughness: 0.3, metalness: 0.8 });
    const redBeamMat = new THREE.MeshStandardMaterial({ color: 0xd9383a, roughness: 0.5 });

    const coachW = 2.18;
    const coachL = this.coachHalfLength * 2; // 4.50m
    const deckY = 0.72; // Coach floor height above rail top

    // Underframe & Buffer Beams
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.28, coachL - 0.2), ironMat);
    chassis.position.set(0, 0.54, 0);
    chassis.castShadow = true;
    this.coachBodyPivot.add(chassis);

    [-coachL * 0.5, coachL * 0.5].forEach((bz, idx) => {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(coachW + 0.08, 0.28, 0.18), redBeamMat);
      beam.position.set(0, 0.56, bz);
      beam.castShadow = true;
      this.coachBodyPivot.add(beam);

      // Twin sprung silver/iron buffers
      [-0.68, 0.68].forEach((bx) => {
        const buf = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.26, 12), ironMat);
        buf.rotation.x = Math.PI * 0.5;
        buf.position.set(bx, 0.56, bz + (idx === 0 ? -0.16 : 0.16));
        this.coachBodyPivot.add(buf);
      });
    });

    // Coach Wooden Plank Floor (Sage stands/sits here!)
    const floor = new THREE.Mesh(new THREE.BoxGeometry(coachW, 0.12, coachL), floorMat);
    floor.position.set(0, deckY, 0);
    floor.castShadow = true;
    floor.receiveShadow = true;
    this.coachBodyPivot.add(floor);

    // Side Boarding Step Footboards (left & right)
    [-1.16, 1.16].forEach((sx) => {
      const step = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 1.5), floorMat);
      step.position.set(sx, 0.42, 0);
      step.castShadow = true;
      this.coachBodyPivot.add(step);
    });

    // Low Wooden Waist Panels around the Open-Top Coach (leaving side entry cutouts)
    const wallH = 0.58;
    const wallY = deckY + 0.06 + wallH * 0.5;

    // Front & Rear end waist walls
    [coachL * 0.5 - 0.06, -coachL * 0.5 + 0.06].forEach((wz) => {
      const endWall = new THREE.Mesh(new THREE.BoxGeometry(coachW, wallH, 0.1), teakMat);
      endWall.position.set(0, wallY, wz);
      endWall.castShadow = true;
      endWall.receiveShadow = true;
      this.coachBodyPivot.add(endWall);

      const stripe = new THREE.Mesh(new THREE.BoxGeometry(coachW + 0.02, 0.09, 0.12), creamMat);
      stripe.position.set(0, wallY + 0.16, wz);
      this.coachBodyPivot.add(stripe);
    });

    // Left & Right front/rear side panels (with a 0.95m boarding doorway gap in the middle!)
    [-coachW * 0.5 + 0.05, coachW * 0.5 - 0.05].forEach((wx) => {
      [-1.38, 1.38].forEach((segZ) => {
        const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.1, wallH, 1.68), teakMat);
        sideWall.position.set(wx, wallY, segZ);
        sideWall.castShadow = true;
        sideWall.receiveShadow = true;
        this.coachBodyPivot.add(sideWall);

        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.09, 1.7), creamMat);
        stripe.position.set(wx, wallY + 0.16, segZ);
        this.coachBodyPivot.add(stripe);
      });
    });

    // Brass Safety Handrails & Stanchions around the Open-Top Platform!
    // Front safety handrail at y = 1.50, z = +2.15 (Sage places his hands right on the front safety rail!)
    const railY = deckY + 0.78; // 1.50m above rail
    const frontRailZ = coachL * 0.5 - 0.07; // +2.18m

    // Front & Back brass top handrails
    [frontRailZ, -frontRailZ].forEach((rz) => {
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, coachW, 12), brassMat);
      bar.rotation.z = Math.PI * 0.5;
      bar.position.set(0, railY, rz);
      bar.castShadow = true;
      this.coachBodyPivot.add(bar);

      [-coachW * 0.46, 0, coachW * 0.46].forEach((px) => {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.32, 8), brassMat);
        post.position.set(px, railY - 0.14, rz);
        this.coachBodyPivot.add(post);
      });
    });

    // Side brass handrails on each section
    [-coachW * 0.5 + 0.05, coachW * 0.5 - 0.05].forEach((rx) => {
      [-1.38, 1.38].forEach((segZ) => {
        const sBar = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 1.68, 10), brassMat);
        sBar.rotation.x = Math.PI * 0.5;
        sBar.position.set(rx, railY, segZ);
        this.coachBodyPivot.add(sBar);

        [-0.78, 0.78].forEach((dz) => {
          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.32, 8), brassMat);
          post.position.set(rx, railY - 0.14, segZ + dz);
          this.coachBodyPivot.add(post);
        });
      });
    });

    // Cozy Wooden Bench Seat for Sage facing forward toward Thomas!
    // Positioned at z = +1.74 so kid-sized Sage's outstretched hands rest directly on the front brass handrail (+2.18)!
    const frontBench = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.09, 0.42), teakMat);
    frontBench.position.set(0, deckY + 0.36, 1.74);
    frontBench.castShadow = true;
    this.coachBodyPivot.add(frontBench);

    const benchLegL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.34, 0.36), ironMat);
    benchLegL.position.set(-0.68, deckY + 0.19, 1.74);
    const benchLegR = benchLegL.clone();
    benchLegR.position.x = 0.68;
    this.coachBodyPivot.add(benchLegL, benchLegR);

    // Rear passenger bench too for symmetry
    const rearBench = frontBench.clone();
    rearBench.position.z = -1.35;
    this.coachBodyPivot.add(rearBench);

    // 2 Coach Axles with 4 Spoked Iron Wheels sitting cleanly on TRACK_GAUGE rails
    const r = this.coachWheelRadius;
    [-1.35, 1.35].forEach((az) => {
      const axleGroup = new THREE.Group();
      axleGroup.position.set(0, r, az);

      const axleRod = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, TRACK_GAUGE + 0.16, 10), ironMat);
      axleRod.rotation.z = Math.PI * 0.5;
      axleGroup.add(axleRod);

      [-TRACK_GAUGE * 0.5, TRACK_GAUGE * 0.5].forEach((wx) => {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.11, 20), ironMat);
        wheel.rotation.z = Math.PI * 0.5;
        wheel.position.x = wx;
        wheel.castShadow = true;
        axleGroup.add(wheel);

        // Brass hubcap + visible spoke bar so rotation is super clear!
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.13, r * 1.78, 0.07), creamMat);
        spoke.position.x = wx;
        const spoke2 = spoke.clone();
        spoke2.rotation.x = Math.PI * 0.5;
        axleGroup.add(spoke, spoke2);
      });

      this.coachRoot.add(axleGroup);
      this.coachWheelMeshes.push(axleGroup);
    });

    // Save exact local anchor points inside coachBodyPivot for Sage!
    this.seatLocalPos = new THREE.Vector3(0, deckY + 0.40, 1.74); // Hips seated on front bench
    this.floorLocalY = deckY + 0.06;
    this.railGrabLeftLocal = new THREE.Vector3(-0.26, railY, frontRailZ);
    this.railGrabRightLocal = new THREE.Vector3(0.26, railY, frontRailZ);
  }

  _buildCouplingDrawbar() {
    const mat = new THREE.MeshStandardMaterial({ color: 0x23282e, metalness: 0.75, roughness: 0.35 });
    const geo = new THREE.CylinderGeometry(0.055, 0.055, 1.0, 10);
    geo.rotateX(Math.PI * 0.5);
    this.drawbarMesh = new THREE.Mesh(geo, mat);
    this.drawbarMesh.castShadow = true;
    this.scene.add(this.drawbarMesh);
  }

  _initSmokePool() {
    const puffGeo = new THREE.IcosahedronGeometry(0.28, 1);
    for (let i = 0; i < 95; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.95,
        metalness: 0.0,
        transparent: true,
        opacity: 0.0,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(puffGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.smokeParticles.push({
        active: false,
        mesh,
        mat,
        age: 0,
        maxAge: 2.0,
        vel: new THREE.Vector3(),
        startScale: 0.6,
        endScale: 3.0,
        darkness: 0
      });
    }
  }

  _spawnSmokePuff(worldOrigin, velocityVec, { startScale = 0.65, endScale = 3.2, maxAge = 2.2, darkness = 0.0 } = {}) {
    const p = this.smokeParticles.find((item) => !item.active);
    if (!p) return;

    p.active = true;
    p.age = 0;
    p.maxAge = maxAge;
    p.startScale = startScale;
    p.endScale = endScale;
    p.darkness = darkness;
    p.vel.copy(velocityVec);

    p.mesh.position.copy(worldOrigin);
    p.mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    p.mesh.scale.setScalar(startScale);
    p.mesh.visible = true;

    const shade = THREE.MathUtils.lerp(0.98, 0.46, darkness);
    p.mat.color.setRGB(shade, shade, shade + 0.02);
    p.mat.opacity = 0.78;
  }

  triggerWhistleSteam() {
    this.whistleBurstTimer = 0.72;
  }

  _sampleSplineAtDistance(dist, outPos, outTangent) {
    const wrapped = ((dist % this.trackLength) + this.trackLength) % this.trackLength;
    const u = wrapped / this.trackLength;
    // Use getPointAt / getTangentAt (arc-length parameterized in Three.js Curve!)
    this.trackCurve.getPointAt(u, outPos);
    this.trackCurve.getTangentAt(u, outTangent);
    outPos.y += RAIL_TOP_OFFSET;
  }

  _orientAlongTrack(obj, pos, tangent) {
    obj.position.copy(pos);
    const up = new THREE.Vector3(0, 1, 0);
    const forward = tangent.clone().normalize();
    const right = new THREE.Vector3().crossVectors(up, forward).normalize();
    const orthoUp = new THREE.Vector3().crossVectors(forward, right).normalize();
    const rotMat = new THREE.Matrix4().makeBasis(right, orthoUp, forward);
    obj.quaternion.setFromRotationMatrix(rotMat);
  }

  _updateSplineTransforms(elapsed) {
    const locoPos = new THREE.Vector3();
    const locoTan = new THREE.Vector3();
    this._sampleSplineAtDistance(this.distance, locoPos, locoTan);
    this._orientAlongTrack(this.locoRoot, locoPos, locoTan);

    // Coupled passenger coach trails directly behind Thomas at exact coupling spacing
    const coachCenterOffset = this.locoHalfLength + this.couplingGap + this.coachHalfLength;
    const coachPos = new THREE.Vector3();
    const coachTan = new THREE.Vector3();
    this._sampleSplineAtDistance(this.distance - coachCenterOffset, coachPos, coachTan);
    this._orientAlongTrack(this.coachRoot, coachPos, coachTan);

    // Update articulated coupling bar between Thomas rear buffer & Coach front buffer
    if (this.drawbarMesh) {
      const rearHitch = this.locoRoot.localToWorld(new THREE.Vector3(0, 0.56, -this.locoHalfLength + 0.15));
      const frontHitch = this.coachRoot.localToWorld(new THREE.Vector3(0, 0.56, this.coachHalfLength - 0.05));
      const mid = rearHitch.clone().add(frontHitch).multiplyScalar(0.5);
      const span = rearHitch.distanceTo(frontHitch);
      this.drawbarMesh.position.copy(mid);
      this.drawbarMesh.scale.set(1, 1, Math.max(0.2, span));
      this.drawbarMesh.lookAt(rearHitch);
    }

    // Chassis Rocking, Talking Bounce & Idle Steam Engine Hum Vibration
    const absSpeed = Math.abs(this.speed);
    const speedRatio = Math.min(1, absSpeed / this.maxForwardSpeed);
    const talkBounce = this.voiceAmplitude * Math.abs(Math.sin(elapsed * 18.0)) * 0.022;
    const talkPitch = -this.voiceAmplitude * 0.014;
    const idleHumY = Math.sin(elapsed * 28.0) * 0.0022 * (1 - speedRatio * 0.5);
    const idleHumRoll = Math.sin(elapsed * 19.5) * 0.0024;

    const moveRoll = Math.sin(this.distance * 1.25) * 0.017 * speedRatio;
    const movePitch =
      Math.cos(this.distance * 1.9) * 0.0075 * speedRatio -
      this.accelSmoothed * 0.0045;

    this.chassisPivot.position.y = idleHumY + talkBounce;
    this.chassisPivot.rotation.z = idleHumRoll + moveRoll;
    this.chassisPivot.rotation.x = movePitch + talkPitch;

    if (this.faceTarget) {
      const f = this.faceTarget;
      const pulse = 1 + this.voiceAmplitude * 0.065;
      f.node.scale.set(f.baseScaleX * pulse, f.baseScaleY * pulse, f.baseScaleZ * pulse);
    }

    // Gentle matching sway on passenger coach
    this.coachBodyPivot.rotation.z = Math.sin((this.distance - 4.0) * 1.25) * 0.013 * speedRatio;
    this.coachBodyPivot.rotation.x = Math.cos((this.distance - 4.0) * 1.8) * 0.005 * speedRatio;
  }

  // Returns world-space boarding seat, camera anchor & handrail targets for Sage
  getCoachRideAnchors() {
    this.coachBodyPivot.updateMatrixWorld(true);
    const seatWorld = this.coachBodyPivot.localToWorld(this.seatLocalPos.clone());
    const floorWorld = this.coachBodyPivot.localToWorld(new THREE.Vector3(0, this.floorLocalY, 1.05));
    const handLeftWorld = this.coachBodyPivot.localToWorld(this.railGrabLeftLocal.clone());
    const handRightWorld = this.coachBodyPivot.localToWorld(this.railGrabRightLocal.clone());

    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.coachRoot.quaternion).setY(0).normalize();
    const yaw = Math.atan2(forward.x, forward.z);

    return {
      seatWorld,
      floorWorld,
      handLeftWorld,
      handRightWorld,
      coachYaw: yaw,
      coachQuaternion: this.coachRoot.quaternion
    };
  }

  // World position to step off cleanly onto platform / ground next to the coach
  getExitPosition(world) {
    this.coachRoot.updateMatrixWorld(true);
    // Try left (-X) and right (+X) coach steps; pick whichever has higher/safer walkable ground (e.g. Station Platform!)
    const leftCandidate = this.coachRoot.localToWorld(new THREE.Vector3(-1.95, 0.5, 0));
    const rightCandidate = this.coachRoot.localToWorld(new THREE.Vector3(1.95, 0.5, 0));

    const surfL = world.getWalkableSurface(leftCandidate.x, leftCandidate.z, leftCandidate.y + 1.0);
    const surfR = world.getWalkableSurface(rightCandidate.x, rightCandidate.z, rightCandidate.y + 1.0);

    if (surfL.y > surfR.y + 0.25) {
      leftCandidate.y = surfL.y;
      return leftCandidate;
    }
    if (surfR.y > -0.6) {
      rightCandidate.y = surfR.y;
      return rightCandidate;
    }
    leftCandidate.y = Math.max(0, surfL.y);
    return leftCandidate;
  }

  // Distance from player to either Thomas or his Passenger Coach for boarding prompt
  distanceToPlayer(playerPos) {
    const dLoco = playerPos.distanceTo(this.locoRoot.position);
    const dCoach = playerPos.distanceTo(this.coachRoot.position);
    return Math.min(dLoco, dCoach);
  }

  update(dt, elapsed, controlsInput = null, sageWorldPos = null) {
    // 1. Throttle & Spline Physics
    let prevSpeed = this.speed;
    if (controlsInput) {
      // Smooth regulator throttle response (supports both W/S keys & analog mobile joystick!)
      let targetThrottle = 0;
      if (typeof controlsInput.analogThrottle === 'number' && Math.abs(controlsInput.analogThrottle) > 0.08) {
        targetThrottle = THREE.MathUtils.clamp(controlsInput.analogThrottle, -1, 1);
      } else if (controlsInput.forward) {
        targetThrottle = 1;
      } else if (controlsInput.reverse) {
        targetThrottle = -1;
      }
      this.throttle = THREE.MathUtils.lerp(this.throttle, targetThrottle, Math.min(1, dt * 5.0));
      this.braking = !!controlsInput.brake;
    } else {
      this.throttle = THREE.MathUtils.lerp(this.throttle, 0, Math.min(1, dt * 3.0));
      this.braking = false;
    }

    const tractiveAccel = this.throttle >= 0 ? this.throttle * 5.6 : this.throttle * 4.4;
    this.speed += tractiveAccel * dt;

    // Rolling resistance & steam brake
    const drag = this.braking ? 9.5 : Math.abs(this.throttle) < 0.05 ? 1.85 : 0.45;
    if (Math.abs(this.speed) <= drag * dt && Math.abs(this.throttle) < 0.05) {
      this.speed = 0;
    } else {
      this.speed -= Math.sign(this.speed) * drag * dt;
    }

    this.speed = THREE.MathUtils.clamp(this.speed, -this.maxReverseSpeed, this.maxForwardSpeed);
    const rawAccel = dt > 0.0001 ? (this.speed - prevSpeed) / dt : 0;
    this.accelSmoothed = THREE.MathUtils.lerp(this.accelSmoothed, rawAccel, Math.min(1, dt * 6));

    // Advance along closed track spline
    this.distance = (this.distance + this.speed * dt + this.trackLength) % this.trackLength;
    this._updateSplineTransforms(elapsed);

    // 2. Procedural Wheel & Coupling Rod Animation (omega = v / r)
    const dTheta = (this.speed / this.wheelRadius) * dt;
    this.wheelAngle += dTheta;

    for (const wt of this.wheelTargets) {
      wt.node.rotation.x = wt.baseRotX + this.wheelAngle;
    }
    for (const rt of this.rodTargets) {
      if (rt.type === 'childCounterRotate') {
        // Coupling rod bone parented to wheel_a_ctrl: counter-rotating keeps rod horizontal while orbiting crank pin!
        rt.node.rotation.x = rt.baseRotX - this.wheelAngle;
      } else {
        rt.node.position.y = rt.basePosY + Math.sin(this.wheelAngle) * rt.crankRadius;
        rt.node.position.z = rt.basePosZ + Math.cos(this.wheelAngle) * rt.crankRadius;
      }
    }

    // Rotate coupled passenger coach wheels proportionally as well!
    this.coachWheelAngle += (this.speed / this.coachWheelRadius) * dt;
    for (const cw of this.coachWheelMeshes) {
      cw.rotation.x = this.coachWheelAngle;
    }

    // Subtle friendly glance on Thomas's eyes if Sage is standing in front of him!
    if (sageWorldPos && this.eyeTargets.length > 0) {
      const localSage = this.locoRoot.worldToLocal(sageWorldPos.clone());
      let lookYaw = 0;
      if (localSage.z > 2.5 && localSage.z < 14 && Math.abs(localSage.x) < 7) {
        lookYaw = THREE.MathUtils.clamp(Math.atan2(localSage.x, localSage.z - 2.2) * 0.45, -0.25, 0.25);
      }
      for (const eye of this.eyeTargets) {
        eye.node.rotation.y = THREE.MathUtils.lerp(eye.node.rotation.y, eye.baseRotY + lookYaw, Math.min(1, dt * 4));
      }
    }

    // 3. Dynamic Funnel Smoke & Whistle Steam Emitter
    this.chassisPivot.updateMatrixWorld(true);
    const funnelWorld = this.chassisPivot.localToWorld(this.funnelLocalPos.clone());
    const locoForward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.locoRoot.quaternion);

    const effort = Math.max(0, Math.abs(this.throttle), this.accelSmoothed * 0.22);
    const absSpeed = Math.abs(this.speed);
    // Spawn faster and darker puffs when accelerating!
    const spawnRate = 4.2 + effort * 22.0 + (absSpeed / this.maxForwardSpeed) * 10.0;
    this.smokeSpawnAccum += spawnRate * dt;

    while (this.smokeSpawnAccum >= 1.0) {
      this.smokeSpawnAccum -= 1.0;
      const upSpeed = 2.0 + effort * 3.8 + Math.random() * 0.9;
      const driftVel = new THREE.Vector3(
        (Math.random() - 0.5) * 0.75,
        upSpeed,
        (Math.random() - 0.5) * 0.75
      ).addScaledVector(locoForward, -this.speed * 0.22);

      this._spawnSmokePuff(funnelWorld, driftVel, {
        startScale: 0.42 + effort * 0.28,
        endScale: 2.3 + effort * 1.9,
        maxAge: 1.7 + Math.random() * 0.8,
        darkness: THREE.MathUtils.clamp(effort * 0.75, 0.02, 0.72)
      });
    }

    // Whistle Steam Jet Burst!
    if (this.whistleBurstTimer > 0) {
      this.whistleBurstTimer -= dt;
      const whistleWorld = this.chassisPivot.localToWorld(this.whistleLocalPos.clone());
      this._spawnSmokePuff(
        whistleWorld,
        new THREE.Vector3((Math.random() - 0.5) * 0.6, 6.2 + Math.random() * 1.6, (Math.random() - 0.5) * 0.6),
        {
          startScale: 0.26,
          endScale: 1.45,
          maxAge: 0.75,
          darkness: 0.0 // Crisp pure white whistle steam!
        }
      );
    }

    // Update active steam puffs
    for (const p of this.smokeParticles) {
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      const t = p.age / p.maxAge;
      p.mesh.position.addScaledVector(p.vel, dt);
      // Gentle buoyancy & air drag on steam puffs
      p.vel.x *= 1 - dt * 0.6;
      p.vel.z *= 1 - dt * 0.6;
      p.vel.y = Math.max(0.85, p.vel.y * (1 - dt * 0.45));

      const scale = THREE.MathUtils.lerp(p.startScale, p.endScale, Math.pow(t, 0.68));
      p.mesh.scale.setScalar(scale);
      p.mesh.rotation.y += dt * 0.7;

      // Dark coal smoke lightens into soft white steam as it expands & fades
      const shade = THREE.MathUtils.lerp(THREE.MathUtils.lerp(0.98, 0.45, p.darkness), 0.96, t * 0.75);
      p.mat.color.setRGB(shade, shade, shade + 0.02);
      p.mat.opacity = (1 - t * t) * 0.72;
    }
  }
}
