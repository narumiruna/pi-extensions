# Codex Voice 檢查結果

**4 個問題已修正。** 同一套重現腳本在原始版本 `07f558a7a` 重現全部問題，在[修正後的版本](fixed.sha256)通過全部回歸檢查。擴充套件的 22 個測試、TypeScript 和 Biome 檢查也全部通過。

| 問題 | 修正後的重現結果 |
| --- | --- |
| Esc 後的 F8 連發 | 在 FFmpeg 關閉前後，連發都不會再開啟麥克風。關閉後重新按下 F8 可以正常開始錄音。 |
| WAV 長度超出上限 | 在接收超出上限的資料塊前停止，明確報告 `WAV size limit`，不編碼或上傳殘缺的錄音。 |
| 管線讀取錯誤 | 等待 FFmpeg 退出時顯示 `Stopping…`，不再顯示 `REC` 或 `Transcribe`。 |
| 音量計誤判靜音 | 每 120 ms 取整段的峰值。兩種分塊方式顯示相同的音量條，產生的 WAV 逐位元組相同。 |

以下四節保留**修正前**的證據。原始碼行號對應[原始版本的 SHA-256 清單](sources.sha256)。Lean 4 證明的是原始模型的反例；修正後的行為由測試與實際執行驗證，並非對新程式的形式化證明。

## 1. Esc 取消後，F8 連發能再次啟動錄音

**觸發條件**：終端會區分按下和連發事件，並在 Esc 取消後繼續送出 F8 連發事件。這不是指每次按 Esc 都會重啟錄音。

1. 按一次 F8，選好麥克風。收到 0.6 秒音訊後，送出 F8 連發事件 `\x1b[19;1:2~`。錄音視窗會忽略它。
2. 按 Esc。擴充套件已送出 `q` 要求 FFmpeg 退出，焦點回到編輯器。
3. 30 ms 後，在第一個程序回報 `close` 前，再送出相同的連發事件。沒有第二次按下 F8。

**觀察**：只選了一次麥克風，卻呼叫了兩次 `spawn`。第二個錄音程序收到音訊後，畫面再次顯示 `● REC`。這證實程式發出了第二次錄音請求，並不表示每台實體裝置都能同時錄兩路音訊。

**衝突**：`index.ts:78–85` 明確排除連發。取消時，`index.ts:24–25,125–137` 會結束視窗並清除 `active`，沒有等 `recorder.ts:83–90,97,114–118` 的 `close`。焦點回到編輯器後，`index.ts:104–125,141–142` 註冊的啟動路徑會沿用麥克風。Pi 快捷鍵只比對是否為 F8，不區分按下和連發，因此同一次按鍵的連發能在取消後開始新錄音。

Pi 1.10.0 的相關路徑：`pi-tui/dist/keys.js:418–439,481–516,536–546,954–971`、`pi-tui/dist/tui.js:478–484,865–872`、`pi-coding-agent/dist/modes/interactive/components/custom-editor.js:62–66`、`interactive-mode.js:1940–1951,2509–2531`。這是擴充套件和 Pi 快捷鍵分派之間的整合問題。

證明：`Verifier.CodexVoice.repeatReopens`，第 117 行。重現：`replay.mjs:170–212`。

## 2. 超長錄音通過檢查，卻無法寫入 WAV

**觸發條件**：收到 4,294,967,260 bytes 非靜音的 PCM 音訊，按 F8 停止，FFmpeg 正常退出。以每秒 48,000 bytes 計算，約為 24 小時 51 分 18.48 秒。這是極端邊界，不影響一般短錄音。

**衝突**：`recorder.ts:100–109,114–124` 累計音訊長度，並在停止時接受這段完整、非靜音的錄音。但 `recorder.ts:30–44` 必須把 `bytes + 36` 寫入 WAV 的 32 位元 RIFF 長度欄位。音訊長度本身仍放得下，加上 36 後卻是 4,294,967,296，比上限多 1。少一個 16 位元取樣時，這個欄位仍可表示。

**觀察**：`recorder.ts:33` 拋出 `RangeError [ERR_OUT_OF_RANGE]`，上傳次數為 0。`index.ts:127–134` 只顯示要求檢查 FFmpeg、登入和連線的通用錯誤，沒有指出真正原因。

重現腳本重複送出同一個唯讀的 65,536-byte Buffer 共 65,535 次，再送出 65,500 bytes。原程式實際處理全部取樣，沒有改寫 `bytes`、替換 WAV 編碼器或配置一整份 4 GiB 的測試資料。

證明：`Verifier.CodexVoice.riffOverflow`，第 163 行；`fullChunks_spec` 以歸納法驗證累計結果。重現：`replay.mjs:233–257`。

## 3. 錄音已失敗，畫面仍顯示 `REC` 和 `Transcribe`

**觸發條件**：收到 1 秒正常音訊後，FFmpeg 的輸出管線發生讀取錯誤，程序尚未回報 `close`。

**衝突**：`recorder.ts:83–101,114–121` 已記下失敗、送出 `q`，並停止接收音訊。即使退出碼是 0，這段錄音也不可能通過檢查。`index.ts:27–48,60–85` 則在等待錄音結果時繼續依據舊的 `phase` 和已收到的音訊長度顯示錄音狀態。

**觀察**：錯誤後 120 ms，畫面仍顯示 `● REC 0:01` 和 `F8 / Enter Transcribe`。按 F8 會顯示 `Stopping…`，但程序正常退出後仍只得到 `Could not record`，沒有上傳。問題是等待 `close` 期間的狀態提示，不是拒絕損壞音訊的行為。

證明：`Verifier.CodexVoice.failedStillShowsRec`，第 131 行。重現：`replay.mjs:214–231`。

## 4. 完全相同的音訊，只改分塊就會顯示 `Silent`

**觸發條件**：連續 17 個 120 ms 更新週期，每次更新前收到 2,880 個取樣：前 2,879 個值為 8,224，最後 1 個為 0。兩次測試只改變管線如何分塊。

| 每次更新前送入的資料 | 2.04 秒時的畫面 | 停止後的結果 |
| --- | --- | --- |
| 一塊 5,760 bytes | 16 格音量條 | 非靜音，送至模擬端點 |
| 先送 5,758 bytes，再單獨送最後 2 bytes | `Silent` | 非靜音，送至模擬端點 |

**衝突**：`recorder.ts:100–109,121,128–133` 每收到一塊資料就重設 `peak`，但只要錄過非零取樣就保留 `silent = false`。`index.ts:15–22,66–73` 每 120 ms 只讀最後一塊的 `peak`。因此每個更新週期都有明顯訊號，畫面卻仍可能連續讀到零。這個對照排除了「先說話，後來才安靜」的情況。

**觀察**：兩次各產生 97,920 bytes 的 PCM，逐位元組比較整份 WAV 完全相同。受影響的是靜音提示，不是錄音內容。

證明：`Verifier.CodexVoice.packetizationChangesWarning`，第 179 行。重現：`replay.mjs:259` 至檔尾。

## 驗證與重跑

從專案根目錄執行。需要相同的專案依賴、Node.js 與 Lean 工具鏈。重現腳本會驗證 `packages/pi-codex-voice/src/index.ts` 和相關檔案的雜湊，符合 `fixed.sha256` 才會執行。若要驗證原始版本，請在獨立副本中使用 `07f558a7a` 的 `.pi/extensions/codex-voice`，不放入新套件，並把第一行的 `fixed.sha256` 換成 `sources.sha256`。

```sh
sha256sum -c lean/fixed.sha256
(cd lean && lake build && lake env lean Verifier/CodexVoice.lean)
node lean/replay.mjs
```

- [Lean 證明](Verifier/CodexVoice.lean)：`/home/narumi/src/pi-extensions/lean/Verifier/CodexVoice.lean`。Lean 4.37.1（`6be762c4573d467cf3159beda61a8e74cc269a36`），Lake `5.0.0-src+6be762c`。只用內建 Std，沒有外部 Lean 套件。建置與直接檢查均通過；4 個最終定理的 `#print axioms` 均顯示不依賴任何公理，未使用 `native_decide`。
- [重現腳本](replay.mjs)：`/home/narumi/src/pi-extensions/lean/replay.mjs`。Node.js 26.15.1，`@earendil-works/pi-tui` 和 `@earendil-works/pi-coding-agent` 均為 1.10.0。4 個案例斷言均通過。原始版本的清單有 10 個檔案，套件版本另含新的 `src/index.ts` 入口。
- 額外檢查：TypeScript 7.0.2 `node_modules/.bin/tsc -p packages/pi-codex-voice/tsconfig.json --noEmit` 通過。用 Vitest 5.1.2 的 `startVitest` 隔離執行 `index.test.ts`。原有 17 個測試全部通過；新增 5 個測試後，修正前有 4 個失敗，修正後 22/22 通過。

## 涵蓋範圍與限制

- 已讀取搬移前目標目錄的全部 6 個檔案：`index.ts`、`recorder.ts`、`transcribe.ts`、`index.test.ts`、`tsconfig.json`、`README.md`。追蹤了裝置選擇、快捷鍵、錄音、取消、WAV 編碼、登入檢查、轉錄與貼回編輯器的路徑。沒有只列出而未讀取的目標檔案。另查閱 Pi 的相關呼叫路徑，沒有審查整個第三方依賴或其他擴充套件。
- Lean 驗證的是從程式抽出的狀態和數值模型，不是整份 TypeScript。模型採用已解析的按鍵、依序發生的事件、對齊的 16 位元 PCM 和自然數運算；測試中的位元組數都小於 JavaScript 的精確整數界限。模型只區分音量是否為零，未模擬浮點音量條高度、作業系統排程或網路協定。
- 腳本從 `index.ts` 載入擴充套件。搬移後的入口轉匯出 `codex-voice.ts`。兩個版本都使用 Pi 的按鍵分派、編輯器和浮層。以模擬程序、計時器、設備選擇、測試憑證和 `fetch` 回應提供輸入。沒有開啟實體麥克風、讀取真實帳號設定或傳送網路請求。未驗證實體終端會否產生該連發序列、Windows/WSL 的硬體行為、真實服務或這些情境的發生頻率。
