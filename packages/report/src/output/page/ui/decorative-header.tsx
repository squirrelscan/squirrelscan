import type { ReactNode } from "react";

// Classic JSX in the CLI build needs React in scope.
import React from "react";

import { cn } from "./utils";

export interface DecorativeHeaderProps {
  children: ReactNode;
  className?: string;
  /** No minimum height: the band is as tall as its content. */
  compact?: boolean;
}

/** The band behind the report's header: plain, no pixel grid and no drifting icons. */
export function DecorativeHeader({
  children,
  className,
  compact = false,
}: DecorativeHeaderProps) {
  return (
    <section
      className={cn(
        "border-b-2 border-primary/50 relative overflow-hidden",
        !compact && "min-h-[180px] md:min-h-[220px]",
        className
      )}
    >
      <div className="relative z-10">{children}</div>
    </section>
  );
}
