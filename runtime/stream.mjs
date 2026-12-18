// scrcpy 5.1's wire format is versioned with the server JAR, not independently.
// See genymobile/scrcpy v5.1: device/Streamer.java and control/ControlMessageReader.java.
const maxPacket = 12 * 1024 * 1024;

export function packets(codec, onSize, onFrame) {
  let pending = Buffer.alloc(0);
  let header = true;
  return (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    if (header && pending.length >= 4) {
      if (pending.readUInt32BE(0) !== codec) throw new Error("The emulator did not provide the requested codec.");
      header = false;
      pending = pending.subarray(4);
    }
    while (pending.length >= 12) {
      const flags = pending[0];
      if (flags & 0x80) {
        onSize(pending.readUInt32BE(4), pending.readUInt32BE(8));
        pending = pending.subarray(12);
        continue;
      }
      const count = pending.readUInt32BE(8);
      if (count > maxPacket) throw new Error("Invalid screen packet length.");
      if (pending.length < count + 12) break;
      // Keep the 12-byte time/flags header. The browser uses it to reconfigure
      // WebCodecs on rotation and to distinguish sync frames from deltas.
      onFrame(pending.subarray(0, 12 + count));
      pending = pending.subarray(12 + count);
    }
  };
}

export function touchPacket({ action, id, x, y }, width, height) {
  if (![0, 1, 2, 3].includes(action) || !Number.isSafeInteger(id) || id < 0 ||
      ![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1) || !width || !height) return;
  const b = Buffer.alloc(32);
  b[0] = 2;
  b[1] = action;
  b.writeBigUInt64BE(BigInt(id), 2);
  b.writeUInt32BE(Math.round(x * (width - 1)), 10);
  b.writeUInt32BE(Math.round(y * (height - 1)), 14);
  b.writeUInt16BE(width, 18);
  b.writeUInt16BE(height, 20);
  b.writeUInt16BE(action === 1 || action === 3 ? 0 : 0xffff, 22);
  return b;
}

const keys = new Map(Object.entries({
  Back: 4, Home: 3, Recents: 187, Enter: 66, Backspace: 67, Escape: 111, Space: 62,
  ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22, Tab: 61,
}));
export function keyPacket(code, up) {
  let key = keys.get(code);
  if (/^Key[A-Z]$/.test(code)) key = code.charCodeAt(3) - 65 + 29;
  if (/^Digit[0-9]$/.test(code)) key = Number(code[5]) + 7;
  if (!key) return;
  const b = Buffer.alloc(14);
  b[1] = +!!up;
  b.writeUInt32BE(key, 2);
  return b;
}
