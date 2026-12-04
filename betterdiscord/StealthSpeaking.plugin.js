/**
 * @name StealthSpeaking
 * @author ollie
 * @description Talk in Discord without the green speaking ring ever lighting up.
 * @version 1.0.0
 * @source https://github.com/kamiiezf-beep/Nukecord
 */

/*
 * The ring is not drawn from audio. It is drawn from opcode 5 (SPEAKING) on the
 * voice WebSocket: your client sends { op: 5, d: { speaking: 1, ssrc, delay } },
 * the voice server relays it, and every other client lights a ring around you.
 *
 * Audio is separate â€” RTP over UDP, keyed by ssrc. It does not need the flag to
 * arrive. Clearing bit 0 of that flag therefore keeps your voice flowing while
 * nobody sees the ring.
 *
 * Discord builds its voice engine in a Web Worker from a Blob of JavaScript, so
 * patching the page's WebSocket alone misses the socket that matters. Every
 * JavaScript blob is given the same patch before it becomes a worker URL.
 */
/* Self-contained so its source can be pasted into worker blobs with toString().
   Must not reference anything outside itself. ES5 only. */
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
    } catch (error) { /* never break the client */ }
}

module.exports = class StealthSpeaking {
    constructor(meta) {
        this.meta = meta;
    }

    start() {
        const NativeBlob = window.Blob;
        const injected = "(" + bootstrap.toString() + ")();\n";

        bootstrap();

        window.Blob = function (parts, options) {
            try {
                const type = (options && options.type) || "";

                if (/javascript|ecmascript/i.test(type) && Array.isArray(parts))
                    parts = [injected].concat(parts);
            } catch (error) { /* fall through to the native constructor */ }

            return new NativeBlob(parts, options);
        };

        window.Blob.prototype = NativeBlob.prototype;

        this._nativeBlob = NativeBlob;

        BdApi.UI.showToast("Stealth Speaking armed â€” your voice transmits, the ring does not.", { type: "success" });
    }

    stop() {
        if (this._nativeBlob) {
            try {
                window.Blob.prototype = this._nativeBlob.prototype;
                window.Blob = this._nativeBlob;
            } catch (error) { /* the client will keep running either way */ }
        }

        BdApi.UI.showToast("Stealth Speaking disarmed â€” reload Discord to restore the page patch.", { type: "warning" });
    }
};
