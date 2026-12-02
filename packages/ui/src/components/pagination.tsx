import { cn } from "cn";
import { Ellipsis } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "#components/button";

function Pagination({ className, ...props }: ComponentProps<"nav">) {
  return (
    <nav
      aria-label="Pagination"
      data-slot="pagination"
      className={cn("flex justify-center", className)}
      {...props}
    />
  );
}

function PaginationContent({ className, ...props }: ComponentProps<"ul">) {
  return (
    <ul
      data-slot="pagination-content"
      className={cn("flex items-center gap-1", className)}
      {...props}
    />
  );
}

function PaginationItem(props: ComponentProps<"li">) {
  return <li data-slot="pagination-item" {...props} />;
}

function PaginationButton({
  isActive,
  ...props
}: ComponentProps<typeof Button> & { readonly isActive?: boolean }) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant={isActive ? "outline" : "ghost"}
      aria-current={isActive ? "page" : undefined}
      data-slot="pagination-button"
      {...props}
    />
  );
}

function PaginationEllipsis() {
  return (
    <span
      aria-hidden="true"
      data-slot="pagination-ellipsis"
      className="flex size-5 items-center justify-center"
    >
      <Ellipsis className="size-3.5" />
    </span>
  );
}

export { Pagination, PaginationContent, PaginationItem, PaginationButton, PaginationEllipsis };
