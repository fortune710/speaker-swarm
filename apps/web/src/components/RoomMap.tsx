import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface MapDevice {
  nodeId: string;
  label: string;
  role: string;
  x: number;
  y: number;
  uncertaintyM?: number;
  calibrated?: boolean;
  health?: string;
  skewWarning?: boolean;
}

export interface MapSound {
  id: string;
  x: number;
  y: number;
}

export interface RoomMapProps {
  devices: MapDevice[];
  sounds?: MapSound[];
  width?: number;
  height?: number;
  interactive?: boolean;
  onDragDevice?: (nodeId: string, x: number, y: number) => void;
  onSwipe?: (origin: { x: number; y: number }, velocity: { x: number; y: number }) => void;
  selectedSoundId?: string;
}

export interface MapTransform {
  metersToPx: number;
  originX: number;
  originY: number;
  width: number;
  height: number;
  pad: number;
}

/** World (meters) → screen (px) using shared map transform. */
export function worldToScreen(
  x: number,
  y: number,
  t: MapTransform,
): { x: number; y: number } {
  return {
    x: t.originX + x * t.metersToPx,
    y: t.originY - y * t.metersToPx,
  };
}

/** Screen (px) → world (meters). */
export function screenToWorld(
  sx: number,
  sy: number,
  t: MapTransform,
): { x: number; y: number } {
  return {
    x: (sx - t.originX) / t.metersToPx,
    y: (t.originY - sy) / t.metersToPx,
  };
}

function computeTransform(
  devices: MapDevice[],
  width: number,
  height: number,
): MapTransform {
  const pad = 28;
  let minX = 0;
  let maxX = 4;
  let minY = 0;
  let maxY = 4;
  if (devices.length) {
    minX = Math.min(...devices.map((d) => d.x));
    maxX = Math.max(...devices.map((d) => d.x));
    minY = Math.min(...devices.map((d) => d.y));
    maxY = Math.max(...devices.map((d) => d.y));
    if (minX === maxX) {
      minX -= 1;
      maxX += 1;
    }
    if (minY === maxY) {
      minY -= 1;
      maxY += 1;
    }
  }
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  const metersToPx = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const originX = pad + (-minX) * metersToPx + ((width - pad * 2) - spanX * metersToPx) / 2;
  const originY = height - pad - (-minY) * metersToPx - ((height - pad * 2) - spanY * metersToPx) / 2;
  return { metersToPx, originX, originY, width, height, pad };
}

/**
 * Shared 2D room map — responsive from 360px phone to 1080p desktop.
 * Exposes world↔screen transforms for throw gestures (DEF-203 / DEF-210).
 */
export function RoomMap({
  devices,
  sounds = [],
  width: widthProp,
  height = 280,
  interactive = false,
  onDragDevice,
  onSwipe,
}: RoomMapProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(widthProp ?? 360);
  const [dragId, setDragId] = useState<string | null>(null);
  const swipeRef = useRef<{
    x0: number;
    y0: number;
    t0: number;
    wx: number;
    wy: number;
  } | null>(null);
  const animRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const [, bump] = useState(0);

  useEffect(() => {
    if (widthProp) {
      setWidth(widthProp);
      return;
    }
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(Math.max(320, Math.floor(w)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [widthProp]);

  const transform = useMemo(
    () => computeTransform(devices, width, height),
    [devices, width, height],
  );

  // Smooth animation toward new layout positions
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      let moving = false;
      for (const d of devices) {
        const cur = animRef.current.get(d.nodeId) ?? { x: d.x, y: d.y };
        const nx = cur.x + (d.x - cur.x) * 0.18;
        const ny = cur.y + (d.y - cur.y) * 0.18;
        if (Math.hypot(nx - d.x, ny - d.y) > 0.01) moving = true;
        animRef.current.set(d.nodeId, { x: nx, y: ny });
      }
      bump((n) => n + 1);
      if (moving) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [devices]);

  const hitTest = useCallback(
    (sx: number, sy: number): string | null => {
      let best: { id: string; d: number } | null = null;
      for (const d of devices) {
        const p = animRef.current.get(d.nodeId) ?? d;
        const s = worldToScreen(p.x, p.y, transform);
        const dist = Math.hypot(s.x - sx, s.y - sy);
        if (dist < 28 && (!best || dist < best.d)) best = { id: d.nodeId, d: dist };
      }
      return best?.id ?? null;
    },
    [devices, transform],
  );

  function pointerPos(e: React.PointerEvent): { x: number; y: number } {
    const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  return (
    <div ref={wrapRef} className="room-map" style={{ width: "100%", maxWidth: 720 }}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{ touchAction: "none", width: "100%", height: "auto", display: "block" }}
        onPointerDown={(e) => {
          const p = pointerPos(e);
          const id = hitTest(p.x, p.y);
          if (interactive && id && onDragDevice) {
            setDragId(id);
            (e.target as Element).setPointerCapture?.(e.pointerId);
            return;
          }
          if (onSwipe) {
            const w = screenToWorld(p.x, p.y, transform);
            swipeRef.current = { x0: p.x, y0: p.y, t0: performance.now(), wx: w.x, wy: w.y };
            (e.target as Element).setPointerCapture?.(e.pointerId);
          }
        }}
        onPointerMove={(e) => {
          const p = pointerPos(e);
          if (dragId && onDragDevice) {
            const w = screenToWorld(p.x, p.y, transform);
            onDragDevice(dragId, w.x, w.y);
            return;
          }
        }}
        onPointerUp={(e) => {
          const p = pointerPos(e);
          if (dragId) {
            setDragId(null);
            return;
          }
          const s = swipeRef.current;
          swipeRef.current = null;
          if (s && onSwipe) {
            const dt = Math.max(16, performance.now() - s.t0);
            const w1 = screenToWorld(p.x, p.y, transform);
            const metersPerPixel = 1 / transform.metersToPx;
            onSwipe(
              { x: s.wx, y: s.wy },
              {
                x: ((p.x - s.x0) * metersPerPixel) / (dt / 1000) * 1.8,
                y: ((s.y0 - p.y) * metersPerPixel) / (dt / 1000) * 1.8,
              },
            );
            void w1;
          }
        }}
      >
        <rect width={width} height={height} rx={12} fill="rgba(20,40,32,0.65)" />
        <GridLines transform={transform} />
        {devices.map((d) => {
          const p = animRef.current.get(d.nodeId) ?? d;
          const s = worldToScreen(p.x, p.y, transform);
          const uncertain = !d.calibrated;
          const r = 14;
          return (
            <g key={d.nodeId} transform={`translate(${s.x},${s.y})`}>
              {(d.uncertaintyM ?? 0) > 0 && (
                <circle
                  r={Math.min(60, (d.uncertaintyM ?? 0.5) * transform.metersToPx)}
                  fill="rgba(61,214,140,0.08)"
                  stroke="rgba(61,214,140,0.25)"
                />
              )}
              <circle
                r={r}
                fill={uncertain ? "rgba(155,181,168,0.35)" : "rgba(61,214,140,0.9)"}
                stroke={d.skewWarning ? "var(--warn)" : "rgba(232,242,236,0.5)"}
                strokeWidth={d.skewWarning ? 3 : 1}
              />
              <text
                y={4}
                textAnchor="middle"
                fontSize={10}
                fill="#062214"
                fontWeight={700}
              >
                {d.role[0]!.toUpperCase()}
              </text>
              <text
                y={r + 14}
                textAnchor="middle"
                fontSize={11}
                fill="var(--ink)"
              >
                {d.label.slice(0, 12)}
              </text>
            </g>
          );
        })}
        {sounds.map((snd) => {
          const s = worldToScreen(snd.x, snd.y, transform);
          return (
            <circle
              key={snd.id}
              cx={s.x}
              cy={s.y}
              r={8}
              fill="rgba(240,195,90,0.9)"
              className="sound-dot"
            />
          );
        })}
      </svg>
    </div>
  );
}

function GridLines({ transform }: { transform: MapTransform }) {
  const lines = [];
  const step = Math.max(0.5, Math.round(40 / transform.metersToPx) || 1);
  for (let x = -10; x <= 20; x += step) {
    const a = worldToScreen(x, -10, transform);
    const b = worldToScreen(x, 20, transform);
    lines.push(
      <line
        key={`vx${x}`}
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
        stroke="rgba(155,181,168,0.12)"
      />,
    );
  }
  for (let y = -10; y <= 20; y += step) {
    const a = worldToScreen(-10, y, transform);
    const b = worldToScreen(20, y, transform);
    lines.push(
      <line
        key={`hy${y}`}
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
        stroke="rgba(155,181,168,0.12)"
      />,
    );
  }
  return <g>{lines}</g>;
}
