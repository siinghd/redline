"use client";

import Link from "next/link";

export default function ProjectError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="h-screen flex flex-col">
      <header className="flex items-center gap-4 px-4 py-2 border-b border-border bg-surface shrink-0">
        <Link href="/" className="flex items-center gap-2">
          <div className="w-[18px] h-[18px] bg-gradient-to-br from-red to-rose-600 rounded-[4px]" />
          <span className="text-sm font-bold">Redline</span>
        </Link>
      </header>
      <div className="flex-1 flex items-center justify-center px-4">
        <div className="text-center max-w-md">
          <div className="w-12 h-12 bg-red/20 rounded-full flex items-center justify-center mx-auto mb-4">
            <div className="w-6 h-6 bg-red rounded-sm" />
          </div>
          <h1 className="text-xl font-semibold mb-2">Canvas error</h1>
          <p className="text-muted text-sm mb-6">
            {error.message || "Something went wrong loading this project."}
          </p>
          <div className="flex gap-3 justify-center">
            <button
              onClick={reset}
              className="bg-red hover:bg-red/90 text-white px-5 py-2.5 rounded-lg text-sm font-medium transition-colors"
            >
              Try again
            </button>
            <Link
              href="/"
              className="border border-border hover:border-red/30 px-5 py-2.5 rounded-lg text-sm font-medium transition-colors"
            >
              Back to projects
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
