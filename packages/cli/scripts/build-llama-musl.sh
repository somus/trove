#!/bin/sh
# Builds llama.cpp's server for musl, since llama.cpp publishes none. Run inside an Alpine container:
#   docker run --rm -v "$PWD/out:/out" -v "$PWD/build-llama-musl.sh:/build.sh:ro" alpine:3.22 sh /build.sh <tag>
# Writes /out/llama-<tag>/ laid out as llama.cpp's own Linux archives are: llama-server, its libraries beside it
# (one CPU backend per instruction set, chosen at run time) and LICENSE, plus the C++ and OpenMP runtime. The flags are those of llama.cpp's release
# build, so that the vectors are the ones every other platform makes.
set -eu
tag=$1
apk add --no-cache build-base cmake git linux-headers >/dev/null
git clone --quiet --depth 1 --branch "$tag" https://github.com/ggml-org/llama.cpp /src
cd /src
cmake -B build \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_RPATH='$ORIGIN' \
  -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON \
  -DGGML_BACKEND_DL=ON \
  -DGGML_NATIVE=OFF \
  -DGGML_CPU_ALL_VARIANTS=ON \
  -DLLAMA_BUILD_TESTS=OFF \
  -DLLAMA_BUILD_EXAMPLES=OFF \
  -DLLAMA_CURL=OFF >/dev/null
cmake --build build --config Release -j "$(nproc)" --target llama-server
# The CPU backends are loaded at run time, so nothing links to them and the server target does not build them.
cmake --build build --config Release -j "$(nproc)" 2>&1 | tail -3
mkdir -p "/out/llama-$tag"
cp -a build/bin/llama-server build/bin/*.so* "/out/llama-$tag/"
cp LICENSE "/out/llama-$tag/"
# The other tools' halves are not the server's.
for tool in batched-bench cli completion fit-params perplexity quantize tts; do rm -f "/out/llama-$tag/libllama-$tool-impl.so"; done
# The compiler's runtime, which a bare Alpine does not have. It is found beside the server through its RPATH.
cp -L /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/libgomp.so.1 "/out/llama-$tag/"
# On Linux the container writes as root: hand the files to whoever asked for them.
if [ -n "${OWNER:-}" ]; then chown -R "$OWNER" /out; fi
ls -la "/out/llama-$tag"
