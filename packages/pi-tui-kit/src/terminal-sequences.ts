const ESC = 0x1b;
const BEL = 0x07;
const CSI = 0x9b;
const ST = 0x9c;
const OSC = 0x9d;
const DCS = 0x90;
const SOS = 0x98;
const PM = 0x9e;
const APC = 0x9f;

interface SequenceState {
  kind: "escape" | "csi" | "string";
  index: number;
  bellTerminates: boolean;
}

export function sanitizeTerminal(value: string, renderCharacter: (codePoint: number) => string): string {
  let output = "";
  for (let index = 0; index < value.length; ) {
    const sequence = introducedSequenceState(value, index);
    if (sequence) {
      index = skipSequence(value, sequence);
      continue;
    }
    const codePoint = value.codePointAt(index) ?? 0;
    if (!isBidiControl(codePoint)) output += renderCharacter(codePoint);
    index += codePoint > 0xffff ? 2 : 1;
  }
  return output;
}

function skipGenericEscSequence(value: string, start: number): number {
  let index = start + 1;
  while (index < value.length) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code > 0x2f) break;
    index += 1;
  }
  const final = value.charCodeAt(index);
  return final >= 0x30 && final <= 0x7e ? index + 1 : start + 1;
}

function skipSequence(value: string, state: SequenceState): number {
  let { kind, index, bellTerminates } = state;
  while (index < value.length) {
    if (kind === "escape") {
      const introducer = value.charCodeAt(index + 1);
      if (introducer === 0x5b) {
        kind = "csi";
        index += 2;
        continue;
      }
      if (introducer === 0x5d) {
        kind = "string";
        bellTerminates = true;
        index += 2;
        continue;
      }
      if (introducer === 0x50 || introducer === 0x58 || introducer === 0x5e || introducer === 0x5f) {
        kind = "string";
        bellTerminates = false;
        index += 2;
        continue;
      }
      return skipGenericEscSequence(value, index);
    }

    const code = value.charCodeAt(index);
    if (kind === "string") {
      if (bellTerminates && code === BEL) return index + 1;
      if (code === ST) return index + 1;
      if (code === ESC && value.charCodeAt(index + 1) === 0x5c) return index + 2;
    }
    const interrupted = introducedSequenceState(value, index);
    if (interrupted) {
      kind = interrupted.kind;
      index = interrupted.index;
      bellTerminates = interrupted.bellTerminates;
      continue;
    }
    if (kind === "csi" && code >= 0x40 && code <= 0x7e) return index + 1;
    index += 1;
  }
  return value.length;
}

function introducedSequenceState(value: string, start: number): SequenceState | undefined {
  const introducer = value.charCodeAt(start);
  if (introducer === ESC) {
    return { kind: "escape", index: start, bellTerminates: false };
  }
  if (introducer === CSI) {
    return { kind: "csi", index: start + 1, bellTerminates: false };
  }
  if (introducer === OSC || introducer === DCS || introducer === SOS || introducer === PM || introducer === APC) {
    return { kind: "string", index: start + 1, bellTerminates: introducer === OSC };
  }
  return undefined;
}

export function isControl(codePoint: number): boolean {
  return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
}

function isBidiControl(codePoint: number): boolean {
  return (
    codePoint === 0x061c ||
    codePoint === 0x200e ||
    codePoint === 0x200f ||
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2066 && codePoint <= 0x2069)
  );
}
