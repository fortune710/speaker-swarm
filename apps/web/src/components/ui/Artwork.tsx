import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type ArtworkVariant =
  | "bee"
  | "thunder"
  | "ping"
  | "board"
  | "city"
  | "dorm"
  | "hall";

const GRADIENTS: Record<ArtworkVariant, string> = {
  bee: "linear-gradient(135deg,#ffd23f,#f08a24 55%,#7a2e0e)",
  thunder: "linear-gradient(135deg,#8fb8ff,#3b4cca 55%,#160f3d)",
  ping: "linear-gradient(135deg,#ff9ec7,#e8457b 50%,#5b1236)",
  board: "linear-gradient(135deg,#a8ffcf,#14a37f 55%,#08372d)",
  city: "linear-gradient(135deg,#ff6a88,#7b2ff7 60%,#1a0b3a)",
  dorm: "linear-gradient(135deg,#ffe29f,#ffa99f 45%,#5f2c82)",
  hall: "linear-gradient(135deg,#9be15d,#00a3a3 55%,#0b2e3a)",
};

/** Gradient cover tile with a soft highlight, standing in for album art. */
export function Artwork({
  variant,
  size = 44,
  square = false,
  className,
  children,
  src,
}: {
  variant: ArtworkVariant;
  /** A real cover image (e.g. from the OS now-playing). Falls back to the gradient if it fails to load. */
  src?: string;
  size?: number;
  /** Drop the rounded corners (used inside demo tiles). */
  square?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const style: CSSProperties = {
    width: size,
    height: size,
    backgroundImage: GRADIENTS[variant],
  };
  return (
    <div
      aria-hidden
      style={style}
      className={cn(
        "relative flex-none overflow-hidden shadow-card",
        square ? "rounded-none" : "rounded-md",
        className,
      )}
    >
      {src && (
        <img
          key={src}
          src={src}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover"
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
        />
      )}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_70%_25%,rgba(255,255,255,0.35),transparent_45%)]" />
      {children}
    </div>
  );
}
