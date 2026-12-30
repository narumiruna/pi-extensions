import { createPasteGuard } from "@narumitw/pi-tui-kit/input-guard";

export class BtwPasteGuard {
  private classifyInput = createPasteGuard();
  private pendingPrefix = false;

  classify(data: string) {
    const kind = this.classifyInput(data);
    this.pendingPrefix = kind === "prefix";
    return kind;
  }

  clearPrefix(): void {
    if (!this.pendingPrefix) return;
    this.classifyInput = createPasteGuard();
    this.pendingPrefix = false;
  }

  consume(data: string): boolean {
    const kind = this.classify(data);
    return kind === "paste" || (kind === "prefix" && data !== "\x1b");
  }
}
