FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:0.8 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH" \
    DAGSTER_HOME=/opt/dagster/home

WORKDIR /app

# Dependencies first so source edits do not invalidate the heavy layer.
COPY data/pyproject.toml data/uv.lock ./
RUN uv sync --frozen --no-dev --extra events --no-install-project

COPY data/src ./src
RUN uv sync --frozen --no-dev --extra events

RUN mkdir -p /opt/dagster/home
COPY infra/dagster/dagster.yaml infra/dagster/workspace.yaml /opt/dagster/home/
