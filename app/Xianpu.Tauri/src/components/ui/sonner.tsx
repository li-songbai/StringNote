import "sonner/dist/styles.css";
import { Toaster as Sonner, type ToasterProps } from "sonner";

function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-right"
      offset={44}
      visibleToasts={2}
      closeButton
      toastOptions={{
        classNames: {
          toast:
            "group toast max-w-[min(360px,calc(100vw-32px))] break-words rounded-xl border border-border bg-card text-card-foreground shadow-lg text-xs",
          description: "text-muted-foreground",
          actionButton: "bg-primary text-primary-foreground rounded-md text-xs font-medium",
          cancelButton: "bg-secondary text-secondary-foreground rounded-md text-xs",
          error: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200",
        },
      }}
      {...props}
    />
  );
}

export { Toaster };
