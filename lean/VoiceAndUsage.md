# Pi Extensions：四個經證明及重現的反例

這四個反例對應修正前的版本 `d99712c8f5f1d1869d6208e3b0a47b35f6acbcf9`，不是目前分支的行為。檔案路徑從儲存庫根目錄算起。下列編號對應本次證明，不是之前 `Verifier.CodexVoice` 的四個案例。

## 1. 麥克風選單尚未確認時，索引可以已經換成另一個裝置

**衝突。** `packages/pi-codex-voice/src/recorder.ts:13–24,33–55`（R）將音訊索引和名稱配對。`packages/pi-codex-voice/src/codex-voice.ts:117–136`（V）用這個配對組成選項，且 `canReuse` 要求同名輸入恰好一個、索引相同。`await ctx.ui.select` 返回後，查找選項與判斷能否快取仍用開啟選單前的清單。`codex-voice.ts:139,11–13` 立即呼叫 `record`，`recorder.ts:86–100` 則只把音訊索引交給新的 FFmpeg 程序。這兩處必須指向同一個輸入，否則確認的名稱和送出的錄音請求不符。

**最小順序。** 在 macOS 互動模式，登入檢查通過、無快取、無正在執行的操作。按 F8，唯一選項是 `[0] A`。在選單開啟期間，讓裝置清單變為 `[0] B`，之後保持不變。重現程式用原始 `microphones()` 獨立查詢，確認目前索引 0 是 B。此時在 Pi 原始選單按 Enter 確認 A。入口未重新列舉便啟動一次 `ffmpeg -f avfoundation -i :0 …`。按 Esc、等子程序關閉，再按 F8，這次同一個 B 清單使程式要求重選 `[0] B`，沒有第二次啟動。這不是快取命中後未比對，而是**選單等待期間的變更沒有反映在第一次啟動**。

**證據範圍。** `Verifier.VoiceAndUsage.confirmedNameDiffersFromLiveInput` 同時檢查 A 不變及 A 被 B 取代兩條路徑，驗證舊快照仍會接受並快取 A、目前同索引配對為 B，且對目前清單執行相同判定會拒絕重用 A。模型以已辨識的清單列、單一選項和目前的索引對應表示裝置；取消後的下一次查詢假設子程序已關閉。重現使用真的 Pi 選單、按鍵分派、擴充功能工廠、解析和啟動參數，提供合成的 FFmpeg stderr、程序串流和登入狀態。觀察到的是**送出的索引對應錯誤**，並非證明實體 FFmpeg 一定成功錄到 B。沒有實際擷取或上傳音訊。

## 2. 同一筆剩餘 14.5% 的用量顯示為 15% 和 14%

**衝突。** `packages/pi-usage/src/providers/zai.ts:40–41,137–155`（Z）建立 `remaining = 100 - percentage`、`limit = 100` 的百分比資料。對這份資料，`packages/pi-usage/src/format.ts:691–695,842–849`（F）用 `remaining.toFixed(0)`，但 `format.ts:635–649,358–360` 先除以 100 再乘以 100，才做 `Math.round`。兩者都是同一份報告、同一個時段、同一個未使用百分比，且同樣顯示整數，沒有第二次取樣。

**重現。** 僅一個 `CREDIT_LIMIT`，`unit: 3, number: 5, percentage: 85.5`，沒有重設時間。原始 `queryProviderUsage` 回傳 `remaining: 14.5`。把同一物件交給兩個原始格式化函式，詳細報告為 `5h window: … 15% left`，狀態列為 `zai 5h:14%`。

**證明。** `Verifier.VoiceAndUsage.remainingDisplaysDisagree` 用整數商、餘數實作最接近偶數捨入，並檢查兩個運算的指數區間。`14.5 / 100` 在 `[1/8,1/4)`，binary64 間距為 `2^-55`；取其浮點值乘以 100 的結果位於 `[8,16)`，間距為 `2^-49`。第二次捨入後得到 `14.5 − 2^-49`，小於整數捨入的臨界點。兩條路徑對非負半整數都向上取整；差別在於進入最後捨入的值不同。這不是對所有 JavaScript 浮點運算的形式化。

## 3. 失效的歷史方案日期使有效方案資訊消失

**衝突。** `providers/zai.ts:86–108`（Z）收集完資料才選取目前且有效的方案。收集時先處理每筆 `nextRenewTime`。`providers/zai.ts:112–116,205–208` 接受有限正數毫秒，但立即呼叫的 `Date.toISOString()` 需要可表示的日期。`packages/pi-usage/src/query.ts:1422–1446`（Q）捕捉這個非取消例外並捨棄整份方案資料。`providers/zai.ts:56–61` 沒有備用 `level` 時不再產生方案註記。

**重現。** 第一筆 `Active` 為 `VALID`、`inCurrentPeriod: true`，第二筆 `Past` 為 `INVALID`、`inCurrentPeriod: false`。唯一改動是把第二筆 `nextRenewTime` 從 `8640000000000000` 增加 1 毫秒。這兩個值都是安全整數。前者顯示 `Plan: Active`，後者的原始正規化函式拋出 `RangeError: Invalid time value`，完整查詢只失去方案註記，用量資料不變。沒有宣稱整個查詢崩潰。

**證明。** `Verifier.VoiceAndUsage.inactiveRenewalDropsActivePlan` 模擬有效候選、依序轉換、JavaScript `TimeClip` 上限和外層例外處理。兩列都有狀態欄位，因此不會走缺欄位的候選分支。只處理正整數毫秒或缺值，不處理字串日期。

## 4. 同一個明確提供的短時段變成 0 小時和 5 小時

**衝突。** `providers/zai.ts:40–41,122–130,205–213`（Z）接受有限正小時數並先四捨五入至分鐘，未提供正值時才改用 300 分鐘。`format.ts:691–695`（F）使用製成的標籤，`format.ts:635–649,852–860` 卻將正規化後的零分鐘當作缺值並使用 `5h`。兩處使用的是同一筆資料，而非不同預設設定。

**重現。** 一個 `CREDIT_LIMIT`，`unit: 3, number: 1/256, percentage: 0`，無重設時間。`60/256` 分鐘取整為 0。報告為 `0h window: … 100% left`，狀態列為 `zai 5h:100%`。這是程式接受的合成邊界值，並未向供應商確認是否會回傳此數值。

**證明。** `Verifier.VoiceAndUsage.explicitWindowReplacedByFallback` 以 1/256 小時為單位，檢查單一時段的正規化、兩個顯示分支及 5 小時的對照組。比較時把兩個標籤轉成分鐘。選用的輸入和乘以 60 的結果在 binary64 均可精確表示。

## 證據與重跑方式

- 證明：`lean/Verifier/VoiceAndUsage.lean`。由 `lean/Verifier.lean` 匯入。四個命題以 `decide +kernel` 檢查，不使用 `native_decide`、佔位證明或新增公理。第一個定理的 `#print axioms` 列出 `propext`、`Classical.choice`、`Quot.sound`；其餘三個無公理依賴。
- Lean 4.37.1（`6be762c4573d467cf3159beda61a8e74cc269a36`），Lake `5.0.0-src+6be762c`。只用工具鏈內建的 Std，`lake-manifest.json` 沒有外部套件。`lake build` 與直接檢查皆通過。
- 重現：`lean/voice-usage-replay.mjs`。macOS arm64、Node.js 26.15.1、Pi 1.10.0、esbuild 0.28.2。使用既有依賴和已建置的工作區前置套件。保留原始入口，以 Node 載入器對應 `.js` 至 `.ts`，用 esbuild 在記憶體轉譯 `pi-usage` 的 TypeScript 參數屬性。未替換選單邏輯、解析器、驗證、查詢流程或顯示計算。用量輸入是模擬的兩個 HTTP JSON 回應；沒有連線、使用真實憑證或改動真實設定。
- 完整 SHA-256：`lean/voice-usage.sha256`。腳本在重現前後各核對一次：13 個檔案來自修正前的兩個套件，另 4 個來自目前安裝的 Pi。主要對照如下：

| 代號 | 路徑 | SHA-256 |
|---|---|---|
| V | `packages/pi-codex-voice/src/codex-voice.ts` | `d5ba1459e6cd701dc2026cc90539932092e029d2b5b71f9758877512a21371ad` |
| R | `packages/pi-codex-voice/src/recorder.ts` | `99ed8bcd92ce1b37d4cb997c1924ba534d49271a8d68c6cccc4839fe4ea37ad3` |
| Z | `packages/pi-usage/src/providers/zai.ts` | `20123d2a7b15f5c7db603748aac4821ad83c8b517fd4613b278ed77ba80f47ae` |
| F | `packages/pi-usage/src/format.ts` | `d6f2a242f8a8b6926d89691566a2f091d2ee121294002b4859f58207b6636945` |
| Q | `packages/pi-usage/src/query.ts` | `a5ac5305b7bd24fd420c0e63d899a8239b6b919d5d1457e39e79daa0a821a048` |

從已安裝依賴的儲存庫根目錄執行。重現腳本需要支援 `--no-lazy-fetch` 的 Git、`tar`，以及本機完整的上述版本。若是淺層複製，請先取得該版本。腳本用 `git archive` 將當時的 `pi-codex-voice` 和 `pi-usage` 解壓到 `lean/.lake/` 下的暫存目錄，從那裡載入原始碼，結束時移除該目錄。不需切換分支，也不要用目前分支的套件檔案核對歷史雜湊。

```sh
(cd lean && lake build && lake env lean Verifier/VoiceAndUsage.lean)
fnm exec --using=26.15.1 node lean/voice-usage-replay.mjs
```

最後一行預設重跑全部反例。加上 `voice` 或 `usage` 可單獨重跑。完整重現和 `voice` 需要 macOS，不需要麥克風。其他平台可執行 `fnm exec --using=26.15.1 node lean/voice-usage-replay.mjs usage`。

## 覆蓋範圍與限制

起始目錄遞迴盤點包含未追蹤與差異以外的檔案。本次依程式、測試、腳本和樣式副檔名列出 2,840 個檔案，起始時沒有額外未追蹤原始檔；排除 Git 內部資料、第三方依賴、建置輸出、生成目錄和快取。這不是 2,840 個檔案的完整審查。

完整檢視 `packages/pi-codex-voice/src/` 四個來源檔與 `test/index.test.ts`。另外追蹤 `pi-usage` 的 Z.AI 供應商、查詢、兩條格式化路徑與相關測試片段；抽查 `pi-goal`、`pi-stamp`、`pi-ticker` 的計算與設定路徑、Pi 的快捷鍵與選單實作。其他套件多數只列出或搜尋。沒有驗證真實裝置熱插拔、第三方服務的實際回應分布、Windows 硬體或完整程式的所有輸入。上述四個案例沒有未完成的證明或重現；手寫模型不等於對 TypeScript 全程式的證明，也不決定應修改哪一端。
