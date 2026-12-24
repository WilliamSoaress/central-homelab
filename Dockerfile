FROM node:26-slim AS base
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
# A versão do pnpm vem do packageManager, como no resto do projeto.
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"

FROM base AS dependencies
RUN pnpm install --prod --frozen-lockfile

FROM base AS build
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 DATABASE_PATH=/data/app.db
# Um volume novo copia o dono desta pasta, e assim o app sem root pode gravar.
RUN install --directory --owner=node --group=node --mode=700 /data
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY package.json next.config.ts ./
# Os comandos set-password e backup rodam direto destes arquivos.
COPY scripts ./scripts
COPY src/lib ./src/lib
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/status`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Sem pnpm no meio, o app recebe o pedido de parada e encerra direito.
CMD ["node", "node_modules/next/dist/bin/next", "start"]
