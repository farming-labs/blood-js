#!/bin/sh
set -eu

# Keep Blood's compiler invocations intact. At the final link, also combine its
# exact object list into a relocatable input for the standalone Node bundle.
link=no
target=
objects=
for arg do
  case "$arg" in
    -dynamiclib) link=yes ;;
    --target=*) test -z "$target"; target="$arg" ;;
    @*) test -z "$objects"; objects="$arg" ;;
  esac
done
if [ "$link" = yes ]; then
  case "$target" in
    --target=x86_64-apple-macosx*) ;;
    *) echo "Expected an Intel macOS target from Blood." >&2; exit 1 ;;
  esac
  if [ -z "$objects" ]; then
    echo "Expected a linker response file from Blood." >&2
    exit 1
  fi
  dir=${0%/*}
  "$BLOOD_JS_CLANG" "$target" -r -nostdlib -Wl,-fatal_warnings "$objects" -o "$dir/bridge.o"
  printf %s "$target" > "$dir/bridge.target"
  # The Node adapter supplies Blood's external callbacks in the final bundle.
  set -- "$@" -Wl,-undefined,dynamic_lookup
fi
exec "$BLOOD_JS_CLANG" "$@"
