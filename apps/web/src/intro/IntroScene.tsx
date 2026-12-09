import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { type RefObject, useMemo, useRef } from "react";
import * as THREE from "three";

/** Length of the sequence, in seconds. */
const DURATION = 2.6;
const ACCENT = "#c8ff3e";
const RING_RADIUS = 2.2;
const RING_TILT = 1.17;
const PARTICLES = 420;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
/** Progress of one part of the sequence, eased out. */
const phase = (t: number, from: number, to: number) => 1 - (1 - clamp01((t - from) / (to - from))) ** 3;

function Sequence({ clock, onDone }: { clock: RefObject<number>; onDone: () => void }) {
  const core = useRef<THREE.Mesh>(null);
  const ring = useRef<THREE.Mesh>(null);
  const agent = useRef<THREE.Mesh>(null);
  const dust = useRef<THREE.Points>(null);
  const drawnArc = useRef(-1);
  const finished = useRef(false);
  const setFrameloop = useThree((state) => state.setFrameloop);
  const invalidate = useThree((state) => state.invalidate);

  // Dust starts far out and falls toward the ring. Positions are fixed up front, so no per-frame allocation.
  const { start, target, positions } = useMemo(() => {
    const start = new Float32Array(PARTICLES * 3);
    const target = new Float32Array(PARTICLES * 3);
    for (let i = 0; i < PARTICLES; i++) {
      const direction = new THREE.Vector3().randomDirection().multiplyScalar(5 + Math.random() * 4);
      start.set([direction.x, direction.y, direction.z], i * 3);
      const angle = Math.random() * Math.PI * 2;
      const radius = RING_RADIUS * (0.2 + Math.random() * 0.8);
      const onRing = new THREE.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0).applyEuler(
        new THREE.Euler(RING_TILT, 0, 0),
      );
      target.set([onRing.x, onRing.y, onRing.z], i * 3);
    }
    return { start, target, positions: start.slice() };
  }, []);

  useFrame((state, delta) => {
    clock.current = Math.min(DURATION, clock.current + delta);
    const t = clock.current / DURATION;

    // The account: a solid core that settles into place.
    if (core.current) {
      const grow = phase(t, 0, 0.45);
      core.current.scale.setScalar(grow);
      core.current.rotation.set(0.5 + (1 - grow) * 1.2, phase(t, 0, 1) * 1.6, 0);
    }

    // The dust gathers, then fades as the ring takes over.
    if (dust.current) {
      const gather = phase(t, 0, 0.6);
      const attribute = dust.current.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < positions.length; i++) positions[i] = start[i] + (target[i] - start[i]) * gather;
      attribute.needsUpdate = true;
      (dust.current.material as THREE.PointsMaterial).opacity = 0.7 * (1 - phase(t, 0.5, 0.85));
    }

    // The limit: a ring drawn around the account.
    if (ring.current) {
      const arc = Math.round(phase(t, 0.3, 0.8) * 96) / 96;
      if (arc !== drawnArc.current) {
        drawnArc.current = arc;
        ring.current.geometry.dispose();
        ring.current.geometry = new THREE.TorusGeometry(RING_RADIUS, 0.014, 8, 160, Math.max(0.001, arc * Math.PI * 2));
      }
    }

    // The agent: it moves freely, reaches the ring, and stays inside it.
    if (agent.current) {
      const appear = phase(t, 0.5, 0.65);
      const travel = phase(t, 0.5, 1);
      const angle = -2.2 + travel * 2.6;
      const reach = 0.62 + 0.38 * Math.abs(Math.sin(travel * Math.PI * 2.5)) * (1 - travel) + 0.05 * travel;
      const radius = Math.min(RING_RADIUS - 0.16, RING_RADIUS * reach);
      agent.current.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius, 0);
      agent.current.scale.setScalar(appear);
    }

    // Stand far enough back that the ring fits the width, then move in a little.
    const camera = state.camera as THREE.PerspectiveCamera;
    const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
    const fit = (RING_RADIUS + 0.5) / (Math.tan(halfFov) * Math.min(1.5, state.viewport.aspect));
    camera.position.z = Math.max(6.5, fit) * (1.2 - 0.2 * phase(t, 0, 1));

    if (t >= 1 && !finished.current) {
      finished.current = true;
      // Stop the render loop on the last frame. It redraws only if the canvas resizes.
      setFrameloop("demand");
      invalidate();
      onDone();
    }
  });

  return (
    <>
      <ambientLight intensity={0.5} />
      <directionalLight position={[3, 4, 5]} intensity={1.6} />
      <directionalLight position={[-4, -2, -3]} intensity={2.2} color={ACCENT} />

      <mesh ref={core} scale={0}>
        <icosahedronGeometry args={[1, 0]} />
        <meshStandardMaterial color="#17171b" roughness={0.55} metalness={0.2} flatShading />
      </mesh>

      <group rotation={[RING_TILT, 0, 0]}>
        <mesh ref={ring}>
          <torusGeometry args={[RING_RADIUS, 0.014, 8, 160, 0.001]} />
          <meshBasicMaterial color={ACCENT} />
        </mesh>
        <mesh ref={agent} scale={0}>
          <sphereGeometry args={[0.1, 20, 20]} />
          <meshBasicMaterial color={ACCENT} />
        </mesh>
      </group>

      <points ref={dust}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        </bufferGeometry>
        <pointsMaterial color="#f4f4f5" size={0.035} sizeAttenuation transparent opacity={0.7} depthWrite={false} />
      </points>
    </>
  );
}

/** The 3D intro. `clock` lets the parent skip to the end by setting it past the duration. */
export default function IntroScene({ clock, onDone }: { clock: RefObject<number>; onDone: () => void }) {
  return (
    <Canvas
      style={{ position: "absolute", inset: 0 }}
      dpr={[1, 2]}
      camera={{ position: [0, 0, 12], fov: 38 }}
      gl={{ antialias: true, alpha: true }}
    >
      <Sequence clock={clock} onDone={onDone} />
    </Canvas>
  );
}

export const INTRO_DURATION = DURATION;
