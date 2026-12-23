# The release builder requires an immutable Debian trixie-slim digest.
ARG BASE
FROM ${BASE}
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libseccomp2=2.6.0-2 \
    python3=3.13.5-1 python3-venv=3.13.5-1 libarchive13t64=3.7.4-4+deb13u1 \
    util-linux antiword catdoc ca-certificates && rm -rf /var/lib/apt/lists/* && \
    command -v catppt
ARG CLAMAV_SHA256
COPY clamav-1.4.7.deb /tmp/clamav.deb
RUN echo "${CLAMAV_SHA256}  /tmp/clamav.deb" | sha256sum -c - && \
    dpkg -i /tmp/clamav.deb && ldconfig && rm /tmp/clamav.deb && \
    command -v sigtool && clamscan --version | grep -E '^ClamAV 1\.4\.7(/|$)'
WORKDIR /opt/spark-scan
COPY requirements.txt .
RUN python3 -m venv venv && venv/bin/pip install --no-cache-dir -r requirements.txt && \
    venv/bin/pip check && venv/bin/pip freeze > python.lock && dpkg-query -W > system.lock
COPY inspect_file.py server.py database.py probe.py worker.py sandbox.py ./
RUN printf 'spark' | venv/bin/python -I inspect_file.py txt
USER 65532:65532
ENTRYPOINT ["/usr/bin/python3","-B","server.py"]
