#!/bin/sh
set -eu

# Retain the PIC objects while Blood still owns its temporary response file.
dir=${0%/*}
objects=
target=
link=no
for arg do
  case "$arg" in
    -shared) link=yes ;;
    --target=*) test -z "$target"; target=$arg ;;
    @*) test -z "$objects"; objects=$arg ;;
  esac
done

if [ "$link" = yes ]; then
  if [ "$target" != "--target=aarch64-unknown-linux-android28" ] || [ -z "$objects" ]; then
    echo "Expected Blood's Android ARM64 API 28 target and linker response file." >&2
    exit 1
  fi
  "$BLOOD_JS_NDK_BIN/ld.lld" -m aarch64elf -r "$objects" -o "$dir/bridge.o"
  # The Node adapter supplies Blood's external callbacks at the final link.
  set -- "$@" -Wl,-z,undefs
fi
exec "$BLOOD_JS_NDK_BIN/clang" "$@"
