# Stealth Speaking

Your voice transmits. The green ring never lights up — not for you, not for
anyone else in the call.

Four flavours, same core:

| Path | For |
| --- | --- |
| `userscript/stealth-speaking.user.js` | Tampermonkey / Violentmonkey / any userscript manager, or loaded straight into Equicord's userscript folder |
| `betterdiscord/StealthSpeaking.plugin.js` | BetterDiscord |
| `vencord/stealthSpeaking/index.ts` | Vencord / Equicord (put the folder in `src/plugins/`, then `pnpm build`) |
| `core.js` | The filter on its own, for anything else |

---

## Why this works

The ring is **not** drawn from audio. Discord's voice pipeline has two separate
channels:

- **Audio** — RTP over UDP, keyed by `ssrc`. This is what people hear.
- **State** — a JSON WebSocket to the voice server. Opcode `5` is `SPEAKING`:

  ```json
  { "op": 5, "d": { "speaking": 1, "delay": 0, "ssrc": 1234 } }
  ```

`sending` bit 0 of `d.speaking` is the microphone flag. The voice server relays
that event to every other client, and *that* is what turns the ring on.

Audio delivery does not depend on the flag. It depends on the `ssrc`, which is
already established during connection setup. So rewriting `speaking` from `1` to
`0` on the way out keeps your microphone flowing and leaves every other client
convinced you are silent.

```
your mic  ->  Opus  ->  RTP/UDP        ->  they hear you         (untouched)
your state ->  op 5 speaking=1  ->  patched to 0  ->  nobody's ring lights
```

### The worker problem

Modern Discord builds the voice engine in a **Web Worker made from a Blob of
JavaScript**. A userscript or plugin that patches `window.WebSocket` only
patches the page's sockets — the main gateway — and never touches the voice
socket, because that socket lives in a different JavaScript context.

So the patch wraps `Blob` as well. Any blob with a JavaScript MIME type gets the
same patch prepended before it is handed to `URL.createObjectURL` and turned
into a worker. It is synchronous, which is the only reason it works inside a
constructor, and it covers every worker Discord builds this way.

That is the non-obvious half of this thing, and it is the half that the
`__voiceStealth` sentinel exists to prove in the tests.

---

## Modes

**Zero mode** (default) — the microphone bit is never set. The ring never lights.
This is the clean version.

**Flash mode** — sends the real frame once, then immediately sends a corrected
one. The ring blinks for a single frame and the `ssrc -> user` mapping is
guaranteed to reach the other clients. Use this only if people report that they
cannot hear you in zero mode. In the Vencord plugin it is a setting; the other
flavours hard-code zero mode, which is one line to change.

---

## What was actually run

`powershell -File stealth-speaking/tests/run-all.ps1` — all green.

| Suite | Checks | What it proves |
| --- | --- | --- |
| `tests/harness.js` | 30 / 30 | `rewrite()` on real frame shapes: speaking frames rewritten, identify / select-protocol / binary / malformed / wrong-type frames untouched, flash mode mapping, `install()` idempotence |
| `tests/betterdiscord-harness.js` | 12 / 12 | The actual `.plugin.js` loaded into a fake client: arm, filter, blob prepend, worker scope patched in a separate `vm` context, disarm, Blob restored |
| `tests/vencord-harness.mjs` | 8 / 8 | The bundled plugin (esbuild, 2,603 B) doing the same against stubs |
| `tests/browser.html` | 6 / 6 | The shipped userscript in a **real browser** — page patch, frame filtering, and a real `new Worker()` built from a Blob inheriting the patch |

The browser test is the one that matters most: it is the only place a real
`Blob`, a real `URL.createObjectURL` and a real `Worker` all exist at once.

Not tested: an actual Discord voice session. There is no voice-capable test
account here, so the end-to-end claim rests on the protocol reading above. If the
ring still appears, the socket that is sending it was not reached and that is a
finding worth reporting, not a mysterious failure.

---

## Install

**Userscript**

```
1. Install Tampermonkey (or Violentmonkey).
2. Open userscript/stealth-speaking.user.js and accept the install prompt.
3. Reload Discord.
4. Open devtools console — expect: [stealth-speaking] armed: page sockets + worker blobs
```

`@run-at document-start` is required. If the manager injects late, the page
patch still works but the already-built voice worker will not have it — reload
after installing.

**BetterDiscord**

```
1. Copy betterdiscord/StealthSpeaking.plugin.js into %appdata%\BetterDiscord\plugins\
2. Reload (Ctrl+R), then enable it in Settings -> Plugins.
```

**Vencord / Equicord**

```
1. Copy the vencord/stealthSpeaking folder into src/plugins/
2. pnpm build
3. Enable StealthSpeaking in Settings -> Plugins.
4. Optional: turn on "flash" if people cannot hear you.
```

---

## When it stops working

Discord changes the voice protocol occasionally. Three things to check, in order:

1. **Is the opcode still 5?** In devtools, join a call and watch the voice socket.
   If `SPEAKING` moved, change the `5` in `filter()`.
2. **Is the ring coming from the client instead of the server?** Some clients draw
   a local ring from the media engine. If so this cannot hide it from *them* only —
   but nobody else would see it either, which is still the point.
3. **Did `Blob` get replaced by something that is not a constructor?** The wrapper
   degrades to the native constructor on any error, so the client keeps working
   and the plugin simply stops hiding the ring.

Never breaks the client. Every entry point is wrapped in `try/catch` and falls
back to native behaviour, which is deliberate: a plugin that eats voice chat to
hide a circle is a bad trade.
