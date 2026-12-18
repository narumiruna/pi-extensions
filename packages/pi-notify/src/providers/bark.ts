import { type DeliveryResult, isObject, type NotificationProvider } from "../provider.js";
import { normalizeHttpUrl, postJson, truncateUtf8 } from "./http.js";

export function createBarkProvider(fetcher: typeof fetch = fetch): NotificationProvider {
  return {
    id: "bark",
    label: "Bark",
    validate(value) {
      if (!isObject(value) || value.provider !== "bark") return undefined;
      if (typeof value.label !== "string" || !value.label.trim() || value.label.length > 128) return undefined;
      const serverUrl = normalizeHttpUrl(value.serverUrl);
      if (!serverUrl || typeof value.deviceKey !== "string" || !/^[\x21-\x7e]{1,512}$/.test(value.deviceKey))
        return undefined;
      return { provider: "bark", label: value.label, serverUrl, deviceKey: value.deviceKey };
    },
    async send(destination, notification, signal): Promise<DeliveryResult> {
      if (signal.aborted) return { state: "cancelled", code: "cancelled" };
      const valid = this.validate(destination);
      if (valid?.provider !== "bark") return { state: "failed", code: "invalid-destination" };
      const title = truncateUtf8(notification.title, 256);
      let remaining = 3000 - Buffer.byteLength(JSON.stringify({ title, body: "" }), "utf8");
      let body = "";
      for (const point of truncateUtf8(notification.body, 2048)) {
        const encodedBytes = Buffer.byteLength(JSON.stringify(point), "utf8") - 2;
        if (encodedBytes > remaining) break;
        body += point;
        remaining -= encodedBytes;
      }
      const result = await postJson(
        `${valid.serverUrl}/push`,
        { device_key: valid.deviceKey, title, body },
        signal,
        fetcher,
      );
      if (result.state !== "response") return result;
      if (result.status !== 200 || !isObject(result.body) || typeof result.body.code !== "number")
        return { state: "failed", code: "response" };
      return result.body.code === 200 ? { state: "accepted" } : { state: "failed", code: "api" };
    },
  };
}
