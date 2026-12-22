FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HB_SCRIPTS_DIR=/app/scripts

WORKDIR /app

RUN useradd --uid 1000 --user-group --no-create-home --shell /usr/sbin/nologin hackybonobo

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY --chown=hackybonobo:hackybonobo scripts ./scripts
COPY openapi.yaml ./openapi.yaml

USER hackybonobo
EXPOSE 8787

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8787"]
