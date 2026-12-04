/*
 * Vencord / Equicord plugin: StealthSpeaking
 *
 * The green speaking ring comes from opcode 5 (SPEAKING) on the voice WebSocket,
 * not from audio. Audio is RTP over UDP keyed by ssrc and does not need the flag
 * to be delivered, so clearing bit 0 of that flag keeps your voice flowing while
 * no other client draws a ring around you.
 *
 * Discord builds its voice engine in a Web Worker from a Blob of JavaScript, so
 * the patch has to travel into worker scope. The Blob constructor is wrapped and
 * every JavaScript blob gets the patch prepended before it becomes a worker URL.
 *
 * Two modes:
 *
 *   zero   never send the microphone bit. Nobody sees the ring, and because the
 *          ssrc -> user mapping never arrives, other clients cannot attribute,
 *          mute or volume-control your audio.
 *   flash  send one real frame, then a corrected one. The ring blinks for a
 *          single frame and the mapping lands, so mute and volume still work.
 *
 * Changing the setting rebuilds the injector, so workers created afterwards pick
 * the new mode up. Workers already running keep the mode they were built with
 * until Discord rebuilds them, which happens on the next voice connect.
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

/* Self-contained: this source is pasted into worker blobs via toString(), so it
   may not close over anything. ES5 only. */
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

/* The settings definition is a plain typed object, so hanging the plugin on it
   as `settings.__plugin` does not typecheck - and in a strict build that is a
   compile error, not a warning. One module-level slot does the same job. */
let self: { started: boolean; start(): void; stop(): void; } | null = null;

const settings = definePluginSettings({
    flash: {
        type: OptionType.BOOLEAN,
        description:
            "Send one real speaking frame first so other clients can map, mute and " +
            "volume-control your audio. The ring blinks for a single frame. " +
            "Leave this off if you want the ring completely invisible.",
        default: false,
        onChange() {
            // The Blob wrapper is rebuilt by restart, which is the only way a
            // future worker can receive a different mode literal.
            if (!self || !self.started) return;
            self.stop();
            self.start();
        }
    }
});

export default definePlugin({
    name: "StealthSpeaking",
    description: "Transmit voice without the green speaking ring ever appearing for anyone.",
    authors: [{ name: "ollie", id: 0n }],
    settings,

    started: false,
    nativeBlob: null as typeof Blob | null,
    injected: { current: "" },

    _mode(): string {
        return settings.store.flash ? "flash" : "zero";
    },

    _injectorFor(mode: string): string {
        return "(" + bootstrap.toString() + ")(" + JSON.stringify(mode) + ");\n";
    },

    start() {
        const NativeBlob = window.Blob;
        const mode = this._mode();

        this.injected.current = this._injectorFor(mode);

        bootstrap(mode);

        const box = this.injected;

        window.Blob = function (parts: BlobPart[], options?: BlobPropertyBag) {
            try {
                const type = options?.type ?? "";

                if (/javascript|ecmascript/i.test(type) && Array.isArray(parts))
                    parts = [box.current, ...parts];
            } catch { /* fall through to the native constructor */ }

            return new NativeBlob(parts, options);
        } as unknown as typeof Blob;

        window.Blob.prototype = NativeBlob.prototype;

        this.nativeBlob = NativeBlob;
        this.started = true;
        self = this;
    },

    stop() {
        if (this.nativeBlob) {
            window.Blob = this.nativeBlob;
            this.nativeBlob = null;
        }

        // Undo the page patch for real. Without this, disabling the plugin
        // leaves every existing socket rewritten and looks like it never
        // turned off.
        try {
            const marker = (WebSocket.prototype as any).__voiceStealth;
            if (marker && typeof marker.originalSend === "function") {
                WebSocket.prototype.send = marker.originalSend;
                delete (WebSocket.prototype as any).__voiceStealth;
            }
        } catch { /* frozen prototype: the next reload covers it */ }

        this.started = false;
    }
});
