import { useCallback, useEffect, useRef, useState } from "react";
import type { MapDevice, MapSound } from "../../components/RoomMap";
import type { StageMode } from "../../layout/header/ModeTabs";

/** Demo room, in metres (a 7 × 4 m living room). */
const W = 7;
const H = 4;
const CX = W / 2;
const CY = H / 2;
const RX = 2.4;
const RY = 1.1;
const ORBIT_RATE = 0.9; // rad/s
const RESUME_MS = 2000;
const MAX_SPEED = 7; // m/s

const base = { role: "speaker", calibrated: true } as const;
const INITIAL: MapDevice[] = [
  { ...base, nodeId: "host", label: "MacBook", role: "host", x: CX, y: CY, kind: "laptop" },
  { ...base, nodeId: "a", label: "Ava's iPhone", x: 0.5, y: 3.4, kind: "phone" },
  { ...base, nodeId: "b", label: "Den iPad", x: 6.4, y: 3.5, kind: "tablet" },
  { ...base, nodeId: "c", label: "Kitchen", x: 0.7, y: 0.5, kind: "speaker" },
  { ...base, nodeId: "d", label: "Sam's Pixel", x: 6.3, y: 0.6, kind: "phone" },
];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const inRoom = (x: number, y: number) => ({
  x: clamp(x, 0.2, W - 0.2),
  y: clamp(y, 0.2, H - 0.2),
});

/**
 * Self-contained simulation behind the landing-page room map: speakers can be
 * dragged, and the sound orbits (Surround), flies off when flicked (Throw), or
 * stays where it is placed (Static). Dragging the sound in Surround hands it
 * off, and the orbit resumes after two seconds, like the host workspace.
 */
export function useDemoSwarm(mode: StageMode) {
  const [devices, setDevices] = useState<MapDevice[]>(INITIAL);
  const [sound, setSound] = useState<MapSound>({ id: "primary", x: CX + RX, y: CY });
  const phase = useRef(0);
  const vel = useRef({ x: 0, y: 0 });
  const resumeAt = useRef(0);
  const modeRef = useRef(mode);

  useEffect(() => {
    modeRef.current = mode;
    vel.current = { x: 0, y: 0 };
    if (mode === "surround") resumeAt.current = 0;
  }, [mode]);

  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const m = modeRef.current;
      if (m === "surround" && now >= resumeAt.current && !reduce) {
        phase.current += ORBIT_RATE * dt;
        setSound((s) => ({
          ...s,
          x: CX + RX * Math.cos(phase.current),
          y: CY + RY * Math.sin(phase.current),
        }));
      } else if (m === "throw") {
        const v = vel.current;
        if (Math.hypot(v.x, v.y) > 0.02) {
          setSound((s) => {
            let nx = s.x + v.x * dt;
            let ny = s.y + v.y * dt;
            if (nx < 0.2 || nx > W - 0.2) v.x *= -0.7;
            if (ny < 0.2 || ny > H - 0.2) v.y *= -0.7;
            ({ x: nx, y: ny } = inRoom(nx, ny));
            return { ...s, x: nx, y: ny };
          });
          const decay = Math.pow(0.25, dt);
          v.x *= decay;
          v.y *= decay;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const dragDevice = useCallback((id: string, x: number, y: number) => {
    const p = inRoom(x, y);
    setDevices((ds) => ds.map((d) => (d.nodeId === id ? { ...d, ...p } : d)));
  }, []);

  const swipe = useCallback(
    (origin: { x: number; y: number }, velocity: { x: number; y: number }) => {
      const m = modeRef.current;
      const o = inRoom(origin.x, origin.y);
      if (m === "throw") {
        const speed = Math.hypot(velocity.x, velocity.y);
        const k = speed > MAX_SPEED ? MAX_SPEED / speed : 1;
        vel.current = { x: velocity.x * k, y: velocity.y * k };
        setSound((s) => ({ ...s, ...o }));
        return;
      }
      setSound((s) => ({ ...s, ...o }));
      if (m === "surround") {
        resumeAt.current = performance.now() + RESUME_MS;
        phase.current = Math.atan2((o.y - CY) / RY, (o.x - CX) / RX);
      }
    },
    [],
  );

  return { devices, sounds: [sound], dragDevice, swipe };
}
