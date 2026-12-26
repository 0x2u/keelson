FROM python:3.13-slim AS build
RUN ["sh","-c","apt-get update && apt-get install -y --no-install-recommends build-essential git libpq-dev pkg-config"]
ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_ROOT_USER_ACTION=ignore
ENV UV_PROJECT_ENVIRONMENT=/opt/venv UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_NO_CACHE=1
RUN ["sh","-c","python -m venv /opt/venv"]
WORKDIR /app
COPY [".python-version","pyproject.toml","uv.lock","./"]
RUN ["sh","-c","python -m venv /opt/uv && /opt/uv/bin/pip install uv && /opt/uv/bin/uv sync --frozen --no-dev --no-install-workspace"]
COPY . .
RUN ["sh","-c","/opt/uv/bin/uv sync --frozen --no-dev"]
FROM python:3.13-slim
RUN ["sh","-c","apt-get update && apt-get install -y --no-install-recommends libpq5 tini && rm -rf /var/lib/apt/lists/* && useradd --uid 1000 --create-home app"]
ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH PYTHONPATH=/app:/app/src PYTHONUNBUFFERED=1 FORWARDED_ALLOW_IPS=* PORT=3000
WORKDIR /app
RUN ["sh","-c","chown app:app /app"]
COPY --from=build /opt/venv /opt/venv
COPY --from=build --chown=app:app /app /app
USER app
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 CMD python -c "import socket; socket.create_connection(('127.0.0.1', $PORT), 3)" || exit 1
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["sh","-c","python main.py"]
