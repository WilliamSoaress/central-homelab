const KEY = "homelab-signed-in";

/**
 * Lembra, só nesta aba, que uma página protegida foi aberta. Com isso, o login
 * explica que a sessão terminou. Não dá acesso a nada.
 */
export const signedInTab = {
  mark: () => sessionStorage.setItem(KEY, "1"),
  clear: () => sessionStorage.removeItem(KEY),
  isMarked: () => sessionStorage.getItem(KEY) !== null,
};
