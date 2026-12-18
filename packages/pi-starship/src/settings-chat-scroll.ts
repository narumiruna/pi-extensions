import { ScrollView } from "@earendil-works/pi-tui";
import type { SettingsChatAnchor } from "./settings-chat-transcript.js";

export class SettingsChatScrollView extends ScrollView {
  anchor: SettingsChatAnchor | undefined;
  restoreAnchor?: (anchor: SettingsChatAnchor) => number;

  override updateLayout(contentHeight: number, viewportHeight: number, requestRender: () => void): void {
    const manual = !this.isFollowingEnd;
    const target = manual && this.anchor ? this.restoreAnchor?.(this.anchor) : undefined;
    super.updateLayout(contentHeight, viewportHeight, requestRender);
    if (manual) this.scrollTo(target ?? this.scrollTop, { disableFollow: true });
  }
}
