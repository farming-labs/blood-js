#!/bin/sh
set -eu
BLOOD_WINDOWS_SDK="$(mktemp -d)"
trap 'rm -rf -- "$BLOOD_WINDOWS_SDK"' EXIT
(
  cd "$BLOOD_WINDOWS_SDK"
  while read -r repo sha file; do
    case "$repo" in
      win-*) url=https://nodejs.org/dist/v22.23.5 ;;
      clang*) url=https://repo.msys2.org/mingw ;;
    esac
    mkdir -p "$repo"
    curl --retry 3 --proto '=https' --proto-redir '=https' -fsSL "$url/$repo/$file" -o "$repo/$file"
    printf '%s  %s\n' "$sha" "$repo/$file" | shasum -a 256 -c - >&2
    if [ "$file" != node.lib ]; then
      tar -xf "$repo/$file" "$repo/"
    fi
  done <<'FILES'
clang64 3beee38454e4a2c11856c43b2ad3f932c1580d9d3cea94d895cc1055075bcbac mingw-w64-clang-x86_64-compiler-rt-23.1.8-2-any.pkg.tar.zst
clang64 df01ab25a2989247cd308d5ba9f7a9456b7bad4353fcbbf033339972b5ee3fbd mingw-w64-clang-x86_64-crt-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clang64 9a7df7c1d9cbc364ceb84f0c157f0769f4b51cf1dab40a2bc010fb61d1f7311b mingw-w64-clang-x86_64-headers-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clang64 e24ee23eb633ca08b55fa4d99051b5db3fd68255cde29d61916643ae0ec76314 mingw-w64-clang-x86_64-winpthreads-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clangarm64 09244fc516f19bde607f4c9a0da218cf27bbe12bc40ac498fbb5d54104d0dea5 mingw-w64-clang-aarch64-compiler-rt-23.1.8-2-any.pkg.tar.zst
clangarm64 00b00f9d648a7489830bf9d35392e248e1c6e8c3efd52ca146081b5f963f6133 mingw-w64-clang-aarch64-crt-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clangarm64 b606ff42edcf74181bc22e373f3850b4e80830ed2513c9acdd8f3e513cdfd161 mingw-w64-clang-aarch64-headers-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
clangarm64 808e771aefdda294aaf6e68a62b381dcaf5107ca0d51f36880361bf27f3ac7ce mingw-w64-clang-aarch64-winpthreads-14.0.0.r861.g1ab7bf398-1-any.pkg.tar.zst
win-arm64 5378f5bad777b4929d1cd4f58974e0ef03815ce5c159863f1875c4b434460c27 node.lib
win-x64 c243185f2347870cadb637c909bf123fc703dc65dbfa769b17ec45a4b661d782 node.lib
FILES
)
printf '%s\n' "$BLOOD_WINDOWS_SDK"
trap - EXIT
