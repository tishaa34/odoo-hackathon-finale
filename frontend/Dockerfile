# syntax=docker/dockerfile:1

# ---- Build stage -------------------------------------------------------------
# Dependencies are installed from the lockfile inside the image; node_modules is
# excluded from the build context by .dockerignore.
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Baked into the bundle at build time. The default keeps API calls same-origin so
# nginx can proxy them to the backend.
ARG VITE_API_BASE_URL=/api/v1
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN npm run build

# ---- Runtime stage -----------------------------------------------------------
FROM nginx:1.27-alpine AS runtime

# Where nginx forwards /api. Substituted into the config at container start;
# the filter keeps envsubst away from nginx's own $variables.
ENV API_UPSTREAM=http://host.docker.internal:4000
ENV NGINX_ENVSUBST_FILTER=API_

COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget --spider -q http://127.0.0.1/ || exit 1
