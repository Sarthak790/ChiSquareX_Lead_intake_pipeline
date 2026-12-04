# Stage 1: build the React dashboard (Node is only needed at build time)
FROM node:22-slim AS ui
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
# vite.config.js writes to ../app/static  ->  /build/app/static
RUN npm run build

# Stage 2: the API server, which also serves the built UI
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1
WORKDIR /srv

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY app ./app
COPY --from=ui /build/app/static ./app/static

# Run as an unprivileged user
RUN useradd --create-home --uid 10001 appuser && chown -R appuser /srv
USER appuser

EXPOSE 8000
# Render injects $PORT. --proxy-headers makes the per-IP rate limit see the real client IP
# (X-Forwarded-For from Render's proxy) instead of the proxy's address.
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
