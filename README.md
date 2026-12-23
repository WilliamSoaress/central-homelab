# Central Homelab

Cadastro, status e histórico dos serviços de um homelab. O app verifica cada serviço no intervalo cadastrado e mostra se ele está no ar, lento ou fora do ar, a disponibilidade em 7 e 30 dias e o histórico de quedas.

> **Atenção:** não há login. Quem acessa a página pode ver os status e o histórico de quedas e cadastrar serviços, e o servidor passa a fazer requisições às URLs cadastradas, inclusive na rede interna. Use o app só em ambiente local e não o exponha à internet.

## Status

Cada verificação é uma única requisição `GET`, feita pelo servidor, sem seguir redirecionamentos. O tempo conta até a chegada dos cabeçalhos da resposta.

| Status | Quando |
|---|---|
| No ar | Resposta 2xx, 3xx, 401 ou 403 em até 2 segundos |
| Lento | As mesmas respostas, em mais de 2 e até 10 segundos |
| Fora do ar | Qualquer outro código, nenhuma resposta em 10 segundos, falha de DNS ou de conexão, ou certificado inválido |
| Aguardando | Nenhuma verificação foi concluída ainda |

- **Cadastre só páginas de leitura ou de saúde.** Uma URL que execute uma ação ao ser aberta seria acionada a cada intervalo.
- **Certificado autoassinado conta como inválido**, a menos que o servidor confie nele. Para isso, inicie o app com `NODE_EXTRA_CA_CERTS` apontando para o certificado.
- **Uma única falha já muda o status.** Uma oscilação rápida aparece como "Fora do ar" até a verificação seguinte.
- **401 e 403 só indicam que o serviço responde**, não que o login dele funciona.
- As verificações ocorrem enquanto o app está em execução, mesmo sem página aberta. A página aberta se atualiza a cada 10 segundos.
- Use um só processo do app por banco. Dois processos verificariam os mesmos serviços em dobro.

## Disponibilidade e histórico de quedas

A lista mostra a disponibilidade de cada serviço, e "Ver histórico" abre as quedas dele nos últimos 30 dias.

| Termo | Como é calculado |
|---|---|
| Período | Os últimos 7 ou 30 dias corridos, terminando agora |
| Tempo monitorado | Cada resultado vale até a verificação seguinte, com limite de 2 vezes o intervalo do serviço |
| Sem dados | O tempo além desse limite, por exemplo com o app desligado, e o tempo antes da primeira verificação. Não conta como no ar nem como fora do ar |
| Disponibilidade | Tempo "No ar" ou "Lento" dividido pelo tempo monitorado no período, arredondado para baixo |
| Queda | Da primeira verificação "Fora do ar" até a primeira seguinte "No ar" ou "Lento" |

- **A precisão depende do intervalo.** Uma queda entre duas verificações não é vista, e o início e o fim são aproximados.
- **Com poucos dados, o percentual engana.** Por isso a página informa o tempo monitorado quando ele é menor que o período.
- **Uma queda com tempo sem dados é marcada**, porque o fim real pode ter sido antes.
- **O histórico é guardado por 30 dias.** O que é mais antigo é descartado sozinho, exceto o início de uma queda que chega até esse período ou ainda está em andamento. Os cadastros nunca são descartados.
- **O descarte usa o relógio do servidor.** Um relógio adiantado por engano apaga histórico antes da hora.
- Um banco de uma versão anterior abre sem nenhum passo manual. O histórico começa pelo último status gravado.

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
- `pnpm test` precisa do comando `openssl`, usado para criar um certificado temporário.
- Os testes de permissão não funcionam com o usuário root, que ignora permissões de arquivo.
