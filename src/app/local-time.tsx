import { useHydrated } from "./use-hydrated";

/** O servidor não sabe o fuso do navegador, então a hora só aparece nele. */
export function LocalTime({ at }: { at: number }) {
  if (!useHydrated()) return null;
  const date = new Date(at);
  return (
    <time dateTime={date.toISOString()}>{date.toLocaleString("pt-BR")}</time>
  );
}
