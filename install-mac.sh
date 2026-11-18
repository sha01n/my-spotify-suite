#!/usr/bin/env bash
set -e

echo "=========================================================="
echo " Installing Spotify Visualizer (macOS / Intel & Apple Silicon)"
echo "=========================================================="

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
EXT_SOURCE="$SCRIPT_DIR/extensions/fractal-gamemode.js"

if [ ! -f "$EXT_SOURCE" ]; then
    echo "[ERR] Extension file not found: $EXT_SOURCE"
    exit 1
fi

export PATH="$HOME/.spicetify:/opt/homebrew/bin:/usr/local/bin:$PATH"

# 1. Close Spotify so files are not locked
killall Spotify >/dev/null 2>&1 || true

# 2. Test macOS App Management write permission inside Spotify.app BEFORE touching anything!
SPOTIFY_RES="/Applications/Spotify.app/Contents/Resources"
if [ -d "$SPOTIFY_RES" ]; then
    if ! mkdir -p "$SPOTIFY_RES/.spicetify_perm_test" 2>/dev/null; then
        echo ""
        echo "[BLOCKED BY macOS] Terminal cannot write into /Applications/Spotify.app!"
        echo "Please do these 2 quick steps:"
        echo "  1. Open System Settings -> Privacy & Security -> App Management"
        echo "     (Системные настройки -> Конфиденциальность и безопасность -> Управление приложениями)"
        echo "  2. Enable the toggle for 'Terminal' (Терминал), press Cmd+Q to quit Terminal completely,"
        echo "     reopen Terminal, and re-run:  cd ~/my-spotify-suite && bash install-mac.sh"
        echo ""
        exit 1
    else
        rmdir "$SPOTIFY_RES/.spicetify_perm_test" 2>/dev/null || true
    fi
fi

# 3. Install or upgrade Spicetify CLI (suppress interactive prompts, check version >= 2.46)
if ! command -v spicetify >/dev/null 2>&1; then
    echo "[1/4] Installing latest official Spicetify CLI..."
    curl -fsSL https://raw.githubusercontent.com/spicetify/cli/main/install.sh | sh </dev/null
    export PATH="$HOME/.spicetify:$PATH"
else
    CUR_VER="$(spicetify -v 2>/dev/null || echo '0')"
    echo "[1/4] Current Spicetify version: $CUR_VER"
    if [ "${CUR_VER#2.}" != "$CUR_VER" ] && [ "$(echo "$CUR_VER" | cut -d. -f2)" -lt 46 ] 2>/dev/null; then
        echo "      Upgrading Spicetify CLI to latest..."
        spicetify upgrade || (command -v brew >/dev/null 2>&1 && brew upgrade spicetify-cli) || true
    fi
fi

# 4. Restore previous patch if any, copy extension, and create clean backup
echo "[2/4] Copying fractal-gamemode.js to Spicetify Extensions..."
CONFIG_PATH="$(spicetify -c)"
CONFIG_DIR="$(dirname "$CONFIG_PATH")"
EXT_DIR="$CONFIG_DIR/Extensions"
mkdir -p "$EXT_DIR"
cp -f "$EXT_SOURCE" "$EXT_DIR/fractal-gamemode.js"

echo "[3/4] Restoring clean Spotify state before fresh backup..."
spicetify restore || true

if [ -f "$SPOTIFY_RES/Apps/xpui.spa" ] && [ -d "$SPOTIFY_RES/Apps/xpui" ]; then
    rm -rf "$SPOTIFY_RES/Apps/xpui" "$SPOTIFY_RES/Apps/login" 2>/dev/null || true
fi

if [ -f "$SPOTIFY_RES/Apps/xpui.spa" ]; then
    rm -rf "$CONFIG_DIR/Backup"/* 2>/dev/null || true
fi

echo "[4/4] Configuring and applying Spicetify..."
spicetify config extensions fractal-gamemode.js
if ! spicetify backup apply; then
    echo ""
    echo "[INFO] Backup/apply hit a damaged Spotify.app file (likely from earlier permission error)."
    echo "       Just re-download/reinstall Spotify.app from spotify.com/download (or drag over existing),"
    echo "       then run:  cd ~/my-spotify-suite && bash install-mac.sh"
    exit 1
fi

echo ""
echo "[OK] Done! Spotify on macOS ($(spicetify -v)) now has:"
echo "     - Live Glass Background + Fullscreen Player Dock"
echo "     - Aurora Waves / Liquid Mesh / Lightspeed Stars shaders"
echo "     - Smart 30 FPS limiter (friendly for MacBook i7 thermals & battery)"
