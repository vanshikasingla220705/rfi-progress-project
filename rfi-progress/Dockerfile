# ---- 1. Build the React app ---------------------------------------------
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- 2. Build the API server --------------------------------------------
FROM node:22-slim AS server-build
WORKDIR /server
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY server/ ./
RUN npm run build

# ---- 3. Test image: `docker compose --profile test run --rm tests` -------
FROM server-build AS test
CMD ["npm", "test"]

# ---- 4. Runtime: one small container serves the API and the web app -----
FROM node:22-slim AS app
WORKDIR /app
ENV NODE_ENV=production PORT=4000 WEB_DIST=/app/web
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=server-build /server/dist ./dist
COPY server/migrations ./migrations
COPY --from=web /web/dist ./web
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=90s --retries=5 \
  CMD node -e "fetch('http://localhost:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
