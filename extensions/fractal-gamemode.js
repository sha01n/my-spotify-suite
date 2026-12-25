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

    const SUITE_VERSION = "2.6.2";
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
        dismissedUpdateVer: ""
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
                active: isAnyVisualActive(),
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
            if (isAnyVisualActive()) {
                fetchTrackAudioAnalysis();
            }
            syncWorkerState();
            return;
        }

        if (isAnyVisualActive()) {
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

    function setShaderMode(modeIndex) {
        STATE.shaderMode = modeIndex;
        localStorage.setItem("agy_vis_mode", String(modeIndex));
        document.querySelectorAll(".agy-mode-btn, .agy-shader-btn").forEach((btn) => {
            const m = parseInt(btn.getAttribute("data-mode"), 10);
            btn.classList.toggle("selected", m === modeIndex);
            btn.classList.toggle("active", m === modeIndex);
        });
        syncWorkerState();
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

    setTimeout(() => checkForSuiteUpdate(false), 6000);
    setInterval(() => checkForSuiteUpdate(false), 30 * 60 * 1000);

    setInterval(async () => {
        if (STATE.sseConnected) return;
        try {
            const res = await fetch("http://127.0.0.1:29876/status", { method: "GET", cache: "no-store" });
            if (res.ok) {
                const data = await res.json();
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
