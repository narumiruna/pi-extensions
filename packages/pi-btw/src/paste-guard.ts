import { createPasteGuard } from "@narumitw/pi-tui-kit/input-guard";

export class BtwPasteGuard {
  private readonly classify = createPasteGuard();

  consume(data: string): boolean {
    const kind = this.classify(data);
    return kind === "paste" || (kind === "prefix" && data !== "\x1b");
  }
}
