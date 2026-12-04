// ../../AppData/Local/Temp/vencord-stubs/api/Settings.ts
function definePluginSettings(s) {
  return s;
}

// ../../AppData/Local/Temp/vencord-stubs/utils/types.ts
function definePlugin(p) {
  return p;
}
var OptionType = { BOOLEAN: "BOOLEAN", STRING: "STRING", NUMBER: "NUMBER" };

// stealth-speaking/vencord/stealthSpeaking/index.ts
function bootstrap() {
  var SENTINEL = "__voiceStealth";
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
    try {
      return JSON.stringify(packet);
    } catch (error) {
      return null;
    }
  }
  try {
    if (typeof WebSocket === "undefined") return;
    if (WebSocket.prototype[SENTINEL]) return;
    var original = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      var rewritten = filter(data);
      return rewritten === null ? original.call(this, data) : original.call(this, rewritten);
    };
    Object.defineProperty(WebSocket.prototype, SENTINEL, { value: true });
  } catch (error) {
  }
}
var settings = definePluginSettings({
  flash: {
    type: OptionType.BOOLEAN,
    description: "Send one real speaking frame first so other clients map your audio stream, then silence it. Use this if people cannot hear you in zero mode.",
    default: false
  }
});
var stealthSpeaking_default = definePlugin({
  name: "StealthSpeaking",
  description: "Transmit voice without the green speaking ring ever appearing for anyone.",
  authors: [{ name: "ollie", id: 0n }],
  settings,
  started: false,
  nativeBlob: null,
  start() {
    const NativeBlob = window.Blob;
    const injected = "(" + bootstrap.toString() + ")();\n";
    bootstrap();
    window.Blob = function(parts, options) {
      try {
        const type = options?.type ?? "";
        if (/javascript|ecmascript/i.test(type) && Array.isArray(parts))
          parts = [injected, ...parts];
      } catch {
      }
      return new NativeBlob(parts, options);
    };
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
export {
  stealthSpeaking_default as default
};
