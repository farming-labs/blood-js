#!/bin/sh
set -eu

# Blood invokes this private compiler driver for every build stage. Its final
# response file includes the object files and the Windows resource, in order.
dir=${0%/*}
ar=${BLOOD_LLVM_BIN:+$BLOOD_LLVM_BIN/}llvm-ar
ld=${BLOOD_LLVM_BIN:+$BLOOD_LLVM_BIN/}ld.lld
case "$BLOOD_JS_ARCH" in
  x64) cpu=x86_64; format=i386pep; base="$BLOOD_WINDOWS_SDK/clang64/lib" ;;
  arm64) cpu=aarch64; format=arm64pe; base="$BLOOD_WINDOWS_SDK/clangarm64/lib" ;;
  *) echo "Expected a Windows x64 or arm64 target." >&2; exit 1 ;;
esac

if [ "${1:-}" = --node-addon ]; then
  output=$2
  implib="$dir/addon.lib"
  mkdir "$dir/objects"
  (cd "$dir/objects" && "$ar" x ../bridge.a)
  set -- "$dir"/objects/* "$dir/addon.obj"
else
  link=no
  next=no
  target=
  output=
  implib=
  objects=
  for arg do
    if [ "$next" = yes ]; then output=$arg; next=no; continue; fi
    case "$arg" in
      -shared) link=yes ;;
      -o) next=yes ;;
      /IMPLIB:*) implib=${arg#/IMPLIB:} ;;
      --target=*) target=${arg#--target=} ;;
      @*) test -z "$objects"; objects="$arg" ;;
    esac
  done
  if [ "$link" = no ]; then exec "$BLOOD_JS_CLANG" "$@"; fi
  if [ "$target" != "$cpu-pc-windows-msvc" ] || [ -z "$objects" ] || [ -z "$output" ] || [ -z "$implib" ]; then
    echo "Expected the Windows target, object list, DLL and import library paths from Blood." >&2
    exit 1
  fi
  # The compiler removes its staging files after linking. Retain only the
  # response file's inputs for the final link against the generated header.
  "$ar" rcs "$dir/bridge.a" "$objects"
  set -- "$objects" "$dir/imports.obj"
fi

exec "$ld" -m "$format" -shared --no-insert-timestamp --exclude-all-symbols \
  -o "$output" --out-implib="$implib" "$base/dllcrt2.o" "$base/crtbegin.o" \
  "$@" "$BLOOD_WINDOWS_SDK/win-$BLOOD_JS_ARCH/node.lib" "$base/libwinpthread.a" \
  "$base/libmingw32.a" "$base/libmingwex.a" "$base/libucrt.a" \
  "$base/clang/23/lib/windows/libclang_rt.builtins-$cpu.a" \
  "$base/libkernel32.a" "$base/libsynchronization.a" "$base/libntdll.a" \
  "$base/libbcrypt.a" "$base/libws2_32.a" "$base/libadvapi32.a" "$base/libuser32.a" "$base/crtend.o"
