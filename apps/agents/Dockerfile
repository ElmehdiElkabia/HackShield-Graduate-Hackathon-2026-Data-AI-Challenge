# syntax=docker/dockerfile:1
# The agents API (FastAPI) behind the web app's live mode. Build from the repository root:
#   docker compose --profile live build agents
# No model weights go into this image: the vision model runs in its own container ("vision").
FROM python:3.12-slim-bookworm AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /srv/apps/agents
COPY apps/agents/requirements.txt ./
RUN pip install --no-compile -r requirements.txt

# Only what the API reads while it runs, at the paths app/config.py expects (repository root =
# /srv): the policies and contract, the kit drawings (their checksums decide which SVGs are
# trusted), the sample claim (only for its policy, POL-SYN-001) and the EvidenceStore schema.
# The kit claims and all expected results stay out: the API never reads them, and expected
# outcomes must never reach inference.
COPY data/synthetic-dataset/policies.json /srv/data/synthetic-dataset/
COPY data/synthetic-dataset/contracts/ /srv/data/synthetic-dataset/contracts/
COPY data/sample-claim/*.svg data/sample-claim/claim.json /srv/data/sample-claim/
COPY contracts/evidence-store.schema.json /srv/contracts/
COPY apps/agents/app/ ./app/

# The photo-answer cache (app/config.py CACHE_DIR) is the only place the service writes besides
# /tmp; compose mounts a volume there.
RUN useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin agents \
 && mkdir -p .cache/photos \
 && chown -R agents .cache
USER agents
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=6 \
  CMD ["python", "-c", "import sys, urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3).status == 200 else 1)"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-server-header"]
