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
 */
(function (root, factory) {
    var api = factory();

    if (typeof module === "object" && module.exports) module.exports = api;
    else root.VoiceStealth = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    "use strict";

    var SPEAKING = 5;
    var MIC_BIT = 1;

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

        if (mode === "flash" && typeof packet.d.ssrc === "number" && !mapped.has(packet.d.ssrc)) {
            mapped.add(packet.d.ssrc);
            return [data, corrected];
        }

        return [corrected];
    }

    /**
     * Wraps a socket's send() so every outgoing frame goes through the filter.
     * Safe to call twice; the second call is a no-op.
     */
    function install(socket, options) {
        options = options || {};

        if (!socket || typeof socket.send !== "function") return false;
        if (socket.__voiceStealth) return false;

        var mode = options.mode === "flash" ? "flash" : "zero";
        var log = typeof options.log === "function" ? options.log : function () {};
        var mapped = new Set();
        var original = socket.send.bind(socket);

        socket.send = function (data) {
            var frames = rewrite(data, mapped, mode);

            if (frames === null) return original(data);

            for (var i = 0; i < frames.length; i++) original(frames[i]);

            if (options.onRewrite) options.onRewrite(frames.length);
            else log("stealth: speaking suppressed (" + mode + ")");

            return undefined;
        };

        Object.defineProperty(socket, "__voiceStealth", { value: true, enumerable: false });
        return true;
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
        MIC_BIT: MIC_BIT
    };
});
