/**
 * The intro's last frame as a drawing: the account (core), its limit (ring), the agent (dot).
 * Shown when the device asks for reduced motion, while the 3D code loads, and on later visits.
 */
export function IntroStill() {
  return (
    <svg viewBox="-3.4 -3.4 6.8 6.8" role="img" aria-label="An agent held inside a limit" preserveAspectRatio="xMidYMid meet">
      <polygon
        points="0,-1 0.87,-0.5 0.87,0.5 0,1 -0.87,0.5 -0.87,-0.5"
        fill="#141417"
        stroke="#2a2a30"
        strokeWidth="0.03"
        strokeLinejoin="round"
      />
      <polyline points="-0.87,-0.5 0,0 0.87,-0.5" fill="none" stroke="#2a2a30" strokeWidth="0.03" />
      <line x1="0" y1="0" x2="0" y2="1" stroke="#2a2a30" strokeWidth="0.03" />
      <ellipse cx="0" cy="0" rx="2.2" ry="0.86" fill="none" stroke="#c8ff3e" strokeWidth="0.035" />
      <circle cx="1.42" cy="0.36" r="0.1" fill="#c8ff3e" />
    </svg>
  );
}
