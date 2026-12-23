import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

/** Falso no HTML do servidor e verdadeiro quando o navegador assume a página. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
}
