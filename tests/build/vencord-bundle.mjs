// ../../AppData/Local/Temp/vencord-stubs/api/Settings.ts
function definePluginSettings(s) {
  return s;
}

// ../../AppData/Local/Temp/vencord-stubs/utils/types.ts
function definePlugin(p) {
  return p;
}
var OptionType = { BOOLEAN: "BOOLEAN", STRING: "STRING", NUMBER: "NUMBER" };

// ../ollie-tools/stealth-speaking/vencord/stealthSpeaking/index.ts
function bootstrap(mode) {
  var SENTINEL = "__voiceStealth";
  var MAPPED_LIMIT = 256;
  var current = mode === "flash" ? "flash" : "zero";
  var mapped = /* @__PURE__ */ new Set();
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
    try {
      packet = JSON.parse(data);
    } catch (error) {
      return null;
    }
    if (!packet || packet.op !== 5 || !packet.d) return null;
    if (typeof packet.d.speaking !== "number") return null;
    if ((packet.d.speaking & 1) === 0) return null;
    packet.d.speaking &= ~1;
    var corrected;
    try {
      corrected = JSON.stringify(packet);
    } catch (error) {
      return null;
    }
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
    WebSocket.prototype.send = function(data) {
      var rewritten = filter(data);
      if (rewritten === null) return originalSend.call(this, data);
      for (var i = 0; i < rewritten.length; i++) originalSend.call(this, rewritten[i]);
      return void 0;
    };
    Object.defineProperty(WebSocket.prototype, SENTINEL, {
      value: {
        originalSend,
        get mode() {
          return current;
        },
        set mode(next) {
          current = next === "flash" ? "flash" : "zero";
        }
      },
      configurable: true
    });
  } catch (error) {
  }
}
var settings = definePluginSettings({
  flash: {
    type: OptionType.BOOLEAN,
    description: "Send one real speaking frame first so other clients can map, mute and volume-control your audio. The ring blinks for a single frame. Leave this off if you want the ring completely invisible.",
    default: false,
    onChange() {
      const plugin = settings.__plugin;
      if (!plugin || !plugin.started) return;
      plugin.stop();
      plugin.start();
    }
  }
});
var stealthSpeaking_default = definePlugin({
  name: "StealthSpeaking",
  description: "Transmit voice without the green speaking ring ever appearing for anyone.",
  authors: [{ name: "ollie", id: 0n }],
  settings,
  started: false,
  nativeBlob: null,
  injected: { current: "" },
  _mode() {
    return settings.store.flash ? "flash" : "zero";
  },
  _injectorFor(mode) {
    return "(" + bootstrap.toString() + ")(" + JSON.stringify(mode) + ");\n";
  },
  start() {
    const NativeBlob = window.Blob;
    const mode = this._mode();
    this.injected.current = this._injectorFor(mode);
    bootstrap(mode);
    const box = this.injected;
    window.Blob = function(parts, options) {
      try {
        const type = options?.type ?? "";
        if (/javascript|ecmascript/i.test(type) && Array.isArray(parts))
          parts = [box.current, ...parts];
      } catch {
      }
      return new NativeBlob(parts, options);
    };
    window.Blob.prototype = NativeBlob.prototype;
    this.nativeBlob = NativeBlob;
    this.started = true;
    settings.__plugin = this;
  },
  stop() {
    if (this.nativeBlob) {
      window.Blob = this.nativeBlob;
      this.nativeBlob = null;
    }
    try {
      const marker = WebSocket.prototype.__voiceStealth;
      if (marker && typeof marker.originalSend === "function") {
        WebSocket.prototype.send = marker.originalSend;
        delete WebSocket.prototype.__voiceStealth;
      }
    } catch {
    }
    this.started = false;
  }
});
export {
  stealthSpeaking_default as default
};
