/*
 * Loads the BetterDiscord plugin the way BetterDiscord would, with just enough
 * of the client present to prove the patch does what it claims.
 *
 *   node stealth-speaking/tests/betterdiscord-harness.js
 */
"use strict";

const path = require("path");
const vm = require("vm");
const assert = require("assert");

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

global.window = global;
global.WebSocket = FakeSocket;
global.BdApi = {
    UI: {
        showToast(message, options) { toasts.push({ message, options }); }
    }
};

const NativeBlob = Blob;
global.Blob = NativeBlob;

/* ---- load and start ---- */

const Plugin = require(pluginPath);
const plugin = new Plugin({ name: "StealthSpeaking" });

check("plugin constructs", typeof plugin === "object");

plugin.start();

check("start toasted", toasts.length === 1, toasts.length + " toasts");
check("page WebSocket patched", FakeSocket.prototype.__voiceStealth === true);

{
    const socket = new FakeSocket();
    socket.send(speaking(1));
    check("speaking frame rewritten", socket.sent.length === 1 && (JSON.parse(socket.sent[0]).d.speaking & 1) === 0);
}

{
    const socket = new FakeSocket();
    socket.send(JSON.stringify({ op: 3, d: { ssrc: 1, ip: "1.2.3.4", port: 1 } }));
    check("select protocol untouched", socket.sent.length === 1 && JSON.parse(socket.sent[0]).op === 3);
}

/* ---- the worker path ---- */

async function workerPath() {
    const source = "self.postMessage('hi');";
    const blob = new Blob([source], { type: "application/javascript" });
    const text = await blob.text();

    check("javascript blob was prepended to", text.startsWith("(") && text.indexOf("__voiceStealth") !== -1);
    check("original worker source survived", text.trim().endsWith(source));

    const plain = await new Blob(["x"], { type: "text/plain" }).text();
    check("non-js blob untouched", plain === "x");

    // Run the prepended text in a clean scope with its own WebSocket, exactly as
    // a worker would, and confirm that scope's sockets are filtered too.
    class WorkerSocket {
        constructor() { this.sent = []; }
        send(frame) { this.sent.push(frame); }
    }

    const sandbox = { WebSocket: WorkerSocket, JSON, Object, self: {} };
    sandbox.self = sandbox;

    vm.runInNewContext(text.replace(/self\.postMessage\('hi'\);/, ""), sandbox);

    const socket = new WorkerSocket();
    socket.send(speaking(1, 55));

    check("worker scope patched", WorkerSocket.prototype.__voiceStealth === true);
    check("worker socket filtered", socket.sent.length === 1 && (JSON.parse(socket.sent[0]).d.speaking & 1) === 0);
}

workerPath()
    .then(() => {
        plugin.stop();
        check("stop toasted", toasts.length === 2, toasts.length + " toasts");
        check("native Blob restored", window.Blob === NativeBlob);

        console.log("");
        console.log(passed + " passed, " + failed + " failed");
        process.exit(failed === 0 ? 0 : 1);
    })
    .catch(error => {
        console.error(error);
        process.exit(1);
    });
