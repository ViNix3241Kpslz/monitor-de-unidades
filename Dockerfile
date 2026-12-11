# syntax=docker/dockerfile:1

# Monitor de Unidades — imagem sem dependências npm (Node + SQLite embutido).
FROM node:24-bookworm-slim

# iputils-ping fornece o ICMP nativo; ldap-utils habilita a consulta opcional
# ao domínio; ca-certificates permite webhooks HTTPS.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends iputils-ping ldap-utils ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx \
           /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
           /opt/yarn-*

ENV NODE_ENV=production \
    MONITOR_HOST=0.0.0.0 \
    MONITOR_PORT=8787 \
    MONITOR_DB=/data/banco.db \
    MONITOR_TRUST_LOCAL=0 \
    MONITOR_OPEN=0 \
    MONITOR_SUPERVISOR=0

WORKDIR /app

COPY package.json ./
COPY servidor ./servidor
COPY public ./public
COPY LICENSE ./

RUN mkdir -p /data && chown -R node:node /app /data /tmp

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "servidor/servidor.js"]
