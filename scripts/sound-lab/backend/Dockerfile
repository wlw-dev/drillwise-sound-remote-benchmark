FROM python:3.12-slim-bookworm@sha256:34386ef0cb081344d7ec1c103ba398e6e9f64e9ab3a1509accc92a4e24a07258 AS python
FROM python AS system
ENV DEBIAN_FRONTEND=noninteractive OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
# Freeze the Debian indexes as well as the base image. Snapshot Release files are historical.
RUN sed -i -e 's|http://deb.debian.org/debian-security|https://snapshot.debian.org/archive/debian-security/20261204T000000Z|g' \
           -e 's|http://deb.debian.org/debian|https://snapshot.debian.org/archive/debian/20261204T000000Z|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Check-Valid-Until=false update \
    && apt-get install -y --no-install-recommends build-essential default-jdk-headless ffmpeg aubio-tools liblmdb0 \
    && rm -rf /var/lib/apt/lists/*
FROM system AS native
COPY ddtw.tgz olaf.tgz jg.tgz panako.jar /opt/lab/
WORKDIR /opt/lab
RUN mkdir ddtw olaf jg && tar xf ddtw.tgz -C ddtw --strip-components=1 && tar xf olaf.tgz -C olaf --strip-components=1 && cd olaf && sed -i "s/-std=c11/-std=gnu11/g" Makefile && gcc -O2 -std=gnu11 -c src/olaf_fft.c && make compile_core && cp bin/olaf_core /usr/local/bin/
RUN tar xf jg.tgz -C jg --strip-components=1 && JAVA_HOME=/usr/lib/jvm/default-java make -C jg/gaborator && mkdir -p jni && cp jg/build/precompiled/libjgaborator.so jni/ && jar uf panako.jar jni/libjgaborator.so && ln -s /usr/lib/$(gcc -dumpmachine)/liblmdb.so.0 /usr/local/lib/liblmdb.so
# Download independent of the native toolchain. Reuse wheels across rebuilds.
FROM python AS wheels
RUN pip wheel --wheel-dir /wheels numpy==1.26.4 scipy==1.13.1 numba==0.60.0 kymatio==0.3.0 llvmlite==0.43.0 appdirs==1.4.4 configparser==7.3.0 packaging==26.4
RUN pip wheel --wheel-dir /wheels --index-url https://download.pytorch.org/whl/cpu torch==2.7.1 filelock==4.2.4 fsspec==2026.9.0 jinja2==3.1.6 MarkupSafe==3.0.3 mpmath==1.3.0 networkx==3.7 setuptools==78.1.0 sympy==1.14.0 typing-extensions==4.16.0
FROM system
RUN --mount=type=bind,from=wheels,source=/wheels,target=/wheels pip install --no-index --no-cache-dir --find-links=/wheels numpy scipy numba kymatio torch
COPY --from=native /usr/local/bin/olaf_core /usr/local/bin/
COPY --from=native /opt/lab/panako.jar /opt/lab/
COPY --from=native /opt/lab/ddtw /tmp/ddtw
RUN pip install --no-deps /tmp/ddtw && ln -s /usr/lib/$(gcc -dumpmachine)/liblmdb.so.0 /usr/local/lib/liblmdb.so
ENTRYPOINT ["python","-u","/lab/worker.py"]
