FROM python:3.12-slim AS build
RUN ["sh","-c","apt-get update && apt-get install -y --no-install-recommends build-essential git libpq-dev pkg-config"]
ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_ROOT_USER_ACTION=ignore
ENV UV_PROJECT_ENVIRONMENT=/opt/venv UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_NO_CACHE=1
RUN ["sh","-c","python -m venv /opt/venv"]
WORKDIR /app
COPY ["Pipfile","Pipfile.lock","./"]
RUN ["sh","-c","python -m venv /opt/pipenv && /opt/pipenv/bin/pip install pipenv && /opt/pipenv/bin/pipenv requirements > /tmp/requirements.txt && pip install -r /tmp/requirements.txt"]
COPY . .
FROM python:3.12-slim
RUN ["sh","-c","apt-get update && apt-get install -y --no-install-recommends libpq5 tini && rm -rf /var/lib/apt/lists/* && useradd --uid 1000 --create-home app"]
ENV VIRTUAL_ENV=/opt/venv PATH=/opt/venv/bin:$PATH PYTHONPATH=/app:/app/src PYTHONUNBUFFERED=1 FORWARDED_ALLOW_IPS=* PORT=3000
WORKDIR /app
RUN ["sh","-c","chown app:app /app"]
COPY --from=build /opt/venv /opt/venv
COPY --from=build --chown=app:app /app /app
USER app
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 CMD python -c "import urllib.request as r; r.urlopen('http://127.0.0.1:$PORT${HEALTH_PATH:-/}', timeout=3)" || exit 1
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["sh","-c","python app.py"]
