# Central Homelab

Cadastro, status e histórico dos serviços de um homelab. O app verifica cada serviço no intervalo cadastrado e mostra se ele está no ar, lento ou fora do ar, a disponibilidade em 7 e 30 dias e o histórico de quedas. Também pode avisar por webhook quando um serviço cai e quando volta.

O cadastro, a edição, a exclusão, a lista e o histórico exigem a senha do administrador. A [página de status](#página-de-status), em `/status`, abre sem login.

> **Atenção:** o servidor faz requisições às URLs cadastradas, inclusive na rede interna. Fora do próprio computador, use o app só [por HTTPS](#https).

## Senha do administrador

Há um único administrador, identificado só pela senha. Não existe senha padrão: até você definir uma, ninguém entra. No servidor, na pasta do app, execute:

```bash
DATABASE_PATH=./data/app.db pnpm set-password
```

Use o mesmo `DATABASE_PATH` do app. O comando também lê `.env.local`, pede a senha duas vezes e não a mostra. O app pode continuar em execução.

- **Tamanho:** de 12 a 128 caracteres.
- **Trocar ou recuperar:** execute o mesmo comando. A senha anterior deixa de valer e todas as sessões são encerradas.
- **Sessão:** dura até 7 dias e continua após reiniciar o app. "Sair" encerra a sessão daquele navegador.
- **Limite de tentativas:** após 5 senhas erradas seguidas, o app recusa qualquer nova tentativa por 1 minuto, até com a senha certa. O limite vale para o app inteiro, então alguém pode atrasar o seu login de propósito. As sessões abertas não são afetadas, e o comando acima libera o login na hora.
- **O que fica no banco:** só o hash da senha e o das sessões.

### HTTPS

O app atende por HTTP. Fora do próprio computador, coloque na frente dele um proxy com HTTPS; sem isso, a senha e a sessão passam legíveis pela rede. O proxy precisa repassar o endereço original em `Host` ou em `X-Forwarded-Host`; senão, o app pode recusar o login como se viesse de outro site.

### Voltar a uma versão sem login

As versões anteriores abrem o mesmo banco, mas **não têm login**: a lista e o cadastro ficam abertos a quem acessar o endereço. Restrinja o acesso antes de voltar.

## Página de status

`/status` mostra a qualquer pessoa, sem login, o **nome** de cada serviço, o status, a hora da última verificação e a disponibilidade em 7 e 30 dias. Ela não mostra as URLs, o histórico de quedas nem a situação dos avisos, e se atualiza sozinha.

**Não coloque endereços nem outros dados privados no nome de um serviço**, porque o nome é público.

## Status

Cada verificação é uma única requisição `GET`, feita pelo servidor, sem seguir redirecionamentos. O tempo conta até a chegada dos cabeçalhos da resposta.

| Status | Quando |
|---|---|
| No ar | Resposta 2xx, 3xx, 401 ou 403 em até 2 segundos |
| Lento | As mesmas respostas, em mais de 2 e até 10 segundos |
| Fora do ar | Duas falhas seguidas. É falha qualquer outro código, nenhuma resposta em 10 segundos, falha de DNS ou de conexão, ou certificado inválido |
| Confirmando falha | A última verificação falhou, e a que confirma ou descarta a queda ainda não terminou |
| Aguardando | Nenhuma verificação foi concluída desde o cadastro ou a última troca da URL |

- **Cadastre só páginas de leitura ou de saúde.** Uma URL que execute uma ação ao ser aberta seria acionada a cada intervalo.
- **Certificado autoassinado conta como inválido**, a menos que o servidor confie nele. Para isso, inicie o app com `NODE_EXTRA_CA_CERTS` apontando para o certificado.
- **Uma falha isolada não conta como queda.** Depois da primeira falha, o app verifica de novo em 30 segundos, qualquer que seja o intervalo. Se a segunda também falhar, o serviço fica "Fora do ar" desde a primeira. Se responder, nada é registrado e o intervalo normal continua.
- **A confirmação só vale para a queda.** Com o serviço já "Fora do ar", as verificações seguem no intervalo normal, e a primeira resposta encerra a queda.
- **Reiniciar o app ou mudar a URL durante a confirmação descarta a falha.** O serviço é verificado de novo, e a contagem recomeça.
- **401 e 403 só indicam que o serviço responde**, não que o login dele funciona.
- As verificações ocorrem enquanto o app está em execução, mesmo sem página aberta. A página aberta se atualiza a cada 10 segundos.
- Use um só processo do app por banco. Dois processos verificariam os mesmos serviços em dobro.

## Editar e excluir um serviço

Os dois comandos ficam na lista, em cada serviço.

- **Editar o nome ou o intervalo** mantém o histórico e o status. O nome novo também vale para os avisos ainda não enviados.
- **Editar a URL** mantém o histórico, e o status volta para "Aguardando" até a próxima verificação. O resultado de uma verificação da URL antiga que ainda estava em andamento é ignorado. Se o serviço estava fora do ar, a queda continua até a nova URL responder.
- **Uma tela desatualizada não altera nem exclui.** Se o cadastro mudou em outra aba depois que a tela foi aberta, o app recusa, avisa e pede para conferir os dados atuais.
- **Excluir é definitivo.** Apaga o cadastro, o histórico e os avisos pendentes. Um aviso que já estava sendo enviado pode chegar. Para poder recuperar os dados, pare o app e copie o arquivo do banco antes.

## Disponibilidade e histórico de quedas

A lista mostra a disponibilidade de cada serviço, e "Ver histórico" abre as quedas dele nos últimos 30 dias.

| Termo | Como é calculado |
|---|---|
| Período | Os últimos 7 ou 30 dias corridos, terminando agora |
| Tempo monitorado | Cada resultado vale até a verificação seguinte, com limite de 2 vezes o intervalo do serviço |
| Sem dados | O tempo além desse limite, por exemplo com o app desligado, e o tempo antes da primeira verificação. Não conta como no ar nem como fora do ar |
| Disponibilidade | Tempo "No ar" ou "Lento" dividido pelo tempo monitorado no período, arredondado para baixo |
| Queda | Da primeira de [duas falhas seguidas](#status) até a primeira verificação seguinte "No ar" ou "Lento" |

- **A precisão depende do intervalo.** Uma queda entre duas verificações não é vista, e o início e o fim são aproximados.
- **Com poucos dados, o percentual engana.** Por isso a página informa o tempo monitorado quando ele é menor que o período.
- **Uma queda com tempo sem dados é marcada**, porque o fim real pode ter sido antes.
- **O histórico é guardado por 30 dias.** O que é mais antigo é descartado sozinho, exceto o início de uma queda que chega até esse período ou ainda está em andamento. Os cadastros nunca são descartados.
- **O descarte usa o relógio do servidor.** Um relógio adiantado por engano apaga histórico antes da hora.
- Um banco de uma versão anterior abre sem nenhum passo manual. O histórico começa pelo último status gravado.

## Avisos de queda e de volta

Defina `ALERT_WEBHOOK_URL` com uma URL completa, `http` ou `https`, sem usuário nem senha, e reinicie o app:

```bash
ALERT_WEBHOOK_URL=http://127.0.0.1:9000/aviso PORT=3100 DATABASE_PATH=./data/app.db pnpm start
```

A lista de serviços informa se os avisos estão ativados. A URL só pode ser vista e mudada no servidor. Trate-a como segredo: ela não aparece na página, no terminal nem no banco.

Cada aviso é um `POST` em JSON:

```json
{
  "id": "0b8e7c1e-5d0f-4c55-9a53-0f1c2d3e4f50",
  "event": "up",
  "service": { "id": 1, "name": "Exemplo" },
  "startedAt": "2026-03-01T12:00:00.000Z",
  "endedAt": "2026-03-01T12:05:00.000Z",
  "durationSeconds": 300,
  "text": "O serviço Exemplo voltou após 5 min fora do ar."
}
```

| Campo | Conteúdo |
|---|---|
| `id` | Identifica o aviso e é igual em todas as tentativas |
| `event` | `down` na queda, `up` na volta |
| `startedAt` | Início da queda, igual ao do histórico, exceto se o [relógio recuou](#limites-dos-avisos) |
| `endedAt` | Fim da queda, igual ao do histórico, exceto se o [relógio recuou](#limites-dos-avisos). `null` no aviso de queda |
| `durationSeconds` | Duração da queda. `null` no aviso de queda |
| `text` | Frase pronta para mostrar |

- **Quando avisa:** quando a queda é [confirmada](#status), pelo menos 30 segundos depois da primeira falha, e na primeira verificação seguinte "No ar" ou "Lento". Um serviço que oscila gera um par de avisos por oscilação.
- **Entrega:** vale qualquer resposta 2xx em até 10 segundos. Redirecionamentos não são seguidos.
- **Novas tentativas:** são até 5 no total, com esperas de 1, 5, 15 e 40 minutos. Depois disso, o aviso é abandonado e o terminal registra o serviço.
- **Ordem:** a volta só é enviada depois que a queda foi entregue, abandonada ou descartada. Cada serviço tem a própria fila, com até 100 avisos; acima disso, os mais antigos são descartados.
- **Repetição:** um aviso entregue não é enviado de novo. A exceção é quando não dá para saber se o destino o recebeu, como em uma resposta que passa de 10 segundos ou uma conexão que cai: ele é tentado de novo com o mesmo `id`. Use o `id` para ignorar a repetição. Isso só ocorre até o app reiniciar.
- **Reinício:** todo aviso ainda não entregue quando o app para é descartado, inclusive o que aguardava nova tentativa, e não é enviado depois. O terminal informa quantos foram, sem o nome do serviço. A queda continua na lista e no histórico, e a volta dela ainda é avisada. O descarte não depende de gravar no banco; sem escrita, só a limpeza da fila espera, e a mesma contagem pode aparecer de novo em outro reinício. A contagem pode incluir um aviso entregue logo antes de o app parar.
- **Ao ativar:** uma queda que já estava em andamento não gera aviso, nem na volta.
- **Ao desativar:** remova a variável e reinicie. Os avisos pendentes são descartados, como em qualquer reinício, e não saem se os avisos forem reativados. Uma URL inválida tem o mesmo efeito de desativar. Se a queda foi registrada com os avisos ativados e eles forem reativados antes do fim dela, a volta é avisada.

### Limites dos avisos

- **O nome do serviço é enviado ao destino.** A URL do serviço e o detalhe do erro, não.
- **O app não monitora a si mesmo.** Desligado ou sem rede, ele não avisa.
- **Se o relógio do servidor recuar durante uma queda, o histórico pode não bater com os avisos.** Os avisos de queda e de volta ainda saem, mas o histórico pode mostrar essa queda dividida ou, com horários exatamente iguais, não mostrá-la. Se, nessa mesma queda, o app também rodar em uma versão sem avisos e depois voltar a esta, o aviso de volta pode se perder ou sair errado.
- **Alguns destinos exigem outro formato de JSON.** Nesse caso, use um intermediário que converta o aviso.

## Requisitos

- Node.js 24 ou mais recente, que já inclui o SQLite
- pnpm, na versão indicada em `packageManager` no `package.json`

## Instalar e rodar

```bash
pnpm install
DATABASE_PATH=./data/dev.db pnpm set-password
PORT=3100 DATABASE_PATH=./data/dev.db pnpm dev
```

Abra <http://localhost:3100> e entre com a senha definida.

| Variável | Uso |
|---|---|
| `DATABASE_PATH` | Obrigatória. Caminho do arquivo SQLite, criado no primeiro acesso. Sem ela, a página mostra um aviso e nada é salvo. |
| `ALERT_WEBHOOK_URL` | Opcional. Webhook que recebe os [avisos de queda e de volta](#avisos-de-queda-e-de-volta). Sem ela, nada é enviado. |
| `PORT` | Porta do app. O padrão do Next.js é 3000. |

As variáveis também podem ficar em `.env.local`, exceto `PORT`, que precisa vir do terminal.

O modo de desenvolvimento só funciona por `localhost`. Para abrir o app de outro computador da rede local, use a versão de produção:

```bash
pnpm build
PORT=3100 DATABASE_PATH=./data/app.db pnpm start
```

## Rodar com Docker

Precisa do Docker com o Compose. O `compose.yaml` é um exemplo pronto para usar. Na pasta do repositório:

```bash
docker compose up -d --build
docker compose exec app node --run set-password
```

O segundo comando define a senha, e o mesmo comando a troca. Até você executá-lo, ninguém entra. Valem as regras de [Senha do administrador](#senha-do-administrador).

Abra <http://localhost:3100>. Só o próprio computador acessa essa porta; para abrir o app a outros, use [HTTPS](#https).

- **Configuração:** crie um arquivo `.env` ao lado do `compose.yaml`, com `PORT` para mudar a porta e `ALERT_WEBHOOK_URL` para ativar os [avisos](#avisos-de-queda-e-de-volta). Depois, execute `docker compose up -d`.
- **Endereços:** dentro do contêiner, `localhost` é o próprio contêiner. Para verificar um serviço do mesmo servidor, cadastre o endereço do servidor na rede.
- **Dados:** o banco fica no volume `central-homelab_dados`, que continua ao recriar o contêiner. **`docker compose down -v` apaga o volume, com os serviços e a senha.**
- **Saúde:** `docker compose ps` mostra `healthy` enquanto o app responde e `unhealthy` depois de 3 falhas seguidas. O Docker não reinicia o app por causa disso.

### Atualizar

Faça um backup e depois execute:

```bash
git pull
docker compose up -d --build
```

O contêiner é recriado com a versão nova, e o volume continua o mesmo.

### Backup

```bash
docker compose exec app node --run backup &&
  docker compose cp app:/data/backup.db ./backup.db
```

O app pode continuar em execução: a cópia é consistente. Copiar o `app.db` direto, com o app em execução, não garante isso. Se o backup der certo, o segundo comando troca o `backup.db` da pasta atual. Guarde a cópia fora do servidor e trate-a como privada: ela tem as URLs e o hash da senha.

Para restaurar, o que **substitui os dados atuais**:

```bash
docker compose stop &&
  docker compose run --rm -T app node --run restore < backup.db
docker compose up -d
```

O arquivo é conferido antes da troca. Se ele estiver incompleto ou a restauração falhar, o comando avisa e os dados atuais continuam.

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
- Os testes usam só serviços e um webhook falsos, locais, e ignoram o `ALERT_WEBHOOK_URL` do ambiente.
- Os testes só acessam endereços deste computador (`localhost`, `127.0.0.0/8` e `::1`). Se o app, um teste ou o navegador tentar sair, a tentativa é recusada antes da consulta DNS e o teste falha com `O teste tentou sair do computador: <destino>`. Troque esse endereço por `fakeService` ou `refusedUrl` (`tests/fake-service.ts`) ou por `LOCAL_URL` (`tests/e2e/app.ts`). Não crie exceções para destinos externos.
- Endereços fictícios, como `servico.example.test`, podem ficar em validações e dados que não geram conexão. `servico.invalid` simula uma falha de DNS, sem consultar um servidor.
- Os testes precisam dos comandos `openssl`, que cria um certificado temporário, e `script`, que simula um terminal.
- As senhas dos testes são fictícias e só valem nos bancos temporários.
- `tests/docker.sh` testa a imagem e os comandos de [Rodar com Docker](#rodar-com-docker), em um projeto separado do seu. Precisa do Docker e da porta 3100 livre. No CI, é o job `docker`.
- Os testes de permissão não funcionam com o usuário root, que ignora permissões de arquivo.
