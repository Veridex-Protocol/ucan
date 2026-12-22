#!/bin/sh
# Run from a Git checkout with npm dependencies installed.
set -eu
report=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$report/../.." && pwd)
work=$(mktemp -d)
echo "Working directory $work" >&2
cd "$work"
mkdir vectors source harness
base=6f30b84b08ad360bd16ec6f5c5666dbdf53196f7
git -C "$root" archive -o "$work/source.tar" "$base" interop.ts interop fixtures tests src package.json upstream.ts
tar -xf source.tar -C source
ln -s "$root/node_modules" source/node_modules
for name in delegation invocation; do
  curl --fail --silent --show-error --location --retry 3 "https://raw.githubusercontent.com/ucan-wg/spec/8072f3f23f451eaa1271269fe763aebcf294f4db/fixtures/1.0.0/$name.json" -o "vectors/$name.json"
done
checkout() {
  git init -q "$1"
  git -C "$1" fetch -q --depth=1 "https://github.com/manny-uncharted/$1.git" "$2"
  git -C "$1" checkout -q --detach "$2"
  test "$(git -C "$1" rev-parse HEAD)" = "$2"
}
checkout go-ucan 326d60913f472e2133ac66d0ad17fd831ee62966
checkout rs-ucan 9d124f6a0ae25f57127eb25a56adf03ba237a00c
tar -xf source.tar -C harness
ln -s "$root/node_modules" harness/node_modules
(cd harness && git apply --no-index "$report/harness.patch")
sh source/interop/check.sh "$work/vectors" > baseline.json
(cd harness/interop/rust && cargo test --locked)
(cd harness/interop/go && go test -mod=readonly ./...)
node harness/interop.ts all "$work/vectors" > patched.json
node "$report/compare.mjs" > results.json
diff -u "$report/results.json" results.json
cat results.json
