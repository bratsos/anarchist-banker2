import { Dialog as Base } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "~/lib/utils";

export const Dialog = Base.Root;

export function DialogContent({
  className,
  children,
  sheet = false,
  ...props
}: Base.Popup.Props & { sheet?: boolean }) {
  return (
    <Base.Portal>
      <Base.Backdrop className="fixed inset-0 z-50 bg-black/50" />
      <Base.Popup
        data-slot="dialog-content"
        className={cn(
          "fixed z-50 grid grid-cols-[minmax(0,1fr)] bg-background",
          sheet
            ? "detail-sheet"
            : "top-1/2 left-1/2 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 rounded-lg border p-6 shadow-lg",
          className,
        )}
        {...props}
      >
        {children}
        <Base.Close className="absolute top-2 right-2 grid size-11 place-items-center rounded-lg text-muted-foreground hover:bg-muted">
          <XIcon className="size-4" aria-hidden />
          <span className="sr-only">Close</span>
        </Base.Close>
      </Base.Popup>
    </Base.Portal>
  );
}
export function DialogHeader(props: ComponentProps<"div">) {
  return <div data-slot="dialog-header" {...props} />;
}
export function DialogTitle({ className, ...props }: Base.Title.Props) {
  return <Base.Title className={cn("text-lg font-semibold", className)} {...props} />;
}
