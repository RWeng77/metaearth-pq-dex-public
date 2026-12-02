# PQ DEX：ME Hub 上用後量子簽章授權的換幣合約

這是一份跑在 ME Hub 上的換幣合約。資產存進合約之後，只有 **ML-DSA-44**（NIST FIPS 204）簽章能動它。送出交易的錢包只付手續費，改不了帳號持有人簽署的任何一個欄位。

MetaEarth Hackathon 2026 BEACON 參賽作品，賽道：**鏈上金融與交易**。

English version: [README.md](README.md)

> 狀態：2026-12-01 已部署到 **ME 測試網**（`mechain_400-1`）。合約地址與每一筆交易對應的功能見 [`docs/me-usage-evidence.md`](docs/me-usage-evidence.md)。所有測試在用官方原始碼編出的本機單節點 ME Hub 上通過。

## 專案說明

**目標使用者。** 把資產長期放在鏈上交易場所的 MEC 持有人，以及想知道後量子簽章在 CosmWasm 裡實際成本的 ME Network 開發者。

**待解問題。** ME Hub 的每個帳號都用 secp256k1 簽章，夠大的量子電腦可以破解它。NIST 已經公布替代標準 ML-DSA，但在智慧合約裡驗證它實不實用，公開資料很少：要多少 gas、交易多大、一般人在瀏覽器裡怎麼保管金鑰。

**核心功能。**

- 使用者在瀏覽器產生 ML-DSA-44 金鑰。私鑰用密碼加密，不離開裝置；使用前必須先下載備份檔。
- 公鑰註冊到合約裡，帳號 ID 是公鑰的 SHA-256。
- 任何人都可以把 MEC 或 DEMO（一個 CW20 測試代幣）存進已註冊的帳號。
- 在合約內換幣（固定乘積池，手續費 0.3%）和提領，都需要帳號的後量子簽章。簽章涵蓋鏈 ID、合約地址、帳號、序號、期限，以及該動作的每一個欄位。
- 任何錢包都可以代送簽好的授權，合約完全不看是誰送的。
- 網頁會顯示實際簽了哪些欄位，並有三個按鈕分別送出竄改、重播、過期的授權，讓人看到合約在鏈上拒絕的過程：擋在哪一道檢查、餘額前後有沒有變。

**ME 使用方式。**

- 合約跑在 **ME Hub** 的 CosmWasm 模組上。簽章在合約內驗證，不需要修改鏈，也不需要預編譯。
- 原生幣 **MEC** 是交易對的一邊，也用來付所有手續費。另一邊是用標準 `cw20-base` 部署的 MRC-20（CW20）代幣。
- 被簽署的內容包含 ME Hub 的鏈 ID，所以簽給測試網的授權拿到主網沒有用，反過來也一樣。
- 用戶端處理了標準 CosmJS 不支援的 ME Hub 特性：Ethermint 式帳號，以及 10,000 umec 的最低手續費（`e2e/me-client.ts`）。

## 倉庫內容

| 路徑 | 內容 |
|---|---|
| `contracts/pq-dex/` | 合約（Rust、CosmWasm）與單元測試 |
| `e2e/auth-encoding.ts` | 被簽署的位元組格式，測試和網頁共用 |
| `e2e/dex.test.ts` | 對真實鏈的端對端測試：完整流程加 26 筆被拒絕的交易 |
| `e2e/deploy.ts` | 部署 DEMO 代幣和合約，建立交易池 |
| `e2e/records.ts` | 每種交易各送一筆並記錄 hash、gas、大小 |
| `web/` | 網頁（React、TypeScript、Vite） |
| `scripts/` | Rust 工具鏈和本機鏈的 Docker 包裝 |
| `docs/contract-design.md` | 合約規格 |
| `docs/me-usage-evidence.md` | ME 使用證據：測試網紀錄與功能對照 |

## 授權怎麼運作

瀏覽器簽署下面這串位元組。合約用訊息裡的欄位，加上**它自己從鏈上讀到的**鏈 ID 和合約地址，重組出同一串位元組再驗章。所有整數都是大端序、固定寬度。

```
version(1) | action(1) | len+chain_id | len+contract_address | account_id(32) | nonce(8) | deadline(8)
換幣：  offer_asset(1) | offer_amount(16) | min_receive(16)
提領：  asset(1) | amount(16) | len+recipient
```

檢查依這個順序進行，便宜的先做：帳號已註冊、序號相符、還沒過期、簽章正確，然後才執行動作。全部成功序號才加一，所以失敗的交易不會改變任何東西。

簽章是純 ML-DSA-44（不預先雜湊），context 字串是 `metaearth-pq-dex/v1`。合約端用 `fips204` crate，瀏覽器端用 `@noble/post-quantum`。

## 體驗方式

### 依賴

Docker、Node.js 22 以上、git、curl。主機不需要安裝 Rust，它在容器裡跑。

### 只連測試網體驗（最快）

合約已經在測試網上，只需要啟動網頁：

```bash
(cd web && npm ci && npm run dev)     # http://127.0.0.1:5173
```

1. 頁面右上角選「ME 測試網」。
2. 在第 1 步連接 Meta Earth Wallet（錢包要先切到 Meta Earth Testnet），或建立測試錢包。複製地址，到[水龍頭](https://www.mec.me/zh-TW/faucet)領測試 MEC（選 Hub）。
3. 照頁面完成第 2 步（產生金鑰並下載備份）和第 3 步（註冊公鑰）。
4. 存入、換幣、提領。池子兩邊各只有約 1 顆，建議存入 0.05 MEC、換幣 0.02 MEC。
5. 在「三種攻擊」區塊各按一次，看合約拒絕。這一步要用測試錢包。

### 全部在本機執行

```bash
# 安裝 TypeScript 依賴。
(cd e2e && npm ci)
(cd web && npm ci)

# 只需一次：用官方原始碼編出本機 ME Hub 節點映像（約 10 分鐘），
# 並下載當作 DEMO 代幣的標準 cw20-base 合約。
scripts/localnet.sh build

# 在 127.0.0.1 啟動單節點鏈。
scripts/localnet.sh up

# 單元測試，然後編出最佳化的合約。
scripts/rust.sh pq-dex 'cargo test'
scripts/rust.sh pq-dex 'optimize.sh .'

# 端對端測試：部署全新合約，最後必須印出 "ALL 48 CHECKS PASSED"。
(cd e2e && npx tsx dex.test.ts)

# 部署給網頁用，然後啟動網頁。
(cd e2e && npx tsx deploy.ts)
(cd web && npm run dev)          # http://127.0.0.1:5173
```

在頁面右上角選「本機鏈」，建立測試錢包，複製地址，給它本機的測試幣：

```bash
(cd e2e && npx tsx fund-local.ts <me1 開頭的地址>)
```

`scripts/localnet.sh down` 會移除本機鏈。

### 自己部署到 ME 測試網

```bash
RPC=https://beta-hub-26657.explorer-testnet.me POOL_MEC=100000000 POOL_DEMO=100000000 \
  npx tsx deploy.ts              # 在 e2e/ 裡執行
```

部署用的是 `e2e/wallet.ts` 的測試錢包（助記詞第一次使用時產生在 `.cache/` 底下，git 會忽略），需要先從水龍頭領測試 MEC。網頁會自動讀到 `deployments/mechain_400-1.json`。

## 鏈上紀錄

ME 測試網，鏈 ID `mechain_400-1`，區塊瀏覽器 https://www.explorer-testnet.me/

| | |
|---|---|
| pq-dex 合約 | `me1gmhn0khnktcfryk7rwdg8flz0g24nlc9rsr3pvfwuudamqctgu8qtcx8ke`（code id 60，沒有管理者） |
| DEMO 代幣（標準 cw20-base v1.1.2） | `me1w0fvamykx7v2e6n5x0e2s39m0jz3krejjkpmgc3tmnqdf8p9fy5stz8nk5`（code id 59） |
| 合約 wasm 的 SHA-256 | `12ac2406dd3f48207d23d06a00fe4e8bf8a77dd825e539b66cdab2af22c508b8` |

每一筆交易的連結，以及它對應哪個功能，列在 [`docs/me-usage-evidence.md`](docs/me-usage-evidence.md)。

## 量測結果

2026-12-01 在 ME 測試網量到（`e2e/records.ts`）。gas 是鏈在交易結果裡回報的 `gas_used`；時間是從送出請求到看到交易進區塊。

| 操作 | gas | 交易大小 | 大小佔的 gas | 相對一般轉帳 | 上鏈時間 |
|---|---|---|---|---|---|
| 一般轉帳（對照基準） | 104,057 | 306 bytes | 30,600 | 1 倍 | 4.2 秒 |
| 註冊公鑰 | 404,919 | 2,109 bytes | 210,900 | 3.9 倍 | 4.7 秒 |
| 存入 MEC | 199,343 | 420 bytes | 42,000 | 1.9 倍 | 4.2 秒 |
| 存入 DEMO | 275,253 | 540 bytes | 54,000 | 2.6 倍 | 5.3 秒 |
| 換幣 | 542,391 | 3,746 bytes | 374,600 | 5.2 倍 | 4.2 秒 |
| 提領 MEC | 547,032 | 3,770 bytes | 377,000 | 5.3 倍 | 4.8 秒 |
| 提領 DEMO | 610,552 | 3,770 bytes | 377,000 | 5.9 倍 | 4.7 秒 |

**gas 花在哪裡。** ME Hub 對交易的每個位元組收 100 gas（`tx_size_cost_per_byte`），所以換幣的 3,746 bytes 就佔了 542,391 gas 裡的 374,600，約 69%。ML-DSA-44 驗章本身很便宜：重播的換幣在驗章之前就被拒絕，用了 512,427 gas；竄改的換幣被驗章擋下，用了 518,514。兩者相差約 6,000 gas，就是驗章的成本。在這條鏈上，後量子授權貴在簽章的大小，不是運算。

在 Node.js 裡簽章約 6 到 9 毫秒。以上都是單次量測，不是平均值。

測試：33 個合約單元測試，以及 48 項端對端檢查，其中 26 項是故意送上鏈讓合約拒絕的交易（欄位被竄改、用錯金鑰、簽章翻一個 bit、context 字串不同、重播、跳號、過期、簽給別份合約、簽給別的鏈 ID）。每一筆拒絕前後都比對合約可觀察到的完整狀態。

## 保護範圍與限制

- 後量子簽章保護的是**已經在合約裡**的資產的換幣和提領。存款、手續費，以及提領之後的資產，靠的仍是一般的 secp256k1 錢包。
- 金鑰不能更換也不能復原。合約沒有管理者，也不能升級。金鑰或密碼遺失，帳號裡的資產就永遠動不了；金鑰外洩也無法撤銷。
- 代送者可以拖延或不送，但改不了內容，也不能在期限後使用。因為滑價之類原因失敗的授權，在期限內可以再送一次。
- 不透過存入訊息、直接轉給合約的幣不屬於任何帳號，拿不回來。
- 兩個密碼函式庫都沒有經過第三方稽核，瀏覽器端的函式庫沒有防旁路攻擊，合約也沒有經過稽核。只能用測試資產。
- 一般錢包可以用官方的 Meta Earth Wallet 擴充功能（只限測試網，錢包要先切到 Meta Earth Testnet），或頁面內的測試錢包（助記詞未加密存在瀏覽器裡）。擴充功能的網頁介面沒有公開文件，串接是對照 3.5.10 版寫的。三種攻擊示範要用測試錢包，因為官方錢包送出前會先模擬交易，注定失敗的交易它不會送。

## 工具鏈備註

- ME Hub 跑的是 wasmvm 1.4.1。合約用 `cosmwasm-std` 1.5.11，但沒有用到 1.5 才有的功能；1.4.x 用 Rust 1.78 以上編譯時會在記憶體配置器當掉（CosmWasm issue 2062，1.5.4 修正）。
- 合約用 `cosmwasm/optimizer:0.16.0`（Rust 1.78）編譯，在 ME 文件建議的 1.75 到 1.80 範圍內。
