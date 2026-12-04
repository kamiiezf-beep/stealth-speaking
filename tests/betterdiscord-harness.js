/*
 * Loads the BetterDiscord plugin the way BetterDiscord would, with just enough
 * of the client present to prove the patch does what it claims.
 *
 *   node stealth-speaking/tests/betterdiscord-harness.js
 */
"use strict";

const path = require("path");
const vm = require("vm");

const pluginPath = path.join(__dirname, "..", "betterdiscord", "StealthSpeaking.plugin.js");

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

/* ---- fake client ---- */

class FakeSocket {
    constructor() { this.sent = []; }
    send(frame) { this.sent.push(frame); }
}

const toasts = [];
const store = {};

global.window = global;
global.WebSocket = FakeSocket;
global.BdApi = {
    UI: {
        showToast(message, options) { toasts.push({ message, options }); }
    },
    Data: {
        load(plugin, key) { return store[plugin + ":" + key]; },
        save(plugin, key, value) { store[plugin + ":" + key] = value; }
    }
};

const NativeBlob = Blob;
global.Blob = NativeBlob;

/* ---- load and start ---- */

const Plugin = require(pluginPath);
const plugin = new Plugin({ name: "StealthSpeaking" });

check("plugin constructs", typeof plugin === "object");
check("plugin has a name", plugin.getName() === "Stealth Speaking", plugin.getName());

plugin.start();

check("start toasted", toasts.length === 1, toasts.length + " toasts");
check("page WebSocket patched", Boolean(FakeSocket.prototype.__voiceStealth));
check("marker keeps the original send", typeof FakeSocket.prototype.__voiceStealth.originalSend === "function");
check("starts in zero mode", plugin._mode === "zero", plugin._mode);

{
    const socket = new FakeSocket();
    socket.send(speaking(1));
    check("speaking frame rewritten", socket.sent.length === 1 && (JSON.parse(socket.sent[0]).d.speaking & 1) === 0);
}

{
    const socket = new FakeSocket();
    socket.send(speaking(0));
    check("an already-silent frame is untouched", socket.sent.length === 1 && JSON.parse(socket.sent[0]).d.speaking === 0);
}

{
    const socket = new FakeSocket();
    socket.send(JSON.stringify({ op: 3, d: { ssrc: 1, ip: "1.2.3.4", port: 1 } }));
    check("select protocol untouched", socket.sent.length === 1 && JSON.parse(socket.sent[0]).op === 3);
}

/* ---- mode switching ---- */

plugin.setMode("flash");
check("mode is persisted", store["StealthSpeaking:mode"] === "flash", String(store["StealthSpeaking:mode"]));
check("page marker took the new mode", FakeSocket.prototype.__voiceStealth.mode === "flash");

{
    const socket = new FakeSocket();
    socket.send(speaking(1, 77));
    check("flash sends the real frame first", socket.sent.length === 2, "got " + socket.sent.length);
    check("the real frame keeps the microphone bit", (JSON.parse(socket.sent[0]).d.speaking & 1) === 1);
    check("the second frame is silent", (JSON.parse(socket.sent[1]).d.speaking & 1) === 0);
    check("both carry the same ssrc", JSON.parse(socket.sent[0]).d.ssrc === 77 && JSON.parse(socket.sent[1]).d.ssrc === 77);

    const again = new FakeSocket();
    again.send(speaking(1, 77));
    check("the same ssrc does not flash twice", again.sent.length === 1, "got " + again.sent.length);
}

plugin.setMode("zero");
{
    const socket = new FakeSocket();
    socket.send(speaking(1, 77));
    check("back in zero mode one frame goes out", socket.sent.length === 1, "got " + socket.sent.length);
}

/* ---- the worker path ---- */

async function workerPath() {
    const source = "self.postMessage('hi');";
    const blob = new Blob([source], { type: "application/javascript" });
    const text = await blob.text();

    check("javascript blob was prepended to", text.startsWith("(") && text.indexOf("__voiceStealth") !== -1);
    check("original worker source survived", text.trim().endsWith(source));
    check("the worker carries the mode literal", text.indexOf('("zero")') !== -1);

    const plain = await new Blob(["x"], { type: "text/plain" }).text();
    check("non-js blob untouched", plain === "x");

    // Run the prepended text in a clean scope with its own WebSocket, exactly as
    // a worker would, and confirm that scope's sockets are filtered too.
    class WorkerSocket {
        constructor() { this.sent = []; }
        send(frame) { this.sent.push(frame); }
    }

    const sandbox = { WebSocket: WorkerSocket, JSON, Object, Set, self: {} };
    sandbox.self = sandbox;

    vm.runInNewContext(text.replace(/self\.postMessage\('hi'\);/, ""), sandbox);

    const socket = new WorkerSocket();
    socket.send(speaking(1, 55));

    check("worker scope patched", Boolean(WorkerSocket.prototype.__voiceStealth));
    check("worker socket filtered", socket.sent.length === 1 && (JSON.parse(socket.sent[0]).d.speaking & 1) === 0);

    // Flash mode reaches the worker too, when the blob is built after switching.
    plugin.setMode("flash");
    const flashBlob = new Blob([source], { type: "application/javascript" });
    const flashText = await flashBlob.text();
    check("a later worker gets flash mode", flashText.indexOf('("flash")') !== -1);

    class FlashSocket {
        constructor() { this.sent = []; }
        send(frame) { this.sent.push(frame); }
    }
    const flashSandbox = { WebSocket: FlashSocket, JSON, Object, Set, self: {} };
    flashSandbox.self = flashSandbox;
    vm.runInNewContext(flashText.replace(/self\.postMessage\('hi'\);/, ""), flashSandbox);

    const flashSocket = new FlashSocket();
    flashSocket.send(speaking(1, 66));
    check("worker flash emits two frames", flashSocket.sent.length === 2, "got " + flashSocket.sent.length);
}

workerPath()
    .then(() => {
        plugin.stop();
        check("stop toasted", toasts.length >= 2, toasts.length + " toasts");
        check("native Blob restored", window.Blob === NativeBlob);
        check("page patch removed on stop", FakeSocket.prototype.__voiceStealth === undefined);

        const socket = new FakeSocket();
        socket.send(speaking(1, 9));
        check("after stop the frame is untouched", (JSON.parse(socket.sent[0]).d.speaking & 1) === 1);

        console.log("");
        console.log(passed + " passed, " + failed + " failed");
        process.exit(failed === 0 ? 0 : 1);
    })
    .catch(error => {
        console.error(error);
        process.exit(1);
    });
