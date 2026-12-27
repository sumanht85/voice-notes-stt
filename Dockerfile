FROM python:3.12-slim-bookworm AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOME=/tmp OMP_NUM_THREADS=4 OPENBLAS_NUM_THREADS=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && python -c "import faster_whisper"
FROM base AS weights
COPY weights.py .
RUN python weights.py
FROM base AS test
RUN pip install --no-cache-dir pytest==8.4.2 httpx==0.28.1
COPY *.py ./
COPY public ./public
RUN python -m pytest -q
FROM base AS runtime
COPY --from=weights /app/models /app/models
ENV HF_HUB_OFFLINE=1
COPY api.py engine.py stream.py ./
COPY public ./public
USER 10001
EXPOSE 8080
CMD ["uvicorn","api:app","--host","0.0.0.0","--port","8080","--ws","websockets-sansio","--ws-max-size","4096","--limit-concurrency","64","--no-access-log"]
