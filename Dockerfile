# syntax=docker/dockerfile:1
#
# The production image of the AI copilot backend.
#
# It runs the standalone server (server/productionServer.js) — no Metro, no
# Expo dev server. The only runtime dependency is `ws`, which is copied in
# from the build stage so the image stays small.
#
# Build and run locally:
#   docker build -t gold-copilot-api .
#   docker run -p 8080:8080 --env-file .env gold-copilot-api

FROM node:20-alpine AS deps
WORKDIR /app
RUN npm install --no-save ws@8

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./package.json
COPY server ./server
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get({port:process.env.PORT,path:'/healthz',headers:{'x-forwarded-proto':'https'}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["node", "server/productionServer.js"]
