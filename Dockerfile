# syntax=docker/dockerfile:1

# Monitor de Unidades — imagem sem dependências npm (Node + SQLite embutido).
FROM node:24-bookworm-slim

# iputils-ping fornece o ICMP nativo; ldap-utils habilita a consulta opcional
# ao domínio; ca-certificates permite webhooks HTTPS.
RUN apt-get update \
 && apt-get install -y --no-install-recommends iputils-ping ldap-utils ca-certificates \
 && rm -rf /var/lib/apt/lists/*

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
COPY app ./app
COPY vendor ./vendor
COPY index.html admin.html tv.html relatorio.html modelo_ips.csv ./

RUN mkdir -p /data && chown -R node:node /app /data /tmp

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "servidor/servidor.js"]
