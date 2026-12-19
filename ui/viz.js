// Night Shift — signature 3D visualizations (Three.js)
// Defensive: falls back gracefully if WebGL/Three fails.

let THREE = null;
let hero = null;
let threat = null;
let raf = 0;
let last = 0;
const pointer = { x: 0, y: 0, tx: 0, ty: 0 };

async function loadThree() {
  if (THREE) return THREE;
  try {
    THREE = await import('https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js');
    return THREE;
  } catch (e) {
    console.warn('[viz] Three.js unavailable, using CSS fallback', e);
    return null;
  }
}

function makeRenderer(container) {
  const T = THREE;
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth, container.clientHeight, false);
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.display = 'block';
  container.innerHTML = '';
  container.appendChild(renderer.domElement);
  return renderer;
}

function disposeScene(obj) {
  if (!obj) return;
  const { renderer, scene } = obj;
  if (scene) {
    scene.traverse((n) => {
      if (n.geometry) n.geometry.dispose();
      if (n.material) {
        if (Array.isArray(n.material)) n.material.forEach(m => { if (m.map) m.map.dispose(); m.dispose(); });
        else { if (n.material.map) n.material.map.dispose(); n.material.dispose(); }
      }
    });
  }
  if (renderer) {
    renderer.dispose();
    if (renderer.domElement && renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
  }
}

function randSpherePoint(radius) {
  const u = Math.random();
  const v = Math.random();
  const theta = 2 * Math.PI * u;
  const phi = Math.acos(2 * v - 1);
  return [
    radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.sin(phi) * Math.sin(theta),
    radius * Math.cos(phi)
  ];
}

export async function mountHero(container, metrics = {}) {
  await destroyHero();
  if (!container) return;
  const T = await loadThree();
  if (!T) { mountFallback(container, 'hero'); return; }
  try {
    const w = container.clientWidth || 600;
    const h = container.clientHeight || 420;
    const renderer = makeRenderer(container);
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(48, w / h, 0.1, 100);
    camera.position.set(0, 0, 8.5);

    const group = new T.Group();
    scene.add(group);

    // Core glow
    const coreGeo = new T.SphereGeometry(1.35, 48, 48);
    const coreMat = new T.MeshBasicMaterial({ color: 0x3dd6ff, transparent: true, opacity: 0.08 });
    const core = new T.Mesh(coreGeo, coreMat);
    group.add(core);

    const innerGeo = new T.SphereGeometry(1.0, 32, 32);
    const innerMat = new T.MeshBasicMaterial({ color: 0x8cf3ff, transparent: true, opacity: 0.06 });
    group.add(new T.Mesh(innerGeo, innerMat));

    // Neural nodes
    const nodeCount = 140;
    const nodePositions = new Float32Array(nodeCount * 3);
    const nodeColors = new Float32Array(nodeCount * 3);
    const base = [];
    for (let i = 0; i < nodeCount; i++) {
      const [x, y, z] = randSpherePoint(1.75 + Math.random() * 0.45);
      base.push([x, y, z]);
      nodePositions[i * 3] = x;
      nodePositions[i * 3 + 1] = y;
      nodePositions[i * 3 + 2] = z;
      const t = Math.random();
      const c = t > 0.85 ? [1.0, 0.72, 0.35] : t > 0.55 ? [0.55, 0.95, 1.0] : [0.24, 0.82, 1.0];
      nodeColors[i * 3] = c[0]; nodeColors[i * 3 + 1] = c[1]; nodeColors[i * 3 + 2] = c[2];
    }
    const nodeGeo = new T.BufferGeometry();
    nodeGeo.setAttribute('position', new T.BufferAttribute(nodePositions, 3));
    nodeGeo.setAttribute('color', new T.BufferAttribute(nodeColors, 3));
    const nodeMat = new T.PointsMaterial({ size: 0.055, vertexColors: true, transparent: true, opacity: 0.95, blending: T.AdditiveBlending, depthWrite: false });
    const nodes = new T.Points(nodeGeo, nodeMat);
    group.add(nodes);

    // Connections
    const linePos = [];
    for (let i = 0; i < nodeCount; i++) {
      let links = 0;
      for (let j = i + 1; j < nodeCount && links < 3; j++) {
        const dx = base[i][0]-base[j][0], dy = base[i][1]-base[j][1], dz = base[i][2]-base[j][2];
        const d = Math.sqrt(dx*dx+dy*dy+dz*dz);
        if (d < 0.85) {
          linePos.push(...base[i], ...base[j]);
          links++;
        }
      }
    }
    const lineGeo = new T.BufferGeometry();
    lineGeo.setAttribute('position', new T.Float32BufferAttribute(linePos, 3));
    const lineMat = new T.LineBasicMaterial({ color: 0x4fdfff, transparent: true, opacity: 0.16, blending: T.AdditiveBlending });
    const lines = new T.LineSegments(lineGeo, lineMat);
    group.add(lines);

    // Outer wireframe shell
    const shellGeo = new T.IcosahedronGeometry(2.35, 1);
    const shellMat = new T.MeshBasicMaterial({ color: 0x53d6e6, wireframe: true, transparent: true, opacity: 0.08 });
    const shell = new T.Mesh(shellGeo, shellMat);
    group.add(shell);

    // Orbital rings
    function ring(radius, tube, color, rotX, rotY, opacity=0.55) {
      const geo = new T.TorusGeometry(radius, tube, 16, 160);
      const mat = new T.MeshBasicMaterial({ color, transparent: true, opacity, blending: T.AdditiveBlending });
      const mesh = new T.Mesh(geo, mat);
      mesh.rotation.x = rotX;
      mesh.rotation.y = rotY;
      group.add(mesh);
      return mesh;
    }
    const ringA = ring(2.85, 0.012, 0x5fe9ff, Math.PI / 2, 0, 0.7);
    const ringB = ring(3.15, 0.008, 0x7fd7ff, Math.PI / 2.4, 0.5, 0.35);
    const ringC = ring(2.55, 0.008, 0xffbe6a, Math.PI / 1.8, -0.4, 0.25);

    // Ring particles
    const particleCount = 220;
    const pPos = new Float32Array(particleCount * 3);
    const pMeta = [];
    for (let i = 0; i < particleCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 2.7 + (Math.random() - 0.5) * 0.9;
      const y = (Math.random() - 0.5) * 0.35;
      pPos[i*3] = Math.cos(a) * r;
      pPos[i*3+1] = y;
      pPos[i*3+2] = Math.sin(a) * r;
      pMeta.push({ a, r, y, speed: 0.15 + Math.random() * 0.35, wobble: Math.random()*Math.PI*2 });
    }
    const pGeo = new T.BufferGeometry();
    pGeo.setAttribute('position', new T.BufferAttribute(pPos, 3));
    const pMat = new T.PointsMaterial({ size: 0.03, color: 0x9cf5ff, transparent: true, opacity: 0.8, blending: T.AdditiveBlending, depthWrite: false });
    const particles = new T.Points(pGeo, pMat);
    group.add(particles);

    // Lights (subtle, even though mostly basic materials)
    const light = new T.PointLight(0x5fdfff, 2, 30);
    light.position.set(3, 2, 4);
    scene.add(light);
    scene.add(new T.AmbientLight(0x4aa7c7, 0.4));

    hero = { renderer, scene, camera, group, nodes, lines, shell, ringA, ringB, ringC, particles, pMeta, base, container, metrics, pulse: 0 };

    if (!raf) raf = requestAnimationFrame(tick);
    handleResize();
  } catch (e) {
    console.warn('[viz] hero mount failed', e);
    mountFallback(container, 'hero');
  }
}

export async function mountThreat(container, summary = {}) {
  await destroyThreat();
  if (!container) return;
  const T = await loadThree();
  if (!T) { mountFallback(container, 'threat'); return; }
  try {
    const w = container.clientWidth || 500;
    const h = container.clientHeight || 360;
    const renderer = makeRenderer(container);
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(50, w / h, 0.1, 100);
    camera.position.set(0, 0, 7);

    const group = new T.Group();
    scene.add(group);

    const shell = new T.Mesh(
      new T.SphereGeometry(1.9, 2, 2),
      new T.MeshBasicMaterial({ color: 0xff8b6a, wireframe: true, transparent: true, opacity: 0.07 })
    );
    group.add(shell);
    const core = new T.Mesh(
      new T.SphereGeometry(1.1, 32, 32),
      new T.MeshBasicMaterial({ color: 0xff6a5a, transparent: true, opacity: 0.06 })
    );
    group.add(core);

    const total = Math.max(24, Math.min(90, Number(summary.total || 24)));
    const critN = Math.max(4, Math.min(total, Number(summary.critical || 6)));
    const highN = Math.max(4, Math.min(total - critN, Number(summary.high || 8)));
    const pos = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const base = [];
    for (let i = 0; i < total; i++) {
      const [x,y,z] = randSpherePoint(1.6 + Math.random() * 0.7);
      base.push([x,y,z]);
      pos[i*3]=x; pos[i*3+1]=y; pos[i*3+2]=z;
      let c = [0.53, 0.88, 1.0]; // low/info
      if (i < critN) c = [1.0, 0.38, 0.42];
      else if (i < critN + highN) c = [1.0, 0.72, 0.35];
      colors[i*3]=c[0]; colors[i*3+1]=c[1]; colors[i*3+2]=c[2];
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos, 3));
    geo.setAttribute('color', new T.BufferAttribute(colors, 3));
    const pts = new T.Points(geo, new T.PointsMaterial({ size: 0.06, vertexColors: true, transparent: true, opacity: 0.95, blending: T.AdditiveBlending, depthWrite: false }));
    group.add(pts);

    const lpos = [];
    for (let i = 0; i < total; i++) {
      for (let j = i + 1; j < total; j++) {
        const dx=base[i][0]-base[j][0], dy=base[i][1]-base[j][1], dz=base[i][2]-base[j][2];
        const d = Math.sqrt(dx*dx+dy*dy+dz*dz);
        if (d < 0.9 && lpos.length < 900) lpos.push(...base[i], ...base[j]);
      }
    }
    const lgeo = new T.BufferGeometry();
    lgeo.setAttribute('position', new T.Float32BufferAttribute(lpos, 3));
    const lines = new T.LineSegments(lgeo, new T.LineBasicMaterial({ color: 0xff9a72, transparent: true, opacity: 0.14, blending: T.AdditiveBlending }));
    group.add(lines);

    const ring1 = new T.Mesh(new T.TorusGeometry(2.5, 0.01, 16, 140), new T.MeshBasicMaterial({ color: 0xff8866, transparent: true, opacity: 0.45, blending: T.AdditiveBlending }));
    ring1.rotation.x = Math.PI / 2;
    group.add(ring1);
    const ring2 = new T.Mesh(new T.TorusGeometry(2.85, 0.007, 16, 140), new T.MeshBasicMaterial({ color: 0x7fdfff, transparent: true, opacity: 0.2, blending: T.AdditiveBlending }));
    ring2.rotation.x = Math.PI / 2.2;
    ring2.rotation.y = 0.5;
    group.add(ring2);

    threat = { renderer, scene, camera, group, pts, lines, ring1, ring2, container, base };
    if (!raf) raf = requestAnimationFrame(tick);
    handleResize();
  } catch (e) {
    console.warn('[viz] threat mount failed', e);
    mountFallback(container, 'threat');
  }
}

function mountFallback(container, kind) {
  container.innerHTML = `<div class="viz-fallback ${kind}">
    <div class="viz-fallback-orb"></div>
    <div class="viz-fallback-ring r1"></div>
    <div class="viz-fallback-ring r2"></div>
    <div class="viz-fallback-ring r3"></div>
  </div>`;
}

export async function destroyHero() { if (hero) { disposeScene(hero); hero = null; } maybeStop(); }
export async function destroyThreat() { if (threat) { disposeScene(threat); threat = null; } maybeStop(); }
function maybeStop() { if (!hero && !threat && raf) { cancelAnimationFrame(raf); raf = 0; } }

function tick(ts) {
  raf = requestAnimationFrame(tick);
  const dt = Math.min(0.05, (ts - last) / 1000 || 0.016);
  last = ts;
  pointer.x += (pointer.tx - pointer.x) * 0.03;
  pointer.y += (pointer.ty - pointer.y) * 0.03;

  if (hero) {
    hero.pulse += dt;
    const s = 1 + Math.sin(hero.pulse * 1.8) * 0.015;
    hero.group.scale.setScalar(s);
    hero.group.rotation.y += dt * 0.18;
    hero.group.rotation.x = Math.sin(hero.pulse * 0.35) * 0.08 + pointer.y * 0.25;
    hero.group.rotation.z = Math.cos(hero.pulse * 0.2) * 0.03;
    hero.group.rotation.y += pointer.x * 0.002;
    hero.shell.rotation.y -= dt * 0.12;
    hero.shell.rotation.x += dt * 0.06;
    hero.ringA.rotation.z += dt * 0.22;
    hero.ringB.rotation.z -= dt * 0.14;
    hero.ringB.rotation.x += dt * 0.04;
    hero.ringC.rotation.z += dt * 0.18;
    // particles
    const pos = hero.particles.geometry.attributes.position.array;
    for (let i = 0; i < hero.pMeta.length; i++) {
      const m = hero.pMeta[i];
      m.a += dt * m.speed;
      pos[i*3] = Math.cos(m.a) * m.r;
      pos[i*3+2] = Math.sin(m.a) * m.r;
      pos[i*3+1] = m.y + Math.sin(hero.pulse * 1.2 + m.wobble) * 0.12;
    }
    hero.particles.geometry.attributes.position.needsUpdate = true;
    hero.renderer.render(hero.scene, hero.camera);
  }

  if (threat) {
    threat.group.rotation.y += dt * 0.16;
    threat.group.rotation.x = Math.sin(ts * 0.00035) * 0.18 + pointer.y * 0.12;
    threat.ring1.rotation.z += dt * 0.28;
    threat.ring2.rotation.z -= dt * 0.18;
    const s = 1 + Math.sin(ts * 0.0016) * 0.02;
    threat.group.scale.setScalar(s);
    threat.renderer.render(threat.scene, threat.camera);
  }
}

export function setPointer(x, y) { pointer.tx = x; pointer.ty = y; }

export function handleResize() {
  for (const obj of [hero, threat]) {
    if (!obj) continue;
    const { container, renderer, camera } = obj;
    const w = container.clientWidth || 300;
    const h = container.clientHeight || 300;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => handleResize());
  window.addEventListener('pointermove', (e) => {
    const x = (e.clientX / window.innerWidth) * 2 - 1;
    const y = (e.clientY / window.innerHeight) * 2 - 1;
    setPointer(x, y);
  }, { passive: true });
}
