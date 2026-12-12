import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Host workspace: sidebar, main stage, inspector, and a transport bar spanning
 * the bottom (mockup grid `288px 1fr 340px`, 8px gaps).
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
    <div className={cn("flex min-h-dvh flex-col bg-black text-ink", className)}>
      {banners}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 p-2 pb-[11rem] sm:pb-[6.5rem] lg:grid-cols-[250px_minmax(0,1fr)_300px] xl:grid-cols-[288px_minmax(0,1fr)_340px]">
        <aside className="order-2 flex min-h-0 flex-col gap-2 lg:order-1 lg:max-h-[calc(100dvh-6.5rem)] lg:overflow-y-auto scrollbar-thin">
          {sidebar}
        </aside>
        <main className="order-1 flex min-h-0 flex-col gap-4 rounded-lg bg-[linear-gradient(180deg,#1b2a20_0%,var(--color-surface)_210px)] p-4 lg:order-2 lg:max-h-[calc(100dvh-6.5rem)] lg:overflow-y-auto sm:p-6 scrollbar-thin">
          {main}
        </main>
        <aside className="order-3 flex min-h-0 flex-col gap-2 lg:max-h-[calc(100dvh-6.5rem)] lg:overflow-y-auto scrollbar-thin">
          {inspector}
        </aside>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-30 bg-black">{transport}</div>
    </div>
  );
}
