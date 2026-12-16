import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DeviceTypeIcon, type DeviceKind } from "./icons";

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
  /** Glyph shown in the device dot; defaults from role. */
  kind?: DeviceKind;
  /** Bluetooth bridge: tinted blue. */
  bluetooth?: boolean;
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
  /** Show the caption under the map (join page). Host view renders its own. */
  showHint?: boolean;
  /** Inner padding in px around the devices (room for labels). Default 28. */
  pad?: number;
  /** Speakers holding the hand-off spotlight; they pulse until it eases back. */
  spotlightNodeIds?: readonly string[];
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
  pad = 28,
): MapTransform {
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
  showHint = true,
  pad = 28,
  spotlightNodeIds,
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
    () => computeTransform(devices, width, height, pad),
    [devices, width, height, pad],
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

  const scalePx = transform.metersToPx;
  const modeHint = onSwipe
    ? "Swipe to throw · drag speakers to place"
    : interactive
      ? "Drag speakers to place · calibrate for auto-layout"
      : "Live room map";

  return (
    <div
      ref={wrapRef}
      className="room-map w-full"
      style={showHint ? { maxWidth: 960 } : undefined}
    >
      <div className="overflow-hidden rounded-lg bg-[radial-gradient(120%_90%_at_50%_40%,#1c1c1c_0%,#141414_55%,#101010_100%)] shadow-[inset_0_0_0_1px_rgba(124,124,124,0.18)]">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full"
          style={{ touchAction: "none" }}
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
          <rect
            x={width * 0.04}
            y={height * 0.06}
            width={width * 0.92}
            height={height * 0.88}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeDasharray="4 6"
          />
          <GridLines transform={transform} />
          {devices.length > 1 &&
            devices.map((a, i) =>
              devices.slice(i + 1).map((b) => {
                const pa = animRef.current.get(a.nodeId) ?? a;
                const pb = animRef.current.get(b.nodeId) ?? b;
                const sa = worldToScreen(pa.x, pa.y, transform);
                const sb = worldToScreen(pb.x, pb.y, transform);
                return (
                  <line
                    key={`${a.nodeId}-${b.nodeId}`}
                    x1={sa.x}
                    y1={sa.y}
                    x2={sb.x}
                    y2={sb.y}
                    stroke="rgba(179,179,179,0.12)"
                    strokeWidth={1}
                  />
                );
              }),
            )}
          {devices.map((d) => {
            const p = animRef.current.get(d.nodeId) ?? d;
            const s = worldToScreen(p.x, p.y, transform);
            const uncertain = !d.calibrated;
            const r = 22;
            const isHostNode = d.role === "host";
            const kind: DeviceKind = d.kind ?? (isHostNode ? "laptop" : "phone");
            const ring = d.skewWarning
              ? "#ffa42b"
              : d.calibrated
                ? "rgba(30,215,96,0.55)"
                : "#4d4d4d";
            return (
              <g key={d.nodeId} data-node-id={d.nodeId} transform={`translate(${s.x},${s.y})`}>
                {(d.uncertaintyM ?? 0) > 0 && (
                  <circle
                    r={Math.min(60, (d.uncertaintyM ?? 0.5) * transform.metersToPx)}
                    fill="rgba(30,215,96,0.08)"
                    stroke="rgba(30,215,96,0.28)"
                  />
                )}
                {spotlightNodeIds?.includes(d.nodeId) && (
                  <circle
                    data-spotlight="true"
                    r={r + 10}
                    fill="rgba(30,215,96,0.12)"
                    stroke="#1ed760"
                    strokeWidth={2}
                    className="animate-pulse"
                  />
                )}
                {uncertain && (
                  <circle
                    r={r + 7}
                    fill="none"
                    stroke="rgba(30,215,96,0.35)"
                    strokeDasharray="3 3"
                  />
                )}
                <circle
                  r={r}
                  fill={isHostNode ? "#ffffff" : "#1f1f1f"}
                  stroke={ring}
                  strokeWidth={d.skewWarning ? 2 : 1}
                  style={{ filter: "drop-shadow(0 8px 12px rgba(0,0,0,0.5))" }}
                />
                <g
                  color={isHostNode ? "#000000" : d.bluetooth ? "#539df5" : "#ffffff"}
                >
                  <DeviceTypeIcon kind={kind} x={-10} y={-10} size={20} />
                </g>
                <text
                  y={r + 16}
                  textAnchor="middle"
                  fontSize={12}
                  fontWeight={700}
                  fill="#ffffff"
                >
                  {d.label.slice(0, 14)}
                </text>
                <text
                  y={r + 29}
                  textAnchor="middle"
                  fontSize={10.5}
                  fill="#b3b3b3"
                >
                  {d.bluetooth ? "BT bridge" : d.role}
                </text>
              </g>
            );
          })}
          {sounds.map((snd) => {
            const s = worldToScreen(snd.x, snd.y, transform);
            return (
              <g key={snd.id}>
                <circle
                  cx={s.x}
                  cy={s.y}
                  r={26}
                  fill="rgba(30,215,96,0.16)"
                  className="sound-dot"
                />
                <circle
                  cx={s.x}
                  cy={s.y}
                  r={14}
                  fill="#1ed760"
                  className="sound-dot"
                  style={{ filter: "drop-shadow(0 0 14px rgba(30,215,96,0.6))" }}
                />
              </g>
            );
          })}
          {(() => {
            const maxBarPx = 56;
            const candidates = [1, 0.5, 0.25, 2];
            const meters =
              candidates.find((m) => m * scalePx <= maxBarPx && m * scalePx >= 24) ??
              Math.max(0.1, maxBarPx / Math.max(1, scalePx));
            const barPx = Math.min(maxBarPx, Math.max(24, meters * scalePx));
            const label =
              meters >= 1 ? `${meters} m` : `${Math.round(meters * 100)} cm`;
            return (
              <g transform={`translate(${Math.max(16, width - 88)}, ${height - 28})`}>
                <line x1={0} y1={0} x2={barPx} y2={0} stroke="#6a6a6a" strokeWidth={2} />
                <text y={14} fontSize={10} fill="#6a6a6a" fontFamily="JetBrains Mono, monospace">
                  {label}
                </text>
              </g>
            );
          })()}
        </svg>
        {showHint && (
          <p className="m-0 border-t border-border/40 px-3 py-2 text-center text-xs text-muted">
            {modeHint}
          </p>
        )}
      </div>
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
        stroke="rgba(106,106,106,0.18)"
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
        stroke="rgba(106,106,106,0.18)"
      />,
    );
  }
  return <g>{lines}</g>;
}
