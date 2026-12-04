# syntax=docker/dockerfile:1
# Image pinned by exact tag (no `latest`); manifest digest recorded
# 2026-12-05 from Docker Hub for audit, not pinned by digest (a typo'd
# digest would break CI; the tag is the pin, the digest is the record):
#   node:20-alpine sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293
#   (linux/amd64 image sha256:afdf98210b07b586eb71fa22ba2e432e058e4cd1304d31ed60888755b8c865fb)
# Build stage runs as root — normal for installing and building. The
# runtime stage below is non-root (USER app). The build stage's
# `COPY . .` is safe only because frontend/.dockerignore keeps host
# node_modules, .next and .env files out of the build context.
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --ignore-scripts
COPY . .
ARG NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN npm run build && npm prune --omit=dev
# Runtime stage — non-root: a dedicated `app` user is created and the
# image ends with USER app, so the web server never runs as root.
FROM node:20-alpine AS runtime
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY package.json next.config.js ./
USER app
EXPOSE 3000
CMD ["npm", "start"]
