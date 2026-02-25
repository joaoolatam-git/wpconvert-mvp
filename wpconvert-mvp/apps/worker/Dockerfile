FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev || npm i --omit=dev

COPY tsconfig.json ./
COPY src ./src

RUN npm i -D typescript && npx tsc -p tsconfig.json && npm prune --omit=dev

CMD ["node", "dist/worker.js"]