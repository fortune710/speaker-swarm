import { clsx } from "clsx";
import type { ReactNode } from "react";

/**
 * Spotify-inspired host workspace: left sidebar, center stage, right inspector,
 * and a fixed bottom transport bar.
 */
export function WorkspaceShell({
  sidebar,
  main,
  inspector,
  transport,
  banners,
  className,
}: {
  sidebar: ReactNode;
  main: ReactNode;
  inspector: ReactNode;
  transport: ReactNode;
  banners?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        "flex min-h-dvh flex-col bg-canvas text-ink",
        className,
      )}
    >
      {banners}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 p-2 pb-[10.5rem] sm:pb-[6.5rem] lg:grid-cols-[240px_minmax(0,1fr)_300px] xl:grid-cols-[260px_minmax(0,1fr)_320px]">
        <aside className="order-2 flex min-h-0 flex-col gap-2 lg:order-1 lg:max-h-[calc(100dvh-6.5rem)] lg:overflow-y-auto scrollbar-thin">
          {sidebar}
        </aside>
        <main className="order-1 flex min-h-0 flex-col gap-2 lg:order-2 lg:max-h-[calc(100dvh-6.5rem)] lg:overflow-y-auto scrollbar-thin">
          {main}
        </main>
        <aside className="order-3 flex min-h-0 flex-col gap-2 lg:max-h-[calc(100dvh-6.5rem)] lg:overflow-y-auto scrollbar-thin">
          {inspector}
        </aside>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border/40 bg-panel/95 backdrop-blur-md">
        {transport}
      </div>
    </div>
  );
}
