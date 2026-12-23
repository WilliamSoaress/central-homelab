# Central Homelab

Central de status dos serviços de um homelab: cadastro, verificação, histórico e alertas.

## Stack

Next.js, TypeScript estrito, SQLite, Playwright e pnpm.

## Regras

- Este repositório é público. Nunca inclua IPs, domínios, nomes de serviços reais, senhas ou tokens do homelab em código, issues, PRs, logs ou capturas de tela. Use dados fictícios, como `servico.example.test`.
- O app só consulta serviços. Ele nunca reinicia, altera ou executa comandos no servidor.
- Testes usam serviços falsos locais, nunca serviços reais.
- Nada vai direto para a `main`. Toda mudança passa por issue, branch, PR, CI verde e aprovação humana.
- Um PR por entrega, pequeno e ligado à issue.
- Não altere `.github/` nem este arquivo sem que a issue peça.

## Comandos obrigatórios

O CI executa todos. A primeira entrega deve criá-los no `package.json`, junto com o campo `packageManager`.

| Comando | Uso |
|---|---|
| `pnpm dev` | Sobe o app (porta pela variável `PORT`) |
| `pnpm lint` | Lint |
| `pnpm typecheck` | Tipos |
| `pnpm test` | Testes unitários e de integração |
| `pnpm build` | Build de produção |
| `pnpm test:e2e` | Testes no navegador com Playwright |

## Ambiente local

- Use uma porta livre a partir de 3100, diferente por worktree.
- O caminho do banco SQLite vem de `DATABASE_PATH`; cada worktree e cada teste usa o seu.
