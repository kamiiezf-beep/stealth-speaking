/*
 * stealth-speaking core
 *
 * Discord's green speaking ring is not inferred from audio. It is driven by
 * opcode 5 (SPEAKING) on the voice WebSocket: the client tells the voice server
 * "this ssrc is talking", the server relays that to everyone else, and their
 * clients light the ring and attribute the incoming audio to your user.
 *
 * Audio itself travels as RTP over UDP, keyed by ssrc. It does not need the
 * speaking flag to be delivered. So rewriting bit 0 of that flag to 0 keeps your
 * voice flowing while the ring never turns on for anyone.
 *
 * The one thing worth keeping is the ssrc -> user mapping, which the receiving
 * client also learns from the speaking event. That is what "flash" mode is for:
 * send the real frame once, then immediately send a corrected one. The ring
 * blinks for a single frame and the mapping survives.
 *
 * Two things this file is careful about, because both are silent failures:
 *
 *   1. The mapped-ssrc set is bounded. ssrc values are 32-bit and get reused
 *      between connections, so an unbounded set grows for the life of the tab
 *      and starts claiming reuse it has never seen.
 *   2. install() returns a handle that can undo itself. A toggle that only
 *      stops patching new sockets leaves every existing one rewritten, which
 *      looks exactly like the toggle not working.
 */
(function (root, factory) {
    var api = factory();

    if (typeof module === "object" && module.exports) module.exports = api;
    else root.VoiceStealth = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    "use strict";

    var SPEAKING = 5;
    var MIC_BIT = 1;

    /* A real call has one ssrc per participant per connection, and Discord
       allocates them per voice region. 256 is far past any real call and keeps
       the set from growing without limit in a tab that runs for days. */
    var MAPPED_LIMIT = 256;

    function remember(mapped, ssrc) {
        if (mapped.has(ssrc)) return;
        if (mapped.size >= MAPPED_LIMIT) {
            // Set iteration is insertion-ordered, so the first key is the
            // oldest. Dropping it only costs one extra blink if that ssrc ever
            // returns, which is cheaper than growing forever.
            var oldest = mapped.values().next();
            if (!oldest.done) mapped.delete(oldest.value);
        }
        mapped.add(ssrc);
    }

    /**
     * Decides what to do with one outgoing voice-socket frame.
     *
     * @param {*} data       whatever the caller was about to send
     * @param {Set<number>}  mapped  ssrc values already given a real frame (flash mode)
     * @param {string}       mode    "zero" or "flash"
     * @returns {string[]|null} frames to send instead, or null to send the original untouched
     */
    function rewrite(data, mapped, mode) {
        // Binary frames are never JSON, so there is nothing to inspect.
        if (typeof data !== "string") return null;

        // Cheap reject: every speaking frame is JSON with an "op" key. Most
        // frames on this socket are heartbeats and identify blobs.
        if (data.indexOf('"op"') === -1) return null;

        var packet;
        try {
            packet = JSON.parse(data);
        } catch (error) {
            return null;
        }

        if (!packet || packet.op !== SPEAKING) return null;
        if (!packet.d || typeof packet.d.speaking !== "number") return null;
        if ((packet.d.speaking & MIC_BIT) === 0) return null; // already silent

        packet.d.speaking &= ~MIC_BIT;

        var corrected = JSON.stringify(packet);

        if (mode === "flash" && typeof packet.d.ssrc === "number" && mapped && !mapped.has(packet.d.ssrc)) {
            remember(mapped, packet.d.ssrc);
            return [data, corrected];
        }

        return [corrected];
    }

    /**
     * Wraps a socket's send() so every outgoing frame goes through the filter.
     *
     * Returns a handle, or null when there was nothing to patch.
     *
     * @param {{send: Function}} socket
     * @param {{mode?: string, log?: Function, onRewrite?: Function}} [options]
     * @returns {{uninstall: Function, setMode: Function, mode: string}|null}
     */
    function install(socket, options) {
        options = options || {};

        if (!socket || typeof socket.send !== "function") return null;
        if (socket.__voiceStealth) return null;

        var state = {
            mode: options.mode === "flash" ? "flash" : "zero"
        };
        var log = typeof options.log === "function" ? options.log : function () {};
        var mapped = new Set();
        var original = socket.send.bind(socket);

        socket.send = function (data) {
            var frames = rewrite(data, mapped, state.mode);

            if (frames === null) return original(data);

            for (var i = 0; i < frames.length; i++) original(frames[i]);

            if (options.onRewrite) options.onRewrite(frames.length);
            else log("stealth: speaking suppressed (" + state.mode + ")");

            return undefined;
        };

        Object.defineProperty(socket, "__voiceStealth", {
            value: state,
            enumerable: false,
            configurable: true
        });

        return {
            get mode() {
                return state.mode;
            },
            setMode: function (mode) {
                state.mode = mode === "flash" ? "flash" : "zero";
                return state.mode;
            },
            uninstall: function () {
                try {
                    if (typeof socket.send === "function") socket.send = original;
                } catch (error) {
                    // A frozen socket cannot be restored; nothing to do.
                }
                try {
                    delete socket.__voiceStealth;
                } catch (error) {
                    // non-configurable in an old engine: leave the marker
                }
                mapped.clear();
            }
        };
    }

    /**
     * True if a socket looks like a Discord voice gateway rather than the main
     * gateway. The voice socket is the only one that ever sends opcode 5, so the
     * URL is a hint, not a requirement.
     */
    function looksLikeVoice(url) {
        return typeof url === "string" && /\/\?v=\d+$/.test(url) && url.indexOf("gateway.discord.gg") === -1;
    }

    return {
        rewrite: rewrite,
        install: install,
        looksLikeVoice: looksLikeVoice,
        SPEAKING: SPEAKING,
        MIC_BIT: MIC_BIT,
        MAPPED_LIMIT: MAPPED_LIMIT
    };
});
