FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=8022 \
    HOST=0.0.0.0 \
    WEBSSH_DATA=/data

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public

RUN mkdir -p /data && chown -R node:node /app /data
USER node

VOLUME /data
EXPOSE 8022

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8022)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
