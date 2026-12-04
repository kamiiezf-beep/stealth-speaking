// ==UserScript==
// @name         Stealth Speaking
// @namespace    ollie.stealth
// @version      1.1.0
// @description  Talk in Discord without the green speaking ring ever lighting up.
// @author       ollie
// @match        https://discord.com/*
// @match        https://*.discord.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

/*
 * The ring is driven by opcode 5 (SPEAKING) on the voice WebSocket, not by
 * audio. Microphone audio travels as RTP/UDP keyed by ssrc; the speaking flag
 * only tells the other clients who to draw a ring around. Clearing bit 0 of
 * that flag leaves your voice flowing and the ring dark.
 *
 * Discord's voice runs in a Web Worker built from a Blob, so patching the page's
 * WebSocket is not enough. The Blob constructor is wrapped instead: every
 * JavaScript blob gets the same patch prepended before it becomes a worker URL.
 * That is synchronous, which is the only reason it works inside a constructor.
 *
 * Mode
 * ----
 * "zero"  never send the microphone bit at all. Quietest, and what you want.
 * "flash" send one real frame, then a corrected one. The ring blinks for a
 *         single frame and other clients learn the ssrc -> user mapping, which
 *         is what lets them attribute, mute and volume-control your audio. Use
 *         it if people can hear you but cannot mute you.
 *
 * Modes live in localStorage under "stealth-speaking:mode" and can be changed
 * at runtime:
 *
 *     __stealthSpeaking.mode          // "zero"
 *     __stealthSpeaking.mode = "flash"
 *
 * Page sockets switch immediately. Workers already running keep the mode they
 * were built with until the next call joins; new workers get the new mode.
 */
(function () {
    "use strict";

    var STORE_KEY = "stealth-speaking:mode";

    function readMode() {
        try {
            return localStorage.getItem(STORE_KEY) === "flash" ? "flash" : "zero";
        } catch (error) {
            return "zero";
        }
    }

    /* Self-contained on purpose: this function's source is also pasted into
       worker blobs via toString(), so it may not reference anything outside
       itself. ES5 only. */
    function bootstrap(mode) {
        var SENTINEL = "__voiceStealth";
        var MAPPED_LIMIT = 256;
        var current = mode === "flash" ? "flash" : "zero";
        var mapped = new Set();

        function remember(ssrc) {
            if (mapped.has(ssrc)) return;
            if (mapped.size >= MAPPED_LIMIT) {
                var oldest = mapped.values().next();
                if (!oldest.done) mapped.delete(oldest.value);
            }
            mapped.add(ssrc);
        }

        function filter(data) {
            if (typeof data !== "string") return null;
            if (data.indexOf('"op"') === -1) return null;

            var packet;
            try { packet = JSON.parse(data); } catch (error) { return null; }

            if (!packet || packet.op !== 5 || !packet.d) return null;
            if (typeof packet.d.speaking !== "number") return null;
            if ((packet.d.speaking & 1) === 0) return null;

            var original = data;
            packet.d.speaking &= ~1;

            var corrected;
            try { corrected = JSON.stringify(packet); } catch (error) { return null; }

            if (current === "flash" && typeof packet.d.ssrc === "number" && !mapped.has(packet.d.ssrc)) {
                remember(packet.d.ssrc);
                return [original, corrected];
            }

            return [corrected];
        }

        try {
            if (typeof WebSocket === "undefined") return;
            if (WebSocket.prototype[SENTINEL]) return;

            var originalSend = WebSocket.prototype.send;

            WebSocket.prototype.send = function (data) {
                var rewritten = filter(data);
                if (rewritten === null) return originalSend.call(this, data);
                for (var i = 0; i < rewritten.length; i++) originalSend.call(this, rewritten[i]);
                return undefined;
            };

            Object.defineProperty(WebSocket.prototype, SENTINEL, {
                value: {
                    get mode() { return current; },
                    set mode(next) { current = next === "flash" ? "flash" : "zero"; }
                },
                configurable: true
            });
        } catch (error) { /* never break the host */ }
    }

    var mode = readMode();
    var NativeBlob = window.Blob;

    /* A second injection (a SPA route change, a second userscript manager entry)
       must not stack wrappers. If the API is already here, the page is armed. */
    if (window.__stealthSpeaking) {
        console.info("[stealth-speaking] already armed in " + window.__stealthSpeaking.mode + " mode");
        return;
    }

    /* One compiled injector per mode, so switching mode costs a string build
       rather than a live patch of every worker already in flight. */
    function injectorFor(which) {
        return "(" + bootstrap.toString() + ")(" + JSON.stringify(which) + ");\n";
    }

    var injected = injectorFor(mode);

    /* Page-side sockets cannot be reached from here (Discord owns the send
       wrapper), but every socket already on the page is found by walking the
       prototype, which the bootstrap above has already patched. */
    function applyToPage() {
        try {
            var marker = WebSocket.prototype.__voiceStealth;
            if (marker) marker.mode = mode;
        } catch (error) { /* nothing to apply */ }
    }

    bootstrap(mode);

    if (typeof NativeBlob === "function") {
        window.Blob = function (parts, options) {
            try {
                var type = (options && options.type) || "";

                if (/javascript|ecmascript/i.test(type) && Array.isArray(parts))
                    parts = [injected].concat(parts);
            } catch (error) { /* fall through to the native constructor */ }

            return new NativeBlob(parts, options);
        };

        window.Blob.prototype = NativeBlob.prototype;
    }

    var api = {
        get mode() {
            return mode;
        },
        set mode(next) {
            mode = next === "flash" ? "flash" : "zero";
            injected = injectorFor(mode);
            try {
                localStorage.setItem(STORE_KEY, mode);
            } catch (error) { /* private mode: the change still applies now */ }
            applyToPage();
            console.info("[stealth-speaking] mode = " + mode +
                " (workers already running keep their mode until the next call)");
        },
        get workersNote() {
            return "new workers pick up the current mode; running ones keep theirs";
        }
    };

    try {
        Object.defineProperty(window, "__stealthSpeaking", {
            value: api,
            enumerable: false,
            configurable: true
        });
    } catch (error) {
        window.__stealthSpeaking = api;
    }

    console.info("[stealth-speaking] armed in " + mode + " mode: page sockets" +
        (typeof Worker === "function" ? " + worker blobs" : ""));
})();
