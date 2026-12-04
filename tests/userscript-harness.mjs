/*
 * Runs the shipping userscript in a VM with a fake page, so the functions under
 * test are the ones that actually ship - not a copy.
 *
 *   node stealth-speaking/tests/userscript-harness.mjs
 *
 * The userscript patches WebSocket.prototype.send and wraps window.Blob. Both
 * are replaced here with minimal fakes that record what reached them.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, "..", "userscript", "stealth-speaking.user.js"), "utf8");

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
    if (condition) {
        passed++;
        console.log("  ok    " + name);
    } else {
        failed++;
        console.log("  FAIL " + name + (detail ? ` - ${detail}` : ""));
    }
}

function speaking(value, ssrc) {
    return JSON.stringify({ op: 5, d: { speaking: value, delay: 0, ssrc: ssrc || 1234 } });
}

/* A page with one real Blob and one WebSocket class, plus a localStorage. */
function boot(storedMode) {
    const store = new Map();
    if (storedMode) store.set("stealth-speaking:mode", storedMode);

    const infos = [];

    class RealBlob {
        constructor(parts, options) {
            this.parts = parts || [];
            this.type = (options && options.type) || "";
            this.size = this.parts.join("").length;
        }
        async text() {
            return this.parts.join("");
        }
    }

    class PageSocket {
        constructor() { this.sent = []; }
        send(frame) { this.sent.push(frame); }
    }

    const sandbox = {
        console: { info: (line) => infos.push(String(line)), warn: () => {}, error: () => {} },
        JSON,
        Object,
        Set,
        Array,
        String,
        Blob: RealBlob,
        WebSocket: PageSocket,
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: (k) => store.delete(k)
        },
        Worker: function Worker() {}
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;

    vm.createContext(sandbox);
    vm.runInContext(source, sandbox, { filename: "stealth-speaking.user.js" });

    return { sandbox, PageSocket, RealBlob, store, infos };
}

console.log("arm");
{
    const world = boot();
    check("the page socket is patched", Boolean(world.PageSocket.prototype.__voiceStealth));
    check("the API is exposed", typeof world.sandbox.__stealthSpeaking === "object");
    check("default mode is zero", world.sandbox.__stealthSpeaking.mode === "zero", world.sandbox.__stealthSpeaking.mode);
    check("it announced itself", world.infos.some((line) => line.includes("armed in zero mode")));
}

console.log("zero mode");
{
    const world = boot();
    const socket = new world.PageSocket();
    socket.send(speaking(1, 5));
    check("one frame goes out", socket.sent.length === 1, String(socket.sent.length));
    check("the microphone bit is cleared", (JSON.parse(socket.sent[0]).d.speaking & 1) === 0);
    check("the ssrc survives", JSON.parse(socket.sent[0]).d.ssrc === 5);

    const other = new world.PageSocket();
    other.send(JSON.stringify({ op: 1, d: { heartbeat_interval: 41250 } }));
    check("a non-speaking frame is untouched", JSON.parse(other.sent[0]).op === 1);

    const silent = new world.PageSocket();
    silent.send(speaking(0, 5));
    check("an already-silent frame is untouched", JSON.parse(silent.sent[0]).d.speaking === 0);

    const binary = new world.PageSocket();
    binary.send(new Uint8Array([1, 2, 3]));
    check("a binary frame is passed through", binary.sent.length === 1 && binary.sent[0] instanceof Uint8Array);
}

console.log("worker blobs");
{
    const world = boot();
    const blob = new world.sandbox.Blob(["self.onmessage = 1;"], { type: "application/javascript" });
    const text = await blob.text();
    check("the patch was prepended", text.indexOf("__voiceStealth") !== -1);
    check("the original source survived", text.trim().endsWith("self.onmessage = 1;"));
    check("the zero literal came along", text.indexOf('("zero")') !== -1);

    const png = new world.sandbox.Blob(["png"], { type: "image/png" });
    check("a non-js blob is untouched", (await png.text()) === "png");

    const plain = new world.sandbox.Blob(["x"]);
    check("a typeless blob is untouched", (await plain.text()) === "x");
}

console.log("switching to flash");
{
    const world = boot();
    world.sandbox.__stealthSpeaking.mode = "flash";
    check("the mode changed", world.sandbox.__stealthSpeaking.mode === "flash");
    check("it was persisted", world.store.get("stealth-speaking:mode") === "flash");

    const socket = new world.PageSocket();
    socket.send(speaking(1, 21));
    check("flash sends two frames", socket.sent.length === 2, String(socket.sent.length));
    check("the first keeps the microphone bit", (JSON.parse(socket.sent[0]).d.speaking & 1) === 1);
    check("the second is silent", (JSON.parse(socket.sent[1]).d.speaking & 1) === 0);
    check("both carry the same ssrc",
        JSON.parse(socket.sent[0]).d.ssrc === 21 && JSON.parse(socket.sent[1]).d.ssrc === 21);

    const again = new world.PageSocket();
    again.send(speaking(1, 21));
    check("a repeated ssrc does not flash again", again.sent.length === 1, String(again.sent.length));

    const fresh = new world.PageSocket();
    fresh.send(speaking(1, 22));
    check("a new ssrc flashes once", fresh.sent.length === 2, String(fresh.sent.length));

    const blob = new world.sandbox.Blob(["self.onmessage = 1;"], { type: "application/javascript" });
    check("a later worker carries the flash literal", (await blob.text()).indexOf('("flash")') !== -1);
}

console.log("a saved mode is honoured on load");
{
    const world = boot("flash");
    check("the API reports flash", world.sandbox.__stealthSpeaking.mode === "flash", world.sandbox.__stealthSpeaking.mode);
    check("it announced flash", world.infos.some((line) => line.includes("armed in flash mode")));

    const socket = new world.PageSocket();
    socket.send(speaking(1, 31));
    check("flash is live from the first frame", socket.sent.length === 2, String(socket.sent.length));
}

console.log("an invalid saved mode falls back");
{
    const world = boot("nonsense");
    check("falls back to zero", world.sandbox.__stealthSpeaking.mode === "zero", world.sandbox.__stealthSpeaking.mode);
}

console.log("a hostile localStorage does not break the arm");
{
    const world = boot();
    world.sandbox.localStorage.getItem = () => { throw new Error("blocked"); };
    world.sandbox.localStorage.setItem = () => { throw new Error("blocked"); };
    vm.runInContext(source, world.sandbox, { filename: "second.js" });
    check("the second injection is a no-op", world.infos.some((line) => line.includes("already armed")));
    let survived = true;
    try {
        world.sandbox.__stealthSpeaking.mode = "flash";
    } catch (error) {
        survived = false;
    }
    check("setting a mode does not throw", survived);
    check("and the mode still changed", world.sandbox.__stealthSpeaking.mode === "flash");
}

console.log("a throwing localStorage still arms");
{
    const world = boot();
    const hostile = {
        getItem: () => { throw new Error("blocked"); },
        setItem: () => { throw new Error("blocked") }
    };
    const fresh = { ...world.sandbox, localStorage: hostile };
    fresh.window = fresh;
    fresh.globalThis = fresh;
    vm.createContext(fresh);
    vm.runInContext(source, fresh, { filename: "hostile.js" });
    check("it armed anyway", Boolean(fresh.WebSocket.prototype.__voiceStealth));
    check("and defaulted to zero", fresh.__stealthSpeaking.mode === "zero", fresh.__stealthSpeaking.mode);
    let survived = true;
    try {
        fresh.__stealthSpeaking.mode = "flash";
    } catch (error) {
        survived = false;
    }
    check("mode switching survives a blocked store", survived && fresh.__stealthSpeaking.mode === "flash");
}

console.log();
console.log(`checks: ${passed}   failures: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
