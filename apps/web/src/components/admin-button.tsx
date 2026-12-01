import { Button } from "@cucabot/ui/components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@cucabot/ui/components/tooltip";
import { cn } from "@cucabot/ui/lib/utils";
import type * as React from "react";

/**
 * A button that stays focusable but inert for non-admin members, with a
 * tooltip explaining why (`aria-disabled` instead of `disabled`, so the
 * tooltip can still open on hover and keyboard focus).
 */
export function AdminButton({
  isAdmin,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { readonly isAdmin: boolean }) {
  if (isAdmin) {
    return <Button className={className} {...props} />;
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          {...props}
          type="button"
          aria-disabled
          className={cn("cursor-not-allowed opacity-50", className)}
          onClick={(event) => event.preventDefault()}
        />
      </TooltipTrigger>
      <TooltipContent>Admins only</TooltipContent>
    </Tooltip>
  );
}
