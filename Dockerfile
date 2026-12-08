FROM node:22-slim
WORKDIR /app
# ffmpeg: a Modelagem mede os vídeos de referência (cortes, imagem parada, volumes)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev
ENV NODE_ENV=production
CMD ["node", "dist-server/server.mjs", "--quiet"]
