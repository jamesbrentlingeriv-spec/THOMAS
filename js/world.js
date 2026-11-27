import * as THREE from 'three';

export const TRACK_GAUGE = 1.50; // Standard railway gauge between rail centers (meters)
export const RAIL_TOP_OFFSET = 0.18; // Top of steel rail above trackbed spline Y

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function distToSegment2D(px, pz, ax, az, bx, bz) {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const c1 = vx * wx + vz * wz;
  if (c1 <= 0) return Math.hypot(px - ax, pz - az);
  const c2 = vx * vx + vz * vz;
  if (c2 <= c1) return Math.hypot(px - bx, pz - bz);
  const b = c1 / c2;
  return Math.hypot(px - (ax + b * vx), pz - (az + b * vz));
}

export class SodorWorld {
  constructor(scene) {
    this.scene = scene;
    this.colliders = []; // Circular & box 2D obstacles { type:'box'|'circle', ... }
    this.switches = [];  // Interactive track switch levers & turntable lever
    this.clouds = [];
    this.waterMeshes = [];
    this.clockHands = null;
    this.lighthouseBeam = null;
    this.turntableBridge = null;
    this.turntableAngle = 0.32;
    this.turntableTargetAngle = 0.32;

    this.stops = [
      {
        name: 'The Tank Depot',
        subtitle: 'Tidmouth Roundhouse, Turntable & Yard',
        center: new THREE.Vector3(0, 0, 2),
        radius: 38
      },
      {
        name: 'The Countryside Bridge',
        subtitle: 'Stone Viaduct & Rolling River Valley',
        center: new THREE.Vector3(67, 4.2, 78),
        radius: 38
      },
      {
        name: 'The Busy Station',
        subtitle: 'Sodor Central Platform & Clock Tower',
        center: new THREE.Vector3(112, 0.8, 0),
        radius: 38
      },
      {
        name: 'The Coastal Docks',
        subtitle: 'Brendam Wooden Piers & Harbor Lighthouse',
        center: new THREE.Vector3(46, 0.4, -84),
        radius: 42
      }
    ];

    this.riverPolyline = [
      [48, 148],
      [58, 112],
      [68, 78],
      [79, 44],
      [96, 12],
      [126, -24],
      [155, -52]
    ];

    this._buildSkyAndLighting();
    this._buildTrackCurve();
    this._buildTerrainAndWater();
    this._buildMainTrackGeometry();
    this._buildTankDepot();
    this._buildCountrysideBridge();
    this._buildBusyStation();
    this._buildCoastalDocks();
    this._buildTreesAndScenery();
    this._buildStylizedClouds();
  }

  _buildSkyAndLighting() {
    // Stylized daytime sky dome shader
    const skyGeo = new THREE.SphereGeometry(520, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x2382e8) },
        midColor: { value: new THREE.Color(0x7ec8ff) },
        bottomColor: { value: new THREE.Color(0xdcf3ff) }
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 midColor;
        uniform vec3 bottomColor;
        varying vec3 vWorldPos;
        void main() {
          float h = clamp(normalize(vWorldPos).y, 0.0, 1.0);
          vec3 col = mix(bottomColor, midColor, smoothstep(0.0, 0.28, h));
          col = mix(col, topColor, smoothstep(0.25, 0.85, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    const skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(skyDome);

    this.scene.fog = new THREE.FogExp2(0xcbe9ff, 0.00175);

    // Bright Sodor hemisphere + warm sunlight with dynamic shadow frustum
    const hemi = new THREE.HemisphereLight(0x9bd6ff, 0x5c9e47, 0.85);
    hemi.position.set(0, 80, 0);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight(0xfff5de, 2.05);
    this.sunOffset = new THREE.Vector3(-55, 88, 48);
    this.sunLight.position.copy(this.sunOffset);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 230;
    const d = 58;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00045;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
  }

  _buildTrackCurve() {
    // Closed scenic railway loop passing straight through the Tank Depot shed (+Z),
    // over the Countryside Bridge, past the Busy Station, and along the Coastal Docks
    const points = [
      new THREE.Vector3(0, 0.0, -20),   // Inside Depot Shed Pass-Through
      new THREE.Vector3(0, 0.0, 2),     // Tank Depot Front Apron (Thomas Start)
      new THREE.Vector3(0, 0.0, 24),    // Depot North Throat
      new THREE.Vector3(14, 1.1, 54),   // Meadow Climb
      new THREE.Vector3(39, 3.9, 76),   // West Viaduct Approach
      new THREE.Vector3(56, 4.2, 78),   // Countryside Bridge West
      new THREE.Vector3(78, 4.2, 78),   // Countryside Bridge East
      new THREE.Vector3(102, 2.7, 66),  // East Valley Descent
      new THREE.Vector3(112, 1.0, 36),  // Station North Approach
      new THREE.Vector3(112, 0.8, 12),  // Busy Station North
      new THREE.Vector3(112, 0.8, -14), // Busy Station South
      new THREE.Vector3(102, 0.6, -48), // Coastal Curve
      new THREE.Vector3(76, 0.4, -74),  // Coastal Docks East
      new THREE.Vector3(46, 0.4, -78),  // Coastal Docks Center
      new THREE.Vector3(16, 0.4, -78),  // Coastal Docks West
      new THREE.Vector3(-13, 0.15, -62),// West Return Curve
      new THREE.Vector3(-9, 0.0, -40),  // South Depot Throat
      new THREE.Vector3(-1.5, 0.0, -29) // Align into Depot Shed
    ];

    this.trackCurve = new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.42);
    this.trackLength = this.trackCurve.getLength();

    // Dense 2D/3D lookup samples along the curve so terrain carving is fast and smooth
    this.trackSamples = [];
    const sampleCount = 360;
    for (let i = 0; i < sampleCount; i++) {
      const u = i / sampleCount;
      const p = this.trackCurve.getPointAt(u);
      this.trackSamples.push(p);
    }
  }

  _riverDistance(x, z) {
    let minD = Infinity;
    for (let i = 0; i < this.riverPolyline.length - 1; i++) {
      const [ax, az] = this.riverPolyline[i];
      const [bx, bz] = this.riverPolyline[i + 1];
      const d = distToSegment2D(x, z, ax, az, bx, bz);
      if (d < minD) minD = d;
    }
    return minD;
  }

  // Deterministic ground elevation used by both terrain mesh & Sage physics
  sampleTerrainHeight(x, z) {
    // Rolling green Sodor hills using layered sines
    let h =
      Math.sin(x * 0.032) * Math.cos(z * 0.028) * 3.4 +
      Math.sin((x + z) * 0.018) * 2.4 +
      Math.cos(x * 0.06 - z * 0.05) * 0.9 +
      1.2;

    // Higher scenic hills north of the bridge & west of the depot
    if (z > 90) {
      h += smoothstep(90, 145, z) * (6.5 + Math.sin(x * 0.045) * 3.2);
    }
    if (x < -30 && z > -55) {
      h += smoothstep(-30, -85, x) * (5.8 + Math.cos(z * 0.04) * 2.5);
    }
    // Central island green hillock
    const centralDist = Math.hypot(x - 52, z - 4);
    if (centralDist < 34) {
      h += (1 - smoothstep(8, 34, centralDist)) * 6.2;
    }

    // Engineered flat hubs
    // 1. Tank Depot Yard
    const depotBlendX = 1 - smoothstep(20, 34, Math.abs(x + 4));
    const depotBlendZ = 1 - smoothstep(26, 38, Math.abs(z - 1));
    const depotWeight = depotBlendX * depotBlendZ;
    h = THREE.MathUtils.lerp(h, 0.0, depotWeight);

    // 2. Busy Station Plaza
    const stBlendX = 1 - smoothstep(14, 25, Math.abs(x - 110));
    const stBlendZ = 1 - smoothstep(24, 35, Math.abs(z));
    h = THREE.MathUtils.lerp(h, 0.8, stBlendX * stBlendZ);

    // 3. Coastal Docks Quay (north of Z = -81 sea wall)
    if (z >= -81.2) {
      const dockBlendX = 1 - smoothstep(38, 50, Math.abs(x - 48));
      const dockBlendZ = 1 - smoothstep(9, 20, Math.abs(z + 72));
      h = THREE.MathUtils.lerp(h, 0.4, dockBlendX * dockBlendZ);
    }

    // Trackbed grading along spline (skipping over the Countryside River Bridge span!)
    const inBridgeSpan = x > 46 && x < 90 && z > 66 && z < 90;
    if (!inBridgeSpan) {
      let minDistSq = Infinity;
      let nearestY = 0;
      for (let i = 0; i < this.trackSamples.length; i++) {
        const s = this.trackSamples[i];
        const dx = x - s.x;
        const dz = z - s.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < minDistSq) {
          minDistSq = dSq;
          nearestY = s.y;
        }
      }
      const dist = Math.sqrt(minDistSq);
      if (dist < 13) {
        const w = 1 - smoothstep(3.4, 13.0, dist);
        h = THREE.MathUtils.lerp(h, nearestY, w);
      }
    }

    // Keep inland meadows cleanly above the water table before carving river & ocean
    h = Math.max(h, -0.05);

    // Carve River Valley
    const rDist = this._riverDistance(x, z);
    if (rDist < 22) {
      const rw = 1 - smoothstep(8.5, 22.0, rDist);
      h = THREE.MathUtils.lerp(h, -3.3, rw);
    }

    // Carve Southern & Eastern Coastal Ocean Basin
    const southCoast = smoothstep(-79.5, -84.0, z);
    const eastCoast = smoothstep(129.0, 140.0, x);
    // Keep rocky Lighthouse Promontory at (82, -94) above water!
    const lighthouseDist = Math.hypot(x - 82, z + 94);
    const oceanWeight = Math.max(southCoast, eastCoast) * smoothstep(7.5, 14.5, lighthouseDist);
    if (oceanWeight > 0) {
      h = THREE.MathUtils.lerp(h, -3.6, oceanWeight);
    }
    if (lighthouseDist < 12) {
      const lw = 1 - smoothstep(6.5, 12.0, lighthouseDist);
      h = Math.max(h, THREE.MathUtils.lerp(-1.5, 0.65, lw));
    }

    return h;
  }

  // Walkable surface height + surface material type ('gravel' | 'wood' | 'stone')
  getWalkableSurface(x, z, currentY = 0) {
    let groundY = this.sampleTerrainHeight(x, z);
    let surface = 'gravel';

    // Depot concrete/stone apron & turntable
    if (x > -26 && x < 16 && z > -25 && z < 25) {
      surface = 'stone';
    }

    // Countryside Stone Bridge Deck (walkable roadbed & parapet walkway)
    if (x >= 44 && x <= 92 && z >= 74.2 && z <= 81.8) {
      if (currentY >= 2.2 || groundY > 2.0) {
        groundY = Math.max(groundY, 4.22);
        surface = 'stone';
      }
    }

    // Busy Station Elevated Brick Platform (with gentle end ramps at Z = +-19..22.5)
    if (x >= 101.2 && x <= 109.7 && z >= -22.5 && z <= 22.5) {
      let platY = 1.36;
      if (z > 19.0) {
        platY = THREE.MathUtils.lerp(1.36, 0.8, (z - 19.0) / 3.5);
      } else if (z < -19.0) {
        platY = THREE.MathUtils.lerp(1.36, 0.8, (-19.0 - z) / 3.5);
      }
      if (currentY >= platY - 0.55) {
        groundY = Math.max(groundY, platY);
        surface = 'stone';
      }
    }

    // Coastal Wooden Piers over the ocean
    const onPier1 = x >= 23.5 && x <= 33.5 && z >= -106 && z <= -79.5;
    const onPier2 = x >= 51.5 && x <= 61.5 && z >= -108 && z <= -79.5;
    const onCrosswalk = x >= 70.0 && x <= 83.5 && z >= -95.0 && z <= -79.5;
    if (onPier1 || onPier2 || onCrosswalk) {
      if (currentY >= -0.3) {
        groundY = Math.max(groundY, 0.45);
        surface = 'wood';
      }
    }

    return { y: groundY, surface };
  }

  // Distance to nearest river or ocean water for ambient audio
  getDistanceToWater(x, z) {
    const dRiver = Math.max(0, this._riverDistance(x, z) - 9);
    const dOcean = z < -81 ? 0 : Math.min(Math.abs(z + 81), Math.max(0, 132 - x));
    return Math.min(dRiver, dOcean);
  }

  // Resolve 2D circle collision for Sage against solid buildings & props
  resolvePlayerCollision(pos, radius = 0.42) {
    // Keep within island bounds & above deep water
    pos.x = THREE.MathUtils.clamp(pos.x, -95, 142);
    pos.z = THREE.MathUtils.clamp(pos.z, -112, 135);

    for (const c of this.colliders) {
      if (c.type === 'circle') {
        const dx = pos.x - c.x;
        const dz = pos.z - c.z;
        const dist = Math.hypot(dx, dz);
        const minDist = c.r + radius;
        if (dist < minDist && dist > 0.0001) {
          const push = (minDist - dist) / dist;
          pos.x += dx * push;
          pos.z += dz * push;
        }
      } else if (c.type === 'box') {
        const closestX = THREE.MathUtils.clamp(pos.x, c.minX, c.maxX);
        const closestZ = THREE.MathUtils.clamp(pos.z, c.minZ, c.maxZ);
        const dx = pos.x - closestX;
        const dz = pos.z - closestZ;
        const distSq = dx * dx + dz * dz;
        if (distSq < radius * radius) {
          const dist = Math.sqrt(distSq);
          if (dist > 0.0001) {
            pos.x += (dx / dist) * (radius - dist);
            pos.z += (dz / dist) * (radius - dist);
          } else {
            // Inside box fallback: push out nearest face
            const left = Math.abs(pos.x - c.minX);
            const right = Math.abs(c.maxX - pos.x);
            const back = Math.abs(pos.z - c.minZ);
            const front = Math.abs(c.maxZ - pos.z);
            const m = Math.min(left, right, back, front);
            if (m === left) pos.x = c.minX - radius;
            else if (m === right) pos.x = c.maxX + radius;
            else if (m === back) pos.z = c.minZ - radius;
            else pos.z = c.maxZ + radius;
          }
        }
      }
    }

    // Prevent walking straight into deep river/ocean off unpaved banks
    const surf = this.getWalkableSurface(pos.x, pos.z, pos.y);
    if (surf.y < -1.35) {
      // Gently nudge back onto shoreline
      if (pos.z < -80.2) pos.z = -80.2;
    }
  }

  _buildTerrainAndWater() {
    const width = 340;
    const depth = 320;
    const segX = 190;
    const segZ = 180;
    const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
    geo.rotateX(-Math.PI / 2);
    // Center around (25, 10)
    geo.translate(25, 0, 10);

    const posAttr = geo.attributes.position;
    const colors = new Float32Array(posAttr.count * 3);
    const cGrassBright = new THREE.Color(0x5eb846);
    const cGrassLush = new THREE.Color(0x439638);
    const cHillTop = new THREE.Color(0x74c654);
    const cSand = new THREE.Color(0xe3cf98);
    const cBallast = new THREE.Color(0x8d8983);
    const cPlaza = new THREE.Color(0xa9a59c);
    const tmp = new THREE.Color();

    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i);
      const y = this.sampleTerrainHeight(x, z);
      posAttr.setY(i, y);

      // Vertex coloring by biome/zone
      if (y < -0.95) {
        tmp.copy(cSand).multiplyScalar(0.88);
      } else if (y < -0.15) {
        tmp.copy(cSand);
      } else {
        const hillT = smoothstep(0.5, 8.0, y);
        tmp.copy(cGrassLush).lerp(cGrassBright, 0.55).lerp(cHillTop, hillT * 0.65);
      }

      // Depot yard & Station plaza stone tint
      if (x > -24 && x < 14 && z > -24 && z < 24) {
        const w = (1 - smoothstep(18, 24, Math.abs(x + 5))) * (1 - smoothstep(18, 24, Math.abs(z)));
        tmp.lerp(cPlaza, w * 0.85);
      }
      if (x > 98 && x < 122 && z > -24 && z < 24) {
        const w = (1 - smoothstep(8, 13, Math.abs(x - 110))) * (1 - smoothstep(18, 24, Math.abs(z)));
        tmp.lerp(cPlaza, w * 0.75);
      }
      if (x > 10 && x < 88 && z >= -81.5 && z < -68) {
        tmp.lerp(cPlaza, 0.82);
      }

      // Gravel ballast along rails
      let minDistSq = Infinity;
      for (let j = 0; j < this.trackSamples.length; j += 2) {
        const s = this.trackSamples[j];
        const dSq = (x - s.x) ** 2 + (z - s.z) ** 2;
        if (dSq < minDistSq) minDistSq = dSq;
      }
      if (minDistSq < 11 && y > -0.5) {
        const bw = 1 - smoothstep(1.8, 3.3, Math.sqrt(minDistSq));
        tmp.lerp(cBallast, bw * 0.9);
      }

      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02
    });
    const terrain = new THREE.Mesh(geo, terrainMat);
    terrain.receiveShadow = true;
    this.scene.add(terrain);

    // Shimmering Water Plane (covers River Valley & Coastal Ocean at Y = -1.6)
    const waterGeo = new THREE.PlaneGeometry(420, 380, 96, 96);
    waterGeo.rotateX(-Math.PI / 2);
    waterGeo.translate(40, -1.6, -15);
    this.waterGeo = waterGeo;
    this.waterBaseY = new Float32Array(waterGeo.attributes.position.count);
    for (let i = 0; i < this.waterBaseY.length; i++) {
      this.waterBaseY[i] = waterGeo.attributes.position.getY(i);
    }

    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x1e95d9,
      roughness: 0.16,
      metalness: 0.32,
      transparent: true,
      opacity: 0.88
    });
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.receiveShadow = true;
    this.scene.add(water);
    this.waterMeshes.push(water);
  }

  _buildMainTrackGeometry() {
    // 1. Wooden Sleepers using InstancedMesh along the closed trackCurve
    const sleeperCount = Math.floor(this.trackLength / 0.78);
    const sleeperGeo = new THREE.BoxGeometry(2.35, 0.12, 0.26);
    const sleeperMat = new THREE.MeshStandardMaterial({
      color: 0x563924,
      roughness: 0.88,
      metalness: 0.05
    });
    const sleepers = new THREE.InstancedMesh(sleeperGeo, sleeperMat, sleeperCount);
    sleepers.castShadow = true;
    sleepers.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const up = new THREE.Vector3(0, 1, 0);
    const pt = new THREE.Vector3();
    const tan = new THREE.Vector3();

    for (let i = 0; i < sleeperCount; i++) {
      const u = i / sleeperCount;
      this.trackCurve.getPointAt(u, pt);
      this.trackCurve.getTangentAt(u, tan);
      dummy.position.set(pt.x, pt.y + 0.05, pt.z);
      dummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), tan.clone().setY(0).normalize());
      // Subtle track gradient pitch
      const pitch = -Math.asin(THREE.MathUtils.clamp(tan.y, -0.3, 0.3));
      dummy.rotateX(pitch);
      dummy.updateMatrix();
      sleepers.setMatrixAt(i, dummy.matrix);
    }
    sleepers.instanceMatrix.needsUpdate = true;
    this.scene.add(sleepers);

    // 2. Twin Steel Rails (Left & Right offset by +- TRACK_GAUGE / 2)
    const railSteps = 520;
    const halfGauge = TRACK_GAUGE * 0.5;
    const leftPts = [];
    const rightPts = [];
    for (let i = 0; i < railSteps; i++) {
      const u = i / railSteps;
      const p = this.trackCurve.getPointAt(u);
      const t = this.trackCurve.getTangentAt(u);
      const right = new THREE.Vector3().crossVectors(up, t).normalize(); //Wait: up x forward(+Z) = (+X)!
      leftPts.push(p.clone().addScaledVector(right, halfGauge).add(new THREE.Vector3(0, 0.14, 0)));
      rightPts.push(p.clone().addScaledVector(right, -halfGauge).add(new THREE.Vector3(0, 0.14, 0)));
    }

    const railMat = new THREE.MeshStandardMaterial({
      color: 0xc8d0d8,
      roughness: 0.32,
      metalness: 0.82
    });

    [leftPts, rightPts].forEach((pts) => {
      const railCurve = new THREE.CatmullRomCurve3(pts, true);
      const railGeo = new THREE.TubeGeometry(railCurve, railSteps, 0.048, 6, true);
      const railMesh = new THREE.Mesh(railGeo, railMat);
      railMesh.castShadow = true;
      railMesh.receiveShadow = true;
      this.scene.add(railMesh);
    });
  }

  _buildStraightSpurTrack(startVec, endVec) {
    const group = new THREE.Group();
    const dir = new THREE.Vector3().subVectors(endVec, startVec);
    const len = dir.length();
    dir.normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize();

    const sleeperMat = new THREE.MeshStandardMaterial({ color: 0x563924, roughness: 0.88 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0xc8d0d8, roughness: 0.32, metalness: 0.82 });
    const count = Math.max(2, Math.floor(len / 0.8));
    const yaw = Math.atan2(dir.x, dir.z);

    for (let i = 0; i <= count; i++) {
      const s = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.11, 0.24), sleeperMat);
      s.position.copy(startVec).addScaledVector(dir, (i / count) * len);
      s.position.y += 0.05;
      s.rotation.y = yaw;
      s.receiveShadow = true;
      group.add(s);
    }

    [-TRACK_GAUGE * 0.5, TRACK_GAUGE * 0.5].forEach((offset) => {
      const r = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.09, len), railMat);
      r.position.copy(startVec).addScaledVector(dir, len * 0.5).addScaledVector(right, offset);
      r.position.y += 0.14;
      r.rotation.y = yaw;
      r.castShadow = true;
      r.receiveShadow = true;
      group.add(r);
    });

    this.scene.add(group);
    return group;
  }

  _addInteractiveSwitch(x, y, z, label, onToggle) {
    const group = new THREE.Group();
    group.position.set(x, y, z);

    const base = new THREE.Mesh(
      new THREE.BoxGeometry(0.65, 0.16, 0.65),
      new THREE.MeshStandardMaterial({ color: 0x32373d, roughness: 0.7, metalness: 0.5 })
    );
    base.position.y = 0.08;
    base.castShadow = true;
    group.add(base);

    const pivot = new THREE.Group();
    pivot.position.y = 0.16;
    pivot.rotation.x = -0.38;
    group.add(pivot);

    const rod = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.045, 1.15, 8),
      new THREE.MeshStandardMaterial({ color: 0x22262b, metalness: 0.6, roughness: 0.4 })
    );
    rod.position.y = 0.56;
    rod.castShadow = true;
    pivot.add(rod);

    const handle = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 12, 12),
      new THREE.MeshStandardMaterial({ color: 0xe03a3c, roughness: 0.35 })
    );
    handle.position.y = 1.15;
    pivot.add(handle);

    // Signal Target Disc
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, 1.55, 8),
      new THREE.MeshStandardMaterial({ color: 0xdfe6ee, roughness: 0.5 })
    );
    post.position.set(0.22, 0.78, 0);
    group.add(post);

    const discMat = new THREE.MeshStandardMaterial({ color: 0x2ecc71, roughness: 0.4 });
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.04, 16), discMat);
    disc.rotation.x = Math.PI / 2;
    disc.position.set(0.22, 1.48, 0);
    group.add(disc);

    this.scene.add(group);

    const sw = {
      position: new THREE.Vector3(x, y, z),
      label,
      state: false,
      pivot,
      disc,
      discMat,
      targetRot: -0.38,
      toggle: () => {
        sw.state = !sw.state;
        sw.targetRot = sw.state ? 0.38 : -0.38;
        sw.discMat.color.setHex(sw.state ? 0xf5c242 : 0x2ecc71);
        if (onToggle) onToggle(sw.state);
      }
    };
    this.switches.push(sw);
    return sw;
  }

  _buildTankDepot() {
    const depot = new THREE.Group();
    const brickMat = new THREE.MeshStandardMaterial({ color: 0xb84a39, roughness: 0.85 });
    const creamMat = new THREE.MeshStandardMaterial({ color: 0xf4ead2, roughness: 0.78 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x394452, roughness: 0.75 });
    const doorMat = new THREE.MeshStandardMaterial({ color: 0x266d46, roughness: 0.65 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xe5b93c, roughness: 0.5 });

    // Tidmouth-style 3-bay Engine Roundhouse Shed at Z = [-21..-3]
    // Bay 1 (Center X = 0) is open at both ends so the loop passes cleanly through!
    // Bays 2 & 3 (X = -7.2 and X = -14.4) are cozy engine stalls facing +Z / Turntable!
    const bayCentersX = [0, -7.2, -14.4];
    const shedZMin = -21;
    const shedZMax = -3;
    const shedLen = shedZMax - shedZMin;
    const shedCenterZ = (shedZMin + shedZMax) * 0.5;
    const wallH = 5.6;

    // Outer & divider walls between bays
    const wallXs = [3.4, -3.6, -10.8, -17.8];
    wallXs.forEach((wx) => {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.65, wallH, shedLen), brickMat);
      wall.position.set(wx, wallH * 0.5, shedCenterZ);
      wall.castShadow = true;
      wall.receiveShadow = true;
      depot.add(wall);

      // Register solid wall collider
      this.colliders.push({
        type: 'box',
        minX: wx - 0.36,
        maxX: wx + 0.36,
        minZ: shedZMin - 0.2,
        maxZ: shedZMax + 0.2
      });
    });

    // Arched front headers, pitched roofs, roof smoke vents & back walls for bays 2 & 3
    bayCentersX.forEach((bx, idx) => {
      // Cream arch spandrel header on front (+Z) and back (-Z)
      [shedZMax, shedZMin].forEach((zFace, endIdx) => {
        const header = new THREE.Mesh(new THREE.BoxGeometry(7.2, 1.35, 0.72), creamMat);
        header.position.set(bx, wallH - 0.55, zFace);
        header.castShadow = true;
        depot.add(header);

        // Decorative brick arch ring
        const archRing = new THREE.Mesh(
          new THREE.TorusGeometry(2.45, 0.26, 10, 24, Math.PI),
          brickMat
        );
        archRing.position.set(bx, 3.65, zFace + (endIdx === 0 ? 0.22 : -0.22));
        depot.add(archRing);

        // Number plaque above each bay
        const plaque = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.12, 20), trimMat);
        plaque.rotation.x = Math.PI / 2;
        plaque.position.set(bx, wallH - 0.45, zFace + (endIdx === 0 ? 0.4 : -0.4));
        depot.add(plaque);
      });

      // Back wall on stalls 2 & 3 (keep Bay 0 pass-through open!)
      if (idx > 0) {
        const backWall = new THREE.Mesh(new THREE.BoxGeometry(6.8, wallH, 0.65), brickMat);
        backWall.position.set(bx, wallH * 0.5, shedZMin);
        backWall.castShadow = true;
        backWall.receiveShadow = true;
        depot.add(backWall);
        this.colliders.push({
          type: 'box',
          minX: bx - 3.4,
          maxX: bx + 3.4,
          minZ: shedZMin - 0.35,
          maxZ: shedZMin + 0.35
        });

        // Open green shed doors swung wide on front
        [-1, 1].forEach((side) => {
          const door = new THREE.Mesh(new THREE.BoxGeometry(1.5, 4.2, 0.16), doorMat);
          door.position.set(bx + side * 2.75, 2.1, shedZMax + 0.72);
          door.rotation.y = side * 0.45;
          door.castShadow = true;
          depot.add(door);
        });
      }

      // Pitched gable roof per bay
      const roofSlopeLen = 4.3;
      [-1, 1].forEach((side) => {
        const slope = new THREE.Mesh(new THREE.BoxGeometry(roofSlopeLen, 0.24, shedLen + 1.0), roofMat);
        slope.position.set(bx + side * 1.82, wallH + 1.02, shedCenterZ);
        slope.rotation.z = -side * 0.48;
        slope.castShadow = true;
        slope.receiveShadow = true;
        depot.add(slope);
      });

      // Roof smoke chimney vent
      const vent = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 1.5, 12), roofMat);
      vent.position.set(bx, wallH + 2.25, shedCenterZ + 2);
      vent.castShadow = true;
      depot.add(vent);
    });

    // Spur tracks inside Bays 2 & 3 leading toward the Turntable!
    const turntablePos = new THREE.Vector3(-14.4, 0, 11.5);
    this._buildStraightSpurTrack(new THREE.Vector3(-7.2, 0, -19), new THREE.Vector3(-11.2, 0, 5.8));
    this._buildStraightSpurTrack(new THREE.Vector3(-14.4, 0, -19), new THREE.Vector3(-14.4, 0, 5.2));
    this._buildStraightSpurTrack(new THREE.Vector3(-20.2, 0, 11.5), new THREE.Vector3(-27.0, 0, 11.5));

    // Classic Brick & Timber Turntable at (-14.4, 0, 11.5)
    const pitRim = new THREE.Mesh(
      new THREE.TorusGeometry(6.1, 0.35, 10, 40),
      brickMat
    );
    pitRim.rotation.x = Math.PI / 2;
    pitRim.position.set(turntablePos.x, 0.12, turntablePos.z);
    pitRim.receiveShadow = true;
    depot.add(pitRim);

    const pitFloor = new THREE.Mesh(
      new THREE.CylinderGeometry(6.0, 6.0, 0.08, 36),
      new THREE.MeshStandardMaterial({ color: 0x6d6a63, roughness: 0.92 })
    );
    pitFloor.position.set(turntablePos.x, -0.02, turntablePos.z);
    pitFloor.receiveShadow = true;
    depot.add(pitFloor);

    this.turntableBridge = new THREE.Group();
    this.turntableBridge.position.copy(turntablePos);
    const bridgeDeck = new THREE.Mesh(
      new THREE.BoxGeometry(2.9, 0.22, 11.6),
      new THREE.MeshStandardMaterial({ color: 0x6f4b2f, roughness: 0.85 })
    );
    bridgeDeck.position.y = 0.05;
    bridgeDeck.receiveShadow = true;
    this.turntableBridge.add(bridgeDeck);

    // Side red steel girders on turntable bridge
    [-1.32, 1.32].forEach((gx) => {
      const girder = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.65, 11.4),
        new THREE.MeshStandardMaterial({ color: 0xc93b3b, roughness: 0.55, metalness: 0.3 })
      );
      girder.position.set(gx, 0.36, 0);
      girder.castShadow = true;
      this.turntableBridge.add(girder);
    });
    // Rails on turntable bridge
    const railMat = new THREE.MeshStandardMaterial({ color: 0xc8d0d8, roughness: 0.3, metalness: 0.82 });
    [-TRACK_GAUGE * 0.5, TRACK_GAUGE * 0.5].forEach((rx) => {
      const r = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.09, 11.5), railMat);
      r.position.set(rx, 0.19, 0);
      this.turntableBridge.add(r);
    });
    this.turntableBridge.rotation.y = this.turntableAngle;
    depot.add(this.turntableBridge);

    // Interactive Turntable Control Lever!
    this._addInteractiveSwitch(-7.5, 0, 10.5, 'Rotate Depot Turntable', (state) => {
      this.turntableTargetAngle = state ? Math.PI * 0.5 : 0.0;
    });

    // Interactive Mainline Departure Switch!
    this._addInteractiveSwitch(3.2, 0, 16.5, 'Pull Yard Track Switch');

    // Water Tower at (7.4, 0, 10.5)
    const wtGroup = new THREE.Group();
    wtGroup.position.set(7.4, 0, 10.5);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x4b3524, roughness: 0.85 });
    [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 4.2, 8), legMat);
      leg.position.set(lx, 2.1, lz);
      leg.castShadow = true;
      wtGroup.add(leg);
    });
    const tankBarrel = new THREE.Mesh(
      new THREE.CylinderGeometry(2.05, 1.95, 3.1, 20),
      new THREE.MeshStandardMaterial({ color: 0x8c5530, roughness: 0.8 })
    );
    tankBarrel.position.y = 5.55;
    tankBarrel.castShadow = true;
    wtGroup.add(tankBarrel);

    // Iron hoops around water tower
    [4.4, 5.5, 6.6].forEach((hy) => {
      const hoop = new THREE.Mesh(
        new THREE.TorusGeometry(2.03, 0.055, 8, 24),
        new THREE.MeshStandardMaterial({ color: 0x252a30, metalness: 0.65 })
      );
      hoop.rotation.x = Math.PI / 2;
      hoop.position.y = hy;
      wtGroup.add(hoop);
    });
    const wtRoof = new THREE.Mesh(new THREE.ConeGeometry(2.35, 1.35, 20), roofMat);
    wtRoof.position.y = 7.75;
    wtRoof.castShadow = true;
    wtGroup.add(wtRoof);

    // Water spout extending toward track
    const spout = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.18, 3.2, 10),
      new THREE.MeshStandardMaterial({ color: 0x5c6670, metalness: 0.6, roughness: 0.4 })
    );
    spout.position.set(-2.9, 4.3, 0);
    spout.rotation.z = 1.18;
    spout.castShadow = true;
    wtGroup.add(spout);
    depot.add(wtGroup);
    this.colliders.push({ type: 'circle', x: 7.4, z: 10.5, r: 2.1 });

    // Coal Hopper at (8.2, 0, -1.5)
    const hopper = new THREE.Group();
    hopper.position.set(8.2, 0, -1.5);
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x3c434a, roughness: 0.65, metalness: 0.45 });
    [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]].forEach(([lx, lz]) => {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.28, 4.4, 0.28), steelMat);
      post.position.set(lx, 2.2, lz);
      post.castShadow = true;
      hopper.add(post);
    });
    const bin = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 1.1, 2.8, 4), steelMat);
    bin.rotation.y = Math.PI * 0.25;
    bin.position.y = 4.8;
    bin.castShadow = true;
    hopper.add(bin);

    const coalPile = new THREE.Mesh(
      new THREE.DodecahedronGeometry(1.55, 1),
      new THREE.MeshStandardMaterial({ color: 0x1c1e22, roughness: 0.95 })
    );
    coalPile.scale.set(1.15, 0.55, 1.15);
    coalPile.position.y = 6.2;
    hopper.add(coalPile);

    const groundCoal = coalPile.clone();
    groundCoal.position.set(-2.2, 0.35, 0);
    groundCoal.scale.set(1.1, 0.48, 1.0);
    hopper.add(groundCoal);

    depot.add(hopper);
    this.colliders.push({ type: 'circle', x: 8.2, z: -1.5, r: 2.2 });

    // Stacked Wooden Crates & Oil Drums around Depot Yard
    this._addCrateCluster(depot, 6.2, 0, 4.5);
    this._addCrateCluster(depot, -5.6, 0, 17.5);
    this.scene.add(depot);
  }

  _addCrateCluster(parent, x, y, z) {
    const crateMat = new THREE.MeshStandardMaterial({ color: 0xc8924f, roughness: 0.82 });
    const barrelMat = new THREE.MeshStandardMaterial({ color: 0x2465a8, roughness: 0.45, metalness: 0.25 });

    const offsets = [
      [0, 0.5, 0, 1.0],
      [1.08, 0.45, 0.15, 0.9],
      [0.48, 1.42, 0.05, 0.85]
    ];
    offsets.forEach(([ox, oy, oz, sz]) => {
      const c = new THREE.Mesh(new THREE.BoxGeometry(sz, sz, sz), crateMat);
      c.position.set(x + ox, y + oy, z + oz);
      c.rotation.y = (ox * 1.7) % 0.5;
      c.castShadow = true;
      c.receiveShadow = true;
      parent.add(c);
    });

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 1.1, 14), barrelMat);
    barrel.position.set(x - 0.9, y + 0.55, z + 0.5);
    barrel.castShadow = true;
    parent.add(barrel);

    this.colliders.push({ type: 'circle', x: x + 0.2, z: z + 0.2, r: 1.55 });
  }

  _buildCountrysideBridge() {
    // Stone Arched Viaduct carrying rails along X in [44..92] at Z = 78, deck Y = 4.2
    const bridge = new THREE.Group();
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x99958c, roughness: 0.88 });
    const trimStone = new THREE.MeshStandardMaterial({ color: 0xb7b2a8, roughness: 0.8 });

    // Roadbed deck slab
    const deck = new THREE.Mesh(new THREE.BoxGeometry(48, 0.85, 7.6), stoneMat);
    deck.position.set(68, 3.78, 78);
    deck.castShadow = true;
    deck.receiveShadow = true;
    bridge.add(deck);

    // North & South stone parapet walls (with coping stones)
    [-3.55, 3.55].forEach((oz) => {
      const parapet = new THREE.Mesh(new THREE.BoxGeometry(48, 1.05, 0.48), stoneMat);
      parapet.position.set(68, 4.72, 78 + oz);
      parapet.castShadow = true;
      parapet.receiveShadow = true;
      bridge.add(parapet);

      const coping = new THREE.Mesh(new THREE.BoxGeometry(48.4, 0.18, 0.62), trimStone);
      coping.position.set(68, 5.3, 78 + oz);
      bridge.add(coping);
    });

    // 4 Grand Stone Bridge Piers & 3 Vaulted Arches spanning the river!
    const pierXs = [49, 61.5, 74.5, 87];
    pierXs.forEach((px) => {
      const pier = new THREE.Mesh(new THREE.BoxGeometry(2.8, 8.2, 7.8), stoneMat);
      pier.position.set(px, -0.3, 78);
      pier.castShadow = true;
      pier.receiveShadow = true;
      bridge.add(pier);
    });

    [55.25, 68.0, 80.75].forEach((ax) => {
      [-3.5, 3.5].forEach((oz) => {
        const arch = new THREE.Mesh(
          new THREE.TorusGeometry(4.85, 0.62, 10, 24, Math.PI),
          trimStone
        );
        arch.position.set(ax, -0.9, 78 + oz);
        arch.castShadow = true;
        bridge.add(arch);
      });
    });

    this.scene.add(bridge);
  }

  _buildBusyStation() {
    // Sodor Central Station along X = 112 (track), elevated brick platform on West side X = 105.4
    const station = new THREE.Group();
    const brickMat = new THREE.MeshStandardMaterial({ color: 0xb94738, roughness: 0.84 });
    const whiteTrim = new THREE.MeshStandardMaterial({ color: 0xf4f2eb, roughness: 0.65 });
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x236f48, roughness: 0.6 });
    const creamMat = new THREE.MeshStandardMaterial({ color: 0xf6ebd2, roughness: 0.75 });
    const roofSlate = new THREE.MeshStandardMaterial({ color: 0x35404f, roughness: 0.72 });

    // Main Brick Platform (top at Y = 1.36)
    const plat = new THREE.Mesh(new THREE.BoxGeometry(8.4, 0.72, 38), brickMat);
    plat.position.set(105.4, 1.0, 0);
    plat.receiveShadow = true;
    plat.castShadow = true;
    station.add(plat);

    // White safety coping along trackside edge
    const coping = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.1, 38.2), whiteTrim);
    coping.position.set(109.4, 1.37, 0);
    coping.receiveShadow = true;
    station.add(coping);

    // End access ramps (North Z = +19..22.5, South Z = -19..-22.5)
    [1, -1].forEach((dir) => {
      const ramp = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.6, 4.0), brickMat);
      ramp.position.set(105.4, 0.85, dir * 20.6);
      ramp.rotation.x = dir * 0.16;
      ramp.receiveShadow = true;
      station.add(ramp);
    });

    // Main Station Building behind platform (X = 98.4, Z = 0)
    const hall = new THREE.Mesh(new THREE.BoxGeometry(6.2, 4.6, 16), creamMat);
    hall.position.set(98.2, 3.1, 0);
    hall.castShadow = true;
    hall.receiveShadow = true;
    station.add(hall);

    const hallRoof = new THREE.Mesh(new THREE.ConeGeometry(6.4, 2.8, 4), roofSlate);
    hallRoof.rotation.y = Math.PI * 0.25;
    hallRoof.scale.set(0.8, 1, 2.1);
    hallRoof.position.set(98.2, 6.8, 0);
    hallRoof.castShadow = true;
    station.add(hallRoof);
    this.colliders.push({ type: 'box', minX: 95.0, maxX: 101.4, minZ: -8.2, maxZ: 8.2 });

    // Ornate Clock Tower rising above Station at (98.2, Y, -6.5)
    const tower = new THREE.Mesh(new THREE.BoxGeometry(3.4, 11.5, 3.4), brickMat);
    tower.position.set(98.2, 6.5, -6.5);
    tower.castShadow = true;
    station.add(tower);

    const spire = new THREE.Mesh(new THREE.ConeGeometry(2.55, 3.6, 4), roofSlate);
    spire.rotation.y = Math.PI * 0.25;
    spire.position.set(98.2, 14.0, -6.5);
    spire.castShadow = true;
    station.add(spire);

    // Clock Face facing the platform & tracks (+X)
    const dial = new THREE.Mesh(
      new THREE.CylinderGeometry(1.05, 1.05, 0.12, 24),
      new THREE.MeshStandardMaterial({ color: 0xfffdf5, roughness: 0.4 })
    );
    dial.rotation.z = Math.PI * 0.5;
    dial.position.set(99.92, 10.2, -6.5);
    station.add(dial);

    const clockPivot = new THREE.Group();
    clockPivot.position.set(100.02, 10.2, -6.5);
    const handMat = new THREE.MeshStandardMaterial({ color: 0x1b2430 });
    const minuteHand = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.78, 0.08), handMat);
    minuteHand.position.y = 0.32;
    const hourHand = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.52, 0.1), handMat);
    hourHand.position.z = 0.22;
    hourHand.rotation.x = Math.PI * 0.5;
    clockPivot.add(minuteHand, hourHand);
    station.add(clockPivot);
    this.clockHands = { minuteHand };

    // Station Canopy supported by cast-iron pillars
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.28, 28), canopyMat);
    canopy.position.set(105.6, 4.55, 0);
    canopy.castShadow = true;
    station.add(canopy);

    const valence = new THREE.Mesh(new THREE.BoxGeometry(7.35, 0.32, 28.2), whiteTrim);
    valence.position.set(105.6, 4.35, 0);
    station.add(valence);

    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x1d4d35, metalness: 0.5, roughness: 0.45 });
    [-11, -3.7, 3.7, 11].forEach((pz) => {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 3.2, 10), pillarMat);
      col.position.set(107.6, 2.95, pz);
      col.castShadow = true;
      station.add(col);
    });

    // Wooden Platform Benches
    const benchMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.78 });
    [-7.5, 7.5].forEach((bz) => {
      const seat = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.1, 2.3), benchMat);
      seat.position.set(103.6, 1.82, bz);
      seat.castShadow = true;
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.55, 2.3), benchMat);
      back.position.set(103.32, 2.1, bz);
      back.castShadow = true;
      station.add(seat, back);
    });

    // Interactive Station Signal Switch
    this._addInteractiveSwitch(108.5, 1.36, 15.5, 'Set Station Departure Signal');

    this.scene.add(station);
  }

  _buildCoastalDocks() {
    // Brendam Coastal Docks along Z = -78.. -108, X = 14..86
    const docks = new THREE.Group();
    const stoneWallMat = new THREE.MeshStandardMaterial({ color: 0x7b7f85, roughness: 0.9 });
    const plankMat = new THREE.MeshStandardMaterial({ color: 0x8a623c, roughness: 0.85 });
    const pilingMat = new THREE.MeshStandardMaterial({ color: 0x4b3621, roughness: 0.92 });

    // Stone Harbor Quay Sea-Wall along Z = -80.5
    const seaWall = new THREE.Mesh(new THREE.BoxGeometry(82, 3.6, 1.6), stoneWallMat);
    seaWall.position.set(48, -1.35, -80.4);
    seaWall.receiveShadow = true;
    docks.add(seaWall);

    // Two Wooden Piers jutting South over the Ocean + Lighthouse Causeway
    const piers = [
      { cx: 28.5, cz: -93, w: 10, len: 26 },
      { cx: 56.5, cz: -94, w: 10, len: 28 },
      { cx: 76.8, cz: -87.5, w: 13.5, len: 15 }
    ];

    piers.forEach(({ cx, cz, w, len }) => {
      const deck = new THREE.Mesh(new THREE.BoxGeometry(w, 0.28, len), plankMat);
      deck.position.set(cx, 0.31, cz);
      deck.castShadow = true;
      deck.receiveShadow = true;
      docks.add(deck);

      // Timber pilings into ocean
      for (let dz = -len * 0.45; dz <= len * 0.45; dz += 5.2) {
        [-w * 0.43, w * 0.43].forEach((dx) => {
          const pile = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 4.2, 8), pilingMat);
          pile.position.set(cx + dx, -1.2, cz + dz);
          pile.castShadow = true;
          docks.add(pile);
        });
      }
    });

    // Iconic Red-and-White Striped Coastal Lighthouse at (82, 0.65, -94)
    const lhGroup = new THREE.Group();
    lhGroup.position.set(82, 0.65, -94);
    const stripeColors = [0xf7f7f5, 0xd83434, 0xf7f7f5, 0xd83434, 0xf7f7f5];
    stripeColors.forEach((hex, idx) => {
      const rBottom = 2.6 - idx * 0.22;
      const rTop = 2.6 - (idx + 1) * 0.22;
      const seg = new THREE.Mesh(
        new THREE.CylinderGeometry(rTop, rBottom, 2.8, 20),
        new THREE.MeshStandardMaterial({ color: hex, roughness: 0.55 })
      );
      seg.position.y = 1.4 + idx * 2.8;
      seg.castShadow = true;
      seg.receiveShadow = true;
      lhGroup.add(seg);
    });

    const lanternGlass = new THREE.Mesh(
      new THREE.CylinderGeometry(1.3, 1.3, 1.8, 16),
      new THREE.MeshStandardMaterial({
        color: 0xfff3b0,
        emissive: 0xffd15c,
        emissiveIntensity: 0.9,
        roughness: 0.2
      })
    );
    lanternGlass.position.y = 14.9;
    lhGroup.add(lanternGlass);

    const lhCap = new THREE.Mesh(
      new THREE.ConeGeometry(1.65, 1.6, 16),
      new THREE.MeshStandardMaterial({ color: 0x252c36, roughness: 0.6 })
    );
    lhCap.position.y = 16.5;
    lhGroup.add(lhCap);

    // Rotating Lighthouse Beacon Cone
    this.lighthouseBeam = new THREE.Group();
    this.lighthouseBeam.position.y = 14.9;
    const beamCone = new THREE.Mesh(
      new THREE.ConeGeometry(3.2, 18, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffe885,
        transparent: true,
        opacity: 0.18,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    beamCone.rotation.z = Math.PI * 0.5;
    beamCone.position.x = 9.2;
    this.lighthouseBeam.add(beamCone);
    lhGroup.add(this.lighthouseBeam);
    docks.add(lhGroup);
    this.colliders.push({ type: 'circle', x: 82, z: -94, r: 2.8 });

    // Dockside Yellow Cargo Crane ("Cranky"-inspired silhouette!) at (43, 0.4, -83.5)
    const crane = new THREE.Group();
    crane.position.set(43, 0.4, -83.5);
    const craneMat = new THREE.MeshStandardMaterial({ color: 0xdfa82c, roughness: 0.55, metalness: 0.3 });
    const tower = new THREE.Mesh(new THREE.BoxGeometry(2.2, 7.5, 2.2), craneMat);
    tower.position.y = 3.75;
    tower.castShadow = true;
    crane.add(tower);

    const cab = new THREE.Mesh(
      new THREE.BoxGeometry(2.6, 2.2, 2.8),
      new THREE.MeshStandardMaterial({ color: 0x427c5b, roughness: 0.6 })
    );
    cab.position.y = 8.2;
    cab.castShadow = true;
    crane.add(cab);

    const boom = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 9.5), craneMat);
    boom.position.set(0, 10.6, -3.2);
    boom.rotation.x = 0.48;
    boom.castShadow = true;
    crane.add(boom);
    docks.add(crane);
    this.colliders.push({ type: 'circle', x: 43, z: -83.5, r: 1.5 });

    // Cargo Crates on Piers & Quay
    this._addCrateCluster(docks, 27.5, 0.45, -98);
    this._addCrateCluster(docks, 55.8, 0.45, -99);
    this._addCrateCluster(docks, 63.0, 0.4, -71);

    // Interactive Harbor Switch
    this._addInteractiveSwitch(34.5, 0.4, -74.5, 'Set Harbor Quay Signal');

    // Bobbing Tugboat moored beside Pier 1
    this.harborBoat = new THREE.Group();
    this.harborBoat.position.set(39.5, -1.45, -96);
    const hull = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 1.3, 7.2),
      new THREE.MeshStandardMaterial({ color: 0xc83737, roughness: 0.6 })
    );
    hull.castShadow = true;
    const wheelhouse = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 1.6, 2.4),
      new THREE.MeshStandardMaterial({ color: 0xf7f5eb, roughness: 0.6 })
    );
    wheelhouse.position.set(0, 1.35, 0.6);
    wheelhouse.castShadow = true;
    const boatFunnel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.36, 1.5, 12),
      new THREE.MeshStandardMaterial({ color: 0x22262c })
    );
    boatFunnel.position.set(0, 2.2, -1.1);
    this.harborBoat.add(hull, wheelhouse, boatFunnel);
    docks.add(this.harborBoat);

    this.scene.add(docks);
  }

  _buildTreesAndScenery() {
    // Stylized puffy Sodor trees placed across hills & meadows away from rails & water
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6c4728, roughness: 0.9 });
    const leafColors = [0x3ca344, 0x4cb944, 0x2f8c3c];

    const candidates = [
      [-32, 32], [-42, 14], [-38, -18], [-28, -48],
      [-18, 52], [-4, 72], [16, 86], [28, 102],
      [48, 114], [88, 108], [108, 92], [124, 62],
      [42, 14], [54, -4], [62, 18], [36, -18],
      [68, -28], [84, -18], [86, 28], [46, 44],
      [-45, 65], [-55, -5], [126, 18], [125, -18],
      [8, -48], [26, -52], [58, -50], [80, -45]
    ];

    candidates.forEach(([tx, tz], idx) => {
      const ty = this.sampleTerrainHeight(tx, tz);
      if (ty < 0.05) return;

      const tree = new THREE.Group();
      const scale = 0.85 + (idx % 5) * 0.14;
      tree.position.set(tx, ty, tz);

      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.24 * scale, 0.36 * scale, 2.1 * scale, 8), trunkMat);
      trunk.position.y = 1.0 * scale;
      trunk.castShadow = true;
      tree.add(trunk);

      const leafMat = new THREE.MeshStandardMaterial({
        color: leafColors[idx % leafColors.length],
        roughness: 0.82
      });
      const crownMain = new THREE.Mesh(new THREE.IcosahedronGeometry(1.65 * scale, 1), leafMat);
      crownMain.position.y = 2.85 * scale;
      crownMain.castShadow = true;
      crownMain.receiveShadow = true;
      tree.add(crownMain);

      const crownSub = new THREE.Mesh(new THREE.IcosahedronGeometry(1.15 * scale, 1), leafMat);
      crownSub.position.set(0.75 * scale, 2.35 * scale, 0.45 * scale);
      crownSub.castShadow = true;
      tree.add(crownSub);

      this.scene.add(tree);
      this.colliders.push({ type: 'circle', x: tx, z: tz, r: 0.55 * scale });
    });
  }

  _buildStylizedClouds() {
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0.0,
      flatShading: true
    });

    for (let i = 0; i < 18; i++) {
      const group = new THREE.Group();
      const puffs = 3 + (i % 3);
      for (let p = 0; p < puffs; p++) {
        const r = 4.2 + ((i + p) % 4) * 1.4;
        const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), cloudMat);
        puff.position.set((p - puffs * 0.5) * 4.5, (p % 2) * 1.2, ((p * 7) % 3 - 1) * 1.6);
        puff.scale.set(1.25, 0.72, 1.0);
        group.add(puff);
      }
      group.position.set(
        -160 + (i * 47) % 380,
        54 + (i % 4) * 9,
        -150 + (i * 73) % 340
      );
      this.scene.add(group);
      this.clouds.push({ mesh: group, speed: 1.1 + (i % 4) * 0.35 });
    }
  }

  getCurrentStop(pos) {
    let best = this.stops[0];
    let bestScore = Infinity;
    for (const stop of this.stops) {
      const d = pos.distanceTo(stop.center);
      if (d < bestScore) {
        bestScore = d;
        best = stop;
      }
    }
    if (bestScore > 56) {
      return {
        name: 'Sodor Mainline Loop',
        subtitle: `Near ${best.name}`
      };
    }
    return best;
  }

  findNearestSwitch(pos, maxDist = 3.2) {
    let nearest = null;
    let bestD = maxDist;
    for (const sw of this.switches) {
      const d = pos.distanceTo(sw.position);
      if (d < bestD) {
        bestD = d;
        nearest = sw;
      }
    }
    return nearest;
  }

  update(dt, elapsed, focusPos) {
    // Keep shadow camera centered around Sage / Thomas for crisp close-up shadows everywhere!
    if (focusPos) {
      this.sunLight.target.position.set(focusPos.x, focusPos.y, focusPos.z);
      this.sunLight.position.copy(focusPos).add(this.sunOffset);
    }

    // Drift stylized clouds
    for (const c of this.clouds) {
      c.mesh.position.x += c.speed * dt;
      if (c.mesh.position.x > 240) c.mesh.position.x = -200;
    }

    // Animate turntable bridge & switch levers smoothly
    if (this.turntableBridge) {
      this.turntableAngle = THREE.MathUtils.lerp(
        this.turntableAngle,
        this.turntableTargetAngle,
        Math.min(1, dt * 2.2)
      );
      this.turntableBridge.rotation.y = this.turntableAngle;
    }
    for (const sw of this.switches) {
      sw.pivot.rotation.x = THREE.MathUtils.lerp(sw.pivot.rotation.x, sw.targetRot, Math.min(1, dt * 10));
    }

    // Station clock & Coastal Lighthouse beacon & Harbor tugboat bobbing
    if (this.clockHands) {
      this.clockHands.minuteHand.parent.rotation.x = -elapsed * 0.15;
    }
    if (this.lighthouseBeam) {
      this.lighthouseBeam.rotation.y = elapsed * 1.1;
    }
    if (this.harborBoat) {
      this.harborBoat.position.y = -1.45 + Math.sin(elapsed * 1.8) * 0.1;
      this.harborBoat.rotation.z = Math.sin(elapsed * 1.4) * 0.045;
    }

    // Shimmering water waves
    if (this.waterGeo) {
      const pos = this.waterGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const wx = pos.getX(i);
        const wz = pos.getZ(i);
        const wave = Math.sin(wx * 0.14 + elapsed * 2.1) * 0.09 + Math.cos(wz * 0.16 + elapsed * 1.7) * 0.08;
        pos.setY(i, this.waterBaseY[i] + wave);
      }
      pos.needsUpdate = true;
    }
  }
}
