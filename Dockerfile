FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/
COPY backend/package.json backend/
RUN npm ci

FROM dependencies AS frontend
COPY frontend/ frontend/
RUN npm run build --workspace frontend
CMD ["npm", "run", "dev", "--workspace", "frontend"]

FROM dependencies AS backend
COPY backend/ backend/
RUN npm run build --workspace backend
USER node
CMD ["node", "backend/dist/applications.js"]
