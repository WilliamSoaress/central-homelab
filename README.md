# Central Homelab

Cadastro dos serviços de um homelab. Nesta versão, o app guarda e lista nome, URL e intervalo de verificação. Ele ainda não consulta os serviços.

> **Atenção:** não há login. Quem acessa a página pode ver e cadastrar serviços. Use o app só em ambiente local e não o exponha à internet.

## Requisitos

- Node.js 24 ou mais recente, que já inclui o SQLite
- pnpm, na versão indicada em `packageManager` no `package.json`

## Instalar e rodar

```bash
pnpm install
PORT=3100 DATABASE_PATH=./data/dev.db pnpm dev
```

Abra <http://localhost:3100>.

| Variável | Uso |
|---|---|
| `DATABASE_PATH` | Obrigatória. Caminho do arquivo SQLite, criado no primeiro acesso. Sem ela, a página mostra um aviso e nada é salvo. |
| `PORT` | Porta do app. O padrão do Next.js é 3000. |

As variáveis também podem ficar em `.env.local`, exceto `PORT`, que precisa vir do terminal.

O modo de desenvolvimento só funciona por `localhost`. Para abrir o app de outro computador da rede local, use a versão de produção:

```bash
pnpm build
PORT=3100 DATABASE_PATH=./data/app.db pnpm start
```

## Testar

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium   # só na primeira vez
pnpm test:e2e
```

- `pnpm test:e2e` testa a versão gerada por `pnpm build`. Refaça o build depois de mudar o código.
- Encerre o `pnpm dev` deste diretório antes de `pnpm test:e2e`: o Next.js permite só um por diretório, e um dos testes sobe o seu.
- Cada teste usa um banco temporário próprio e portas livres a partir de 3100.
- Os testes de permissão não funcionam com o usuário root, que ignora permissões de arquivo.
