/*
 * Runs the bundled Vencord plugin against a fake client.
 *
 *   node stealth-speaking/tests/vencord-harness.mjs
 *
 * Expects tests/build/vencord-bundle.mjs to exist — tests/run-all.ps1 makes it.
 */
import assert from "node:assert";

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

function speaking(value, ssrc) {
    return JSON.stringify({ op: 5, d: { speaking: value, delay: 0, ssrc: ssrc || 1234 } });
}

class FakeSocket {
    constructor() { this.sent = []; }
    send(frame) { this.sent.push(frame); }
}

const NativeBlob = globalThis.Blob;

globalThis.window = globalThis;
globalThis.WebSocket = FakeSocket;

const { default: plugin } = await import("./build/vencord-bundle.mjs");

check("plugin exported", typeof plugin === "object" && plugin.name === "StealthSpeaking");
check("start is a function", typeof plugin.start === "function");

plugin.start();

check("page WebSocket patched", FakeSocket.prototype.__voiceStealth === true);

{
    const socket = new FakeSocket();
    socket.send(speaking(1));
    check("speaking frame rewritten",
        socket.sent.length === 1 && (JSON.parse(socket.sent[0]).d.speaking & 1) === 0);
}

{
    const socket = new FakeSocket();
    socket.send(JSON.stringify({ op: 5, d: { speaking: 0, delay: 0, ssrc: 9 } }));
    check("silent frame untouched",
        socket.sent.length === 1 && JSON.parse(socket.sent[0]).d.speaking === 0);
}

{
    const blob = new Blob(["self.onmessage = 1;"], { type: "application/javascript" });
    const text = await blob.text();
    check("worker blob carries the patch", text.indexOf("__voiceStealth") !== -1);
}

{
    const blob = new Blob(["png"], { type: "image/png" });
    check("non-js blob untouched", (await blob.text()) === "png");
}

plugin.stop();
check("native Blob restored", globalThis.Blob === NativeBlob);

console.log("");
console.log(passed + " passed, " + failed + " failed");
process.exit(failed === 0 ? 0 : 1);
