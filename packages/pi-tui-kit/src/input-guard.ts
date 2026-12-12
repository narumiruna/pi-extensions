const START = "\x1b[200~";
const END = "\x1b[201~";

function markerPrefix(text: string): string {
  const offset = text.lastIndexOf("\x1b");
  if (offset < 0 || text.length - offset >= START.length) return "";
  const suffix = text.slice(offset);
  return START.startsWith(suffix) || END.startsWith(suffix) ? suffix : "";
}

export function createPasteGuard() {
  let active = false;
  let prefix = "";
  return (data: string): "input" | "prefix" | "paste" => {
    const text = prefix + data;
    const start = text.lastIndexOf(START);
    const end = text.lastIndexOf(END);
    const marked = start >= 0 || end >= 0;
    const pasted = active || marked;
    if (marked) active = start > end;
    prefix = markerPrefix(text);
    if (pasted) return "paste";
    return prefix ? "prefix" : "input";
  };
}
