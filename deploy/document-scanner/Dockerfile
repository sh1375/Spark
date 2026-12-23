# The release builder requires an immutable Debian trixie-slim digest.
ARG BASE
FROM ${BASE}
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    clamav=1.4.6+dfsg-1~deb13u1 bubblewrap=0.12.0-1~deb13u1 \
    python3=3.13.5-1 python3-venv=3.13.5-1 libarchive13t64=3.7.4-4+deb13u1 \
    util-linux antiword catdoc ca-certificates && rm -rf /var/lib/apt/lists/* && \
    command -v sigtool && command -v catppt && command -v prlimit
WORKDIR /opt/spark-scan
COPY requirements.txt .
RUN python3 -m venv venv && venv/bin/pip install --no-cache-dir -r requirements.txt && \
    venv/bin/pip check && venv/bin/pip freeze > python.lock && dpkg-query -W > system.lock
COPY inspect_file.py server.py database.py probe.py ./
RUN printf 'spark' | venv/bin/python -I inspect_file.py txt
USER 65532:65532
ENTRYPOINT ["/usr/bin/python3","-B","server.py"]
