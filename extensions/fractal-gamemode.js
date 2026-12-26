// NAME: Spotify Aurora, Liquid & Lightspeed Warp Visualizer + CS2 Game Mode
// AUTHOR: Antigravity AI
// DESCRIPTION: Ultra-smooth WebGL visualizers (Aurora Waves, Liquid Mesh, Lightspeed Star Warp) with seamless glass Live BG and Fullscreen Player Dock.

(function SpotifyFractalGameMode() {
    if (!window.Spicetify || !Spicetify.Player || !Spicetify.Platform) {
        setTimeout(SpotifyFractalGameMode, 300);
        return;
    }

    // =========================================================================
    // PLATFORM DETECTION (macOS isolation)
    // =========================================================================
    const IS_MACOS = /Mac|Darwin/i.test(navigator.platform || navigator.userAgent || "")
        || document.documentElement.classList.contains("spotify__os--is-macos");
    if (IS_MACOS && document.body) {
        document.body.classList.add("agy-mac");
    }

    const SUITE_VERSION = "2.6.4";
    const SUITE_REPO_RAW = "https://raw.githubusercontent.com/sha01n/my-spotify-suite/main";

    function compareVersions(a, b) {
        const pa = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0);
        const pb = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
        const len = Math.max(pa.length, pb.length);
        for (let i = 0; i < len; i++) {
            const va = pa[i] || 0;
            const vb = pb[i] || 0;
            if (va > vb) return 1;
            if (va < vb) return -1;
        }
        return 0;
    }

    const CAN_OFFSCREEN_WORKER = !IS_MACOS
        && typeof Worker !== "undefined"
        && typeof Blob !== "undefined"
        && typeof URL !== "undefined"
        && typeof HTMLCanvasElement !== "undefined"
        && typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function";
    let visWorker = null;
    let visWorkerUrl = null;
    let usingWorker = false;
    let fullscreenUiTimer = null;

    // =========================================================================
    // USER CUSTOMIZABLE SETTINGS (PERSISTED IN LOCALSTORAGE)
    // =========================================================================
    const DEFAULT_CONFIG = {
        preset: "zen",          // "zen", "flow", "club", "custom"
        smoothness: 0.94,       // 0.25 .. 0.98
        flowSpeed: 0.55,        // 0.10 .. 2.20
        beatReactivity: 0.55,   // 0.00 .. 1.80
        zoomPulse: 0.12,        // 0.00 .. 1.00
        glowIntensity: 1.00,    // 0.40 .. 1.70
        audioGain: 1.20,        // 0.30 .. 3.00 (sensitivity / digital gain boost)
        fgTransparency: 0.62,   // 0.15 .. 0.92 (Higher = more transparent glass panels)
        bgFpsCap: IS_MACOS ? 30 : 60, // Smooth 60 FPS on Windows desktop GPU, 30 FPS default on macOS
        paletteMode: "auto",    // "auto", "cyber", "aurora", "sunset", "ocean"
        showTrackCard: true,
        autoHideHud: true,
        liveBgEnabled: localStorage.getItem("agy_live_bg") !== "false"
    };

    let savedCfg = {};
    try {
        savedCfg = JSON.parse(localStorage.getItem("agy_vis_config_v6") || localStorage.getItem("agy_vis_config_v5") || "{}");
    } catch (_) {}
    const CFG = Object.assign({}, DEFAULT_CONFIG, savedCfg);
    const maxFps = IS_MACOS ? 60 : 120;
    if (!CFG.bgFpsCap || CFG.bgFpsCap > maxFps) CFG.bgFpsCap = IS_MACOS ? 30 : 60;
    if (CFG.fgTransparency > 0.92) CFG.fgTransparency = 0.62;
    if (!Number.isFinite(CFG.audioGain) || CFG.audioGain < 0.3 || CFG.audioGain > 3.0) CFG.audioGain = 1.20;

    function saveConfig() {
        localStorage.setItem("agy_vis_config_v6", JSON.stringify(CFG));
        localStorage.setItem("agy_live_bg", String(CFG.liveBgEnabled));
    }

    if (!IS_MACOS && !savedCfg.bgFpsV2 && CFG.bgFpsCap <= 30) {
        CFG.bgFpsCap = 60;
        CFG.bgFpsV2 = true;
        saveConfig();
    }

    const PRESETS = {
        zen: {
            smoothness: 0.95,
            flowSpeed: 0.45,
            beatReactivity: 0.45,
            zoomPulse: 0.08,
            glowIntensity: 0.95
        },
        flow: {
            smoothness: 0.88,
            flowSpeed: 0.78,
            beatReactivity: 0.80,
            zoomPulse: 0.20,
            glowIntensity: 1.08
        },
        club: {
            smoothness: 0.72,
            flowSpeed: 1.25,
            beatReactivity: 1.30,
            zoomPulse: 0.50,
            glowIntensity: 1.22
        }
    };

    const FIXED_PALETTES = {
        cyber:  [[0.05, 0.85, 0.95], [0.88, 0.15, 0.92], [0.25, 0.40, 0.98]],
        aurora: [[0.08, 0.92, 0.65], [0.12, 0.58, 0.96], [0.58, 0.22, 0.95]],
        sunset: [[0.98, 0.30, 0.45], [0.96, 0.65, 0.18], [0.58, 0.15, 0.85]],
        ocean:  [[0.05, 0.48, 0.95], [0.06, 0.88, 0.86], [0.20, 0.24, 0.72]]
    };

    // =========================================================================
    // RUNTIME STATE
    // =========================================================================
    localStorage.removeItem("agy_cs2_gamemode");

    const STATE = {
        fullscreenOpen: false,
        liveBgOpen: CFG.liveBgEnabled,
        settingsOpen: false,
        isDraggingSeek: false,
        shaderMode: parseInt(localStorage.getItem("agy_vis_mode") || "2", 10),
        manualGameMode: localStorage.getItem("agy_cs2_manual") === "true",
        gameMode: localStorage.getItem("agy_cs2_manual") === "true",
        cs2Detected: false,
        windowFocused: document.hasFocus ? document.hasFocus() : true,
        audioData: null,
        beats: [],
        segments: [],
        tempo: 120,
        rawBass: 0.0,
        rawMid: 0.0,
        rawHigh: 0.0,
        rawBeat: 0.0,
        bass: 0.0,
        mid: 0.0,
        high: 0.0,
        beatPulse: 0.0,
        phaseTime: 0.0,
        warpPhase: 0.0,
        rotPhase: 0.0,
        lastDrawTime: 0,
        lastStepTime: 0,
        smoothedDt: 1.0 / (IS_MACOS ? 30.0 : 60.0),
        lastBadgeText: "",
        currentCoverHttpUrl: "",
        targetColors: [
            [0.08, 0.92, 0.65],
            [0.12, 0.58, 0.96],
            [0.58, 0.22, 0.95]
        ],
        currentColors: [
            [0.08, 0.92, 0.65],
            [0.12, 0.58, 0.96],
            [0.58, 0.22, 0.95]
        ],
        rafId: null,
        timerId: null,
        hudIdleTimer: null,
        liveAudioTs: 0,
        liveBass: 0,
        liveMid: 0,
        liveHigh: 0,
        liveBeat: 0,
        liveBars: new Float32Array(32),
        bars: new Float32Array(32),
        peaks: new Float32Array(32),
        peakHold: new Float32Array(32),
        peakVel: new Float32Array(32),
        sseConnected: false,
        sseSource: null,
        sseRetryTimer: null,
        sseMsgCount: 0,
        sseWindowStart: 0,
        sseRateHz: 0,
        isPlaying: false,
        lastPlayCheckTs: 0,
        availableUpdate: null,
        updateInProgress: false,
        dismissedUpdateVer: "",
        bonusUnlocked: false
    };

    function getCachedIsPlaying(now) {
        if (!STATE.lastPlayCheckTs || (now - STATE.lastPlayCheckTs) >= 400) {
            STATE.lastPlayCheckTs = now;
            STATE.isPlaying = !!(Spicetify.Player.isPlaying && Spicetify.Player.isPlaying());
        }
        return STATE.isPlaying;
    }

    function stopAudioStream() {
        if (STATE.sseRetryTimer) {
            clearTimeout(STATE.sseRetryTimer);
            STATE.sseRetryTimer = null;
        }
        if (STATE.sseSource) {
            try { STATE.sseSource.close(); } catch (_) {}
            STATE.sseSource = null;
        }
        STATE.sseConnected = false;
    }

    function startAudioStream() {
        if (IS_MACOS || !isAnyVisualActive() || document.hidden) return;
        if (STATE.sseSource) return;
        if (STATE.sseRetryTimer) {
            clearTimeout(STATE.sseRetryTimer);
            STATE.sseRetryTimer = null;
        }
        try {
            const es = new EventSource("http://127.0.0.1:29876/stream");
            STATE.sseSource = es;
            es.onopen = () => {
                STATE.sseConnected = true;
            };
            es.onmessage = (ev) => {
                try {
                    const arr = JSON.parse(ev.data);
                    if (Array.isArray(arr) && arr.length >= 5) {
                        const b = Number(arr[0]);
                        const m = Number(arr[1]);
                        const h = Number(arr[2]);
                        const bt = Number(arr[3]);
                        const cs2 = Number(arr[4]);
                        if (Number.isFinite(b) && Number.isFinite(m) && Number.isFinite(h) && Number.isFinite(bt)) {
                            const nowMs = performance.now();
                            STATE.liveBass = b;
                            STATE.liveMid = m;
                            STATE.liveHigh = h;
                            STATE.liveBeat = bt;
                            STATE.liveAudioTs = nowMs;
                            STATE.sseConnected = true;
                            if (arr.length >= 6 && Array.isArray(arr[5]) && arr[5].length >= 32) {
                                for (let bi = 0; bi < 32; bi++) {
                                    const bv = Number(arr[5][bi]);
                                    STATE.liveBars[bi] = Number.isFinite(bv) ? Math.max(0, Math.min(1, bv * 0.01)) : 0;
                                }
                            }
                            if (!STATE.sseWindowStart) {
                                STATE.sseWindowStart = nowMs;
                                STATE.sseMsgCount = 1;
                            } else {
                                STATE.sseMsgCount++;
                                const span = nowMs - STATE.sseWindowStart;
                                if (span >= 1000) {
                                    STATE.sseRateHz = Number(((STATE.sseMsgCount * 1000) / span).toFixed(1));
                                    STATE.sseWindowStart = nowMs;
                                    STATE.sseMsgCount = 0;
                                }
                            }
                        }
                        if (cs2 === 1 && !STATE.cs2Detected) {
                            STATE.cs2Detected = true;
                            if (!STATE.gameMode) setGameMode(true, "cs2");
                        }
                    }
                } catch (_) {}
            };
            es.onerror = () => {
                if (STATE.sseSource === es) {
                    try { es.close(); } catch (_) {}
                    STATE.sseSource = null;
                }
                STATE.sseConnected = false;
                if (isAnyVisualActive() && !document.hidden && !STATE.sseRetryTimer) {
                    STATE.sseRetryTimer = setTimeout(() => {
                        STATE.sseRetryTimer = null;
                        startAudioStream();
                    }, 4000);
                }
            };
        } catch (_) {
            STATE.sseConnected = false;
        }
    }

    function stopRenderLoop() {
        if (STATE.rafId) {
            cancelAnimationFrame(STATE.rafId);
            STATE.rafId = null;
        }
        if (STATE.timerId) {
            clearTimeout(STATE.timerId);
            STATE.timerId = null;
        }
        stopAudioStream();
    }

    function isAnyVisualActive() {
        return (STATE.fullscreenOpen || STATE.liveBgOpen) && !STATE.gameMode;
    }

    // =========================================================================
    // CSS STYLES (SEAMLESS UNIFIED GLASS + NO CROOKED HEADER/ACTIONBAR BOXES)
    // =========================================================================
    document.getElementById("agy-fractal-gamemode-styles")?.remove();

    const styleEl = document.createElement("style");
    styleEl.id = "agy-fractal-gamemode-styles";
    styleEl.textContent = `
        :root {
            --agy-panel-alpha: 0.38;
            --agy-card-alpha: 0.44;
        }

        /* =====================================================================
           TOPBAR BUTTON GROUP
           ===================================================================== */
        #agy-topbar-wrap {
            display: inline-flex !important;
            align-items: center !important;
            gap: 5px !important;
            margin: 0 8px !important;
            z-index: 9998 !important;
            -webkit-app-region: no-drag !important;
            app-region: no-drag !important;
            pointer-events: auto !important;
            flex-shrink: 0 !important;
        }
        body.agy-fullscreen-open #agy-topbar-wrap {
            display: none !important;
        }
        .agy-btn {
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            gap: 4px !important;
            height: 30px !important;
            padding: 0 11px !important;
            border-radius: 999px !important;
            border: 1px solid rgba(255, 255, 255, 0.18) !important;
            background-color: rgba(18, 18, 28, 0.88) !important;
            color: #ffffff !important;
            font-size: 11.5px !important;
            font-weight: 700 !important;
            cursor: pointer !important;
            -webkit-app-region: no-drag !important;
            app-region: no-drag !important;
            pointer-events: auto !important;
            transition: background-color 0.15s ease, border-color 0.15s ease !important;
            white-space: nowrap !important;
            line-height: 1 !important;
        }
        .agy-btn:hover {
            background-color: rgba(48, 48, 72, 0.95) !important;
            border-color: rgba(255, 255, 255, 0.5) !important;
        }
        .agy-btn.active-livebg {
            background: linear-gradient(135deg, #00c6ff, #0072ff) !important;
            border-color: #80e5ff !important;
        }
        .agy-btn.active-vis {
            background: linear-gradient(135deg, #7928ca, #ff0080) !important;
            border-color: #ff66b2 !important;
        }
        .agy-btn.active-gamemode {
            background: linear-gradient(135deg, #0ba360, #3cba92) !important;
            border-color: #5ffbf1 !important;
        }
        .agy-btn.update-available {
            display: none !important;
            background: linear-gradient(135deg, #00d2ff, #3a7bd5) !important;
            border-color: #8cf3ff !important;
            color: #ffffff !important;
            box-shadow: 0 0 12px rgba(0, 210, 255, 0.45) !important;
        }
        .agy-btn.update-available.visible {
            display: inline-flex !important;
        }
        #agy-update-toast {
            position: fixed;
            bottom: 96px;
            right: 20px;
            width: 340px;
            z-index: 9998;
            background: rgba(12, 14, 24, 0.96);
            border: 1px solid rgba(95, 251, 241, 0.35);
            border-radius: 14px;
            padding: 14px 16px;
            color: #fff;
            box-shadow: 0 16px 42px rgba(0, 0, 0, 0.75);
            display: none;
            flex-direction: column;
            gap: 9px;
            pointer-events: auto !important;
            -webkit-app-region: no-drag !important;
            app-region: no-drag !important;
        }
        #agy-update-toast.open {
            display: flex !important;
        }
        .agy-upd-title {
            font-size: 13.5px;
            font-weight: 800;
            color: #5ffbf1;
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        .agy-upd-notes {
            font-size: 12px;
            line-height: 1.4;
            color: rgba(255, 255, 255, 0.88);
        }
        .agy-upd-actions {
            display: flex;
            gap: 8px;
            margin-top: 2px;
        }
        .agy-upd-primary {
            flex: 1;
            background: linear-gradient(135deg, #00c6ff, #0ba360);
            border: 1px solid rgba(140, 243, 255, 0.55);
            color: #fff;
            border-radius: 9px;
            padding: 7px 12px;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer !important;
        }
        .agy-upd-primary:disabled {
            opacity: 0.65;
            cursor: default !important;
        }
        .agy-upd-secondary {
            background: rgba(255, 255, 255, 0.08);
            border: 1px solid rgba(255, 255, 255, 0.18);
            color: rgba(255, 255, 255, 0.85);
            border-radius: 9px;
            padding: 7px 12px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer !important;
        }
        .agy-st-update-box {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            border-top: 1px solid rgba(255, 255, 255, 0.10);
            padding-top: 10px;
            margin-top: 2px;
            font-size: 11px;
            color: rgba(255, 255, 255, 0.72);
        }
        .agy-st-upd-btn {
            background: rgba(255, 255, 255, 0.09);
            border: 1px solid rgba(255, 255, 255, 0.18);
            color: #fff;
            border-radius: 7px;
            padding: 4px 10px;
            font-size: 11px;
            font-weight: 700;
            cursor: pointer !important;
            white-space: nowrap;
        }
        .agy-st-upd-btn:hover {
            background: rgba(95, 251, 241, 0.18);
            border-color: rgba(95, 251, 241, 0.45);
        }

        /* =====================================================================
           LIVE BACKGROUND MODE (SEAMLESS UNIFIED PANELS + CRISP TEXT CONTRAST)
           ===================================================================== */
        html:has(body.agy-live-bg),
        body.agy-live-bg,
        body.agy-live-bg #main,
        body.agy-live-bg .Root,
        body.agy-live-bg .Root__top-container,
        body.agy-live-bg [data-testid="root"] {
            background-color: transparent !important;
            background-image: none !important;
        }
        body.agy-live-bg #main {
            position: relative !important;
            z-index: 1 !important;
        }

        /* Unified translucent base variables on dark theme containers only */
        body.agy-live-bg,
        body.agy-live-bg .encore-dark-theme,
        body.agy-live-bg .encore-dark-theme.encore-base-set {
            --background-base: rgba(8, 9, 15, var(--agy-panel-alpha, 0.38)) !important;
            --background-highlight: rgba(255, 255, 255, 0.09) !important;
            --background-press: rgba(255, 255, 255, 0.05) !important;
            --background-elevated-base: rgba(16, 17, 28, var(--agy-card-alpha, 0.44)) !important;
            --background-elevated-highlight: rgba(40, 42, 64, 0.52) !important;
            --background-elevated-press: rgba(20, 22, 34, 0.36) !important;
            --background-tinted-base: rgba(255, 255, 255, 0.09) !important;
            --background-tinted-highlight: rgba(255, 255, 255, 0.16) !important;
            --text-subdued: rgba(240, 243, 255, 0.78) !important;
            --spice-main: transparent !important;
            --spice-sidebar: transparent !important;
            --spice-player: transparent !important;
            --spice-card: rgba(16, 17, 28, var(--agy-card-alpha, 0.44)) !important;
            --spice-main-elevated: rgba(16, 17, 28, var(--agy-card-alpha, 0.44)) !important;
            --chevrons-button-backdrop-filter: none !important;
            --user-edit-header-blur: none !important;
        }

        /* PROTECT Spotify Green Play Buttons & White Active Filter Chips! */
        body.agy-live-bg .encore-bright-accent-set,
        body.agy-live-bg .encore-dark-theme .encore-bright-accent-set {
            --background-base: #1ed760 !important;
            --background-highlight: #3be477 !important;
            --background-press: #1abc54 !important;
            --background-elevated-base: #3be477 !important;
            color: #000000 !important;
        }
        body.agy-live-bg .encore-inverted-light-set,
        body.agy-live-bg .encore-dark-theme .encore-inverted-light-set,
        body.agy-live-bg .encore-light-theme {
            --background-base: #ffffff !important;
            --background-highlight: #f0f0f0 !important;
            --background-press: #c7c7c7 !important;
            --background-elevated-base: #ffffff !important;
            color: #000000 !important;
        }
        body.agy-live-bg .encore-over-media-set,
        body.agy-live-bg .encore-dark-theme .encore-over-media-set {
            --background-base: rgba(0, 0, 0, 0.68) !important;
            --background-highlight: rgba(0, 0, 0, 0.80) !important;
        }

        /* UNIFIED GLASS FOR MAIN PANELS (one smooth layer per panel, no stacked/crooked overlaps!) */
        body.agy-live-bg .Root__main-view,
        body.agy-live-bg .Root__nav-bar,
        body.agy-live-bg .Root__right-sidebar,
        body.agy-live-bg [data-agy-glass="panel"] {
            background-color: rgba(8, 9, 15, var(--agy-panel-alpha, 0.38)) !important;
            background-image: none !important;
        }

        /* Make inner scroll wrappers & page sections completely transparent so opacity NEVER stacks into horizontal bands! */
        body.agy-live-bg .Root__main-view > *,
        body.agy-live-bg .Root__nav-bar > *,
        body.agy-live-bg .Root__right-sidebar > *,
        body.agy-live-bg .Root__right-sidebar-peek,
        body.agy-live-bg #Desktop_PanelContainer_Id,
        body.agy-live-bg [data-npv-root],
        body.agy-live-bg .vVF0gCDG9l8RCOK3_2kw,
        body.agy-live-bg .main-nowPlayingView-contentWrapper,
        body.agy-live-bg .main-yourLibraryX-libraryContainer,
        body.agy-live-bg .main-yourLibraryX-library,
        body.agy-live-bg [data-agy-glass="transparent"],
        body.agy-live-bg .main-view-container,
        body.agy-live-bg .main-view-container__scroll-node,
        body.agy-live-bg .main-view-container__scroll-node-child,
        body.agy-live-bg [data-overlayscrollbars-viewport],
        body.agy-live-bg main,
        body.agy-live-bg .main-home-home,
        body.agy-live-bg .playlist-playlist-page,
        body.agy-live-bg .playlist-playlist-playlist,
        body.agy-live-bg .playlist-playlist-playlistContent,
        body.agy-live-bg .I5gPGkX7nJaKDMRuOyf2,
        body.agy-live-bg .u9i__FHAyXJecXMPsrLQ,
        body.agy-live-bg .GECIboaMmkIqHDKwQ3vR,
        body.agy-live-bg .z0ow24AABLbFsQt7mYDF,
        body.agy-live-bg .ErNDIeqOIhQ9kGfrxqS_,
        body.agy-live-bg .Root__now-playing-bar,
        body.agy-live-bg footer {
            --background-base: transparent !important;
            background-color: transparent !important;
        }

        /* Re-protect buttons/chips inside main, right sidebar & nav bar after clearing --background-base on inner sections */
        body.agy-live-bg main .encore-bright-accent-set,
        body.agy-live-bg .Root__right-sidebar .encore-bright-accent-set,
        body.agy-live-bg .Root__nav-bar .encore-bright-accent-set {
            --background-base: #1ed760 !important;
            --background-highlight: #3be477 !important;
            --background-press: #1abc54 !important;
            color: #000000 !important;
        }
        body.agy-live-bg main .encore-inverted-light-set,
        body.agy-live-bg .Root__right-sidebar .encore-inverted-light-set,
        body.agy-live-bg .Root__nav-bar .encore-inverted-light-set {
            --background-base: #ffffff !important;
            --background-highlight: #f0f0f0 !important;
            --background-press: #c7c7c7 !important;
            color: #000000 !important;
        }
        body.agy-live-bg main .encore-over-media-set,
        body.agy-live-bg .Root__right-sidebar .encore-over-media-set,
        body.agy-live-bg .Root__nav-bar .encore-over-media-set {
            --background-base: rgba(0, 0, 0, 0.68) !important;
        }
        body.agy-live-bg .Root__right-sidebar .main-nowPlayingView-section,
        body.agy-live-bg [data-testid="lyrics-npv-section"] {
            background-color: rgba(14, 15, 26, var(--agy-card-alpha, 0.44)) !important;
            border: 1px solid rgba(255, 255, 255, 0.09) !important;
        }
        body.agy-live-bg .vVF0gCDG9l8RCOK3_2kw:after,
        body.agy-live-bg .Dm_tXf4_OMK2m7UbfxgV.i7X8RVjZPy66Kx0dUHIK:before {
            display: none !important;
            box-shadow: none !important;
            background: transparent !important;
        }

        /* COMPLETELY ELIMINATE THE CROOKED HORIZONTAL GRADIENT BANDS IN ARTIST/PLAYLISTS/HOME */
        body.agy-live-bg .main-entityHeader-backgroundColor,
        body.agy-live-bg .main-entityHeader-backgroundColor[data-seamless-gradient],
        body.agy-live-bg .main-entityHeader-overlay,
        body.agy-live-bg .main-actionBarBackground-background,
        body.agy-live-bg .playlist-playlist-actionBarBackground-background,
        body.agy-live-bg .playlist-playlist-actionBarBackground-background[data-seamless-gradient],
        body.agy-live-bg .qX9fArJh2KKOBVrXzuuH,
        body.agy-live-bg .main-home-homeHeader,
        body.agy-live-bg .main-topBar-mixingBackground,
        body.agy-live-bg .main-topBar-mixingBackground:after,
        body.agy-live-bg .playlist-playlist-mixingBackground {
            opacity: 0 !important;
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
            pointer-events: none !important;
        }

        /* Hide glaring solid-color Radio / Pickasso playlist hero banners while keeping Artist hero photos (OG Buda, etc.) intact */
        body.agy-live-bg.agy-playlist-page .MlWLm9_5qALi6Ay0_OCr,
        body.agy-live-bg.agy-playlist-page .FNyVAJwiyJvKSs7fgcmI,
        body.agy-live-bg [data-testid="background-image"][style*="pickasso"],
        body.agy-live-bg [data-testid="background-image"][style*="seed-mix"] {
            display: none !important;
            opacity: 0 !important;
            background-image: none !important;
        }

        /* Smoothly fade the bottom of Artist hero banners (.under-main-view / .MlWLm9_5qALi6Ay0_OCr / .FNyVAJwiyJvKSs7fgcmI) & hide 40vh scroll curtain! */
        body.agy-live-bg .under-main-view,
        body.agy-live-bg .MlWLm9_5qALi6Ay0_OCr,
        body.agy-live-bg .FNyVAJwiyJvKSs7fgcmI,
        body.agy-live-bg .rYVDSuYxVcgAONzJGphz,
        body.agy-live-bg .WAmvjaMK2oaiwwuJvjpC {
            -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 68%, transparent 100%) !important;
            mask-image: linear-gradient(to bottom, #000 0%, #000 68%, transparent 100%) !important;
            background: transparent !important;
            background-color: transparent !important;
        }
        /* Hide Spotify's opaque #121212 scroll-fade curtain (824.css) that painted a 40vh grey rectangle over scrolled artist content */
        body.agy-live-bg .venMPE3QitySGonlITLf,
        body.agy-live-bg .venMPE3QitySGonlITLf:after,
        body.agy-live-bg .AE3dcjFNJ9068_vrnLB6,
        body.agy-live-bg .AE3dcjFNJ9068_vrnLB6:after,
        body.agy-live-bg .P1kwly6O5plr1VQVdOLV,
        body.agy-live-bg [data-testid="overscroll-background"] {
            display: none !important;
            opacity: 0 !important;
            background: transparent !important;
        }
        /* Fade Artist hero photo cleanly to transparent using Spotify's own --scroll variable as user scrolls down */
        body.agy-live-bg .b7x0AwQ51vLACMAHB71B,
        body.agy-live-bg .L0UgUY1nWxdZ3XyrJNMt {
            opacity: clamp(0, calc(1 - var(--scroll, 0) * 1.4), 1) !important;
        }

        /* Sticky Topbar on scroll ("▶ OG Buda" / Playlist title): make topbar solid dark immediately when title fades in so tracks NEVER overlap! */
        body.agy-live-bg .main-topBar-background,
        body.agy-live-bg .main-topBar-overlay,
        body.agy-live-bg .artist-artistDiscography-topBar.artist-artistDiscography-topBarScrolled,
        body.agy-live-bg .main-topBar-container:has(.main-entityHeader-topbarContentFadeIn) .main-topBar-background {
            background: rgba(10, 11, 18, 0.95) !important;
            background-color: rgba(10, 11, 18, 0.95) !important;
            background-image: none !important;
        }
        body.agy-live-bg .main-topBar-container:has(.main-entityHeader-topbarContentFadeIn) .main-topBar-background {
            opacity: 1 !important;
        }
        body.agy-live-bg .main-topBar-background:after {
            display: none !important;
        }

        /* Remove the crooked top edge gradient fade / mask seam & sticky header box shadow */
        body.agy-live-bg [data-overlayscrollbars-viewport] {
            -webkit-mask-image: none !important;
            mask-image: none !important;
        }
        body.agy-live-bg .main-trackList-trackListHeader,
        body.agy-live-bg [class*="table-header-cell"] {
            background: transparent !important;
            background-color: transparent !important;
            box-shadow: none !important;
        }
        body.agy-live-bg .main-trackList-trackListHeaderRow {
            border-bottom: 1px solid rgba(255, 255, 255, 0.14) !important;
        }

        /* Crisp legible typography over bright animated backgrounds */
        body.agy-live-bg .main-trackList-trackListRow,
        body.agy-live-bg .main-entityHeader-headerText,
        body.agy-live-bg .main-view-container h1,
        body.agy-live-bg .main-view-container h2 {
            text-shadow: 0 1px 6px rgba(0, 0, 0, 0.65) !important;
        }
        body.agy-live-bg .main-trackList-trackListRow:hover {
            background-color: rgba(255, 255, 255, 0.08) !important;
            border-radius: 6px !important;
        }

        /* Translucent frosted cards around album covers (GPU-cheap, zero blur lag) */
        body.agy-live-bg .main-card-card,
        body.agy-live-bg [data-encore-id="card"],
        body.agy-live-bg .view-homeShortcutsGrid-shortcut {
            background-color: rgba(14, 15, 26, var(--agy-card-alpha, 0.44)) !important;
            border: 1px solid rgba(255, 255, 255, 0.09) !important;
        }
        body.agy-live-bg .main-card-card:hover,
        body.agy-live-bg [data-encore-id="card"]:hover,
        body.agy-live-bg .view-homeShortcutsGrid-shortcut:hover {
            background-color: rgba(34, 36, 56, 0.62) !important;
            border-color: rgba(255, 255, 255, 0.25) !important;
        }

        /* FLOATING DROPDOWNS, SEARCH POPUP, CONTEXT MENUS & MODALS (DEEP DARK FOR CRISP READABILITY!) */
        /* Pass solid dark theme variables into search wrapper WITHOUT giving the 398px outer wrapper a mismatched box */
        body.agy-live-bg #search-dropdown,
        body.agy-live-bg [id*="search-dropdown"],
        body.agy-live-bg [data-testid="search-dropdown"],
        body.agy-live-bg [data-testid="recent-searches"],
        body.agy-live-bg .qGPO5O89umT0jc_uov5X {
            --background-base: rgba(12, 13, 21, 0.96) !important;
            --background-elevated-base: rgba(14, 15, 24, 0.97) !important;
            --background-highlight: rgba(255, 255, 255, 0.12) !important;
            --background-elevated-highlight: rgba(14, 15, 24, 0.97) !important;
            --text-subdued: rgba(235, 240, 255, 0.82) !important;
            --spice-card: rgba(14, 15, 24, 0.97) !important;
            --spice-main-elevated: rgba(14, 15, 24, 0.97) !important;
            background: transparent !important;
            background-color: transparent !important;
            border: none !important;
            box-shadow: none !important;
        }
        /* Style the ACTUAL inner card container (#search-dropdown > div / .ATzSlFakPhgCcp6m2wgQ) + menus/modals (NO backdrop-filter blur -> zero hover lag!) */
        body.agy-live-bg #search-dropdown > div,
        body.agy-live-bg [data-testid="search-dropdown"] > div,
        body.agy-live-bg [data-testid="recent-searches"] > div,
        body.agy-live-bg .ATzSlFakPhgCcp6m2wgQ,
        body.agy-live-bg #context-menu,
        body.agy-live-bg [data-testid="context-menu"],
        body.agy-live-bg [role="menu"],
        body.agy-live-bg [role="dialog"],
        body.agy-live-bg .ReactModalPortal > div {
            --background-base: rgba(12, 13, 21, 0.97) !important;
            --background-elevated-base: rgba(14, 15, 24, 0.98) !important;
            --background-highlight: rgba(255, 255, 255, 0.12) !important;
            --background-elevated-highlight: rgba(255, 255, 255, 0.14) !important;
            --text-subdued: rgba(235, 240, 255, 0.82) !important;
            --spice-card: rgba(14, 15, 24, 0.98) !important;
            --spice-main-elevated: rgba(14, 15, 24, 0.98) !important;
            background: rgba(12, 13, 21, 0.96) !important;
            background-color: rgba(12, 13, 21, 0.96) !important;
            border: 1px solid rgba(255, 255, 255, 0.14) !important;
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.82) !important;
        }
        /* Keep hover tooltips lightweight (zero blur / zero heavy shadow / zero fade animation) so Play-button hover never stutters */
        body.agy-live-bg .tippy-box,
        body.agy-live-bg .main-contextMenu-tippy,
        body.agy-live-bg [role="tooltip"],
        body.agy-live-bg [data-floating-ui-portal] > div {
            --background-elevated-base: rgba(16, 17, 26, 0.97) !important;
            --background-base: rgba(16, 17, 26, 0.97) !important;
            animation: none !important;
            transition: none !important;
            box-shadow: 0 4px 14px rgba(0, 0, 0, 0.55) !important;
        }
        /* Isolate card hover style/layout recalculations inside main view */
        body.agy-live-bg .Root__main-view {
            contain: layout style !important;
        }
        /* Prevent Spotify 1.3.14+ backdrop-filter (grayscale/blur) from forcing expensive GPU readbacks over Live BG */
        body.agy-live-bg .Root__main-view header,
        body.agy-live-bg .Root__main-view section,
        body.agy-live-bg .Root__nav-bar button,
        body.agy-live-bg [style*="backdrop-filter"] {
            -webkit-backdrop-filter: none !important;
            backdrop-filter: none !important;
        }
        body.agy-live-bg #search-dropdown [role="row"]:hover,
        body.agy-live-bg #search-dropdown [aria-selected="true"],
        body.agy-live-bg [data-testid="search-dropdown"] [role="row"]:hover,
        body.agy-live-bg [role="listbox"] [role="option"]:hover {
            background-color: rgba(255, 255, 255, 0.11) !important;
            border-radius: 6px !important;
        }

        /* LYRICS VIEW & CINEMA NOW-PLAYING / LYRICS (TRANSPARENT GLASS + ZERO BLUE BOX OR RIGHT SEAM!) */
        body.agy-live-bg [style*="--lyrics-color-background"],
        body.agy-live-bg [style*="--cinema-mode-bg-color-from"],
        body.agy-live-bg .wYWhVPZoG93lR7ogMIug,
        body.agy-live-bg .NknVk8hYvXI6ovbE8Zj0,
        body.agy-live-bg .lyrics-lyrics-container,
        body.agy-live-bg .main-lyricsCinema-container,
        body.agy-live-bg [data-testid="fullscreen-lyric"] {
            --lyrics-color-background: transparent !important;
            --lyrics-color-active: #ffffff !important;
            --lyrics-color-inactive: rgba(255, 255, 255, 0.52) !important;
            --lyrics-color-passed: rgba(255, 255, 255, 0.42) !important;
            --lyrics-color-messaging: rgba(255, 255, 255, 0.82) !important;
            --cinema-mode-bg-color-from: transparent !important;
            --cinema-mode-bg-color-to: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
        }
        body.agy-live-bg .Ii0P5lvVrAzHgsutQTVz,
        body.agy-live-bg .f5IimFOcWI6VZcJ1ilua {
            opacity: 0 !important;
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
            pointer-events: none !important;
        }
        body.agy-live-bg .u4PjicuGRiEreoWYhnTT {
            background-color: transparent !important;
        }
        body.agy-live-bg .Root__cinema-view,
        body.agy-live-bg .Root__lyrics-cinema,
        body.agy-live-bg .wtCMUhX_QmNKSCghbq4h,
        body.agy-live-bg .bqyjjRCBJEN5LJ13mPoV {
            --cinema-mode-bg-color-from: transparent !important;
            --cinema-mode-bg-color-to: transparent !important;
            outline: none !important;
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
        }
        /* Single unified glass scrim for Cinema NowPlaying & Cinema Lyrics (covers full screen without seams) */
        body.agy-live-bg .wtCMUhX_QmNKSCghbq4h,
        body.agy-live-bg .bqyjjRCBJEN5LJ13mPoV.aQaxpTyx7ikw49R57CS3,
        body.agy-live-bg.agy-cinema-lyrics .Root__lyrics-cinema {
            background-color: rgba(8, 9, 15, var(--agy-panel-alpha, 0.38)) !important;
            border-radius: 8px !important;
        }
        /* Prevent .Root__right-sidebar / .Root__main-view / .Root__nav-bar underneath Cinema from creating a 312px dark vertical band on the right */
        body.agy-live-bg.agy-cinema-active .Root__main-view,
        body.agy-live-bg.agy-cinema-active .Root__nav-bar,
        html:not([data-right-sidebar-open-postEnter]):not([data-right-sidebar-open-duringEnter]) body.agy-live-bg.agy-cinema-active .Root__top-container:not([data-right-sidebar-open-postEnter]):not([data-right-sidebar-open-duringEnter]) .Root__right-sidebar {
            opacity: 0 !important;
            visibility: hidden !important;
            background: transparent !important;
            pointer-events: none !important;
        }
        /* Whenever Cinema spans full width over the right sidebar, hide .Root__right-sidebar unconditionally so zero vertical seam appears */
        body.agy-live-bg.agy-cinema-fullwidth .Root__right-sidebar,
        body.agy-live-bg.agy-cinema-fullwidth .Root__main-view,
        body.agy-live-bg.agy-cinema-fullwidth .Root__nav-bar {
            opacity: 0 !important;
            visibility: hidden !important;
            background: transparent !important;
            pointer-events: none !important;
        }
        body.agy-live-bg .NknVk8hYvXI6ovbE8Zj0.YWvtYcp4OVsd4WMPoZOq,
        body.agy-live-bg .J58r1nzcj4ASPsC_2MON,
        body.agy-live-bg .pDYh0zFb7QjZraY2dACF {
            background-color: rgba(14, 15, 26, var(--agy-card-alpha, 0.44)) !important;
            border: 1px solid rgba(255, 255, 255, 0.09) !important;
        }
        body.agy-live-bg .u42Yq3ZaAiFZXbkvIpwy .z5jGVvMKwt3RUCcmlwby:after {
            display: none !important;
            background: none !important;
        }
        body.agy-live-bg .J4_kkGYm5hjbZlztykxr,
        body.agy-live-bg .wYWhVPZoG93lR7ogMIug {
            text-shadow: 0 2px 10px rgba(0, 0, 0, 0.72) !important;
        }

        /* =====================================================================
           MACOS (xpui 1.3.9.x) SPECIFIC FIXES — WINDOWS REMAINS UNTOUCHED
           ===================================================================== */
        /* Prevent centered position:absolute search bar from overlapping #agy-topbar-wrap on MacBook widths */
        body.agy-mac #global-nav-bar .gfH6yDykeeiL1y60Qzof {
            position: relative !important;
            left: auto !important;
            right: auto !important;
            flex: 1 1 180px !important;
            min-width: 0 !important;
            width: auto !important;
            margin: 0 8px !important;
        }
        body.agy-mac #global-nav-bar .q6Ktr6tnG7LD6lULs88i {
            width: 100% !important;
            min-width: 140px !important;
            max-width: 480px !important;
        }
        body.agy-mac #global-nav-bar .main-globalNav-contentRight {
            flex-shrink: 0 !important;
            align-items: center !important;
            gap: 8px !important;
            -webkit-app-region: no-drag !important;
        }
        body.agy-mac #agy-topbar-wrap {
            margin: 0 2px !important;
            gap: 4px !important;
        }
        body.agy-mac .agy-btn {
            height: 28px !important;
            padding: 0 9px !important;
            font-size: 11px !important;
        }

        /* Preserve opaque --spice-sidebar on macOS so mask-image (NPV lyrics, chips, Jam) & badges never vanish */
        html:has(body.agy-mac.agy-live-bg) {
            background-color: transparent !important;
            background-image: none !important;
        }
        body.agy-mac.agy-live-bg,
        body.agy-mac.agy-live-bg .encore-dark-theme,
        body.agy-mac.agy-live-bg .encore-dark-theme.encore-base-set {
            --spice-sidebar: #0b0c12 !important;
        }
        body.agy-mac.agy-live-bg .PbMBx95owTmQYYdfnp3j,
        body.agy-mac.agy-live-bg #global-nav-bar,
        body.agy-mac.agy-live-bg .EmXZMILXH0bP7U461Va6,
        body.agy-mac.agy-live-bg .G0r21Xb5HbCgpzJwqiev,
        body.agy-mac.agy-live-bg .G0r21Xb5HbCgpzJwqiev > *,
        body.agy-mac.agy-live-bg .Kx94YQtiJNrpz28E0OS4,
        body.agy-mac.agy-live-bg .Kx94YQtiJNrpz28E0OS4 > *,
        body.agy-mac.agy-live-bg .FXwSI5hLW1jmATuS2by2 {
            background-color: transparent !important;
            background-image: none !important;
        }

        /* Single unified glass scrim for macOS Left Sidebar, Main View & Right Sidebar */
        body.agy-mac.agy-live-bg #Desktop_LeftSidebar_Id,
        body.agy-mac.agy-live-bg .nWqHVdNL4CdxyvxYNFI8,
        body.agy-mac.agy-live-bg #main-view,
        body.agy-mac.agy-live-bg .BPRPH_jrStQIw2m2qfDl,
        body.agy-mac.agy-live-bg .dMf_PkfPVTEuSmc11MZp {
            background-color: rgba(8, 9, 15, var(--agy-panel-alpha, 0.38)) !important;
            background-image: none !important;
            border-radius: 8px !important;
        }
        /* Keep inner wrappers transparent so glass opacity never doubles or triples up */
        body.agy-mac.agy-live-bg .Root__right-sidebar-peek,
        body.agy-mac.agy-live-bg #Desktop_LeftSidebar_Id > *,
        body.agy-mac.agy-live-bg #main-view > *,
        body.agy-mac.agy-live-bg .yAneh8mS1FolwrgwEr9D,
        body.agy-mac.agy-live-bg .z6ZLhF0EmhEF2bN197k5,
        body.agy-mac.agy-live-bg .dbCEqrgHDm7nCSa9z4wx,
        body.agy-mac.agy-live-bg .i5UqOWvaBT2XW_amYv2y,
        body.agy-mac.agy-live-bg .JoXo3fH4qdbKl74YIlKM,
        body.agy-mac.agy-live-bg .playlist-playlist-concertsFooter,
        body.agy-mac.agy-live-bg .DHp5ZkYZOYXiNcykkySI,
        body.agy-mac.agy-live-bg .OKnkskaEuNsndO4Y6zBT,
        body.agy-mac.agy-live-bg .Dshb3JEkfFYLm4anAnDG,
        body.agy-mac.agy-live-bg .F0SGXMDOeKDdviQXjpkM,
        body.agy-mac.agy-live-bg .a9jaTL0VcuETa_Z2hzpj,
        body.agy-mac.agy-live-bg .PI1Q5wXgEA1A_cwge9uW,
        body.agy-mac.agy-live-bg .zd3Ir_sxPGuZ1SBd6hIZ,
        body.agy-mac.agy-live-bg .WQqBmT4BARiJmNZ_WLVl,
        body.agy-mac.agy-live-bg .main-view-container__mh-footer-container,
        body.agy-mac.agy-live-bg .oXFJQS5H70WRNq_GE2xt,
        body.agy-mac.agy-live-bg .YfEer99mHkr5fSkfhmXA,
        body.agy-mac.agy-live-bg #Desktop_PanelContainer_Id,
        body.agy-mac.agy-live-bg .SwoI_U_X4O3wXD7db3su,
        body.agy-mac.agy-live-bg .SwoI_U_X4O3wXD7db3su:before,
        body.agy-mac.agy-live-bg [data-npv-root],
        body.agy-mac.agy-live-bg .hMmF6IL0WDN29KL01IzB,
        body.agy-mac.agy-live-bg .L7axY6UmnjtUGsVK5bn0,
        body.agy-mac.agy-live-bg .eOpL_ILvv_x_fGyC9AqU,
        body.agy-mac.agy-live-bg .FLVv_OOACJfq2QXM9lM7,
        body.agy-mac.agy-live-bg .QYUSmNvwjiwG7ViRn5mN.WIXLRqkC7_2cQAH9Ute4:before {
            background-color: transparent !important;
            background-image: none !important;
        }

        /* Eliminate crooked horizontal rectangles, header gradients & sticky tracklist shadow on macOS */
        body.agy-mac.agy-live-bg .h1AjDPMDbQn9UTUl6owY,
        body.agy-mac.agy-live-bg .FBhDTxAzWggCUgjJluMU,
        body.agy-mac.agy-live-bg .N6W22Ky7W6I93tr3vrqE,
        body.agy-mac.agy-live-bg .fiSCuGh0nrxciCHzFnDV,
        body.agy-mac.agy-live-bg .L6jejehCdPRd1P_eTUP4,
        body.agy-mac.agy-live-bg [data-testid="overscroll-background"],
        body.agy-mac.agy-live-bg .A0hGajCN2_Y1J_AjxSJh,
        body.agy-mac.agy-live-bg .JAqFwQzhVsvnypqQ62UZ,
        body.agy-mac.agy-live-bg .JAqFwQzhVsvnypqQ62UZ:after,
        body.agy-mac.agy-live-bg .BdIn51j4LL1yhShvJJgr,
        body.agy-mac.agy-live-bg .BdIn51j4LL1yhShvJJgr:after,
        body.agy-mac.agy-live-bg .T2XRKvkWneSSMSOCEo40,
        body.agy-mac.agy-live-bg .rRzDzkFoPB1jsHaUjsDT,
        body.agy-mac.agy-live-bg .LqifU3F9omKgKDwuq0OS,
        body.agy-mac.agy-live-bg .DaFzhRDyNpM9dr4DBTM9,
        body.agy-mac.agy-live-bg .Pi4qLQG4XYf18dR8XDGr,
        body.agy-mac.agy-live-bg .zi6RmqyvWkAXQRvZQrty,
        body.agy-mac.agy-live-bg ._RX6Cm0oNIzMrjxAwBeJ:after,
        body.agy-mac.agy-live-bg .IZ6l0I0y06Jg0NsobQR9:before,
        body.agy-mac.agy-live-bg .IZ6l0I0y06Jg0NsobQR9:after,
        body.agy-mac.agy-live-bg .jIvhBdRKJMvoeqt3ggA4.P5ieHjDM1ekVDltwQ27c:after {
            opacity: 0 !important;
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
            pointer-events: none !important;
        }
        body.agy-mac.agy-live-bg .hSRNeGZLrNvceg6eQQyQ.cpXIHirTYFnapjg6LvR3 {
            background: transparent !important;
            background-color: transparent !important;
            box-shadow: none !important;
        }

        /* macOS NowPlayingView cards & NPV Lyrics card (keep mask readable!) */
        body.agy-mac.agy-live-bg .VlCsUqwboi3b9EP1nuFM,
        body.agy-mac.agy-live-bg .uE2vYh_p01JgcM66hLdA,
        body.agy-mac.agy-live-bg .nmEvS3U1qfO4Atlf9o6O,
        body.agy-mac.agy-live-bg [data-testid="lyrics-npv-section"],
        body.agy-mac.agy-live-bg .DR40wFCkq02MAMDVavbQ.MVSP1_LOd8odRVo7IYgY {
            background-color: rgba(14, 15, 26, var(--agy-card-alpha, 0.44)) !important;
            border: 1px solid rgba(255, 255, 255, 0.09) !important;
        }
        body.agy-mac.agy-live-bg .DR40wFCkq02MAMDVavbQ .FOuUnTRQ4vzmdpbFOSWp {
            -webkit-mask-image: linear-gradient(#0000 0 16px, #000 24px calc(100% - 64px), #0000 calc(100% - 16px) 100%) !important;
            mask-image: linear-gradient(#0000 0 16px, #000 24px calc(100% - 64px), #0000 calc(100% - 16px) 100%) !important;
        }

        /* macOS Search Dropdown, Context Menus & Dialogs */
        body.agy-mac.agy-live-bg .dz3ZHUphtOgbarQOZrl8 {
            --background-base: rgba(12, 13, 21, 0.96) !important;
            --background-elevated-base: rgba(14, 15, 24, 0.97) !important;
            --background-highlight: rgba(255, 255, 255, 0.12) !important;
            --background-elevated-highlight: rgba(14, 15, 24, 0.97) !important;
            --text-subdued: rgba(235, 240, 255, 0.82) !important;
            --spice-card: rgba(14, 15, 24, 0.97) !important;
            --spice-main-elevated: rgba(14, 15, 24, 0.97) !important;
            background: transparent !important;
            background-color: transparent !important;
            border: none !important;
            box-shadow: none !important;
        }
        body.agy-mac.agy-live-bg .HrbnNN7vkqezs06y4T6p,
        body.agy-mac.agy-live-bg .main-contextMenu-menu,
        body.agy-mac.agy-live-bg .WGSCQk0KY2sMEgwUNJLG,
        body.agy-mac.agy-live-bg .svkwA2IlmQCImZKANrdx,
        body.agy-mac.agy-live-bg .IdSBvPRlGUkiBvoC79fs {
            --background-base: rgba(12, 13, 21, 0.96) !important;
            --background-elevated-base: rgba(14, 15, 24, 0.97) !important;
            --background-highlight: rgba(255, 255, 255, 0.12) !important;
            --background-elevated-highlight: rgba(255, 255, 255, 0.14) !important;
            --text-subdued: rgba(235, 240, 255, 0.82) !important;
            --spice-card: rgba(14, 15, 24, 0.97) !important;
            --spice-main-elevated: rgba(14, 15, 24, 0.97) !important;
            background: rgba(12, 13, 21, 0.96) !important;
            background-color: rgba(12, 13, 21, 0.96) !important;
            border: 1px solid rgba(255, 255, 255, 0.14) !important;
            box-shadow: 0 22px 54px rgba(0, 0, 0, 0.92) !important;
        }

        /* macOS Artist hero banner fade & sticky topbar on scroll */
        body.agy-mac.agy-live-bg .rNhPk8iGmvxkU82dVG3J,
        body.agy-mac.agy-live-bg .KDVkixMAK9txuq4yFcRO {
            -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 68%, transparent 100%) !important;
            mask-image: linear-gradient(to bottom, #000 0%, #000 68%, transparent 100%) !important;
            background: transparent !important;
            background-color: transparent !important;
        }
        body.agy-mac.agy-live-bg .dQUQlg5MGwsvDM_9zhO4,
        body.agy-mac.agy-live-bg .zQc1cxWaIYDl5ivZUhjg {
            opacity: clamp(0, calc(1 - var(--scroll, 0) * 1.4), 1) !important;
        }
        body.agy-mac.agy-live-bg .main-topBar-container:has(.IT9_PsT7NvgOqEQjYkPs) .main-topBar-background {
            background: rgba(10, 11, 18, 0.95) !important;
            background-color: rgba(10, 11, 18, 0.95) !important;
            background-image: none !important;
            opacity: 1 !important;
        }

        /* macOS Lyrics View & Cinema Mode (zero colored overlays, black outline, or right-sidebar seam) */
        body.agy-mac.agy-live-bg .bm5I7yGVN8NXt6vH9eiC,
        body.agy-mac.agy-live-bg .EW7K4621fZWOFX6wdnFp,
        body.agy-mac.agy-live-bg .DR40wFCkq02MAMDVavbQ,
        body.agy-mac.agy-live-bg .MVSP1_LOd8odRVo7IYgY,
        body.agy-mac.agy-live-bg .QkWpHgKU0KPSQGTuVpP3,
        body.agy-mac.agy-live-bg .z4Kedx_nHYLvEGdkMbze,
        body.agy-mac.agy-live-bg .uRE1l8PrWlA8hNCDrLq9,
        body.agy-mac.agy-live-bg .BKBhMtk7_HSsKiFLJtC_,
        body.agy-mac.agy-live-bg .xT1RZwPYcz7B6Ce7d5_5 {
            --lyrics-color-background: transparent !important;
            --lyrics-color-active: #ffffff !important;
            --lyrics-color-inactive: rgba(255, 255, 255, 0.52) !important;
            --lyrics-color-passed: rgba(255, 255, 255, 0.42) !important;
            --lyrics-color-messaging: rgba(255, 255, 255, 0.82) !important;
            --cinema-mode-bg-color-from: transparent !important;
            --cinema-mode-bg-color-to: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
        }
        body.agy-mac.agy-live-bg .OaXGHrbiWJI_moHj0__w,
        body.agy-mac.agy-live-bg .KWWXuxNH4iqU5uEf2xJA,
        body.agy-mac.agy-live-bg .ibw5iBr_9rfIbUq535zM,
        body.agy-mac.agy-live-bg .fZ3pFqjCmKNCThtxWPfu .hvQPnwN_Gk_By0KkOABW.TugkhLv6OMHryYr6BaXp {
            opacity: 0 !important;
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
            pointer-events: none !important;
        }
        body.agy-mac.agy-live-bg .BKBhMtk7_HSsKiFLJtC_,
        body.agy-mac.agy-live-bg .xT1RZwPYcz7B6Ce7d5_5 {
            outline: none !important;
            background: transparent !important;
            background-color: transparent !important;
        }
        body.agy-mac.agy-live-bg .BKBhMtk7_HSsKiFLJtC_,
        body.agy-mac.agy-live-bg.agy-cinema-lyrics .Root__lyrics-cinema {
            background-color: rgba(8, 9, 15, var(--agy-panel-alpha, 0.38)) !important;
            border-radius: 8px !important;
        }
        body.agy-mac.agy-live-bg.agy-cinema-active #main-view,
        html:not([data-right-sidebar-open-postEnter]):not([data-right-sidebar-open-duringEnter]) body.agy-mac.agy-live-bg.agy-cinema-active .dMf_PkfPVTEuSmc11MZp {
            opacity: 0 !important;
            background: transparent !important;
            pointer-events: none !important;
        }
        body.agy-mac.agy-live-bg .F7dK_hSTIn8Dlw3NT4dD .t3jTARRdoLQZ0LowMbxg:after {
            display: none !important;
            background: none !important;
        }
        body.agy-mac.agy-live-bg .MFEBmMwUCW5Qmg8VwGim,
        body.agy-mac.agy-live-bg .bm5I7yGVN8NXt6vH9eiC {
            text-shadow: 0 2px 10px rgba(0, 0, 0, 0.72) !important;
        }

        /* CS2 Game Mode Optimization Rules */
        body.agy-cs2-gamemode * {
            animation-duration: 0.001ms !important;
            animation-iteration-count: 1 !important;
            transition-duration: 0.001ms !important;
            scroll-behavior: auto !important;
        }
        body.agy-cs2-gamemode aside[aria-label*="Now Playing"],
        body.agy-cs2-gamemode .main-nowPlayingView-section,
        body.agy-cs2-gamemode video,
        body.agy-cs2-gamemode canvas:not(#agy-webgl-canvas) {
            display: none !important;
        }
        body.agy-cs2-gamemode::after {
            content: "⚡ CS2 GAME MODE АКТИВЕН (GPU/Анимации отключены для макс. FPS)";
            position: fixed;
            bottom: 92px;
            right: 20px;
            background: rgba(11, 163, 96, 0.92);
            color: #fff;
            padding: 4px 12px;
            border-radius: 6px;
            font-size: 11px;
            font-weight: 700;
            z-index: 9999;
            pointer-events: none;
            box-shadow: 0 4px 12px rgba(0,0,0,0.4);
        }

        /* =====================================================================
           VISUALIZER CONTAINER (HARDWARE COMPOSITOR ISOLATION)
           ===================================================================== */
        #agy-visualizer-overlay {
            position: fixed;
            inset: 0;
            background: #04050a;
            display: none;
            flex-direction: column;
            justify-content: flex-end;
            align-items: center;
            padding: 24px 32px;
            user-select: none;
            -webkit-app-region: no-drag !important;
            app-region: no-drag !important;
        }
        #agy-visualizer-overlay.bg-mode {
            display: flex !important;
            z-index: 0 !important;
            pointer-events: none !important;
        }
        #agy-visualizer-overlay.bg-mode .agy-fullscreen-dock-wrap {
            display: none !important;
        }
        #agy-visualizer-overlay.fullscreen-mode {
            display: flex !important;
            z-index: 9990 !important;
            pointer-events: auto !important;
        }
        #agy-visualizer-overlay * {
            -webkit-app-region: no-drag !important;
            app-region: no-drag !important;
        }
        #agy-webgl-canvas {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            z-index: 0;
            pointer-events: none;
        }
        #agy-bonus-bg {
            position: absolute;
            inset: 0;
            z-index: 1;
            display: none;
            pointer-events: none;
            background-position: center center;
            background-size: cover;
            background-repeat: no-repeat;
            filter: brightness(0.78) contrast(1.04);
        }
        #agy-visualizer-overlay.bonus-img-mode #agy-bonus-bg {
            display: block;
        }
        #agy-visualizer-overlay.bonus-img-mode #agy-webgl-canvas {
            visibility: hidden;
        }

        /* Unified Bottom Stack in Fullscreen Mode */
        .agy-fullscreen-dock-wrap {
            position: relative;
            z-index: 5;
            width: 100%;
            max-width: 1060px;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 12px;
            pointer-events: auto;
            transition: opacity 0.4s ease;
        }
        #agy-visualizer-overlay.fullscreen-mode.hud-idle .agy-vis-mode-bar {
            opacity: 0.12;
        }
        #agy-visualizer-overlay.fullscreen-mode.hud-idle .agy-vis-mode-bar:hover {
            opacity: 1;
        }
        .agy-vis-mode-bar {
            display: flex;
            flex-wrap: wrap;
            justify-content: center;
            align-items: center;
            gap: 8px;
            background: rgba(10, 10, 18, 0.85);
            border: 1px solid rgba(255, 255, 255, 0.14);
            border-radius: 999px;
            padding: 6px 14px;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
        }
        .agy-vis-pill {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            background: rgba(255, 255, 255, 0.07);
            color: #fff;
            border: 1px solid rgba(255, 255, 255, 0.16);
            padding: 7px 14px;
            border-radius: 999px;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer !important;
            pointer-events: auto !important;
            transition: all 0.18s ease;
        }
        .agy-vis-pill:hover {
            background: rgba(255, 255, 255, 0.18);
            border-color: rgba(255, 255, 255, 0.5);
        }
        .agy-vis-pill.selected {
            background: linear-gradient(135deg, #00c6ff, #0072ff);
            border-color: #66e0ff;
            box-shadow: 0 0 12px rgba(0, 198, 255, 0.45);
        }

        /* =====================================================================
           CUSTOMIZER DRAWER (CENTERED MODAL)
           ===================================================================== */
        #agy-settings-panel {
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            width: 395px;
            max-height: 86vh;
            overflow-y: auto;
            background: rgba(12, 12, 20, 0.96);
            border: 1px solid rgba(255, 255, 255, 0.22);
            border-radius: 18px;
            padding: 18px 20px;
            z-index: 9999;
            color: #fff;
            box-shadow: 0 20px 60px rgba(0, 0, 0, 0.85);
            display: none;
            flex-direction: column;
            gap: 11px;
            pointer-events: auto !important;
            -webkit-app-region: no-drag !important;
            app-region: no-drag !important;
        }
        #agy-settings-panel.open {
            display: flex !important;
        }
        .agy-st-title {
            font-size: 14px;
            font-weight: 800;
            letter-spacing: 0.3px;
            color: #fff;
            display: flex;
            justify-content: space-between;
            align-items: center;
            border-bottom: 1px solid rgba(255,255,255,0.1);
            padding-bottom: 8px;
        }
        .agy-st-grid3 {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 6px;
        }
        .agy-st-grid2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 6px;
        }
        .agy-preset-btn, .agy-shader-btn {
            background: rgba(255,255,255,0.07);
            border: 1px solid rgba(255,255,255,0.14);
            color: #ddd;
            border-radius: 8px;
            padding: 7px 4px;
            font-size: 11px;
            font-weight: 700;
            cursor: pointer !important;
            text-align: center;
            transition: all 0.15s ease;
        }
        .agy-preset-btn:hover, .agy-shader-btn:hover {
            background: rgba(255,255,255,0.15);
            color: #fff;
        }
        .agy-preset-btn.active {
            background: linear-gradient(135deg, #7928ca, #ff0080);
            border-color: #ff66b2;
            color: #fff;
        }
        .agy-shader-btn.active {
            background: linear-gradient(135deg, #00c6ff, #0072ff);
            border-color: #66e0ff;
            color: #fff;
        }
        .agy-slider-row {
            display: flex;
            flex-direction: column;
            gap: 3px;
        }
        .agy-slider-label {
            display: flex;
            justify-content: space-between;
            font-size: 11.5px;
            color: rgba(255,255,255,0.85);
            font-weight: 600;
        }
        .agy-slider-val {
            color: #5ffbf1;
            font-family: monospace;
            font-weight: 700;
        }
        .agy-slider {
            -webkit-appearance: none;
            appearance: none;
            width: 100%;
            height: 5px;
            border-radius: 999px;
            background: rgba(255,255,255,0.18);
            outline: none;
            cursor: pointer !important;
        }
        .agy-slider::-webkit-slider-thumb {
            -webkit-appearance: none;
            appearance: none;
            width: 14px;
            height: 14px;
            border-radius: 50%;
            background: #5ffbf1;
            cursor: pointer !important;
        }
        .agy-select {
            background: rgba(255,255,255,0.1);
            color: #fff;
            border: 1px solid rgba(255,255,255,0.2);
            border-radius: 8px;
            padding: 6px 10px;
            font-size: 12px;
            font-weight: 600;
            outline: none;
            cursor: pointer !important;
        }
        .agy-select option {
            background: #14141d;
            color: #fff;
        }

        /* =====================================================================
           BOTTOM FULL PLAYER DOCK (IN FULLSCREEN VISUALIZER)
           ===================================================================== */
        .agy-player-dock {
            width: 100%;
            display: grid;
            grid-template-columns: 280px 1fr 200px;
            align-items: center;
            gap: 20px;
            background: rgba(10, 10, 18, 0.86);
            border: 1px solid rgba(255, 255, 255, 0.15);
            border-radius: 20px;
            padding: 14px 22px;
            box-shadow: 0 12px 36px rgba(0, 0, 0, 0.65);
        }
        .agy-dock-left {
            display: flex;
            align-items: center;
            gap: 12px;
            min-width: 0;
        }
        .agy-track-cover {
            width: 54px;
            height: 54px;
            border-radius: 10px;
            object-fit: cover;
            box-shadow: 0 4px 14px rgba(0,0,0,0.6);
            flex-shrink: 0;
            will-change: transform;
        }
        .agy-track-meta {
            display: flex;
            flex-direction: column;
            gap: 2px;
            min-width: 0;
        }
        .agy-track-title {
            font-size: 14px;
            font-weight: 800;
            color: #fff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .agy-track-artist {
            font-size: 12px;
            color: rgba(255, 255, 255, 0.72);
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .agy-beat-badge {
            font-size: 10px;
            color: #5ffbf1;
            font-family: monospace;
            margin-top: 2px;
        }
        .agy-dock-center {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 8px;
        }
        .agy-transport-btns {
            display: flex;
            align-items: center;
            gap: 10px;
        }
        .agy-icon-btn {
            background: rgba(255, 255, 255, 0.08);
            border: 1px solid rgba(255, 255, 255, 0.16);
            color: #fff;
            height: 34px;
            min-width: 34px;
            padding: 0 10px;
            border-radius: 999px;
            font-size: 13px;
            font-weight: 700;
            cursor: pointer !important;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            transition: all 0.15s ease;
        }
        .agy-icon-btn:hover {
            background: rgba(255, 255, 255, 0.22);
        }
        .agy-icon-btn.play-btn {
            background: #fff;
            color: #000;
            height: 40px;
            min-width: 40px;
            font-size: 16px;
        }
        .agy-icon-btn.play-btn:hover {
            background: #5ffbf1;
        }
        .agy-seek-row {
            display: flex;
            align-items: center;
            gap: 10px;
            width: 100%;
            max-width: 520px;
        }
        .agy-time-lbl {
            font-size: 11px;
            font-family: monospace;
            color: rgba(255,255,255,0.75);
            min-width: 36px;
            text-align: center;
        }
        .agy-seek-slider {
            -webkit-appearance: none;
            appearance: none;
            flex: 1;
            height: 6px;
            border-radius: 999px;
            background: rgba(255,255,255,0.22);
            outline: none;
            cursor: pointer !important;
        }
        .agy-seek-slider::-webkit-slider-thumb {
            -webkit-appearance: none;
            appearance: none;
            width: 14px;
            height: 14px;
            border-radius: 50%;
            background: #ffffff;
            cursor: pointer !important;
        }
        .agy-dock-right {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 8px;
        }
        .agy-vol-slider {
            -webkit-appearance: none;
            appearance: none;
            width: 95px;
            height: 5px;
            border-radius: 999px;
            background: rgba(255,255,255,0.22);
            outline: none;
            cursor: pointer !important;
        }
        .agy-vol-slider::-webkit-slider-thumb {
            -webkit-appearance: none;
            appearance: none;
            width: 13px;
            height: 13px;
            border-radius: 50%;
            background: #5ffbf1;
            cursor: pointer !important;
        }
    `;
    document.head.appendChild(styleEl);

    // =========================================================================
    // LIGHTWEIGHT GLASS PASS (STRUCTURAL PANELS ONLY — ZERO CROOKED LAYERS)
    // =========================================================================
    function applyDeepGlassPass() {
        if (!STATE.liveBgOpen || STATE.gameMode) return;
        const mainEl = document.getElementById("main");
        if (!mainEl) return;

        // Clear background-color only on structural scroll viewports & page shells, never cards/buttons/images
        const selector = IS_MACOS
            ? ".Root > div, #main-view > div, #Desktop_LeftSidebar_Id > div, .dMf_PkfPVTEuSmc11MZp > div, aside"
            : ".Root__top-container > div, .Root__main-view > div, .Root__nav-bar > div, .Root__right-sidebar > div, aside";
        const candidates = mainEl.querySelectorAll(selector);
        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            if (el.hasAttribute("data-agy-glass")) continue;
            const cs = window.getComputedStyle(el);
            if (cs.backgroundImage && cs.backgroundImage.includes("url(")) continue;

            const bg = cs.backgroundColor;
            if (bg === "rgb(18, 18, 18)" || bg === "rgb(0, 0, 0)" || bg === "rgb(16, 16, 16)") {
                const isRootPanel = el.classList.contains("Root__main-view")
                    || el.classList.contains("Root__nav-bar")
                    || el.classList.contains("Root__right-sidebar")
                    || el.id === "main-view"
                    || el.id === "Desktop_LeftSidebar_Id"
                    || el.classList.contains("dMf_PkfPVTEuSmc11MZp");
                el.setAttribute("data-agy-glass", isRootPanel ? "panel" : "transparent");
            }
        }
    }

    // =========================================================================
    // HELPERS: FORMAT TIME & PLAYER CONTROLS
    // =========================================================================
    function formatTimeMs(ms) {
        if (!ms || isNaN(ms) || ms < 0) return "0:00";
        const totalSec = Math.floor(ms / 1000);
        const mins = Math.floor(totalSec / 60);
        const secs = totalSec % 60;
        return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
    }

    function updatePlayerTransportUI() {
        if (!STATE.fullscreenOpen) return;
        const isPlaying = Spicetify.Player.isPlaying && Spicetify.Player.isPlaying();
        const playBtn = document.getElementById("agy-btn-playpause");
        if (playBtn) {
            playBtn.textContent = isPlaying ? "⏸" : "▶";
        }

        const progMs = Spicetify.Player.getProgress ? Spicetify.Player.getProgress() : 0;
        const durMs = Spicetify.Player.getDuration ? Spicetify.Player.getDuration() : 0;

        const curEl = document.getElementById("agy-time-cur");
        const totEl = document.getElementById("agy-time-tot");
        const seekEl = document.getElementById("agy-seek-bar");

        if (curEl && !STATE.isDraggingSeek) curEl.textContent = formatTimeMs(progMs);
        if (totEl) totEl.textContent = formatTimeMs(durMs);

        if (seekEl && !STATE.isDraggingSeek && durMs > 0) {
            const pct = Math.min(1000, Math.max(0, Math.round((progMs / durMs) * 1000)));
            seekEl.value = String(pct);
        }

        const volEl = document.getElementById("agy-vol-bar");
        if (volEl && Spicetify.Player.getVolume && document.activeElement !== volEl) {
            const v = Spicetify.Player.getVolume();
            if (typeof v === "number" && !isNaN(v)) {
                volEl.value = String(Math.round(v * 100));
            }
        }
    }

    // =========================================================================
    // AUDIO ANALYSIS & ULTRA-SMOOTH ENVELOPE FOLLOWER
    // =========================================================================
    async function fetchTrackAudioAnalysis() {
        try {
            if (Spicetify.getAudioData) {
                const data = await Spicetify.getAudioData();
                if (data) {
                    STATE.audioData = data;
                    STATE.beats = data.beats || [];
                    STATE.segments = data.segments || [];
                    STATE.tempo = (data.track && data.track.tempo) ? Math.round(data.track.tempo) : 120;
                }
            }
        } catch (_) {
            STATE.audioData = null;
        }
        updateTrackInfoAndColors();
    }

    const coverPaletteCache = new Map();

    function normalizeCoverUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== "string") return "";
        if (rawUrl.startsWith("spotify:image:")) {
            return "https://i.scdn.co/image/" + rawUrl.slice("spotify:image:".length);
        }
        if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
        return "";
    }

    function rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        let h = 0, s = 0;
        const l = (max + min) / 2;
        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case r: h = (g - b) / d + (g < b ? 6 : 0); break;
                case g: h = (b - r) / d + 2; break;
                case b: h = (r - g) / d + 4; break;
            }
            h /= 6;
        }
        return [h, s, l];
    }

    function applyHashPalette(seedStr) {
        const s = seedStr || "spotify";
        let hash = 0;
        for (let i = 0; i < s.length; i++) {
            hash = ((hash << 5) - hash) + s.charCodeAt(i);
            hash |= 0;
        }
        const hue1 = (Math.abs(hash) % 360) / 360;
        const hue2 = (hue1 + 0.22) % 1.0;
        const hue3 = (hue1 + 0.55) % 1.0;

        STATE.targetColors = [
            hslToRgb(hue1, 0.85, 0.54),
            hslToRgb(hue2, 0.82, 0.50),
            hslToRgb(hue3, 0.88, 0.56)
        ];
        syncWorkerPalette();
    }

    function extractPaletteFromCover(rawUrl, fallbackSeed) {
        const httpUrl = normalizeCoverUrl(rawUrl);
        STATE.currentCoverHttpUrl = httpUrl;
        if (!httpUrl) {
            if (CFG.paletteMode === "auto") applyHashPalette(fallbackSeed);
            return;
        }
        if (coverPaletteCache.has(httpUrl)) {
            if (CFG.paletteMode === "auto") {
                STATE.targetColors = coverPaletteCache.get(httpUrl);
                syncWorkerPalette();
            }
            return;
        }

        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
            try {
                const size = 24;
                const cvs = document.createElement("canvas");
                cvs.width = size;
                cvs.height = size;
                const ctx = cvs.getContext("2d", { willReadFrequently: true });
                if (!ctx) throw new Error("no 2d ctx");
                ctx.drawImage(img, 0, 0, size, size);
                const data = ctx.getImageData(0, 0, size, size).data;

                const numBuckets = 18;
                const buckets = Array.from({ length: numBuckets }, () => ({ w: 0, hSumX: 0, hSumY: 0, sSum: 0, lSum: 0 }));
                let satTotal = 0;

                for (let i = 0; i < data.length; i += 4) {
                    const a = data[i + 3];
                    if (a < 180) continue;
                    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
                    if (s < 0.22 || l < 0.14 || l > 0.86) continue;
                    const w = (0.35 + s * s) * (1.0 - Math.abs(l - 0.5) * 0.9);
                    satTotal += w;
                    const idx = Math.min(numBuckets - 1, Math.floor(h * numBuckets));
                    const b = buckets[idx];
                    const ang = h * Math.PI * 2;
                    b.w += w;
                    b.hSumX += Math.cos(ang) * w;
                    b.hSumY += Math.sin(ang) * w;
                    b.sSum += s * w;
                    b.lSum += l * w;
                }

                let palette;
                if (satTotal < 3.5) {
                    // Monochrome / B&W cover art fallback
                    palette = [
                        hslToRgb(0.58, 0.22, 0.62),
                        hslToRgb(0.62, 0.18, 0.48),
                        hslToRgb(0.55, 0.14, 0.72)
                    ];
                } else {
                    const ranked = buckets
                        .map((b, idx) => ({ idx, b }))
                        .filter((x) => x.b.w > 0)
                        .sort((a, c) => c.b.w - a.b.w);

                    const picked = [];
                    for (const item of ranked) {
                        const farEnough = picked.every((p) => {
                            const d = Math.abs(p.idx - item.idx);
                            return Math.min(d, numBuckets - d) >= 2;
                        });
                        if (farEnough) picked.push(item);
                        if (picked.length === 3) break;
                    }

                    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
                    const toColor = (entry) => {
                        const { b } = entry;
                        let h = Math.atan2(b.hSumY, b.hSumX) / (Math.PI * 2);
                        if (h < 0) h += 1;
                        const s = clamp(b.sSum / b.w, 0.68, 0.92);
                        const l = clamp(b.lSum / b.w, 0.46, 0.62);
                        return { h, s, l, rgb: hslToRgb(h, s, l) };
                    };

                    const colors = picked.map(toColor);
                    while (colors.length < 3) {
                        const base = colors[0];
                        const shift = colors.length === 1 ? 0.11 : 0.88;
                        const nh = (base.h + shift) % 1.0;
                        const ns = clamp(base.s * (colors.length === 1 ? 0.92 : 0.84), 0.68, 0.92);
                        const nl = clamp(base.l + (colors.length === 1 ? -0.04 : 0.06), 0.46, 0.62);
                        colors.push({ h: nh, s: ns, l: nl, rgb: hslToRgb(nh, ns, nl) });
                    }
                    palette = [colors[0].rgb, colors[1].rgb, colors[2].rgb];
                }

                if (coverPaletteCache.size >= 80) {
                    const oldestKey = coverPaletteCache.keys().next().value;
                    coverPaletteCache.delete(oldestKey);
                }
                coverPaletteCache.set(httpUrl, palette);

                if (STATE.currentCoverHttpUrl === httpUrl && CFG.paletteMode === "auto") {
                    STATE.targetColors = palette;
                    syncWorkerPalette();
                }
            } catch (_) {
                if (STATE.currentCoverHttpUrl === httpUrl && CFG.paletteMode === "auto") {
                    applyHashPalette(fallbackSeed);
                }
            }
        };
        img.onerror = () => {
            if (STATE.currentCoverHttpUrl === httpUrl && CFG.paletteMode === "auto") {
                applyHashPalette(fallbackSeed);
            }
        };
        img.src = httpUrl;
    }

    function updateTrackInfoAndColors() {
        const item = Spicetify.Player.data?.item || Spicetify.Player.data?.track;
        if (!item) return;

        const titleEl = document.getElementById("agy-track-title");
        const artistEl = document.getElementById("agy-track-artist");
        const coverEl = document.getElementById("agy-track-cover");

        const title = item.name || item.metadata?.title || "Неизвестный трек";
        const artist = (item.artists && item.artists.map(a => a.name).join(", ")) || item.metadata?.artist_name || "Spotify";
        const rawCover = item.images?.[0]?.url || item.metadata?.image_xlarge_url || item.metadata?.image_url || "";
        const coverUrl = normalizeCoverUrl(rawCover) || rawCover;

        if (titleEl) titleEl.textContent = title;
        if (artistEl) artistEl.textContent = artist;
        if (coverEl && coverUrl) coverEl.src = coverUrl;

        applyTargetPalette(item.uri || title, rawCover);
        updatePlayerTransportUI();
    }

    function applyTargetPalette(seedStr, rawCoverOpt) {
        if (CFG.paletteMode !== "auto" && FIXED_PALETTES[CFG.paletteMode]) {
            STATE.targetColors = FIXED_PALETTES[CFG.paletteMode];
            syncWorkerPalette();
            return;
        }
        const item = Spicetify.Player.data?.item || Spicetify.Player.data?.track;
        const rawCover = rawCoverOpt !== undefined
            ? rawCoverOpt
            : (item?.images?.[0]?.url || item?.metadata?.image_xlarge_url || item?.metadata?.image_url || "");
        extractPaletteFromCover(rawCover, seedStr || item?.uri || "spotify");
    }

    function hslToRgb(h, s, l) {
        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1/6) return p + (q - p) * 6 * t;
            if (t < 1/2) return q;
            if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
            return p;
        };
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        return [hue2rgb(p, q, h + 1/3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1/3)];
    }

    function stepSmoothAudioAndPhase(dt) {
        const defaultDt = 1.0 / (IS_MACOS ? 30.0 : 60.0);
        const safeDt = Number.isFinite(dt) ? Math.min(0.05, Math.max(0.004, dt)) : defaultDt;
        if (!Number.isFinite(STATE.smoothedDt)) STATE.smoothedDt = defaultDt;
        // Low-pass filter frame delta so occasional OS timer jitter never causes stutters
        STATE.smoothedDt += (safeDt - STATE.smoothedDt) * 0.16;
        const smoothDt = Number.isFinite(STATE.smoothedDt) ? STATE.smoothedDt : defaultDt;

        const isPlaying = Spicetify.Player.isPlaying && Spicetify.Player.isPlaying();
        const rawProg = Spicetify.Player.getProgress ? Number(Spicetify.Player.getProgress()) : 0;
        const progressSec = Number.isFinite(rawProg) ? Math.max(0, rawProg / 1000.0) : 0;

        const gain = Math.max(0.3, Math.min(3.0, Number.isFinite(CFG.audioGain) ? CFG.audioGain : 1.20));
        const boost = (v) => {
            const x = Math.max(0, v) * gain;
            return x <= 0.85 ? x : Math.min(1.0, 0.85 + (1.0 - Math.exp(-(x - 0.85) * 2.2)) * 0.15);
        };

        const hasLiveAudio = (performance.now() - STATE.liveAudioTs) < 600;
        if (hasLiveAudio) {
            STATE.rawBass = boost(STATE.liveBass);
            STATE.rawMid = boost(STATE.liveMid);
            STATE.rawHigh = boost(STATE.liveHigh);
            STATE.rawBeat = boost(STATE.liveBeat);
        } else if (!isPlaying) {
            STATE.rawBass = 0;
            STATE.rawMid = 0.12;
            STATE.rawHigh = 0.08;
            STATE.rawBeat = 0;
        } else if (STATE.beats && STATE.beats.length > 0) {
            let beatEnv = 0;
            for (let i = 0; i < STATE.beats.length; i++) {
                const b = STATE.beats[i];
                if (progressSec >= b.start && progressSec <= b.start + b.duration) {
                    const phase = (progressSec - b.start) / Math.max(0.08, b.duration);
                    beatEnv = Math.sin(phase * Math.PI) * (b.confidence || 0.8);
                    break;
                }
            }

            let segBass = beatEnv * 0.8;
            let segMid = 0.35;
            let segHigh = 0.25;

            if (STATE.segments && STATE.segments.length > 0) {
                let low = 0, high = STATE.segments.length - 1;
                while (low <= high) {
                    const mid = (low + high) >>> 1;
                    const s = STATE.segments[mid];
                    if (progressSec < s.start) high = mid - 1;
                    else if (progressSec > s.start + s.duration) low = mid + 1;
                    else {
                        const loudVal = Number.isFinite(s.loudness_max) ? s.loudness_max : -10;
                        const loudNorm = Math.min(1.0, Math.max(0.0, (loudVal + 35) / 35));
                        const pitches = s.pitches || [0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5];
                        segBass = Math.max(beatEnv * 0.7, ((pitches[0] + pitches[1] + pitches[2]) / 3) * loudNorm);
                        segMid = ((pitches[3] + pitches[4] + pitches[5] + pitches[6]) / 4) * loudNorm;
                        segHigh = ((pitches[7] + pitches[8] + pitches[9] + pitches[10] + pitches[11]) / 5) * loudNorm;
                        break;
                    }
                }
            }

            STATE.rawBass = Number.isFinite(segBass) ? segBass : 0;
            STATE.rawMid = Number.isFinite(segMid) ? segMid : 0.35;
            STATE.rawHigh = Number.isFinite(segHigh) ? segHigh : 0.25;
            STATE.rawBeat = Number.isFinite(beatEnv) ? beatEnv : 0;
        } else {
            const bps = (Number.isFinite(STATE.tempo) && STATE.tempo > 0 ? STATE.tempo : 120) / 60.0;
            const wave = 0.5 - 0.5 * Math.cos(progressSec * bps * Math.PI * 2.0);
            const smoothKick = Math.pow(Math.max(0, wave), 1.8);
            STATE.rawBass = smoothKick * 0.75;
            STATE.rawMid = 0.4 + 0.25 * Math.sin(progressSec * 1.8);
            STATE.rawHigh = 0.35 + 0.2 * Math.cos(progressSec * 3.1);
            STATE.rawBeat = smoothKick;
        }

        const smooth = Math.min(0.985, Math.max(0.15, Number.isFinite(CFG.smoothness) ? CFG.smoothness : 0.94));
        const attackRate = 18.0 + (1.0 - smooth) * 24.0;
        const attackAlpha = 1.0 - Math.exp(-smoothDt * attackRate);
        const releaseRate = 2.8 + (1.0 - smooth) * 9.5;
        const releaseAlpha = 1.0 - Math.exp(-smoothDt * releaseRate);
        const follow = (cur, raw) => cur + (raw - cur) * (raw > cur ? attackAlpha : releaseAlpha);

        if (!Number.isFinite(STATE.bass)) STATE.bass = 0;
        if (!Number.isFinite(STATE.mid)) STATE.mid = 0.12;
        if (!Number.isFinite(STATE.high)) STATE.high = 0.08;
        if (!Number.isFinite(STATE.beatPulse)) STATE.beatPulse = 0;
        if (!Number.isFinite(STATE.phaseTime)) STATE.phaseTime = 0;
        if (!Number.isFinite(STATE.warpPhase)) STATE.warpPhase = 0;
        if (!Number.isFinite(STATE.rotPhase)) STATE.rotPhase = 0;

        STATE.bass = follow(STATE.bass, STATE.rawBass);
        STATE.mid  = follow(STATE.mid,  STATE.rawMid);
        STATE.high = follow(STATE.high, STATE.rawHigh);
        STATE.beatPulse = follow(STATE.beatPulse, STATE.rawBeat);

        const colAlpha = Math.min(1.0, smoothDt * 1.8);
        for (let c = 0; c < 3; c++) {
            for (let k = 0; k < 3; k++) {
                if (!Number.isFinite(STATE.currentColors[c][k])) STATE.currentColors[c][k] = STATE.targetColors[c][k];
                STATE.currentColors[c][k] += (STATE.targetColors[c][k] - STATE.currentColors[c][k]) * colAlpha;
            }
        }

        const baseSpeed = Number.isFinite(CFG.flowSpeed) ? CFG.flowSpeed : 0.55;
        const react = Number.isFinite(CFG.beatReactivity) ? CFG.beatReactivity : 0.55;
        STATE.phaseTime += smoothDt * baseSpeed * (1.0 + STATE.mid * 0.35 * react);
        STATE.warpPhase += smoothDt * baseSpeed * (1.0 + STATE.bass * 0.42 * react);
        STATE.rotPhase  += smoothDt * baseSpeed * 0.20 * (1.0 + STATE.beatPulse * 0.25 * react);

        if (STATE.shaderMode === 3) {
            const barGain = 0.55 + 0.65 * react;
            const barAtk = 1.0 - Math.exp(-smoothDt * (22.0 + (1.0 - smooth) * 28.0));
            const barRel = 1.0 - Math.exp(-smoothDt * (4.5 + (1.0 - smooth) * 11.0));
            for (let i = 0; i < 32; i++) {
                let targetVal = 0;
                if (hasLiveAudio) {
                    targetVal = boost(STATE.liveBars[i]) * barGain;
                } else if (isPlaying) {
                    const x = i / 31.0;
                    const env = Math.max(0.18, 1.0 - Math.abs(x - 0.35) * 0.85);
                    const wave = 0.5 + 0.5 * Math.sin(STATE.phaseTime * 3.8 + i * 0.55) * Math.cos(STATE.warpPhase * 2.1 - i * 0.28);
                    const bandMix = x < 0.30 ? STATE.bass : (x < 0.70 ? STATE.mid : STATE.high);
                    targetVal = Math.min(1.0, (0.14 + bandMix * 0.72 + STATE.beatPulse * 0.30 * (1.0 - x * 0.6)) * env * (0.65 + 0.35 * wave) * barGain);
                }
                if (targetVal > 1.0) targetVal = 1.0;
                const a = targetVal > STATE.bars[i] ? barAtk : barRel;
                STATE.bars[i] += (targetVal - STATE.bars[i]) * a;
                if (STATE.bars[i] < 0.002) STATE.bars[i] = 0;
                if (STATE.bars[i] >= STATE.peaks[i]) {
                    STATE.peaks[i] = STATE.bars[i];
                    STATE.peakHold[i] = 0.16;
                    STATE.peakVel[i] = 0.0;
                } else if (STATE.peakHold[i] > 0) {
                    STATE.peakHold[i] -= smoothDt;
                } else {
                    STATE.peakVel[i] += smoothDt * 2.1;
                    STATE.peaks[i] = Math.max(STATE.bars[i], STATE.peaks[i] - STATE.peakVel[i] * smoothDt);
                }
                const o = i * 4;
                specTexBytes[o] = Math.max(0, Math.min(255, Math.round(STATE.bars[i] * 255)));
                specTexBytes[o + 1] = Math.max(0, Math.min(255, Math.round(STATE.peaks[i] * 255)));
                specTexBytes[o + 2] = 0;
                specTexBytes[o + 3] = 255;
            }
        }

        if (!Number.isFinite(STATE.bass)) STATE.bass = 0;
        if (!Number.isFinite(STATE.mid)) STATE.mid = 0.12;
        if (!Number.isFinite(STATE.high)) STATE.high = 0.08;
        if (!Number.isFinite(STATE.beatPulse)) STATE.beatPulse = 0;
        if (!Number.isFinite(STATE.phaseTime)) STATE.phaseTime = 0;
        if (!Number.isFinite(STATE.warpPhase)) STATE.warpPhase = 0;
        if (!Number.isFinite(STATE.rotPhase)) STATE.rotPhase = 0;

        if (STATE.fullscreenOpen) {
            const coverEl = document.getElementById("agy-track-cover");
            if (coverEl) {
                const scale = 1.0 + STATE.beatPulse * 0.08 * CFG.zoomPulse;
                coverEl.style.transform = `scale(${scale.toFixed(3)})`;
            }
            const badgeEl = document.getElementById("agy-beat-badge");
            if (badgeEl) {
                const nextBadge = `BPM: ${STATE.tempo} • Плавность: ${Math.round(CFG.smoothness * 100)}% • Скорость: ${CFG.flowSpeed.toFixed(2)}x`;
                if (STATE.lastBadgeText !== nextBadge) {
                    STATE.lastBadgeText = nextBadge;
                    badgeEl.textContent = nextBadge;
                }
            }
            updatePlayerTransportUI();
        }
    }

    // =========================================================================
    // WEBGL SHADER ENGINE (0: AURORA WAVES, 1: LIQUID GRADIENT, 2: LIGHTSPEED STARS, 3: AIMP SPECTRUM)
    // =========================================================================
    let gl = null;
    let ctx2d = null;
    let program = null;
    let uniforms = {};
    let specTex = null;
    const specTexBytes = new Uint8Array(32 * 4);
    let rendererKind = "none";
    let framesDrawn = 0;
    let lastGlDiag = {};
    let frameDeltas = [];
    let lastDiagCenterPixel = [0, 0, 0, 0];
    let lastDiagGlErr = 0;
    let glViewportDirty = true;
    const boundCanvasEvents = new WeakSet();

    function rgbCss(c, a) {
        const r = Math.max(0, Math.min(255, Math.round((c?.[0] || 0) * 255)));
        const g = Math.max(0, Math.min(255, Math.round((c?.[1] || 0) * 255)));
        const b = Math.max(0, Math.min(255, Math.round((c?.[2] || 0) * 255)));
        return a === undefined ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a})`;
    }

    function bindCanvasContextEvents(canvas) {
        if (boundCanvasEvents.has(canvas)) return;
        boundCanvasEvents.add(canvas);
        canvas.addEventListener("webglcontextlost", (e) => {
            e.preventDefault();
            gl = null;
            program = null;
            rendererKind = "lost";
        });
        canvas.addEventListener("webglcontextrestored", () => {
            gl = null;
            program = null;
            rendererKind = "none";
            if (isAnyVisualActive() && !STATE.rafId && !STATE.timerId) {
                STATE.lastDrawTime = 0;
                STATE.lastStepTime = performance.now();
                STATE.rafId = requestAnimationFrame(renderLoop);
            }
        });
    }

    function switchTo2DFallback(oldCanvas) {
        gl = null;
        program = null;
        let targetCanvas = oldCanvas;
        if (oldCanvas && oldCanvas.parentElement) {
            const fresh = document.createElement("canvas");
            fresh.id = "agy-webgl-canvas";
            oldCanvas.parentElement.replaceChild(fresh, oldCanvas);
            targetCanvas = fresh;
        }
        ctx2d = targetCanvas ? targetCanvas.getContext("2d", { alpha: false }) : null;
        rendererKind = ctx2d ? "2d-fallback" : "failed";
        return !!ctx2d;
    }

    function sendDiag(canvas, centerPixel, glErr, stage, targetFps) {
        try {
            const overlay = document.getElementById("agy-visualizer-overlay");
            const mainEl = document.getElementById("main");
            const topEl = document.querySelector(".Root__top-container");
            const rect = canvas ? canvas.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0 };
            let avgFrameMs = 0, p95FrameMs = 0, maxFrameMs = 0, actualFps = 0;
            if (frameDeltas.length > 0) {
                const sorted = frameDeltas.slice().sort((a, b) => a - b);
                const sum = sorted.reduce((acc, v) => acc + v, 0);
                avgFrameMs = sum / sorted.length;
                p95FrameMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
                maxFrameMs = sorted[sorted.length - 1];
                actualFps = avgFrameMs > 0 ? 1000.0 / avgFrameMs : 0;
            }
            const payload = {
                stage,
                rendererKind,
                lastGlDiag,
                isContextLost: !!(gl && gl.isContextLost && gl.isContextLost()),
                canvasW: canvas ? canvas.width : 0,
                canvasH: canvas ? canvas.height : 0,
                rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
                overlayDisplay: overlay ? window.getComputedStyle(overlay).display : "missing",
                overlayZ: overlay ? window.getComputedStyle(overlay).zIndex : "missing",
                mainBg: mainEl ? window.getComputedStyle(mainEl).backgroundColor : "missing",
                topBg: topEl ? window.getComputedStyle(topEl).backgroundColor : "missing",
                shaderMode: STATE.shaderMode,
                liveBgOpen: STATE.liveBgOpen,
                gameMode: STATE.gameMode,
                phaseTime: Number(STATE.phaseTime.toFixed(3)),
                colors: STATE.currentColors[0].map((v) => Number(v.toFixed(3))),
                centerPixel,
                glErr,
                framesDrawn,
                targetFps: targetFps || 0,
                bgFpsCap: CFG.bgFpsCap,
                windowFocused: STATE.windowFocused,
                actualFps: Number(actualFps.toFixed(1)),
                avgFrameMs: Number(avgFrameMs.toFixed(2)),
                p95FrameMs: Number(p95FrameMs.toFixed(2)),
                maxFrameMs: Number(maxFrameMs.toFixed(2)),
                sseConnected: STATE.sseConnected,
                sseRateHz: STATE.sseRateHz,
                liveAudioActive: (performance.now() - STATE.liveAudioTs) < 600,
                beatsCount: STATE.beats ? STATE.beats.length : 0
            };
            fetch("http://127.0.0.1:29876/diag", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            }).catch(() => {});
        } catch (_) {}
    }

    function render2DFallback(ctx, w, h) {
        const c1 = STATE.currentColors[0];
        const c2 = STATE.currentColors[1];
        const c3 = STATE.currentColors[2];
        const t = STATE.phaseTime;
        const glow = Math.max(0.4, Math.min(1.7, CFG.glowIntensity || 1.0));
        const bgMul = STATE.fullscreenOpen ? 0.92 : 0.72;

        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = "#04060f";
        ctx.fillRect(0, 0, w, h);

        ctx.globalCompositeOperation = "lighter";

        if (STATE.shaderMode === 2) {
            const cx = w * 0.5 + Math.sin(t * 0.3) * w * 0.04;
            const cy = h * 0.5 + Math.cos(t * 0.23) * h * 0.04;
            const g0 = ctx.createRadialGradient(cx, cy, 4, cx, cy, Math.max(w, h) * 0.65);
            g0.addColorStop(0, rgbCss(c1, 0.26 * bgMul));
            g0.addColorStop(0.45, rgbCss(c3, 0.14 * bgMul));
            g0.addColorStop(1, "rgba(0,0,0,0)");
            ctx.fillStyle = g0;
            ctx.fillRect(0, 0, w, h);

            const stars = 95;
            const maxR = Math.hypot(w, h) * 0.62;
            const spd = STATE.warpPhase * 0.55;
            ctx.lineCap = "round";
            for (let i = 0; i < stars; i++) {
                const seed = (i * 1.6180339) % 1;
                const ang = i * 2.399963 + Math.sin(seed * 20.0) * 0.25;
                const z = (seed + spd) % 1;
                const rHead = Math.pow(z, 2.2) * maxR;
                const rTail = Math.pow(Math.max(0, z - 0.16 - STATE.beatPulse * 0.08), 2.2) * maxR;
                const dx = Math.cos(ang), dy = Math.sin(ang);
                ctx.strokeStyle = rgbCss(i % 3 === 0 ? c1 : (i % 3 === 1 ? c2 : c3), (0.35 + 0.55 * z) * glow * bgMul);
                ctx.lineWidth = 0.9 + z * 2.6;
                ctx.beginPath();
                ctx.moveTo(cx + dx * rTail, cy + dy * rTail);
                ctx.lineTo(cx + dx * rHead, cy + dy * rHead);
                ctx.stroke();
            }
        } else if (STATE.shaderMode === 3) {
            ctx.globalCompositeOperation = "source-over";
            const x0 = w * 0.06, spanW = w * 0.88;
            const cellW = spanW / 32;
            const barW = Math.max(2, cellW * 0.68);
            const baseY = h * (STATE.fullscreenOpen ? 0.75 : 0.84);
            const maxH = h * (STATE.fullscreenOpen ? 0.60 : 0.66);
            ctx.fillStyle = "rgba(255,255,255,0.16)";
            ctx.fillRect(x0, baseY, spanW, 1.5);
            for (let i = 0; i < 32; i++) {
                const bv = Math.max(0.015, STATE.bars[i] || 0);
                const pv = Math.max(bv, STATE.peaks[i] || 0);
                const bx = x0 + i * cellW + (cellW - barW) * 0.5;
                const bh = bv * maxH;
                const grad = ctx.createLinearGradient(0, baseY, 0, baseY - maxH);
                grad.addColorStop(0, rgbCss(c1, 0.95));
                grad.addColorStop(0.55, rgbCss(c2, 0.95));
                grad.addColorStop(1, rgbCss(c3, 1.0));
                ctx.fillStyle = grad;
                ctx.fillRect(bx, baseY - bh, barW, bh);
                ctx.fillStyle = "rgba(255,255,255,0.9)";
                ctx.fillRect(bx, baseY - pv * maxH - 2, barW, 2.5);
            }
        } else {
            const blobs = [
                { c: c1, x: 0.28 + 0.22 * Math.sin(t * 0.55), y: 0.36 + 0.20 * Math.cos(t * 0.42), r: 0.65 },
                { c: c2, x: 0.72 + 0.20 * Math.cos(t * 0.48), y: 0.48 + 0.24 * Math.sin(t * 0.36), r: 0.68 },
                { c: c3, x: 0.50 + 0.26 * Math.sin(t * 0.32 + 1.8), y: 0.72 + 0.16 * Math.cos(t * 0.52), r: 0.62 }
            ];
            for (const b of blobs) {
                const bx = w * b.x;
                const by = h * b.y;
                const br = Math.max(w, h) * b.r * (0.95 + STATE.bass * 0.12 * CFG.zoomPulse);
                const g = ctx.createRadialGradient(bx, by, 4, bx, by, br);
                g.addColorStop(0, rgbCss(b.c, Math.min(0.85, 0.52 * glow * bgMul)));
                g.addColorStop(0.55, rgbCss(b.c, Math.min(0.55, 0.24 * glow * bgMul)));
                g.addColorStop(1, "rgba(0,0,0,0)");
                ctx.fillStyle = g;
                ctx.fillRect(0, 0, w, h);
            }
        }
        ctx.globalCompositeOperation = "source-over";
    }

    const VERTEX_SHADER = `
        attribute vec2 a_pos;
        void main() {
            gl_Position = vec4(a_pos, 0.0, 1.0);
        }
    `;

    const FRAGMENT_SHADER = `
        precision highp float;
        uniform vec2 u_res;
        uniform float u_phase;
        uniform float u_warpPhase;
        uniform float u_rotPhase;
        uniform float u_bass;
        uniform float u_mid;
        uniform float u_high;
        uniform float u_beat;
        uniform float u_zoomPulse;
        uniform float u_react;
        uniform float u_glow;
        uniform float u_isBg;
        uniform int u_mode;
        uniform vec3 u_col1;
        uniform vec3 u_col2;
        uniform vec3 u_col3;
        uniform sampler2D u_specTex;

        float hash21(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
        }

        // MODE 0: SILKY NORTHERN AURORA WAVES (Replaces ugly fractals with smooth velvet light curtains!)
        vec3 renderAuroraWaves(vec2 uv) {
            vec3 col = mix(u_col3, u_col1, 0.4) * 0.08 + vec3(0.015, 0.02, 0.05);
            vec2 p = uv * (1.1 - u_bass * 0.08 * u_zoomPulse);
            float t = u_phase * 0.75;

            for (int i = 0; i < 4; i++) {
                float fi = float(i);
                float freq = 1.6 + fi * 0.55;
                float speed = t * (0.65 + fi * 0.18) + fi * 1.9;
                float amp = (0.28 + 0.09 * fi) * (1.0 + u_bass * 0.28 * u_react + u_mid * 0.16 * u_react);
                float wave = sin(p.x * freq + speed) * amp
                           + cos(p.x * (freq * 1.7) - u_warpPhase * 0.55 + fi) * (amp * 0.42);
                float offsetY = (fi - 1.5) * 0.34;
                float d = abs(p.y - offsetY - wave);

                float ribbon = exp(-d * max(1.7, 4.2 - u_beat * 1.35 * u_react)) * (0.52 + u_beat * 0.35 * u_react);
                float core = (0.022 + 0.016 * u_beat * u_react) / (d * d + 0.026);

                vec3 c = mix(u_col1, u_col2, 0.5 + 0.5 * sin(p.x * 0.8 + fi * 1.4 + t * 0.3 + u_mid * 0.9 * u_react));
                c = mix(c, u_col3, fi / 3.0);

                col += c * (ribbon + core * 0.45) * (0.45 + 0.35 * u_glow) * (1.0 + u_beat * 0.42 * u_react);
            }

            float vig = 1.0 - 0.25 * dot(uv * 0.65, uv * 0.65);
            return col * vig;
        }

        // MODE 1: SILKY LIQUID MESH GRADIENT
        vec3 renderLiquidGradient(vec2 uv) {
            vec2 p = uv * (1.30 - u_bass * 0.10 * u_zoomPulse);
            float t = u_phase * 0.80;

            for (int i = 1; i < 4; i++) {
                float fi = float(i);
                p.x += 0.36 / fi * sin(fi * 2.1 * p.y + t + fi * 0.7);
                p.y += 0.36 / fi * cos(fi * 2.1 * p.x + u_warpPhase * 0.70);
            }

            float w1 = 0.5 + 0.5 * sin(p.x * 2.0 + t);
            float w2 = 0.5 + 0.5 * cos(p.y * 2.0 - t * 0.8);
            float w3 = 0.5 + 0.5 * sin((p.x + p.y) * 1.5 + u_warpPhase);

            vec3 col = mix(u_col1, u_col2, w1);
            col = mix(col, u_col3, w2 * 0.72);
            col += mix(u_col1, u_col3, 0.5) * (w3 * w3) * (0.28 + u_beat * 0.72 * u_react + u_bass * 0.25 * u_react) * u_glow;

            float vig = 1.0 - 0.32 * dot(uv * 0.65, uv * 0.65);
            return col * vig;
        }

        // MODE 2: LIGHTSPEED HYPERSPACE WARP STARS (Long glowing radial star trails flying past!)
        vec3 renderLightspeedStars(vec2 uv) {
            // Subtle flight drift & zoom react
            vec2 drift = vec2(sin(u_phase * 0.28), cos(u_phase * 0.21)) * 0.055;
            vec2 p = (uv - drift) * (1.0 - u_bass * 0.07 * u_zoomPulse);

            float r = length(p);
            float a = atan(p.y, p.x);

            // Deep space atmospheric backdrop + faint center hyperspace glow
            vec3 spaceGlow = mix(u_col3, u_col1, 0.5 + 0.5 * sin(a * 2.0 + u_phase * 0.2));
            vec3 col = vec3(0.010, 0.012, 0.032) + spaceGlow * (0.10 * exp(-r * 1.4));

            float logR = log(max(r, 0.002));
            float PI2 = 6.2831853;

            // 3 depth layers of stars streaming toward the camera at lightspeed
            for (float layer = 0.0; layer < 3.0; layer += 1.0) {
                float N = 34.0 + layer * 18.0;
                float aStep = PI2 / N;
                float rStep = 0.90;
                float spd = u_warpPhase * (1.15 + layer * 0.42);
                float flowLogR = logR - spd;

                float ia0 = floor((a + 3.14159265) / aStep);
                float ir0 = floor(flowLogR / rStep);

                // Check current + outer radial cell (dr = 0..1) and angular neighbors (-1..1) -> ZERO seam clipping!
                for (float dr = 0.0; dr <= 1.0; dr += 1.0) {
                    float ir = ir0 + dr;
                    for (float da = -1.0; da <= 1.0; da += 1.0) {
                        float ia = mod(ia0 + da + N, N);

                        float h1 = hash21(vec2(ia + layer * 37.0, ir));
                        float h2 = hash21(vec2(ia * 1.7 + 11.3, ir + layer * 19.0));
                        float h3 = hash21(vec2(ia + 3.1, ir * 2.3 + layer * 7.0));

                        // Skip some cells for natural random star distribution
                        if (h1 < 0.28) continue;

                        float starAngle = -3.14159265 + (ia + 0.15 + 0.70 * h2) * aStep;
                        vec2 dir = vec2(cos(starAngle), sin(starAngle));

                        // Head advances forward along exp(logR), tail stretches behind it!
                        float headLog = (ir + 0.30 + 0.55 * h3) * rStep + spd;
                        float streakLogLen = (0.28 + 0.36 * h1) * (0.75 + u_beat * 0.45 * u_react);
                        float rHead = exp(headLog);
                        float rTail = exp(headLog - streakLogLen);

                        // Fade stars cleanly as they emerge from deep center and pass far edge
                        float lifeFade = smoothstep(0.025, 0.16, rHead) * (1.0 - smoothstep(1.35, 2.50, rTail));
                        if (lifeFade <= 0.001) continue;

                        float along = dot(p, dir);
                        if (along <= 0.0) continue;

                        float clampedAlong = clamp(along, rTail, rHead);
                        float perp = length(p - dir * clampedAlong);

                        float tAlong = clamp((along - rTail) / max(rHead - rTail, 0.0001), 0.0, 1.0);
                        float headBoost = smoothstep(0.0, 1.0, tAlong);
                        float tailFade = pow(tAlong, 1.45);

                        float thickness = mix(0.0008, 0.0038 + 0.0018 * h2, headBoost) * clamp(rHead * 0.75, 0.25, 1.35);
                        float streakMask = smoothstep(thickness * 3.0, 0.0, perp) * tailFade;
                        float aura = exp(-perp / max(thickness * 4.5, 0.002)) * tailFade * 0.32;

                        vec3 trailTint = mix(u_col1, u_col2, h3);
                        trailTint = mix(trailTint, u_col3, fract(h2 * 3.7) * 0.5);
                        vec3 starColor = mix(trailTint, vec3(1.0, 0.99, 1.0), pow(tAlong, 2.2) * 0.85);

                        float bright = (0.70 + 0.45 * h3) * (0.85 + 0.35 * u_glow) * (1.0 + u_beat * 0.35 * u_react);
                        col += starColor * (streakMask * 1.25 + aura) * lifeFade * bright;
                    }
                }
            }

            return col;
        }

        // MODE 3: AIMP-STYLE 32-BAND FREQUENCY SPECTRUM ANALYZER (Dark backdrop + LED bars + Peak Caps + Mirror)
        vec3 renderSpectrumBars(vec2 uv) {
            vec2 st = gl_FragCoord.xy / u_res.xy;
            // Deep dark studio gradient backdrop with subtle center-bottom beat ambient glow
            vec3 col = mix(vec3(0.010, 0.012, 0.020), vec3(0.020, 0.023, 0.036), st.y);
            vec2 glowCenter = vec2(0.5, (u_isBg > 0.5) ? 0.16 : 0.25);
            vec2 gd = (st - glowCenter) * vec2(1.15, 2.1);
            float amb = exp(-dot(gd, gd) * 3.8);
            col += mix(u_col1, u_col3, 0.45) * amb * (0.045 + u_beat * 0.065 * u_react) * u_glow;

            float baseY = (u_isBg > 0.5) ? 0.16 : 0.25;
            float maxH = (u_isBg > 0.5) ? 0.66 : 0.60;
            float x0 = 0.06;
            float x1 = 0.94;
            float spanX = x1 - x0;
            float fx = (st.x - x0) / spanX;

            // Thin horizontal baseline
            if (fx >= -0.01 && fx <= 1.01) {
                float lineMask = exp(-abs(st.y - baseY) * 520.0);
                col += mix(u_col1, vec3(1.0), 0.35) * lineMask * 0.42;
            }

            if (fx >= 0.0 && fx < 1.0) {
                float scaledX = fx * 32.0;
                float barIdx = clamp(floor(scaledX), 0.0, 31.0);
                float cellX = fract(scaledX);
                float barMask = smoothstep(0.12, 0.19, cellX) * (1.0 - smoothstep(0.81, 0.88, cellX));

                vec4 sp = texture2D(u_specTex, vec2((barIdx + 0.5) / 32.0, 0.5));
                float barH = max(0.014, sp.r);
                float peakH = max(barH, sp.g);

                // Bar color gradient: u_col1 (low) -> u_col2 (mid) -> luminous u_col3/white (high)
                float tintPos = barIdx / 31.0;
                vec3 lowC = mix(u_col1, u_col2, tintPos * 0.45);
                vec3 midC = mix(u_col2, u_col3, 0.35 + tintPos * 0.25);
                vec3 hiC = mix(u_col3, vec3(1.0, 0.98, 1.0), 0.38);

                float segCount = 28.0;
                float segGap = smoothstep(0.16, 0.26, fract(max(0.0, (st.y - baseY) / maxH) * segCount));

                if (st.y >= baseY && st.y <= baseY + maxH + 0.05) {
                    float yNorm = (st.y - baseY) / maxH;
                    vec3 bCol = (yNorm < 0.52) ? mix(lowC, midC, yNorm / 0.52) : mix(midC, hiC, clamp((yNorm - 0.52) / 0.48, 0.0, 1.0));

                    // Soft vertical ambient halo behind active bar
                    float haloX = exp(-pow((cellX - 0.5) * 2.4, 2.0) * 2.0);
                    float haloY = smoothstep(barH + 0.10, max(0.0, barH - 0.06), yNorm) * (0.30 + 0.70 * clamp(yNorm / max(0.02, barH), 0.0, 1.0));
                    col += bCol * haloX * haloY * barH * 0.20 * u_glow;

                    // Crisp segmented LED bar fill
                    float fillMask = (1.0 - smoothstep(barH - 0.008, barH + 0.008, yNorm)) * barMask * segGap;
                    col += bCol * fillMask * (0.88 + 0.32 * u_glow) * (0.94 + 0.24 * yNorm);

                    // Floating bright peak-hold cap
                    float capDist = abs(yNorm - peakH);
                    float capMask = (1.0 - smoothstep(0.008, 0.017, capDist)) * barMask;
                    vec3 capCol = mix(u_col3, vec3(1.0, 1.0, 1.0), 0.68);
                    col += capCol * capMask * (0.95 + 0.40 * u_glow) * smoothstep(0.018, 0.05, peakH);
                } else if (st.y < baseY) {
                    // Subtle studio floor mirror reflection below baseline
                    float refY = (baseY - st.y) / maxH;
                    float refFade = exp(-refY * 4.2) * 0.24;
                    float refFill = (1.0 - smoothstep(barH - 0.01, barH + 0.01, refY)) * barMask;
                    float refSeg = smoothstep(0.16, 0.28, fract(refY * segCount));
                    vec3 rCol = mix(lowC, midC, clamp(refY * 1.4, 0.0, 1.0));
                    col += rCol * refFill * refSeg * refFade * (0.75 + 0.30 * u_glow);
                }
            }

            return col;
        }

        void main() {
            vec2 uv = (gl_FragCoord.xy * 2.0 - u_res.xy) / min(u_res.x, u_res.y);
            vec3 color = vec3(0.0);

            if (u_mode == 0) {
                color = renderAuroraWaves(uv);
            } else if (u_mode == 1) {
                color = renderLiquidGradient(uv);
            } else if (u_mode == 2) {
                color = renderLightspeedStars(uv);
            } else {
                color = renderSpectrumBars(uv);
            }

            // Soft filmic tone-mapping + slightly deeper contrast in Live BG so track text stays super legible
            color = color / (1.0 + color * (u_mode == 3 ? 0.24 : 0.42));
            if (u_isBg > 0.5) {
                color *= (u_mode == 3 ? 0.88 : 0.80);
            }
            gl_FragColor = vec4(color, 1.0);
        }
    `;

    function initWebGL(canvas) {
        bindCanvasContextEvents(canvas);
        ctx2d = null;
        gl = null;
        program = null;

        const baseOpts = {
            alpha: true,
            premultipliedAlpha: true,
            antialias: false,
            depth: false,
            stencil: false,
            preserveDrawingBuffer: false
        };
        const candidates = [
            ["webgl", Object.assign({}, baseOpts, { powerPreference: IS_MACOS ? "low-power" : "default" })],
            ["webgl2", baseOpts],
            ["webgl", undefined]
        ];
        let pickedType = "";
        for (const [type, opts] of candidates) {
            try {
                const c = opts ? canvas.getContext(type, opts) : canvas.getContext(type);
                if (c) {
                    gl = c;
                    pickedType = type;
                    break;
                }
            } catch (_) {}
        }
        if (!gl) {
            lastGlDiag = { renderer: "none", vsOk: false, fsOk: false, linkOk: false, err: "getContext returned null" };
            return switchTo2DFallback(canvas);
        }

        const createShader = (type, src) => {
            const s = gl.createShader(type);
            if (!s) return { shader: null, ok: false, err: "createShader null" };
            gl.shaderSource(s, src);
            gl.compileShader(s);
            const ok = !!gl.getShaderParameter(s, gl.COMPILE_STATUS);
            const err = ok ? "" : String(gl.getShaderInfoLog(s) || "compile error");
            if (!ok) console.error("[AGY Shader Error]", err);
            return { shader: ok ? s : null, ok, err };
        };

        const vsRes = createShader(gl.VERTEX_SHADER, VERTEX_SHADER);
        const fsRes = createShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
        let linkOk = false;
        let errMsg = [vsRes.err, fsRes.err].filter(Boolean).join(" | ");

        if (vsRes.shader && fsRes.shader) {
            program = gl.createProgram();
            gl.attachShader(program, vsRes.shader);
            gl.attachShader(program, fsRes.shader);
            gl.linkProgram(program);
            linkOk = !!gl.getProgramParameter(program, gl.LINK_STATUS);
            if (!linkOk) {
                errMsg = String(gl.getProgramInfoLog(program) || "link error");
                console.error("[AGY Link Error]", errMsg);
            }
        }

        let gpuRenderer = "";
        try {
            const dbg = gl.getExtension("WEBGL_debug_renderer_info");
            gpuRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
        } catch (_) {}

        lastGlDiag = {
            ctxType: pickedType,
            renderer: gpuRenderer,
            vsOk: vsRes.ok,
            fsOk: fsRes.ok,
            linkOk,
            err: errMsg
        };

        if (!linkOk) {
            return switchTo2DFallback(canvas);
        }

        gl.useProgram(program);

        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, -1,1, 1,-1, 1,1]), gl.STATIC_DRAW);

        const posLoc = gl.getAttribLocation(program, "a_pos");
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

        uniforms = {
            res: gl.getUniformLocation(program, "u_res"),
            phase: gl.getUniformLocation(program, "u_phase"),
            warpPhase: gl.getUniformLocation(program, "u_warpPhase"),
            rotPhase: gl.getUniformLocation(program, "u_rotPhase"),
            bass: gl.getUniformLocation(program, "u_bass"),
            mid: gl.getUniformLocation(program, "u_mid"),
            high: gl.getUniformLocation(program, "u_high"),
            beat: gl.getUniformLocation(program, "u_beat"),
            zoomPulse: gl.getUniformLocation(program, "u_zoomPulse"),
            react: gl.getUniformLocation(program, "u_react"),
            glow: gl.getUniformLocation(program, "u_glow"),
            isBg: gl.getUniformLocation(program, "u_isBg"),
            mode: gl.getUniformLocation(program, "u_mode"),
            col1: gl.getUniformLocation(program, "u_col1"),
            col2: gl.getUniformLocation(program, "u_col2"),
            col3: gl.getUniformLocation(program, "u_col3"),
            specTex: gl.getUniformLocation(program, "u_specTex")
        };
        specTex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, specTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 32, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, specTexBytes);
        gl.uniform1i(uniforms.specTex, 0);
        rendererKind = pickedType || "webgl";
        glViewportDirty = true;
        return true;
    }

    function scheduleNextFrame(targetFps) {
        if (!isAnyVisualActive() || document.hidden) {
            stopRenderLoop();
            return;
        }
        if ((IS_MACOS && targetFps >= 55) || targetFps >= 115) {
            STATE.rafId = requestAnimationFrame(renderLoop);
        } else {
            // Anchored setTimeout avoids 240Hz empty rAF wakeups; 1ms precision is active via Guard timeBeginPeriod(1) during SSE
            const minFrameInterval = 1000.0 / targetFps;
            const nextDue = STATE.lastDrawTime > 0 ? (STATE.lastDrawTime + minFrameInterval) : (performance.now() + minFrameInterval);
            const remainMs = nextDue - performance.now();
            if (remainMs <= 4.5) {
                STATE.rafId = requestAnimationFrame(renderLoop);
            } else {
                const waitMs = Math.max(1, Math.floor(remainMs - 4.5));
                STATE.timerId = setTimeout(() => {
                    STATE.timerId = null;
                    if (isAnyVisualActive() && !document.hidden) {
                        STATE.rafId = requestAnimationFrame(renderLoop);
                    }
                }, waitMs);
            }
        }
    }

    function renderLoop(now) {
        STATE.rafId = null;
        if (!isAnyVisualActive() || document.hidden) {
            stopRenderLoop();
            return;
        }

        const isPlaying = getCachedIsPlaying(now);
        const hasActiveLiveAudio = ((now - STATE.liveAudioTs) < 600) && (STATE.liveBeat > 0.02 || STATE.liveBass > 0.02);
        const defaultCap = IS_MACOS ? 30 : 60;
        let targetFps = STATE.fullscreenOpen ? Math.max(60, CFG.bgFpsCap || 60) : (CFG.bgFpsCap || defaultCap);
        if (!STATE.windowFocused && !STATE.fullscreenOpen) {
            targetFps = IS_MACOS ? 12 : Math.min(targetFps, 30);
        } else if (!isPlaying && !hasActiveLiveAudio && !STATE.fullscreenOpen) {
            targetFps = IS_MACOS ? 15 : Math.min(targetFps, 30);
        }

        const minFrameInterval = 1000.0 / targetFps;
        const tolerance = Math.min(1.5, minFrameInterval * 0.16);
        const elapsedMs = now - STATE.lastDrawTime;
        if (elapsedMs + tolerance < minFrameInterval) {
            STATE.rafId = requestAnimationFrame(renderLoop);
            return;
        }

        if (elapsedMs > minFrameInterval * 2.5 || STATE.lastDrawTime === 0) {
            STATE.lastDrawTime = now;
        } else {
            STATE.lastDrawTime += minFrameInterval;
        }

        const rawFrameMs = STATE.lastStepTime ? (now - STATE.lastStepTime) : (1000.0 / targetFps);
        const stepDt = STATE.lastStepTime ? Math.min(0.05, Math.max(0.004, rawFrameMs * 0.001)) : (1.0 / targetFps);
        STATE.lastStepTime = now;

        const canvas = document.getElementById("agy-webgl-canvas");
        if (!canvas) return;
        if (!gl && !ctx2d && !initWebGL(canvas)) {
            sendDiag(canvas, [0, 0, 0, 0], -1, "init-fail", targetFps);
            return;
        }

        // Read window.innerWidth/Height (fixed inset:0) so we NEVER force a DOM layout reflow on React hover updates!
        const baseScale = (STATE.shaderMode === 2 || STATE.shaderMode === 3) ? (STATE.fullscreenOpen ? 0.85 : 0.62) : (STATE.fullscreenOpen ? 0.72 : 0.36);
        const w = Math.max(64, Math.floor(window.innerWidth * baseScale));
        const h = Math.max(64, Math.floor(window.innerHeight * baseScale));
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
            glViewportDirty = true;
        }

        stepSmoothAudioAndPhase(stepDt);

        if (gl) {
            if (glViewportDirty) {
                gl.viewport(0, 0, w, h);
                glViewportDirty = false;
            }
            gl.uniform2f(uniforms.res, w, h);
            gl.uniform1f(uniforms.phase, STATE.phaseTime);
            gl.uniform1f(uniforms.warpPhase, STATE.warpPhase);
            gl.uniform1f(uniforms.rotPhase, STATE.rotPhase);
            gl.uniform1f(uniforms.bass, STATE.bass);
            gl.uniform1f(uniforms.mid, STATE.mid);
            gl.uniform1f(uniforms.high, STATE.high);
            gl.uniform1f(uniforms.beat, STATE.beatPulse);
            gl.uniform1f(uniforms.zoomPulse, CFG.zoomPulse);
            gl.uniform1f(uniforms.react, CFG.beatReactivity);
            gl.uniform1f(uniforms.glow, CFG.glowIntensity);
            gl.uniform1f(uniforms.isBg, STATE.fullscreenOpen ? 0.0 : 1.0);
            gl.uniform1i(uniforms.mode, STATE.shaderMode);
            gl.uniform3fv(uniforms.col1, STATE.currentColors[0]);
            gl.uniform3fv(uniforms.col2, STATE.currentColors[1]);
            gl.uniform3fv(uniforms.col3, STATE.currentColors[2]);
            if (STATE.shaderMode === 3 && specTex) {
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, specTex);
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 32, 1, gl.RGBA, gl.UNSIGNED_BYTE, specTexBytes);
            }
            gl.drawArrays(gl.TRIANGLES, 0, 6);
        } else if (ctx2d) {
            render2DFallback(ctx2d, w, h);
        }

        framesDrawn++;
        if (((framesDrawn > 20 && framesDrawn <= 110) || (framesDrawn > 110 && framesDrawn <= 240)) && rawFrameMs > 0 && rawFrameMs < 250) {
            frameDeltas.push(rawFrameMs);
        }
        if (framesDrawn === 20) {
            let centerPixel = [0, 0, 0, 0];
            let glErr = 0;
            try {
                if (gl) {
                    const px = new Uint8Array(4);
                    gl.readPixels(Math.floor(w / 2), Math.floor(h / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
                    centerPixel = [px[0], px[1], px[2], px[3]];
                    glErr = gl.getError();
                } else if (ctx2d) {
                    const img = ctx2d.getImageData(Math.floor(w / 2), Math.floor(h / 2), 1, 1).data;
                    centerPixel = [img[0], img[1], img[2], img[3]];
                }
            } catch (_) {}
            lastDiagCenterPixel = centerPixel;
            lastDiagGlErr = glErr;
            sendDiag(canvas, centerPixel, glErr, "frame-20", targetFps);
            if (gl && (centerPixel[0] + centerPixel[1] + centerPixel[2] === 0) && glErr !== 0) {
                if (switchTo2DFallback(canvas)) {
                    const c2 = document.getElementById("agy-webgl-canvas");
                    if (c2 && ctx2d) {
                        c2.width = w;
                        c2.height = h;
                        render2DFallback(ctx2d, w, h);
                    }
                }
            }
        } else if (framesDrawn === 110) {
            sendDiag(canvas, lastDiagCenterPixel, lastDiagGlErr, "frame-110", targetFps);
            frameDeltas = [];
        } else if (framesDrawn === 240) {
            sendDiag(canvas, lastDiagCenterPixel, lastDiagGlErr, "frame-240", targetFps);
        }
        scheduleNextFrame(targetFps);
    }

    // =========================================================================
    // OFFSCREENCANVAS DEDICATED WORKER ENGINE (WINDOWS — BYPASSES BLINK MAIN THREAD)
    // =========================================================================
    function updateBeatBadge() {
        if (!STATE.fullscreenOpen) return;
        const badgeEl = document.getElementById("agy-beat-badge");
        if (!badgeEl) return;
        const nextBadge = `BPM: ${STATE.tempo} • Плавность: ${Math.round(CFG.smoothness * 100)}% • Скорость: ${CFG.flowSpeed.toFixed(2)}x`;
        if (STATE.lastBadgeText !== nextBadge) {
            STATE.lastBadgeText = nextBadge;
            badgeEl.textContent = nextBadge;
        }
    }

    function syncFullscreenUiTimer() {
        if (usingWorker && STATE.fullscreenOpen && !STATE.gameMode) {
            updatePlayerTransportUI();
            updateBeatBadge();
            if (!fullscreenUiTimer) {
                fullscreenUiTimer = setInterval(() => {
                    if (!STATE.fullscreenOpen || STATE.gameMode) {
                        clearInterval(fullscreenUiTimer);
                        fullscreenUiTimer = null;
                        return;
                    }
                    updatePlayerTransportUI();
                    updateBeatBadge();
                }, 250);
            }
        } else if (fullscreenUiTimer) {
            clearInterval(fullscreenUiTimer);
            fullscreenUiTimer = null;
        }
    }

    function syncWorkerConfig() {
        if (!usingWorker || !visWorker) return;
        visWorker.postMessage({
            type: "config",
            config: {
                smoothness: CFG.smoothness,
                flowSpeed: CFG.flowSpeed,
                beatReactivity: CFG.beatReactivity,
                zoomPulse: CFG.zoomPulse,
                glowIntensity: CFG.glowIntensity,
                audioGain: CFG.audioGain,
                bgFpsCap: CFG.bgFpsCap
            }
        });
    }

    function syncWorkerPalette() {
        if (!usingWorker || !visWorker) return;
        visWorker.postMessage({
            type: "palette",
            targetColors: STATE.targetColors.map((c) => [c[0], c[1], c[2]])
        });
    }

    function syncWorkerState() {
        if (!usingWorker || !visWorker) return;
        syncFullscreenUiTimer();
        visWorker.postMessage({
            type: "state",
            state: {
                active: isAnyVisualActive() && !isBonusImageActive(),
                fullscreenOpen: STATE.fullscreenOpen,
                liveBgOpen: STATE.liveBgOpen,
                gameMode: STATE.gameMode,
                shaderMode: STATE.shaderMode,
                windowFocused: STATE.windowFocused,
                isPlaying: STATE.isPlaying,
                hidden: !!document.hidden,
                winW: window.innerWidth,
                winH: window.innerHeight,
                tempo: STATE.tempo
            }
        });
    }

    function createVisWorkerSource() {
        return `
(function() {
    let canvas = null;
    let gl = null;
    let program = null;
    let uniforms = {};
    let lastGlDiag = {};
    let glViewportDirty = true;
    let curW = 0, curH = 0;

    let cfg = { smoothness: 0.94, flowSpeed: 0.55, beatReactivity: 0.55, zoomPulse: 0.12, glowIntensity: 1.0, audioGain: 1.20, bgFpsCap: 60 };
    let st = { active: false, fullscreenOpen: false, liveBgOpen: true, gameMode: false, shaderMode: 2, windowFocused: true, isPlaying: false, hidden: false, winW: 1280, winH: 720, tempo: 120 };

    let targetColors = [[0.08, 0.92, 0.65], [0.12, 0.58, 0.96], [0.58, 0.22, 0.95]];
    let currentColors = [[0.08, 0.92, 0.65], [0.12, 0.58, 0.96], [0.58, 0.22, 0.95]];

    let bass = 0, mid = 0.12, high = 0.08, beatPulse = 0;
    let rawBass = 0, rawMid = 0.12, rawHigh = 0.08, rawBeat = 0;
    let phaseTime = 0, warpPhase = 0, rotPhase = 0;
    let lastDrawTime = 0, lastStepTime = 0, smoothedDt = 1.0 / 60.0;
    let rafId = 0;
    let framesDrawn = 0;
    let frameDeltas = [];
    let drawMsSamples = [];
    let lastCenterPixel = [0, 0, 0, 0];
    let lastGlErr = 0;
    let lastBeatPostTs = 0;

    let sseSource = null;
    let sseRetryTimer = 0;
    let sseConnected = false;
    let sseMsgCount = 0;
    let sseWindowStart = 0;
    let sseRateHz = 0;
    let liveAudioTs = 0;
    let liveBass = 0, liveMid = 0, liveHigh = 0, liveBeat = 0;
    const liveBars = new Float32Array(32);
    const bars = new Float32Array(32);
    const peaks = new Float32Array(32);
    const peakHold = new Float32Array(32);
    const peakVel = new Float32Array(32);
    const specTexBytes = new Uint8Array(32 * 4);
    let specTex = null;

    let vsSrc = "", fsSrc = "";

    function stopSse() {
        if (sseRetryTimer) { clearTimeout(sseRetryTimer); sseRetryTimer = 0; }
        if (sseSource) {
            try { sseSource.close(); } catch (_) {}
            sseSource = null;
        }
        if (sseConnected) {
            sseConnected = false;
            postMessage({ type: "sse", connected: false });
        }
    }

    function startSse() {
        if (!st.active || st.hidden || sseSource) return;
        if (sseRetryTimer) { clearTimeout(sseRetryTimer); sseRetryTimer = 0; }
        try {
            const es = new EventSource("http://127.0.0.1:29876/stream");
            sseSource = es;
            es.onopen = function() {
                sseConnected = true;
                postMessage({ type: "sse", connected: true });
            };
            es.onmessage = function(ev) {
                try {
                    const arr = JSON.parse(ev.data);
                    if (Array.isArray(arr) && arr.length >= 5) {
                        const b = Number(arr[0]);
                        const m = Number(arr[1]);
                        const h = Number(arr[2]);
                        const bt = Number(arr[3]);
                        const cs2 = Number(arr[4]);
                        if (Number.isFinite(b) && Number.isFinite(m) && Number.isFinite(h) && Number.isFinite(bt)) {
                            const nowMs = performance.now();
                            liveBass = b; liveMid = m; liveHigh = h; liveBeat = bt;
                            liveAudioTs = nowMs;
                            if (arr.length >= 6 && Array.isArray(arr[5]) && arr[5].length >= 32) {
                                for (let bi = 0; bi < 32; bi++) {
                                    const bv = Number(arr[5][bi]);
                                    liveBars[bi] = Number.isFinite(bv) ? Math.max(0, Math.min(1, bv * 0.01)) : 0;
                                }
                            }
                            if (!sseConnected) {
                                sseConnected = true;
                                postMessage({ type: "sse", connected: true });
                            }
                            if (!sseWindowStart) {
                                sseWindowStart = nowMs;
                                sseMsgCount = 1;
                            } else {
                                sseMsgCount++;
                                const span = nowMs - sseWindowStart;
                                if (span >= 1000) {
                                    sseRateHz = Number(((sseMsgCount * 1000) / span).toFixed(1));
                                    sseWindowStart = nowMs;
                                    sseMsgCount = 0;
                                }
                            }
                        }
                        if (cs2 === 1) {
                            postMessage({ type: "cs2", running: true });
                        }
                    }
                } catch (_) {}
            };
            es.onerror = function() {
                if (sseSource === es) {
                    try { es.close(); } catch (_) {}
                    sseSource = null;
                }
                if (sseConnected) {
                    sseConnected = false;
                    postMessage({ type: "sse", connected: false });
                }
                if (st.active && !st.hidden && !sseRetryTimer) {
                    sseRetryTimer = setTimeout(function() {
                        sseRetryTimer = 0;
                        startSse();
                    }, 4000);
                }
            };
        } catch (_) {
            sseConnected = false;
            postMessage({ type: "sse", connected: false });
        }
    }

    function stopLoop() {
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
        }
        stopSse();
    }

    function initGL() {
        gl = null; program = null;
        if (!canvas) return false;
        const baseOpts = {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
            preserveDrawingBuffer: false,
            powerPreference: "default"
        };
        const candidates = [
            ["webgl", baseOpts],
            ["webgl2", baseOpts],
            ["webgl", undefined]
        ];
        let pickedType = "";
        for (let i = 0; i < candidates.length; i++) {
            const type = candidates[i][0];
            const opts = candidates[i][1];
            try {
                const c = opts ? canvas.getContext(type, opts) : canvas.getContext(type);
                if (c) { gl = c; pickedType = type; break; }
            } catch (_) {}
        }
        if (!gl) {
            lastGlDiag = { renderer: "none", vsOk: false, fsOk: false, linkOk: false, err: "Offscreen getContext null" };
            return false;
        }
        const compile = function(type, src) {
            const s = gl.createShader(type);
            if (!s) return { shader: null, ok: false, err: "createShader null" };
            gl.shaderSource(s, src);
            gl.compileShader(s);
            const ok = !!gl.getShaderParameter(s, gl.COMPILE_STATUS);
            return { shader: ok ? s : null, ok: ok, err: ok ? "" : String(gl.getShaderInfoLog(s) || "compile error") };
        };
        const vsRes = compile(gl.VERTEX_SHADER, vsSrc);
        const fsRes = compile(gl.FRAGMENT_SHADER, fsSrc);
        let linkOk = false;
        let errMsg = [vsRes.err, fsRes.err].filter(Boolean).join(" | ");
        if (vsRes.shader && fsRes.shader) {
            program = gl.createProgram();
            gl.attachShader(program, vsRes.shader);
            gl.attachShader(program, fsRes.shader);
            gl.linkProgram(program);
            linkOk = !!gl.getProgramParameter(program, gl.LINK_STATUS);
            if (!linkOk) errMsg = String(gl.getProgramInfoLog(program) || "link error");
        }
        let gpuRenderer = "";
        try {
            const dbg = gl.getExtension("WEBGL_debug_renderer_info");
            gpuRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
        } catch (_) {}
        lastGlDiag = { ctxType: pickedType, renderer: gpuRenderer, vsOk: vsRes.ok, fsOk: fsRes.ok, linkOk: linkOk, err: errMsg };
        if (!linkOk) return false;

        gl.useProgram(program);
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, -1,1, 1,-1, 1,1]), gl.STATIC_DRAW);
        const posLoc = gl.getAttribLocation(program, "a_pos");
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
        uniforms = {
            res: gl.getUniformLocation(program, "u_res"),
            phase: gl.getUniformLocation(program, "u_phase"),
            warpPhase: gl.getUniformLocation(program, "u_warpPhase"),
            rotPhase: gl.getUniformLocation(program, "u_rotPhase"),
            bass: gl.getUniformLocation(program, "u_bass"),
            mid: gl.getUniformLocation(program, "u_mid"),
            high: gl.getUniformLocation(program, "u_high"),
            beat: gl.getUniformLocation(program, "u_beat"),
            zoomPulse: gl.getUniformLocation(program, "u_zoomPulse"),
            react: gl.getUniformLocation(program, "u_react"),
            glow: gl.getUniformLocation(program, "u_glow"),
            isBg: gl.getUniformLocation(program, "u_isBg"),
            mode: gl.getUniformLocation(program, "u_mode"),
            col1: gl.getUniformLocation(program, "u_col1"),
            col2: gl.getUniformLocation(program, "u_col2"),
            col3: gl.getUniformLocation(program, "u_col3"),
            specTex: gl.getUniformLocation(program, "u_specTex")
        };
        specTex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, specTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 32, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, specTexBytes);
        gl.uniform1i(uniforms.specTex, 0);
        glViewportDirty = true;
        return true;
    }

    function sendWorkerDiag(stage, targetFps) {
        let avgFrameMs = 0, p95FrameMs = 0, maxFrameMs = 0, actualFps = 0, avgDrawMs = 0;
        if (frameDeltas.length > 0) {
            const sorted = frameDeltas.slice().sort(function(a, b) { return a - b; });
            let sum = 0;
            for (let i = 0; i < sorted.length; i++) sum += sorted[i];
            avgFrameMs = sum / sorted.length;
            p95FrameMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
            maxFrameMs = sorted[sorted.length - 1];
            actualFps = avgFrameMs > 0 ? 1000.0 / avgFrameMs : 0;
        }
        if (drawMsSamples.length > 0) {
            let dSum = 0;
            for (let i = 0; i < drawMsSamples.length; i++) dSum += drawMsSamples[i];
            avgDrawMs = dSum / drawMsSamples.length;
        }
        postMessage({
            type: "diag",
            payload: {
                stage: stage,
                rendererKind: "offscreen-webgl",
                lastGlDiag: lastGlDiag,
                isContextLost: !!(gl && gl.isContextLost && gl.isContextLost()),
                canvasW: curW,
                canvasH: curH,
                shaderMode: st.shaderMode,
                liveBgOpen: st.liveBgOpen,
                gameMode: st.gameMode,
                phaseTime: Number(phaseTime.toFixed(3)),
                colors: currentColors[0].map(function(v) { return Number(v.toFixed(3)); }),
                centerPixel: lastCenterPixel,
                glErr: lastGlErr,
                framesDrawn: framesDrawn,
                targetFps: targetFps,
                bgFpsCap: cfg.bgFpsCap,
                windowFocused: st.windowFocused,
                actualFps: Number(actualFps.toFixed(1)),
                avgFrameMs: Number(avgFrameMs.toFixed(2)),
                p95FrameMs: Number(p95FrameMs.toFixed(2)),
                maxFrameMs: Number(maxFrameMs.toFixed(2)),
                avgDrawMs: Number(avgDrawMs.toFixed(3)),
                sseConnected: sseConnected,
                sseRateHz: sseRateHz,
                liveAudioActive: (performance.now() - liveAudioTs) < 600
            }
        });
    }

    function stepAudioAndPhase(dt, now) {
        const safeDt = Number.isFinite(dt) ? Math.min(0.05, Math.max(0.004, dt)) : (1.0 / 60.0);
        if (!Number.isFinite(smoothedDt)) smoothedDt = 1.0 / 60.0;
        smoothedDt += (safeDt - smoothedDt) * 0.16;
        const smoothDt = Number.isFinite(smoothedDt) ? smoothedDt : (1.0 / 60.0);

        const gain = Math.max(0.3, Math.min(3.0, Number.isFinite(cfg.audioGain) ? cfg.audioGain : 1.20));
        const boost = function(v) {
            const x = Math.max(0, v) * gain;
            return x <= 0.85 ? x : Math.min(1.0, 0.85 + (1.0 - Math.exp(-(x - 0.85) * 2.2)) * 0.15);
        };

        const hasLiveAudio = (now - liveAudioTs) < 600;
        if (hasLiveAudio) {
            rawBass = boost(liveBass); rawMid = boost(liveMid); rawHigh = boost(liveHigh); rawBeat = boost(liveBeat);
        } else if (!st.isPlaying) {
            rawBass = 0; rawMid = 0.12; rawHigh = 0.08; rawBeat = 0;
        } else {
            const bps = (Number.isFinite(st.tempo) && st.tempo > 0 ? st.tempo : 120) / 60.0;
            const wave = 0.5 - 0.5 * Math.cos((now * 0.001) * bps * Math.PI * 2.0);
            const kick = Math.pow(Math.max(0, wave), 1.8);
            rawBass = kick * 0.75;
            rawMid = 0.4 + 0.25 * Math.sin(now * 0.0018);
            rawHigh = 0.35 + 0.2 * Math.cos(now * 0.0031);
            rawBeat = kick;
        }

        const smooth = Math.min(0.985, Math.max(0.15, Number.isFinite(cfg.smoothness) ? cfg.smoothness : 0.94));
        const attackRate = 18.0 + (1.0 - smooth) * 24.0;
        const attackAlpha = 1.0 - Math.exp(-smoothDt * attackRate);
        const releaseRate = 2.8 + (1.0 - smooth) * 9.5;
        const releaseAlpha = 1.0 - Math.exp(-smoothDt * releaseRate);
        const follow = function(cur, raw) { return cur + (raw - cur) * (raw > cur ? attackAlpha : releaseAlpha); };

        bass = follow(bass, rawBass);
        mid = follow(mid, rawMid);
        high = follow(high, rawHigh);
        beatPulse = follow(beatPulse, rawBeat);

        const colAlpha = Math.min(1.0, smoothDt * 1.8);
        for (let c = 0; c < 3; c++) {
            for (let k = 0; k < 3; k++) {
                currentColors[c][k] += (targetColors[c][k] - currentColors[c][k]) * colAlpha;
            }
        }

        const baseSpeed = Number.isFinite(cfg.flowSpeed) ? cfg.flowSpeed : 0.55;
        const react = Number.isFinite(cfg.beatReactivity) ? cfg.beatReactivity : 0.55;
        phaseTime += smoothDt * baseSpeed * (1.0 + mid * 0.35 * react);
        warpPhase += smoothDt * baseSpeed * (1.0 + bass * 0.42 * react);
        rotPhase  += smoothDt * baseSpeed * 0.20 * (1.0 + beatPulse * 0.25 * react);

        if (st.shaderMode === 3) {
            const barGain = 0.55 + 0.65 * react;
            const barAtk = 1.0 - Math.exp(-smoothDt * (22.0 + (1.0 - smooth) * 28.0));
            const barRel = 1.0 - Math.exp(-smoothDt * (4.5 + (1.0 - smooth) * 11.0));
            for (let i = 0; i < 32; i++) {
                let targetVal = 0;
                if (hasLiveAudio) {
                    targetVal = boost(liveBars[i]) * barGain;
                } else if (st.isPlaying) {
                    const x = i / 31.0;
                    const env = Math.max(0.18, 1.0 - Math.abs(x - 0.35) * 0.85);
                    const wave = 0.5 + 0.5 * Math.sin(phaseTime * 3.8 + i * 0.55) * Math.cos(warpPhase * 2.1 - i * 0.28);
                    const bandMix = x < 0.30 ? bass : (x < 0.70 ? mid : high);
                    targetVal = Math.min(1.0, (0.14 + bandMix * 0.72 + beatPulse * 0.30 * (1.0 - x * 0.6)) * env * (0.65 + 0.35 * wave) * barGain);
                }
                if (targetVal > 1.0) targetVal = 1.0;
                const a = targetVal > bars[i] ? barAtk : barRel;
                bars[i] += (targetVal - bars[i]) * a;
                if (bars[i] < 0.002) bars[i] = 0;
                if (bars[i] >= peaks[i]) {
                    peaks[i] = bars[i];
                    peakHold[i] = 0.16;
                    peakVel[i] = 0.0;
                } else if (peakHold[i] > 0) {
                    peakHold[i] -= smoothDt;
                } else {
                    peakVel[i] += smoothDt * 2.1;
                    peaks[i] = Math.max(bars[i], peaks[i] - peakVel[i] * smoothDt);
                }
                const o = i * 4;
                specTexBytes[o] = Math.max(0, Math.min(255, Math.round(bars[i] * 255)));
                specTexBytes[o + 1] = Math.max(0, Math.min(255, Math.round(peaks[i] * 255)));
                specTexBytes[o + 2] = 0;
                specTexBytes[o + 3] = 255;
            }
        }

        if (st.fullscreenOpen && (now - lastBeatPostTs) >= 50) {
            lastBeatPostTs = now;
            postMessage({ type: "beat", beatPulse: beatPulse });
        }
    }

    function loop(now) {
        rafId = 0;
        if (!st.active || st.hidden) {
            stopLoop();
            return;
        }
        let targetFps = st.fullscreenOpen ? Math.max(60, cfg.bgFpsCap || 60) : (cfg.bgFpsCap || 60);
        const hasActiveLiveAudio = ((now - liveAudioTs) < 600) && (liveBeat > 0.02 || liveBass > 0.02);
        if (!st.windowFocused && !st.fullscreenOpen) {
            targetFps = Math.min(targetFps, 30);
        } else if (!st.isPlaying && !hasActiveLiveAudio && !st.fullscreenOpen) {
            targetFps = Math.min(targetFps, 30);
        }

        const minFrameInterval = 1000.0 / targetFps;
        const tolerance = Math.min(1.5, minFrameInterval * 0.16);
        const elapsedMs = now - lastDrawTime;
        if (elapsedMs + tolerance < minFrameInterval) {
            rafId = requestAnimationFrame(loop);
            return;
        }
        if (elapsedMs > minFrameInterval * 2.5 || lastDrawTime === 0) {
            lastDrawTime = now;
        } else {
            lastDrawTime += minFrameInterval;
        }

        const rawFrameMs = lastStepTime ? (now - lastStepTime) : (1000.0 / targetFps);
        const stepDt = lastStepTime ? Math.min(0.05, Math.max(0.004, rawFrameMs * 0.001)) : (1.0 / targetFps);
        lastStepTime = now;

        if (!gl || !program) {
            if (!initGL()) {
                postMessage({ type: "fallback", diag: lastGlDiag });
                stopLoop();
                return;
            }
        }
        if (gl.isContextLost && gl.isContextLost()) {
            rafId = requestAnimationFrame(loop);
            return;
        }

        const drawStart = performance.now();
        const baseScale = (st.shaderMode === 2 || st.shaderMode === 3) ? (st.fullscreenOpen ? 0.85 : 0.62) : (st.fullscreenOpen ? 0.72 : 0.36);
        const w = Math.max(64, Math.floor((st.winW || 1280) * baseScale));
        const h = Math.max(64, Math.floor((st.winH || 720) * baseScale));
        if (curW !== w || curH !== h) {
            curW = w; curH = h;
            canvas.width = w;
            canvas.height = h;
            glViewportDirty = true;
        }
        if (glViewportDirty) {
            gl.viewport(0, 0, w, h);
            glViewportDirty = false;
        }

        stepAudioAndPhase(stepDt, now);

        gl.uniform2f(uniforms.res, w, h);
        gl.uniform1f(uniforms.phase, phaseTime);
        gl.uniform1f(uniforms.warpPhase, warpPhase);
        gl.uniform1f(uniforms.rotPhase, rotPhase);
        gl.uniform1f(uniforms.bass, bass);
        gl.uniform1f(uniforms.mid, mid);
        gl.uniform1f(uniforms.high, high);
        gl.uniform1f(uniforms.beat, beatPulse);
        gl.uniform1f(uniforms.zoomPulse, cfg.zoomPulse);
        gl.uniform1f(uniforms.react, cfg.beatReactivity);
        gl.uniform1f(uniforms.glow, cfg.glowIntensity);
        gl.uniform1f(uniforms.isBg, st.fullscreenOpen ? 0.0 : 1.0);
        gl.uniform1i(uniforms.mode, st.shaderMode);
        gl.uniform3fv(uniforms.col1, currentColors[0]);
        gl.uniform3fv(uniforms.col2, currentColors[1]);
        gl.uniform3fv(uniforms.col3, currentColors[2]);
        if (st.shaderMode === 3 && specTex) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, specTex);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 32, 1, gl.RGBA, gl.UNSIGNED_BYTE, specTexBytes);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 6);

        const drawMs = performance.now() - drawStart;
        framesDrawn++;
        if (((framesDrawn > 20 && framesDrawn <= 110) || (framesDrawn > 110 && framesDrawn <= 240)) && rawFrameMs > 0 && rawFrameMs < 250) {
            frameDeltas.push(rawFrameMs);
            drawMsSamples.push(drawMs);
        }
        if (framesDrawn === 20) {
            try {
                const px = new Uint8Array(4);
                gl.readPixels(Math.floor(w / 2), Math.floor(h / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
                lastCenterPixel = [px[0], px[1], px[2], px[3]];
                lastGlErr = gl.getError();
            } catch (_) {}
            sendWorkerDiag("frame-20", targetFps);
            if ((lastCenterPixel[0] + lastCenterPixel[1] + lastCenterPixel[2] === 0) && lastGlErr !== 0) {
                postMessage({ type: "fallback", diag: lastGlDiag });
                stopLoop();
                return;
            }
        } else if (framesDrawn === 110) {
            sendWorkerDiag("frame-110", targetFps);
            frameDeltas = [];
            drawMsSamples = [];
        } else if (framesDrawn === 240) {
            sendWorkerDiag("frame-240", targetFps);
        }

        if (st.active && !st.hidden) {
            rafId = requestAnimationFrame(loop);
        }
    }

    function ensureRunning() {
        if (st.active && !st.hidden) {
            startSse();
            if (!rafId) {
                lastDrawTime = 0;
                lastStepTime = performance.now();
                rafId = requestAnimationFrame(loop);
            }
        } else {
            stopLoop();
        }
    }

    self.onmessage = function(ev) {
        const msg = ev.data;
        if (!msg || !msg.type) return;
        if (msg.type === "init") {
            canvas = msg.canvas;
            vsSrc = msg.vsSource;
            fsSrc = msg.fsSource;
            cfg = Object.assign({}, cfg, msg.config || {});
            st = Object.assign({}, st, msg.state || {});
            st.winW = msg.winW || st.winW;
            st.winH = msg.winH || st.winH;
            if (Array.isArray(msg.targetColors) && msg.targetColors.length === 3) {
                targetColors = msg.targetColors.map(function(c) { return [c[0], c[1], c[2]]; });
                currentColors = msg.targetColors.map(function(c) { return [c[0], c[1], c[2]]; });
            }
            if (canvas) {
                canvas.addEventListener("webglcontextlost", function(e) {
                    e.preventDefault();
                    gl = null; program = null;
                });
                canvas.addEventListener("webglcontextrestored", function() {
                    gl = null; program = null; glViewportDirty = true;
                    ensureRunning();
                });
            }
            if (!initGL()) {
                postMessage({ type: "fallback", diag: lastGlDiag });
                return;
            }
            ensureRunning();
        } else if (msg.type === "config") {
            cfg = Object.assign({}, cfg, msg.config || {});
        } else if (msg.type === "palette") {
            if (Array.isArray(msg.targetColors) && msg.targetColors.length === 3) {
                targetColors = msg.targetColors.map(function(c) { return [c[0], c[1], c[2]]; });
            }
        } else if (msg.type === "state") {
            st = Object.assign({}, st, msg.state || {});
            ensureRunning();
        } else if (msg.type === "resize") {
            st.winW = msg.winW || st.winW;
            st.winH = msg.winH || st.winH;
        }
    };
})();
`;
    }

    function fallbackFromWorker() {
        if (fullscreenUiTimer) {
            clearInterval(fullscreenUiTimer);
            fullscreenUiTimer = null;
        }
        if (visWorker) {
            try { visWorker.terminate(); } catch (_) {}
            visWorker = null;
        }
        if (visWorkerUrl) {
            try { URL.revokeObjectURL(visWorkerUrl); } catch (_) {}
            visWorkerUrl = null;
        }
        usingWorker = false;
        const oldCanvas = document.getElementById("agy-webgl-canvas");
        if (oldCanvas && oldCanvas.parentElement) {
            const fresh = document.createElement("canvas");
            fresh.id = "agy-webgl-canvas";
            oldCanvas.parentElement.replaceChild(fresh, oldCanvas);
        }
        gl = null;
        ctx2d = null;
        program = null;
        glViewportDirty = true;
        if (isAnyVisualActive() && !document.hidden) {
            startAudioStream();
            if (!STATE.rafId && !STATE.timerId) {
                STATE.lastDrawTime = 0;
                STATE.lastStepTime = performance.now();
                STATE.rafId = requestAnimationFrame(renderLoop);
            }
        }
    }

    function startVisWorker(canvas) {
        if (!CAN_OFFSCREEN_WORKER || usingWorker || !canvas) return false;
        try {
            const offscreen = canvas.transferControlToOffscreen();
            const blob = new Blob([createVisWorkerSource()], { type: "application/javascript" });
            visWorkerUrl = URL.createObjectURL(blob);
            visWorker = new Worker(visWorkerUrl);
            visWorker.onmessage = (ev) => {
                const msg = ev.data;
                if (!msg || !msg.type) return;
                if (msg.type === "sse") {
                    STATE.sseConnected = !!msg.connected;
                } else if (msg.type === "cs2") {
                    if (msg.running && !STATE.cs2Detected) {
                        STATE.cs2Detected = true;
                        if (!STATE.gameMode) setGameMode(true, "cs2");
                    }
                } else if (msg.type === "beat") {
                    if (STATE.fullscreenOpen) {
                        const coverEl = document.getElementById("agy-track-cover");
                        if (coverEl) {
                            const scale = 1.0 + (msg.beatPulse || 0) * 0.08 * CFG.zoomPulse;
                            coverEl.style.transform = `scale(${scale.toFixed(3)})`;
                        }
                    }
                } else if (msg.type === "diag") {
                    try {
                        const overlay = document.getElementById("agy-visualizer-overlay");
                        const mainEl = document.getElementById("main");
                        const topEl = document.querySelector(".Root__top-container");
                        const cEl = document.getElementById("agy-webgl-canvas");
                        const rect = cEl ? cEl.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0 };
                        const payload = Object.assign({}, msg.payload || {}, {
                            rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
                            overlayDisplay: overlay ? window.getComputedStyle(overlay).display : "missing",
                            overlayZ: overlay ? window.getComputedStyle(overlay).zIndex : "missing",
                            mainBg: mainEl ? window.getComputedStyle(mainEl).backgroundColor : "missing",
                            topBg: topEl ? window.getComputedStyle(topEl).backgroundColor : "missing",
                            beatsCount: STATE.beats ? STATE.beats.length : 0
                        });
                        fetch("http://127.0.0.1:29876/diag", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify(payload)
                        }).catch(() => {});
                    } catch (_) {}
                } else if (msg.type === "fallback") {
                    fallbackFromWorker();
                }
            };
            visWorker.onerror = () => {
                fallbackFromWorker();
            };
            usingWorker = true;
            visWorker.postMessage({
                type: "init",
                canvas: offscreen,
                vsSource: VERTEX_SHADER,
                fsSource: FRAGMENT_SHADER,
                config: {
                    smoothness: CFG.smoothness,
                    flowSpeed: CFG.flowSpeed,
                    beatReactivity: CFG.beatReactivity,
                    zoomPulse: CFG.zoomPulse,
                    glowIntensity: CFG.glowIntensity,
                    audioGain: CFG.audioGain,
                    bgFpsCap: CFG.bgFpsCap
                },
                state: {
                    active: isAnyVisualActive(),
                    fullscreenOpen: STATE.fullscreenOpen,
                    liveBgOpen: STATE.liveBgOpen,
                    gameMode: STATE.gameMode,
                    shaderMode: STATE.shaderMode,
                    windowFocused: STATE.windowFocused,
                    isPlaying: STATE.isPlaying,
                    hidden: !!document.hidden,
                    tempo: STATE.tempo
                },
                targetColors: STATE.targetColors.map((c) => [c[0], c[1], c[2]]),
                winW: window.innerWidth,
                winH: window.innerHeight
            }, [offscreen]);
            syncFullscreenUiTimer();
            return true;
        } catch (_) {
            if (visWorker) {
                try { visWorker.terminate(); } catch (__) {}
                visWorker = null;
            }
            if (visWorkerUrl) {
                try { URL.revokeObjectURL(visWorkerUrl); } catch (__) {}
                visWorkerUrl = null;
            }
            usingWorker = false;
            return false;
        }
    }

    // =========================================================================
    // STATE TRANSITIONS: LIVE BG vs FULLSCREEN vs CS2 GAME MODE
    // =========================================================================
    function updateTransparencyVars() {
        const panelAlpha = Math.max(0.06, Math.min(0.85, 1.0 - CFG.fgTransparency));
        const cardAlpha = Math.max(0.10, Math.min(0.88, (1.0 - CFG.fgTransparency) * 1.18));
        document.documentElement.style.setProperty("--agy-panel-alpha", panelAlpha.toFixed(2));
        document.documentElement.style.setProperty("--agy-card-alpha", cardAlpha.toFixed(2));
    }

    function syncVisualModes() {
        const overlay = document.getElementById("agy-visualizer-overlay");
        if (!overlay) return;

        updateTransparencyVars();
        if (IS_MACOS) document.body.classList.add("agy-mac");
        document.body.classList.toggle("agy-fullscreen-open", STATE.fullscreenOpen && !STATE.gameMode);

        if (STATE.gameMode) {
            overlay.classList.remove("fullscreen-mode", "bg-mode");
            document.body.classList.remove("agy-live-bg", "agy-fullscreen-open");
            document.getElementById("agy-btn-vis")?.classList.remove("active-vis");
            document.getElementById("agy-btn-livebg")?.classList.remove("active-livebg");
            if (usingWorker) syncWorkerState();
            else stopRenderLoop();
            return;
        }

        if (STATE.fullscreenOpen) {
            overlay.classList.remove("bg-mode");
            overlay.classList.add("fullscreen-mode");
            document.body.classList.remove("agy-live-bg");
        } else if (STATE.liveBgOpen) {
            overlay.classList.remove("fullscreen-mode");
            overlay.classList.add("bg-mode");
            document.body.classList.add("agy-live-bg");
            applyDeepGlassPass();
        } else {
            overlay.classList.remove("fullscreen-mode", "bg-mode");
            document.body.classList.remove("agy-live-bg");
        }

        const visBtn = document.getElementById("agy-btn-vis");
        if (visBtn) visBtn.classList.toggle("active-vis", STATE.fullscreenOpen);

        const bgBtn = document.getElementById("agy-btn-livebg");
        if (bgBtn) {
            bgBtn.classList.toggle("active-livebg", STATE.liveBgOpen);
            bgBtn.textContent = STATE.liveBgOpen ? "🎨 Фон: ON" : "🎨 Фон";
        }

        if (usingWorker) {
            overlay.classList.toggle("bonus-img-mode", isBonusImageActive());
            if (isAnyVisualActive() && !isBonusImageActive()) {
                fetchTrackAudioAnalysis();
            }
            syncWorkerState();
            return;
        }

        overlay.classList.toggle("bonus-img-mode", isBonusImageActive());
        if (isAnyVisualActive() && !isBonusImageActive()) {
            fetchTrackAudioAnalysis();
            startAudioStream();
            if (!STATE.rafId && !STATE.timerId) {
                STATE.lastDrawTime = 0;
                STATE.lastStepTime = performance.now();
                STATE.rafId = requestAnimationFrame(renderLoop);
            }
        } else {
            stopRenderLoop();
        }
    }

    function toggleLiveBg() {
        if (STATE.gameMode) {
            Spicetify.showNotification?.("Отключите CS2 Mode для включения живого фона");
            return;
        }
        STATE.liveBgOpen = !STATE.liveBgOpen;
        CFG.liveBgEnabled = STATE.liveBgOpen;
        saveConfig();
        syncVisualModes();
    }

    function toggleFullscreenVisualizer() {
        if (STATE.gameMode) {
            Spicetify.showNotification?.("Отключите CS2 Mode для запуска заставки");
            return;
        }
        STATE.fullscreenOpen = !STATE.fullscreenOpen;
        if (STATE.fullscreenOpen) {
            resetHudIdleTimer();
        }
        syncVisualModes();
    }

    function isBonusImageActive() {
        return STATE.bonusUnlocked && STATE.shaderMode === 4 && isAnyVisualActive();
    }

    function setShaderMode(modeIndex) {
        STATE.shaderMode = modeIndex;
        localStorage.setItem("agy_vis_mode", String(modeIndex));
        document.querySelectorAll(".agy-mode-btn, .agy-shader-btn").forEach((btn) => {
            const m = parseInt(btn.getAttribute("data-mode"), 10);
            btn.classList.toggle("selected", m === modeIndex);
            btn.classList.toggle("active", m === modeIndex);
        });
        syncVisualModes();
    }

    function applyBehaviorPreset(presetName) {
        const p = PRESETS[presetName];
        if (!p) return;
        CFG.preset = presetName;
        CFG.smoothness = p.smoothness;
        CFG.flowSpeed = p.flowSpeed;
        CFG.beatReactivity = p.beatReactivity;
        CFG.zoomPulse = p.zoomPulse;
        CFG.glowIntensity = p.glowIntensity;
        saveConfig();
        syncSettingsUI();
        syncWorkerConfig();
        updateBeatBadge();
    }

    function syncSettingsUI() {
        document.querySelectorAll(".agy-preset-btn").forEach(btn => {
            btn.classList.toggle("active", btn.getAttribute("data-preset") === CFG.preset);
        });
        document.querySelectorAll(".agy-shader-btn, .agy-mode-btn").forEach(btn => {
            const m = parseInt(btn.getAttribute("data-mode"), 10);
            btn.classList.toggle("active", m === STATE.shaderMode);
            btn.classList.toggle("selected", m === STATE.shaderMode);
        });

        const setSlider = (id, val, text) => {
            const el = document.getElementById(id);
            const lbl = document.getElementById(id + "-val");
            if (el) el.value = String(val);
            if (lbl) lbl.textContent = text;
        };

        setSlider("agy-sl-smooth", Math.round(CFG.smoothness * 100), `${Math.round(CFG.smoothness * 100)}%`);
        setSlider("agy-sl-speed", Math.round(CFG.flowSpeed * 100), `${CFG.flowSpeed.toFixed(2)}x`);
        setSlider("agy-sl-react", Math.round(CFG.beatReactivity * 100), `${Math.round(CFG.beatReactivity * 100)}%`);
        setSlider("agy-sl-gain", Math.round(CFG.audioGain * 100), `${Math.round(CFG.audioGain * 100)}%`);
        setSlider("agy-sl-zoom", Math.round(CFG.zoomPulse * 100), `${Math.round(CFG.zoomPulse * 100)}%`);
        setSlider("agy-sl-fgtrans", Math.round(CFG.fgTransparency * 100), `${Math.round(CFG.fgTransparency * 100)}%`);
        setSlider("agy-sl-glow", Math.round(CFG.glowIntensity * 100), `${Math.round(CFG.glowIntensity * 100)}%`);
        setSlider("agy-sl-fps", Math.round(CFG.bgFpsCap), `${Math.round(CFG.bgFpsCap)} FPS`);

        const palSel = document.getElementById("agy-sel-palette");
        if (palSel) palSel.value = CFG.paletteMode;

        updateTransparencyVars();
    }

    function resetHudIdleTimer() {
        const overlay = document.getElementById("agy-visualizer-overlay");
        if (!overlay) return;
        overlay.classList.remove("hud-idle");
        if (STATE.hudIdleTimer) clearTimeout(STATE.hudIdleTimer);
        if (CFG.autoHideHud && STATE.fullscreenOpen && !STATE.settingsOpen) {
            STATE.hudIdleTimer = setTimeout(() => {
                if (STATE.fullscreenOpen && !STATE.settingsOpen) {
                    overlay.classList.add("hud-idle");
                }
            }, 6000);
        }
    }

    function setGameMode(enabled, reason = "manual") {
        STATE.gameMode = enabled;
        if (reason === "manual") {
            STATE.manualGameMode = enabled;
            localStorage.setItem("agy_cs2_manual", String(enabled));
        }
        document.body.classList.toggle("agy-cs2-gamemode", enabled);

        const gmBtn = document.getElementById("agy-btn-gamemode");
        if (gmBtn) {
            gmBtn.classList.toggle("active-gamemode", enabled);
            gmBtn.textContent = enabled ? "🎮 CS2: ON" : "🎮 CS2";
        }

        if (enabled) {
            STATE.fullscreenOpen = false;
            syncVisualModes();
            Spicetify.showNotification?.(
                reason === "cs2"
                    ? "⚡ Обнаружен CS2! Spotify переведен в ультра-легкий игровой режим."
                    : "🎮 Игровой режим CS2 включен: анимации и живой фон отключены."
            );
        } else {
            STATE.lastDrawTime = 0;
            STATE.lastStepTime = performance.now();
            syncVisualModes();
            Spicetify.showNotification?.("✨ Обычный режим Spotify восстановлен.");
        }
    }

    // =========================================================================
    // BUILD OVERLAY, CENTERED SETTINGS MODAL & NATIVE FLEX TOPBAR BUTTONS
    // =========================================================================
    document.getElementById("agy-visualizer-overlay")?.remove();
    document.getElementById("agy-settings-panel")?.remove();
    document.getElementById("agy-topbar-wrap")?.remove();

    function createDOM() {
        const overlay = document.createElement("div");
        overlay.id = "agy-visualizer-overlay";
        overlay.innerHTML = `
            <canvas id="agy-webgl-canvas"></canvas>
            <div id="agy-bonus-bg"></div>

            <div class="agy-fullscreen-dock-wrap">
                <div class="agy-vis-mode-bar">
                    <button type="button" class="agy-vis-pill agy-mode-btn" data-mode="0">
                        🌌 1. Неоновая Аврора
                    </button>
                    <button type="button" class="agy-vis-pill agy-mode-btn" data-mode="1">
                        🌊 2. Жидкостный Градиент
                    </button>
                    <button type="button" class="agy-vis-pill agy-mode-btn" data-mode="2">
                        🚀 3. Скорость света (Звёзды)
                    </button>
                    <button type="button" class="agy-vis-pill agy-mode-btn" data-mode="3">
                        📊 4. Спектр (AIMP)
                    </button>
                    <button type="button" class="agy-vis-pill agy-mode-btn agy-bonus-only" data-mode="4" style="display:none;">
                        🥟 5. Пельмени
                    </button>
                    <button type="button" class="agy-vis-pill" id="agy-vis-open-settings">
                        ⚙️ Настройки
                    </button>
                    <button type="button" class="agy-vis-pill" id="agy-vis-close">
                        ✕ Обычный вид (Esc)
                    </button>
                </div>

                <div class="agy-player-dock" id="agy-track-card-box">
                    <div class="agy-dock-left">
                        <img id="agy-track-cover" class="agy-track-cover" src="" alt="Cover" />
                        <div class="agy-track-meta">
                            <div id="agy-track-title" class="agy-track-title">Включите трек в Spotify</div>
                            <div id="agy-track-artist" class="agy-track-artist">Плавная синхронизация активна</div>
                            <div id="agy-beat-badge" class="agy-beat-badge">BPM: 120 • Плавность: 94%</div>
                        </div>
                    </div>

                    <div class="agy-dock-center">
                        <div class="agy-transport-btns">
                            <button type="button" class="agy-icon-btn" id="agy-btn-prev" title="Предыдущий трек">⏮</button>
                            <button type="button" class="agy-icon-btn" id="agy-btn-rew" title="Назад -5 сек">⏪</button>
                            <button type="button" class="agy-icon-btn play-btn" id="agy-btn-playpause" title="Пуск / Пауза">⏯</button>
                            <button type="button" class="agy-icon-btn" id="agy-btn-ffw" title="Вперед +5 сек">⏩</button>
                            <button type="button" class="agy-icon-btn" id="agy-btn-next" title="Следующий трек">⏭</button>
                        </div>
                        <div class="agy-seek-row">
                            <span class="agy-time-lbl" id="agy-time-cur">0:00</span>
                            <input type="range" class="agy-seek-slider" id="agy-seek-bar" min="0" max="1000" value="0" />
                            <span class="agy-time-lbl" id="agy-time-tot">0:00</span>
                        </div>
                    </div>

                    <div class="agy-dock-right">
                        <span style="font-size:15px;">🔊</span>
                        <input type="range" class="agy-vol-slider" id="agy-vol-bar" min="0" max="100" value="80" title="Громкость Spotify" />
                    </div>
                </div>
            </div>
        `;
        document.body.prepend(overlay);

        const stPanel = document.createElement("div");
        stPanel.id = "agy-settings-panel";
        stPanel.innerHTML = `
            <div class="agy-st-title">
                <span>⚙️ Настройка визуала и прозрачности</span>
                <span style="cursor:pointer;padding:2px 8px;" id="agy-st-close">✕</span>
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label"><span>Режим рисунка (для фона и заставки):</span></div>
                <div class="agy-st-grid2">
                    <button type="button" class="agy-shader-btn" data-mode="0">🌌 Аврора</button>
                    <button type="button" class="agy-shader-btn" data-mode="1">🌊 Градиент</button>
                    <button type="button" class="agy-shader-btn" data-mode="2">🚀 Звёзды</button>
                    <button type="button" class="agy-shader-btn" data-mode="3">📊 Спектр</button>
                    <button type="button" class="agy-shader-btn agy-bonus-only" data-mode="4" style="display:none;grid-column:span 2;">🥟 Жареные пельмени (VIP)</button>
                </div>
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label"><span>Готовый характер движения:</span></div>
                <div class="agy-st-grid3">
                    <button type="button" class="agy-preset-btn" data-preset="zen">🌊 Дзен (Плавно)</button>
                    <button type="button" class="agy-preset-btn" data-preset="flow">✨ Поток (Баланс)</button>
                    <button type="button" class="agy-preset-btn" data-preset="club">⚡ Клуб (Под бит)</button>
                </div>
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label">
                    <span>Прозрачность панелей Spotify (Стекло)</span>
                    <span class="agy-slider-val" id="agy-sl-fgtrans-val">62%</span>
                </div>
                <input type="range" class="agy-slider" id="agy-sl-fgtrans" min="15" max="92" value="62" />
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label">
                    <span>Частота кадров фона (Экономия ЦП)</span>
                    <span class="agy-slider-val" id="agy-sl-fps-val">${IS_MACOS ? 30 : 60} FPS</span>
                </div>
                <input type="range" class="agy-slider" id="agy-sl-fps" min="15" max="${IS_MACOS ? 60 : 120}" step="5" value="${IS_MACOS ? 30 : 60}" />
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label">
                    <span>Яркость самого градиента / звёзд</span>
                    <span class="agy-slider-val" id="agy-sl-glow-val">100%</span>
                </div>
                <input type="range" class="agy-slider" id="agy-sl-glow" min="40" max="170" value="100" />
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label">
                    <span>Плавность сглаживания (Инерция)</span>
                    <span class="agy-slider-val" id="agy-sl-smooth-val">94%</span>
                </div>
                <input type="range" class="agy-slider" id="agy-sl-smooth" min="25" max="98" value="94" />
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label">
                    <span>Скорость полёта / течения</span>
                    <span class="agy-slider-val" id="agy-sl-speed-val">0.55x</span>
                </div>
                <input type="range" class="agy-slider" id="agy-sl-speed" min="10" max="220" value="55" />
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label">
                    <span>Чувствительность звука (Гейн)</span>
                    <span class="agy-slider-val" id="agy-sl-gain-val">120%</span>
                </div>
                <input type="range" class="agy-slider" id="agy-sl-gain" min="30" max="300" step="5" value="120" />
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label">
                    <span>Сила реакции на бит / басы</span>
                    <span class="agy-slider-val" id="agy-sl-react-val">55%</span>
                </div>
                <input type="range" class="agy-slider" id="agy-sl-react" min="0" max="180" value="55" />
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label">
                    <span>Пульсация камеры (Зум от баса)</span>
                    <span class="agy-slider-val" id="agy-sl-zoom-val">12%</span>
                </div>
                <input type="range" class="agy-slider" id="agy-sl-zoom" min="0" max="100" value="12" />
            </div>

            <div class="agy-slider-row">
                <div class="agy-slider-label"><span>Цветовая палитра</span></div>
                <select class="agy-select" id="agy-sel-palette">
                    <option value="auto">🎨 Автоматически под трек</option>
                    <option value="cyber">💜 Киберпанк (Cyan & Magenta)</option>
                    <option value="aurora">💚 Северное сияние (Emerald & Blue)</option>
                    <option value="sunset">🧡 Закат (Gold & Crimson)</option>
                    <option value="ocean">💙 Глубокий океан (Aqua & Indigo)</option>
                </select>
            </div>

            <div class="agy-st-update-box">
                <span id="agy-st-update-status">Версия v${SUITE_VERSION}</span>
                <button type="button" class="agy-st-upd-btn" id="agy-st-check-update">🔄 Проверить</button>
            </div>
        `;
        document.body.appendChild(stPanel);

        const updToast = document.createElement("div");
        updToast.id = "agy-update-toast";
        updToast.innerHTML = `
            <div class="agy-upd-title">
                <span id="agy-upd-heading">🚀 Доступно обновление</span>
                <span style="cursor:pointer;padding:0 4px;color:rgba(255,255,255,0.65);" id="agy-upd-x">✕</span>
            </div>
            <div class="agy-upd-notes" id="agy-upd-notes"></div>
            <div class="agy-upd-actions">
                <button type="button" class="agy-upd-primary" id="agy-upd-install">⬇ Установить</button>
                <button type="button" class="agy-upd-secondary" id="agy-upd-later">Позже</button>
            </div>
        `;
        document.body.appendChild(updToast);

        const closeUpdateToast = (rememberDismiss) => {
            if (rememberDismiss && STATE.availableUpdate) {
                STATE.dismissedUpdateVer = STATE.availableUpdate.version;
            }
            updToast.classList.remove("open");
        };
        document.getElementById("agy-upd-x")?.addEventListener("click", (e) => { e.stopPropagation(); closeUpdateToast(true); });
        document.getElementById("agy-upd-later")?.addEventListener("click", (e) => { e.stopPropagation(); closeUpdateToast(true); });
        document.getElementById("agy-upd-install")?.addEventListener("click", (e) => { e.stopPropagation(); triggerOneClickUpdate(); });
        document.getElementById("agy-st-check-update")?.addEventListener("click", (e) => {
            e.stopPropagation();
            checkForSuiteUpdate(true);
        });

        const toggleSettingsModal = (e) => {
            e?.stopPropagation();
            STATE.settingsOpen = !STATE.settingsOpen;
            stPanel.classList.toggle("open", STATE.settingsOpen);
        };

        document.getElementById("agy-vis-open-settings")?.addEventListener("click", toggleSettingsModal);
        document.getElementById("agy-st-close")?.addEventListener("click", (e) => {
            e.stopPropagation();
            STATE.settingsOpen = false;
            stPanel.classList.remove("open");
        });

        document.querySelectorAll(".agy-mode-btn, .agy-shader-btn").forEach((btn) => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                setShaderMode(parseInt(btn.getAttribute("data-mode"), 10));
            });
        });

        document.querySelectorAll(".agy-preset-btn").forEach(btn => {
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                applyBehaviorPreset(btn.getAttribute("data-preset"));
            });
        });

        const bindSlider = (id, prop, scale = 0.01) => {
            const el = document.getElementById(id);
            el?.addEventListener("input", () => {
                if (prop !== "fgTransparency" && prop !== "bgFpsCap" && prop !== "audioGain") CFG.preset = "custom";
                CFG[prop] = parseFloat(el.value) * scale;
                saveConfig();
                syncSettingsUI();
                syncWorkerConfig();
                updateBeatBadge();
            });
        };

        bindSlider("agy-sl-fgtrans", "fgTransparency", 0.01);
        bindSlider("agy-sl-fps", "bgFpsCap", 1.0);
        bindSlider("agy-sl-glow", "glowIntensity", 0.01);
        bindSlider("agy-sl-smooth", "smoothness", 0.01);
        bindSlider("agy-sl-speed", "flowSpeed", 0.01);
        bindSlider("agy-sl-gain", "audioGain", 0.01);
        bindSlider("agy-sl-react", "beatReactivity", 0.01);
        bindSlider("agy-sl-zoom", "zoomPulse", 0.01);

        document.getElementById("agy-sel-palette")?.addEventListener("change", (e) => {
            CFG.paletteMode = e.target.value;
            saveConfig();
            updateTrackInfoAndColors();
        });

        document.getElementById("agy-btn-prev")?.addEventListener("click", () => Spicetify.Player.back?.());
        document.getElementById("agy-btn-next")?.addEventListener("click", () => Spicetify.Player.next?.());
        document.getElementById("agy-btn-playpause")?.addEventListener("click", () => {
            Spicetify.Player.togglePlay?.();
            setTimeout(updatePlayerTransportUI, 80);
        });
        document.getElementById("agy-btn-rew")?.addEventListener("click", () => {
            const cur = Spicetify.Player.getProgress ? Spicetify.Player.getProgress() : 0;
            Spicetify.Player.seek?.(Math.max(0, cur - 5000));
        });
        document.getElementById("agy-btn-ffw")?.addEventListener("click", () => {
            const cur = Spicetify.Player.getProgress ? Spicetify.Player.getProgress() : 0;
            const dur = Spicetify.Player.getDuration ? Spicetify.Player.getDuration() : cur + 5000;
            Spicetify.Player.seek?.(Math.min(dur - 500, cur + 5000));
        });

        const seekBar = document.getElementById("agy-seek-bar");
        const curTimeEl = document.getElementById("agy-time-cur");
        seekBar?.addEventListener("mousedown", () => { STATE.isDraggingSeek = true; });
        seekBar?.addEventListener("input", () => {
            STATE.isDraggingSeek = true;
            const dur = Spicetify.Player.getDuration ? Spicetify.Player.getDuration() : 0;
            const targetMs = (parseFloat(seekBar.value) / 1000) * dur;
            if (curTimeEl) curTimeEl.textContent = formatTimeMs(targetMs);
        });
        seekBar?.addEventListener("change", () => {
            const dur = Spicetify.Player.getDuration ? Spicetify.Player.getDuration() : 0;
            if (dur > 0) {
                const targetMs = Math.floor((parseFloat(seekBar.value) / 1000) * dur);
                Spicetify.Player.seek?.(targetMs);
            }
            setTimeout(() => { STATE.isDraggingSeek = false; }, 150);
        });

        const volBar = document.getElementById("agy-vol-bar");
        volBar?.addEventListener("input", () => {
            const v = Math.min(1, Math.max(0, parseFloat(volBar.value) / 100));
            Spicetify.Player.setVolume?.(v);
        });

        document.getElementById("agy-vis-close")?.addEventListener("click", (e) => {
            e.stopPropagation();
            STATE.fullscreenOpen = false;
            syncVisualModes();
        });

        overlay.addEventListener("mousemove", resetHudIdleTimer);

        window.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                if (STATE.settingsOpen) {
                    STATE.settingsOpen = false;
                    stPanel.classList.remove("open");
                } else if (STATE.fullscreenOpen) {
                    STATE.fullscreenOpen = false;
                    syncVisualModes();
                }
            }
        });

        mountTopbarButtons(toggleSettingsModal);
        if (CAN_OFFSCREEN_WORKER) {
            const cEl = document.getElementById("agy-webgl-canvas");
            startVisWorker(cEl);
        }
        syncSettingsUI();
        syncVisualModes();
    }

    function mountTopbarButtons(toggleSettingsModal, attempt = 0) {
        if (document.getElementById("agy-topbar-wrap")) return;

        const searchInput = document.querySelector('[data-testid="search-input"]')
            || document.querySelector('input[role="combobox"]')
            || document.querySelector('form[role="search"]');

        const userWidget = document.querySelector('[data-testid="user-widget-link"]')
            || document.querySelector('.main-userWidget-box')
            || document.querySelector('.main-globalNav-link-icon');

        let targetParent = null;
        let insertBeforeEl = null;

        if (IS_MACOS && userWidget) {
            const navRight = userWidget.closest(".main-globalNav-contentRight");
            if (navRight) {
                targetParent = navRight;
                insertBeforeEl = navRight.firstElementChild;
            }
        }
        if (!targetParent && userWidget && userWidget.parentElement) {
            targetParent = userWidget.parentElement;
            insertBeforeEl = userWidget;
        } else if (!targetParent && searchInput) {
            let p = searchInput.parentElement;
            while (p && p.parentElement && window.getComputedStyle(p).display !== "flex" && p.clientWidth < 500) {
                p = p.parentElement;
            }
            if (p && p.parentElement) {
                targetParent = p.parentElement;
                insertBeforeEl = p.nextSibling;
            }
        }

        if (!targetParent) {
            if (attempt < 45) {
                setTimeout(() => mountTopbarButtons(toggleSettingsModal, attempt + 1), 600);
            }
            return;
        }

        const wrap = document.createElement("div");
        wrap.id = "agy-topbar-wrap";
        wrap.innerHTML = `
            <button type="button" id="agy-btn-update" class="agy-btn update-available" title="Доступно обновление My Spotify Suite">
                ⬆ Обнова
            </button>
            <button type="button" id="agy-btn-livebg" class="agy-btn ${STATE.liveBgOpen ? "active-livebg" : ""}" title="Включить/выключить живой фон">
                ${STATE.liveBgOpen ? "🎨 Фон: ON" : "🎨 Фон"}
            </button>
            <button type="button" id="agy-btn-vis" class="agy-btn" title="Открыть полноэкранную заставку с плеером">
                🌌 Экран
            </button>
            <button type="button" id="agy-btn-settings" class="agy-btn" title="Настроить стиль, прозрачность панелей и лимит FPS">
                ⚙️
            </button>
            <button type="button" id="agy-btn-gamemode" class="agy-btn ${STATE.gameMode ? "active-gamemode" : ""}" title="Отключить нагрузку на GPU для макс. FPS в CS2">
                ${STATE.gameMode ? "🎮 CS2: ON" : "🎮 CS2"}
            </button>
        `;

        if (insertBeforeEl) {
            targetParent.insertBefore(wrap, insertBeforeEl);
        } else {
            targetParent.prepend(wrap);
        }

        document.getElementById("agy-btn-update")?.addEventListener("click", (e) => {
            e.stopPropagation();
            showUpdateToast();
        });
        document.getElementById("agy-btn-livebg")?.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleLiveBg();
        });
        document.getElementById("agy-btn-vis")?.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleFullscreenVisualizer();
        });
        document.getElementById("agy-btn-settings")?.addEventListener("click", toggleSettingsModal);
        document.getElementById("agy-btn-gamemode")?.addEventListener("click", (e) => {
            e.stopPropagation();
            setGameMode(!STATE.gameMode, "manual");
        });
    }

    function syncRouteClasses() {
        const path = Spicetify.Platform?.History?.location?.pathname || window.location.pathname || "";
        document.body.classList.toggle("agy-playlist-page", path.startsWith("/playlist/"));
    }

    createDOM();
    syncRouteClasses();
    if (STATE.gameMode) {
        document.body.classList.add("agy-cs2-gamemode");
    }

    Spicetify.Player.addEventListener("songchange", () => {
        STATE.lastPlayCheckTs = performance.now();
        STATE.isPlaying = !!(Spicetify.Player.isPlaying && Spicetify.Player.isPlaying());
        fetchTrackAudioAnalysis().then(() => {
            syncWorkerState();
            updateBeatBadge();
        });
        syncWorkerState();
        if (STATE.liveBgOpen) setTimeout(applyDeepGlassPass, 400);
    });

    Spicetify.Player.addEventListener("onplaypause", () => {
        STATE.lastPlayCheckTs = performance.now();
        STATE.isPlaying = !!(Spicetify.Player.isPlaying && Spicetify.Player.isPlaying());
        syncWorkerState();
        updatePlayerTransportUI();
    });

    if (Spicetify.Platform?.History?.listen) {
        Spicetify.Platform.History.listen(() => {
            syncRouteClasses();
            if (STATE.liveBgOpen) setTimeout(applyDeepGlassPass, 250);
            setTimeout(syncCinemaState, 120);
        });
    }

    function syncCinemaState() {
        const legacyCinema = document.querySelector(IS_MACOS ? ".Root__cinema-view, .BKBhMtk7_HSsKiFLJtC_" : ".Root__cinema-view");
        const npvCinema = document.querySelector(".bqyjjRCBJEN5LJ13mPoV");
        const hasNpvCinema = !!(npvCinema && (npvCinema.classList.contains("aQaxpTyx7ikw49R57CS3") || npvCinema.getAttribute("aria-hidden") === "false"));
        const lyricsCinema = document.querySelector(".Root__lyrics-cinema");
        const hasLyricsCinema = !!(lyricsCinema && lyricsCinema.childElementCount > 0 && window.getComputedStyle(lyricsCinema).display !== "none");
        const activeCinemaEl = hasNpvCinema ? npvCinema : (hasLyricsCinema ? lyricsCinema : legacyCinema);
        const cinemaCoversRight = !!(activeCinemaEl && (activeCinemaEl.getBoundingClientRect().right >= window.innerWidth - 24));
        document.body.classList.toggle("agy-cinema-active", !!(legacyCinema || hasNpvCinema || hasLyricsCinema));
        document.body.classList.toggle("agy-cinema-lyrics", hasLyricsCinema);
        document.body.classList.toggle("agy-cinema-fullwidth", cinemaCoversRight);
    }

    const observedCinemaEls = new WeakSet();
    function bindNpvCinemaObserver() {
        const npvCinema = document.querySelector(".bqyjjRCBJEN5LJ13mPoV");
        if (npvCinema && !observedCinemaEls.has(npvCinema)) {
            observedCinemaEls.add(npvCinema);
            new MutationObserver(syncCinemaState).observe(npvCinema, { attributes: true, attributeFilter: ["class", "aria-hidden"] });
        }
    }

    // Shallow observers (subtree: false) avoid ANY invalidation work when hovering card Play buttons
    setTimeout(() => {
        const topContainer = document.querySelector(IS_MACOS ? ".Root__top-container, .PbMBx95owTmQYYdfnp3j" : ".Root__top-container");
        if (topContainer) {
            new MutationObserver(() => {
                bindNpvCinemaObserver();
                syncCinemaState();
            }).observe(topContainer, { childList: true, subtree: false });
        }
        const lyricsCinema = document.querySelector(".Root__lyrics-cinema");
        if (lyricsCinema) {
            new MutationObserver(syncCinemaState).observe(lyricsCinema, { childList: true, attributes: true, attributeFilter: ["style", "class"] });
        }
        new MutationObserver(() => {
            syncCinemaState();
            setTimeout(syncCinemaState, 260);
        }).observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-right-sidebar-open-postEnter", "data-right-sidebar-open-duringEnter", "data-transition"]
        });
        bindNpvCinemaObserver();
        syncCinemaState();
    }, 1000);

    window.addEventListener("resize", () => {
        syncCinemaState();
        if (usingWorker && visWorker) {
            visWorker.postMessage({ type: "resize", winW: window.innerWidth, winH: window.innerHeight });
        }
    });
    window.addEventListener("focus", () => {
        STATE.windowFocused = true;
        syncWorkerState();
    });
    window.addEventListener("blur", () => {
        STATE.windowFocused = false;
        syncWorkerState();
    });

    document.addEventListener("visibilitychange", () => {
        if (usingWorker) {
            syncWorkerState();
            return;
        }
        if (document.hidden) {
            stopRenderLoop();
        } else if (!document.hidden && isAnyVisualActive()) {
            startAudioStream();
            if (!STATE.rafId && !STATE.timerId) {
                STATE.lastDrawTime = 0;
                STATE.lastStepTime = performance.now();
                STATE.rafId = requestAnimationFrame(renderLoop);
            }
        }
    });

    // =========================================================================
    // AUTO-UPDATE CHECKER & 1-CLICK INSTALLER (WINDOWS & MACOS)
    // =========================================================================
    function showUpdateToast() {
        const toast = document.getElementById("agy-update-toast");
        const heading = document.getElementById("agy-upd-heading");
        const notesEl = document.getElementById("agy-upd-notes");
        const installBtn = document.getElementById("agy-upd-install");
        if (!toast || !STATE.availableUpdate) return;
        const u = STATE.availableUpdate;
        if (heading) heading.textContent = `🚀 Доступна версия v${u.version}`;
        if (notesEl) {
            notesEl.textContent = u.notes
                ? u.notes
                : `Установлена v${SUITE_VERSION}. Нажми «Установить», чтобы обновиться.`;
        }
        if (installBtn && !STATE.updateInProgress) {
            installBtn.disabled = false;
            installBtn.textContent = IS_MACOS ? "📋 Скопировать команду" : "⬇ Установить";
        }
        toast.classList.add("open");
    }

    async function checkForSuiteUpdate(manual = false) {
        if (!manual && STATE.gameMode) return;
        const statusEl = document.getElementById("agy-st-update-status");
        if (manual && statusEl) statusEl.textContent = "Проверяю обновления...";
        try {
            const res = await fetch(`${SUITE_REPO_RAW}/version.json?t=${Date.now()}`, { cache: "no-store" });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const remote = await res.json();
            const remoteVer = String(remote.version || "").trim();
            if (remoteVer && compareVersions(remoteVer, SUITE_VERSION) > 0) {
                STATE.availableUpdate = {
                    version: remoteVer,
                    notes: String(remote.notes || ""),
                    date: String(remote.date || "")
                };
                const btn = document.getElementById("agy-btn-update");
                if (btn) {
                    btn.textContent = `⬆ v${remoteVer}`;
                    btn.classList.add("visible");
                }
                if (statusEl) statusEl.textContent = `Доступна v${remoteVer}!`;
                if (manual || STATE.dismissedUpdateVer !== remoteVer) {
                    showUpdateToast();
                }
            } else if (manual) {
                if (statusEl) statusEl.textContent = `Актуальная (v${SUITE_VERSION})`;
                Spicetify.showNotification?.(`Установлена последняя версия v${SUITE_VERSION}`);
            }
        } catch (_) {
            if (manual) {
                if (statusEl) statusEl.textContent = `Ошибка проверки (v${SUITE_VERSION})`;
                Spicetify.showNotification?.("Не удалось проверить обновления (нет сети?)");
            }
        }
    }

    async function triggerOneClickUpdate() {
        const notesEl = document.getElementById("agy-upd-notes");
        const installBtn = document.getElementById("agy-upd-install");
        if (IS_MACOS) {
            const macCmd = "cd ~/my-spotify-suite && git fetch origin && git reset --hard origin/main && bash install-mac.sh";
            try { await navigator.clipboard?.writeText(macCmd); } catch (_) {}
            if (notesEl) notesEl.textContent = "Команда скопирована! Вставь её в Терминал на Mac.";
            Spicetify.showNotification?.("📋 Команда обновления для macOS скопирована в буфер");
            return;
        }
        if (STATE.updateInProgress) return;
        STATE.updateInProgress = true;
        if (installBtn) {
            installBtn.disabled = true;
            installBtn.textContent = "⏳ Обновляю...";
        }
        if (notesEl) notesEl.textContent = "⏳ Скачиваю обновление и перезапускаю Spotify...";
        try {
            const res = await fetch("http://127.0.0.1:29876/update", { method: "POST" });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.ok) {
                Spicetify.showNotification?.("⏳ Обновление запущено! Spotify скоро перезапустится.");
                return;
            }
            if (res.status === 409) {
                STATE.updateInProgress = false;
                if (installBtn) { installBtn.disabled = false; installBtn.textContent = "⬇ Установить"; }
                if (notesEl) notesEl.textContent = "Закрой CS2 перед установкой обновления.";
                return;
            }
            throw new Error(data.error || `HTTP ${res.status}`);
        } catch (_) {
            STATE.updateInProgress = false;
            const winCmd = "irm https://raw.githubusercontent.com/sha01n/my-spotify-suite/main/update-suite.ps1 | iex";
            try { await navigator.clipboard?.writeText(winCmd); } catch (_) {}
            if (installBtn) { installBtn.disabled = false; installBtn.textContent = "📋 Команда скопирована"; }
            if (notesEl) notesEl.textContent = `Guard не запущен. Вставь в PowerShell (уже скопировано): ${winCmd}`;
            Spicetify.showNotification?.("📋 Команда обновления скопирована — вставь её в PowerShell");
        }
    }

    try {
        const lastSeen = localStorage.getItem("agy_last_seen_version");
        if (lastSeen && compareVersions(SUITE_VERSION, lastSeen) > 0) {
            setTimeout(() => {
                Spicetify.showNotification?.(`✨ My Spotify Suite обновлён до v${SUITE_VERSION}!`);
            }, 2500);
        }
        localStorage.setItem("agy_last_seen_version", SUITE_VERSION);
    } catch (_) {}

    const BONUS_BG_DATA_URI = "data:image/jpeg;base64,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";

    function unlockBonusPreset() {
        if (STATE.bonusUnlocked) return;
        STATE.bonusUnlocked = true;
        const bgEl = document.getElementById("agy-bonus-bg");
        if (bgEl && BONUS_BG_DATA_URI) {
            bgEl.style.backgroundImage = `url("${BONUS_BG_DATA_URI}")`;
        }
        document.querySelectorAll(".agy-bonus-only").forEach((el) => {
            el.style.display = "";
        });
        try {
            if (localStorage.getItem("agy_bonus_v264_shown") !== "1") {
                localStorage.setItem("agy_bonus_v264_shown", "1");
                STATE.liveBgOpen = true;
                CFG.liveBgEnabled = true;
                saveConfig();
                setShaderMode(4);
                Spicetify.showNotification?.("🥟 VIP-режим «Жареные пельмени» активирован! (переключить обратно — в ⚙ Настройках)");
            } else if (STATE.shaderMode === 4) {
                syncVisualModes();
            }
        } catch (_) {}
    }

    async function probeGuardBonusPreset(attempt = 0) {
        try {
            const res = await fetch("http://127.0.0.1:29876/status", { method: "GET", cache: "no-store" });
            if (res.ok) {
                const data = await res.json();
                if (data && data.bonusPreset === true) {
                    unlockBonusPreset();
                }
                return;
            }
        } catch (_) {}
        if (attempt < 4) {
            setTimeout(() => probeGuardBonusPreset(attempt + 1), 2500);
        }
    }

    setTimeout(() => probeGuardBonusPreset(0), 1500);
    setTimeout(() => checkForSuiteUpdate(false), 6000);
    setInterval(() => checkForSuiteUpdate(false), 30 * 60 * 1000);

    setInterval(async () => {
        if (STATE.sseConnected) return;
        try {
            const res = await fetch("http://127.0.0.1:29876/status", { method: "GET", cache: "no-store" });
            if (res.ok) {
                const data = await res.json();
                if (data && data.bonusPreset === true) {
                    unlockBonusPreset();
                }
                if (data.cs2Running) {
                    if (!STATE.cs2Detected) {
                        STATE.cs2Detected = true;
                        if (!STATE.gameMode) setGameMode(true, "cs2");
                    }
                } else {
                    if (STATE.cs2Detected) {
                        STATE.cs2Detected = false;
                        if (!STATE.manualGameMode && STATE.gameMode) {
                            setGameMode(false, "cs2");
                        }
                    }
                }
            }
        } catch (_) {}
    }, 2500);
})();
