/*
 * Runs the bundled Vencord plugin against a fake client.
 *
 *   node stealth-speaking/tests/vencord-harness.mjs
 *
 * Expects tests/build/vencord-bundle.mjs to exist - tests/run-all.ps1 makes it.
 */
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
check("a settings object exists", Boolean(plugin.settings) && Boolean(plugin.settings.store || plugin.settings.def || plugin.settings));

// The Vencord settings store is per-plugin in the real client; here the bundle
// exposes the plain definition, so give it a store the way Vencord would.
if (plugin.settings && !plugin.settings.store) plugin.settings.store = { flash: false };

plugin.start();

check("page WebSocket patched", Boolean(FakeSocket.prototype.__voiceStealth));
check("starts in zero mode", FakeSocket.prototype.__voiceStealth.mode === "zero", FakeSocket.prototype.__voiceStealth.mode);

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
    check("worker blob carries the zero literal", text.indexOf('("zero")') !== -1);
}

{
    const blob = new Blob(["png"], { type: "image/png" });
    check("non-js blob untouched", (await blob.text()) === "png");
}

/* flash mode through the setting, which restarts the plugin */
plugin.settings.store.flash = true;
plugin.stop();
plugin.start();

check("flash mode reaches the page marker", FakeSocket.prototype.__voiceStealth.mode === "flash");

{
    const socket = new FakeSocket();
    socket.send(speaking(1, 44));
    check("flash emits two frames", socket.sent.length === 2, "got " + socket.sent.length);
    check("the mapping frame keeps the bit", (JSON.parse(socket.sent[0]).d.speaking & 1) === 1);
    check("the follow-up is silent", (JSON.parse(socket.sent[1]).d.speaking & 1) === 0);

    const again = new FakeSocket();
    again.send(speaking(1, 44));
    check("a repeated ssrc does not flash again", again.sent.length === 1, "got " + again.sent.length);
}

{
    const blob = new Blob(["self.onmessage = 1;"], { type: "application/javascript" });
    const text = await blob.text();
    check("a new worker carries the flash literal", text.indexOf('("flash")') !== -1);
}

plugin.stop();
check("native Blob restored", globalThis.Blob === NativeBlob);
check("page patch removed on stop", FakeSocket.prototype.__voiceStealth === undefined);

{
    const socket = new FakeSocket();
    socket.send(speaking(1, 12));
    check("after stop the frame is untouched", (JSON.parse(socket.sent[0]).d.speaking & 1) === 1);
}

console.log("");
console.log(passed + " passed, " + failed + " failed");
process.exit(failed === 0 ? 0 : 1);
