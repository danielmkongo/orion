# Build from the repository root: docker build -f apps/web/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@9
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
# Public by nature: the browser needs it. Restrict the key to your website in Google Cloud.
ARG VITE_GOOGLE_MAPS_API_KEY
ENV VITE_GOOGLE_MAPS_API_KEY=$VITE_GOOGLE_MAPS_API_KEY
RUN pnpm install --frozen-lockfile --filter @orion/web... \
 && pnpm --filter @orion/shared build \
 && pnpm --filter @orion/web build

# Only finished files reach the server: no Node, no build tools, no root user.
FROM nginxinc/nginx-unprivileged:stable-alpine
COPY infra/nginx/maps.conf infra/nginx/app.conf /etc/nginx/orion/
COPY infra/nginx/container.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
