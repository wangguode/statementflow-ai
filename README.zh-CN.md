# StatementFlow AI · 从 PDF 对账单到 Excel 和 CSV

[English](./README.md) · [在线试用](https://statementflow.win) · [修复 CSV 导入格式](https://statementflow.win/tools/quickbooks-csv-fixer) · [转换 OFX / QFX / QBO](https://statementflow.win/tools/ofx-qbo-to-csv)

StatementFlow 从 PDF 对账单里提取交易明细，复算期末余额，再导出表格供人核对。它也支持发票和收据。第一次使用，建议先用样例走一遍流程。

打开[对账工作台](https://statementflow.win/#workbench)，选择 **Open sample** 查看余额相符的八笔样例。下图是另一份刻意留有差额的合成账单：期末余额为 3,310 美元，按流水复算为 3,330 美元。导出前先回到原文核实，不能仅凭差额推断漏了哪一笔。

[![合成样例：期末余额比复算结果少 20 美元](./assets/statementflow-workbench.png)](https://statementflow.win/#workbench)

### 金额里的 O 是字母，还是数字 0？

这份合成 PDF 的第 2 页第 3 行，金额被读成了 `1O.25`。工作台会暂停导出。点击 **Edit text**，出错的整行会被选中。先核对原件，确认金额是 `10.25` 后再把字母 `O` 改为数字 `0`，重新提取并核对余额。

[![合成 PDF：工作台标出第 2 页第 3 行，暂停导出](./assets/statementflow-pdf-review.png)](https://statementflow.win/#workbench)

### 03/04 是 3 月 4 日，还是 4 月 3 日？

PDF 第一页的 `03/04/2026` 有两种读法。如果同一份账单第二页有一笔交易日期为 `13/04/2026`，[对账工作台](https://statementflow.win/#workbench)就会把第一笔识别为 4 月 3 日。无法判断时，工作台会暂停导出。点 **Edit text**，核对原件后把日期改成 `YYYY-MM-DD` 格式，再重新提取。

在 [CSV 导入工具](https://statementflow.win/tools/quickbooks-csv-fixer)里试试下图的四笔流水。没有足够线索时，先按原始账单选择日或月在前，再导出。两笔同日同额的咖啡消费都会保留。遇到错列或 `1O0.00` 这样的金额，先修改原始行。

[![合成流水：日期有歧义时，暂停导出并标明记录位置](./assets/statementflow-csv.png)](https://statementflow.win/tools/quickbooks-csv-fixer)

## 1. 余额对上了，为什么还要核对明细？

试着从四笔模拟流水中删掉一笔 **800 美元的收入**和一笔**等额支出**。期末余额仍是 **12,374.50 美元**，但收入总额从 3,300 美元降到了 2,500 美元。

[复现这个实验](https://github.com/wangguode/wangguode/blob/main/cases/statement.md)。独立脚本拿一份已知完整的记录逐行比对，才能指出第 3、4 行漏了。只看期末余额，发现不了这个问题。

导出前，先对照原账单检查交易笔数、收入总额和支出总额。哪一项有出入，就回到原文逐笔核查。

**用合成样例核对跨页交易**：[下载示例](https://statementflow.win/#example)后在工作台选择 **Upload file**，保持 **Local**，再运行提取。第一页末尾的 Groceries 和第二页开头的 10.25 应合并为一笔。共 3 笔，期末余额 129.75。余额相符不代表每笔都对，也不等于核过总账。

**文件去哪了？** Local 在浏览器中解析单份可选中文本的账单；银行引导页用会话存储移交文本，可选择把记录保存在设备上。运行 Cloud AI OCR 时，文本或页面图片会发送给提取服务和模型提供商。申请人工复核只提交合成或脱敏样例。[数据处理说明](https://statementflow.win/privacy)

## 2. 系统架构

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg">
    <img alt="StatementFlow AI Full-Stack Architecture" src="./docs/assets/architecture-light.svg" width="100%">
  </picture>
</p>

## 3. 一笔交易在代码里经过哪些步骤？

- **提取**：[规则解析器](./src/lib/heuristic-parser.ts)结合文本格式和相邻行的余额变化识别交易。[AI 提取模块](./src/lib/ai-extractor.ts)处理模型调用、超时、重试与降级。
- **核对**：处理银行对账单时，[`computeReconciliation`](./src/lib/schema.ts) 用期初余额加收入、减支出，算出期末余额，再与账单上的金额比较。差额四舍五入到小数点后两位，达到一分就标为不平。
- **导出**：[导出模块](./src/lib/export-utils.ts)生成含交易明细和汇总的双工作表 `.xlsx` 文件，也支持 QuickBooks 和 Xero 的 CSV 格式，并转义可能被表格软件当成公式的文本。

### 导出、试点和部署

免费样例可完整导出；自有账单的完整导出为一次性 $29。$199 的 14 天试点需先确认账单版式、导出列和验收范围。私有部署需单独评估；如要求离线，请断网逐项验收。云端 OCR 和外部模型调用需要联网。[查看方案](https://statementflow.win/#pricing)

---

## 4. 快速启动与评测回归 (Quick Start & Evaluation)

### 本地零配置启动

```bash
npm install
npm run dev
```

浏览器打开 `http://localhost:3000`，系统默认内置 **3 份经过核验的国际标准财务单据样本**，点开即可一键体验完整平账与 Excel 导出流：
1. **摩根大通商业支票账户对账单** (*JPMorgan Chase Commercial Checking Statement*, `USD`)
2. **Vercel / Stripe 企业级 SaaS 税票** (*Stripe Enterprise Tax Invoice*, `USD`)
3. **亚马逊英国站企业采购增值税发票** (*Amazon Business UK VAT Receipt*, `GBP`)

### 运行 12 项 AI 安全、平账精度与防注入回归测试集

```bash
# 类型检查、Lint 与生产构建校验
npm run check

# 运行 12 项自动化评测回归套件 (AI 降级、$0.01 平账校验、公式注入拦截)
node scripts/eval-extractor.mjs
```

---

## 5. 开源合规声明 (Upstream Attribution & License)

- **基础模板致谢**：前端工程脚手架参考 [`JCodesMore/ai-website-cloner-template`](https://github.com/JCodesMore/ai-website-cloner-template)（Commit `ee3f5a2`，**MIT License**）。
- **开源协议**：本项目遵循 **MIT License**。
