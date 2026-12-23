"use client";

import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

type Session = {
  /** A sessão terminou, e nenhuma leitura feita depois disso trouxe os dados. */
  expired: boolean;
  /** Chame a cada resposta 401. */
  end: () => void;
  /**
   * Chame antes de uma leitura, e o que ela devolve quando os dados chegarem.
   * Uma leitura pedida antes de um 401 não prova que ainda há uma sessão.
   */
  startReading: () => () => void;
};

const SessionContext = createContext<Session>({
  expired: false,
  end: () => {},
  startReading: () => () => {},
});

export const useSession = () => useContext(SessionContext);

/** Some com o conteúdo quando a sessão termina. */
export function WhileSignedIn({ children }: { children: ReactNode }) {
  return useSession().expired ? null : children;
}

/** Faz um 401 recebido em qualquer parte da página valer para ela toda. */
export function SessionWatch({ children }: { children: ReactNode }) {
  const [expired, setExpired] = useState(false);
  const ends = useRef(0);
  const actions = useMemo(
    () => ({
      end: () => {
        ends.current += 1;
        setExpired(true);
      },
      startReading: () => {
        const before = ends.current;
        return () => {
          if (ends.current === before) setExpired(false);
        };
      },
    }),
    [],
  );
  const session = useMemo(() => ({ expired, ...actions }), [expired, actions]);
  return <SessionContext value={session}>{children}</SessionContext>;
}
