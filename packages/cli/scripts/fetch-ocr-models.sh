#!/usr/bin/env bash
# Fetches the PaddleOCR models (PP-OCRv6 small, and PP-OCRv5 for Devanagari and Tamil, Apache-2.0) that Xberg reads
# scanned pages with, pinned by revision and checksum, into <dest> laid out as the Hugging Face cache Xberg looks in.
# About 54 MB.
#   fetch-ocr-models.sh <dest>
set -euo pipefail
dest=$1
repo=xberg-io/paddleocr-onnx-models
rev=bc5ec866cf0e798e667808dfa51b0ba8ad0dafc8
snap="$dest/models--xberg-io--paddleocr-onnx-models/snapshots/$rev"
# From standard input: given a name with a backslash in it, sha256sum marks the sum with one too.
sum() { (sha256sum 2>/dev/null || shasum -a 256) < "$1" | cut -d' ' -f1; }
while read -r sha path; do
  mkdir -p "$snap/$(dirname "$path")"
  [ -f "$snap/$path" ] && [ "$(sum "$snap/$path")" = "$sha" ] && continue
  curl -fsSL --retry 3 -o "$snap/$path" "https://huggingface.co/$repo/resolve/$rev/$path"
  [ "$(sum "$snap/$path")" = "$sha" ] || { echo "checksum mismatch: $path" >&2; exit 1; }
done <<'FILES'
b1a4f07289eda88d29239890b94ea2f9e29f5635a33ff6e165bb1b27dcea25fc v6/det/small/model.onnx
0cc734c53747ea66968d286f6e6597fc1c91df121964ab4be5085c156fcac892 v6/rec/small/model.onnx
b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d v6/rec/small/dict.txt
1090f9f483a115f904beefe04acc9d28edf0c0b7b08cf0dd8d0ea59a9e0f2735 v2/classifiers/PP-LCNet_x1_0_textline_ori.onnx
2e895a63a7e08932c8b7b65d8bdb87f96b6f075a80c329ab98298ea0915ebf85 rec/devanagari/model.onnx
09c7440bfc5477e5c41052304b6b185aff8c4a5e8b2b4c23c1c706f6fe1ee9fc rec/devanagari/dict.txt
1d3dd137f72273e13b03ad30c7abc55494d6aa723b441c21122479c0622105e0 rec/tamil/model.onnx
85b541352ae18dc6ba6d47152d8bf8adff6b0266e605d2eef2990c1bf466117b rec/tamil/dict.txt
FILES
