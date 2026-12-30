#!/bin/sh
# Install npm dependencies in the package first. All verification runs offline
# once the two upstream files and toolchain dependencies are available.
set -eu
cd "$(dirname "$0")/.."
if [ "$#" -gt 1 ]; then echo "usage: sh interop/check.sh [fixture-directory]" >&2; exit 2; fi
if [ "$#" = 1 ]; then
  vectors=$1
else
  vectors=$(mktemp -d)
  trap 'rm -f "$vectors/delegation.json" "$vectors/invocation.json"; rmdir "$vectors"' EXIT
  for name in delegation invocation; do
    curl --fail --silent --show-error --retry 3 "https://raw.githubusercontent.com/ucan-wg/spec/8072f3f23f451eaa1271269fe763aebcf294f4db/fixtures/1.0.0/$name.json" -o "$vectors/$name.json"
  done
fi
node scripts/upstream.ts "$vectors" >&2
node scripts/interop.ts all "$vectors"
