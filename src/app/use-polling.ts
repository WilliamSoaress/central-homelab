import { useEffect, useState } from "react";

const POLL_MS = 10_000;

/** Busca a URL a cada 10 segundos. stale indica que a última busca falhou. */
export function usePolling<T>(url: string): { latest?: T; stale: boolean } {
  const [latest, setLatest] = useState<T>();
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: AbortSignal.timeout(POLL_MS),
        });
        if (!response.ok) throw new Error("dados indisponíveis");
        const data = (await response.json()) as T;
        if (!active) return;
        setLatest(data);
        setStale(false);
      } catch {
        if (active) setStale(true);
      }
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [url]);

  return { latest, stale };
}
