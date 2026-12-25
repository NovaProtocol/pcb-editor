FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY . .
RUN npm run build:web && npm run build:server

FROM node:24-slim AS runtime
ENV NODE_ENV=production
ENV DATA_DIR=/data
ENV PORT=7096
ENV BIND=0.0.0.0
ENV WEB_DIR=/app/web/dist
WORKDIR /app
RUN useradd --create-home --uid 10001 appuser && \
    mkdir -p /app/server/dist /app/web /data && \
    chown -R appuser:appuser /app /data
COPY --from=build --chown=appuser:appuser /app/server/dist/server.mjs /app/server/dist/server.mjs
COPY --from=build --chown=appuser:appuser /app/web/dist /app/web/dist
COPY --from=build --chown=appuser:appuser /app/server/seed /app/server/seed
VOLUME ["/data"]
EXPOSE 7096
USER appuser
CMD ["node", "/app/server/dist/server.mjs"]
