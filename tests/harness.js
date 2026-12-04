/*
 * Runs the stealth-speaking filter against synthetic voice frames.
 *   node stealth-speaking/tests/harness.js
 */
"use strict";

const path = require("path");
const VoiceStealth = require(path.join(__dirname, "..", "core.js"));

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
    if (condition) {
        passed++;
        console.log("  ok    " + name);
    } else {
        failed++;
        console.log("  FAIL  " + name + (detail ? "  -> " + detail : ""));
    }
}

function framesOf(data, mapped, mode) {
    return VoiceStealth.rewrite(data, mapped || new Set(), mode || "zero");
}

function speaking(value, ssrc) {
    return JSON.stringify({ op: 5, d: { speaking: value, delay: 0, ssrc: ssrc || 1234 } });
}

console.log("rewrite()");

{
    const out = framesOf(speaking(1));
    check("speaking=1 becomes one frame", Array.isArray(out) && out.length === 1);
    const parsed = JSON.parse(out[0]);
    check("microphone bit cleared", (parsed.d.speaking & 1) === 0, "speaking=" + parsed.d.speaking);
    check("ssrc preserved", parsed.d.ssrc === 1234);
    check("opcode preserved", parsed.op === 5);
    check("delay preserved", parsed.d.delay === 0);
}

{
    const frame = speaking(0);
    check("speaking=0 passes through untouched", framesOf(frame) === null);
}

{
    const frame = JSON.stringify({ op: 1, d: { server_id: "123", user_id: "456" } });
    check("identify passes through untouched", framesOf(frame) === null);
}

{
    const frame = JSON.stringify({ op: 3, d: { ssrc: 42, ip: "1.2.3.4", port: 50000 } });
    check("select protocol passes through untouched", framesOf(frame) === null);
}

{
    check("binary frame passes through untouched", framesOf(Buffer.from([0x7b, 0x22])) === null);
}

{
    check("malformed JSON passes through untouched", framesOf('{"op":5,' + '"d":') === null);
}

{
    check("non-object JSON passes through untouched", framesOf('"hello"') === null);
}

{
    check("op 5 without d passes through untouched", framesOf(JSON.stringify({ op: 5 })) === null);
}

{
    check("op 5 with string speaking passes through untouched",
        framesOf(JSON.stringify({ op: 5, d: { speaking: "1", ssrc: 9 } })) === null);
}

console.log("flash mode");

{
    const mapped = new Set();
    const first = framesOf(speaking(1, 777), mapped, "flash");
    check("first frame emits two", Array.isArray(first) && first.length === 2);
    check("first is the original", JSON.parse(first[0]).d.speaking === 1);
    check("second is corrected", (JSON.parse(first[1]).d.speaking & 1) === 0);
    check("ssrc recorded", mapped.has(777));

    const second = framesOf(speaking(1, 777), mapped, "flash");
    check("later frames emit one", Array.isArray(second) && second.length === 1);

    const other = framesOf(speaking(1, 888), mapped, "flash");
    check("new ssrc flashes again", other.length === 2);
}

console.log("install()");

{
    const sent = [];
    const socket = { send(frame) { sent.push(frame); } };

    const handle = VoiceStealth.install(socket, { mode: "zero" });
    check("install returns a handle", handle !== null && typeof handle.uninstall === "function");
    check("second install is a no-op", VoiceStealth.install(socket, { mode: "zero" }) === null);
    check("handle reports the mode", handle.mode === "zero", handle.mode);

    socket.send(speaking(1, 5));
    socket.send(JSON.stringify({ op: 1, d: {} }));

    check("two frames reached the socket", sent.length === 2, "got " + sent.length);
    check("speaking frame was rewritten", (JSON.parse(sent[0]).d.speaking & 1) === 0);
    check("identify frame was not", JSON.parse(sent[1]).op === 1);
    check("the wrapper is marked", socket.__voiceStealth !== undefined);

    handle.uninstall();
    check("uninstall clears the marker", socket.__voiceStealth === undefined);

    const before = sent.length;
    socket.send(speaking(1, 5));
    check("after uninstall the frame is untouched", sent.length === before + 1);
    check("and still carries the microphone bit", (JSON.parse(sent[sent.length - 1]).d.speaking & 1) === 1);
}

{
    const sent = [];
    const socket = { send(frame) { sent.push(frame); } };
    let rewrites = 0;

    const handle = VoiceStealth.install(socket, { mode: "flash", onRewrite(n) { rewrites += n; } });
    socket.send(speaking(1, 31));

    check("flash install emitted two frames", sent.length === 2, "got " + sent.length);
    check("onRewrite saw both frames", rewrites === 2, "got " + rewrites);

    handle.setMode("zero");
    check("setMode reports the new mode", handle.mode === "zero", handle.mode);

    const before = sent.length;
    socket.send(speaking(1, 32));
    check("after setMode zero only one frame goes out", sent.length === before + 1, "got " + (sent.length - before));
}

{
    // The mapped set is bounded, so a tab that runs for days cannot grow it
    // without limit and cannot start suppressing flashes it never earned.
    const mapped = new Set();
    for (let ssrc = 0; ssrc < VoiceStealth.MAPPED_LIMIT + 20; ssrc++) {
        VoiceStealth.rewrite(speaking(1, ssrc), mapped, "flash");
    }
    check("mapped set stays at the limit", mapped.size === VoiceStealth.MAPPED_LIMIT, "size " + mapped.size);
    check("the newest ssrc is remembered", mapped.has(VoiceStealth.MAPPED_LIMIT + 19));
    check("the oldest was dropped", !mapped.has(0));
}

console.log("looksLikeVoice()");

{
    check("gateway.discord.gg is not voice", VoiceStealth.looksLikeVoice("wss://gateway.discord.gg/?v=9&encoding=json") === false);
    check("a bare voice host is voice", VoiceStealth.looksLikeVoice("wss://c-usc1a-1.discord.media/?v=4") === true);
    check("null url is not voice", VoiceStealth.looksLikeVoice(null) === false);
}

console.log("");
console.log(passed + " passed, " + failed + " failed");
process.exit(failed === 0 ? 0 : 1);
