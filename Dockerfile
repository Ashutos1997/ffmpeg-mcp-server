FROM node:20-slim

# Install FFmpeg and FFprobe
RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy dependency manifests
COPY package*.json tsconfig.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY src ./src

# Build TypeScript and remove devDependencies for a smaller runtime image
RUN npm run build && npm prune --omit=dev

# Entrypoint for stdio MCP execution
ENTRYPOINT ["node", "dist/index.js"]
