# ME 使用證據

本作品的核心功能全部跑在 ME 官方測試網的 ME Hub 上，以 CosmWasm 合約實作。下面每一筆紀錄都標明它對應的功能，連結可以直接在區塊瀏覽器打開核對。

- 網路：ME 測試網（chain id `mechain_400-1`）
- 紀錄日期：2026-12-01
- 原始資料：[`deployments/mechain_400-1.json`](../deployments/mechain_400-1.json)、[`deployments/mechain_400-1.records.json`](../deployments/mechain_400-1.records.json)
- 產生方式：部署用 `e2e/deploy.ts`，功能紀錄用 `e2e/records.ts`，兩者都可以重跑

## 合約地址

| 合約 | 用途 | 地址 |
|---|---|---|
| pq-dex | 本作品的主合約：保管資產、驗證後量子簽章、執行換幣與提領 | `me1gmhn0khnktcfryk7rwdg8flz0g24nlc9rsr3pvfwuudamqctgu8qtcx8ke` |
| DEMO 代幣 | 本作品發行的 CW20 測試代幣，和 MEC 組成交易池，沒有價值 | `me1w0fvamykx7v2e6n5x0e2s39m0jz3krejjkpmgc3tmnqdf8p9fy5stz8nk5` |

## 功能一：合約部署與建立交易池

把合約程式上傳到 ME Hub、建立合約，並存入初始流動性（1 MEC 與 1 DEMO）。

| 紀錄 | 說明 | 交易 |
|---|---|---|
| 上傳 DEMO 代幣程式 | code id 59 | [51328C2C…](https://www.explorer-testnet.me/zh-TW/transactions/51328C2CBA359E3C7714E89B240E5EC1E8E188709611B87BEABB1C7EE9CF678A?netType=hub) |
| 建立 DEMO 代幣 | 得到上表的代幣地址 | [45AC3D05…](https://www.explorer-testnet.me/zh-TW/transactions/45AC3D05953B76FF90D9F863ED2CD08899BA521B13D04B9F4036900CC22F11B2?netType=hub) |
| 上傳 pq-dex 程式 | code id 60 | [A595174E…](https://www.explorer-testnet.me/zh-TW/transactions/A595174E761586075034B04576DFCCBE1EEEA210B781D3C338751A294AF68FCC?netType=hub) |
| 建立 pq-dex 合約 | 得到上表的合約地址 | [74F305AF…](https://www.explorer-testnet.me/zh-TW/transactions/74F305AF213878475739DDFB77E5AFBFA612C71651C286E7B1AB14E33C098C7F?netType=hub) |
| 建立交易池 | 存入初始流動性 | [01D8B567…](https://www.explorer-testnet.me/zh-TW/transactions/01D8B5672553F72AC03A0749738942383382E599A3AD7B44357C177D14B14B77?netType=hub) |

## 功能二：註冊後量子公鑰

使用者在瀏覽器產生 ML-DSA-44 金鑰，把 1312 bytes 的公鑰寫進合約。之後這個帳號的換幣和提領只認這把金鑰的簽章。

| 紀錄 | gas | 交易 |
|---|---|---|
| 註冊公鑰 | 404,919 | [B57478ED…](https://www.explorer-testnet.me/zh-TW/transactions/B57478EDE9CC98EA32CBA7E79FBEDA94B7140D08BF5A42B25D2EFC84F7B58260?netType=hub) |

## 功能三：存入資產

從一般錢包把資產存進後量子帳號。存入不需要後量子簽章。

| 紀錄 | gas | 交易 |
|---|---|---|
| 存入 MEC | 199,343 | [8D7C2768…](https://www.explorer-testnet.me/zh-TW/transactions/8D7C2768A48BD68112E8786580DD3B8E62E2742C596B3B111E66716C9FF71F18?netType=hub) |
| 存入 DEMO | 275,253 | [82A76E02…](https://www.explorer-testnet.me/zh-TW/transactions/82A76E024C90F41CBED3E8BDBCB215CC6121E84E40F47C7E74C9FAF695D5E8B9?netType=hub) |

## 功能四：用後量子簽章授權換幣

這是本作品的核心功能。使用者用 ML-DSA-44 私鑰簽署換幣內容，任何錢包都可以代送；合約在鏈上驗證 2420 bytes 的簽章，通過才執行。

| 紀錄 | gas | 交易 |
|---|---|---|
| MEC 換成 DEMO | 542,391 | [EEF3FCB3…](https://www.explorer-testnet.me/zh-TW/transactions/EEF3FCB33B6AFC07D15A130923466813A6A4C8CF92A60354BF9ED23D903CEA95?netType=hub) |

## 功能五：用後量子簽章授權提領

把資產從後量子帳號提回一般錢包。簽章涵蓋資產、數量和收款地址，代送者改不了收款人。

| 紀錄 | gas | 交易 |
|---|---|---|
| 提領 MEC | 547,032 | [652462A6…](https://www.explorer-testnet.me/zh-TW/transactions/652462A699A0C1C2E0118FA22B1E147C10AFBD7E92AEA53D353DB8D925E5A584?netType=hub) |
| 提領 DEMO | 610,552 | [90AD4A53…](https://www.explorer-testnet.me/zh-TW/transactions/90AD4A53DF3DF8E5EC3B9D9C7279DA1ED4723224351752DC2976D70C8E87313A?netType=hub) |

## 功能六：合約拒絕三種攻擊

這三筆交易都真的送上鏈，由合約拒絕，所以在區塊瀏覽器上的狀態是失敗。這是預期的結果：失敗代表攻擊沒有成功，帳號的餘額和序號都沒有變。

| 紀錄 | 攻擊方式 | 合約回傳的錯誤 | 交易 |
|---|---|---|---|
| 竄改數量 | 簽章不變，把換幣數量改大 | `signature verification failed` | [144300A4…](https://www.explorer-testnet.me/zh-TW/transactions/144300A459DAE440B6FF761E6F6039637034098D08C2862E62FBD11EF565F94B?netType=hub) |
| 重播舊授權 | 把已經成交的換幣原封不動再送一次 | `nonce mismatch` | [34E84BCD…](https://www.explorer-testnet.me/zh-TW/transactions/34E84BCDCF1D5270AB23BA9CDC627400ED412DCCBF0DE4444930C796B8047E89?netType=hub) |
| 過期授權 | 送出期限已過的授權 | `authorization expired` | [A316BD09…](https://www.explorer-testnet.me/zh-TW/transactions/A316BD091704BB1D40B98A8D6E225513BFB73231989E06FD4453F9E16593E18E?netType=hub) |

## 功能七：透過官方 Meta Earth Wallet 操作

2026-12-02 用官方 Meta Earth Wallet 瀏覽器擴充功能（3.5.10 版）連接作品頁面，由錢包簽署並送出下面四筆交易。交易連結會顯示個人錢包地址，所以不放在公開倉庫，隨提交資料另外提供給評審。送出的地址是一個通過 ME ID 驗證的錢包。換幣和提領的授權仍然是後量子簽章，官方錢包只負責付手續費和送出。

| 紀錄 | gas | 交易 |
|---|---|---|
| 註冊公鑰 | 436,327 | 提交資料另附 |
| 存入 0.05 MEC | 220,852 | 提交資料另附 |
| 換幣 0.02 MEC | 563,833 | 提交資料另附 |
| 提領 0.01 DEMO | 631,884 | 提交資料另附 |

## 對照基準

為了說明後量子簽章的成本，同一次執行也記錄了一筆一般的 MEC 轉帳。

| 紀錄 | gas | 交易 |
|---|---|---|
| 一般轉帳 | 104,057 | [5B3B1A02…](https://www.explorer-testnet.me/zh-TW/transactions/5B3B1A0226C0A615F02FC1569752B2D8B25A7C51F6974C03369502B5667AD7E0?netType=hub) |

換幣的 gas 是一般轉帳的 5.2 倍（542,391 ÷ 104,057）。多出來的部分主要來自交易大小：ME Hub 對每 1 byte 交易收 100 gas，一筆換幣是 3,746 bytes。

## 評審如何自己核驗

1. 點上面任一筆交易連結，在區塊瀏覽器確認交易存在、對象是上表的合約地址。
2. 打開作品頁面並選「ME 測試網」，照頁面的三步設定後實際換幣一次；交易紀錄裡的 hash 會連到同一個區塊瀏覽器。
3. 在頁面的「三種攻擊」區塊各按一次，可以看到合約拒絕的錯誤訊息，以及攻擊前後餘額沒有變。
