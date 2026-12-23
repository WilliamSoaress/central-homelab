import { useEffect, useState } from "react";
import { replaces, type Reading } from "@/lib/reading";

const POLL_MS = 10_000;

type Ordered = { reading: Reading } | null;

function newest<T extends Ordered>(current: T, next: T): T {
  if (!current || !next) return next ?? current;
  return replaces(next.reading, current.reading) ? next : current;
}

/**
 * Busca a URL a cada 10 segundos e devolve a leitura mais nova, entre as
 * buscas e o que veio com a página, que é nulo se a leitura dela falhou.
 * received muda quando a página é atualizada, por exemplo após um cadastro.
 * stale indica que a última busca falhou. expired indica que a sessão terminou
 * e só volta a ser falso quando uma busca traz os dados: outra falha não prova
 * que há uma sessão.
 */
export function usePolling<T extends Ordered>(
  url: string,
  received: T,
): { latest: T; stale: boolean; expired: boolean } {
  const [seen, setSeen] = useState(received);
  const [latest, setLatest] = useState(received);
  if (seen !== received) {
    setSeen(received);
    setLatest(newest(latest, received));
  }
  const [stale, setStale] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: AbortSignal.timeout(POLL_MS),
        });
        if (active && response.status === 401) setExpired(true);
        if (!response.ok) throw new Error("dados indisponíveis");
        const next = (await response.json()) as T;
        if (!active) return;
        setLatest((current) => newest(current, next));
        setStale(false);
        setExpired(false);
      } catch {
        if (active) setStale(true);
      }
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [url]);

  return { latest, stale, expired };
}
