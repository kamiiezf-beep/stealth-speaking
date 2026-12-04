// ==UserScript==
// @name         Stealth Speaking
// @namespace    ollie.stealth
// @version      1.0.0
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
 */
(function () {
    "use strict";

    /* Self-contained on purpose: this function's source is also pasted into
       worker blobs via toString(), so it may not reference anything outside
       itself. ES5 only. */
    function bootstrap() {
        var SENTINEL = "__voiceStealth";

        function filter(data) {
            if (typeof data !== "string") return null;
            if (data.indexOf('"op"') === -1) return null;

            var packet;
            try { packet = JSON.parse(data); } catch (error) { return null; }

            if (!packet || packet.op !== 5 || !packet.d) return null;
            if (typeof packet.d.speaking !== "number") return null;
            if ((packet.d.speaking & 1) === 0) return null;

            packet.d.speaking &= ~1;

            try { return JSON.stringify(packet); } catch (error) { return null; }
        }

        try {
            if (typeof WebSocket === "undefined") return;
            if (WebSocket.prototype[SENTINEL]) return;

            var original = WebSocket.prototype.send;

            WebSocket.prototype.send = function (data) {
                var rewritten = filter(data);
                return rewritten === null ? original.call(this, data) : original.call(this, rewritten);
            };

            Object.defineProperty(WebSocket.prototype, SENTINEL, { value: true });
        } catch (error) { /* never break the host */ }
    }

    bootstrap();

    var NativeBlob = window.Blob;
    var injected = "(" + bootstrap.toString() + ")();\n";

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

    console.info("[stealth-speaking] armed: page sockets" +
        (typeof Worker === "function" ? " + worker blobs" : ""));
})();
