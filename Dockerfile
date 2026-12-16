FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production DB_FILE=/data/absensi.db PORT=3000
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "src/server.js"]
