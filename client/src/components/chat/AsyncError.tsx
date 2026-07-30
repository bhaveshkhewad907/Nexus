import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getErrorMessage } from "@/lib/errors";

export default function AsyncError({
  title,
  error,
  fallbackMessage,
  onRetry,
  isRetrying = false,
  compact = false,
}: {
  title: string;
  error: unknown;
  fallbackMessage?: string;
  onRetry: () => void;
  isRetrying?: boolean;
  compact?: boolean;
}) {
  return (
    <div
      role="alert"
      aria-live="assertive"
      className={`flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 text-red-950 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-100 ${
        compact ? "p-3" : "p-4"
      }`}
    >
      <AlertCircle
        aria-hidden
        className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
      />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-red-700 dark:text-red-300">
          {getErrorMessage(error, fallbackMessage)}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onRetry}
        disabled={isRetrying}
        aria-label={`Retry: ${title}`}
        className="h-8 shrink-0 border-red-300 bg-white px-2.5 text-xs text-red-800 hover:bg-red-100 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200 dark:hover:bg-red-900/50"
      >
        {isRetrying ? (
          <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <RefreshCw aria-hidden className="h-3.5 w-3.5" />
        )}
        <span className={compact ? "sr-only" : ""}>Retry</span>
      </Button>
    </div>
  );
}
