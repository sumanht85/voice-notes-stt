FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.mjs live.mjs ./
COPY public ./public
ENV HOST=0.0.0.0
USER 1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD ["node","-e","fetch('http://127.0.0.1:8080/livez').then(r=>process.exit(r.ok?0:1))"]
CMD ["node","server.mjs"]


