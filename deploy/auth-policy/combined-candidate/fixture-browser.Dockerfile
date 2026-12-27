FROM mcr.microsoft.com/playwright/python:v1.57.0-noble
RUN python -m pip install --no-cache-dir playwright==1.57.0 && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libnss3-tools && rm -rf /var/lib/apt/lists/*
# CA trust is installed at runtime in the disposable container only.
