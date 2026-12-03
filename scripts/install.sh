#!/usr/bin/env sh
# Standalone cucabot CLI binary installer for macOS and Linux.
# Downloads only the compiled native binary (no Bun or Node runtime required).
set -eu

CLI_NAME="${CUCABOT_CLI_NAME:-cucabot}"
GITHUB_REPO="${CUCABOT_GITHUB_REPO:-Quinntas/cucabot}"
VERSION="${CUCABOT_VERSION:-latest}"
INSTALL_DIR="${CUCABOT_INSTALL_DIR:-$HOME/.local/bin}"

detect_platform() {
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  case "$os" in
    darwin) os="darwin" ;;
    linux) os="linux" ;;
    *)
      printf 'Unsupported operating system: %s\n' "$os" >&2
      exit 1
      ;;
  esac

  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) arch="x64" ;;
    arm64|aarch64) arch="arm64" ;;
    *)
      printf 'Unsupported CPU architecture: %s\n' "$arch" >&2
      exit 1
      ;;
  esac

  printf '%s-%s' "$os" "$arch"
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    printf 'Neither sha256sum nor shasum found; cannot verify checksum.\n' >&2
    exit 1
  fi
}

PLATFORM="$(detect_platform)"
ASSET="${CLI_NAME}-${PLATFORM}"

if [ -n "${CUCABOT_RELEASE_BASE_URL:-}" ]; then
  BASE_URL="${CUCABOT_RELEASE_BASE_URL%/}"
elif [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${GITHUB_REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${GITHUB_REPO}/releases/download/${VERSION}"
fi

mkdir -p "$INSTALL_DIR"
TMP_DIR="$(mktemp -d)"
STAGED_BIN="${INSTALL_DIR}/.${CLI_NAME}.tmp.$$"
trap 'rm -rf "$TMP_DIR"; rm -f "$STAGED_BIN"' EXIT INT TERM

SUMS_TMP="${TMP_DIR}/SHA256SUMS.txt"

printf 'Downloading %s from %s...\n' "$ASSET" "$BASE_URL"
curl -fsSL "${BASE_URL}/${ASSET}" -o "$STAGED_BIN"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "$SUMS_TMP"

EXPECTED_SHA="$(awk -v asset="$ASSET" '$2 == asset { print $1 }' "$SUMS_TMP")"
if [ -z "$EXPECTED_SHA" ]; then
  printf 'Checksum entry for %s not found in SHA256SUMS.txt\n' "$ASSET" >&2
  exit 1
fi

ACTUAL_SHA="$(sha256_file "$STAGED_BIN")"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  printf 'Checksum mismatch for %s\n  expected: %s\n  actual:   %s\n' "$ASSET" "$EXPECTED_SHA" "$ACTUAL_SHA" >&2
  exit 1
fi

chmod +x "$STAGED_BIN"
VERSION_OUT="$("$STAGED_BIN" --version)"

TARGET="${INSTALL_DIR}/${CLI_NAME}"
mv "$STAGED_BIN" "$TARGET"

printf 'Installed %s at %s\n' "$VERSION_OUT" "$TARGET"

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    printf '\nAdd %s to your PATH:\n  export PATH="%s:$PATH"\n' "$INSTALL_DIR" "$INSTALL_DIR"
    ;;
esac

printf 'Next: run "%s login --server https://cucabot.com" or "%s docs".\n' "$CLI_NAME" "$CLI_NAME"
