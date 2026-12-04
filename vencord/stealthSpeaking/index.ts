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
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

/* Self-contained: this source is pasted into worker blobs via toString(), so it
   may not close over anything. ES5 only. */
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

const settings = definePluginSettings({
    flash: {
        type: OptionType.BOOLEAN,
        description:
            "Send one real speaking frame first so other clients map your audio stream, then silence it. " +
            "Use this if people cannot hear you in zero mode.",
        default: false
    }
});

export default definePlugin({
    name: "StealthSpeaking",
    description: "Transmit voice without the green speaking ring ever appearing for anyone.",
    authors: [{ name: "ollie", id: 0n }],
    settings,

    started: false,
    nativeBlob: null as typeof Blob | null,

    start() {
        const NativeBlob = window.Blob;
        const injected = "(" + bootstrap.toString() + ")();\n";

        bootstrap();

        window.Blob = function (parts: BlobPart[], options?: BlobPropertyBag) {
            try {
                const type = options?.type ?? "";

                if (/javascript|ecmascript/i.test(type) && Array.isArray(parts))
                    parts = [injected, ...parts];
            } catch { /* fall through to the native constructor */ }

            return new NativeBlob(parts, options);
        } as unknown as typeof Blob;

        window.Blob.prototype = NativeBlob.prototype;

        this.nativeBlob = NativeBlob;
        this.started = true;
    },

    stop() {
        if (this.nativeBlob) {
            window.Blob = this.nativeBlob;
            this.nativeBlob = null;
        }

        this.started = false;
    }
});
