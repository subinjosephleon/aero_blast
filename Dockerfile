FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    VEXA_HOST=0.0.0.0 \
    VEXA_TRUST_PROXY=1

WORKDIR /app
COPY . /app

RUN mkdir -p /app/data && useradd -m -u 10001 vexa && chown -R vexa:vexa /app
USER vexa

EXPOSE 8080
CMD ["python", "server.py"]
