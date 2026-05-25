"use client";

export default function ShareError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="text-center max-w-md">
        <div className="w-12 h-12 bg-red/20 rounded-full flex items-center justify-center mx-auto mb-4">
          <div className="w-6 h-6 bg-red rounded-sm" />
        </div>
        <h1 className="text-xl font-semibold mb-2">Failed to load share</h1>
        <p className="text-muted text-sm mb-6">
          {error.message || "Something went wrong loading this shared view."}
        </p>
        <button
          onClick={reset}
          className="bg-red hover:bg-red/90 text-white px-5 py-2.5 rounded-lg text-sm font-medium transition-colors"
        >
          Try again
        </button>
      </div>
    </div>
  );
}
