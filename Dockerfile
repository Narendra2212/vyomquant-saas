# Multi-stage build for optimized production image

# =============================================================================
# Stage 1: Builder
# =============================================================================
FROM python:3.11-slim as builder

WORKDIR /app

# Install build dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    python3-dev \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

# Create virtual environment
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

# Install heavy PyTorch CPU package in isolated cached layer
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir --prefer-binary torch==2.14.1+cpu --extra-index-url https://download.pytorch.org/whl/cpu

# Install all backend requirements from requirements-cpu.txt (includes requirements-base.txt)
COPY requirements-base.txt requirements-cpu.txt ./
RUN pip install --no-cache-dir --prefer-binary -r requirements-cpu.txt && \
    find /opt/venv -type f -name '*.pyc' -delete && \
    find /opt/venv -type d -name '__pycache__' -delete

# =============================================================================
# Stage 2: Production
# =============================================================================
FROM python:3.11-slim as production

WORKDIR /app

# CI-03: release provenance. 06-frontend-deploy.yml already stamps the deployed UI with
# the commit it was built from (dist/release.json), so "which frontend runs against which
# backend" is answerable by comparing it to the backend image's own commit -- but nothing
# ever exposed that on the backend side. 02-build.yml passes these as --build-arg from its
# own IMAGE_TAG (the commit SHA already used to tag the image in ECR) and the build
# timestamp; GET /release.json below reads them back at runtime. Defaulted to "unknown"
# rather than left unset, so a local `docker build` with no --build-arg still produces a
# working, honestly-labelled image instead of a KeyError.
ARG GIT_SHA=unknown
ARG BUILT_AT=unknown
ENV GIT_SHA=$GIT_SHA
ENV BUILT_AT=$BUILT_AT

# Create non-root user for security
RUN groupadd -r appuser && useradd -m -r -g appuser appuser

# Install runtime dependencies only
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    libpq5 \
    && rm -rf /var/lib/apt/lists/*

# Copy virtual environment from builder
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

# Copy canonical backend package
COPY --chown=appuser:appuser backend_app/ ./backend_app/

# The platform-listed strategy seeder, run as a one-off ECS task
# (python scripts/seed_platform_catalog.py) against the deployed API.
COPY --chown=appuser:appuser scripts/seed_platform_catalog.py scripts/platform_catalog.py ./scripts/

# Copy startup scripts
COPY --chown=appuser:appuser startup.sh healthcheck.sh ./
RUN chmod +x startup.sh healthcheck.sh

# Create logs directory
RUN mkdir -p /app/logs && chown -R appuser:appuser /app/logs

# Switch to non-root user
USER appuser

# Health check uses the provided script
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD ./healthcheck.sh

# Expose port
EXPOSE 8000

# Set up logging and unbuffered output
ENV PYTHONUNBUFFERED=1
ENV LOG_LEVEL=INFO
ENV LOG_FORMAT=json
ENV PYTHONPATH=/app

# Run application using the startup script
CMD ["./startup.sh"]
