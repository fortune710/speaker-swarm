import type { ReactNode } from "react";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/motion/card";
import { cn } from "@/lib/utils";

/**
 * Surface card built on beUI Card: panel-grey fill with the soft beUI
 * `border-strong` outline (white at 10%). Title and action sit in the header.
 */
export function PanelCard({
  title,
  action,
  children,
  className,
  contentClassName,
  id,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  id?: string;
}) {
  return (
    <Card
      id={id}
      size="compact"
      className={cn("gap-3 border-border-strong bg-panel text-ink", className)}
    >
      {(title || action) && (
        <CardHeader>
          {title && (
            <CardTitle as="h2" className="m-0 font-bold text-ink">
              {title}
            </CardTitle>
          )}
          {action && <CardAction>{action}</CardAction>}
        </CardHeader>
      )}
      <CardContent className={contentClassName}>{children}</CardContent>
    </Card>
  );
}
