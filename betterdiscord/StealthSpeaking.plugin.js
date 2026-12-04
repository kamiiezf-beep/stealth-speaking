/**
 * @name StealthSpeaking
 * @author ollie
 * @description Talk in Discord without the green speaking ring ever lighting up.
 * @version 1.1.0
 * @source https://github.com/kamiiezf-beep/stealth-speaking
 */

/*
 * The ring is not drawn from audio. It is drawn from opcode 5 (SPEAKING) on the
 * voice WebSocket: your client sends { op: 5, d: { speaking: 1, ssrc, delay } },
 * the voice server relays it, and every other client lights a ring around you.
 *
 * Audio is separate - RTP over UDP, keyed by ssrc. It does not need the flag to
 * arrive. Clearing bit 0 of that flag therefore keeps your voice flowing while
 * nobody sees the ring.
 *
 * Discord builds its voice engine in a Web Worker from a Blob of JavaScript, so
 * patching the page's WebSocket alone misses the socket that matters. Every
 * JavaScript blob is given the same patch before it becomes a worker URL.
 *
 * Two modes, and the difference is real:
 *
 *   zero   never send the microphone bit. Nobody sees the ring, and because the
 *          ssrc -> user mapping never arrives, other clients cannot attribute,
 *          mute or volume-control your audio.
 *   flash  send one real frame, then a corrected one. The ring blinks for a
 *          single frame and the mapping lands, so mute and volume still work.
 *
 * Set it from the plugin's own settings panel (right click the plugin).
 */

/* Self-contained so its source can be pasted into worker blobs with toString().
   Must not reference anything outside itself. ES5 only. */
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

        packet.d.speaking &= ~1;

        var corrected;
        try { corrected = JSON.stringify(packet); } catch (error) { return null; }

        if (current === "flash" && typeof packet.d.ssrc === "number" && !mapped.has(packet.d.ssrc)) {
            remember(packet.d.ssrc);
            return [data, corrected];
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
                originalSend: originalSend,
                get mode() { return current; },
                set mode(next) { current = next === "flash" ? "flash" : "zero"; }
            },
            configurable: true
        });
    } catch (error) { /* never break the client */ }
}

module.exports = class StealthSpeaking {
    constructor(meta) {
        this.meta = meta;
        this._nativeBlob = null;
        this._mode = "zero";
    }

    getName() { return "Stealth Speaking"; }

    getDescription() {
        return "Talk in Discord without the green speaking ring ever lighting up.";
    }

    getSettingsPanel() {
        const panel = document.createElement("div");
        panel.style.padding = "10px";
        panel.style.fontSize = "14px";

        const label = document.createElement("label");
        label.style.display = "flex";
        label.style.alignItems = "center";
        label.style.gap = "8px";

        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = this._mode === "flash";
        box.addEventListener("change", () => {
            this.setMode(box.checked ? "flash" : "zero");
        });

        const text = document.createElement("span");
        text.textContent =
            "Flash mode: send one real frame so other clients can mute and " +
            "volume-control you. The ring blinks once.";

        label.appendChild(box);
        label.appendChild(text);
        panel.appendChild(label);
        return panel;
    }

    start() {
        this._mode = this._readMode();
        const NativeBlob = window.Blob;
        this._nativeBlob = NativeBlob;

        const injected = { current: this._injectorFor(this._mode) };
        this._injectedBox = injected;

        bootstrap(this._mode);

        window.Blob = function (parts, options) {
            try {
                const type = (options && options.type) || "";

                if (/javascript|ecmascript/i.test(type) && Array.isArray(parts))
                    parts = [injected.current].concat(parts);
            } catch (error) { /* fall through to the native constructor */ }

            return new NativeBlob(parts, options);
        };

        window.Blob.prototype = NativeBlob.prototype;

        BdApi.UI.showToast(
            "Stealth Speaking armed (" + this._mode + " mode)",
            { type: "success" }
        );
    }

    stop() {
        if (this._nativeBlob) {
            try {
                window.Blob = this._nativeBlob;
            } catch (error) { /* the client will keep running either way */ }
            this._nativeBlob = null;
        }

        // Actually undo the page patch, rather than asking for a reload. The
        // original send was kept for exactly this.
        try {
            const marker = WebSocket.prototype.__voiceStealth;
            if (marker && typeof marker.originalSend === "function") {
                WebSocket.prototype.send = marker.originalSend;
                delete WebSocket.prototype.__voiceStealth;
            }
        } catch (error) { /* frozen prototype: the reload line below covers it */ }

        BdApi.UI.showToast(
            "Stealth Speaking disarmed - page sockets and new workers are clean. " +
            "Workers already running keep their patch until Discord rebuilds them.",
            { type: "warning" }
        );
    }

    setMode(mode) {
        this._mode = mode === "flash" ? "flash" : "zero";
        this._writeMode(this._mode);
        if (this._injectedBox) this._injectedBox.current = this._injectorFor(this._mode);

        try {
            const marker = WebSocket.prototype.__voiceStealth;
            if (marker) marker.mode = this._mode;
        } catch (error) { /* nothing to switch */ }

        BdApi.UI.showToast("Stealth Speaking: " + this._mode + " mode", { type: "info" });
    }

    _injectorFor(mode) {
        return "(" + bootstrap.toString() + ")(" + JSON.stringify(mode) + ");\n";
    }

    _readMode() {
        try {
            const saved = BdApi.Data.load("StealthSpeaking", "mode");
            return saved === "flash" ? "flash" : "zero";
        } catch (error) {
            return "zero";
        }
    }

    _writeMode(mode) {
        try {
            BdApi.Data.save("StealthSpeaking", "mode", mode);
        } catch (error) { /* the mode still applies for this session */ }
    }
};
