import { useEffect, useState } from "react";
import { replaces, type Reading } from "@/lib/reading";
import { useSession } from "./session-watch";

const POLL_MS = 10_000;

type Ordered = { reading: Reading } | null;

function newest<T extends Ordered>(current: T, next: T): T {
  if (!current || !next) return next ?? current;
  return replaces(next.reading, current.reading) ? next : current;
}

/** Diz se uma resposta tem a leitura e os dados. Um 200 pode vir sem eles. */
function isComplete<T>(
  body: unknown,
  hasData: (data: Partial<T>) => boolean,
): body is T {
  if (typeof body !== "object" || body === null) return false;
  const { reading } = body as { reading?: Partial<Reading> | null };
  return (
    typeof reading?.server === "number" &&
    typeof reading.at === "number" &&
    hasData(body as Partial<T>)
  );
}

/**
 * Busca a URL a cada 10 segundos e devolve a leitura mais nova, entre as
 * buscas e o que veio com a página, que é nulo se a leitura dela falhou.
 * received muda quando a página é atualizada, por exemplo após um cadastro.
 * stale indica que a última busca falhou: hasData confere se os dados vieram.
 * Só uma busca que os traz desfaz o fim da sessão, porque outra falha não prova
 * que há uma. hasData precisa ser a mesma função em toda renderização.
 */
export function usePolling<T extends Ordered>(
  url: string,
  received: T,
  hasData: (data: Partial<NonNullable<T>>) => boolean,
): { latest: T; stale: boolean } {
  const [seen, setSeen] = useState(received);
  const [latest, setLatest] = useState(received);
  if (seen !== received) {
    setSeen(received);
    setLatest(newest(latest, received));
  }
  const [stale, setStale] = useState(false);
  const { end, startReading } = useSession();

  useEffect(() => {
    let active = true;
    const timer = setInterval(async () => {
      const confirmSession = startReading();
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: AbortSignal.timeout(POLL_MS),
        });
        if (active && response.status === 401) end();
        if (!response.ok) throw new Error("dados indisponíveis");
        const next: unknown = await response.json();
        if (!isComplete<NonNullable<T>>(next, hasData)) {
          throw new Error("resposta sem os dados");
        }
        if (!active) return;
        setLatest((current) => newest(current, next));
        setStale(false);
        confirmSession();
      } catch {
        if (active) setStale(true);
      }
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [url, hasData, end, startReading]);

  return { latest, stale };
}
