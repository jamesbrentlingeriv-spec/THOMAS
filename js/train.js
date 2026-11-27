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

    // Exterior GLB wrapper vs First-Person Driver Cabin Interior
    this.exteriorWrapper = null;
    this.inCabinMode = false;
    this.cabinViewGroup = new THREE.Group();
    this.cabinViewGroup.visible = false;
    this.chassisPivot.add(this.cabinViewGroup);

    this.cabinEyeLocal = new THREE.Vector3(0, 2.34, -0.86);
    this.cabinFunnelLocal = new THREE.Vector3(0, 2.72, 2.42);
    this.cabinWhistleLocal = new THREE.Vector3(0, 2.36, 0.82);
    this.cabinSpeedNeedle = null;
    this.cabinPressureNeedle = null;
    this.cabinRegulatorDial = null;
    this.cabinThrottlePivot = null;
    this.cabinFlames = [];
    this.cabinFireLight = null;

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

    this._buildCabinInteriorView();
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

    this.exteriorWrapper = normWrapper;
    this.exteriorWrapper.visible = !this.inCabinMode;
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
    const fallbackGroup = new THREE.Group();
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

    fallbackGroup.add(boiler, cab, funnel, frame);
    this.exteriorWrapper = fallbackGroup;
    this.exteriorWrapper.visible = !this.inCabinMode;
    this.chassisPivot.add(fallbackGroup);
    this.funnelLocalPos.set(0, 3.1, 1.9);
    this.locoHalfLength = 2.9;
  }

  _createGaugeDialTexture() {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fdfaf0';
    ctx.beginPath();
    ctx.arc(64, 64, 60, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#222831';
    ctx.lineWidth = 3;
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * 0.75 + (i / 10) * Math.PI * 1.5;
      ctx.beginPath();
      ctx.moveTo(64 + Math.cos(a) * 44, 64 + Math.sin(a) * 44);
      ctx.lineTo(64 + Math.cos(a) * 55, 64 + Math.sin(a) * 55);
      ctx.stroke();
    }
    // Red high-pressure arc
    ctx.strokeStyle = '#d93434';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(64, 64, 49, Math.PI * 1.85, Math.PI * 2.25);
    ctx.stroke();

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _createPinstripeSleeveTexture() {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#3b5984';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#1f3352';
    for (let x = 0; x < 64; x += 8) {
      ctx.fillRect(x, 0, 3, 64);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  // Build Thomas's Detailed 3D First-Person Driver Cabin & Forward Boiler View!
  _buildCabinInteriorView() {
    const cab = this.cabinViewGroup;

    const thomasBlue = new THREE.MeshStandardMaterial({ color: 0x2484d6, roughness: 0.46, metalness: 0.12 });
    const cabBlueDark = new THREE.MeshStandardMaterial({ color: 0x1c6eb8, roughness: 0.55, metalness: 0.15 });
    const redStripeMat = new THREE.MeshStandardMaterial({ color: 0xdf3434, roughness: 0.42, metalness: 0.15 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xdba83b, roughness: 0.28, metalness: 0.78 });
    const copperMat = new THREE.MeshStandardMaterial({ color: 0xc86d3b, roughness: 0.34, metalness: 0.72 });
    const ironBlack = new THREE.MeshStandardMaterial({ color: 0x1f242b, roughness: 0.62, metalness: 0.45 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b0, roughness: 0.35, metalness: 0.78 });
    const woodRoofMat = new THREE.MeshStandardMaterial({ color: 0x7c5333, roughness: 0.85 });
    const woodRoofAlt = new THREE.MeshStandardMaterial({ color: 0x6b4528, roughness: 0.88 });
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0x3b4048, roughness: 0.72 });
    const sleeveMat = new THREE.MeshStandardMaterial({ map: this._createPinstripeSleeveTexture(), roughness: 0.8 });

    // =========================================================
    // 1. EXTERIOR FORWARD BOILER, DOME, BRASS WHISTLES & FUNNEL
    //    (Seen directly through the panoramic front cab window!)
    // =========================================================
    const boilerLen = 2.65;
    const boiler = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, boilerLen, 28), thomasBlue);
    boiler.rotation.x = Math.PI * 0.5;
    boiler.position.set(0, 1.54, 1.56);
    boiler.castShadow = true;
    boiler.receiveShadow = true;
    cab.add(boiler);

    // Red Boiler Bands
    [0.72, 1.38, 1.98].forEach((bz) => {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.525, 0.018, 10, 32), redStripeMat);
      band.position.set(0, 1.54, bz);
      cab.add(band);
    });

    // Black Smokebox & Iconic Flared Black Funnel at the front!
    const smokebox = new THREE.Mesh(new THREE.CylinderGeometry(0.535, 0.535, 0.62, 28), ironBlack);
    smokebox.rotation.x = Math.PI * 0.5;
    smokebox.position.set(0, 1.54, 2.58);
    cab.add(smokebox);

    const funnelBase = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.175, 0.62, 20), ironBlack);
    funnelBase.position.set(0, 2.34, 2.42);
    cab.add(funnelBase);

    const funnelRim = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.028, 10, 20), ironBlack);
    funnelRim.rotation.x = Math.PI * 0.5;
    funnelRim.position.set(0, 2.65, 2.42);
    cab.add(funnelRim);

    // Royal-Blue Rounded Steam Dome
    const domeBody = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.23, 0.28, 20), thomasBlue);
    domeBody.position.set(0, 2.15, 1.38);
    const domeCap = new THREE.Mesh(new THREE.SphereGeometry(0.21, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.5), thomasBlue);
    domeCap.position.set(0, 2.29, 1.38);
    cab.add(domeBody, domeCap);

    // Twin Polished Gold-Brass Whistles / Safety Valves in front of the window!
    [-0.085, 0.085].forEach((wx, idx) => {
      const h = idx === 0 ? 0.28 : 0.24;
      const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, h, 14), brassMat);
      valve.position.set(wx, 2.14 + h * 0.5, 0.84 - idx * 0.03);
      const topBell = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.034, 0.09, 14), brassMat);
      topBell.position.set(wx, 2.18 + h, 0.84 - idx * 0.03);
      cab.add(valve, topBell);
    });
    const whistlePipe = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.34, 8), copperMat);
    whistlePipe.rotation.z = 0.65;
    whistlePipe.position.set(0.14, 2.06, 0.82);
    cab.add(whistlePipe);

    // Side Blue Water Tanks flanking boiler
    [-0.82, 0.82].forEach((tx) => {
      const tank = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.72, 1.85), thomasBlue);
      tank.position.set(tx, 1.56, 1.22);
      const trim = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.03, 1.86), redStripeMat);
      trim.position.set(tx, 1.92, 1.22);
      cab.add(tank, trim);
    });

    // =========================================================
    // 2. ENCLOSED CABIN SHELL: ARCHED WOOD CEILING & WINDOWS
    // =========================================================
    // Front Bulkhead with Wide Panoramic Stadium Window Cutout (z = +0.24)
    const frontShape = new THREE.Shape();
    frontShape.moveTo(-1.18, 0.85);
    frontShape.lineTo(1.18, 0.85);
    frontShape.lineTo(1.18, 2.68);
    frontShape.quadraticCurveTo(0, 3.16, -1.18, 2.68);
    frontShape.closePath();

    // Panoramic rounded-arch window hole (x in [-0.90, +0.90], y in [1.96, 2.75])
    const winHole = new THREE.Path();
    winHole.moveTo(-0.56, 1.96);
    winHole.lineTo(0.56, 1.96);
    winHole.quadraticCurveTo(0.92, 1.96, 0.92, 2.34);
    winHole.quadraticCurveTo(0.92, 2.73, 0.48, 2.75);
    winHole.quadraticCurveTo(0, 2.79, -0.48, 2.75);
    winHole.quadraticCurveTo(-0.92, 2.73, -0.92, 2.34);
    winHole.quadraticCurveTo(-0.92, 1.96, -0.56, 1.96);
    frontShape.holes.push(winHole);

    const frontGeo = new THREE.ExtrudeGeometry(frontShape, {
      depth: 0.06,
      bevelEnabled: true,
      bevelThickness: 0.01,
      bevelSize: 0.01,
      curveSegments: 24
    });
    const frontWall = new THREE.Mesh(frontGeo, cabBlueDark);
    frontWall.position.set(0, 0, 0.22);
    cab.add(frontWall);

    // Rivets around the upper cab arch!
    const rivetGeo = new THREE.SphereGeometry(0.016, 8, 8);
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      const angle = Math.PI * (0.08 + t * 0.84);
      const rx = Math.cos(angle) * 1.02;
      const ry = 2.34 + Math.sin(angle) * 0.50;
      const rivet = new THREE.Mesh(rivetGeo, cabBlueDark);
      rivet.position.set(rx, ry, 0.21);
      cab.add(rivet);
    }

    // Arched Wooden Plank Ceiling overhead (z = -1.70 .. +0.28)
    const plankCount = 15;
    for (let i = 0; i < plankCount; i++) {
      const u = (i / (plankCount - 1)) * 2 - 1; // -1 .. +1
      const px = u * 1.14;
      const py = 2.93 - u * u * 0.24;
      const tilt = -Math.atan(2 * 0.24 * u);
      const plank = new THREE.Mesh(
        new THREE.BoxGeometry(0.175, 0.035, 2.02),
        i % 2 === 0 ? woodRoofMat : woodRoofAlt
      );
      plank.position.set(px, py, -0.72);
      plank.rotation.z = tilt;
      cab.add(plank);
    }

    // Left & Right Blue Cab Side Walls with Twin Brass-Framed Side Windows!
    const buildSideWall = (xPos) => {
      const sideShape = new THREE.Shape();
      // Shape in (z, y) coordinates, then rotated around Y
      sideShape.moveTo(-1.70, 0.85);
      sideShape.lineTo(0.24, 0.85);
      sideShape.lineTo(0.24, 2.70);
      sideShape.lineTo(-1.70, 2.70);
      sideShape.closePath();

      // Two side window cutouts: front (-0.48..-0.04) & rear (-1.16..-0.66)
      [
        [-0.48, -0.04],
        [-1.18, -0.66]
      ].forEach(([z0, z1]) => {
        const h = new THREE.Path();
        h.moveTo(z0 + 0.05, 1.76);
        h.lineTo(z1 - 0.05, 1.76);
        h.quadraticCurveTo(z1, 1.76, z1, 1.82);
        h.lineTo(z1, 2.48);
        h.quadraticCurveTo(z1, 2.54, z1 - 0.05, 2.54);
        h.lineTo(z0 + 0.05, 2.54);
        h.quadraticCurveTo(z0, 2.54, z0, 2.48);
        h.lineTo(z0, 1.82);
        h.quadraticCurveTo(z0, 1.76, z0 + 0.05, 1.76);
        sideShape.holes.push(h);
      });

      const sGeo = new THREE.ExtrudeGeometry(sideShape, { depth: 0.05, bevelEnabled: false });
      sGeo.rotateY(-Math.PI * 0.5);
      const wall = new THREE.Mesh(sGeo, cabBlueDark);
      wall.position.set(xPos > 0 ? xPos : xPos + 0.05, 0, 0);
      cab.add(wall);

      // Gold-Brass Side Window Frames
      [
        [-0.48, -0.04],
        [-1.18, -0.66]
      ].forEach(([z0, z1]) => {
        const cz = (z0 + z1) * 0.5;
        const w = z1 - z0;
        const innerX = xPos > 0 ? xPos - 0.055 : xPos + 0.055;
        const topB = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.045, w + 0.05), brassMat);
        topB.position.set(innerX, 2.54, cz);
        const botB = topB.clone();
        botB.position.y = 1.76;
        const leftB = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.82, 0.045), brassMat);
        leftB.position.set(innerX, 2.15, z0);
        const rightB = leftB.clone();
        rightB.position.z = z1;
        cab.add(topB, botB, leftB, rightB);
      });

      // Side Blue Driver Locker Bench below windows
      const locker = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.68, 1.90), thomasBlue);
      locker.position.set(xPos > 0 ? xPos - 0.22 : xPos + 0.22, 1.18, -0.72);
      cab.add(locker);
    };

    buildSideWall(-1.18);
    buildSideWall(1.18);

    // Cab Floor & Rear Coal Bunker Wall
    const cabFloor = new THREE.Mesh(new THREE.BoxGeometry(2.36, 0.08, 1.98), woodRoofAlt);
    cabFloor.position.set(0, 0.88, -0.72);
    cab.add(cabFloor);

    const rearWall = new THREE.Mesh(new THREE.BoxGeometry(2.36, 1.92, 0.06), cabBlueDark);
    rearWall.position.set(0, 1.82, -1.70);
    cab.add(rearWall);

    // =========================================================
    // 3. BRASS-RIMMED BOILER BACKHEAD, GAUGES, VALVES & FIREBOX
    // =========================================================
    const backheadGroup = new THREE.Group();
    backheadGroup.position.set(0, 0, 0.19);
    cab.add(backheadGroup);

    // Curved Royal-Blue Backhead Plate
    const bhCylinder = new THREE.Mesh(new THREE.CylinderGeometry(0.50, 0.50, 0.08, 32), thomasBlue);
    bhCylinder.rotation.x = Math.PI * 0.5;
    bhCylinder.position.set(0, 1.50, 0);
    const bhLower = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.58, 0.08), thomasBlue);
    bhLower.position.set(0, 1.21, 0);
    backheadGroup.add(bhCylinder, bhLower);

    // Thick Riveted Gold-Brass Arch Rim around Backhead
    const brassArch = new THREE.Mesh(new THREE.TorusGeometry(0.50, 0.036, 12, 32, Math.PI), brassMat);
    brassArch.position.set(0, 1.50, -0.042);
    backheadGroup.add(brassArch);

    [-0.50, 0.50].forEach((bx) => {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.58, 12), brassMat);
      leg.position.set(bx, 1.21, -0.042);
      backheadGroup.add(leg);
    });

    // Twin White Steam Pressure & Speed Gauges
    const dialTex = this._createGaugeDialTexture();
    const dialMat = new THREE.MeshBasicMaterial({ map: dialTex });

    const buildGauge = (gx, gy) => {
      const bezel = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.014, 10, 24), brassMat);
      bezel.position.set(gx, gy, -0.048);
      const face = new THREE.Mesh(new THREE.CircleGeometry(0.082, 24), dialMat);
      face.rotation.y = Math.PI; // Face toward driver (-Z)!
      face.position.set(gx, gy, -0.052);

      const needlePivot = new THREE.Group();
      needlePivot.position.set(gx, gy, -0.056);
      const needle = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.062, 0.006), redStripeMat);
      needle.position.y = 0.024;
      needlePivot.add(needle);

      backheadGroup.add(bezel, face, needlePivot);
      return needlePivot;
    };

    this.cabinPressureNeedle = buildGauge(-0.22, 1.79);
    this.cabinSpeedNeedle = buildGauge(0.22, 1.79);

    // Center Brass Regulator Plate + Pivoting Red Handle
    const regPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.02, 20), brassMat);
    regPlate.rotation.x = Math.PI * 0.5;
    regPlate.position.set(0, 1.77, -0.045);
    backheadGroup.add(regPlate);

    this.cabinRegulatorDial = new THREE.Group();
    this.cabinRegulatorDial.position.set(0, 1.77, -0.06);
    const regArm = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.16, 10), redStripeMat);
    regArm.position.y = 0.065;
    this.cabinRegulatorDial.add(regArm);
    this.cabinRegulatorDial.rotation.z = -0.55;
    backheadGroup.add(this.cabinRegulatorDial);

    // Left & Right Red Spoked Handwheel Valves + Curved Copper Pipes
    [-0.33, 0.33].forEach((vx) => {
      const wheel = new THREE.Group();
      wheel.position.set(vx, 1.59, -0.068);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.013, 10, 20), redStripeMat);
      wheel.add(rim);
      for (let s = 0; s < 2; s++) {
        const spoke = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.14, 8), redStripeMat);
        spoke.rotation.z = (s * Math.PI) / 2;
        wheel.add(spoke);
      }
      const hub = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 10), brassMat);
      wheel.add(hub);
      backheadGroup.add(wheel);

      // Copper pipe descending alongside firebox
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.46, 10), copperMat);
      pipe.position.set(vx * 0.88, 1.33, -0.05);
      pipe.rotation.z = vx > 0 ? 0.14 : -0.14;
      backheadGroup.add(pipe);
    });

    // Glowing Cast-Iron Firebox Arch & Animated Flickering Flames!
    const fbFrame = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.028, 10, 20, Math.PI), ironBlack);
    fbFrame.position.set(0, 1.30, -0.048);
    backheadGroup.add(fbFrame);

    [-0.18, 0.18].forEach((fx) => {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.24, 0.05), ironBlack);
      post.position.set(fx, 1.18, -0.048);
      backheadGroup.add(post);
    });

    const coalChamber = new THREE.Mesh(
      new THREE.PlaneGeometry(0.33, 0.34),
      new THREE.MeshBasicMaterial({ color: 0x2a0c04, side: THREE.DoubleSide })
    );
    coalChamber.position.set(0, 1.26, -0.044);
    backheadGroup.add(coalChamber);

    // Layered glowing 3D flames inside firebox
    const flameColors = [0xff4d00, 0xff8800, 0xffbb22, 0xffee66];
    for (let i = 0; i < 5; i++) {
      const fMat = new THREE.MeshBasicMaterial({ color: flameColors[i % flameColors.length] });
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.055 - i * 0.005, 0.19, 8), fMat);
      cone.position.set((i - 2) * 0.055, 1.21 + (i % 2) * 0.03, -0.052 - i * 0.002);
      backheadGroup.add(cone);
      this.cabinFlames.push({ mesh: cone, baseY: cone.position.y, phase: i * 1.35 });
    }

    // Warm Firebox PointLight illuminating brass gauges & cabin interior
    this.cabinFireLight = new THREE.PointLight(0xff7b1f, 1.25, 2.8);
    this.cabinFireLight.position.set(0, 1.36, -0.22);
    cab.add(this.cabinFireLight);

    // =========================================================
    // 4. RIGHT-SIDE NOTCHED THROTTLE BOX & GLOVED DRIVER HANDS
    // =========================================================
    const quadBox = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.15, 0.34), steelMat);
    quadBox.position.set(0.47, 1.55, -0.10);
    cab.add(quadBox);

    // Pivoting Throttle & Reverser Levers + Driver's Gloved Striped-Sleeve Hands!
    this.cabinThrottlePivot = new THREE.Group();
    this.cabinThrottlePivot.position.set(0.47, 1.57, -0.10);
    cab.add(this.cabinThrottlePivot);

    // Left Lever (Red vertical grip)
    const leftStem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.22, 8), steelMat);
    leftStem.position.set(-0.065, 0.10, 0.02);
    const redGrip = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.12, 12), redStripeMat);
    redGrip.position.set(-0.065, 0.21, 0.02);
    this.cabinThrottlePivot.add(leftStem, redGrip);

    // Right Lever (Horizontal wooden bar grip)
    const rightStem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.18, 8), steelMat);
    rightStem.position.set(0.055, 0.08, -0.02);
    const woodBar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.15, 12), woodRoofMat);
    woodBar.rotation.z = Math.PI * 0.5;
    woodBar.position.set(0.01, 0.17, -0.02);
    this.cabinThrottlePivot.add(rightStem, woodBar);

    // Gloved Left Hand + Pinstripe Engineer Sleeve gripping the Red Throttle Handle!
    const buildDriverArm = (handPos, sleevePos, sleeveRot) => {
      const armGroup = new THREE.Group();
      const palm = new THREE.Mesh(new THREE.SphereGeometry(0.046, 12, 10), gloveMat);
      palm.scale.set(0.95, 0.85, 1.15);
      palm.position.copy(handPos);

      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.052, 0.06, 12), sleeveMat);
      cuff.position.copy(handPos).add(new THREE.Vector3(0.03, -0.04, -0.07));
      cuff.rotation.set(sleeveRot.x, sleeveRot.y, sleeveRot.z);

      const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.064, 0.36, 12), sleeveMat);
      sleeve.position.copy(sleevePos);
      sleeve.rotation.set(sleeveRot.x, sleeveRot.y, sleeveRot.z);

      armGroup.add(palm, cuff, sleeve);
      return armGroup;
    };

    const driverLeftArm = buildDriverArm(
      new THREE.Vector3(-0.065, 0.17, -0.01),
      new THREE.Vector3(0.02, 0.02, -0.20),
      new THREE.Euler(1.18, 0.32, -0.22)
    );
    const driverRightArm = buildDriverArm(
      new THREE.Vector3(0.065, 0.17, -0.03),
      new THREE.Vector3(0.18, 0.03, -0.21),
      new THREE.Euler(1.18, 0.42, -0.35)
    );
    this.cabinThrottlePivot.add(driverLeftArm, driverRightArm);
  }

  setCabinViewMode(enabled) {
    this.inCabinMode = !!enabled;
    if (this.exteriorWrapper) {
      this.exteriorWrapper.visible = !this.inCabinMode;
    }
    this.cabinViewGroup.visible = this.inCabinMode;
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

  // Returns world-space Thomas Driver Cabin eye anchor & forward yaw for Sage!
  getCabinRideAnchors() {
    this.chassisPivot.updateMatrixWorld(true);
    const eyeWorld = this.chassisPivot.localToWorld(this.cabinEyeLocal.clone());
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.locoRoot.quaternion).setY(0).normalize();
    const yaw = Math.atan2(forward.x, forward.z);
    return {
      eyeWorld,
      cabYaw: yaw
    };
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

  // World position to step off cleanly beside Thomas's cab onto platform / ground
  getExitPosition(world) {
    this.locoRoot.updateMatrixWorld(true);
    const leftCandidate = this.locoRoot.localToWorld(new THREE.Vector3(-2.05, 0.5, -0.9));
    const rightCandidate = this.locoRoot.localToWorld(new THREE.Vector3(2.05, 0.5, -0.9));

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

    // Animate 3D Driver Cabin gauges, regulator lever, gloved throttle hands & flickering firebox flames!
    if (this.inCabinMode) {
      const speedNorm = Math.min(1, Math.abs(this.speed) / this.maxForwardSpeed);
      if (this.cabinSpeedNeedle) {
        this.cabinSpeedNeedle.rotation.z = THREE.MathUtils.lerp(2.1, -2.1, speedNorm);
      }
      if (this.cabinPressureNeedle) {
        this.cabinPressureNeedle.rotation.z = -0.85 + Math.sin(elapsed * 7.5) * 0.06 - Math.abs(this.throttle) * 0.35;
      }
      if (this.cabinRegulatorDial) {
        this.cabinRegulatorDial.rotation.z = -0.55 + this.throttle * 0.95;
      }
      if (this.cabinThrottlePivot) {
        // Push lever + gloved driver hands forward on forward throttle, pull back on reverse!
        this.cabinThrottlePivot.rotation.x = this.throttle * 0.32;
      }
      for (const fl of this.cabinFlames) {
        const flicker = 0.82 + Math.sin(elapsed * 16.0 + fl.phase) * 0.22 + Math.cos(elapsed * 27.0 + fl.phase) * 0.12;
        fl.mesh.scale.set(1, flicker + Math.abs(this.throttle) * 0.28, 1);
      }
      if (this.cabinFireLight) {
        this.cabinFireLight.intensity = 1.15 + Math.sin(elapsed * 19.0) * 0.22 + Math.abs(this.throttle) * 0.45;
      }
    }

    // 3. Dynamic Funnel Smoke & Whistle Steam Emitter
    this.chassisPivot.updateMatrixWorld(true);
    const activeFunnel = this.inCabinMode ? this.cabinFunnelLocal : this.funnelLocalPos;
    const activeWhistle = this.inCabinMode ? this.cabinWhistleLocal : this.whistleLocalPos;
    const funnelWorld = this.chassisPivot.localToWorld(activeFunnel.clone());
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
      const whistleWorld = this.chassisPivot.localToWorld(activeWhistle.clone());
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
